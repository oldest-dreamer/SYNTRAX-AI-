import {
  loadStudyBrainFileChunks,
  type StudyBrainChunk,
  type StudyBrainFileRecord,
  type StudyBrainFileSummary,
} from './studyBrainClient';
import { resolveHistoryAwareBookSearchQuery } from './pdfStudyEngine';

export const STUDY_BRAIN_TARGETED_MAX_CHARS = 14_000;
export const STUDY_BRAIN_OVERVIEW_MAX_CHARS = 28_000;
export const STUDY_BRAIN_RETRIEVAL_MAX_CHARS = STUDY_BRAIN_OVERVIEW_MAX_CHARS;
export const STUDY_BRAIN_TOP_K_CHUNKS = 6;
export const STUDY_BRAIN_OVERVIEW_TOP_K_CHUNKS = 10;

const AUTO_SEARCH_MIN_TOP_SCORE = 11.5;
const AUTO_SEARCH_STRONG_SINGLE_SCORE = 15.0;
const AUTO_SEARCH_MIN_SUM_TOP3 = 20.0;
const TARGETED_OUTLINE_MAX_ENTRIES = 18;
const TARGETED_OUTLINE_MAX_CHARS = 1_400;
const OVERVIEW_OUTLINE_MAX_CHARS = 4_200;

const BM25_K1 = 1.5;
const BM25_B = 0.75;
const RRF_K = 60;
const MAX_HYBRID_EMBED_CANDIDATES = 48;
const HYBRID_BM25_CANDIDATE_POOL = 24;
const EMBED_RANK_TIMEOUT_MS = 8_000;
const STRICT_MIN_EMBED_SIMILARITY = 0.56;
const STRICT_HYBRID_EMBED_FLOOR = 0.42;
const STRICT_MIN_BM25_SINGLE_TERM = 6.0;
const STRICT_MIN_BM25_MULTI_TERM = 3.5;
const STRICT_STRONG_BM25_SCORE = 11.0;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'while',
  'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with', 'about', 'as',
  'into', 'like', 'through', 'after', 'over', 'between', 'out', 'against',
  'during', 'without', 'before', 'under', 'around', 'among', 'is', 'am', 'are',
  'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
  'i', 'me', 'my', 'we', 'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her',
  'it', 'its', 'they', 'them', 'their', 'this', 'that', 'these', 'those',
  'what', 'which', 'who', 'whom', 'whose', 'where', 'why', 'how',
  'please', 'explain', 'tell', 'give', 'show', 'help', 'understand', 'define',
  'solve', 'solving', 'solved', 'question', 'questions', 'answer', 'answers',
  'book', 'books', 'textbook', 'textbooks', 'pdf', 'pdfs', 'slides', 'slide',
  'notes', 'note', 'document', 'documents', 'doc', 'file', 'files', 'paper',
  'sheet', 'attached', 'uploaded', 'using', 'use', 'based', 'according',
  'find', 'search', 'check', 'read', 'previous', 'earlier', 'above', 'same',
]);

export interface IndexedChunk {
  chunk: StudyBrainChunk;
  tokens: string[];
  tf: Map<string, number>;
  headingTokens: Set<string>;
  lowerText: string;
  lowerHeading: string;
}

export interface CachedStudyBrainFileIndex {
  uid: string;
  fileId: string;
  updatedAt: string;
  title: string;
  subjectTag: string;
  fileType: string;
  charCount: number;
  pageCount: number;
  tocOutline: string[];
  chunks: IndexedChunk[];
  docFreq: Map<string, number>;
  avgChunkLen: number;
}

export interface StudyBrainSearchHit {
  fileId: string;
  fileTitle: string;
  chunk: StudyBrainChunk;
  score: number;
  bm25Score?: number;
  embeddingSimilarity?: number;
  bm25Rank?: number;
  embeddingRank?: number;
  snippet: string;
}

export interface RetrievedStudyBrainContext {
  mode: 'overview' | 'targeted';
  fileId: string;
  fileTitle: string;
  label: string;
  content: string;
  matchedChunks: number;
  topScore: number;
  topEmbeddingSimilarity?: number;
  usedEmbeddings?: boolean;
  hasStrongMatch: boolean;
}

/**
 * In-memory per-session cache so follow-up questions against large 300-600 page PDFs
 * never re-fetch shards from Firestore.
 */
const sessionIndexCache = new Map<string, CachedStudyBrainFileIndex>();

function getCacheKey(uid: string, fileId: string): string {
  return `${uid}::${fileId}`;
}

export function invalidateStudyBrainCache(uid: string, fileId: string): void {
  sessionIndexCache.delete(getCacheKey(uid, fileId));
}

export function primeStudyBrainCacheFromRecord(
  uid: string,
  record: StudyBrainFileRecord
): CachedStudyBrainFileIndex {
  const index = buildFileIndex(uid, record, record.chunks);
  sessionIndexCache.set(getCacheKey(uid, record.id), index);
  return index;
}

/**
 * Tokenizes English, code symbols, numbers, and Bangla/Unicode words cleanly.
 */
export function tokenizeText(raw: string): string[] {
  const lower = raw.toLowerCase();
  const matches = lower.match(/[\p{L}\p{N}]+/gu);
  if (!matches) return [];
  const tokens: string[] = [];
  for (const tok of matches) {
    if (tok.length <= 1 && !/^\d$/.test(tok)) continue;
    if (STOP_WORDS.has(tok)) continue;
    tokens.push(tok);
  }
  return tokens;
}

function buildFileIndex(
  uid: string,
  meta: {
    id: string;
    updatedAt: string;
    title: string;
    subjectTag: string;
    fileType: string;
    charCount: number;
    pageCount: number;
    tocOutline: string[];
  },
  rawChunks: StudyBrainChunk[]
): CachedStudyBrainFileIndex {
  const docFreq = new Map<string, number>();
  let totalTokens = 0;

  const indexedChunks: IndexedChunk[] = rawChunks.map((chunk) => {
    const tokens = tokenizeText(chunk.text);
    const combinedHeading =
      chunk.chapterHeading && chunk.chapterHeading !== chunk.heading
        ? `${chunk.chapterHeading} ${chunk.heading}`.trim()
        : chunk.chapterHeading || chunk.heading;
    const headingTokens = new Set(tokenizeText(combinedHeading));
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    const seen = new Set<string>([...tf.keys(), ...headingTokens]);
    for (const tok of seen) {
      docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
    }
    totalTokens += tokens.length;

    return {
      chunk,
      tokens,
      tf,
      headingTokens,
      lowerText: chunk.text.toLowerCase(),
      lowerHeading: combinedHeading.toLowerCase(),
    };
  });

  const avgChunkLen = indexedChunks.length > 0 ? totalTokens / indexedChunks.length : 1;

  return {
    uid,
    fileId: meta.id,
    updatedAt: meta.updatedAt,
    title: meta.title,
    subjectTag: meta.subjectTag,
    fileType: meta.fileType,
    charCount: meta.charCount,
    pageCount: meta.pageCount,
    tocOutline: meta.tocOutline,
    chunks: indexedChunks,
    docFreq,
    avgChunkLen,
  };
}

/**
 * Loads and indexes all shards for a Study Brain file once per session, then serves
 * all follow-up queries instantaneously from memory.
 */
export async function ensureStudyBrainFileIndexed(
  uid: string,
  summary: Pick<StudyBrainFileSummary, 'id' | 'updatedAt' | 'shardCount'>
): Promise<CachedStudyBrainFileIndex> {
  const key = getCacheKey(uid, summary.id);
  const existing = sessionIndexCache.get(key);
  if (existing && (!summary.updatedAt || existing.updatedAt === summary.updatedAt)) {
    return existing;
  }

  const { record, chunks } = await loadStudyBrainFileChunks(
    uid,
    summary.id,
    summary.shardCount
  );
  const index = buildFileIndex(uid, record, chunks);
  sessionIndexCache.set(key, index);
  return index;
}

const TARGETED_STRUCTURAL_REF_REGEX =
  /\b(?:week|chapter|ch\.?|unit|module|lecture|lesson|part|section|sec\.?|appendix|lab|topic|page|pages|pg\.?|p\.?|pp\.?)\s*(?:#\s*)?(?:\d+(?:\.\d+)?(?:\s*[-–—]\s*\d+)?|[ivxlcdm]+)\b/i;

const BROAD_OVERVIEW_REGEX =
  /\b(summarize|summarise|summary|overview|tell me about|structure|table of contents|toc|what is in this|what's in this|whats in this|what does this (?:book|pdf|pack|file|doc|document|note|notes|slides) cover|what topics|all chapters|all weeks|full breakdown|concept breakdown|outline of|big picture|give me a breakdown|study guide for this|entire book|whole book|whole pdf)\b|(?:সারাংশ|সংক্ষিপ্তসার|সূচিপত্র|কী কী আছে|পুরো বই)/i;

/**
 * Distinguishes broad whole-document overview prompts from targeted questions
 * about a specific week, chapter, page number, formula, or concept.
 */
export function isBroadOverviewQuery(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;

  // If the user explicitly names a specific week/chapter/page/section, treat as targeted!
  if (TARGETED_STRUCTURAL_REF_REGEX.test(trimmed)) {
    return false;
  }

  return BROAD_OVERVIEW_REGEX.test(trimmed);
}

/**
 * Returns the token-safe character budget for a Study Brain query:
 * - Targeted questions: ~14,000 chars (top 6 chunks + compact outline)
 * - Explicit overview/summary/TOC requests: up to 28,000 chars
 */
export function getStudyBrainBudgetForQuery(query: string): number {
  return isBroadOverviewQuery(query)
    ? STUDY_BRAIN_OVERVIEW_MAX_CHARS
    : STUDY_BRAIN_TARGETED_MAX_CHARS;
}

const AUTO_SEARCH_CASUAL_REGEX =
  /^(?:hi+|hey+|hello+|yo+|sup|hii+|assalam\w*(?:\s+alaikum)?|salam|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you\??|how'?s\s+it\s+going\??|what'?s\s+up\??|who\s+are\s+you\??|what\s+can\s+you\s+do\??|thanks?(?:\s+you)?|ty|ok(?:ay)?|cool|nice|great|sure|got\s+it|bye|goodbye|kemon\s+(?:acho|achen|aso)\??|ki\s+khobor\??|dhonnobad|tumi\s+ke\??|apni\s+ke\??|হাই|হ্যালো|সালাম|আসসালামু\s+আলাইকুম|কেমন\s+আছো\??|কেমন\s+আছেন\??|ধন্যবাদ|তুমি\s+কে\??)[\s!?.]*$/iu;

const AUTO_SEARCH_GENERAL_WORLD_NEWS_REGEX =
  /\b(?:latest\s+news|breaking\s+news|today'?s\s+news|world\s+news|current\s+events|headlines|trending\s+today|weather\s+(?:in|today|tomorrow|forecast)|stock\s+price|share\s+price|crypto\s+price|bitcoin\s+price|exchange\s+rate|cricket\s+(?:score|match)|football\s+(?:score|match)|who\s+won\s+(?:the|today|yesterday)|president\s+of|prime\s+minister\s+of|capital\s+of|population\s+of|what\s+happened\s+(?:today|yesterday|in\s+the\s+world)|tell\s+me\s+a\s+joke)\b/i;

const EXPLICIT_STUDY_BRAIN_REF_REGEX =
  /\b(?:study\s*brain|my\s+(?:book|books|pdf|pdfs|pack|notes?|file|files|slides|textbook)|this\s+(?:book|pdf|pack|file|notes?|slides|textbook)|saved\s+(?:notes?|files?|pdf))\b/i;

function countQueryWords(query: string): number {
  const words = query.trim().match(/[\p{L}\p{N}]+/gu);
  return words ? words.length : 0;
}

function findExplicitlyNamedFiles<
  T extends Pick<StudyBrainFileSummary, 'id' | 'title' | 'subjectTag'>,
>(query: string, files: T[]): T[] {
  const lowerQuery = query.toLowerCase();
  return files.filter((f) => {
    const cleanTitle = f.title.toLowerCase().replace(/\.[a-z0-9]{1,5}$/, '').trim();
    const titleTokens = tokenizeText(cleanTitle).filter((t) => t.length >= 3);
    const subjectTokens = tokenizeText(f.subjectTag || '').filter((t) => t.length >= 3);
    const directTitleMatch = cleanTitle.length >= 4 && lowerQuery.includes(cleanTitle);
    const tokenHits = titleTokens.filter((t) => lowerQuery.includes(t)).length;
    const subjectHit = subjectTokens.some((t) => lowerQuery.includes(t));
    return directTitleMatch || (titleTokens.length >= 2 && tokenHits >= 2) || subjectHit;
  });
}

/**
 * Prevents Auto-search Study Brain from firing on casual greetings, general news/world
 * questions, or short (<4-word) prompts that do not reference any saved file title/subject.
 */
export function shouldSkipAutoSearch(
  query: string,
  files: Array<Pick<StudyBrainFileSummary, 'id' | 'title' | 'subjectTag'>>
): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;

  const explicitlyNamed = findExplicitlyNamedFiles(trimmed, files);
  if (explicitlyNamed.length > 0 || EXPLICIT_STUDY_BRAIN_REF_REGEX.test(trimmed)) {
    return false;
  }

  if (AUTO_SEARCH_CASUAL_REGEX.test(trimmed)) {
    return true;
  }

  if (AUTO_SEARCH_GENERAL_WORLD_NEWS_REGEX.test(trimmed)) {
    return true;
  }

  if (countQueryWords(trimmed) < 4) {
    return true;
  }

  const tokens = Array.from(new Set(tokenizeText(trimmed)));
  if (tokens.length < 2 && !TARGETED_STRUCTURAL_REF_REGEX.test(trimmed)) {
    return true;
  }

  return false;
}

interface ParsedStructuralHints {
  explicitPages: number[];
  structuralPhrases: string[];
  structuralRegexes: RegExp[];
}

function parseStructuralHints(query: string): ParsedStructuralHints {
  const explicitPages: number[] = [];
  const structuralPhrases: string[] = [];
  const structuralRegexes: RegExp[] = [];

  // Match page references: "page 158", "p. 158", "pages 130-135", "pp. 40-45"
  const pageRegex = /\b(?:pages?|pg\.?|pp?\.?)\s*(\d{1,4})(?:\s*[-–—]\s*(\d{1,4}))?/gi;
  let match: RegExpExecArray | null;
  while ((match = pageRegex.exec(query)) !== null) {
    const startPage = Number.parseInt(match[1], 10);
    const endPage = match[2] ? Number.parseInt(match[2], 10) : startPage;
    if (Number.isFinite(startPage) && startPage > 0) {
      const clampedEnd = Math.min(startPage + 25, Math.max(startPage, endPage));
      for (let p = startPage; p <= clampedEnd; p++) {
        explicitPages.push(p);
      }
    }
  }

  // Match week/chapter/unit/module/lecture/section references: "Week 11", "Chapter 4", "Section 3.2"
  const structRegex =
    /\b(week|chapter|ch\.?|unit|module|lecture|lesson|part|section|sec\.?|appendix|lab|topic)\s*(?:#\s*)?(\d+(?:\.\d+)?|[ivxlcdm]+)\b/gi;
  while ((match = structRegex.exec(query)) !== null) {
    const rawKind = match[1].toLowerCase().replace(/\.$/, '');
    const kind = rawKind === 'ch' ? 'chapter' : rawKind === 'sec' ? 'section' : rawKind;
    const num = match[2].toLowerCase();
    const phrase = `${kind} ${num}`;
    structuralPhrases.push(phrase);
    const escapedNum = num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    structuralRegexes.push(new RegExp(`\\b${kind}\\.?\\s*${escapedNum}\\b`, 'i'));
  }

  return { explicitPages, structuralPhrases, structuralRegexes };
}

/**
 * Infers page ranges from `tocOutline` when the user mentions e.g. "Week 11" or "Chapter 4",
 * so every page belonging to that chapter/week gets boosted even if the heading only appears
 * on the chapter's opening page.
 */
function inferTocPageRangesForQuery(
  tocOutline: string[],
  structuralRegexes: RegExp[]
): Array<{ start: number; end: number }> {
  if (tocOutline.length === 0 || structuralRegexes.length === 0) {
    return [];
  }

  const tocWithPages = tocOutline.map((entry) => {
    const pMatch = /\(p\.\s*(\d+)\)\s*$/i.exec(entry);
    return {
      entry,
      page: pMatch ? Number.parseInt(pMatch[1], 10) : null,
    };
  });

  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < tocWithPages.length; i++) {
    const item = tocWithPages[i];
    if (item.page === null) continue;
    if (structuralRegexes.some((rx) => rx.test(item.entry))) {
      // Find next TOC entry on a strictly later page to bound this chapter/week
      let endPage = item.page + 20;
      for (let j = i + 1; j < tocWithPages.length; j++) {
        const nextPage = tocWithPages[j].page;
        if (nextPage !== null && nextPage > item.page) {
          endPage = Math.max(item.page, nextPage - 1);
          break;
        }
      }
      ranges.push({ start: item.page, end: endPage });
    }
  }

  return ranges;
}

function extractQueryPhrases(query: string): string[] {
  const phrases: string[] = [];
  // Explicit quoted phrases
  const quoteRegex = /"([^"]{3,80})"/g;
  let m: RegExpExecArray | null;
  while ((m = quoteRegex.exec(query)) !== null) {
    phrases.push(m[1].trim().toLowerCase());
  }

  // Meaningful bigrams & trigrams from query tokens
  const tokens = tokenizeText(query);
  for (let i = 0; i + 1 < tokens.length && phrases.length < 10; i++) {
    phrases.push(`${tokens[i]} ${tokens[i + 1]}`);
  }
  return phrases;
}

function buildMatchSnippet(chunkText: string, queryTokens: string[], maxLen = 220): string {
  const cleaned = chunkText.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;

  const lower = cleaned.toLowerCase();
  let bestPos = -1;
  for (const tok of queryTokens) {
    const pos = lower.indexOf(tok);
    if (pos !== -1 && (bestPos === -1 || pos < bestPos)) {
      bestPos = pos;
    }
  }

  if (bestPos === -1) {
    return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, bestPos - 60);
  const end = Math.min(cleaned.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < cleaned.length ? '…' : '';
  return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}

/**
 * Scores every chunk in an indexed Study Brain file with Okapi BM25 + boosts for:
 * - exact phrases
 * - explicit Week / Chapter / Section / Page references (including TOC-inferred page ranges)
 * - matching section headings
 */
export function searchIndexedFileBM25(
  index: CachedStudyBrainFileIndex,
  query: string,
  topK = STUDY_BRAIN_TOP_K_CHUNKS
): StudyBrainSearchHit[] {
  if (index.chunks.length === 0) return [];

  const queryTokens = tokenizeText(query);
  const uniqueQueryTokens = Array.from(new Set(queryTokens));
  const hints = parseStructuralHints(query);
  const tocRanges = inferTocPageRangesForQuery(index.tocOutline, hints.structuralRegexes);
  const phrases = extractQueryPhrases(query);
  const N = index.chunks.length;

  const scored: Array<{ chunk: StudyBrainChunk; score: number }> = [];

  for (const item of index.chunks) {
    let score = 0;
    const dl = item.tokens.length || 1;

    // 1. Standard Okapi BM25 score across chunk body tokens
    for (const term of uniqueQueryTokens) {
      const df = index.docFreq.get(term) ?? 0;
      if (df === 0) continue;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));

      const tf = item.tf.get(term) ?? 0;
      if (tf > 0) {
        const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (dl / index.avgChunkLen));
        score += idf * ((tf * (BM25_K1 + 1)) / denom);
      }

      // Heading term match boost (2.5x IDF weight)
      if (item.headingTokens.has(term)) {
        score += idf * 2.5;
      }
    }

    // 2. Exact phrase boost
    for (const phrase of phrases) {
      if (phrase.length >= 4) {
        if (item.lowerHeading.includes(phrase)) {
          score += 9;
        } else if (item.lowerText.includes(phrase)) {
          score += 5;
        }
      }
    }

    // 3. Explicit page number match boost (e.g. "Page 158")
    for (const targetPage of hints.explicitPages) {
      if (item.chunk.pageStart <= targetPage && targetPage <= item.chunk.pageEnd) {
        score += 24;
      } else if (
        Math.abs(item.chunk.pageStart - targetPage) <= 1 ||
        Math.abs(item.chunk.pageEnd - targetPage) <= 1
      ) {
        score += 7;
      }
    }

    // 4. Explicit structural reference boost (e.g. "Week 11", "Chapter 4")
    for (const rx of hints.structuralRegexes) {
      if (rx.test(item.chunk.heading)) {
        score += 18;
      }
      if (rx.test(item.chunk.text)) {
        score += 10;
      }
    }

    // 5. TOC-inferred chapter/week page span boost
    for (const range of tocRanges) {
      if (item.chunk.pageEnd >= range.start && item.chunk.pageStart <= range.end) {
        score += 14;
      }
    }

    if (score > 0) {
      scored.push({ chunk: item.chunk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.chunk.index - b.chunk.index);

  return scored.slice(0, topK).map((entry) => ({
    fileId: index.fileId,
    fileTitle: index.title,
    chunk: entry.chunk,
    score: entry.score,
    snippet: buildMatchSnippet(entry.chunk.text, uniqueQueryTokens),
  }));
}

/**
 * Runs instant in-file search for the Study Brain card "Search inside file" UI.
 */
export async function searchInsideStudyBrainFile(
  uid: string,
  summary: StudyBrainFileSummary,
  query: string,
  limit = 8
): Promise<StudyBrainSearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const index = await ensureStudyBrainFileIndexed(uid, summary);
  return searchIndexedFileBM25(index, trimmed, limit);
}

export function formatBookCitationName(title: string): string {
  const cleaned = title
    .replace(/\.(?:pdf|txt|md|markdown|csv|json)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || title.trim() || 'Notes';
}

function formatChunkForContext(chunk: StudyBrainChunk, bookTitle?: string): string {
  const bookName = bookTitle ? formatBookCitationName(bookTitle) : '';
  const primaryPage =
    chunk.pageNumber > 0
      ? chunk.pageNumber
      : chunk.pageStart > 0
        ? chunk.pageStart
        : 1;
  const citeTag = bookName
    ? `[${bookName}, p. ${primaryPage}]`
    : `[Page ${primaryPage}]`;
  const spanSuffix =
    chunk.pageEnd > primaryPage ? ` (pp. ${primaryPage}-${chunk.pageEnd})` : '';
  const chapterText = chunk.chapterHeading?.trim() || chunk.heading?.trim() || '';
  const chapterSuffix = chapterText ? ` | Chapter: ${chapterText}` : '';
  const sectionSuffix =
    chunk.heading?.trim() &&
    chunk.chapterHeading?.trim() &&
    chunk.heading.trim().toLowerCase() !== chunk.chapterHeading.trim().toLowerCase()
      ? ` | Section: ${chunk.heading.trim()}`
      : '';
  const headerLine = `${citeTag}${spanSuffix}${chapterSuffix}${sectionSuffix}`.trim();
  const body = chunk.text.trim();
  return headerLine ? `${headerLine}\n${body}` : body;
}

function formatDocumentHeader(
  index: CachedStudyBrainFileIndex,
  retrievalModeLabel: string,
  options?: { compactOutline?: boolean; queryTokens?: string[] }
): string {
  const lines: string[] = [
    `AI_STUDY_BRAIN File: ${index.title}`,
  ];
  if (index.subjectTag) {
    lines.push(`Subject: ${index.subjectTag}`);
  }
  lines.push(
    `Type: ${index.fileType.toUpperCase()} | Pages: ${index.pageCount || 1} | Total Chunks: ${index.chunks.length} | Length: ${index.charCount.toLocaleString()} chars`
  );
  lines.push(`Retrieval Mode: ${retrievalModeLabel}`);

  if (index.tocOutline.length > 0) {
    const compact = Boolean(options?.compactOutline);
    const maxChars = compact ? TARGETED_OUTLINE_MAX_CHARS : OVERVIEW_OUTLINE_MAX_CHARS;
    let selectedEntries = index.tocOutline;

    if (compact && index.tocOutline.length > TARGETED_OUTLINE_MAX_ENTRIES) {
      const qTokens = (options?.queryTokens ?? []).filter((t) => t.length >= 3);
      const matching = qTokens.length > 0
        ? index.tocOutline.filter((entry) => {
            const lower = entry.toLowerCase();
            return qTokens.some((tok) => lower.includes(tok));
          })
        : [];
      const combined: string[] = [];
      const seen = new Set<string>();
      for (const entry of matching) {
        if (combined.length >= TARGETED_OUTLINE_MAX_ENTRIES) break;
        if (!seen.has(entry)) {
          seen.add(entry);
          combined.push(entry);
        }
      }
      for (const entry of index.tocOutline) {
        if (combined.length >= TARGETED_OUTLINE_MAX_ENTRIES) break;
        if (!seen.has(entry)) {
          seen.add(entry);
          combined.push(entry);
        }
      }
      selectedEntries = combined;
    }

    lines.push('');
    lines.push(
      compact
        ? `Compact Outline (${selectedEntries.length} of ${index.tocOutline.length} entries):`
        : `Table of Contents / Detected Outline (${index.tocOutline.length} entries):`
    );
    let outlineChars = 0;
    let shown = 0;
    for (const entry of selectedEntries) {
      const row = `- ${entry}`;
      if (outlineChars + row.length + 1 > maxChars) {
        break;
      }
      lines.push(row);
      outlineChars += row.length + 1;
      shown += 1;
    }
    const omitted = index.tocOutline.length - shown;
    if (omitted > 0) {
      lines.push(`- … (+${omitted} more outline entries)`);
    }
  }

  return lines.join('\n');
}

function selectEvenlyDistributedChunks(
  chunks: IndexedChunk[],
  desiredCount: number
): StudyBrainChunk[] {
  if (chunks.length <= desiredCount) {
    return chunks.map((c) => c.chunk);
  }
  const indices = new Set<number>();
  const lastIdx = chunks.length - 1;
  for (let i = 0; i < desiredCount; i++) {
    const pos = Math.round((i * lastIdx) / (desiredCount - 1));
    indices.add(Math.min(lastIdx, Math.max(0, pos)));
  }
  return Array.from(indices)
    .sort((a, b) => a - b)
    .map((idx) => chunks[idx].chunk);
}

function assembleContextWithBudget(
  header: string,
  orderedChunks: StudyBrainChunk[],
  maxChars: number,
  bookTitle?: string
): { text: string; includedCount: number } {
  const parts: string[] = [header, '', '--- Retrieved Document Excerpts (in reading order) ---'];
  let usedChars = parts.join('\n').length;
  let includedCount = 0;

  for (const chunk of orderedChunks) {
    const formatted = formatChunkForContext(chunk, bookTitle);
    const additionLen = formatted.length + 2;
    if (usedChars + additionLen > maxChars) {
      const remaining = maxChars - usedChars - 40;
      if (includedCount === 0 && remaining > 400) {
        parts.push(`${formatted.slice(0, remaining).trimEnd()}…`);
        includedCount += 1;
      }
      break;
    }
    parts.push(formatted);
    usedChars += additionLen;
    includedCount += 1;
  }

  return {
    text: parts.join('\n\n'),
    includedCount,
  };
}

interface EmbeddingRankEntry {
  id: string;
  rank: number;
  similarity: number;
}

interface HybridCandidateItem {
  id: string;
  fileId: string;
  fileTitle: string;
  index: CachedStudyBrainFileIndex;
  indexedChunk: IndexedChunk;
  bm25Score: number;
  bm25Rank?: number;
}

function buildEmbeddingInputForCandidate(candidate: HybridCandidateItem): string {
  const bookName = formatBookCitationName(candidate.fileTitle);
  const pageNum =
    candidate.indexedChunk.chunk.pageNumber > 0
      ? candidate.indexedChunk.chunk.pageNumber
      : candidate.indexedChunk.chunk.pageStart || 1;
  const chapter =
    candidate.indexedChunk.chunk.chapterHeading ||
    candidate.indexedChunk.chunk.heading ||
    '';
  const prefix = chapter
    ? `[${bookName}, p. ${pageNum}] Chapter: ${chapter}\n`
    : `[${bookName}, p. ${pageNum}]\n`;
  return `${prefix}${candidate.indexedChunk.chunk.text.slice(0, 1_750)}`;
}

async function rankCandidatesWithGeminiEmbeddings(
  query: string,
  candidates: HybridCandidateItem[],
  idToken?: string,
  signal?: AbortSignal
): Promise<{ usedEmbeddings: boolean; rankings: EmbeddingRankEntry[] }> {
  if (!idToken || candidates.length === 0 || !query.trim()) {
    return { usedEmbeddings: false, rankings: [] };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), EMBED_RANK_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const response = await fetch('/api/study-brain/rank-embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        query: query.slice(0, 2_000),
        chunks: candidates.slice(0, MAX_HYBRID_EMBED_CANDIDATES).map((cand) => ({
          id: cand.id,
          text: buildEmbeddingInputForCandidate(cand),
        })),
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return { usedEmbeddings: false, rankings: [] };
    }

    const data = (await response.json()) as {
      unavailable?: boolean;
      rankings?: Array<{ id?: unknown; rank?: unknown; similarity?: unknown }>;
    };

    if (data.unavailable || !Array.isArray(data.rankings) || data.rankings.length === 0) {
      return { usedEmbeddings: false, rankings: [] };
    }

    const parsed: EmbeddingRankEntry[] = [];
    for (const item of data.rankings) {
      if (
        typeof item?.id === 'string' &&
        typeof item?.rank === 'number' &&
        Number.isFinite(item.rank) &&
        typeof item?.similarity === 'number' &&
        Number.isFinite(item.similarity)
      ) {
        parsed.push({
          id: item.id,
          rank: item.rank,
          similarity: item.similarity,
        });
      }
    }

    return {
      usedEmbeddings: parsed.length > 0,
      rankings: parsed,
    };
  } catch {
    return { usedEmbeddings: false, rankings: [] };
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Merges a BM25 lexical ranking and a Gemini embedding semantic ranking using
 * Reciprocal Rank Fusion (RRF, k = 60) and returns the top K (default 6) chunks.
 */
export function mergeWithReciprocalRankFusion(params: {
  candidates: HybridCandidateItem[];
  embeddingRankings: EmbeddingRankEntry[];
  queryTokens: string[];
  topK?: number;
}): StudyBrainSearchHit[] {
  const topK = params.topK ?? STUDY_BRAIN_TOP_K_CHUNKS;
  const embedById = new Map<string, EmbeddingRankEntry>();
  for (const entry of params.embeddingRankings) {
    embedById.set(entry.id, entry);
  }

  const fused: Array<{
    candidate: HybridCandidateItem;
    rrfScore: number;
    embeddingSimilarity?: number;
    embeddingRank?: number;
  }> = [];

  for (const candidate of params.candidates) {
    const bm25Term = candidate.bm25Rank ? 1 / (RRF_K + candidate.bm25Rank) : 0;
    const embedEntry = embedById.get(candidate.id);
    const embedTerm = embedEntry ? 1 / (RRF_K + embedEntry.rank) : 0;
    const rrfScore = bm25Term + embedTerm;

    if (rrfScore > 0) {
      fused.push({
        candidate,
        rrfScore,
        embeddingSimilarity: embedEntry?.similarity,
        embeddingRank: embedEntry?.rank,
      });
    }
  }

  fused.sort(
    (a, b) =>
      b.rrfScore - a.rrfScore ||
      (b.embeddingSimilarity ?? 0) - (a.embeddingSimilarity ?? 0) ||
      b.candidate.bm25Score - a.candidate.bm25Score ||
      a.candidate.indexedChunk.chunk.index - b.candidate.indexedChunk.chunk.index
  );

  return fused.slice(0, topK).map((entry) => ({
    fileId: entry.candidate.fileId,
    fileTitle: entry.candidate.fileTitle,
    chunk: entry.candidate.indexedChunk.chunk,
    score: entry.rrfScore,
    bm25Score: entry.candidate.bm25Score,
    embeddingSimilarity: entry.embeddingSimilarity,
    bm25Rank: entry.candidate.bm25Rank,
    embeddingRank: entry.embeddingRank,
    snippet: buildMatchSnippet(entry.candidate.indexedChunk.chunk.text, params.queryTokens),
  }));
}

function collectHybridCandidatesForFile(
  index: CachedStudyBrainFileIndex,
  query: string,
  maxCandidates = MAX_HYBRID_EMBED_CANDIDATES
): HybridCandidateItem[] {
  const bm25Hits = searchIndexedFileBM25(index, query, Math.min(maxCandidates, HYBRID_BM25_CANDIDATE_POOL));
  const candidates: HybridCandidateItem[] = [];
  const seenIndices = new Set<number>();

  bm25Hits.forEach((hit, rankIdx) => {
    const indexedChunk = index.chunks[hit.chunk.index];
    if (!indexedChunk || seenIndices.has(hit.chunk.index)) return;
    seenIndices.add(hit.chunk.index);
    candidates.push({
      id: `${index.fileId}::${hit.chunk.index}`,
      fileId: index.fileId,
      fileTitle: index.title,
      index,
      indexedChunk,
      bm25Score: hit.score,
      bm25Rank: rankIdx + 1,
    });
  });

  // Also include evenly distributed non-BM25 chunks so Gemini embeddings can rescue
  // semantic matches that use synonyms or different wording from the exact notes.
  const remainingSlots = maxCandidates - candidates.length;
  if (remainingSlots > 0 && seenIndices.size < index.chunks.length) {
    const unseen = index.chunks.filter((c) => !seenIndices.has(c.chunk.index));
    const sampled =
      unseen.length <= remainingSlots
        ? unseen
        : selectEvenlyDistributedChunks(unseen, remainingSlots)
            .map((chunk) => index.chunks[chunk.index])
            .filter((item): item is IndexedChunk => Boolean(item));

    for (const item of sampled) {
      if (seenIndices.has(item.chunk.index)) continue;
      seenIndices.add(item.chunk.index);
      candidates.push({
        id: `${index.fileId}::${item.chunk.index}`,
        fileId: index.fileId,
        fileTitle: index.title,
        index,
        indexedChunk: item,
        bm25Score: 0,
      });
    }
  }

  return candidates;
}

function countDistinctQueryMatches(
  index: CachedStudyBrainFileIndex,
  chunkIndex: number,
  queryTokens: string[]
): number {
  const item = index.chunks[chunkIndex];
  if (!item || queryTokens.length === 0) return 0;
  let count = 0;
  for (const tok of queryTokens) {
    if ((item.tf.get(tok) ?? 0) > 0 || item.headingTokens.has(tok)) {
      count += 1;
    }
  }
  return count;
}

function evaluateStrongMatch(params: {
  hits: StudyBrainSearchHit[];
  indicesById: Map<string, CachedStudyBrainFileIndex>;
  queryTokens: string[];
  usedEmbeddings: boolean;
}): { hasStrongMatch: boolean; topBm25Score: number; topEmbeddingSimilarity: number } {
  if (params.hits.length === 0) {
    return { hasStrongMatch: false, topBm25Score: 0, topEmbeddingSimilarity: 0 };
  }

  let topBm25Score = 0;
  let topEmbeddingSimilarity = 0;
  let maxDistinctTerms = 0;

  for (const hit of params.hits) {
    const bm25 = hit.bm25Score ?? hit.score;
    if (bm25 > topBm25Score) topBm25Score = bm25;
    if ((hit.embeddingSimilarity ?? 0) > topEmbeddingSimilarity) {
      topEmbeddingSimilarity = hit.embeddingSimilarity ?? 0;
    }
    const idx = params.indicesById.get(hit.fileId);
    if (idx) {
      const distinct = countDistinctQueryMatches(idx, hit.chunk.index, params.queryTokens);
      if (distinct > maxDistinctTerms) maxDistinctTerms = distinct;
    }
  }

  let hasStrongMatch: boolean;
  if (params.usedEmbeddings) {
    hasStrongMatch =
      topEmbeddingSimilarity >= STRICT_MIN_EMBED_SIMILARITY ||
      (topBm25Score >= STRICT_MIN_BM25_SINGLE_TERM &&
        maxDistinctTerms >= 1 &&
        topEmbeddingSimilarity >= STRICT_HYBRID_EMBED_FLOOR) ||
      (topBm25Score >= STRICT_STRONG_BM25_SCORE && maxDistinctTerms >= 2);
  } else {
    hasStrongMatch =
      (topBm25Score >= STRICT_MIN_BM25_SINGLE_TERM && maxDistinctTerms >= 1) ||
      (topBm25Score >= STRICT_MIN_BM25_MULTI_TERM && maxDistinctTerms >= 2);
  }

  return { hasStrongMatch, topBm25Score, topEmbeddingSimilarity };
}

/**
 * Builds smart context for a single Study Brain file given a user prompt (synchronous BM25):
 * - Broad overview prompts ("summarize", "overview", "table of contents"): up to 28,000 chars
 * - Targeted questions: top 6 BM25 chunks sorted in reading order + compact outline (~14,000 chars max)
 */
export function buildContextForIndexedFile(
  index: CachedStudyBrainFileIndex,
  query: string,
  budgetChars?: number
): RetrievedStudyBrainContext {
  const isBroad = isBroadOverviewQuery(query);
  const resolvedBudget =
    budgetChars ?? (isBroad ? STUDY_BRAIN_OVERVIEW_MAX_CHARS : STUDY_BRAIN_TARGETED_MAX_CHARS);

  if (isBroad) {
    const cappedBudget = Math.min(resolvedBudget, STUDY_BRAIN_OVERVIEW_MAX_CHARS);
    const sampledChunks = selectEvenlyDistributedChunks(
      index.chunks,
      STUDY_BRAIN_OVERVIEW_TOP_K_CHUNKS
    );
    const header = formatDocumentHeader(
      index,
      `Broad Overview (outline + ${sampledChunks.length} evenly distributed excerpts spanning pages 1–${index.pageCount || 1})`,
      { compactOutline: false }
    );
    const assembled = assembleContextWithBudget(header, sampledChunks, cappedBudget, index.title);
    return {
      mode: 'overview',
      fileId: index.fileId,
      fileTitle: index.title,
      label: index.title.slice(0, 80),
      content: assembled.text,
      matchedChunks: assembled.includedCount,
      topScore: 100,
      hasStrongMatch: sampledChunks.length > 0,
    };
  }

  const cappedBudget = Math.min(resolvedBudget, STUDY_BRAIN_TARGETED_MAX_CHARS);
  const queryTokens = Array.from(new Set(tokenizeText(query)));
  const hits = searchIndexedFileBM25(index, query, STUDY_BRAIN_TOP_K_CHUNKS);
  let selectedChunks: StudyBrainChunk[];
  let modeLabel: string;
  const topScore = hits[0]?.score ?? 0;

  const quality = evaluateStrongMatch({
    hits,
    indicesById: new Map([[index.fileId, index]]),
    queryTokens,
    usedEmbeddings: false,
  });

  if (hits.length > 0) {
    // Sort top BM25 hits strictly in reading order so multi-page derivations read coherently
    selectedChunks = hits
      .map((h) => h.chunk)
      .sort((a, b) => a.index - b.index);
    modeLabel = `Targeted BM25 Search (top ${selectedChunks.length} matching sections in reading order)`;
  } else {
    // Fallback to evenly distributed samples if query used unusual phrasing with 0 lexical hits
    selectedChunks = selectEvenlyDistributedChunks(index.chunks, STUDY_BRAIN_TOP_K_CHUNKS);
    modeLabel = `Compact Outline + Representative Sample (${selectedChunks.length} distributed sections)`;
  }

  const header = formatDocumentHeader(index, modeLabel, {
    compactOutline: true,
    queryTokens,
  });
  const assembled = assembleContextWithBudget(header, selectedChunks, cappedBudget, index.title);

  return {
    mode: 'targeted',
    fileId: index.fileId,
    fileTitle: index.title,
    label: index.title.slice(0, 80),
    content: assembled.text,
    matchedChunks: assembled.includedCount,
    topScore,
    usedEmbeddings: false,
    hasStrongMatch: quality.hasStrongMatch,
  };
}

/**
 * Runs hybrid retrieval (BM25 + Gemini embeddings merged via Reciprocal Rank Fusion)
 * for a single indexed Study Brain file, returning the top 6 chunks.
 */
export async function buildHybridContextForIndexedFile(params: {
  index: CachedStudyBrainFileIndex;
  query: string;
  budgetChars?: number;
  idToken?: string;
  strictNotesOnly?: boolean;
  signal?: AbortSignal;
}): Promise<RetrievedStudyBrainContext> {
  const { index, query, budgetChars, idToken, strictNotesOnly, signal } = params;
  const isBroad = isBroadOverviewQuery(query);
  if (isBroad) {
    return buildContextForIndexedFile(index, query, budgetChars);
  }

  const cappedBudget = Math.min(
    budgetChars ?? STUDY_BRAIN_TARGETED_MAX_CHARS,
    STUDY_BRAIN_TARGETED_MAX_CHARS
  );
  const queryTokens = Array.from(new Set(tokenizeText(query)));
  const candidates = collectHybridCandidatesForFile(index, query, MAX_HYBRID_EMBED_CANDIDATES);

  const embedResult = await rankCandidatesWithGeminiEmbeddings(
    query,
    candidates,
    idToken,
    signal
  );

  const fusedHits = embedResult.usedEmbeddings
    ? mergeWithReciprocalRankFusion({
        candidates,
        embeddingRankings: embedResult.rankings,
        queryTokens,
        topK: STUDY_BRAIN_TOP_K_CHUNKS,
      })
    : searchIndexedFileBM25(index, query, STUDY_BRAIN_TOP_K_CHUNKS);

  const quality = evaluateStrongMatch({
    hits: fusedHits,
    indicesById: new Map([[index.fileId, index]]),
    queryTokens,
    usedEmbeddings: embedResult.usedEmbeddings,
  });

  if (strictNotesOnly && !quality.hasStrongMatch) {
    return {
      mode: 'targeted',
      fileId: index.fileId,
      fileTitle: index.title,
      label: index.title.slice(0, 80),
      content: '',
      matchedChunks: 0,
      topScore: quality.topBm25Score,
      topEmbeddingSimilarity: quality.topEmbeddingSimilarity,
      usedEmbeddings: embedResult.usedEmbeddings,
      hasStrongMatch: false,
    };
  }

  let selectedChunks: StudyBrainChunk[];
  let modeLabel: string;

  if (fusedHits.length > 0) {
    selectedChunks = fusedHits
      .map((h) => h.chunk)
      .sort((a, b) => a.index - b.index);
    modeLabel = embedResult.usedEmbeddings
      ? `Hybrid BM25 + Semantic Embeddings (RRF top ${selectedChunks.length} chunks in reading order)`
      : `Targeted BM25 Search (top ${selectedChunks.length} matching sections in reading order)`;
  } else {
    selectedChunks = selectEvenlyDistributedChunks(index.chunks, STUDY_BRAIN_TOP_K_CHUNKS);
    modeLabel = `Compact Outline + Representative Sample (${selectedChunks.length} distributed sections)`;
  }

  const header = formatDocumentHeader(index, modeLabel, {
    compactOutline: true,
    queryTokens,
  });
  const assembled = assembleContextWithBudget(header, selectedChunks, cappedBudget, index.title);

  return {
    mode: 'targeted',
    fileId: index.fileId,
    fileTitle: index.title,
    label: index.title.slice(0, 80),
    content: assembled.text,
    matchedChunks: assembled.includedCount,
    topScore: quality.topBm25Score,
    topEmbeddingSimilarity: quality.topEmbeddingSimilarity,
    usedEmbeddings: embedResult.usedEmbeddings,
    hasStrongMatch: quality.hasStrongMatch,
  };
}

/**
 * Retrieves smart context for one or more attached Study Brain files using
 * Hybrid BM25 + Gemini embeddings + Reciprocal Rank Fusion (top 6 chunks).
 */
export async function retrieveForAttachedStudyBrainFiles(params: {
  uid: string;
  query: string;
  priorUserPrompts?: readonly string[];
  files: Array<Pick<StudyBrainFileSummary, 'id' | 'updatedAt' | 'shardCount'>>;
  totalBudgetChars?: number;
  idToken?: string;
  strictNotesOnly?: boolean;
  signal?: AbortSignal;
}): Promise<Map<string, RetrievedStudyBrainContext>> {
  const results = new Map<string, RetrievedStudyBrainContext>();
  if (params.files.length === 0) return results;

  const effectiveQuery = isBroadOverviewQuery(params.query)
    ? params.query
    : resolveHistoryAwareBookSearchQuery(params.query, params.priorUserPrompts);
  const queryCap = getStudyBrainBudgetForQuery(effectiveQuery);
  const totalBudget = Math.min(params.totalBudgetChars ?? queryCap, queryCap);
  const perFileBudget = Math.max(4_500, Math.floor(totalBudget / params.files.length));

  const indices = await Promise.all(
    params.files.map(async (f) => {
      try {
        return await ensureStudyBrainFileIndexed(params.uid, f);
      } catch (err) {
        console.warn(`[StudyBrainSearch] Could not index file ${f.id}:`, err);
        return null;
      }
    })
  );

  for (const idx of indices) {
    if (!idx) continue;
    const retrieved = await buildHybridContextForIndexedFile({
      index: idx,
      query: effectiveQuery,
      budgetChars: perFileBudget,
      idToken: params.idToken,
      strictNotesOnly: params.strictNotesOnly,
      signal: params.signal,
    });
    results.set(idx.fileId, retrieved);
  }

  return results;
}

/**
 * Auto-searches across saved AI_STUDY_BRAIN files using BM25 + Gemini embeddings
 * merged via Reciprocal Rank Fusion (top 6 chunks).
 * - In normal opt-in Auto-search mode: skips casual/general-news/<4-word prompts and enforces strict thresholds.
 * - In strictNotesOnly ("Answer only from my notes") mode: searches the vault even for short queries,
 *   and returns [] if no chunk matches well so the nex lane replies "I could not find this in your notes."
 */
export async function autoSearchStudyBrainVault(params: {
  uid: string;
  query: string;
  files: Array<Pick<StudyBrainFileSummary, 'id' | 'title' | 'subjectTag' | 'updatedAt' | 'shardCount'>>;
  totalBudgetChars?: number;
  idToken?: string;
  strictNotesOnly?: boolean;
  signal?: AbortSignal;
}): Promise<RetrievedStudyBrainContext[]> {
  if (params.files.length === 0 || !params.query.trim()) {
    return [];
  }

  if (!params.strictNotesOnly && shouldSkipAutoSearch(params.query, params.files)) {
    return [];
  }

  const queryCap = getStudyBrainBudgetForQuery(params.query);
  const totalBudget = Math.min(params.totalBudgetChars ?? queryCap, queryCap);
  const isBroad = isBroadOverviewQuery(params.query);
  const explicitlyNamedFiles = findExplicitlyNamedFiles(params.query, params.files);

  if (isBroad && explicitlyNamedFiles.length > 0) {
    const targetFiles = explicitlyNamedFiles.slice(0, 2);
    const map = await retrieveForAttachedStudyBrainFiles({
      uid: params.uid,
      query: params.query,
      files: targetFiles,
      totalBudgetChars: totalBudget,
      idToken: params.idToken,
      strictNotesOnly: params.strictNotesOnly,
      signal: params.signal,
    });
    return Array.from(map.values()).filter((item) => !params.strictNotesOnly || item.hasStrongMatch);
  }

  // Index up to 15 most-recently-updated files (already cached after first load)
  const candidates = params.files.slice(0, 15);
  const indexed = (
    await Promise.all(
      candidates.map(async (f) => {
        try {
          return await ensureStudyBrainFileIndexed(params.uid, f);
        } catch {
          return null;
        }
      })
    )
  ).filter((item): item is CachedStudyBrainFileIndex => item !== null);

  if (indexed.length === 0) {
    return [];
  }

  // If broad overview and user explicitly mentions "study brain", "my book", "my notes", "my pdf", "this pack"
  if (
    isBroad &&
    (EXPLICIT_STUDY_BRAIN_REF_REGEX.test(params.query) || params.strictNotesOnly)
  ) {
    const picked = indexed.slice(0, 2);
    const perFileBudget = Math.floor(totalBudget / picked.length);
    return picked.map((idx) => buildContextForIndexedFile(idx, params.query, perFileBudget));
  }

  // Build global BM25 + diverse candidate pool across indexed vault files
  const queryTokens = Array.from(new Set(tokenizeText(params.query)));
  const explicitlyNamedIds = new Set(explicitlyNamedFiles.map((f) => f.id));
  const hasExplicitFileOrStudyRef =
    explicitlyNamedIds.size > 0 || EXPLICIT_STUDY_BRAIN_REF_REGEX.test(params.query);
  const indicesById = new Map<string, CachedStudyBrainFileIndex>();
  for (const idx of indexed) {
    indicesById.set(idx.fileId, idx);
  }

  const allBm25Hits: Array<{ index: CachedStudyBrainFileIndex; hit: StudyBrainSearchHit }> = [];
  for (const idx of indexed) {
    const hits = searchIndexedFileBM25(idx, params.query, STUDY_BRAIN_TOP_K_CHUNKS * 2);
    for (const hit of hits) {
      allBm25Hits.push({ index: idx, hit });
    }
  }
  allBm25Hits.sort((a, b) => b.hit.score - a.hit.score);

  const hybridPool: HybridCandidateItem[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < allBm25Hits.length && hybridPool.length < HYBRID_BM25_CANDIDATE_POOL; i++) {
    const { index, hit } = allBm25Hits[i];
    const key = `${index.fileId}::${hit.chunk.index}`;
    const indexedChunk = index.chunks[hit.chunk.index];
    if (!indexedChunk || seenKeys.has(key)) continue;
    seenKeys.add(key);
    hybridPool.push({
      id: key,
      fileId: index.fileId,
      fileTitle: index.title,
      index,
      indexedChunk,
      bm25Score: hit.score,
      bm25Rank: hybridPool.length + 1,
    });
  }

  // Fill remaining candidate slots (up to 48) with representative chunks across files so
  // Gemini embeddings can surface semantic matches even when exact keywords differ.
  const remainingSlots = MAX_HYBRID_EMBED_CANDIDATES - hybridPool.length;
  if (remainingSlots > 0) {
    const perFileSample = Math.max(2, Math.floor(remainingSlots / indexed.length));
    for (const idx of indexed) {
      if (hybridPool.length >= MAX_HYBRID_EMBED_CANDIDATES) break;
      const unseen = idx.chunks.filter((c) => !seenKeys.has(`${idx.fileId}::${c.chunk.index}`));
      const sampled =
        unseen.length <= perFileSample
          ? unseen
          : selectEvenlyDistributedChunks(unseen, perFileSample)
              .map((chunk) => idx.chunks[chunk.index])
              .filter((item): item is IndexedChunk => Boolean(item));
      for (const item of sampled) {
        if (hybridPool.length >= MAX_HYBRID_EMBED_CANDIDATES) break;
        const key = `${idx.fileId}::${item.chunk.index}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        hybridPool.push({
          id: key,
          fileId: idx.fileId,
          fileTitle: idx.title,
          index: idx,
          indexedChunk: item,
          bm25Score: 0,
        });
      }
    }
  }

  const embedResult = await rankCandidatesWithGeminiEmbeddings(
    params.query,
    hybridPool,
    params.idToken,
    params.signal
  );

  const topFusedHits: StudyBrainSearchHit[] = embedResult.usedEmbeddings
    ? mergeWithReciprocalRankFusion({
        candidates: hybridPool,
        embeddingRankings: embedResult.rankings,
        queryTokens,
        topK: STUDY_BRAIN_TOP_K_CHUNKS,
      })
    : allBm25Hits.slice(0, STUDY_BRAIN_TOP_K_CHUNKS).map(({ hit }, idx) => ({
        ...hit,
        bm25Score: hit.score,
        bm25Rank: idx + 1,
      }));

  if (topFusedHits.length === 0) {
    return [];
  }

  // Group the top 6 RRF chunks by file while preserving per-file quality checks
  const hitsByFile = new Map<string, StudyBrainSearchHit[]>();
  for (const hit of topFusedHits) {
    const list = hitsByFile.get(hit.fileId) ?? [];
    list.push(hit);
    hitsByFile.set(hit.fileId, list);
  }

  const fileMatches: Array<{
    index: CachedStudyBrainFileIndex;
    hits: StudyBrainSearchHit[];
    bestScore: number;
    topEmbeddingSimilarity: number;
  }> = [];

  for (const [fileId, hits] of hitsByFile.entries()) {
    const idx = indicesById.get(fileId);
    if (!idx) continue;

    const quality = evaluateStrongMatch({
      hits,
      indicesById,
      queryTokens,
      usedEmbeddings: embedResult.usedEmbeddings,
    });

    if (params.strictNotesOnly) {
      if (quality.hasStrongMatch) {
        fileMatches.push({
          index: idx,
          hits,
          bestScore: quality.topBm25Score + quality.topEmbeddingSimilarity * 20,
          topEmbeddingSimilarity: quality.topEmbeddingSimilarity,
        });
      }
      continue;
    }

    const topBm25 = quality.topBm25Score;
    const sumTop3Bm25 = hits
      .slice(0, 3)
      .reduce((acc, h) => acc + (h.bm25Score ?? h.score), 0);
    const maxDistinctTerms = Math.max(
      ...hits.map((h) => countDistinctQueryMatches(idx, h.chunk.index, queryTokens)),
      0
    );

    const isExplicitFile = explicitlyNamedIds.has(idx.fileId);
    const semanticStrong =
      embedResult.usedEmbeddings && quality.topEmbeddingSimilarity >= 0.62;
    const passesThreshold =
      semanticStrong ||
      (isExplicitFile
        ? topBm25 >= 5.0 || (embedResult.usedEmbeddings && quality.topEmbeddingSimilarity >= 0.5)
        : hasExplicitFileOrStudyRef
          ? topBm25 >= 7.5 || (embedResult.usedEmbeddings && quality.topEmbeddingSimilarity >= 0.54)
          : (topBm25 >= AUTO_SEARCH_MIN_TOP_SCORE &&
              sumTop3Bm25 >= AUTO_SEARCH_MIN_SUM_TOP3 &&
              maxDistinctTerms >= 2) ||
            (topBm25 >= AUTO_SEARCH_STRONG_SINGLE_SCORE && maxDistinctTerms >= 2));

    if (passesThreshold) {
      fileMatches.push({
        index: idx,
        hits,
        bestScore: topBm25 + quality.topEmbeddingSimilarity * 20,
        topEmbeddingSimilarity: quality.topEmbeddingSimilarity,
      });
    }
  }

  if (fileMatches.length === 0) {
    return [];
  }

  fileMatches.sort((a, b) => b.bestScore - a.bestScore);
  const topFiles = fileMatches.slice(0, 2);
  const perFileBudget = Math.floor(totalBudget / topFiles.length);

  return topFiles.map(({ index, hits, topEmbeddingSimilarity }) => {
    const orderedChunks = hits
      .map((h) => h.chunk)
      .sort((a, b) => a.index - b.index);
    const modeLabel = embedResult.usedEmbeddings
      ? `Hybrid BM25 + Semantic Embeddings (RRF top ${orderedChunks.length} chunks in reading order)`
      : `Auto-Search BM25 Match (top ${orderedChunks.length} relevant sections in reading order)`;
    const header = formatDocumentHeader(index, modeLabel, {
      compactOutline: true,
      queryTokens,
    });
    const assembled = assembleContextWithBudget(header, orderedChunks, perFileBudget, index.title);
    return {
      mode: 'targeted',
      fileId: index.fileId,
      fileTitle: index.title,
      label: index.title.slice(0, 80),
      content: assembled.text,
      matchedChunks: assembled.includedCount,
      topScore: hits[0]?.bm25Score ?? hits[0]?.score ?? 0,
      topEmbeddingSimilarity,
      usedEmbeddings: embedResult.usedEmbeddings,
      hasStrongMatch: true,
    };
  });
}
