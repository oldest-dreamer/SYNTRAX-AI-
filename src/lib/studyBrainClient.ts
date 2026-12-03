import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';

export type StudyBrainFileType = 'note' | 'txt' | 'md' | 'csv' | 'json' | 'pdf';

export interface StudyBrainChunk {
  index: number;
  pageNumber: number;
  pageStart: number;
  pageEnd: number;
  chapterHeading: string;
  heading: string;
  text: string;
}

export interface StudyBrainFileSummary {
  id: string;
  title: string;
  subjectTag: string;
  fileType: StudyBrainFileType;
  charCount: number;
  pageCount: number;
  chunkCount: number;
  shardCount: number;
  tocOutline: string[];
  truncated: boolean;
  originalSizeBytes?: number;
  updatedAt: string;
  preview: string;
}

export interface StudyBrainFileRecord extends StudyBrainFileSummary {
  content: string;
  chunks: StudyBrainChunk[];
  createdAt: string;
}

export interface SaveStudyBrainFileInput {
  title: string;
  subjectTag?: string;
  fileType?: StudyBrainFileType;
  content: string;
  pageCount?: number;
  originalSizeBytes?: number;
  onProgress?: (label: string) => void;
}

export const MAX_STUDY_BRAIN_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_STUDY_BRAIN_CHARS = 2_000_000; // Full 300-600 page books
export const MAX_STUDY_BRAIN_FILES_PER_USER = 50;
export const STUDY_BRAIN_CHUNK_TARGET_CHARS = 2_500;
export const STUDY_BRAIN_CHUNK_OVERLAP_CHARS = 250;
export const STUDY_BRAIN_SHARD_TARGET_CHARS = 150_000;
export const STUDY_BRAIN_SHARD_MAX_UTF8_BYTES = 450_000;
export const STUDY_BRAIN_MAX_TOC_ENTRIES = 80;

const TRUNCATION_NOTICE =
  '\n\n[Truncated at 2,000,000 characters to stay within AI_STUDY_BRAIN storage limits]';

const VALID_FILE_TYPES = new Set<StudyBrainFileType>([
  'note',
  'txt',
  'md',
  'csv',
  'json',
  'pdf',
]);

const PAGE_MARKER_REGEX = /^\[Page\s+(\d+)\]\s*$/i;
const CHAPTER_HEADING_REGEX =
  /^(?:(?:chapter|ch\.?|week|unit|module|lecture|lesson|part|appendix)\s+(?:\d+[a-z]?|[ivxlcdm]+|[a-z])(?:\s*[:.\-–—]\s*[^\n]+)?|#{1,2}\s+.{2,130}|(?:অধ্যায়|পরিচ্ছেদ|পাঠ|ইউনিট|লেকচার)\s*[০-৯0-9]+(?:\s*[:.\-–—]\s*[^\n]+)?)$/iu;
const STRUCTURAL_HEADING_REGEX =
  /^(?:(?:week|chapter|ch\.?|unit|module|lecture|lesson|part|section|appendix|lab|topic|tutorial|session|day)\s+(?:\d+[a-z]?|[ivxlcdm]+|[a-z])(?:\s*[:.\-–—]\s*[^\n]+)?|(?:অধ্যায়|পরিচ্ছেদ|পাঠ|ইউনিট|লেকচার)\s*[০-৯0-9]+(?:\s*[:.\-–—]\s*[^\n]+)?)$/iu;
const MARKDOWN_HEADING_REGEX = /^#{1,3}\s+(.{2,130})$/;
const NUMBERED_HEADING_REGEX = /^(\d{1,2}(?:\.\d{1,2}){0,2})[.)]?\s+([A-Z\u0980-\u09FF][^\n]{2,100})$/;

export class StudyBrainClientError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'StudyBrainClientError';
    this.code = code;
  }
}

function extractFirebaseErrorInfo(error: unknown): { code: string; message: string } {
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : 'firestore-error';
  const rawMessage = error instanceof Error ? error.message : String(error);
  return { code, message: rawMessage };
}

function reportAndThrowFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string
): never {
  const { code, message } = extractFirebaseErrorInfo(error);

  // Emit structured FirestoreErrorInfo diagnostics via handleFirestoreError
  try {
    handleFirestoreError(error, operationType, path);
  } catch {
    // Re-throw with exact Firebase code and message for clear UI reporting
  }

  const displayMessage = message.includes(code) ? message : `${code}: ${message}`;
  throw new StudyBrainClientError(code, displayMessage);
}

function timestampToIso(value: unknown, fallbackIso: string): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallbackIso;
    }
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  return fallbackIso;
}

function buildPreview(text: string): string {
  const flat = text
    .replace(/\[Page\s+\d+\]\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 300) {
    return flat;
  }
  return `${flat.slice(0, 299).trimEnd()}…`;
}

function normalizeFileType(rawType: unknown, title: string): StudyBrainFileType {
  if (typeof rawType === 'string') {
    const lower = rawType.trim().toLowerCase();
    if (lower === 'markdown') {
      return 'md';
    }
    if (VALID_FILE_TYPES.has(lower as StudyBrainFileType)) {
      return lower as StudyBrainFileType;
    }
  }
  const lowerTitle = title.trim().toLowerCase();
  if (lowerTitle.endsWith('.pdf')) return 'pdf';
  if (lowerTitle.endsWith('.md') || lowerTitle.endsWith('.markdown')) return 'md';
  if (lowerTitle.endsWith('.csv')) return 'csv';
  if (lowerTitle.endsWith('.json')) return 'json';
  if (lowerTitle.endsWith('.txt')) return 'txt';
  return 'note';
}

function normalizeHeadingCandidate(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/\.{3,}\s*\d+\s*$/, '') // strip dotted TOC leaders like "... 133"
    .trim()
    .slice(0, 140);
}

function isLikelyHeadingLine(rawLine: string): { heading: string; priority: number } | null {
  const line = rawLine.trim();
  if (line.length < 3 || line.length > 140) {
    return null;
  }
  if (PAGE_MARKER_REGEX.test(line)) {
    return null;
  }
  // Ignore URLs, pure punctuation/numbers, figure/table captions, and full prose sentences
  if (
    /^https?:\/\//i.test(line) ||
    /^[\d\s.,:/\-–—]+$/.test(line) ||
    /^(?:figure|fig\.?|table|eq\.?|equation|listing)\s+\d+/i.test(line) ||
    /[;!?]$/.test(line)
  ) {
    return null;
  }

  const mdMatch = MARKDOWN_HEADING_REGEX.exec(line);
  if (mdMatch) {
    const heading = normalizeHeadingCandidate(mdMatch[1]);
    if (heading.length >= 2) {
      return { heading, priority: 3 };
    }
  }

  if (STRUCTURAL_HEADING_REGEX.test(line)) {
    const heading = normalizeHeadingCandidate(line);
    if (heading.length >= 4) {
      return { heading, priority: 3 };
    }
  }

  const numberedMatch = NUMBERED_HEADING_REGEX.exec(line);
  if (numberedMatch) {
    const heading = normalizeHeadingCandidate(line);
    const words = heading.split(/\s+/);
    if (words.length <= 14 && !heading.endsWith('.')) {
      return { heading, priority: 2 };
    }
  }

  // Short standalone ALL-CAPS section titles (e.g. "DYNAMIC PROGRAMMING")
  if (
    line.length >= 5 &&
    line.length <= 64 &&
    line === line.toUpperCase() &&
    /[A-Z]{3,}/.test(line) &&
    !/[=.()[\]{}<>]/.test(line)
  ) {
    const words = line.split(/\s+/);
    if (words.length >= 1 && words.length <= 8) {
      return { heading: normalizeHeadingCandidate(line), priority: 1 };
    }
  }

  return null;
}

interface HeadingOccurrence {
  offset: number;
  page: number;
  heading: string;
  priority: number;
  isChapter: boolean;
}

interface PageOffsetMarker {
  offset: number;
  page: number;
}

function scanPagesAndHeadings(text: string): {
  pageMarkers: PageOffsetMarker[];
  detectedPageCount: number;
  headings: HeadingOccurrence[];
  chapterHeadings: HeadingOccurrence[];
  tocOutline: string[];
} {
  const pageMarkers: PageOffsetMarker[] = [];
  const rawHeadings: HeadingOccurrence[] = [];
  const lineFreq = new Map<string, number>();

  const lines = text.split('\n');
  let offset = 0;
  let currentPage = 0;
  let maxPage = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    const pageMatch = PAGE_MARKER_REGEX.exec(trimmed);
    if (pageMatch) {
      const p = Number.parseInt(pageMatch[1], 10);
      if (Number.isFinite(p) && p > 0) {
        currentPage = p;
        if (p > maxPage) {
          maxPage = p;
        }
        pageMarkers.push({ offset, page: p });
      }
      offset += line.length + 1;
      continue;
    }

    const candidate = isLikelyHeadingLine(trimmed);
    if (candidate) {
      const key = candidate.heading.toLowerCase();
      lineFreq.set(key, (lineFreq.get(key) ?? 0) + 1);
      rawHeadings.push({
        offset,
        page: currentPage > 0 ? currentPage : 1,
        heading: candidate.heading,
        priority: candidate.priority,
        isChapter: CHAPTER_HEADING_REGEX.test(trimmed),
      });
    }

    offset += line.length + 1;
  }

  // Filter out running headers/footers that repeat identically across > 3 pages
  const filteredHeadings = rawHeadings.filter((item) => {
    const count = lineFreq.get(item.heading.toLowerCase()) ?? 0;
    return count <= 3 || item.priority >= 3;
  });

  // Deduplicate for tocOutline, prioritizing high-signal structural headings first if > 80
  const hasExplicitPages = maxPage > 0;
  const deduped: HeadingOccurrence[] = [];
  const seenKey = new Set<string>();
  for (const item of filteredHeadings) {
    const key = `${item.heading.toLowerCase()}::${hasExplicitPages ? item.page : 0}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      deduped.push(item);
    }
  }

  let selected = deduped;
  if (selected.length > STUDY_BRAIN_MAX_TOC_ENTRIES) {
    const highPriority = selected.filter((h) => h.priority >= 2);
    if (highPriority.length >= 12 && highPriority.length <= STUDY_BRAIN_MAX_TOC_ENTRIES) {
      selected = highPriority;
    } else if (highPriority.length > STUDY_BRAIN_MAX_TOC_ENTRIES) {
      // Sample evenly across high-priority headings to cover the full book
      const stride = highPriority.length / STUDY_BRAIN_MAX_TOC_ENTRIES;
      const sampled: HeadingOccurrence[] = [];
      for (let i = 0; i < STUDY_BRAIN_MAX_TOC_ENTRIES; i++) {
        sampled.push(highPriority[Math.min(highPriority.length - 1, Math.floor(i * stride))]);
      }
      selected = sampled;
    } else {
      selected = selected.slice(0, STUDY_BRAIN_MAX_TOC_ENTRIES);
    }
  }

  const tocOutline = selected.slice(0, STUDY_BRAIN_MAX_TOC_ENTRIES).map((item) => {
    const formatted = hasExplicitPages ? `${item.heading} (p. ${item.page})` : item.heading;
    return formatted.slice(0, 180);
  });

  const chapterHeadings = deduped.filter((item) => item.isChapter);

  return {
    pageMarkers,
    detectedPageCount: hasExplicitPages ? maxPage : 1,
    headings: deduped,
    chapterHeadings,
    tocOutline,
  };
}

function findPageAtOffset(markers: PageOffsetMarker[], offset: number): number {
  if (markers.length === 0) {
    return 1;
  }
  let lo = 0;
  let hi = markers.length - 1;
  let ans = markers[0].page;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (markers[mid].offset <= offset) {
      ans = markers[mid].page;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function findHeadingAtOffset(headings: HeadingOccurrence[], offset: number): string {
  if (headings.length === 0) {
    return '';
  }
  let lo = 0;
  let hi = headings.length - 1;
  let ans = '';
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (headings[mid].offset <= offset) {
      ans = headings[mid].heading;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans.slice(0, 160);
}

/**
 * Splits extracted document text into overlapping chunks (~2,500 chars, 250-char overlap)
 * preserving page spans and the active section heading. Also used as fallback for legacy
 * single-document Study Brain files.
 */
export function buildStudyBrainChunks(
  rawText: string,
  explicitPageCount?: number
): {
  chunks: StudyBrainChunk[];
  tocOutline: string[];
  pageCount: number;
} {
  const text = rawText.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  if (!text) {
    return { chunks: [], tocOutline: [], pageCount: explicitPageCount ?? 0 };
  }

  const { pageMarkers, detectedPageCount, headings, chapterHeadings, tocOutline } =
    scanPagesAndHeadings(text);
  const pageCount = Math.max(explicitPageCount ?? 0, detectedPageCount);

  const chunks: StudyBrainChunk[] = [];
  const totalLen = text.length;
  let start = 0;
  let chunkIndex = 0;

  while (start < totalLen) {
    let end = Math.min(totalLen, start + STUDY_BRAIN_CHUNK_TARGET_CHARS);

    if (end < totalLen) {
      // Prefer breaking on a paragraph, line, or sentence boundary near target size
      const searchStart = Math.max(start + 1200, end - 350);
      const searchEnd = Math.min(totalLen, end + 200);
      const windowSlice = text.slice(searchStart, searchEnd);

      const paraBreak = windowSlice.lastIndexOf('\n\n');
      if (paraBreak !== -1) {
        end = searchStart + paraBreak + 2;
      } else {
        const lineBreak = windowSlice.lastIndexOf('\n');
        if (lineBreak !== -1) {
          end = searchStart + lineBreak + 1;
        } else {
          const sentenceBreak = windowSlice.lastIndexOf('. ');
          if (sentenceBreak !== -1) {
            end = searchStart + sentenceBreak + 2;
          }
        }
      }
    }

    const slice = text.slice(start, end).trim();
    if (slice.length > 0) {
      const pageStart = findPageAtOffset(pageMarkers, start);
      const pageEnd = Math.max(pageStart, findPageAtOffset(pageMarkers, Math.max(start, end - 1)));
      const headingProbeOffset = start + Math.min(200, Math.floor(slice.length / 4));
      const heading = findHeadingAtOffset(headings, headingProbeOffset);
      const chapterHeading =
        findHeadingAtOffset(chapterHeadings, headingProbeOffset) || heading;

      chunks.push({
        index: chunkIndex,
        pageNumber: pageStart,
        pageStart,
        pageEnd,
        chapterHeading,
        heading,
        text: slice.slice(0, 9_500),
      });
      chunkIndex += 1;
    }

    if (end >= totalLen) {
      break;
    }

    const nextStart = Math.max(start + 1_000, end - STUDY_BRAIN_CHUNK_OVERLAP_CHARS);
    if (nextStart <= start) {
      break;
    }
    start = nextStart;
  }

  return { chunks, tocOutline, pageCount };
}

interface PackedShard {
  shardIndex: number;
  chunkStart: number;
  chunkEnd: number;
  charCount: number;
  chunks: StudyBrainChunk[];
}

function packChunksIntoShards(chunks: StudyBrainChunk[]): PackedShard[] {
  const encoder = new TextEncoder();
  const shards: PackedShard[] = [];

  let currentChunks: StudyBrainChunk[] = [];
  let currentChars = 0;
  let currentBytes = 0;

  const flushShard = () => {
    if (currentChunks.length === 0) return;
    shards.push({
      shardIndex: shards.length,
      chunkStart: currentChunks[0].index,
      chunkEnd: currentChunks[currentChunks.length - 1].index,
      charCount: currentChars,
      chunks: currentChunks,
    });
    currentChunks = [];
    currentChars = 0;
    currentBytes = 0;
  };

  for (const chunk of chunks) {
    const chunkChars = chunk.text.length;
    const chunkBytes =
      encoder.encode(chunk.text).byteLength +
      encoder.encode(chunk.heading).byteLength +
      encoder.encode(chunk.chapterHeading).byteLength +
      160;

    const wouldExceedChars = currentChars > 0 && currentChars + chunkChars > STUDY_BRAIN_SHARD_TARGET_CHARS;
    const wouldExceedBytes = currentBytes > 0 && currentBytes + chunkBytes > STUDY_BRAIN_SHARD_MAX_UTF8_BYTES;
    const wouldExceedCount = currentChunks.length >= 180;

    if (wouldExceedChars || wouldExceedBytes || wouldExceedCount) {
      flushShard();
    }

    currentChunks.push(chunk);
    currentChars += chunkChars;
    currentBytes += chunkBytes;
  }

  flushShard();
  return shards;
}

function normalizeStudyText(rawText: string): {
  content: string;
  charCount: number;
  truncated: boolean;
  preview: string;
} {
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .trim();

  if (!cleaned) {
    throw new StudyBrainClientError(
      'empty-content',
      'No readable text content was found in this note or file.'
    );
  }

  if (cleaned.length <= MAX_STUDY_BRAIN_CHARS) {
    return {
      content: cleaned,
      charCount: cleaned.length,
      truncated: false,
      preview: buildPreview(cleaned),
    };
  }

  const content = `${cleaned.slice(0, MAX_STUDY_BRAIN_CHARS).trimEnd()}${TRUNCATION_NOTICE}`;
  return {
    content,
    charCount: content.length,
    truncated: true,
    preview: buildPreview(cleaned),
  };
}

function createStudyBrainDocId(): string {
  const randomBytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < randomBytes.length; i++) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `sb_${Date.now().toString(36)}_${hex}`;
}

function decodeStudyBrainSummary(
  id: string,
  data: Record<string, unknown>
): StudyBrainFileSummary & { inlineContent: string; createdAt: string } {
  const nowIso = new Date().toISOString();
  const title =
    typeof data.title === 'string' && data.title.trim().length > 0
      ? data.title
      : 'Untitled Note';
  const subjectTag = typeof data.subjectTag === 'string' ? data.subjectTag : '';
  const fileType = normalizeFileType(data.fileType, title);
  const inlineContent = typeof data.content === 'string' ? data.content : '';
  const preview =
    typeof data.preview === 'string' && data.preview.length > 0
      ? data.preview
      : buildPreview(inlineContent);
  const parsedCharCount = Number(data.charCount ?? inlineContent.length);
  const charCount =
    Number.isFinite(parsedCharCount) && parsedCharCount >= 0
      ? Math.round(parsedCharCount)
      : inlineContent.length;
  const parsedPageCount = Number(data.pageCount ?? 0);
  const pageCount =
    Number.isFinite(parsedPageCount) && parsedPageCount >= 0
      ? Math.round(parsedPageCount)
      : 0;
  const parsedChunkCount = Number(data.chunkCount ?? 0);
  const chunkCount =
    Number.isFinite(parsedChunkCount) && parsedChunkCount >= 0
      ? Math.round(parsedChunkCount)
      : 0;
  const parsedShardCount = Number(data.shardCount ?? 0);
  const shardCount =
    Number.isFinite(parsedShardCount) && parsedShardCount >= 0
      ? Math.round(parsedShardCount)
      : 0;
  const tocOutline = Array.isArray(data.tocOutline)
    ? data.tocOutline
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .slice(0, STUDY_BRAIN_MAX_TOC_ENTRIES)
    : [];
  const truncated = Boolean(data.truncated);
  const rawOrigBytes = Number(data.originalSizeBytes);
  const originalSizeBytes =
    Number.isFinite(rawOrigBytes) && rawOrigBytes >= 0 ? Math.round(rawOrigBytes) : undefined;
  const createdAt = timestampToIso(data.createdAt, nowIso);
  const updatedAt = timestampToIso(data.updatedAt, createdAt);

  return {
    id,
    title,
    subjectTag,
    fileType,
    charCount,
    pageCount,
    chunkCount,
    shardCount,
    tocOutline,
    truncated,
    originalSizeBytes,
    createdAt,
    updatedAt,
    preview,
    inlineContent,
  };
}

function decodeShardChunks(rawChunks: unknown): StudyBrainChunk[] {
  if (!Array.isArray(rawChunks)) {
    return [];
  }
  const decoded: StudyBrainChunk[] = [];
  for (const item of rawChunks) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text : '';
    if (!text) continue;
    const index = Number(rec.index ?? decoded.length);
    const pageStart = Number(rec.pageStart ?? rec.pageNumber ?? 1);
    const safePageStart = Number.isFinite(pageStart) ? Math.max(0, Math.round(pageStart)) : 1;
    const rawPageNumber = Number(rec.pageNumber ?? safePageStart);
    const pageNumber = Number.isFinite(rawPageNumber)
      ? Math.max(0, Math.round(rawPageNumber))
      : safePageStart;
    const pageEnd = Number(rec.pageEnd ?? safePageStart);
    const heading = typeof rec.heading === 'string' ? rec.heading : '';
    const chapterHeading =
      typeof rec.chapterHeading === 'string' && rec.chapterHeading.trim().length > 0
        ? rec.chapterHeading
        : heading;
    decoded.push({
      index: Number.isFinite(index) ? Math.max(0, Math.round(index)) : decoded.length,
      pageNumber,
      pageStart: safePageStart,
      pageEnd: Number.isFinite(pageEnd) ? Math.max(safePageStart, Math.round(pageEnd)) : safePageStart,
      chapterHeading,
      heading,
      text,
    });
  }
  return decoded;
}

function reassembleTextFromChunks(chunks: StudyBrainChunk[]): string {
  if (chunks.length === 0) return '';
  return chunks
    .map((chunk) => {
      const pageLabel =
        chunk.pageStart > 0
          ? chunk.pageEnd > chunk.pageStart
            ? `[Pages ${chunk.pageStart}-${chunk.pageEnd}]`
            : `[Page ${chunk.pageStart}]`
          : '';
      const header = chunk.heading ? `${pageLabel} ${chunk.heading}`.trim() : pageLabel;
      return header && !chunk.text.startsWith('[Page') ? `${header}\n${chunk.text}` : chunk.text;
    })
    .join('\n\n');
}

/**
 * Lists all saved AI_STUDY_BRAIN files (lightweight metadata) for the signed-in user
 * directly via the client-side Firebase Web SDK.
 */
export async function listStudyBrainFiles(uid: string): Promise<StudyBrainFileSummary[]> {
  const colPath = `studyBrain/${uid}/files`;
  const colRef = collection(db, 'studyBrain', uid, 'files');

  try {
    const snapshot = await getDocs(colRef);
    const items: StudyBrainFileSummary[] = [];
    snapshot.forEach((docSnap) => {
      const decoded = decodeStudyBrainSummary(
        docSnap.id,
        docSnap.data() as Record<string, unknown>
      );
      items.push({
        id: decoded.id,
        title: decoded.title,
        subjectTag: decoded.subjectTag,
        fileType: decoded.fileType,
        charCount: decoded.charCount,
        pageCount: decoded.pageCount,
        chunkCount: decoded.chunkCount,
        shardCount: decoded.shardCount,
        tocOutline: decoded.tocOutline,
        truncated: decoded.truncated,
        originalSizeBytes: decoded.originalSizeBytes,
        updatedAt: decoded.updatedAt,
        preview: decoded.preview,
      });
    });
    items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return items;
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.LIST, colPath);
  }
}

/**
 * Loads all chunks for a Study Brain file via client-side Firebase Web SDK.
 * Supports both sharded files (`studyBrain/{uid}/files/{fileId}/shards/*`) and
 * 100% backward-compatible legacy single-document files (`content` inline).
 */
export async function loadStudyBrainFileChunks(
  uid: string,
  fileId: string,
  knownShardCount?: number
): Promise<{
  record: StudyBrainFileRecord;
  chunks: StudyBrainChunk[];
}> {
  const docPath = `studyBrain/${uid}/files/${fileId}`;
  const docRef = doc(db, 'studyBrain', uid, 'files', fileId);

  let parentDecoded: ReturnType<typeof decodeStudyBrainSummary>;
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      throw new StudyBrainClientError('not-found', 'That study file was not found.');
    }
    parentDecoded = decodeStudyBrainSummary(snap.id, snap.data() as Record<string, unknown>);
  } catch (error) {
    if (error instanceof StudyBrainClientError) {
      throw error;
    }
    reportAndThrowFirestoreError(error, OperationType.GET, docPath);
  }

  const effectiveShardCount = parentDecoded.shardCount || knownShardCount || 0;

  if (effectiveShardCount > 0 || !parentDecoded.inlineContent) {
    const shardsPath = `studyBrain/${uid}/files/${fileId}/shards`;
    const shardsRef = collection(db, 'studyBrain', uid, 'files', fileId, 'shards');
    try {
      const shardSnap = await getDocs(shardsRef);
      const shardDocs: Array<{ shardIndex: number; chunks: StudyBrainChunk[] }> = [];
      shardSnap.forEach((s) => {
        const sData = s.data() as Record<string, unknown>;
        const rawIndex = Number(sData.shardIndex ?? s.id);
        shardDocs.push({
          shardIndex: Number.isFinite(rawIndex) ? rawIndex : 0,
          chunks: decodeShardChunks(sData.chunks),
        });
      });

      shardDocs.sort((a, b) => a.shardIndex - b.shardIndex);
      const allChunks = shardDocs
        .flatMap((s) => s.chunks)
        .sort((a, b) => a.index - b.index);

      if (allChunks.length > 0) {
        const content = reassembleTextFromChunks(allChunks);
        const record: StudyBrainFileRecord = {
          id: parentDecoded.id,
          title: parentDecoded.title,
          subjectTag: parentDecoded.subjectTag,
          fileType: parentDecoded.fileType,
          charCount: parentDecoded.charCount || content.length,
          pageCount: parentDecoded.pageCount,
          chunkCount: parentDecoded.chunkCount || allChunks.length,
          shardCount: parentDecoded.shardCount || shardDocs.length,
          tocOutline: parentDecoded.tocOutline,
          truncated: parentDecoded.truncated,
          originalSizeBytes: parentDecoded.originalSizeBytes,
          createdAt: parentDecoded.createdAt,
          updatedAt: parentDecoded.updatedAt,
          preview: parentDecoded.preview,
          content,
          chunks: allChunks,
        };
        return { record, chunks: allChunks };
      }
    } catch (error) {
      reportAndThrowFirestoreError(error, OperationType.LIST, shardsPath);
    }
  }

  // Backward compatibility: older single-document Study Brain files with inline `content`
  const built = buildStudyBrainChunks(parentDecoded.inlineContent, parentDecoded.pageCount || undefined);
  const record: StudyBrainFileRecord = {
    id: parentDecoded.id,
    title: parentDecoded.title,
    subjectTag: parentDecoded.subjectTag,
    fileType: parentDecoded.fileType,
    charCount: parentDecoded.charCount || parentDecoded.inlineContent.length,
    pageCount: parentDecoded.pageCount || built.pageCount,
    chunkCount: parentDecoded.chunkCount || built.chunks.length,
    shardCount: parentDecoded.shardCount,
    tocOutline: parentDecoded.tocOutline.length > 0 ? parentDecoded.tocOutline : built.tocOutline,
    truncated: parentDecoded.truncated,
    originalSizeBytes: parentDecoded.originalSizeBytes,
    createdAt: parentDecoded.createdAt,
    updatedAt: parentDecoded.updatedAt,
    preview: parentDecoded.preview,
    content: parentDecoded.inlineContent,
    chunks: built.chunks,
  };
  return { record, chunks: built.chunks };
}

/**
 * Reads a single saved AI_STUDY_BRAIN file (reassembling shards when sharded, or returning
 * legacy inline content seamlessly).
 */
export async function getStudyBrainFile(
  uid: string,
  fileId: string
): Promise<StudyBrainFileRecord> {
  const { record } = await loadStudyBrainFileChunks(uid, fileId);
  return record;
}

/**
 * Saves a note or extracted book/file text into sharded client-side Firestore documents:
 * - Parent metadata: studyBrain/{uid}/files/{fileId} (content left "" for sharded files)
 * - Chunks packed into shards (~150k chars each): studyBrain/{uid}/files/{fileId}/shards/{shardIndex}
 * Enforces the 50-file per-user cap, 50 MB upload size guard, and 2,000,000-char capacity.
 */
export async function saveStudyBrainFile(
  uid: string,
  input: SaveStudyBrainFileInput
): Promise<StudyBrainFileRecord> {
  const title = input.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160);
  if (!title) {
    throw new StudyBrainClientError(
      'invalid-title',
      'Please enter a title for your study file or note.'
    );
  }

  if (input.originalSizeBytes !== undefined) {
    const size = Number(input.originalSizeBytes);
    if (!Number.isFinite(size) || size < 0) {
      throw new StudyBrainClientError('invalid-size', 'Invalid file size metadata.');
    }
    if (size > MAX_STUDY_BRAIN_UPLOAD_BYTES) {
      throw new StudyBrainClientError(
        'file-too-large',
        'Uploaded files must be 50 MB or smaller.'
      );
    }
  }

  const existing = await listStudyBrainFiles(uid);
  if (existing.length >= MAX_STUDY_BRAIN_FILES_PER_USER) {
    throw new StudyBrainClientError(
      'vault-limit-reached',
      `Your AI_STUDY_BRAIN vault has reached the maximum of ${MAX_STUDY_BRAIN_FILES_PER_USER} files. Delete an older file to add a new one.`
    );
  }

  const subjectTag = (input.subjectTag ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
  const fileType = normalizeFileType(input.fileType, title);
  const normalized = normalizeStudyText(input.content);
  const originalSizeBytes =
    input.originalSizeBytes !== undefined
      ? Math.round(input.originalSizeBytes)
      : new TextEncoder().encode(normalized.content).byteLength;

  input.onProgress?.('Building chapter outline & overlapping chunks…');
  const { chunks, tocOutline, pageCount } = buildStudyBrainChunks(
    normalized.content,
    input.pageCount
  );
  const packedShards = packChunksIntoShards(chunks);

  const fileId = createStudyBrainDocId();
  const docPath = `studyBrain/${uid}/files/${fileId}`;
  const docRef = doc(db, 'studyBrain', uid, 'files', fileId);

  const parentPayload = {
    title,
    subjectTag,
    fileType,
    content: '', // Stored across shards/{shardIndex} to stay well under Firestore's 1 MiB doc limit
    preview: normalized.preview,
    charCount: normalized.charCount,
    pageCount,
    chunkCount: chunks.length,
    shardCount: packedShards.length,
    tocOutline,
    truncated: normalized.truncated,
    originalSizeBytes,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    input.onProgress?.(
      packedShards.length > 1
        ? `Saving file index & ${packedShards.length} shards to AI_STUDY_BRAIN…`
        : 'Saving to AI_STUDY_BRAIN…'
    );
    await setDoc(docRef, parentPayload);
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.CREATE, docPath);
  }

  // Write shard documents sequentially in small parallel groups so large 600-page books save fast & reliably
  const CONCURRENCY = 3;
  let savedShards = 0;
  try {
    for (let i = 0; i < packedShards.length; i += CONCURRENCY) {
      const group = packedShards.slice(i, i + CONCURRENCY);
      await Promise.all(
        group.map(async (shard) => {
          const shardPath = `studyBrain/${uid}/files/${fileId}/shards/${shard.shardIndex}`;
          const shardRef = doc(
            db,
            'studyBrain',
            uid,
            'files',
            fileId,
            'shards',
            String(shard.shardIndex)
          );
          try {
            await setDoc(shardRef, {
              shardIndex: shard.shardIndex,
              chunkStart: shard.chunkStart,
              chunkEnd: shard.chunkEnd,
              charCount: shard.charCount,
              chunks: shard.chunks,
              createdAt: serverTimestamp(),
            });
          } catch (shardErr) {
            reportAndThrowFirestoreError(shardErr, OperationType.CREATE, shardPath);
          }
        })
      );
      savedShards += group.length;
      if (packedShards.length > 1) {
        input.onProgress?.(`Saved shard ${savedShards} of ${packedShards.length}…`);
      }
    }
  } catch (error) {
    // Best-effort cleanup of partially written parent/shards so no broken entry stays in the vault
    await deleteStudyBrainFile(uid, fileId).catch(() => {});
    throw error;
  }

  const nowIso = new Date().toISOString();
  return {
    id: fileId,
    title,
    subjectTag,
    fileType,
    content: normalized.content,
    chunks,
    preview: normalized.preview,
    charCount: normalized.charCount,
    pageCount,
    chunkCount: chunks.length,
    shardCount: packedShards.length,
    tocOutline,
    truncated: normalized.truncated,
    originalSizeBytes,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Deletes a single AI_STUDY_BRAIN file AND all of its shard subcollection documents cleanly.
 */
export async function deleteStudyBrainFile(uid: string, fileId: string): Promise<void> {
  const docPath = `studyBrain/${uid}/files/${fileId}`;
  const shardsPath = `studyBrain/${uid}/files/${fileId}/shards`;
  const docRef = doc(db, 'studyBrain', uid, 'files', fileId);
  const shardsRef = collection(db, 'studyBrain', uid, 'files', fileId, 'shards');

  // 1. Delete all shard documents first (batched up to 400 per commit)
  try {
    const shardSnap = await getDocs(shardsRef);
    if (!shardSnap.empty) {
      const shardDocs = shardSnap.docs;
      for (let i = 0; i < shardDocs.length; i += 400) {
        const batch = writeBatch(db);
        for (const sDoc of shardDocs.slice(i, i + 400)) {
          batch.delete(sDoc.ref);
        }
        await batch.commit();
      }
    }
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.DELETE, shardsPath);
  }

  // 2. Delete the parent file document
  try {
    await deleteDoc(docRef);
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.DELETE, docPath);
  }
}
