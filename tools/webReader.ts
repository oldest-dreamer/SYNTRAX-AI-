import dns from 'node:dns/promises';
import net from 'node:net';

export interface WebReaderRequest {
  url: string;
}

export interface WebReaderDocumentResponse {
  title: string;
  url: string;
  wordCount: number;
  preview: string;
  content: string;
  truncated: boolean;
  source: 'jina' | 'direct';
}

export class WebReaderToolError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'WebReaderToolError';
    this.status = status;
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_CONTENT_CHARS = 18_000;
const MAX_DIRECT_BYTES = 2 * 1024 * 1024; // 2 MB hard cap
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 5 * 60 * 1000;

const webCache = new Map<string, { expiresAt: number; data: WebReaderDocumentResponse }>();

const PRIVATE_HOST_PATTERNS: readonly RegExp[] = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localdomain$/i,
  /^metadata\.google\.internal$/i,
  /^127\./,
  /^10\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
  /^0\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^\[?::\]?$/,
  /^\[?fe80:/i,
  /^\[?fc/i,
  /^\[?fd/i,
  /^\[?::ffff:/i,
];

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 carrier-grade NAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isBlockedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
    return true;
  }

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isBlockedIpv4(mapped);
    }
    // Hex-encoded IPv4-mapped IPv6 (e.g., ::ffff:7f00:1)
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isBlockedIpv4(dotted);
    }
    return true;
  }

  const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
  if (!Number.isNaN(firstHextet)) {
    // Unique local fc00::/7 (fc00..fdff)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10 (fe80..febf)
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    // Multicast ff00::/8
    if ((firstHextet & 0xff00) === 0xff00) return true;
  }

  return false;
}

function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) {
    return isBlockedIpv4(clean);
  }
  if (version === 6) {
    return isBlockedIpv6(clean);
  }
  return true;
}

/**
 * Validates that a user-supplied URL uses http(s), has no embedded credentials,
 * and does not target loopback, link-local, private, or metadata addresses.
 */
export function validatePublicHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new WebReaderToolError(
      400,
      'InvalidUrl',
      'Enter a valid public http:// or https:// URL under 2,048 characters.'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WebReaderToolError(
      400,
      'InvalidUrl',
      'Invalid URL format. Include https:// at the start (for example, https://example.com/article).'
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new WebReaderToolError(
      400,
      'DisallowedProtocol',
      'Only public http:// and https:// URLs are permitted.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new WebReaderToolError(
      400,
      'DisallowedCredentials',
      'URLs containing embedded credentials are not permitted.'
    );
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) {
    throw new WebReaderToolError(400, 'InvalidUrl', 'URL must contain a valid public hostname.');
  }

  if (PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(hostname))) {
    throw new WebReaderToolError(
      400,
      'DisallowedAddress',
      'Private network, localhost, .local, and cloud metadata addresses are blocked.'
    );
  }

  const strippedHost = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(strippedHost) !== 0 && isBlockedIpAddress(strippedHost)) {
    throw new WebReaderToolError(
      400,
      'DisallowedAddress',
      'Private network, loopback, and cloud metadata IP addresses are blocked.'
    );
  }

  // Block single-label hostnames without a public TLD (e.g. http://metadata or http://intranet)
  if (net.isIP(strippedHost) === 0 && !hostname.includes('.')) {
    throw new WebReaderToolError(
      400,
      'DisallowedAddress',
      'Only public internet hostnames are permitted.'
    );
  }

  return parsed.toString();
}

/**
 * Performs syntactic URL validation PLUS DNS resolution verification to ensure
 * hostnames cannot resolve to loopback, private, link-local, or cloud metadata IPs.
 */
async function assertSafePublicUrlWithDns(rawUrl: string): Promise<string> {
  const validatedUrl = validatePublicHttpUrl(rawUrl);
  const parsed = new URL(validatedUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');

  if (net.isIP(host) !== 0) {
    if (isBlockedIpAddress(host)) {
      throw new WebReaderToolError(
        400,
        'DisallowedAddress',
        'Private network, loopback, and cloud metadata IP addresses are blocked.'
      );
    }
    return validatedUrl;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(host, { all: true });
  } catch {
    throw new WebReaderToolError(
      400,
      'HostUnreachable',
      `Could not resolve host "${host}". Check the URL and try again.`
    );
  }

  if (!resolved || resolved.length === 0) {
    throw new WebReaderToolError(400, 'HostUnreachable', `Host "${host}" did not resolve to any address.`);
  }

  for (const record of resolved) {
    if (isBlockedIpAddress(record.address)) {
      throw new WebReaderToolError(
        400,
        'DisallowedAddress',
        'This domain resolves to a restricted private or metadata network address.'
      );
    }
  }

  return validatedUrl;
}

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    mdash: '—',
    ndash: '–',
    hellip: '...',
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
  };

  return input
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#([0-9]+);/g, (_m, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => named[name.toLowerCase()] ?? match);
}

function extractReadableTextFromHtml(html: string, fallbackUrl: string): {
  title: string;
  text: string;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|canvas|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|section|article|main|header|footer|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const hostnameTitle = (() => {
    try {
      return new URL(fallbackUrl).hostname;
    } catch {
      return 'Web Document';
    }
  })();

  return {
    title: rawTitle || hostnameTitle,
    text: decoded,
  };
}

function parseJinaMarkdownResponse(rawMarkdown: string, fallbackUrl: string): {
  title: string;
  text: string;
} {
  const normalized = rawMarkdown.replace(/\r\n?/g, '\n').trim();
  let title = '';
  let body = normalized;

  const titleLineMatch = /^Title:\s*(.+)$/m.exec(normalized);
  if (titleLineMatch && titleLineMatch[1]) {
    title = titleLineMatch[1].trim();
  }

  const markerIdx = normalized.indexOf('Markdown Content:');
  if (markerIdx !== -1) {
    body = normalized.slice(markerIdx + 'Markdown Content:'.length).trim();
  }

  if (!title) {
    const h1Match = /^#\s+(.+)$/m.exec(body);
    if (h1Match && h1Match[1]) {
      title = h1Match[1].trim();
    } else {
      try {
        title = new URL(fallbackUrl).hostname;
      } catch {
        title = 'Web Article';
      }
    }
  }

  return { title, text: body };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
        }
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8');
}

async function fetchViaJinaReader(validatedUrl: string): Promise<{ title: string; text: string } | null> {
  const jinaUrl = `https://r.jina.ai/${encodeURIComponent(validatedUrl)}`;
  try {
    const response = await fetch(jinaUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/markdown, text/plain;q=0.9',
        'User-Agent': 'Flux-AI-Workspace/1.0',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }

    const rawText = await readBoundedText(response, MAX_DIRECT_BYTES);
    const parsed = parseJinaMarkdownResponse(rawText, validatedUrl);
    if (parsed.text.trim().length < 40) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function fetchDirectSafe(validatedUrl: string): Promise<{
  title: string;
  text: string;
  finalUrl: string;
}> {
  let currentUrl = validatedUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'text/html, text/plain, application/xhtml+xml;q=0.9',
        'User-Agent': 'Flux-AI-Workspace/1.0 (+https://flux-ai.local)',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location || hop === MAX_REDIRECTS) {
        throw new WebReaderToolError(
          502,
          'TooManyRedirects',
          'The page redirected too many times and could not be read.'
        );
      }
      const nextAbsolute = new URL(location, currentUrl).toString();
      currentUrl = await assertSafePublicUrlWithDns(nextAbsolute);
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new WebReaderToolError(
        502,
        'FetchFailed',
        `That page returned HTTP ${response.status} and could not be read.`
      );
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const isTextLike =
      contentType.includes('text/html') ||
      contentType.includes('text/plain') ||
      contentType.includes('text/markdown') ||
      contentType.includes('application/xhtml+xml') ||
      contentType.includes('application/json') ||
      contentType === '';

    if (!isTextLike) {
      await response.body?.cancel().catch(() => {});
      throw new WebReaderToolError(
        415,
        'UnsupportedContentType',
        'Only readable web pages and plain text documents are supported.'
      );
    }

    const rawBody = await readBoundedText(response, MAX_DIRECT_BYTES);
    if (contentType.includes('text/plain') || contentType.includes('text/markdown')) {
      return {
        title: new URL(currentUrl).hostname,
        text: rawBody.trim(),
        finalUrl: currentUrl,
      };
    }

    const extracted = extractReadableTextFromHtml(rawBody, currentUrl);
    return {
      title: extracted.title,
      text: extracted.text,
      finalUrl: currentUrl,
    };
  }

  throw new WebReaderToolError(502, 'FetchFailed', 'Could not read that web page.');
}

function finalizeDocument(params: {
  title: string;
  url: string;
  rawContent: string;
  source: 'jina' | 'direct';
}): WebReaderDocumentResponse {
  const cleaned = params.rawContent.trim();
  if (!cleaned) {
    throw new WebReaderToolError(
      422,
      'EmptyPageContent',
      'No readable text could be extracted from that URL.'
    );
  }

  const truncated = cleaned.length > MAX_CONTENT_CHARS;
  const content = truncated
    ? `${cleaned.slice(0, MAX_CONTENT_CHARS)}\n\n... [Truncated at ${MAX_CONTENT_CHARS.toLocaleString()} characters to keep context clean]`
    : cleaned;

  const words = cleaned.split(/\s+/).filter(Boolean);
  const previewFlat = cleaned.replace(/\s+/g, ' ').trim();
  const preview =
    previewFlat.length > 340 ? `${previewFlat.slice(0, 340).trimEnd()}…` : previewFlat;

  return {
    title: params.title.slice(0, 180) || 'Web Article',
    url: params.url,
    wordCount: words.length,
    preview,
    content,
    truncated,
    source: params.source,
  };
}

/**
 * Server-side Website Reader with strict SSRF protection:
 * 1. Validates scheme, hostname, and resolved DNS IP addresses.
 * 2. Tries Jina Reader Markdown extraction (15s timeout).
 * 3. Falls back to safe direct fetch (re-validating redirects) stripping scripts/styles.
 */
export async function readWebDocument(
  request: WebReaderRequest
): Promise<WebReaderDocumentResponse> {
  const validatedUrl = await assertSafePublicUrlWithDns(request.url);

  const cached = webCache.get(validatedUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  let result: WebReaderDocumentResponse;
  const jinaResult = await fetchViaJinaReader(validatedUrl);
  if (jinaResult) {
    result = finalizeDocument({
      title: jinaResult.title,
      url: validatedUrl,
      rawContent: jinaResult.text,
      source: 'jina',
    });
  } else {
    try {
      const direct = await fetchDirectSafe(validatedUrl);
      result = finalizeDocument({
        title: direct.title,
        url: direct.finalUrl,
        rawContent: direct.text,
        source: 'direct',
      });
    } catch (error) {
      if (error instanceof WebReaderToolError) {
        throw error;
      }
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      throw new WebReaderToolError(
        504,
        'WebReaderTimeout',
        isTimeout
          ? 'The page took too long to respond (15s limit). Try another URL.'
          : 'Could not read that web page right now. The site may block automated readers.'
      );
    }
  }

  if (webCache.size > 100) {
    const oldestKey = webCache.keys().next().value;
    if (oldestKey) {
      webCache.delete(oldestKey);
    }
  }
  webCache.set(validatedUrl, { expiresAt: Date.now() + CACHE_TTL_MS, data: result });

  return result;
}
