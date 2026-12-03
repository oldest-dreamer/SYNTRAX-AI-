import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Code2,
  ExternalLink,
  FileCode2,
  Folder,
  GitBranch,
  Loader2,
  Paperclip,
  Star,
} from 'lucide-react';
import type { ChatContextAttachment } from '../lib/chatApi';
import { useAuth } from './AuthContext';

interface GitHubRepoMetadata {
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

interface GitHubTreeEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
  htmlUrl: string;
}

interface GitHubFileContent {
  path: string;
  name: string;
  size: number;
  htmlUrl: string;
  content: string;
  truncated: boolean;
}

interface GitHubReaderResponse {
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

interface GitHubReaderTabProps {
  attachments: readonly ChatContextAttachment[];
  maxAttachments: number;
  onAttachContext: (attachment: Omit<ChatContextAttachment, 'id'>) => void;
  onRequireSignIn: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function GitHubReaderTab({
  attachments,
  maxAttachments,
  onAttachContext,
  onRequireSignIn,
}: GitHubReaderTabProps) {
  const { user, getVerifiedIdToken } = useAuth();
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<GitHubReaderResponse | null>(null);
  const [justAttachedKey, setJustAttachedKey] = useState<string | null>(null);

  async function requestGitHub(payload: {
    url: string;
    filePath?: string;
    dirPath?: string;
  }, activePathIndicator?: string) {
    if (!user) {
      onRequireSignIn();
      return;
    }

    const token = await getVerifiedIdToken();
    if (!token) {
      onRequireSignIn();
      return;
    }

    setError(null);
    if (activePathIndicator) {
      setLoadingPath(activePathIndicator);
    } else {
      setLoading(true);
    }

    try {
      const response = await fetch('/api/tools/github', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const json = (await response.json()) as GitHubReaderResponse & { message?: string };
      if (!response.ok) {
        setError(json.message ?? 'Could not fetch that GitHub repository.');
        return;
      }

      setData(json);
    } catch {
      setError('Network error while reading GitHub. Please try again.');
    } finally {
      setLoading(false);
      setLoadingPath(null);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setError('Enter a public GitHub URL (e.g., https://github.com/owner/repo).');
      return;
    }
    void requestGitHub({ url: trimmed });
  }

  function handleSelectEntry(entry: GitHubTreeEntry) {
    if (!data) return;
    const baseRepoUrl = `https://github.com/${data.repo.owner}/${data.repo.repo}`;
    if (entry.type === 'dir') {
      void requestGitHub({ url: baseRepoUrl, dirPath: entry.path }, entry.path);
    } else {
      void requestGitHub(
        { url: baseRepoUrl, filePath: entry.path, dirPath: data.currentDir || undefined },
        entry.path
      );
    }
  }

  function handleNavigateUp() {
    if (!data || !data.currentDir) return;
    const parentDir = data.currentDir.includes('/')
      ? data.currentDir.slice(0, data.currentDir.lastIndexOf('/'))
      : '';
    const baseRepoUrl = `https://github.com/${data.repo.owner}/${data.repo.repo}`;
    void requestGitHub({ url: baseRepoUrl, dirPath: parentDir }, '..');
  }

  function buildCurrentAttachment(): {
    key: string;
    attachment: Omit<ChatContextAttachment, 'id'>;
  } | null {
    if (!data) return null;

    if (data.file) {
      const label = `${data.repo.fullName}/${data.file.path}`;
      const header = [
        `Repository: ${data.repo.fullName} (branch: ${data.repo.branch})`,
        `File: ${data.file.path}`,
        '',
        data.file.content,
      ].join('\n');
      return {
        key: `file:${label}`,
        attachment: {
          type: 'github',
          label,
          sourceUrl: data.file.htmlUrl,
          content: header,
        },
      };
    }

    const label = data.currentDir
      ? `${data.repo.fullName}/${data.currentDir}`
      : data.repo.fullName;
    const treeListing = data.entries
      .slice(0, 50)
      .map((item) => `- ${item.type === 'dir' ? `${item.path}/` : item.path}`)
      .join('\n');
    const summaryParts = [
      `Repository: ${data.repo.fullName}`,
      data.repo.description ? `Description: ${data.repo.description}` : '',
      `Default Branch: ${data.repo.defaultBranch} | Language: ${data.repo.language ?? 'Unknown'} | Stars: ${data.repo.stars}`,
      treeListing ? `\nFiles (${data.currentDir || 'root'}):\n${treeListing}` : '',
      data.readme ? `\n${data.readme.path}:\n${data.readme.content}` : '',
    ].filter(Boolean);

    return {
      key: `repo:${label}`,
      attachment: {
        type: 'github',
        label,
        sourceUrl: data.repo.htmlUrl,
        content: summaryParts.join('\n'),
      },
    };
  }

  const currentAttachment = buildCurrentAttachment();
  const isAlreadyAttached = currentAttachment
    ? attachments.some(
        (item) =>
          item.type === 'github' && item.label === currentAttachment.attachment.label
      )
    : false;
  const atLimit = attachments.length >= maxAttachments && !isAlreadyAttached;

  function handleAttach() {
    if (!currentAttachment || atLimit) return;
    onAttachContext(currentAttachment.attachment);
    setJustAttachedKey(currentAttachment.key);
    window.setTimeout(() => setJustAttachedKey(null), 1600);
  }

  return (
    <div className="space-y-4">
      {/* URL Input + Fetch Repo */}
      <form onSubmit={handleSubmit} className="space-y-2">
        <label
          htmlFor="flux-github-url"
          className="block text-xs font-medium text-[var(--flux-ink-secondary)]"
        >
          Public GitHub Repo or File URL
        </label>
        <div className="flex items-center gap-2">
          <input
            id="flux-github-url"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://github.com/owner/repo"
            className="flex-1 min-w-0 px-3 py-2 text-xs rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring shrink-0 cursor-pointer disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>Fetch Repo</span>
          </button>
        </div>
        <p className="text-[11px] text-[var(--flux-ink-muted)]">
          Supports repo roots or direct <span className="font-mono">/blob/</span> file links.
        </p>
      </form>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-3" aria-busy="true">
          <div className="h-20 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse" />
          <div className="h-36 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse" />
        </div>
      )}

      {/* Repo Header, File Browser & Preview */}
      {!loading && data && (
        <div className="space-y-3.5">
          {/* Compact Repo Header Card */}
          <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)] truncate">
                    {data.repo.fullName}
                  </h3>
                  {isSafeExternalUrl(data.repo.htmlUrl) && (
                    <a
                      href={data.repo.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${data.repo.fullName} on GitHub`}
                      className="text-[var(--flux-ink-muted)] hover:text-[var(--flux-accent-ink)] shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
                {data.repo.description && (
                  <p className="text-[11px] leading-relaxed text-[var(--flux-ink-secondary)] mt-1 line-clamp-2">
                    {data.repo.description}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-[var(--flux-ink-muted)]">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
                <Star className="w-3 h-3 text-amber-400" aria-hidden="true" />
                <span className="tabular-nums">{data.repo.stars.toLocaleString()}</span>
              </span>
              {data.repo.language && (
                <span className="px-2 py-0.5 rounded-md bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
                  {data.repo.language}
                </span>
              )}
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] font-mono">
                <GitBranch className="w-3 h-3" aria-hidden="true" />
                <span>{data.repo.branch}</span>
              </span>
            </div>
          </div>

          {/* Primary Attach to Chat Action */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--flux-ink-muted)] truncate">
              {data.file
                ? `Selected: ${data.file.path}`
                : data.readme
                  ? `Ready: Repo overview + ${data.readme.path}`
                  : 'Ready: Repo overview & file tree'}
            </span>
            <button
              type="button"
              onClick={handleAttach}
              disabled={atLimit}
              title={
                atLimit
                  ? `You can attach up to ${maxAttachments} context items per message.`
                  : 'Attach this GitHub context to your next chat message'
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {justAttachedKey === currentAttachment?.key || isAlreadyAttached ? (
                <>
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isAlreadyAttached ? 'Attached' : 'Added'}</span>
                </>
              ) : (
                <>
                  <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{atLimit ? `Max ${maxAttachments} attached` : 'Attach to chat'}</span>
                </>
              )}
            </button>
          </div>

          {/* Clickable File List */}
          <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)] font-mono truncate">
                /{data.currentDir || ''}
              </span>
              {data.currentDir && (
                <button
                  type="button"
                  onClick={handleNavigateUp}
                  disabled={loadingPath !== null}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--flux-accent-ink)] hover:underline cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                  <span>Up</span>
                </button>
              )}
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-[var(--flux-border)]/60">
              {data.entries.length === 0 ? (
                <p className="p-3 text-xs text-[var(--flux-ink-muted)]">
                  No visible files in this directory.
                </p>
              ) : (
                data.entries.map((entry) => {
                  const isSelected = data.file?.path === entry.path;
                  const isLoadingItem = loadingPath === entry.path;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() => handleSelectEntry(entry)}
                      disabled={loadingPath !== null}
                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-medium'
                          : 'text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        {isLoadingItem ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                        ) : entry.type === 'dir' ? (
                          <Folder
                            className="w-3.5 h-3.5 shrink-0 text-amber-400"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileCode2
                            className="w-3.5 h-3.5 shrink-0 text-[var(--flux-ink-muted)]"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate font-mono text-[11px]">{entry.name}</span>
                      </span>
                      {entry.type === 'file' && entry.size > 0 && (
                        <span className="text-[10px] text-[var(--flux-ink-muted)] tabular-nums shrink-0">
                          {formatBytes(entry.size)}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* File Preview or README Preview */}
          {data.file ? (
            <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
              <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-medium text-[var(--flux-ink-primary)] truncate">
                  {data.file.path}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {data.file.truncated && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500">
                      Capped 20k
                    </span>
                  )}
                  {isSafeExternalUrl(data.file.htmlUrl) && (
                    <a
                      href={data.file.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${data.file.name} on GitHub`}
                      className="text-[var(--flux-ink-muted)] hover:text-[var(--flux-accent-ink)]"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
              <pre className="p-3 text-[11px] leading-relaxed font-mono text-[var(--flux-ink-secondary)] overflow-x-auto max-h-64 overflow-y-auto whitespace-pre">
                {data.file.content}
              </pre>
            </div>
          ) : data.readme ? (
            <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
              <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-medium text-[var(--flux-ink-primary)]">
                  {data.readme.path} preview
                </span>
                <span className="text-[10px] text-[var(--flux-ink-muted)]">
                  Click any file above to inspect code
                </span>
              </div>
              <pre className="p-3 text-[11px] leading-relaxed font-sans text-[var(--flux-ink-secondary)] overflow-x-auto max-h-56 overflow-y-auto whitespace-pre-wrap break-words">
                {data.readme.content.slice(0, 3500)}
                {data.readme.content.length > 3500 ? '\n…' : ''}
              </pre>
            </div>
          ) : null}
        </div>
      )}

      {/* Empty Hint */}
      {!loading && !data && !error && (
        <div className="p-4 rounded-xl border border-dashed border-[var(--flux-border)] text-center space-y-1.5">
          <Code2 className="w-5 h-5 mx-auto text-[var(--flux-ink-muted)]" aria-hidden="true" />
          <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
            Inspect public GitHub repos &amp; files
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
            Paste a repository or direct file URL, preview source files, and attach them straight to your next Flux prompt.
          </p>
        </div>
      )}
    </div>
  );
}
