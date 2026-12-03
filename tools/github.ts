export interface GitHubLookupRequest {
  url?: string;
  filePath?: string;
  dirPath?: string;
  owner?: string;
  repo?: string;
  path?: string;
}

export interface GitHubRepoMetadata {
  name: string;
  fullName: string;
  owner: string;
  repo: string;
  description: string | null;
  defaultBranch: string;
  branch: string;
  stars: number;
  language: string | null;
  htmlUrl: string;
}

export interface GitHubTreeEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
  htmlUrl: string;
}

export interface GitHubFileContent {
  path: string;
  name: string;
  size: number;
  htmlUrl: string;
  content: string;
  truncated: boolean;
}

export interface GitHubReaderResponse {
  repo: GitHubRepoMetadata;
  currentDir: string;
  entries: GitHubTreeEntry[];
  readme: {
    path: string;
    content: string;
    truncated: boolean;
  } | null;
  file: GitHubFileContent | null;
}

export interface ParsedGitHubTarget {
  owner: string;
  repo: string;
  branch?: string;
  filePath?: string;
  dirPath?: string;
}

export class GitHubToolError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'GitHubToolError';
    this.status = status;
    this.code = code;
  }
}

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_REQUEST_TIMEOUT_MS = 12_000;
const MAX_FILE_CHARS = 20_000;
const MAX_README_CHARS = 12_000;
const MAX_TREE_ENTRIES = 100;
const CACHE_TTL_MS = 5 * 60 * 1000;

const OWNER_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_REGEX = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_REGEX = /^[A-Za-z0-9._/-]{1,120}$/;

const responseCache = new Map<string, { expiresAt: number; data: GitHubReaderResponse }>();

function sanitizeRepoRelativePath(raw: string): string {
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!cleaned) {
    return '';
  }
  if (cleaned.length > 500 || /[\0\r\n]/.test(cleaned)) {
    throw new GitHubToolError(400, 'InvalidPath', 'Invalid repository file path.');
  }
  const segments = cleaned.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new GitHubToolError(400, 'InvalidPath', 'Path traversal segments are not permitted.');
    }
  }
  return segments.join('/');
}

function encodePathSegments(relPath: string): string {
  return relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Parses and strictly validates a public GitHub URL:
 * - https://github.com/<owner>/<repo>
 * - https://github.com/<owner>/<repo>/blob/<branch>/<path>
 * - https://github.com/<owner>/<repo>/tree/<branch>/<dir>
 */
export function parseGitHubUrl(rawUrl: string): ParsedGitHubTarget {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new GitHubToolError(
      400,
      'InvalidGitHubUrl',
      'Enter a valid public GitHub URL (e.g., https://github.com/owner/repo).'
    );
  }

  // Reject path traversal segments before WHATWG URL dot-segment normalization
  if (/(?:^|\/|\\)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:\/|\\|$|\?|#)/i.test(trimmed)) {
    throw new GitHubToolError(
      400,
      'InvalidGitHubUrl',
      'Path traversal segments ("..") are not permitted in GitHub URLs.'
    );
  }

  let parsed: URL;
  try {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(normalized);
  } catch {
    throw new GitHubToolError(
      400,
      'InvalidGitHubUrl',
      'Could not parse that URL. Use https://github.com/<owner>/<repo> or a direct /blob/ file URL.'
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new GitHubToolError(400, 'InvalidGitHubUrl', 'Only public GitHub https:// URLs are supported.');
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new GitHubToolError(
      400,
      'InvalidGitHubUrl',
      'URL must point to github.com (for example, https://github.com/owner/repo).'
    );
  }

  if (parsed.username || parsed.password) {
    throw new GitHubToolError(400, 'InvalidGitHubUrl', 'Credentials in URLs are not permitted.');
  }

  const parts = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        throw new GitHubToolError(400, 'InvalidGitHubUrl', 'Malformed URL path encoding.');
      }
    });

  if (parts.length < 2) {
    throw new GitHubToolError(
      400,
      'InvalidGitHubUrl',
      'Include both the repository owner and name: https://github.com/<owner>/<repo>.'
    );
  }

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');

  if (!OWNER_REGEX.test(owner) || !REPO_REGEX.test(repo) || repo === '.' || repo === '..') {
    throw new GitHubToolError(
      400,
      'InvalidGitHubUrl',
      'Invalid GitHub owner or repository name.'
    );
  }

  const target: ParsedGitHubTarget = { owner, repo };

  if (parts.length >= 4 && (parts[2] === 'blob' || parts[2] === 'tree')) {
    const branch = parts[3];
    if (!BRANCH_REGEX.test(branch) || branch.includes('..')) {
      throw new GitHubToolError(400, 'InvalidGitHubUrl', 'Invalid branch name in GitHub URL.');
    }
    target.branch = branch;

    const restPath = parts.slice(4).join('/');
    if (restPath) {
      const safePath = sanitizeRepoRelativePath(restPath);
      if (parts[2] === 'blob') {
        target.filePath = safePath;
      } else {
        target.dirPath = safePath;
      }
    }
  }

  return target;
}

function buildGitHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Flux-AI-Workspace/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  // Optional server-only token for higher rate limits (never required)
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function githubApiGetJson<T>(endpointPath: string): Promise<T> {
  const url = `${GITHUB_API_BASE}${endpointPath}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: buildGitHubHeaders(),
      signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === 'TimeoutError';
    throw new GitHubToolError(
      504,
      'GitHubTimeout',
      isTimeout
        ? 'GitHub took too long to respond. Please try again in a moment.'
        : 'Unable to reach GitHub right now. Please try again.'
    );
  }

  if (response.status === 404) {
    throw new GitHubToolError(
      404,
      'GitHubNotFound',
      'Repository or file not found. Make sure the repository is public and the path exists.'
    );
  }

  if (response.status === 403 || response.status === 429) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    const resetHeader = response.headers.get('x-ratelimit-reset');
    if (remaining === '0' || response.status === 429) {
      let resetHint = 'in a few minutes';
      if (resetHeader) {
        const resetSec = Number(resetHeader);
        if (Number.isFinite(resetSec) && resetSec > 0) {
          const mins = Math.max(1, Math.ceil((resetSec * 1000 - Date.now()) / 60_000));
          resetHint = `in about ${mins} minute${mins === 1 ? '' : 's'}`;
        }
      }
      throw new GitHubToolError(
        429,
        'GitHubRateLimited',
        `GitHub API rate limit reached. Try again ${resetHint}, or add an optional GITHUB_TOKEN in server Secrets.`
      );
    }

    throw new GitHubToolError(
      403,
      'GitHubForbidden',
      'Access to this GitHub resource was denied. Private repositories cannot be read without permission.'
    );
  }

  if (!response.ok) {
    throw new GitHubToolError(
      502,
      'GitHubApiError',
      `GitHub returned an unexpected status (${response.status}). Please try again.`
    );
  }

  return (await response.json()) as T;
}

function decodeBase64Utf8(base64Content: string): string {
  const cleaned = base64Content.replace(/\s+/g, '');
  const buffer = Buffer.from(cleaned, 'base64');
  // Detect likely binary content via null bytes in the first 4KB
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  if (sample.includes(0)) {
    throw new GitHubToolError(
      415,
      'BinaryFileUnsupported',
      'This file appears to be binary (such as an image or compiled asset) and cannot be previewed as text.'
    );
  }
  return buffer.toString('utf-8');
}

function truncateTextCleanly(
  text: string,
  maxChars: number
): { content: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { content: text, truncated: false };
  }
  const notice = `\n\n... [Truncated at ${maxChars.toLocaleString()} characters to keep context clean]`;
  return {
    content: text.slice(0, maxChars) + notice,
    truncated: true,
  };
}

interface GitHubRepoApiPayload {
  name?: string;
  full_name?: string;
  description?: string | null;
  default_branch?: string;
  stargazers_count?: number;
  language?: string | null;
  html_url?: string;
  private?: boolean;
}

interface GitHubContentApiItem {
  name?: string;
  path?: string;
  type?: string;
  size?: number;
  html_url?: string;
  encoding?: string;
  content?: string;
  download_url?: string | null;
}

async function fetchDecodedFile(
  owner: string,
  repo: string,
  branch: string,
  filePath: string
): Promise<GitHubFileContent> {
  const encodedPath = encodePathSegments(filePath);
  const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
  const data = await githubApiGetJson<GitHubContentApiItem | GitHubContentApiItem[]>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${query}`
  );

  if (Array.isArray(data) || data.type !== 'file') {
    throw new GitHubToolError(
      400,
      'NotAFile',
      `"${filePath}" is a directory, not a file. Select a file from the list to preview it.`
    );
  }

  let rawText = '';
  if (typeof data.content === 'string' && data.encoding === 'base64') {
    rawText = decodeBase64Utf8(data.content);
  } else if (
    typeof data.download_url === 'string' &&
    data.download_url.startsWith('https://raw.githubusercontent.com/')
  ) {
    // Files larger than 1MB omit inline base64 content; safely stream capped bytes from raw.githubusercontent.com
    const rawResp = await fetch(data.download_url, {
      headers: { 'User-Agent': 'Flux-AI-Workspace/1.0' },
      signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
    });
    if (!rawResp.ok) {
      throw new GitHubToolError(502, 'GitHubRawFetchFailed', 'Could not download raw file content.');
    }
    const arrayBuf = await rawResp.arrayBuffer();
    const buf = Buffer.from(arrayBuf.slice(0, 128 * 1024));
    if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) {
      throw new GitHubToolError(
        415,
        'BinaryFileUnsupported',
        'This file appears to be binary and cannot be previewed as text.'
      );
    }
    rawText = buf.toString('utf-8');
  } else {
    throw new GitHubToolError(422, 'UnsupportedFileContent', 'Could not read text content for this file.');
  }

  const { content, truncated } = truncateTextCleanly(rawText, MAX_FILE_CHARS);
  return {
    path: data.path ?? filePath,
    name: data.name ?? filePath.split('/').pop() ?? filePath,
    size: typeof data.size === 'number' ? data.size : rawText.length,
    htmlUrl:
      data.html_url ??
      `https://github.com/${owner}/${repo}/blob/${branch}/${filePath}`,
    content,
    truncated,
  };
}

/**
 * Server-side public GitHub repository & file reader.
 */
export async function fetchGitHubContent(
  request: GitHubLookupRequest
): Promise<GitHubReaderResponse> {
  const rawUrl =
    typeof request.url === 'string' && request.url.trim().length > 0
      ? request.url.trim()
      : request.owner && request.repo
        ? `https://github.com/${request.owner}/${request.repo}`
        : '';

  const target = parseGitHubUrl(rawUrl);

  const explicitFilePath =
    typeof request.filePath === 'string' && request.filePath.trim().length > 0
      ? sanitizeRepoRelativePath(request.filePath)
      : typeof request.path === 'string' && request.path.trim().length > 0
        ? sanitizeRepoRelativePath(request.path)
        : target.filePath;

  const explicitDirPath =
    typeof request.dirPath === 'string' && request.dirPath.trim().length > 0
      ? sanitizeRepoRelativePath(request.dirPath)
      : target.dirPath ?? '';

  const resolvedDir =
    explicitFilePath && !explicitDirPath
      ? explicitFilePath.includes('/')
        ? explicitFilePath.slice(0, explicitFilePath.lastIndexOf('/'))
        : ''
      : explicitDirPath;

  const cacheKey = `${target.owner.toLowerCase()}/${target.repo.toLowerCase()}@${target.branch ?? ''}|dir:${resolvedDir}|file:${explicitFilePath ?? ''}`;
  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  // 1. Fetch repository metadata
  const repoPayload = await githubApiGetJson<GitHubRepoApiPayload>(
    `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`
  );

  if (repoPayload.private) {
    throw new GitHubToolError(
      403,
      'PrivateRepo',
      'This repository is private. Flux AI GitHub Reader only reads public repositories.'
    );
  }

  const defaultBranch = repoPayload.default_branch || 'main';
  const activeBranch = target.branch || defaultBranch;

  const repoMeta: GitHubRepoMetadata = {
    name: repoPayload.name ?? target.repo,
    fullName: repoPayload.full_name ?? `${target.owner}/${target.repo}`,
    owner: target.owner,
    repo: target.repo,
    description: repoPayload.description ?? null,
    defaultBranch,
    branch: activeBranch,
    stars: typeof repoPayload.stargazers_count === 'number' ? repoPayload.stargazers_count : 0,
    language: repoPayload.language ?? null,
    htmlUrl: repoPayload.html_url ?? `https://github.com/${target.owner}/${target.repo}`,
  };

  // 2. Fetch directory listing + README (root only) + optional specific file in parallel
  const dirEndpoint = resolvedDir
    ? `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents/${encodePathSegments(resolvedDir)}?ref=${encodeURIComponent(activeBranch)}`
    : `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/contents?ref=${encodeURIComponent(activeBranch)}`;

  const [dirItemsResult, readmeResult, fileResult] = await Promise.allSettled([
    githubApiGetJson<GitHubContentApiItem | GitHubContentApiItem[]>(dirEndpoint),
    !explicitFilePath && !resolvedDir
      ? githubApiGetJson<GitHubContentApiItem>(
          `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/readme?ref=${encodeURIComponent(activeBranch)}`
        )
      : Promise.resolve(null),
    explicitFilePath
      ? fetchDecodedFile(target.owner, target.repo, activeBranch, explicitFilePath)
      : Promise.resolve(null),
  ]);

  if (fileResult.status === 'rejected') {
    throw fileResult.reason;
  }

  let entries: GitHubTreeEntry[] = [];
  if (dirItemsResult.status === 'fulfilled' && Array.isArray(dirItemsResult.value)) {
    entries = dirItemsResult.value
      .filter((item) => item.type === 'file' || item.type === 'dir')
      .map((item) => ({
        name: item.name ?? '',
        path: item.path ?? '',
        type: (item.type === 'dir' ? 'dir' : 'file') as 'file' | 'dir',
        size: typeof item.size === 'number' ? item.size : 0,
        htmlUrl:
          item.html_url ??
          `https://github.com/${target.owner}/${target.repo}/blob/${activeBranch}/${item.path ?? ''}`,
      }))
      .sort((a, b) => {
        if (a.type !== b.type) {
          return a.type === 'dir' ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      })
      .slice(0, MAX_TREE_ENTRIES);
  } else if (dirItemsResult.status === 'rejected' && !explicitFilePath) {
    throw dirItemsResult.reason;
  }

  let readme: GitHubReaderResponse['readme'] = null;
  if (
    readmeResult.status === 'fulfilled' &&
    readmeResult.value &&
    typeof readmeResult.value.content === 'string' &&
    readmeResult.value.encoding === 'base64'
  ) {
    try {
      const decodedReadme = decodeBase64Utf8(readmeResult.value.content);
      const { content, truncated } = truncateTextCleanly(decodedReadme, MAX_README_CHARS);
      readme = {
        path: readmeResult.value.path ?? 'README.md',
        content,
        truncated,
      };
    } catch {
      readme = null;
    }
  }

  const response: GitHubReaderResponse = {
    repo: repoMeta,
    currentDir: resolvedDir,
    entries,
    readme,
    file: fileResult.value,
  };

  if (responseCache.size > 120) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) {
      responseCache.delete(oldestKey);
    }
  }
  responseCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: response });

  return response;
}

/**
 * Backwards-compatible alias for earlier imports.
 */
export async function queryGitHub(
  request: GitHubLookupRequest
): Promise<GitHubReaderResponse> {
  return fetchGitHubContent(request);
}
