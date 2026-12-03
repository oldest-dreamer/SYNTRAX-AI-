import { GoogleGenAI, Type } from '@google/genai';
import { getServerSecrets } from '../env.ts';

export interface LiveWebSearchSource {
  title: string;
  url: string;
}

export interface LiveWebSearchImage {
  url: string;
  description: string;
}

export interface LiveWebSearchResult {
  sources: LiveWebSearchSource[];
  images: LiveWebSearchImage[];
  contextBlock: string;
}

export interface TavilyWebSearchOptions {
  includeImages?: boolean;
}

const TAVILY_SEARCH_ENDPOINT = 'https://api.tavily.com/search';
const TAVILY_TIMEOUT_MS = 8_000;
const TAVILY_MAX_RESULTS = 5;
const TAVILY_MAX_IMAGES = 4;
const MAX_QUERY_CHARS = 400;
const MAX_SNIPPET_CHARS = 340;
const MAX_IMAGE_DESCRIPTION_CHARS = 220;

interface TavilyApiItem {
  title?: unknown;
  url?: unknown;
  content?: unknown;
}

interface TavilyApiImageObject {
  url?: unknown;
  description?: unknown;
}

interface TavilyApiResponse {
  results?: unknown;
  images?: unknown;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (isBlockedPrivateHost(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeImageDescription(raw: unknown, fallbackQuery: string, imageUrl: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw
      .replace(/[<>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length > 0) {
      return cleaned.length <= MAX_IMAGE_DESCRIPTION_CHARS
        ? cleaned
        : `${cleaned.slice(0, MAX_IMAGE_DESCRIPTION_CHARS - 1).trimEnd()}…`;
    }
  }
  try {
    const host = new URL(imageUrl).hostname.replace(/^www\./i, '');
    const shortQuery = fallbackQuery.slice(0, 80).trim();
    return shortQuery ? `${shortQuery} (${host})` : `Reference image (${host})`;
  } catch {
    return fallbackQuery.slice(0, 80).trim() || 'Reference image';
  }
}

function sanitizeTavilyImages(rawImages: unknown, cleanQuery: string): LiveWebSearchImage[] {
  if (!Array.isArray(rawImages) || rawImages.length === 0) {
    return [];
  }

  const images: LiveWebSearchImage[] = [];
  const seenUrls = new Set<string>();

  for (const item of rawImages) {
    if (images.length >= TAVILY_MAX_IMAGES) break;

    let rawUrl: unknown;
    let rawDescription: unknown;

    if (typeof item === 'string') {
      rawUrl = item;
    } else if (typeof item === 'object' && item !== null) {
      const rec = item as TavilyApiImageObject;
      rawUrl = rec.url;
      rawDescription = rec.description;
    } else {
      continue;
    }

    const url = normalizeHttpUrl(rawUrl);
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const description = normalizeImageDescription(rawDescription, cleanQuery, url);
    images.push({ url, description });
  }

  return images;
}

function normalizeSnippet(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_SNIPPET_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_SNIPPET_CHARS - 1).trimEnd()}…`;
}

function normalizeTitle(raw: unknown, fallbackUrl: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    if (cleaned.length > 0) {
      return cleaned.slice(0, 140);
    }
  }
  try {
    return new URL(fallbackUrl).hostname.replace(/^www\./i, '');
  } catch {
    return 'Web Source';
  }
}

/**
 * Runs a single universal live web search via Tavily (server-side only),
 * including verified reference images & descriptions when enabled.
 * Fails gracefully with an empty result when TAVILY_API_KEY is absent,
 * the query is empty, or the upstream request times out (>8s) / errors.
 */
export async function runTavilyWebSearch(
  query: string,
  signal?: AbortSignal,
  options?: TavilyWebSearchOptions
): Promise<LiveWebSearchResult> {
  const { tavilyApiKey } = getServerSecrets();
  const cleanQuery = query.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS);
  const includeImages = options?.includeImages !== false;

  if (!tavilyApiKey || !cleanQuery || signal?.aborted) {
    return { sources: [], images: [], contextBlock: '' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TAVILY_TIMEOUT_MS);

  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetch(TAVILY_SEARCH_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        api_key: tavilyApiKey,
        query: cleanQuery,
        search_depth: 'basic',
        max_results: TAVILY_MAX_RESULTS,
        include_images: includeImages,
        include_image_descriptions: includeImages,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      console.info(
        `[Syntrax AI] Tavily web search returned HTTP ${response.status}; continuing without Tavily results.`
      );
      return { sources: [], images: [], contextBlock: '' };
    }

    const payload = (await response.json()) as TavilyApiResponse;
    const rawResults = Array.isArray(payload?.results) ? (payload.results as TavilyApiItem[]) : [];
    const images = includeImages ? sanitizeTavilyImages(payload?.images, cleanQuery) : [];

    const sources: LiveWebSearchSource[] = [];
    const lines: string[] = [];
    const seenUrls = new Set<string>();

    for (const item of rawResults) {
      if (sources.length >= TAVILY_MAX_RESULTS) break;
      const url = normalizeHttpUrl(item?.url);
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);

      const title = normalizeTitle(item?.title, url);
      const snippet = normalizeSnippet(item?.content);
      sources.push({ title, url });

      const idx = sources.length;
      lines.push(
        snippet
          ? `${idx}. ${title}\n   URL: ${url}\n   Snippet: ${snippet}`
          : `${idx}. ${title}\n   URL: ${url}`
      );
    }

    if (sources.length === 0 && images.length === 0) {
      return { sources: [], images: [], contextBlock: '' };
    }

    const contextSections: string[] = [];
    if (sources.length > 0) {
      contextSections.push(
        [
          '[LIVE WEB SEARCH RESULTS]',
          `Query: ${cleanQuery}`,
          'Use these live web search results to provide accurate, up-to-date information. Cite facts faithfully and never fabricate URLs outside these sources.',
          '',
          ...lines,
          '[END LIVE WEB SEARCH RESULTS]',
        ].join('\n')
      );
    }
    if (images.length > 0) {
      contextSections.push(
        [
          '[VERIFIED REFERENCE IMAGES ATTACHED TO RESPONSE]',
          ...images.map((img, i) => `${i + 1}. ${img.description} (${img.url})`),
          'Note: These verified reference images are returned directly in the response payload for display alongside your answer. Briefly reference what they illustrate when helpful without outputting raw HTML <img> tags.',
          '[END VERIFIED REFERENCE IMAGES]',
        ].join('\n')
      );
    }

    return { sources, images, contextBlock: contextSections.join('\n\n') };
  } catch (err) {
    if (signal?.aborted) {
      return { sources: [], images: [], contextBlock: '' };
    }
    const reason = timedOut
      ? 'timeout_8s'
      : err instanceof Error
        ? err.name || 'network_error'
        : 'network_error';
    console.info(
      `[Syntrax AI] Tavily web search skipped (${reason}); continuing with fallback search/model.`
    );
    return { sources: [], images: [], contextBlock: '' };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

export interface SearchQueryRewriteTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface SearchQueryRewriteInput {
  userMessage: string;
  recentContext?: SearchQueryRewriteTurn[];
  fallbackQuery?: string;
  isCorrectionOrChallenge?: boolean;
  signal?: AbortSignal;
}

const QUERY_REWRITE_TOTAL_TIMEOUT_MS = 2_000;
const QUERY_REWRITE_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const QUERY_REWRITE_GROQ_MODEL = 'openai/gpt-oss-20b';
const GROQ_CHAT_COMPLETIONS_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const MAX_REWRITTEN_QUERIES = 2;

const CYBERSECURITY_SEARCH_SIGNAL_REGEX =
  /\b(?:owasp|cve-\d{4}-\d+|cwe-\d+|nist|xss|csrf|ssrf|sqli|sql\s+injection|tls|ssl|dnssec|oauth|jwt|cryptography|aes|rsa|ecdsa|ed25519|zero[\s-]?trust|security\s+advisory|vulnerability|hardening|linux\s+kernel|selinux|apparmor|seccomp|ebpf|ctf)\b/i;

const CPP_SEARCH_SIGNAL_REGEX =
  /\b(?:c\+\+20|c\+\+23|c\+\+|cpp20|cpp|std::|stl|constexpr|ranges|coroutines|concepts|gcc|clang|libstdc\+\+)\b/i;

const WEB_PLATFORM_SEARCH_SIGNAL_REGEX =
  /\b(?:javascript|typescript|mdn|dom|fetch\s+api|webcrypto|cors|csp|service\s+worker|http\/2|http\/3|css|html5|react|next\.?js|node\.?js|express|postgresql|postgres|sql)\b/i;

const ACADEMIC_CSE_RESEARCH_SIGNAL_REGEX =
  /\b(?:paper|arxiv|ieee|acm|rfc|theorem|algorithm|distributed\s+system|consensus|raft|paxos|b\+?\s*tree|operating\s+system|computer\s+architecture|cache\s+coherence|pipelining|dbms|normalization|isolation\s+level|tcp|bgp|congestion\s+control|compiler|automata|benchmark|survey)\b/i;

const AUTHORITATIVE_HINT_ALREADY_PRESENT_REGEX =
  /\b(?:documentation|docs|rfc|owasp|nist|nvd|cve|mdn|cppreference|arxiv|ieee|acm|specification|spec|university|lecture\s+notes)\b/i;

const TECHNICAL_ABBREVIATION_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bk8s\b/gi, 'Kubernetes'],
  [/\bcpp20\b/gi, 'C++20'],
  [/\bcpp23\b/gi, 'C++23'],
  [/\bowasp\b/gi, 'OWASP'],
  [/\bnist\b/gi, 'NIST'],
  [/\bmdn\b/gi, 'MDN'],
  [/\bsqli\b/gi, 'SQL injection OWASP'],
  [/\bxss\b/gi, 'XSS OWASP'],
  [/\bcsrf\b/gi, 'CSRF OWASP'],
  [/\bssrf\b/gi, 'SSRF OWASP'],
  [/\btls\s*1\.3\b/gi, 'TLS 1.3 RFC 8446'],
  [/\bjwt\b/gi, 'JWT RFC 7519'],
  [/\bdnssec\b/gi, 'DNSSEC RFC'],
  [/\bdld\b/gi, 'Digital Logic Design'],
  [/\bdbms\b/gi, 'DBMS database systems'],
  [/\bdijktra\b|\bdikstra\b/gi, 'Dijkstra'],
  [/\bpageing\b/gi, 'paging'],
];

const CONVERSATIONAL_FILLER_REGEX =
  /\b(?:ok(?:ay)?|bro|bruh|dude|man|mate|yo|hey|pls|plz|please|can\s+you|could\s+you|give\s+me|tell\s+me|show\s+me|list\s+me|just|actually|wait|huh|lol|lmao|wtf|help\s+me\s+understand)\b/gi;

const STRAY_COUNT_TYPO_REGEX = /\b\d{1,3}[a-z]\b/gi;

function appendAuthoritativeTechnicalHint(query: string): string {
  if (!query || AUTHORITATIVE_HINT_ALREADY_PRESENT_REGEX.test(query)) {
    return query;
  }
  if (CYBERSECURITY_SEARCH_SIGNAL_REGEX.test(query)) {
    return `${query} OWASP NIST RFC`;
  }
  if (CPP_SEARCH_SIGNAL_REGEX.test(query)) {
    return `${query} cppreference documentation`;
  }
  if (WEB_PLATFORM_SEARCH_SIGNAL_REGEX.test(query)) {
    return `${query} official documentation MDN`;
  }
  if (ACADEMIC_CSE_RESEARCH_SIGNAL_REGEX.test(query)) {
    return `${query} specification paper documentation`;
  }
  return query;
}

function sanitizeRewrittenQuery(raw: string): string {
  const collapsed = raw
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!collapsed) return '';

  // Deduplicate redundant repeated tokens while preserving technical connectors
  const tokens = collapsed.split(/\s+/);
  const seenLower = new Set<string>();
  const deduped: string[] = [];
  for (const tok of tokens) {
    const norm = tok.toLowerCase().replace(/[^a-z0-9+'’.-]/g, '');
    if (norm && seenLower.has(norm) && !/^(?:of|the|in|and|to|for|a|an|on|vs)$/i.test(norm)) {
      continue;
    }
    if (norm) seenLower.add(norm);
    deduped.push(tok);
  }

  const biased = appendAuthoritativeTechnicalHint(deduped.join(' ').trim());
  return biased.slice(0, 180).trim();
}

export function cleanSearchQueryFallback(input: SearchQueryRewriteInput): string[] {
  const baseText = (input.fallbackQuery?.trim() || input.userMessage || '').trim();
  if (!baseText) return [];

  let cleaned = baseText;

  for (const [pattern, replacement] of TECHNICAL_ABBREVIATION_REPLACEMENTS) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  // Strip stray count typos while keeping technical tokens like 4k, 2d, 3d, 5g, x86, 64b, 32b
  cleaned = cleaned.replace(STRAY_COUNT_TYPO_REGEX, (match) => {
    if (/^(?:4k|8k|2d|3d|5g|6g|1080p|720p|24h|12h|32b|64b|1nf|2nf|3nf)$/i.test(match)) {
      return match;
    }
    return ' ';
  });

  cleaned = cleaned
    .replace(CONVERSATIONAL_FILLER_REGEX, ' ')
    .replace(/[?!,;()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const finalQuery = sanitizeRewrittenQuery(cleaned || baseText);
  return finalQuery ? [finalQuery] : [];
}

function parseRewrittenQueriesJson(rawText: string): string[] {
  const stripped = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!stripped) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    const start = stripped.indexOf('{');
    const end = stripped.lastIndexOf('}');
    if (start >= 0 && end > start) {
      parsed = JSON.parse(stripped.slice(start, end + 1));
    } else {
      return [];
    }
  }

  const rawQueries = Array.isArray((parsed as { queries?: unknown })?.queries)
    ? ((parsed as { queries: unknown[] }).queries)
    : [];

  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of rawQueries) {
    if (typeof entry !== 'string') continue;
    const normalized = sanitizeRewrittenQuery(entry);
    if (normalized.length < 3) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= MAX_REWRITTEN_QUERIES) break;
  }
  return out;
}

function buildQueryRewritePrompt(input: SearchQueryRewriteInput): string {
  const contextLines = (input.recentContext ?? [])
    .slice(-4)
    .map((turn) => {
      const compact = turn.content.replace(/\s+/g, ' ').trim().slice(0, 260);
      return `${turn.role === 'user' ? 'User' : 'Assistant'}: ${compact}`;
    })
    .filter(Boolean);

  return [
    'Rewrite the user message (with active technical conversation context if relevant) into 1 to 2 crisp, authoritative web search queries for Tavily.',
    'Rules:',
    '- Bias strongly toward primary authoritative technical sources rather than generic blogs: official documentation, IETF RFCs, academic papers (arXiv, IEEE, ACM), OWASP/NIST/NVD CVE advisories, MDN Web Docs, cppreference, and university CSE lecture/textbook references.',
    '- Expand technical abbreviations and fix typos cleanly (e.g., "tls 1.3 handshake" -> "TLS 1.3 handshake RFC 8446 specification", "cpp20 ranges" -> "C++20 std ranges cppreference documentation", "owasp ssrf" -> "OWASP SSRF prevention cheat sheet NIST", "react abortcontroller" -> "React fetch AbortController MDN official documentation").',
    '- Strip conversational filler ("ok", "bro", "pls", "help me understand").',
    '- Each query must be 3 to 14 words, clean plain text, no quotes or search operators.',
    '- Return strictly JSON: {"queries": ["query 1", "optional query 2"]}.',
    ...(contextLines.length > 0 ? ['', 'Recent conversation:', ...contextLines] : []),
    '',
    `Current user message: ${input.userMessage.replace(/\s+/g, ' ').trim().slice(0, 400)}`,
    ...(input.isCorrectionOrChallenge
      ? ['Note: The user is correcting or challenging the previous turn—query the exact specification, RFC, CVE, official doc, or disputed technical fact.']
      : []),
  ].join('\n');
}

/**
 * Ultra-fast search query cleaner before calling Tavily (hard 2s budget):
 * 1. Tries Gemini 3.5 Flash-Lite (or Groq openai/gpt-oss-20b if Gemini is unavailable or errors quickly).
 * 2. Falls back deterministically to smart regex/abbreviation/wiki-bias cleanup so raw typos never hit Tavily.
 */
export async function rewriteSearchQueriesForTavily(
  input: SearchQueryRewriteInput
): Promise<string[]> {
  const fallbackQueries = cleanSearchQueryFallback(input);
  if (input.signal?.aborted) {
    return fallbackQueries;
  }

  const { geminiApiKey, groqApiKey } = getServerSecrets();
  if (!geminiApiKey && !groqApiKey) {
    return fallbackQueries;
  }

  const deadlineAt = Date.now() + QUERY_REWRITE_TOTAL_TIMEOUT_MS;
  const prompt = buildQueryRewritePrompt(input);

  const runWithRemainingBudget = async <T>(
    executor: (abortSignal: AbortSignal) => Promise<T>
  ): Promise<T | null> => {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 120 || input.signal?.aborted) {
      return null;
    }
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    input.signal?.addEventListener('abort', forwardAbort, { once: true });
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error('search_query_rewrite_timeout_2s'));
      }, remainingMs);
    });
    timeoutPromise.catch(() => {});

    try {
      return await Promise.race([executor(controller.signal), timeoutPromise]);
    } catch {
      return null;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      input.signal?.removeEventListener('abort', forwardAbort);
    }
  };

  // Primary ultra-fast cleaner: Gemini 3.5 Flash-Lite
  if (geminiApiKey) {
    const geminiQueries = await runWithRemainingBudget(async (abortSignal) => {
      const ai = new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
      const response = await ai.models.generateContent({
        model: QUERY_REWRITE_GEMINI_MODEL,
        contents: prompt,
        config: {
          abortSignal,
          temperature: 0.1,
          maxOutputTokens: 120,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              queries: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['queries'],
          },
        },
      });
      return parseRewrittenQueriesJson(response.text ?? '');
    });

    if (geminiQueries && geminiQueries.length > 0) {
      return geminiQueries;
    }
  }

  // Secondary ultra-fast cleaner: Groq openai/gpt-oss-20b (within remaining 2s budget)
  if (groqApiKey && Date.now() < deadlineAt - 150) {
    const groqQueries = await runWithRemainingBudget(async (abortSignal) => {
      const response = await fetch(GROQ_CHAT_COMPLETIONS_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqApiKey}`,
        },
        body: JSON.stringify({
          model: QUERY_REWRITE_GROQ_MODEL,
          temperature: 0.1,
          max_tokens: 140,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: 'You output only valid JSON of the form {"queries": ["..."]}.',
            },
            {
              role: 'user',
              content: prompt,
            },
          ],
        }),
        signal: abortSignal,
      });
      if (!response.ok) {
        return [];
      }
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data?.choices?.[0]?.message?.content ?? '';
      return parseRewrittenQueriesJson(content);
    });

    if (groqQueries && groqQueries.length > 0) {
      return groqQueries;
    }
  }

  return fallbackQueries;
}

