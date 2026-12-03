import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  extractQuestionsFromScannedPages,
  type ChatContextAttachment,
  type ChatImageAttachment,
  type ExtractedExamQuestion,
} from './chatApi';

export const MAX_PDF_STUDY_FILE_BYTES = 150 * 1024 * 1024; // 150 MB client-side cap
export const SCANNED_PAGE_MIN_CHARS = 40;
export const BOOK_CHUNK_TARGET_CHARS = 1_200;
export const DEFAULT_BOOK_RETRIEVAL_MAX_CHARS = 18_000;
export const DEFAULT_ALIGNED_BOOK_MAX_CHARS = 22_000;
export const DEFAULT_QUESTION_PAPER_MAX_CHARS = 16_000;
export const MAX_SCANNED_RENDER_PAGES = 4;
export const MAX_VISION_EXTRACT_PAGES = 3;
export const SCANNED_RENDER_DEFAULT_SCALE = 1.85;
export const SCANNED_RENDER_DEFAULT_QUALITY = 0.82;
export const MAX_RENDERED_PAGE_BASE64_CHARS = 2_500_000;

export const QUESTION_PAPER_FILE_ACCEPT =
  '.pdf,application/pdf,.png,.jpg,.jpeg,.webp,image/*,.txt,.md,.csv,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const REFERENCE_BOOK_FILE_ACCEPT =
  '.pdf,application/pdf,.txt,.md,.csv,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type PdfStudySlot = 'question' | 'book';

export type ReferenceSourceKind = 'book' | 'slides';

export function inferReferenceSourceKind(fileName: string): ReferenceSourceKind {
  return /\b(?:slide|slides|lecture|lec[\s_-]?\d*|class[\s_-]?notes?|ppt|pptx|deck|handout|week[\s_-]?\d+)\b/i.test(
    fileName
  )
    ? 'slides'
    : 'book';
}

export function getReferenceSourceKind(
  doc: Pick<IndexedPdfDocument, 'sourceKind' | 'fileName' | 'title'>
): ReferenceSourceKind {
  if (doc.sourceKind === 'slides' || doc.sourceKind === 'book') {
    return doc.sourceKind;
  }
  return inferReferenceSourceKind(doc.fileName || doc.title);
}

export function formatSourceCitationTag(
  sourceKind: ReferenceSourceKind,
  title: string,
  pageNumber: number
): string {
  const prefix = sourceKind === 'slides' ? 'Slides' : 'Book';
  return `[${prefix}: ${title}, p. ${pageNumber}]`;
}

export type IndexedStudyUploadResult =
  | { kind: 'document'; doc: IndexedPdfDocument }
  | { kind: 'image'; image: ChatImageAttachment };

export interface PdfPageRange {
  startPage: number;
  endPage: number;
}

export interface RenderedPdfPageImage extends ChatImageAttachment {
  pageNumber: number;
}

export interface PdfPageRecord {
  pageNumber: number;
  text: string;
  charCount: number;
  isScanned: boolean;
}

export interface PdfTextChunk {
  id: string;
  bookId: string;
  bookTitle: string;
  sourceKind?: ReferenceSourceKind;
  pageNumber: number;
  chunkIndex: number;
  text: string;
}

export interface IndexedPdfDocument {
  id: string;
  slot: PdfStudySlot;
  sourceKind?: ReferenceSourceKind;
  title: string;
  fileName: string;
  sizeBytes: number;
  totalPages: number;
  totalChars: number;
  scannedPages: number[];
  pages: PdfPageRecord[];
  chunks: PdfTextChunk[];
  indexedAt: number;
}

export interface PdfIndexingProgress {
  slot: PdfStudySlot;
  fileName: string;
  indexedPages: number;
  totalPages: number;
}

export interface BookRetrievalResult {
  content: string;
  selectedPages: Array<{
    bookTitle: string;
    sourceKind: ReferenceSourceKind;
    pageNumber: number;
    score: number;
  }>;
  totalChars: number;
  matchedBookTitles: string[];
}

const IDB_NAME = 'flux_pdf_study_engine_v1';
const IDB_VERSION = 1;
const STORE_DOCS = 'documents';
const STORE_BLOBS = 'blobs';

// In-memory session cache (always available even when IndexedDB is restricted)
const memoryDocCache = new Map<string, IndexedPdfDocument>();
const memoryBlobCache = new Map<string, Blob>();

let pdfJsModulePromise: Promise<typeof import('pdfjs-dist')> | null = null;

async function getPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfJsModulePromise) {
    pdfJsModulePromise = import('pdfjs-dist').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return mod;
    });
  }
  return pdfJsModulePromise;
}

function openStudyEngineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_DOCS)) {
          db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutDoc(doc: IndexedPdfDocument, blob?: Blob): Promise<void> {
  memoryDocCache.set(doc.id, doc);
  if (blob) {
    memoryBlobCache.set(doc.id, blob);
  }
  const db = await openStudyEngineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_DOCS, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_DOCS).put(doc);
      // Store raw PDF blob in IndexedDB when <= 150 MB so scanned pages can be rendered across reloads
      if (blob && blob.size <= MAX_PDF_STUDY_FILE_BYTES) {
        try {
          tx.objectStore(STORE_BLOBS).put(blob, doc.id);
        } catch {
          // Ignore IDB quota errors for giant blobs; memoryBlobCache still retains the blob for the session
        }
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDeleteDoc(docId: string): Promise<void> {
  memoryDocCache.delete(docId);
  memoryBlobCache.delete(docId);
  const db = await openStudyEngineDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_DOCS, STORE_BLOBS], 'readwrite');
      tx.objectStore(STORE_DOCS).delete(docId);
      tx.objectStore(STORE_BLOBS).delete(docId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbGetBlob(docId: string): Promise<Blob | null> {
  const mem = memoryBlobCache.get(docId);
  if (mem) return mem;

  const db = await openStudyEngineDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_BLOBS).get(docId);
      req.onsuccess = () => {
        const result = req.result instanceof Blob ? req.result : null;
        if (result) {
          memoryBlobCache.set(docId, result);
        }
        db.close();
        resolve(result);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function loadSessionPdfStudyDocs(): Promise<{
  questionPaper: IndexedPdfDocument | null;
  books: IndexedPdfDocument[];
}> {
  const db = await openStudyEngineDb();
  let allDocs: IndexedPdfDocument[] = [];

  if (db) {
    allDocs = await new Promise<IndexedPdfDocument[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_DOCS, 'readonly');
        const req = tx.objectStore(STORE_DOCS).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? (req.result as IndexedPdfDocument[]) : [];
          db.close();
          resolve(rows);
        };
        req.onerror = () => {
          db.close();
          resolve([]);
        };
      } catch {
        db.close();
        resolve([]);
      }
    });
  }

  for (const doc of allDocs) {
    memoryDocCache.set(doc.id, doc);
  }

  const combined = Array.from(memoryDocCache.values()).sort((a, b) => a.indexedAt - b.indexedAt);
  const questionPapers = combined.filter((d) => d.slot === 'question');
  const books = combined.filter((d) => d.slot === 'book');
  const questionPaper =
    questionPapers.length > 0 ? questionPapers[questionPapers.length - 1] : null;

  return { questionPaper, books };
}

export async function removeIndexedPdfDoc(docId: string): Promise<void> {
  await idbDeleteDoc(docId);
}

/**
 * Updates the local browser/IndexedDB source tag ('book' vs 'slides') for an attached Slot B document
 * without altering any Firestore schema.
 */
export async function updateIndexedPdfSourceKind(
  docId: string,
  nextSourceKind: ReferenceSourceKind
): Promise<IndexedPdfDocument | null> {
  const existing = memoryDocCache.get(docId);
  if (!existing) return null;
  const updated: IndexedPdfDocument = {
    ...existing,
    sourceKind: nextSourceKind,
    chunks: existing.chunks.map((c) => ({ ...c, sourceKind: nextSourceKind })),
  };
  await idbPutDoc(updated, memoryBlobCache.get(docId));
  return updated;
}

export async function clearAllIndexedPdfDocs(slot?: PdfStudySlot): Promise<void> {
  const { questionPaper, books } = await loadSessionPdfStudyDocs();
  const toRemove: string[] = [];
  if (!slot || slot === 'question') {
    if (questionPaper) toRemove.push(questionPaper.id);
  }
  if (!slot || slot === 'book') {
    for (const b of books) toRemove.push(b.id);
  }
  await Promise.all(toRemove.map((id) => idbDeleteDoc(id)));
}

function cleanPdfPageText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function formatBookTitleFromFileName(fileName: string): string {
  return (
    fileName
      .replace(/\.(pdf|docx|txt|md|markdown|csv)$/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 96) || 'Untitled Document'
  );
}

function splitPageIntoChunks(params: {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  text: string;
  targetChars?: number;
}): PdfTextChunk[] {
  const targetChars = params.targetChars ?? BOOK_CHUNK_TARGET_CHARS;
  const trimmed = params.text.trim();
  if (!trimmed) {
    return [];
  }
  if (trimmed.length <= targetChars) {
    return [
      {
        id: `${params.bookId}::p${params.pageNumber}::c0`,
        bookId: params.bookId,
        bookTitle: params.bookTitle,
        pageNumber: params.pageNumber,
        chunkIndex: 0,
        text: trimmed,
      },
    ];
  }

  const chunks: PdfTextChunk[] = [];
  let offset = 0;
  let chunkIndex = 0;
  const overlap = 120;

  while (offset < trimmed.length) {
    let end = Math.min(trimmed.length, offset + targetChars);
    if (end < trimmed.length) {
      const paragraphBreak = trimmed.lastIndexOf('\n\n', end);
      const sentenceBreak = trimmed.lastIndexOf('. ', end);
      const lineBreak = trimmed.lastIndexOf('\n', end);
      const minAcceptable = offset + Math.floor(targetChars * 0.55);
      if (paragraphBreak >= minAcceptable) {
        end = paragraphBreak + 2;
      } else if (sentenceBreak >= minAcceptable) {
        end = sentenceBreak + 2;
      } else if (lineBreak >= minAcceptable) {
        end = lineBreak + 1;
      }
    }

    const slice = trimmed.slice(offset, end).trim();
    if (slice.length > 0) {
      chunks.push({
        id: `${params.bookId}::p${params.pageNumber}::c${chunkIndex}`,
        bookId: params.bookId,
        bookTitle: params.bookTitle,
        pageNumber: params.pageNumber,
        chunkIndex,
        text: slice,
      });
      chunkIndex += 1;
    }

    if (end >= trimmed.length) {
      break;
    }
    offset = Math.max(offset + 1, end - overlap);
  }

  return chunks;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // "%PDF-"
const MAX_UPLOAD_IMAGE_DIMENSION_PX = 1280;
const UPLOAD_IMAGE_JPEG_QUALITY = 0.82;
const VIRTUAL_TEXT_PAGE_TARGET_CHARS = 2_400;

function matchesBytesAt(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Reads the first 5 bytes via file.slice(0, 5).arrayBuffer() and checks for `%PDF-`.
 * Works reliably even when Windows/Android provides empty MIME type, application/octet-stream,
 * or filenames without a `.pdf` extension (e.g. "2025-semester").
 */
export async function hasPdfMagicBytes(file: File): Promise<boolean> {
  if (file.size < 5) {
    return false;
  }
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (matchesBytesAt(head, PDF_MAGIC_BYTES, 0)) {
    return true;
  }
  // Some PDFs carry a short leading preamble (up to 1024 bytes) before "%PDF-"
  if (
    file.type === 'application/pdf' ||
    file.name.trim().toLowerCase().endsWith('.pdf')
  ) {
    const probe = new Uint8Array(await file.slice(0, Math.min(file.size, 1024)).arrayBuffer());
    for (let offset = 1; offset <= probe.length - 5; offset++) {
      if (matchesBytesAt(probe, PDF_MAGIC_BYTES, offset)) {
        return true;
      }
    }
  }
  return false;
}

function detectImageFromMagicOrMeta(file: File, head: Uint8Array): boolean {
  // PNG: 89 50 4E 47
  if (matchesBytesAt(head, [0x89, 0x50, 0x4e, 0x47])) return true;
  // JPEG: FF D8 FF
  if (matchesBytesAt(head, [0xff, 0xd8, 0xff])) return true;
  // WebP: RIFF....WEBP
  if (matchesBytesAt(head, [0x52, 0x49, 0x46, 0x46], 0) && matchesBytesAt(head, [0x57, 0x45, 0x42, 0x50], 8)) {
    return true;
  }
  // GIF: GIF8
  if (matchesBytesAt(head, [0x47, 0x49, 0x46, 0x38])) return true;
  // BMP: BM
  if (matchesBytesAt(head, [0x42, 0x4d]) && /\.(bmp)$/i.test(file.name)) return true;

  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif)$/i.test(file.name.trim());
}

function detectUnsupportedArchiveError(file: File, head: Uint8Array): string | null {
  const lower = file.name.trim().toLowerCase();
  // RAR4 / RAR5: "Rar!"
  if (matchesBytesAt(head, [0x52, 0x61, 0x72, 0x21]) || lower.endsWith('.rar')) {
    return 'Extract files from the .rar archive before uploading.';
  }
  // 7-Zip: 37 7A BC AF 27 1C
  if (matchesBytesAt(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) || lower.endsWith('.7z')) {
    return 'Extract files from the .7z archive before uploading.';
  }
  // GZIP: 1F 8B
  if (matchesBytesAt(head, [0x1f, 0x8b]) || lower.endsWith('.gz') || lower.endsWith('.tgz')) {
    return 'Extract files from the compressed archive (.gz) before uploading.';
  }
  // Legacy Microsoft Office OLE2 binary (.doc / .xls / .ppt): D0 CF 11 E0 A1 B1 1A E1
  if (
    matchesBytesAt(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) ||
    /\.(doc|ppt|xls)$/i.test(lower)
  ) {
    return 'Legacy .doc/.ppt/.xls binary files are not supported directly — save as .docx or export as a PDF first.';
  }
  return null;
}

function isZipContainerHeader(head: Uint8Array): boolean {
  return (
    matchesBytesAt(head, [0x50, 0x4b, 0x03, 0x04]) ||
    matchesBytesAt(head, [0x50, 0x4b, 0x05, 0x06]) ||
    matchesBytesAt(head, [0x50, 0x4b, 0x07, 0x08])
  );
}

function looksLikePlainUtf8Text(sampleBytes: Uint8Array): boolean {
  if (sampleBytes.length === 0) return false;
  let nonPrintable = 0;
  for (let i = 0; i < sampleBytes.length; i++) {
    const b = sampleBytes[i];
    if (b === 0x00) {
      return false; // NUL byte indicates binary
    }
    if (b < 0x09 || (b > 0x0d && b < 0x20)) {
      nonPrintable += 1;
    }
  }
  return nonPrintable / sampleBytes.length < 0.08;
}

export function formatPdfStudyError(err: unknown): string {
  const rawName =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const lower = `${rawName} ${rawMessage}`.toLowerCase();

  if (rawName === 'PasswordException' || lower.includes('password') || lower.includes('encrypted')) {
    return 'This PDF is password-protected — unlock/print it as a plain PDF first.';
  }
  if (
    rawName === 'InvalidPDFException' ||
    rawName === 'MissingPDFException' ||
    lower.includes('invalid pdf') ||
    lower.includes('corrupt') ||
    lower.includes('bad xref') ||
    lower.includes('formaterror')
  ) {
    return 'This PDF appears corrupted or incomplete — try re-downloading or printing it as a fresh PDF.';
  }
  if (rawMessage.trim().length > 0) {
    return rawMessage.trim();
  }
  return 'Could not read this file in the browser. Please check that it is an unencrypted PDF, DOCX, TXT, MD, CSV, or image.';
}

/**
 * Extracts clean readable text from a .docx file strictly in the browser via JSZip + word/document.xml.
 * Distinguishes valid Word .docx containers from regular .zip archives.
 */
export async function extractDocxTextInBrowser(
  file: File
): Promise<{ text: string; pages: string[] }> {
  const lower = file.name.trim().toLowerCase();
  const JSZipModule = await import('jszip');
  const JSZip = JSZipModule.default;

  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>;
  try {
    const buffer = await file.arrayBuffer();
    zip = await JSZip.loadAsync(buffer);
  } catch {
    if (lower.endsWith('.zip')) {
      throw new Error('Extract files from the .zip archive before uploading.');
    }
    throw new Error(
      'This .docx file appears corrupted or password-protected — save an unlocked .docx or export it as a PDF first.'
    );
  }

  const documentEntry = zip.file('word/document.xml');
  if (!documentEntry) {
    if (zip.file('ppt/presentation.xml')) {
      throw new Error('PowerPoint (.pptx) files are not supported directly — export slides as a PDF first.');
    }
    if (zip.file('xl/workbook.xml')) {
      throw new Error('Excel (.xlsx) files are not supported directly — export as .csv or PDF first.');
    }
    throw new Error('Extract files from the .zip archive before uploading.');
  }

  const xmlText = await documentEntry.async('string');
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
  if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Could not parse the Word document XML — try re-saving it as .docx or PDF.');
  }

  const body = xmlDoc.getElementsByTagNameNS('*', 'body')[0] ?? xmlDoc.documentElement;
  const rawPages: string[] = [];
  let currentPageLines: string[] = [];

  const flushPage = () => {
    const joined = cleanPdfPageText(currentPageLines.join('\n'));
    if (joined.length > 0) {
      rawPages.push(joined);
    }
    currentPageLines = [];
  };

  const extractParagraphText = (pNode: Element): { text: string; hasPageBreakAfter: boolean } => {
    const pieces: string[] = [];
    let hasPageBreakAfter = false;

    const walk = (node: Node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as Element;
      const local = el.localName;
      if (local === 't') {
        if (el.textContent) pieces.push(el.textContent);
        return;
      }
      if (local === 'tab') {
        pieces.push('\t');
        return;
      }
      if (local === 'cr') {
        pieces.push('\n');
        return;
      }
      if (local === 'br') {
        const brType = el.getAttribute('w:type') ?? el.getAttribute('type') ?? '';
        if (brType.toLowerCase() === 'page') {
          hasPageBreakAfter = true;
        } else {
          pieces.push('\n');
        }
        return;
      }
      if (local === 'delText' || local === 'instrText') {
        return;
      }
      for (let i = 0; i < el.childNodes.length; i++) {
        walk(el.childNodes[i]);
      }
    };

    walk(pNode);
    return {
      text: pieces.join('').replace(/[ \t]+/g, ' ').trim(),
      hasPageBreakAfter,
    };
  };

  for (let i = 0; i < body.childNodes.length; i++) {
    const child = body.childNodes[i];
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    if (el.localName === 'p') {
      const { text, hasPageBreakAfter } = extractParagraphText(el);
      if (text) {
        currentPageLines.push(text);
      }
      if (hasPageBreakAfter) {
        flushPage();
      }
    } else if (el.localName === 'tbl') {
      const rows = el.getElementsByTagNameNS('*', 'tr');
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const cells = row.getElementsByTagNameNS('*', 'tc');
        const cellTexts: string[] = [];
        for (let c = 0; c < cells.length; c++) {
          const paras = cells[c].getElementsByTagNameNS('*', 'p');
          const pTexts: string[] = [];
          for (let p = 0; p < paras.length; p++) {
            const { text } = extractParagraphText(paras[p]);
            if (text) pTexts.push(text);
          }
          cellTexts.push(pTexts.join(' '));
        }
        const rowLine = cellTexts.filter((t) => t.length > 0).join(' | ').trim();
        if (rowLine) {
          currentPageLines.push(rowLine);
        }
      }
    }
  }
  flushPage();

  const fullText = cleanPdfPageText(rawPages.join('\n\n'));
  if (!fullText) {
    throw new Error(
      'This .docx file has no readable text (it may only contain pasted images) — export as PDF or attach screenshots directly.'
    );
  }

  // Sub-split very long Word sections into balanced virtual pages (~2,400 chars) for accurate BM25 retrieval
  const normalizedPages: string[] = [];
  for (const pageBlock of rawPages) {
    if (pageBlock.length <= VIRTUAL_TEXT_PAGE_TARGET_CHARS * 1.4) {
      normalizedPages.push(pageBlock);
    } else {
      normalizedPages.push(...splitTextIntoVirtualPages(pageBlock, VIRTUAL_TEXT_PAGE_TARGET_CHARS));
    }
  }

  return {
    text: fullText,
    pages: normalizedPages.length > 0 ? normalizedPages : [fullText],
  };
}

function splitTextIntoVirtualPages(text: string, targetChars = VIRTUAL_TEXT_PAGE_TARGET_CHARS): string[] {
  const cleaned = cleanPdfPageText(text);
  if (!cleaned) return [];
  if (cleaned.length <= targetChars) return [cleaned];

  const pages: string[] = [];
  let offset = 0;
  while (offset < cleaned.length) {
    let end = Math.min(cleaned.length, offset + targetChars);
    if (end < cleaned.length) {
      const minAcceptable = offset + Math.floor(targetChars * 0.55);
      const paraBreak = cleaned.lastIndexOf('\n\n', end);
      const lineBreak = cleaned.lastIndexOf('\n', end);
      const sentenceBreak = cleaned.lastIndexOf('. ', end);
      if (paraBreak >= minAcceptable) {
        end = paraBreak + 2;
      } else if (lineBreak >= minAcceptable) {
        end = lineBreak + 1;
      } else if (sentenceBreak >= minAcceptable) {
        end = sentenceBreak + 2;
      }
    }
    const slice = cleaned.slice(offset, end).trim();
    if (slice.length > 0) {
      pages.push(slice);
    }
    if (end >= cleaned.length) break;
    offset = end;
  }
  return pages;
}

/**
 * Compresses a selected photo/screenshot into a clean JPEG ChatImageAttachment
 * matching the Vision pipeline used for pasted/attached screenshots.
 */
export async function compressImageFileToAttachment(file: File): Promise<ChatImageAttachment> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(
          new Error(
            `Could not decode image "${file.name}". Please upload a valid PNG, JPG, or WebP photo.`
          )
        );
      el.src = objectUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (naturalW <= 0 || naturalH <= 0) {
      throw new Error(`Image "${file.name}" has invalid dimensions.`);
    }

    const scale = Math.min(1, MAX_UPLOAD_IMAGE_DIMENSION_PX / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser image encoder is unavailable.');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', UPLOAD_IMAGE_JPEG_QUALITY);
    const prefix = 'data:image/jpeg;base64,';
    if (!dataUrl.startsWith(prefix)) {
      throw new Error('Could not encode selected image.');
    }

    const base64Data = dataUrl.slice(prefix.length);
    const approxBytes = Math.round((base64Data.length * 3) / 4);
    const baseName = file.name?.trim() || `attachment-${Date.now()}.jpg`;
    const cleanName = baseName.replace(/\.[^.]+$/, '') + '.jpg';

    return {
      id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName.slice(0, 120),
      mimeType: 'image/jpeg',
      base64Data,
      previewUrl: dataUrl,
      sizeBytes: approxBytes,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function buildAndStoreTextStudyDocument(params: {
  file: File;
  slot: PdfStudySlot;
  pageTexts: string[];
  sourceKind?: ReferenceSourceKind;
  onProgress?: (progress: PdfIndexingProgress) => void;
}): Promise<IndexedPdfDocument> {
  const { file, slot, pageTexts, onProgress } = params;
  const resolvedSourceKind: ReferenceSourceKind | undefined =
    slot === 'book' ? params.sourceKind ?? inferReferenceSourceKind(file.name) : undefined;
  const title = formatBookTitleFromFileName(file.name);
  const docId = `${slot}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const totalPages = Math.max(1, pageTexts.length);

  onProgress?.({
    slot,
    fileName: file.name,
    indexedPages: 0,
    totalPages,
  });

  const pages: PdfPageRecord[] = [];
  const chunks: PdfTextChunk[] = [];
  let totalChars = 0;

  for (let idx = 0; idx < pageTexts.length; idx++) {
    const pageNum = idx + 1;
    const cleaned = cleanPdfPageText(pageTexts[idx]);
    totalChars += cleaned.length;
    pages.push({
      pageNumber: pageNum,
      text: cleaned,
      charCount: cleaned.length,
      isScanned: false,
    });
    if (cleaned.length > 0) {
      chunks.push(
        ...splitPageIntoChunks({
          bookId: docId,
          bookTitle: title,
          pageNumber: pageNum,
          text: cleaned,
          targetChars: BOOK_CHUNK_TARGET_CHARS,
        }).map((chunk) =>
          resolvedSourceKind ? { ...chunk, sourceKind: resolvedSourceKind } : chunk
        )
      );
    }
  }

  onProgress?.({
    slot,
    fileName: file.name,
    indexedPages: totalPages,
    totalPages,
  });

  if (slot === 'question') {
    await clearAllIndexedPdfDocs('question');
  }

  const indexedDoc: IndexedPdfDocument = {
    id: docId,
    slot,
    ...(resolvedSourceKind ? { sourceKind: resolvedSourceKind } : {}),
    title,
    fileName: file.name,
    sizeBytes: file.size,
    totalPages,
    totalChars,
    scannedPages: [],
    pages,
    chunks,
    indexedAt: Date.now(),
  };

  await idbPutDoc(indexedDoc);
  return indexedDoc;
}

/**
 * Extracts text page-by-page from a local PDF file (up to 150 MB) strictly in the browser
 * using pdfjs-dist, detects scanned/image-only pages (< 40 chars), chunks each page (~1,200 chars),
 * and caches the index in browser memory + IndexedDB.
 * Uses magic-byte `%PDF-` verification so extensionless or octet-stream PDFs always work.
 */
export async function indexLocalPdfFile(
  file: File,
  slot: PdfStudySlot,
  onProgress?: (progress: PdfIndexingProgress) => void,
  sourceKind?: ReferenceSourceKind
): Promise<IndexedPdfDocument> {
  if (file.size === 0) {
    throw new Error('The selected PDF file is empty (0 bytes).');
  }
  if (file.size > MAX_PDF_STUDY_FILE_BYTES) {
    throw new Error(
      `PDF exceeds the 150 MB browser study engine limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`
    );
  }

  const hasMagic = await hasPdfMagicBytes(file);
  if (!hasMagic) {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const archiveErr = detectUnsupportedArchiveError(file, head);
    if (archiveErr) {
      throw new Error(archiveErr);
    }
    throw new Error(
      `"${file.name}" does not have a valid PDF header (%PDF-). It may be corrupted or saved in another format.`
    );
  }

  const pdfjs = await getPdfJs();
  const buffer = await file.arrayBuffer();
  const dataCopy = new Uint8Array(buffer);

  const loadingTask = pdfjs.getDocument({
    data: dataCopy,
    useSystemFonts: true,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    await loadingTask.destroy().catch(() => {});
    throw new Error(formatPdfStudyError(err));
  }

  const totalPages = pdfDoc.numPages;
  const title = formatBookTitleFromFileName(file.name);
  const docId = `${slot}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const pages: PdfPageRecord[] = [];
  const chunks: PdfTextChunk[] = [];
  const scannedPages: number[] = [];
  let totalChars = 0;

  onProgress?.({
    slot,
    fileName: file.name,
    indexedPages: 0,
    totalPages,
  });

  try {
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const rawPieces: string[] = [];

      for (const item of textContent.items) {
        if (typeof item === 'object' && item !== null && 'str' in item) {
          const str = String((item as { str?: string }).str ?? '');
          const hasEOL = Boolean((item as { hasEOL?: boolean }).hasEOL);
          if (str) {
            rawPieces.push(str);
          }
          if (hasEOL) {
            rawPieces.push('\n');
          } else if (str) {
            rawPieces.push(' ');
          }
        }
      }

      const cleaned = cleanPdfPageText(rawPieces.join(''));
      const isScanned = cleaned.length < SCANNED_PAGE_MIN_CHARS;
      if (isScanned) {
        scannedPages.push(pageNum);
      }
      totalChars += cleaned.length;

      pages.push({
        pageNumber: pageNum,
        text: cleaned,
        charCount: cleaned.length,
        isScanned,
      });

      if (cleaned.length > 0) {
        const pageChunks = splitPageIntoChunks({
          bookId: docId,
          bookTitle: title,
          pageNumber: pageNum,
          text: cleaned,
          targetChars: BOOK_CHUNK_TARGET_CHARS,
        });
        chunks.push(...pageChunks);
      }

      page.cleanup();

      // Update live progress smoothly without blocking rendering on large textbooks
      if (pageNum === totalPages || pageNum <= 5 || pageNum % 5 === 0) {
        onProgress?.({
          slot,
          fileName: file.name,
          indexedPages: pageNum,
          totalPages,
        });
      }
      if (pageNum % 12 === 0 && pageNum < totalPages) {
        await yieldToMainThread();
      }
    }
  } catch (err) {
    throw new Error(formatPdfStudyError(err));
  } finally {
    await loadingTask.destroy().catch(() => {});
  }

  // If replacing Slot A (Question Paper), clear any previous Slot A document first
  if (slot === 'question') {
    await clearAllIndexedPdfDocs('question');
  }

  const resolvedSourceKind: ReferenceSourceKind | undefined =
    slot === 'book' ? sourceKind ?? inferReferenceSourceKind(file.name) : undefined;
  const taggedChunks = resolvedSourceKind
    ? chunks.map((chunk) => ({ ...chunk, sourceKind: resolvedSourceKind }))
    : chunks;

  const indexedDoc: IndexedPdfDocument = {
    id: docId,
    slot,
    ...(resolvedSourceKind ? { sourceKind: resolvedSourceKind } : {}),
    title,
    fileName: file.name,
    sizeBytes: file.size,
    totalPages,
    totalChars,
    scannedPages,
    pages,
    chunks: taggedChunks,
    indexedAt: Date.now(),
  };

  await idbPutDoc(indexedDoc, file);
  return indexedDoc;
}

/**
 * Universal browser-side study attachment router with magic-byte detection:
 * - `%PDF-` magic bytes -> pdfjs-dist engine (even with empty/octet-stream MIME or no `.pdf` extension)
 * - `.docx` (ZIP with `word/document.xml`) -> client-side JSZip XML text extractor
 * - `.txt`, `.md`, `.csv` (or clean UTF-8 text) -> virtual-paged text indexer
 * - Images (PNG/JPG/WebP) in Slot A -> compressed vision attachment matching pasted screenshots
 * - Archives (`.zip`, `.rar`, `.7z`, `.gz`), legacy `.doc`, corrupted/password PDFs -> explicit diagnostic errors
 */
export async function indexLocalStudyFile(
  file: File,
  slot: PdfStudySlot,
  onProgress?: (progress: PdfIndexingProgress) => void,
  sourceKind?: ReferenceSourceKind
): Promise<IndexedStudyUploadResult> {
  if (file.size === 0) {
    throw new Error(`"${file.name}" is empty (0 bytes). Please select a valid file.`);
  }
  if (file.size > MAX_PDF_STUDY_FILE_BYTES) {
    throw new Error(
      `"${file.name}" exceeds the 150 MB browser study engine limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`
    );
  }

  // 1. Magic-byte PDF detection via first 5 bytes (%PDF-)
  if (await hasPdfMagicBytes(file)) {
    const doc = await indexLocalPdfFile(file, slot, onProgress, sourceKind);
    return { kind: 'document', doc };
  }

  const head = new Uint8Array(await file.slice(0, Math.min(file.size, 16)).arrayBuffer());
  const lower = file.name.trim().toLowerCase();

  // 2. Images (magic bytes or MIME/extension)
  if (detectImageFromMagicOrMeta(file, head)) {
    if (slot === 'book') {
      throw new Error(
        'Slot B (Reference Materials) accepts PDF, DOCX, TXT, or MD files — attach photos/screenshots in Slot A (Question Paper) or via the + Photo button.'
      );
    }
    const image = await compressImageFileToAttachment(file);
    return { kind: 'image', image };
  }

  // 3. Explicit archive / legacy binary diagnostics (.rar, .7z, .gz, .doc/.ppt/.xls)
  const archiveError = detectUnsupportedArchiveError(file, head);
  if (archiveError) {
    throw new Error(archiveError);
  }

  // 4. ZIP containers: detect .docx (word/document.xml) vs regular .zip archives
  if (isZipContainerHeader(head) || lower.endsWith('.docx') || lower.endsWith('.zip')) {
    const extracted = await extractDocxTextInBrowser(file);
    const doc = await buildAndStoreTextStudyDocument({
      file,
      slot,
      pageTexts: extracted.pages,
      sourceKind,
      onProgress,
    });
    return { kind: 'document', doc };
  }

  // 5. Corrupted/HTML-saved .pdf files that lacked a valid %PDF- magic header
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    throw new Error(
      'This PDF appears corrupted or incomplete (missing %PDF- header) — try re-downloading or printing it as a fresh PDF.'
    );
  }

  // 6. Plain text / Markdown / CSV (or extensionless clean UTF-8 text)
  const hasTextExtension = /\.(txt|md|markdown|csv)$/i.test(lower);
  const hasTextMime = (file.type || '').toLowerCase().startsWith('text/');
  const sampleBytes = new Uint8Array(await file.slice(0, Math.min(file.size, 4096)).arrayBuffer());
  if (hasTextExtension || hasTextMime || looksLikePlainUtf8Text(sampleBytes)) {
    const rawText = await file.text();
    if (rawText.includes('\u0000')) {
      throw new Error(
        `"${file.name}" appears to be an unsupported binary file. Upload a PDF, DOCX, TXT, MD, CSV, or photo (JPG/PNG/WebP).`
      );
    }
    const pageTexts = splitTextIntoVirtualPages(rawText, VIRTUAL_TEXT_PAGE_TARGET_CHARS);
    if (pageTexts.length === 0) {
      throw new Error(`"${file.name}" has no readable text content.`);
    }
    const doc = await buildAndStoreTextStudyDocument({
      file,
      slot,
      pageTexts,
      sourceKind,
      onProgress,
    });
    return { kind: 'document', doc };
  }

  const extMatch = /\.([a-z0-9]{1,8})$/i.exec(lower);
  const extLabel = extMatch ? `.${extMatch[1]}` : 'this binary';
  throw new Error(
    `Unsupported file format (${extLabel}). Upload a PDF, DOCX, TXT, MD, CSV${slot === 'question' ? ', or photo (PNG/JPG/WebP)' : ''}.`
  );
}

export function clampPdfPageRange(
  range: PdfPageRange,
  totalPages: number
): PdfPageRange {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const rawStart = Number.isFinite(range.startPage) ? Math.floor(range.startPage) : 1;
  const rawEnd = Number.isFinite(range.endPage) ? Math.floor(range.endPage) : safeTotal;
  const startPage = Math.max(1, Math.min(safeTotal, rawStart));
  const endPage = Math.max(startPage, Math.min(safeTotal, rawEnd));
  return { startPage, endPage };
}

export function isPdfLikelyScanned(doc: IndexedPdfDocument): boolean {
  if (doc.totalPages <= 0) return false;
  if (doc.totalChars < doc.totalPages * SCANNED_PAGE_MIN_CHARS) return true;
  const scannedCount = doc.pages.filter(
    (p) => p.charCount < SCANNED_PAGE_MIN_CHARS || p.isScanned
  ).length;
  return scannedCount >= Math.ceil(doc.totalPages * 0.5);
}

export function isPageRangeScanned(
  doc: IndexedPdfDocument,
  range: PdfPageRange
): boolean {
  const clamped = clampPdfPageRange(range, doc.totalPages);
  const selectedPages = doc.pages.filter(
    (p) => p.pageNumber >= clamped.startPage && p.pageNumber <= clamped.endPage
  );
  if (selectedPages.length === 0) {
    return isPdfLikelyScanned(doc);
  }
  const scannedInSelected = selectedPages.filter(
    (p) => p.charCount < SCANNED_PAGE_MIN_CHARS || p.isScanned
  ).length;
  const totalCharsInRange = selectedPages.reduce((sum, p) => sum + p.charCount, 0);
  return (
    scannedInSelected >= Math.ceil(selectedPages.length * 0.5) ||
    totalCharsInRange < selectedPages.length * SCANNED_PAGE_MIN_CHARS
  );
}

export function getDefaultQuestionPageRange(doc: IndexedPdfDocument): PdfPageRange {
  const safeTotal = Math.max(1, doc.totalPages);
  if (isPdfLikelyScanned(doc)) {
    return { startPage: 1, endPage: Math.min(2, safeTotal) };
  }
  return { startPage: 1, endPage: Math.min(6, safeTotal) };
}

export function getPageNumbersInRange(
  range: PdfPageRange,
  totalPages: number,
  maxCount?: number
): number[] {
  const clamped = clampPdfPageRange(range, totalPages);
  const pages: number[] = [];
  for (let p = clamped.startPage; p <= clamped.endPage; p++) {
    pages.push(p);
    if (typeof maxCount === 'number' && pages.length >= maxCount) {
      break;
    }
  }
  return pages;
}

/**
 * Renders selected PDF pages onto an offscreen canvas at FULL uncropped page width & height
 * (default sharp ~1.85x scale, JPEG quality ~0.82) so bottom questions like Q5(c) are never cut off.
 */
export async function renderPdfPagesToJpeg(
  docId: string,
  pageNumbers: readonly number[],
  options?: {
    maxPages?: number;
    scale?: number;
    maxDimensionPx?: number;
    jpegQuality?: number;
    maxBase64Chars?: number;
    labelPrefix?: string;
  }
): Promise<RenderedPdfPageImage[]> {
  const maxPages = Math.min(options?.maxPages ?? MAX_SCANNED_RENDER_PAGES, MAX_SCANNED_RENDER_PAGES);
  const targetScale = options?.scale ?? SCANNED_RENDER_DEFAULT_SCALE;
  const maxCanvasSidePx = options?.maxDimensionPx ?? 3200;
  const baseQuality = options?.jpegQuality ?? SCANNED_RENDER_DEFAULT_QUALITY;
  const maxBase64Chars = options?.maxBase64Chars ?? MAX_RENDERED_PAGE_BASE64_CHARS;

  const blob = await idbGetBlob(docId);
  if (!blob) {
    throw new Error(
      'Original PDF binary is no longer cached in browser memory. Please re-attach the PDF to render scanned pages.'
    );
  }

  const pdfjs = await getPdfJs();
  const buffer = await blob.arrayBuffer();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  });
  const pdfDoc = await loadingTask.promise;

  const uniquePages = Array.from(
    new Set(
      pageNumbers
        .map((n) => Math.floor(n))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= pdfDoc.numPages)
    )
  ).slice(0, maxPages);

  const rendered: RenderedPdfPageImage[] = [];

  try {
    for (const pageNum of uniquePages) {
      const page = await pdfDoc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const longestSide = Math.max(baseViewport.width, baseViewport.height, 1);

      // Keep full page completely uncropped; cap only extreme giant poster pages to browser canvas limits
      const safeScale = Math.min(targetScale, maxCanvasSidePx / longestSide);
      const renderScale = Math.max(0.5, safeScale);
      const viewport = page.getViewport({ scale: renderScale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        page.cleanup();
        continue;
      }

      // Fill solid white background before rendering transparent PDF canvas
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: ctx,
        canvas,
        viewport,
      }).promise;

      // Encode full uncropped page; step down JPEG quality only if base64 exceeds safe server byte cap
      let quality = baseQuality;
      let dataUrl = canvas.toDataURL('image/jpeg', quality);
      let base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;

      while (base64Data.length > maxBase64Chars && quality > 0.52) {
        quality = Number((quality - 0.1).toFixed(2));
        dataUrl = canvas.toDataURL('image/jpeg', quality);
        base64Data = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      }

      const approxBytes = Math.round((base64Data.length * 3) / 4);
      const prefix = options?.labelPrefix ? `${options.labelPrefix} ` : '';
      rendered.push({
        id: `pdfimg_${Date.now()}_${pageNum}_${Math.random().toString(36).slice(2, 6)}`,
        name: `${prefix}p.${pageNum}.jpg`.slice(0, 120),
        mimeType: 'image/jpeg',
        base64Data,
        previewUrl: dataUrl,
        sizeBytes: approxBytes,
        pageNumber: pageNum,
      });

      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    await loadingTask.destroy();
  }

  return rendered;
}

const STOP_WORDS = new Set([
  'in', 'on', 'at', 'to', 'of', 'by', 'as', 'is', 'it', 'be', 'or', 'an', 'do', 'if', 'no',
  'so', 'up', 'we', 'he', 'me', 'my', 'us', 'am', 'go',
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our',
  'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now', 'old', 'see', 'two',
  'way', 'who', 'did', 'its', 'let', 'put', 'say', 'she', 'too', 'use', 'that', 'with', 'have',
  'this', 'will', 'your', 'from', 'they', 'know', 'want', 'been', 'good', 'much', 'some',
  'time', 'very', 'when', 'come', 'here', 'just', 'like', 'long', 'make', 'many', 'more',
  'only', 'over', 'such', 'take', 'than', 'them', 'well', 'were', 'what', 'which', 'their',
  'there', 'about', 'would', 'these', 'other', 'into', 'could', 'after', 'first', 'also',
  'solve', 'solving', 'solved', 'question', 'questions', 'answer', 'answers', 'answering',
  'explain', 'explaining', 'describe', 'discuss', 'elaborate', 'please', 'book', 'books',
  'textbook', 'textbooks', 'pdf', 'pdfs', 'slides', 'slide', 'notes', 'note', 'paper',
  'sheet', 'doc', 'document', 'documents', 'file', 'files', 'exam', 'assignment', 'using',
  'based', 'according', 'attached', 'uploaded', 'given', 'provided', 'reference', 'find',
  'search', 'look', 'check', 'read', 'write', 'show', 'give', 'tell', 'help', 'marks',
  'part', 'section', 'page', 'pages', 'chapter', 'chapters', 'previous', 'earlier',
  'above', 'last', 'same', 'topic', 'concept', 'problem', 'problems', 'bro', 'sir',
]);

const EXPLICIT_BOOK_TARGET_REF_REGEX =
  /\b(?:chapter|ch\.?|page|pages|pg\.?|p\.?|pp\.?|section|sec\.?|unit|module|week|lecture|exercise|ex\.?|problem|prob\.?|q|question|questions)\s*(?:#\s*|no\.?\s*)?(?:\d+[a-z]?|\([a-z0-9]+\)|[ivxlcdm]+)\b/i;

const REFERENTIAL_BOOK_PROMPT_REGEX =
  /\b(?:solve|answer|explain|describe|discuss|find|check|use|using|from|in|according\s+to|based\s+on)\b[\s\S]{0,48}\b(?:the\s+question|this\s+question|that\s+question|my\s+question|the\s+problem|this\s+problem|the\s+topic|this\s+topic|it|this|that|them|from\s+(?:this|the|my|attached|uploaded)\s+(?:book|textbook|pdf|slides?|notes?|doc|document|file))\b/i;

/**
 * Extracts concrete topic words from a prompt by stripping generic command and book-reference words
 * (such as "solve", "question", "answer", "from", "this", "book", "PDF") while keeping operators like "vs".
 */
function extractConcreteTopicQuery(raw: string): string {
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    .replace(
      /\b(?:please|can\s+you|could\s+you|now|bro|sir)?\s*(?:solve|answer|explain|describe|discuss|find|check|read|use|using)\s+(?:the\s+|this\s+|that\s+|my\s+|it\s+)?(?:question|questions|problem|problems|topic|concept|answer|it|this|that)?\s*(?:from|in|using|according\s+to|based\s+on)?\s*(?:this|the|my|attached|uploaded)?\s*(?:reference\s+)?(?:book|books|textbook|textbooks|pdf|pdfs|slides|slide|notes|note|document|doc|file|paper)?\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  const topicTokens = tokenizeForBm25(cleaned);
  if (topicTokens.length === 0) {
    return '';
  }

  // Preserve "vs" comparisons (e.g. "ram vs rom vs gpu vs processor") when present in the cleaned text
  if (/\b(?:vs\.?|versus)\b/i.test(cleaned) && cleaned.length <= 240) {
    return cleaned;
  }
  return topicTokens.join(' ');
}

/**
 * History-Aware PDF Query Rewriting:
 * Before searching chunks in an attached book/PDF, checks if the current user message is
 * referential or lacks a concrete topic (e.g. "solve the question from this book",
 * "answer from the book", "explain this from the PDF", "use the book", "solve it")
 * without naming a specific chapter/page/question number.
 * If so, automatically extracts/combines the concrete topic from the most recent substantive
 * user message in the same thread (e.g., "ram vs rom vs gpu vs processor") and searches
 * book pages with THAT topic—never generic words like "solve" or "question".
 */
export function resolveHistoryAwareBookSearchQuery(
  currentPrompt: string,
  priorUserPrompts: readonly string[] = []
): string {
  const trimmedCurrent = currentPrompt.trim();
  const hasExplicitChapterPageOrQuestionNum = EXPLICIT_BOOK_TARGET_REF_REGEX.test(trimmedCurrent);
  const currentTopicTokens = tokenizeForBm25(trimmedCurrent);
  const currentConcreteTopic = extractConcreteTopicQuery(trimmedCurrent);

  const isReferentialOrTopicless =
    !hasExplicitChapterPageOrQuestionNum &&
    (currentTopicTokens.length <= 1 ||
      (REFERENTIAL_BOOK_PROMPT_REGEX.test(trimmedCurrent) && currentTopicTokens.length <= 3));

  if (!isReferentialOrTopicless) {
    return currentConcreteTopic || currentTopicTokens.join(' ') || trimmedCurrent;
  }

  // Walk backwards through prior user messages in the same thread to find the most recent substantive topic
  for (let i = priorUserPrompts.length - 1; i >= 0; i--) {
    const candidate = (priorUserPrompts[i] ?? '').trim();
    if (!candidate) continue;
    const candidateTokens = tokenizeForBm25(candidate);
    if (candidateTokens.length === 0) continue;
    // Skip prior messages that were themselves purely referential ("solve it", "use the book")
    if (
      !EXPLICIT_BOOK_TARGET_REF_REGEX.test(candidate) &&
      candidateTokens.length <= 1 &&
      REFERENTIAL_BOOK_PROMPT_REGEX.test(candidate)
    ) {
      continue;
    }

    const priorConcreteTopic = extractConcreteTopicQuery(candidate) || candidateTokens.join(' ');
    if (priorConcreteTopic) {
      if (currentConcreteTopic && !priorConcreteTopic.toLowerCase().includes(currentConcreteTopic.toLowerCase())) {
        return `${priorConcreteTopic} ${currentConcreteTopic}`.trim();
      }
      return priorConcreteTopic;
    }
  }

  return currentConcreteTopic || currentTopicTokens.join(' ') || trimmedCurrent;
}

export function tokenizeForBm25(text: string): string[] {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!matches) return [];
  const tokens: string[] = [];
  for (const raw of matches) {
    if (raw.length < 2) continue;
    if (STOP_WORDS.has(raw)) continue;
    tokens.push(raw);
  }
  return tokens;
}

/**
 * Lightweight technical stemmer so plural/inflected forms (e.g. "printers", "caching",
 * "scheduling", "normalization", "matrices") match root textbook terminology cleanly.
 */
export function stemTechnicalToken(token: string): string {
  const t = token.toLowerCase();
  if (t.length <= 4) return t;
  if (t.endsWith('ies') && t.length > 5) return `${t.slice(0, -3)}y`;
  if (t.endsWith('ation') && t.length > 7) return t.slice(0, -5);
  if (t.endsWith('tion') && t.length > 6) return t.slice(0, -4);
  if (t.endsWith('ment') && t.length > 6) return t.slice(0, -4);
  if (t.endsWith('ing') && t.length > 5) return t.slice(0, -3);
  if (t.endsWith('ers') && t.length > 5) return t.slice(0, -3);
  if (t.endsWith('ed') && t.length > 5) return t.slice(0, -2);
  if (t.endsWith('es') && t.length > 5 && /(?:ch|sh|ss|x|z)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is') && t.length > 4) {
    return t.slice(0, -1);
  }
  return t;
}

interface AcademicConceptCluster {
  triggers: readonly string[];
  expansions: readonly string[];
}

/**
 * High-signal CSE & academic concept expansion clusters bridging exam phrasing
 * to textbook wording (e.g., "working memory" -> "ram / primary memory",
 * "dot matrix impact mechanism" -> "wire pins / inked ribbon / solenoid").
 */
const ACADEMIC_CONCEPT_CLUSTERS: readonly AcademicConceptCluster[] = [
  {
    triggers: [
      'working memory',
      'primary memory',
      'main memory',
      'volatile memory',
      'scratchpad',
      'scratchpad memory',
      'temporary workspace',
      'fast temporary memory',
      'ram',
      'sram',
      'dram',
    ],
    expansions: [
      'ram',
      'primary memory',
      'main memory',
      'cache',
      'registers',
      'volatile',
      'dram',
      'sram',
      'random access memory',
      'flip flop',
      'capacitor',
      'refresh',
    ],
  },
  {
    triggers: [
      'dot matrix',
      'impact printer',
      'impact mechanism',
      'pin-striking ribbon',
      'pin striking ribbon',
      'pin-striking',
      'pin striking',
      'striking ribbon',
      'pins strike',
      'inked ribbon',
      'hammer ribbon',
      'ribbon printer',
      'daisy wheel',
      'line printer',
    ],
    expansions: [
      'dot matrix',
      'dot matrix printer',
      'wire pins',
      'print head',
      'inked ribbon',
      'solenoid',
      'electromagnet',
      'hammer',
      'striking',
      'impact printer',
      'daisy wheel',
      'line printer',
      'carbon copy',
    ],
  },
  {
    triggers: ['non impact printer', 'non-impact printer', 'laser printer', 'inkjet', 'thermal printer'],
    expansions: ['toner', 'drum', 'fuser', 'electrostatic', 'nozzle', 'inkjet', 'laser', 'piezoelectric', 'thermal'],
  },
  {
    triggers: ['optical disk', 'optical disc', 'cd', 'dvd', 'blu ray', 'lands', 'pits'],
    expansions: ['lands', 'pits', 'laser', 'photodiode', 'reflective', 'polycarbonate', 'spiral track', 'optical storage', 'cd-rom'],
  },
  {
    triggers: ['magnetic disk', 'hard disk', 'hdd', 'disk access', 'seek time', 'rotational latency'],
    expansions: ['platter', 'track', 'sector', 'cylinder', 'seek time', 'rotational latency', 'transfer rate', 'read write head', 'spindle', 'rpm'],
  },
  {
    triggers: ['secondary storage', 'auxiliary storage', 'non volatile', 'ssd', 'flash memory', 'rom', 'eeprom'],
    expansions: ['secondary memory', 'non volatile', 'flash memory', 'nand', 'solid state', 'magnetic tape', 'rom', 'prom', 'eprom', 'eeprom'],
  },
  {
    triggers: ['cache', 'cache memory', 'scratchpad', 'on-chip memory', 'high-speed buffer', 'locality', 'hit ratio', 'miss penalty'],
    expansions: ['cache', 'registers', 'primary memory', 'ram', 'temporal locality', 'spatial locality', 'hit ratio', 'miss rate', 'direct mapped', 'set associative', 'write through', 'write back', 'sram', 'memory hierarchy'],
  },
  {
    triggers: ['virtual memory', 'paging', 'page fault', 'thrashing', 'segmentation', 'tlb'],
    expansions: ['virtual memory', 'page table', 'page fault', 'demand paging', 'frame', 'tlb', 'mmu', 'thrashing', 'swap', 'lru', 'fifo'],
  },
  {
    triggers: ['booting', 'bootstrap', 'cold boot', 'warm boot', 'bios', 'uefi', 'post'],
    expansions: ['booting', 'bootstrap', 'bios', 'uefi', 'post', 'power on self test', 'mbr', 'bootloader', 'rom', 'kernel', 'operating system'],
  },
  {
    triggers: ['ipos', 'instruction cycle', 'machine cycle', 'cpu', 'processor', 'alu', 'control unit', 'register'],
    expansions: ['fetch', 'decode', 'execute', 'store', 'alu', 'control unit', 'program counter', 'instruction register', 'mar', 'mdr', 'accumulator', 'bus', 'pipelining', 'von neumann'],
  },
  {
    triggers: ['operating system', 'process', 'thread', 'scheduling', 'deadlock', 'semaphore', 'mutex'],
    expansions: ['process', 'thread', 'pcb', 'context switch', 'round robin', 'fcfs', 'sjf', 'deadlock', 'mutual exclusion', 'hold and wait', 'circular wait', 'banker', 'semaphore', 'critical section'],
  },
  {
    triggers: ['network topology', 'topology', 'star', 'ring', 'bus', 'mesh', 'lan', 'wan'],
    expansions: ['star topology', 'ring topology', 'bus topology', 'mesh topology', 'hub', 'switch', 'backbone', 'terminator', 'token', 'node', 'point to point'],
  },
  {
    triggers: ['dns', 'domain name', 'url', 'resolver', 'ip address', 'ipv4', 'subnet', 'cidr'],
    expansions: ['dns', 'domain name system', 'resolver', 'root server', 'tld', 'authoritative', 'recursive', 'iterative', 'ipv4', 'classful', 'loopback', 'subnet mask', 'cidr', 'dhcp'],
  },
  {
    triggers: ['tcp', 'udp', 'osi', 'handshake', 'congestion', 'routing', 'arp', 'http'],
    expansions: ['osi model', 'tcp', 'udp', 'three way handshake', 'syn', 'ack', 'sliding window', 'flow control', 'congestion control', 'mac address', 'arp', 'router', 'packet switching'],
  },
  {
    triggers: ['database', 'dbms', 'normalization', '1nf', '2nf', '3nf', 'bcnf', 'acid', 'transaction', 'sql'],
    expansions: ['normalization', 'functional dependency', 'primary key', 'foreign key', 'candidate key', 'transitive dependency', 'atomicity', 'consistency', 'isolation', 'durability', 'b tree', 'indexing', 'join'],
  },
  {
    triggers: ['hash table', 'hashing', 'binary search', 'tree', 'graph', 'dijkstra', 'bfs', 'dfs', 'heap', 'sorting'],
    expansions: ['collision', 'chaining', 'open addressing', 'load factor', 'avl', 'binary search tree', 'priority queue', 'shortest path', 'minimum spanning tree', 'kruskal', 'prim', 'dynamic programming', 'master theorem', 'recurrence'],
  },
  {
    triggers: ['boolean', 'logic gate', 'karnaugh', 'k map', 'flip flop', 'multiplexer', 'adder', 'complement'],
    expansions: ['boolean algebra', 'de morgan', 'minterm', 'maxterm', 'sop', 'pos', 'nand', 'nor', 'xor', 'jk flip flop', 'mux', 'decoder', 'half adder', 'full adder', 'twos complement'],
  },
  {
    triggers: ['automata', 'dfa', 'nfa', 'regular expression', 'cfg', 'turing', 'compiler', 'parsing'],
    expansions: ['finite automaton', 'deterministic', 'nondeterministic', 'regular language', 'context free grammar', 'pushdown automaton', 'pumping lemma', 'lexical analysis', 'syntax analysis', 'parse tree'],
  },
  {
    triggers: ['sdlc', 'software engineering', 'waterfall', 'agile', 'scrum', 'testing', 'uml'],
    expansions: ['requirements', 'waterfall', 'agile', 'scrum', 'sprint', 'use case', 'class diagram', 'black box', 'white box', 'unit testing', 'integration testing'],
  },
];

interface ExpandedQueryProfile {
  exactTermWeights: Map<string, number>;
  stemmedTermWeights: Map<string, number>;
  phrases: Set<string>;
  charTrigramVector: Map<number, number>;
}

/**
 * Fast hashed character 3-gram vector for lightweight semantic/morphological similarity
 * (catches hyphenation variants, OCR slips like "solenold"/"solenoid", and partial stems).
 */
function buildCharTrigramVector(text: string): Map<number, number> {
  const vec = new Map<number, number>();
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1_800);
  if (normalized.length < 3) return vec;

  const words = normalized.split(' ');
  for (let wIdx = 0; wIdx < words.length && wIdx < 240; wIdx++) {
    const word = words[wIdx];
    if (word.length < 3 || STOP_WORDS.has(word)) continue;
    const padded = ` ${word} `;
    for (let i = 0; i <= padded.length - 3; i++) {
      // Compact 21-bit integer key for ASCII trigram (zero string allocations in hot loop)
      const key =
        (padded.charCodeAt(i) << 14) |
        (padded.charCodeAt(i + 1) << 7) |
        padded.charCodeAt(i + 2);
      vec.set(key, (vec.get(key) ?? 0) + 1);
    }
  }
  return vec;
}

function cosineSimilaritySparse(a: Map<number, number>, b: Map<number, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const val of a.values()) normA += val * val;
  for (const val of b.values()) normB += val * val;
  if (normA === 0 || normB === 0) return 0;

  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const [key, val] of smaller.entries()) {
    const other = larger.get(key);
    if (other) {
      dot += val * other;
    }
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Builds a Hybrid Semantic Query Profile:
 * 1. Exact tokens + explicit keywords
 * 2. Stemmed roots
 * 3. Automatic CSE/academic synonym & concept expansions (weighted slightly below exact terms)
 * 4. Exact + expanded key phrases
 * 5. Character 3-gram cosine vector
 */
export function buildHybridQueryProfile(
  rawText: string,
  boostedKeywords: readonly string[] = []
): ExpandedQueryProfile {
  const exactTermWeights = new Map<string, number>();
  const stemmedTermWeights = new Map<string, number>();
  const phrases = new Set<string>();

  const addTerm = (tok: string, weight: number) => {
    const clean = tok.trim().toLowerCase();
    if (clean.length < 2 || STOP_WORDS.has(clean)) return;
    exactTermWeights.set(clean, Math.max(exactTermWeights.get(clean) ?? 0, weight));
    const stem = stemTechnicalToken(clean);
    if (stem.length >= 2) {
      stemmedTermWeights.set(stem, Math.max(stemmedTermWeights.get(stem) ?? 0, weight * 0.88));
    }
  };

  for (const kw of boostedKeywords) {
    const cleanKw = kw.trim().toLowerCase();
    if (cleanKw.includes(' ') && cleanKw.length >= 5) {
      phrases.add(cleanKw);
    }
    for (const tok of tokenizeForBm25(cleanKw)) {
      addTerm(tok, 2.2);
    }
  }

  const rawTokens = tokenizeForBm25(rawText);
  for (const tok of rawTokens.slice(0, 140)) {
    const prev = exactTermWeights.get(tok) ?? 0;
    addTerm(tok, Math.min(3.0, prev > 0 ? prev + 0.35 : 1.15));
  }
  for (let i = 0; i < Math.min(rawTokens.length - 1, 60); i++) {
    phrases.add(`${rawTokens[i]} ${rawTokens[i + 1]}`);
  }

  // Automatic CSE/academic concept & synonym expansion
  const lowerQuery = `${rawText} ${boostedKeywords.join(' ')}`.toLowerCase();
  const expandedTextParts: string[] = [rawText, ...boostedKeywords];
  let matchedClusterCount = 0;

  for (const cluster of ACADEMIC_CONCEPT_CLUSTERS) {
    const triggered = cluster.triggers.some((trig) =>
      trig.includes(' ')
        ? lowerQuery.includes(trig)
        : exactTermWeights.has(trig) || stemmedTermWeights.has(stemTechnicalToken(trig))
    );
    if (!triggered) continue;
    matchedClusterCount += 1;
    for (const exp of cluster.expansions) {
      expandedTextParts.push(exp);
      if (exp.includes(' ') && exp.length >= 5) {
        phrases.add(exp);
      }
      for (const expTok of tokenizeForBm25(exp)) {
        addTerm(expTok, 0.92);
      }
    }
    if (matchedClusterCount >= 5) break;
  }

  const charTrigramVector = buildCharTrigramVector(expandedTextParts.join(' '));

  return {
    exactTermWeights,
    stemmedTermWeights,
    phrases,
    charTrigramVector,
  };
}

/**
 * Optional dense semantic reranker leveraging the server's existing Gemini embedding endpoint
 * (`POST /api/study-brain/rank-embeddings`). Fails silently and rapidly (<= 5.5s) so browser-local
 * Hybrid Semantic retrieval always remains fast and resilient.
 */
async function rankPdfChunksWithGeminiEmbeddings(params: {
  query: string;
  candidates: Array<{ id: string; text: string }>;
  token?: string;
  signal?: AbortSignal;
}): Promise<Map<string, { rank: number; similarity: number }>> {
  const resultMap = new Map<string, { rank: number; similarity: number }>();
  if (!params.token || params.candidates.length < 2 || !params.query.trim()) {
    return resultMap;
  }

  const timeoutController = new AbortController();
  const onOuterAbort = () => timeoutController.abort();
  params.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const timeoutId = window.setTimeout(() => timeoutController.abort(), 5_500);

  try {
    const response = await fetch('/api/study-brain/rank-embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        query: params.query.slice(0, 600),
        chunks: params.candidates.slice(0, 36).map((c) => ({
          id: c.id,
          text: c.text.slice(0, 1_100),
        })),
      }),
      signal: timeoutController.signal,
    });
    if (!response.ok) return resultMap;
    const payload = (await response.json()) as {
      unavailable?: boolean;
      rankings?: Array<{ id?: string; rank?: number; similarity?: number }>;
    };
    if (payload.unavailable || !Array.isArray(payload.rankings)) {
      return resultMap;
    }
    for (const item of payload.rankings) {
      if (
        typeof item.id === 'string' &&
        typeof item.rank === 'number' &&
        typeof item.similarity === 'number'
      ) {
        resultMap.set(item.id, { rank: item.rank, similarity: item.similarity });
      }
    }
  } catch {
    // Non-fatal: fall back seamlessly to client-side Hybrid Semantic scoring
  } finally {
    window.clearTimeout(timeoutId);
    params.signal?.removeEventListener('abort', onOuterAbort);
  }
  return resultMap;
}

/**
 * Hybrid Semantic Textbook & Slide Retrieval across one or multiple indexed Reference PDFs:
 * Combines automatic CSE/academic concept & synonym expansion + technical stemming +
 * heading-boosted BM25 + character 3-gram cosine similarity + optional dense Gemini embeddings.
 * Formats pages with explicit `[Book: <Title>, p. X]` or `[Slides: <Title>, p. Y]` headers.
 */
export function retrieveRelevantBookPages(
  books: readonly IndexedPdfDocument[],
  queryText: string,
  options?: {
    minPages?: number;
    maxPages?: number;
    maxChars?: number;
    embeddingBoostByChunkId?: ReadonlyMap<string, { rank: number; similarity: number }>;
  }
): BookRetrievalResult {
  const minPages = options?.minPages ?? 8;
  const maxPages = options?.maxPages ?? 14;
  const maxChars = options?.maxChars ?? DEFAULT_BOOK_RETRIEVAL_MAX_CHARS;

  const allChunks: Array<PdfTextChunk & { resolvedSourceKind: ReferenceSourceKind }> = [];
  const pageLookup = new Map<
    string,
    { bookTitle: string; sourceKind: ReferenceSourceKind; pageNumber: number; text: string }
  >();

  for (const book of books) {
    const sourceKind = getReferenceSourceKind(book);
    for (const page of book.pages) {
      if (page.text.trim().length > 0) {
        pageLookup.set(`${book.id}::${page.pageNumber}`, {
          bookTitle: book.title,
          sourceKind,
          pageNumber: page.pageNumber,
          text: page.text,
        });
      }
    }
    for (const chunk of book.chunks) {
      allChunks.push({ ...chunk, resolvedSourceKind: sourceKind });
    }
  }

  if (allChunks.length === 0) {
    return {
      content: '',
      selectedPages: [],
      totalChars: 0,
      matchedBookTitles: [],
    };
  }

  const queryProfile = buildHybridQueryProfile(queryText);

  // Split compound multi-part queries (on "and", ",", ";", "vs", "?") into independent sub-queries
  // so every distinct concept retrieves its own top textbook pages instead of one concept hogging all slots.
  const splitCompoundBookQuery = (rawQuery: string): string[] => {
    const normalized = rawQuery.replace(/\s+/g, ' ').trim();
    if (!normalized) return [];
    const rawParts = normalized
      .split(/\s*(?:;|,(?:\s+(?:and|or)\b)?|\?\s+|\band\b|\b(?:vs\.?|versus|as\s+well\s+as)\b)\s*/i)
      .map((part) => part.trim())
      .filter((part) => part.length >= 3);
    const validParts: string[] = [];
    const seenKeys = new Set<string>();
    for (const part of rawParts) {
      const tokens = tokenizeForBm25(part);
      const lowerPart = part.toLowerCase();
      const hitsConceptCluster = ACADEMIC_CONCEPT_CLUSTERS.some((cluster) =>
        cluster.triggers.some((trigger) => lowerPart.includes(trigger))
      );
      if (tokens.length < 2 && !(tokens.length === 1 && hitsConceptCluster)) {
        continue;
      }
      const dedupKey = tokens.slice(0, 6).join(' ');
      if (!dedupKey || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      validParts.push(part);
      if (validParts.length >= 4) break;
    }
    return validParts.length >= 2 ? validParts : [];
  };

  const subQueries = splitCompoundBookQuery(queryText);
  const subProfiles = subQueries.map((sq) => buildHybridQueryProfile(sq));

  const N = allChunks.length;
  const docTokens: Array<{
    chunk: PdfTextChunk & { resolvedSourceKind: ReferenceSourceKind };
    tf: Map<string, number>;
    stemTf: Map<string, number>;
    headingTokens: Set<string>;
    headingStems: Set<string>;
    trigramVec: Map<number, number>;
    len: number;
    lower: string;
    headingLower: string;
  }> = new Array(N);
  const df = new Map<string, number>();
  const stemDf = new Map<string, number>();
  let totalLen = 0;

  for (let i = 0; i < N; i++) {
    const chunk = allChunks[i];
    const tokens = tokenizeForBm25(chunk.text);
    const tf = new Map<string, number>();
    const stemTf = new Map<string, number>();
    for (const t of tokens) {
      tf.set(t, (tf.get(t) ?? 0) + 1);
      const st = stemTechnicalToken(t);
      stemTf.set(st, (stemTf.get(st) ?? 0) + 1);
    }
    for (const uniqueTerm of tf.keys()) {
      df.set(uniqueTerm, (df.get(uniqueTerm) ?? 0) + 1);
    }
    for (const uniqueStem of stemTf.keys()) {
      stemDf.set(uniqueStem, (stemDf.get(uniqueStem) ?? 0) + 1);
    }

    const headingText = `${chunk.bookTitle} ${chunk.text.split('\n').slice(0, 3).join(' ')}`;
    const headingTokList = tokenizeForBm25(headingText);
    const headingTokens = new Set(headingTokList);
    const headingStems = new Set(headingTokList.map(stemTechnicalToken));

    totalLen += tokens.length;
    docTokens[i] = {
      chunk,
      tf,
      stemTf,
      headingTokens,
      headingStems,
      trigramVec: buildCharTrigramVector(chunk.text),
      len: tokens.length,
      lower: chunk.text.toLowerCase(),
      headingLower: headingText.toLowerCase(),
    };
  }

  const avgdl = Math.max(1, totalLen / N);
  const k1 = 1.5;
  const b = 0.75;

  type PageScoreEntry = {
    bookId: string;
    bookTitle: string;
    sourceKind: ReferenceSourceKind;
    pageNumber: number;
    bestScore: number;
    hits: number;
  };

  const scoreChunksForProfile = (
    profile: ReturnType<typeof buildHybridQueryProfile>,
    applyEmbeddingBoost: boolean
  ): Map<string, PageScoreEntry> => {
    const map = new Map<string, PageScoreEntry>();
    if (profile.exactTermWeights.size === 0) return map;

    for (let i = 0; i < N; i++) {
      const entry = docTokens[i];
      if (entry.len === 0) continue;

      let score = 0;
      let matchedTerms = 0;
      let headingHits = 0;
      const matchedStems = new Set<string>();

      for (const [term, qWeight] of profile.exactTermWeights.entries()) {
        const freq = entry.tf.get(term);
        if (!freq) continue;
        matchedTerms += 1;
        matchedStems.add(stemTechnicalToken(term));
        if (entry.headingTokens.has(term)) {
          headingHits += 1;
        }
        const docFreq = df.get(term) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        const denom = freq + k1 * (1 - b + (b * entry.len) / avgdl);
        score += idf * ((freq * (k1 + 1)) / denom) * qWeight;
      }

      // Stemmed matches (rescue morphological variants missed by exact match)
      for (const [stem, sWeight] of profile.stemmedTermWeights.entries()) {
        if (matchedStems.has(stem)) continue;
        const freq = entry.stemTf.get(stem);
        if (!freq) continue;
        matchedTerms += 0.75;
        if (entry.headingStems.has(stem)) {
          headingHits += 0.75;
        }
        const docFreq = stemDf.get(stem) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        const denom = freq + k1 * (1 - b + (b * entry.len) / avgdl);
        score += idf * ((freq * (k1 + 1)) / denom) * sWeight * 0.72;
      }

      // Phrase / expanded bigram boost
      if (profile.phrases.size > 0) {
        let phraseHits = 0;
        for (const phrase of profile.phrases) {
          if (entry.lower.includes(phrase)) {
            phraseHits += 1;
            if (entry.headingLower.includes(phrase)) {
              phraseHits += 0.6;
            }
            if (phraseHits >= 3) break;
          }
        }
        if (phraseHits > 0) {
          score = (score + 1.2 * phraseHits) * (1 + 0.16 * phraseHits);
        }
      }

      // Heading / slide-title boost
      if (headingHits > 0) {
        score *= 1 + Math.min(0.45, 0.18 * headingHits);
      }

      // Lightweight character 3-gram cosine semantic similarity (rescues paraphrases & OCR slips)
      const trigramSim = cosineSimilaritySparse(
        profile.charTrigramVector,
        entry.trigramVec
      );
      if (trigramSim >= 0.08) {
        score += trigramSim * 6.5;
      }

      // Optional dense Gemini embedding boost via RRF-weighted similarity
      if (applyEmbeddingBoost) {
        const embedInfo = options?.embeddingBoostByChunkId?.get(entry.chunk.id);
        if (embedInfo && embedInfo.similarity >= 0.35) {
          score += embedInfo.similarity * 8.5 + 14 / (30 + embedInfo.rank);
        }
      }

      if (matchedTerms >= 3) {
        score *= 1.12;
      }

      const key = `${entry.chunk.bookId}::${entry.chunk.pageNumber}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          bookId: entry.chunk.bookId,
          bookTitle: entry.chunk.bookTitle,
          sourceKind: entry.chunk.resolvedSourceKind,
          pageNumber: entry.chunk.pageNumber,
          bestScore: score,
          hits: score > 0 ? 1 : 0,
        });
      } else {
        const nextBest = Math.max(existing.bestScore, score);
        const bonus = score > 0 ? Math.min(existing.bestScore, score) * 0.15 : 0;
        existing.bestScore = nextBest + bonus;
        if (score > 0) existing.hits += 1;
      }
    }

    return map;
  };

  // Aggregate best Hybrid Semantic score per (bookId, pageNumber)
  let pageScoreMap = new Map<string, PageScoreEntry>();

  if (queryProfile.exactTermWeights.size > 0) {
    pageScoreMap = scoreChunksForProfile(queryProfile, true);
  } else {
    // Broad prompt with no distinctive keywords — fall back to opening pages evenly across sources
    for (const book of books) {
      const sourceKind = getReferenceSourceKind(book);
      let added = 0;
      for (const page of book.pages) {
        if (page.text.trim().length === 0) continue;
        const key = `${book.id}::${page.pageNumber}`;
        pageScoreMap.set(key, {
          bookId: book.id,
          bookTitle: book.title,
          sourceKind,
          pageNumber: page.pageNumber,
          bestScore: 1 / (1 + added * 0.1),
          hits: 1,
        });
        added += 1;
        if (added >= maxPages) break;
      }
    }
  }

  const rankedPages = Array.from(pageScoreMap.values()).sort((a, b) => {
    if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
    return a.pageNumber - b.pageNumber;
  });

  // Keep strongly matching pages first, up to maxPages.
  // When compound sub-queries were detected, interleave top pages round-robin across every sub-query
  // so each distinct concept gets dedicated textbook page slots before filling any remainder.
  const positivePages = rankedPages.filter((p) => p.bestScore > 0);
  let chosen: PageScoreEntry[] = [];
  if (subProfiles.length >= 2) {
    const subRankedLists = subProfiles.map((sp) =>
      Array.from(scoreChunksForProfile(sp, false).values())
        .filter((p) => p.bestScore > 0)
        .sort((a, b) => {
          if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
          return a.pageNumber - b.pageNumber;
        })
    );
    const chosenKeys = new Set<string>();
    const cursors = subRankedLists.map(() => 0);
    let progressed = true;
    while (chosen.length < maxPages && progressed) {
      progressed = false;
      for (let qIdx = 0; qIdx < subRankedLists.length && chosen.length < maxPages; qIdx++) {
        const list = subRankedLists[qIdx];
        while (cursors[qIdx] < list.length) {
          const candidate = list[cursors[qIdx]];
          cursors[qIdx] += 1;
          const k = `${candidate.bookId}::${candidate.pageNumber}`;
          if (chosenKeys.has(k)) continue;
          const fused = pageScoreMap.get(k);
          chosen.push({
            ...candidate,
            bestScore: Math.max(candidate.bestScore, fused?.bestScore ?? 0),
          });
          chosenKeys.add(k);
          progressed = true;
          break;
        }
      }
    }
    if (chosen.length < maxPages) {
      for (const candidate of positivePages) {
        const k = `${candidate.bookId}::${candidate.pageNumber}`;
        if (chosenKeys.has(k)) continue;
        chosen.push(candidate);
        chosenKeys.add(k);
        if (chosen.length >= maxPages) break;
      }
    }
  } else {
    chosen = positivePages.slice(0, maxPages);
  }

  if (chosen.length < minPages) {
    const chosenKeys = new Set(chosen.map((p) => `${p.bookId}::${p.pageNumber}`));
    for (const candidate of rankedPages) {
      const k = `${candidate.bookId}::${candidate.pageNumber}`;
      if (chosenKeys.has(k)) continue;
      chosen.push(candidate);
      chosenKeys.add(k);
      if (chosen.length >= Math.min(minPages, rankedPages.length)) break;
    }
  }

  // Pack chosen pages within maxChars budget (keeping highest-relevance pages first, then sorting by source & page)
  const packedEntries: Array<{
    bookId: string;
    bookTitle: string;
    sourceKind: ReferenceSourceKind;
    pageNumber: number;
    score: number;
    formatted: string;
  }> = [];
  let usedChars = 0;
  const perPageSoftCap = Math.max(
    1_100,
    Math.floor(maxChars / Math.max(1, Math.min(chosen.length, maxPages)))
  );

  for (const item of chosen) {
    if (usedChars >= maxChars) break;
    const rawPage = pageLookup.get(`${item.bookId}::${item.pageNumber}`);
    if (!rawPage) continue;

    const citationTag = formatSourceCitationTag(item.sourceKind, item.bookTitle, item.pageNumber);
    const header = `=== ${citationTag} ===\n`;
    const remainingBudget = maxChars - usedChars - header.length - 4;
    if (remainingBudget < 160) break;

    const pageCap = Math.min(remainingBudget, Math.max(perPageSoftCap, 2_200));
    const snippet =
      rawPage.text.length > pageCap
        ? `${rawPage.text.slice(0, pageCap).trimEnd()}…`
        : rawPage.text;
    const formatted = `${header}${snippet}`;

    packedEntries.push({
      bookId: item.bookId,
      bookTitle: item.bookTitle,
      sourceKind: item.sourceKind,
      pageNumber: item.pageNumber,
      score: item.bestScore,
      formatted,
    });
    usedChars += formatted.length + 2;
  }

  // Sort packed pages in natural reading order (Books first, then Slides; title then ascending page)
  packedEntries.sort((a, b) => {
    if (a.sourceKind !== b.sourceKind) return a.sourceKind === 'book' ? -1 : 1;
    const titleCmp = a.bookTitle.localeCompare(b.bookTitle);
    if (titleCmp !== 0) return titleCmp;
    return a.pageNumber - b.pageNumber;
  });

  const content = packedEntries.map((e) => e.formatted).join('\n\n');
  const matchedBookTitles = Array.from(new Set(packedEntries.map((e) => e.bookTitle)));

  return {
    content,
    selectedPages: packedEntries.map((e) => ({
      bookTitle: e.bookTitle,
      sourceKind: e.sourceKind,
      pageNumber: e.pageNumber,
      score: Number(e.score.toFixed(4)),
    })),
    totalChars: content.length,
    matchedBookTitles,
  };
}

/**
 * Formats Slot A (Question Paper / Assignment PDF) into a clean chat attachment,
 * respecting optional pageRange and safely capped to prevent token-limit overflows.
 */
export function packQuestionPaperAttachment(
  questionPaper: IndexedPdfDocument,
  maxChars = DEFAULT_QUESTION_PAPER_MAX_CHARS,
  pageRange?: PdfPageRange
): ChatContextAttachment | null {
  const clamped = pageRange
    ? clampPdfPageRange(pageRange, questionPaper.totalPages)
    : { startPage: 1, endPage: questionPaper.totalPages };
  const rangeLabel =
    clamped.startPage === 1 && clamped.endPage === questionPaper.totalPages
      ? `${questionPaper.totalPages}p`
      : `p.${clamped.startPage}-${clamped.endPage}/${questionPaper.totalPages}`;

  const parts: string[] = [];
  let used = 0;

  for (const page of questionPaper.pages) {
    if (page.pageNumber < clamped.startPage || page.pageNumber > clamped.endPage) continue;
    if (!page.text.trim()) continue;
    const header = `--- [${questionPaper.title}, p. ${page.pageNumber}] ---\n`;
    const remaining = maxChars - used - header.length - 4;
    if (remaining < 120) {
      parts.push(
        `... [Remaining pages of "${questionPaper.title}" trimmed to stay within safe context budget]`
      );
      break;
    }
    const text =
      page.text.length > remaining ? `${page.text.slice(0, remaining).trimEnd()}…` : page.text;
    parts.push(`${header}${text}`);
    used += header.length + text.length + 2;
  }

  if (parts.length === 0) {
    if (questionPaper.scannedPages.length > 0 || isPageRangeScanned(questionPaper, clamped)) {
      return {
        id: `pdfq_${questionPaper.id}`,
        type: 'pdf_question',
        label: `Question Paper: ${questionPaper.title} (${rangeLabel} · Scanned)`,
        content: `Note: "${questionPaper.fileName}" (Pages ${clamped.startPage}–${clamped.endPage}) consists of scanned/image-only page(s). Refer to the attached rendered full-page image(s) to read and solve every visible question.`,
      };
    }
    return null;
  }

  return {
    id: `pdfq_${questionPaper.id}`,
    type: 'pdf_question',
    label: `Question Paper: ${questionPaper.title} (${rangeLabel})`,
    content: parts.join('\n\n'),
  };
}

/**
 * Builds both Slot A (Question Paper) and Slot B (Hybrid Semantic Reference Books & Lecture Slides)
 * attachments cleanly ready to merge into the chat request.
 * When BOTH Textbooks (`Book`) and Lecture Slides (`Slides`) are attached, packs them as separate,
 * clearly labeled excerpts (`[Book, p. XX]` and `[Slides, p. YY]`) for clean Multi-Source Fusion.
 */
export function buildPdfStudyChatAttachments(params: {
  questionPaper: IndexedPdfDocument | null;
  books: readonly IndexedPdfDocument[];
  userPrompt: string;
  priorUserPrompts?: readonly string[];
  questionPageRange?: PdfPageRange;
  embeddingBoostByChunkId?: ReadonlyMap<string, { rank: number; similarity: number }>;
}): {
  attachments: ChatContextAttachment[];
  bookPagesRetrieved: number;
} {
  const attachments: ChatContextAttachment[] = [];
  let bookPagesRetrieved = 0;

  let questionPaperTextForSearch = '';
  if (params.questionPaper) {
    const qpAttachment = packQuestionPaperAttachment(
      params.questionPaper,
      DEFAULT_QUESTION_PAPER_MAX_CHARS,
      params.questionPageRange
    );
    if (qpAttachment) {
      attachments.push(qpAttachment);
      questionPaperTextForSearch = qpAttachment.content;
    }
  }

  if (params.books.length > 0) {
    const rewrittenPrompt = resolveHistoryAwareBookSearchQuery(
      params.userPrompt,
      params.priorUserPrompts
    );
    const combinedQuery = [rewrittenPrompt, questionPaperTextForSearch]
      .filter((s) => s.trim().length > 0)
      .join('\n');

    const textbookDocs = params.books.filter((d) => getReferenceSourceKind(d) === 'book');
    const slideDocs = params.books.filter((d) => getReferenceSourceKind(d) === 'slides');
    const hasBothSourceKinds = textbookDocs.length > 0 && slideDocs.length > 0;

    const packGroup = (
      docs: readonly IndexedPdfDocument[],
      kind: ReferenceSourceKind,
      minPages: number,
      maxPages: number,
      maxChars: number
    ) => {
      if (docs.length === 0) return;
      const retrieval = retrieveRelevantBookPages(docs, combinedQuery, {
        minPages,
        maxPages,
        maxChars,
        embeddingBoostByChunkId: params.embeddingBoostByChunkId,
      });

      if (retrieval.content.trim().length > 0) {
        bookPagesRetrieved += retrieval.selectedPages.length;
        const unitLabel = kind === 'slides' ? 'slides' : 'pages';
        const kindLabel = kind === 'slides' ? 'Lecture Slides' : 'Reference Book';
        const summaryLabel =
          docs.length === 1
            ? `${kindLabel}: ${docs[0].title} (${retrieval.selectedPages.length}/${docs[0].totalPages} relevant ${unitLabel})`
            : `${kindLabel} (${docs.length} files · ${retrieval.selectedPages.length} relevant ${unitLabel})`;
        const sectionHeader =
          kind === 'slides'
            ? '=== LECTURE SLIDES / CLASS NOTES EXCERPTS (Cite as [Slides, p. YY] for professor shortcuts, formulas, and exam hints) ===\n\n'
            : '=== TEXTBOOK EXCERPTS (Cite as [Book, p. XX] for formal definitions, theorems, and proofs) ===\n\n';

        attachments.push({
          id: `pdf_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          type: 'pdf_book',
          label: summaryLabel,
          content: `${sectionHeader}${retrieval.content}`,
        });
      } else if (docs.some((b) => b.scannedPages.length > 0)) {
        const kindLabel = kind === 'slides' ? 'Lecture Slides' : 'Reference Book';
        attachments.push({
          id: `pdf_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          type: 'pdf_book',
          label: `${kindLabel}: ${docs.map((b) => b.title).join(', ')} (Scanned)`,
          content: `Note: The attached ${kindLabel} PDF consists primarily of scanned/image-only pages. Refer to any attached page images or answer using your subject knowledge while noting that text could not be extracted from the scanned pages.`,
        });
      }
    };

    if (hasBothSourceKinds) {
      packGroup(textbookDocs, 'book', 5, 9, 11_000);
      packGroup(slideDocs, 'slides', 4, 8, 9_000);
    } else if (slideDocs.length > 0) {
      packGroup(slideDocs, 'slides', 6, 14, DEFAULT_BOOK_RETRIEVAL_MAX_CHARS);
    } else {
      packGroup(textbookDocs, 'book', 8, 14, DEFAULT_BOOK_RETRIEVAL_MAX_CHARS);
    }
  }

  return { attachments, bookPagesRetrieved };
}

/**
 * Selects up to `maxChunks` high-value candidate chunks across attached Books & Lecture Slides
 * (blending top lexical hits with evenly spaced document coverage) for optional dense
 * Gemini embedding reranking via `POST /api/study-brain/rank-embeddings`.
 */
function selectCandidateChunksForEmbedding(
  books: readonly IndexedPdfDocument[],
  queryText: string,
  maxChunks = 32
): Array<{ id: string; text: string }> {
  const allChunks: PdfTextChunk[] = [];
  for (const book of books) {
    for (const chunk of book.chunks) {
      if (chunk.text.trim().length >= 30) {
        allChunks.push(chunk);
      }
    }
  }
  if (allChunks.length <= maxChunks) {
    return allChunks.map((c) => ({ id: c.id, text: `${c.bookTitle} p.${c.pageNumber}: ${c.text}` }));
  }

  const profile = buildHybridQueryProfile(queryText);
  const quickScored = allChunks.map((chunk, idx) => {
    const lower = chunk.text.toLowerCase();
    let score = 0;
    for (const [term, w] of profile.exactTermWeights.entries()) {
      if (lower.includes(term)) score += w;
    }
    for (const phrase of profile.phrases) {
      if (lower.includes(phrase)) score += 2.0;
    }
    return { chunk, score, idx };
  });

  quickScored.sort((a, b) => b.score - a.score);
  const picked = new Map<string, PdfTextChunk>();

  // 75% top lexical/concept candidates
  const topLexicalCap = Math.min(Math.floor(maxChunks * 0.75), quickScored.length);
  for (let i = 0; i < topLexicalCap; i++) {
    const item = quickScored[i];
    if (item.score > 0 || picked.size < 8) {
      picked.set(item.chunk.id, item.chunk);
    }
  }

  // 25% evenly spaced coverage across all sources so purely paraphrased pages can still surface
  const stride = Math.max(1, Math.floor(allChunks.length / Math.max(1, maxChunks - picked.size)));
  for (let i = 0; i < allChunks.length && picked.size < maxChunks; i += stride) {
    const c = allChunks[i];
    if (!picked.has(c.id)) {
      picked.set(c.id, c);
    }
  }

  return Array.from(picked.values()).map((c) => ({
    id: c.id,
    text: `${c.bookTitle} p.${c.pageNumber}: ${c.text}`,
  }));
}

/**
 * Async Hybrid Semantic attachment builder: enhances client-side concept/synonym/BM25/3-gram
 * retrieval with optional dense Gemini embedding reranking (`POST /api/study-brain/rank-embeddings`)
 * when an auth token is available. Falls back cleanly & instantly if embeddings are unavailable.
 */
export async function buildPdfStudyChatAttachmentsHybridAsync(params: {
  questionPaper: IndexedPdfDocument | null;
  books: readonly IndexedPdfDocument[];
  userPrompt: string;
  priorUserPrompts?: readonly string[];
  questionPageRange?: PdfPageRange;
  token?: string;
  signal?: AbortSignal;
}): Promise<{
  attachments: ChatContextAttachment[];
  bookPagesRetrieved: number;
}> {
  let embeddingBoostByChunkId: Map<string, { rank: number; similarity: number }> | undefined;
  const effectiveSearchQuery = resolveHistoryAwareBookSearchQuery(
    params.userPrompt,
    params.priorUserPrompts
  );

  if (params.token && params.books.length > 0 && effectiveSearchQuery.trim().length >= 3) {
    const candidates = selectCandidateChunksForEmbedding(params.books, effectiveSearchQuery, 32);
    if (candidates.length >= 2) {
      const ranked = await rankPdfChunksWithGeminiEmbeddings({
        query: effectiveSearchQuery,
        candidates,
        token: params.token,
        signal: params.signal,
      });
      if (ranked.size > 0) {
        embeddingBoostByChunkId = ranked;
      }
    }
  }

  return buildPdfStudyChatAttachments({
    questionPaper: params.questionPaper,
    books: params.books,
    userPrompt: effectiveSearchQuery,
    priorUserPrompts: params.priorUserPrompts,
    questionPageRange: params.questionPageRange,
    embeddingBoostByChunkId,
  });
}

// ============================================================================
// PER-QUESTION EXTRACTION & AUTOMATIC BOOK-ALIGNMENT ENGINE (SLOT A + SLOT B)
// ============================================================================

const EXAM_FILLER_WORDS = new Set([
  'define', 'describe', 'discuss', 'explain', 'state', 'briefly', 'short', 'note', 'notes',
  'compare', 'contrast', 'differentiate', 'distinguish', 'between', 'what', 'why', 'how',
  'which', 'when', 'where', 'following', 'below', 'above', 'example', 'examples', 'suitable',
  'diagram', 'neat', 'sketch', 'calculate', 'compute', 'determine', 'derive', 'prove',
  'evaluate', 'simplify', 'consider', 'suppose', 'assume', 'show', 'that', 'with', 'help',
  'proper', 'detail', 'detailed', 'necessary', 'expression', 'problem', 'total', 'each',
  'any', 'two', 'three', 'four', 'five', 'or', 'either', 'answer', 'questions', 'question',
  'marks', 'mark', 'full', 'time', 'hours', 'course', 'department', 'university', 'semester',
  'final', 'midterm', 'examination', 'exam', 'section', 'part', 'group',
]);

export function extractQuestionKeywords(text: string, maxKeywords = 10): string[] {
  const tokens = tokenizeForBm25(text).filter(
    (t) => t.length >= 2 && !EXAM_FILLER_WORDS.has(t) && !/^\d+$/.test(t)
  );
  if (tokens.length === 0) {
    return tokenizeForBm25(text).slice(0, maxKeywords);
  }

  const freq = new Map<string, number>();
  for (const tok of tokens) {
    freq.set(tok, (freq.get(tok) ?? 0) + 1);
  }

  // Prefer multi-character technical terms & higher-frequency terms
  const ranked = Array.from(freq.entries())
    .sort((a, b) => {
      const scoreA = a[1] * (a[0].length >= 5 ? 1.4 : 1);
      const scoreB = b[1] * (b[0].length >= 5 ? 1.4 : 1);
      return scoreB - scoreA;
    })
    .map(([term]) => term);

  // Also capture up to 3 informative adjacent bigrams (e.g., "optical disk", "cache mapping")
  const bigrams: string[] = [];
  for (let i = 0; i < tokens.length - 1 && bigrams.length < 3; i++) {
    if (tokens[i].length >= 3 && tokens[i + 1].length >= 3) {
      const bg = `${tokens[i]} ${tokens[i + 1]}`;
      if (!bigrams.includes(bg)) {
        bigrams.push(bg);
      }
    }
  }

  return Array.from(new Set([...bigrams, ...ranked])).slice(0, maxKeywords);
}

function extractMarksFromQuestionText(text: string): string {
  // Match common university exam marks notations: [4], [4 Marks], (4 Marks), (2+3), = 5 Marks, (5) at end
  const patterns = [
    /\[(\d+(?:\s*\+\s*\d+)*(?:\.\d+)?)\s*(?:marks?|pts?)?\]/i,
    /\((\d+(?:\s*\+\s*\d+)*(?:\.\d+)?)\s*(?:marks?|pts?)\)/i,
    /(?:marks?\s*[:=]\s*)(\d+(?:\s*\+\s*\d+)*(?:\.\d+)?)/i,
    /\b(\d+(?:\.\d+)?)\s*marks?\b/i,
    /\((\d+(?:\s*\+\s*\d+)*)\)\s*$/,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1]) {
      return m[1].replace(/\s+/g, '');
    }
  }
  return '';
}

function isExamBoilerplateHeader(line: string): boolean {
  const lower = line.toLowerCase();
  return (
    /^(?:university|department|faculty|b\.?sc|m\.?sc|course\s*(?:code|title|no)|time\s*:|full\s*marks|total\s*marks|answer\s+any|n\.?b\.?\s*:|note\s*:|section\s+[a-z0-9]+|part\s+[a-z0-9]+|group\s+[a-z0-9]+)/i.test(
      lower
    ) && line.length < 130
  );
}

/**
 * Step A (Selectable-Text Path):
 * Splits selectable Question Paper text within the selected Page Range into individual
 * structured questions `{ id, text, marks, keywords, pageNumber }`.
 */
export function extractSelectableQuestionsFromPdf(
  questionPaper: IndexedPdfDocument,
  pageRange?: PdfPageRange
): ExtractedExamQuestion[] {
  const clamped = pageRange
    ? clampPdfPageRange(pageRange, questionPaper.totalPages)
    : { startPage: 1, endPage: questionPaper.totalPages };

  const selectedPages = questionPaper.pages.filter(
    (p) =>
      p.pageNumber >= clamped.startPage &&
      p.pageNumber <= clamped.endPage &&
      p.text.trim().length > 0
  );

  if (selectedPages.length === 0) {
    return [];
  }

  interface RawEntry {
    id: string;
    lines: string[];
    pageNumber: number;
  }

  const entries: RawEntry[] = [];
  let current: RawEntry | null = null;
  let currentMajorNum = '';

  const pushCurrent = () => {
    if (!current) return;
    const joined = current.lines.join('\n').trim();
    if (joined.length >= 6) {
      entries.push({ ...current, lines: [joined] });
    }
    current = null;
  };

  for (const page of selectedPages) {
    const rawLines = page.text
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    for (const line of rawLines) {
      if (!current && isExamBoilerplateHeader(line)) {
        continue;
      }

      // Pattern 1: Combined Question + Sub-part: "Q1(a)", "1a)", "1(b)", "1.a", "2.(a)"
      const combinedMatch = /^(?:Q(?:uestion)?\.?\s*)?(\d{1,2})\s*(?:\.\s*)?\(?([a-h])\)?[.)]?\s+(.+)$/i.exec(line);
      if (combinedMatch) {
        pushCurrent();
        currentMajorNum = combinedMatch[1];
        const subId = `${combinedMatch[1]}${combinedMatch[2].toLowerCase()}`;
        current = { id: subId, lines: [combinedMatch[3].trim()], pageNumber: page.pageNumber };
        continue;
      }

      // Pattern 2: Major Question marker: "Q1.", "Q.1", "Question 1:", "1.", "1)"
      const majorMatch = /^(?:Q(?:uestion)?\.?\s*(\d{1,2})[.):]?|(\d{1,2})[.)])\s*(.*)$/i.exec(line);
      if (majorMatch) {
        const num = majorMatch[1] || majorMatch[2];
        const rest = (majorMatch[3] ?? '').trim();
        // Avoid mis-splitting standalone years (e.g. "2024.") or giant numbers
        const parsedNum = Number.parseInt(num, 10);
        if (parsedNum >= 1 && parsedNum <= 40) {
          // Check if `rest` itself starts with a sub-part "(a) ..."
          const inlineSub = /^\(?([a-h])\)?[.)]\s+(.+)$/i.exec(rest);
          pushCurrent();
          currentMajorNum = num;
          if (inlineSub) {
            current = {
              id: `${num}${inlineSub[1].toLowerCase()}`,
              lines: [inlineSub[2].trim()],
              pageNumber: page.pageNumber,
            };
          } else if (rest.length > 0) {
            current = { id: num, lines: [rest], pageNumber: page.pageNumber };
          } else {
            // Bare "Q1." or "1." header — wait for sub-part (a)/(b)
            current = null;
          }
          continue;
        }
      }

      // Pattern 3: Sub-question marker: "(a)", "a)", "(i)", "(ii)", "(iii)"
      const subLetterMatch = /^(?:\(([a-h])\)|([a-h])[.)])\s+(.+)$/i.exec(line);
      if (subLetterMatch) {
        const letter = (subLetterMatch[1] || subLetterMatch[2]).toLowerCase();
        const body = subLetterMatch[3].trim();
        pushCurrent();
        const id = currentMajorNum ? `${currentMajorNum}${letter}` : letter;
        current = { id, lines: [body], pageNumber: page.pageNumber };
        continue;
      }

      const subRomanMatch = /^\((i|ii|iii|iv|v|vi)\)\s+(.+)$/i.exec(line);
      if (subRomanMatch && currentMajorNum) {
        const roman = subRomanMatch[1].toLowerCase();
        const body = subRomanMatch[2].trim();
        pushCurrent();
        current = { id: `${currentMajorNum}(${roman})`, lines: [body], pageNumber: page.pageNumber };
        continue;
      }

      // Continuation line of active question
      if (current) {
        current.lines.push(line);
      } else if (!isExamBoilerplateHeader(line) && line.length >= 16) {
        // Unnumbered question line
        current = {
          id: String(entries.length + 1),
          lines: [line],
          pageNumber: page.pageNumber,
        };
      }
    }
  }
  pushCurrent();

  // Fallback: if no structured markers matched, treat each selected page as one question item
  if (entries.length === 0) {
    return selectedPages.map((p, idx) => {
      const cleaned = p.text.trim().slice(0, 3_500);
      return {
        id: `P${p.pageNumber || idx + 1}`,
        text: cleaned,
        marks: extractMarksFromQuestionText(cleaned),
        keywords: extractQuestionKeywords(cleaned),
        pageNumber: p.pageNumber,
      };
    });
  }

  return entries.slice(0, 30).map((entry) => {
    const text = entry.lines[0].trim();
    return {
      id: entry.id,
      text,
      marks: extractMarksFromQuestionText(text),
      keywords: extractQuestionKeywords(text),
      pageNumber: entry.pageNumber,
    };
  });
}

export interface MatchedBookChunk {
  bookId: string;
  bookTitle: string;
  sourceKind: ReferenceSourceKind;
  pageNumber: number;
  chunkId: string;
  text: string;
  score: number;
}

export interface AlignedQuestionEntry {
  question: ExtractedExamQuestion;
  bookMatch: 'matched' | 'none';
  matchedChunks: MatchedBookChunk[];
  citations: string[];
}

export interface QuestionBookAlignmentResult {
  alignments: AlignedQuestionEntry[];
  matchedCount: number;
  totalQuestions: number;
  attachments: ChatContextAttachment[];
  totalBookChars: number;
}

const MIN_QUESTION_BOOK_BM25_SCORE = 3.2;

/**
 * Step B — Per-Question Hybrid Semantic Book & Lecture Slide Alignment:
 * Pre-indexes all chunks across attached Reference Books (`Book`) and Lecture Slides (`Slides`)
 * once, then loops through EACH extracted question individually using:
 *   1. Automatic CSE/academic concept & synonym expansion (e.g. "working memory" -> "RAM / primary memory")
 *   2. Heading-boosted BM25 (exact + technical stemming)
 *   3. Lightweight character 3-gram cosine similarity
 *   4. Optional dense Gemini embedding boost (`embeddingBoostByChunkId`)
 *
 * When BOTH Textbooks and Lecture Slides are attached, retrieves the best matching excerpts from
 * BOTH sources per question and packs them as two separate labeled context attachments
 * (`[Book, p. XX]` and `[Slides, p. YY]`) so Syntrax AI can fuse formal textbook proofs with
 * professor-specific slide shortcuts cleanly.
 */
export function alignQuestionsToReferenceBooks(params: {
  questions: readonly ExtractedExamQuestion[];
  books: readonly IndexedPdfDocument[];
  questionPaperTitle: string;
  pageRangeLabel?: string;
  extractionMethod?: 'vision' | 'text';
  truncatedWarning?: string;
  maxTotalChars?: number;
  embeddingBoostByChunkId?: ReadonlyMap<string, { rank: number; similarity: number }>;
  onQuestionProcessed?: (processed: number, matchedSoFar: number, total: number) => void;
}): QuestionBookAlignmentResult {
  const maxTotalChars = params.maxTotalChars ?? DEFAULT_ALIGNED_BOOK_MAX_CHARS;
  const allChunks: Array<PdfTextChunk & { resolvedSourceKind: ReferenceSourceKind }> = [];
  let hasBookSources = false;
  let hasSlideSources = false;

  for (const book of params.books) {
    const sourceKind = getReferenceSourceKind(book);
    if (sourceKind === 'slides') hasSlideSources = true;
    else hasBookSources = true;
    for (const chunk of book.chunks) {
      if (chunk.text.trim().length > 0) {
        allChunks.push({ ...chunk, resolvedSourceKind: sourceKind });
      }
    }
  }
  const hasBothSourceKinds = hasBookSources && hasSlideSources;

  // Pre-index Hybrid Semantic statistics once across all reference chunks
  const N = allChunks.length;
  const indexedChunks: Array<{
    chunk: PdfTextChunk & { resolvedSourceKind: ReferenceSourceKind };
    tf: Map<string, number>;
    stemTf: Map<string, number>;
    headingTokens: Set<string>;
    headingStems: Set<string>;
    trigramVec: Map<number, number>;
    len: number;
    lower: string;
    headingLower: string;
  }> = new Array(N);
  const df = new Map<string, number>();
  const stemDf = new Map<string, number>();
  let totalLen = 0;

  for (let i = 0; i < N; i++) {
    const chunk = allChunks[i];
    const tokens = tokenizeForBm25(chunk.text);
    const tf = new Map<string, number>();
    const stemTf = new Map<string, number>();
    for (const t of tokens) {
      tf.set(t, (tf.get(t) ?? 0) + 1);
      const st = stemTechnicalToken(t);
      stemTf.set(st, (stemTf.get(st) ?? 0) + 1);
    }
    for (const uniqueTerm of tf.keys()) {
      df.set(uniqueTerm, (df.get(uniqueTerm) ?? 0) + 1);
    }
    for (const uniqueStem of stemTf.keys()) {
      stemDf.set(uniqueStem, (stemDf.get(uniqueStem) ?? 0) + 1);
    }

    const openingLines = chunk.text
      .split('\n')
      .slice(0, 3)
      .join(' ');
    const headingText = `${chunk.bookTitle} ${openingLines}`;
    const headingTokList = tokenizeForBm25(headingText);
    const headingTokens = new Set(headingTokList);
    const headingStems = new Set(headingTokList.map(stemTechnicalToken));

    totalLen += tokens.length;
    indexedChunks[i] = {
      chunk,
      tf,
      stemTf,
      headingTokens,
      headingStems,
      trigramVec: buildCharTrigramVector(chunk.text),
      len: tokens.length,
      lower: chunk.text.toLowerCase(),
      headingLower: headingText.toLowerCase(),
    };
  }

  const avgdl = Math.max(1, totalLen / Math.max(1, N));
  const k1 = 1.5;
  const b = 0.75;

  const alignments: AlignedQuestionEntry[] = [];
  let matchedCount = 0;

  for (let qIdx = 0; qIdx < params.questions.length; qIdx++) {
    const q = params.questions[qIdx];

    if (N === 0) {
      alignments.push({
        question: q,
        bookMatch: 'none',
        matchedChunks: [],
        citations: [],
      });
      params.onQuestionProcessed?.(qIdx + 1, matchedCount, params.questions.length);
      continue;
    }

    const effectiveKeywords =
      q.keywords.length > 0 ? q.keywords : extractQuestionKeywords(q.text, 8);
    const keywordTokenSet = new Set<string>();
    for (const kw of effectiveKeywords) {
      for (const tok of tokenizeForBm25(kw).filter((t) => !EXAM_FILLER_WORDS.has(t))) {
        keywordTokenSet.add(tok);
      }
    }

    // Build Hybrid Semantic query profile (exact + stems + academic synonym/concept expansion + 3-grams)
    const filteredQuestionText = tokenizeForBm25(q.text)
      .filter((t) => !EXAM_FILLER_WORDS.has(t))
      .slice(0, 60)
      .join(' ');
    const queryProfile = buildHybridQueryProfile(
      filteredQuestionText || q.text,
      effectiveKeywords
    );

    if (queryProfile.exactTermWeights.size === 0) {
      alignments.push({
        question: q,
        bookMatch: 'none',
        matchedChunks: [],
        citations: [],
      });
      params.onQuestionProcessed?.(qIdx + 1, matchedCount, params.questions.length);
      continue;
    }

    // Score every chunk for THIS specific question using Hybrid Semantic scoring
    const scored: Array<{
      chunk: PdfTextChunk & { resolvedSourceKind: ReferenceSourceKind };
      score: number;
      matchedTerms: number;
      keywordHits: number;
    }> = [];

    for (let i = 0; i < N; i++) {
      const entry = indexedChunks[i];
      if (entry.len === 0) continue;

      let score = 0;
      let matchedTerms = 0;
      let keywordHits = 0;
      let headingHits = 0;
      const matchedStems = new Set<string>();

      for (const [term, weight] of queryProfile.exactTermWeights.entries()) {
        const freq = entry.tf.get(term);
        if (!freq) continue;
        matchedTerms += 1;
        matchedStems.add(stemTechnicalToken(term));
        if (keywordTokenSet.has(term)) {
          keywordHits += 1;
        }
        if (entry.headingTokens.has(term)) {
          headingHits += 1;
        }
        const docFreq = df.get(term) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        const denom = freq + k1 * (1 - b + (b * entry.len) / avgdl);
        score += idf * ((freq * (k1 + 1)) / denom) * weight;
      }

      // Stemmed matches (rescue technical/morphological variants)
      for (const [stem, sWeight] of queryProfile.stemmedTermWeights.entries()) {
        if (matchedStems.has(stem)) continue;
        const freq = entry.stemTf.get(stem);
        if (!freq) continue;
        matchedTerms += 0.75;
        if (entry.headingStems.has(stem)) {
          headingHits += 0.75;
        }
        const docFreq = stemDf.get(stem) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        const denom = freq + k1 * (1 - b + (b * entry.len) / avgdl);
        score += idf * ((freq * (k1 + 1)) / denom) * sWeight * 0.72;
      }

      // Character 3-gram cosine similarity (rescues paraphrases & OCR slips)
      const trigramSim = cosineSimilaritySparse(
        queryProfile.charTrigramVector,
        entry.trigramVec
      );
      if (trigramSim >= 0.09) {
        score += trigramSim * 6.0;
        if (trigramSim >= 0.16) {
          matchedTerms += 1;
        }
      }

      // Optional dense Gemini embedding boost
      const embedInfo = params.embeddingBoostByChunkId?.get(entry.chunk.id);
      if (embedInfo && embedInfo.similarity >= 0.42) {
        score += embedInfo.similarity * 6.5 + 10 / (30 + embedInfo.rank);
        if (embedInfo.similarity >= 0.55) {
          matchedTerms += 1;
        }
      }

      if (score <= 0) continue;

      // Phrase / expanded bigram match boost
      if (queryProfile.phrases.size > 0) {
        let phraseHits = 0;
        for (const phrase of queryProfile.phrases) {
          if (entry.lower.includes(phrase)) {
            phraseHits += 1;
            if (entry.headingLower.includes(phrase)) {
              phraseHits += 0.6;
            }
            if (phraseHits >= 3) break;
          }
        }
        if (phraseHits > 0) {
          score *= 1 + 0.2 * phraseHits;
        }
      }

      // Heading / slide-title boost
      if (headingHits > 0) {
        score *= 1 + Math.min(0.45, 0.2 * headingHits);
      }

      if (matchedTerms >= 3) {
        score *= 1.15;
      }

      scored.push({ chunk: entry.chunk, score, matchedTerms, keywordHits });
    }

    scored.sort((a, b) => b.score - a.score);

    const minRequiredTerms = queryProfile.exactTermWeights.size >= 3 ? 2 : 1;
    const chosenChunks: MatchedBookChunk[] = [];
    const seenChunkKeys = new Set<string>();
    const seenPageCounts = new Map<string, number>();

    const pickFromList = (
      candidates: typeof scored,
      limit: number
    ) => {
      let pickedHere = 0;
      let topLocalScore = 0;
      for (const cand of candidates) {
        if (pickedHere >= limit) break;
        const passesThreshold =
          cand.score >= MIN_QUESTION_BOOK_BM25_SCORE &&
          (cand.matchedTerms >= minRequiredTerms ||
            (cand.keywordHits >= 1 && cand.score >= MIN_QUESTION_BOOK_BM25_SCORE * 1.4));
        if (!passesThreshold) break;

        if (pickedHere > 0 && cand.score < topLocalScore * 0.42) {
          break;
        }

        const pageKey = `${cand.chunk.bookId}::${cand.chunk.pageNumber}`;
        const pageCount = seenPageCounts.get(pageKey) ?? 0;
        if (pageCount >= 1 && pickedHere >= 1) {
          continue;
        }
        if (seenChunkKeys.has(cand.chunk.id)) continue;

        if (pickedHere === 0) topLocalScore = cand.score;
        seenChunkKeys.add(cand.chunk.id);
        seenPageCounts.set(pageKey, pageCount + 1);
        pickedHere += 1;
        chosenChunks.push({
          bookId: cand.chunk.bookId,
          bookTitle: cand.chunk.bookTitle,
          sourceKind: cand.chunk.resolvedSourceKind,
          pageNumber: cand.chunk.pageNumber,
          chunkId: cand.chunk.id,
          text: cand.chunk.text,
          score: Number(cand.score.toFixed(3)),
        });
      }
    };

    if (hasBothSourceKinds) {
      // Retrieve balanced evidence from BOTH Textbook (`book`) AND Lecture Slides (`slides`)
      pickFromList(
        scored.filter((c) => c.chunk.resolvedSourceKind === 'book'),
        2
      );
      pickFromList(
        scored.filter((c) => c.chunk.resolvedSourceKind === 'slides'),
        2
      );
    } else {
      pickFromList(scored, 3);
    }

    if (chosenChunks.length > 0) {
      matchedCount += 1;
      const uniqueCitations = Array.from(
        new Set(
          chosenChunks.map((c) => formatSourceCitationTag(c.sourceKind, c.bookTitle, c.pageNumber))
        )
      );
      alignments.push({
        question: q,
        bookMatch: 'matched',
        matchedChunks: chosenChunks,
        citations: uniqueCitations,
      });
    } else {
      alignments.push({
        question: q,
        bookMatch: 'none',
        matchedChunks: [],
        citations: [],
      });
    }

    params.onQuestionProcessed?.(qIdx + 1, matchedCount, params.questions.length);
  }

  // Deduplicate overlapping pages cleanly across all questions while preserving `sourceKind`
  interface PageBucket {
    bookId: string;
    bookTitle: string;
    sourceKind: ReferenceSourceKind;
    pageNumber: number;
    bestScore: number;
    questionIds: Set<string>;
    snippets: Map<string, string>;
  }
  const pageBucketMap = new Map<string, PageBucket>();

  for (const item of alignments) {
    if (item.bookMatch !== 'matched') continue;
    for (const chunk of item.matchedChunks) {
      const key = `${chunk.bookId}::${chunk.pageNumber}`;
      const existing = pageBucketMap.get(key);
      if (!existing) {
        const snippets = new Map<string, string>();
        snippets.set(chunk.chunkId, chunk.text);
        pageBucketMap.set(key, {
          bookId: chunk.bookId,
          bookTitle: chunk.bookTitle,
          sourceKind: chunk.sourceKind,
          pageNumber: chunk.pageNumber,
          bestScore: chunk.score,
          questionIds: new Set([item.question.id]),
          snippets,
        });
      } else {
        existing.bestScore = Math.max(existing.bestScore, chunk.score);
        existing.questionIds.add(item.question.id);
        existing.snippets.set(chunk.chunkId, chunk.text);
      }
    }
  }

  const packBuckets = (buckets: PageBucket[], charBudget: number) => {
    const sorted = [...buckets].sort((a, b) => {
      const scoreA = a.bestScore + a.questionIds.size * 0.75;
      const scoreB = b.bestScore + b.questionIds.size * 0.75;
      return scoreB - scoreA;
    });

    const packedBlocks: Array<{
      bookTitle: string;
      pageNumber: number;
      formatted: string;
    }> = [];
    let usedChars = 0;
    const perPageSoftCap = Math.max(
      1_100,
      Math.floor(charBudget / Math.max(1, Math.min(sorted.length, 14)))
    );

    for (const bucket of sorted) {
      if (usedChars >= charBudget) break;
      const qList = Array.from(bucket.questionIds)
        .map((id) => `Q${id}`)
        .join(', ');
      const citationTag = formatSourceCitationTag(
        bucket.sourceKind,
        bucket.bookTitle,
        bucket.pageNumber
      );
      const header = `=== ${citationTag} (Matched for: ${qList}) ===\n`;
      const remaining = charBudget - usedChars - header.length - 4;
      if (remaining < 180) break;

      const combinedText = Array.from(bucket.snippets.values()).join('\n...\n');
      const cap = Math.min(remaining, Math.max(perPageSoftCap, 2_400));
      const snippet =
        combinedText.length > cap ? `${combinedText.slice(0, cap).trimEnd()}…` : combinedText;
      const formatted = `${header}${snippet}`;

      packedBlocks.push({
        bookTitle: bucket.bookTitle,
        pageNumber: bucket.pageNumber,
        formatted,
      });
      usedChars += formatted.length + 2;
    }

    packedBlocks.sort((a, b) => {
      const titleCmp = a.bookTitle.localeCompare(b.bookTitle);
      if (titleCmp !== 0) return titleCmp;
      return a.pageNumber - b.pageNumber;
    });

    return {
      content: packedBlocks.map((blk) => blk.formatted).join('\n\n'),
      pageCount: packedBlocks.length,
    };
  };

  const allBuckets = Array.from(pageBucketMap.values());
  const bookBuckets = allBuckets.filter((bkt) => bkt.sourceKind === 'book');
  const slideBuckets = allBuckets.filter((bkt) => bkt.sourceKind === 'slides');
  const hasMatchedBoth = bookBuckets.length > 0 && slideBuckets.length > 0;

  const packedBooks =
    bookBuckets.length > 0
      ? packBuckets(
          bookBuckets,
          hasMatchedBoth ? Math.floor(maxTotalChars * 0.56) : maxTotalChars
        )
      : { content: '', pageCount: 0 };
  const packedSlides =
    slideBuckets.length > 0
      ? packBuckets(
          slideBuckets,
          hasMatchedBoth ? Math.floor(maxTotalChars * 0.44) : maxTotalChars
        )
      : { content: '', pageCount: 0 };

  // Build Step D — Aligned Question-to-Book & Slides Packet (`pdf_question` + separate `pdf_book` attachments)
  const rangeSuffix = params.pageRangeLabel ? ` (${params.pageRangeLabel})` : '';
  const sourceSummary = hasBothSourceKinds
    ? 'Reference Books & Lecture Slides'
    : hasSlideSources
      ? 'Lecture Slides'
      : 'Reference Book pages';
  const questionHeaderLines: string[] = [
    `ALIGNED QUESTION PAPER PACKET: "${params.questionPaperTitle}"${rangeSuffix}`,
    `Extraction Mode: ${params.extractionMethod === 'vision' ? 'Full-Page Vision OCR' : 'Selectable Text'} · Matched ${matchedCount}/${alignments.length} questions to ${sourceSummary}.`,
  ];
  if (params.truncatedWarning && params.truncatedWarning.trim().length > 0) {
    questionHeaderLines.push(`⚠️ TRUNCATED/CUT-OFF WARNING FROM SCAN: ${params.truncatedWarning.trim()}`);
  }
  questionHeaderLines.push('');

  for (const item of alignments) {
    const marksBadge = item.question.marks ? ` | ${item.question.marks} Marks` : '';
    const pageBadge = item.question.pageNumber ? ` | Paper p.${item.question.pageNumber}` : '';
    questionHeaderLines.push(`[Question ${item.question.id}${marksBadge}${pageBadge}]`);
    questionHeaderLines.push(`Text: ${item.question.text}`);
    if (item.bookMatch === 'matched' && item.citations.length > 0) {
      questionHeaderLines.push(`Matched Excerpts: ${item.citations.join(', ')}`);
    } else {
      questionHeaderLines.push(
        `bookMatch: "none" (Not covered in the attached reference sources — note this clearly and solve accurately from subject knowledge.)`
      );
    }
    questionHeaderLines.push('');
  }

  const attachments: ChatContextAttachment[] = [
    {
      id: `pdfq_aligned_${Date.now()}`,
      type: 'pdf_question',
      label: `Aligned Q-Paper: ${params.questionPaperTitle}${rangeSuffix} (${matchedCount}/${alignments.length} matched)`,
      content: questionHeaderLines.join('\n').trim(),
    },
  ];

  const textbookDocs = params.books.filter((d) => getReferenceSourceKind(d) === 'book');
  const slideDocs = params.books.filter((d) => getReferenceSourceKind(d) === 'slides');

  if (packedBooks.content.trim().length > 0) {
    const bookLabel =
      textbookDocs.length === 1
        ? `Aligned Textbook: ${textbookDocs[0].title} (${packedBooks.pageCount} pages)`
        : `Aligned Textbooks (${textbookDocs.length} books · ${packedBooks.pageCount} pages)`;
    attachments.push({
      id: `pdfbook_aligned_${Date.now()}_book`,
      type: 'pdf_book',
      label: bookLabel,
      content: `=== TEXTBOOK EXCERPTS (Cite as [Book, p. XX] for formal definitions, theorems, and proofs) ===\n\n${packedBooks.content}`,
    });
  }

  if (packedSlides.content.trim().length > 0) {
    const slideLabel =
      slideDocs.length === 1
        ? `Aligned Lecture Slides: ${slideDocs[0].title} (${packedSlides.pageCount} slides)`
        : `Aligned Lecture Slides (${slideDocs.length} decks · ${packedSlides.pageCount} slides)`;
    attachments.push({
      id: `pdfbook_aligned_${Date.now()}_slides`,
      type: 'pdf_book',
      label: slideLabel,
      content: `=== LECTURE SLIDES / CLASS NOTES EXCERPTS (Cite as [Slides, p. YY] for professor shortcuts, formulas, and exam hints) ===\n\n${packedSlides.content}`,
    });
  }

  if (
    packedBooks.content.trim().length === 0 &&
    packedSlides.content.trim().length === 0 &&
    params.books.length > 0
  ) {
    attachments.push({
      id: `pdfbook_aligned_${Date.now()}_none`,
      type: 'pdf_book',
      label: `Reference Sources: ${params.books.map((bk) => bk.title).join(', ')} (No direct match)`,
      content:
        'No textbook or lecture slide pages exceeded the per-question relevance threshold for the extracted questions (`bookMatch: "none"`). Note clearly that the attached sources did not contain matching sections and answer accurately from subject knowledge.',
    });
  }

  return {
    alignments,
    matchedCount,
    totalQuestions: alignments.length,
    attachments,
    totalBookChars: packedBooks.content.length + packedSlides.content.length,
  };
}

export interface AlignmentPipelineResult {
  attachments: ChatContextAttachment[];
  fallbackImages: RenderedPdfPageImage[];
  renderedImages: RenderedPdfPageImage[];
  extractedQuestions: ExtractedExamQuestion[];
  matchedCount: number;
  totalQuestions: number;
  truncatedWarning: string;
  usedVisionExtractor: boolean;
}

/**
 * Formats a cached Active Exam Sheet's extracted question list (e.g. Questions 1..7)
 * into a clean `pdf_question` context attachment for multi-turn follow-up continuity.
 */
export function formatActiveExamSheetAttachment(params: {
  label: string;
  questions: readonly ExtractedExamQuestion[];
  truncatedWarning?: string;
}): ChatContextAttachment | null {
  if (params.questions.length === 0) {
    return null;
  }

  const lines: string[] = [
    `ACTIVE CACHED EXAM SHEET: "${params.label}" (${params.questions.length} extracted questions retained for follow-up turns)`,
    'All visible questions extracted from the attached exam sheet are listed below. Solve ONLY the specific question(s) requested by the user in this turn, using the exact text below (and the attached exam image if present).',
  ];
  if (params.truncatedWarning && params.truncatedWarning.trim().length > 0) {
    lines.push(`⚠️ TRUNCATED/CUT-OFF WARNING: ${params.truncatedWarning.trim()}`);
  }
  lines.push('');

  for (const q of params.questions) {
    const marksBadge = q.marks ? ` | ${q.marks} Marks` : '';
    const pageBadge = q.pageNumber ? ` | Paper p.${q.pageNumber}` : '';
    lines.push(`[Question ${q.id}${marksBadge}${pageBadge}]`);
    lines.push(`Text: ${q.text}`);
    lines.push('');
  }

  return {
    id: `active_sheet_${Date.now()}`,
    type: 'pdf_question',
    label: `Active Sheet: ${params.label}`,
    content: lines.join('\n').trim(),
  };
}

/**
 * Automatic Per-Question Book Alignment Pipeline (Slot A + Slot B):
 * Step A: Extract questions (client-side splitter for selectable text OR full-page 1.85x JPEGs
 *         -> POST /api/pdf/extract-questions for scanned PDFs).
 * Step B: Per-question BM25 book matching (top 2-3 chunks per question, `bookMatch: "none"` if
 *         below threshold, deduplicated and capped at ~22,000 chars).
 * Step C: Emits live Cyber Neon progress labels via `onProgress`.
 * Step D: Returns clean aligned `pdf_question` + `pdf_book` attachments ready for `/api/chat`.
 */
export async function runQuestionToBookAlignmentPipeline(params: {
  questionPaper: IndexedPdfDocument;
  pageRange: PdfPageRange;
  books: readonly IndexedPdfDocument[];
  userPrompt: string;
  token: string;
  signal?: AbortSignal;
  onProgress?: (statusLabel: string) => void;
}): Promise<AlignmentPipelineResult> {
  const clamped = clampPdfPageRange(params.pageRange, params.questionPaper.totalPages);
  const rangeLabel =
    clamped.startPage === clamped.endPage
      ? `p.${clamped.startPage}/${params.questionPaper.totalPages}`
      : `p.${clamped.startPage}-${clamped.endPage}/${params.questionPaper.totalPages}`;

  // Step 1: Reading Question Paper
  params.onProgress?.('Reading Question Paper...');

  const scannedRange = isPageRangeScanned(params.questionPaper, clamped);
  let extractedQuestions: ExtractedExamQuestion[] = [];
  let truncatedWarning = '';
  let usedVisionExtractor = false;
  let renderedScannedImages: RenderedPdfPageImage[] = [];

  if (scannedRange) {
    const pagesToRender = getPageNumbersInRange(
      clamped,
      params.questionPaper.totalPages,
      MAX_VISION_EXTRACT_PAGES
    );
    try {
      renderedScannedImages = await renderPdfPagesToJpeg(
        params.questionPaper.id,
        pagesToRender,
        {
          maxPages: MAX_VISION_EXTRACT_PAGES,
          scale: SCANNED_RENDER_DEFAULT_SCALE,
          jpegQuality: SCANNED_RENDER_DEFAULT_QUALITY,
          labelPrefix: params.questionPaper.title.slice(0, 32),
        }
      );

      if (renderedScannedImages.length > 0 && !params.signal?.aborted) {
        const visionResult = await extractQuestionsFromScannedPages({
          token: params.token,
          images: renderedScannedImages.map((img) => ({
            base64Data: img.base64Data,
            mimeType: img.mimeType,
            pageNumber: img.pageNumber,
            name: img.name,
          })),
          fileName: params.questionPaper.fileName,
          pageRange: `${clamped.startPage}-${clamped.endPage}`,
          signal: params.signal,
        });
        extractedQuestions = visionResult.questions;
        truncatedWarning = visionResult.truncatedWarning;
        usedVisionExtractor = extractedQuestions.length > 0;
      }
    } catch (visionErr) {
      // Graceful fallback: if Vision extraction fails (or aborts), fall back below
      if (params.signal?.aborted) {
        throw visionErr;
      }
      console.warn('[Syntrax AI] Scanned PDF question extraction fallback:', visionErr);
    }
  } else {
    extractedQuestions = extractSelectableQuestionsFromPdf(params.questionPaper, clamped);
  }

  // Fallback if scanned PDF produced 0 extracted questions: pass rendered images + Hybrid Semantic book/slides retrieval
  if (extractedQuestions.length === 0) {
    const fallbackPacked = await buildPdfStudyChatAttachmentsHybridAsync({
      questionPaper: params.questionPaper,
      books: params.books,
      userPrompt: params.userPrompt,
      questionPageRange: clamped,
      token: params.token,
      signal: params.signal,
    });
    params.onProgress?.('Generating Exam-Ready Solutions...');
    return {
      attachments: fallbackPacked.attachments,
      fallbackImages: renderedScannedImages,
      renderedImages: renderedScannedImages,
      extractedQuestions: [],
      matchedCount: 0,
      totalQuestions: 0,
      truncatedWarning,
      usedVisionExtractor: false,
    };
  }

  // Step 2: Per-Question Hybrid Semantic Book & Lecture Slides Matching
  const hasSlides = params.books.some((d) => getReferenceSourceKind(d) === 'slides');
  const hasBooks = params.books.some((d) => getReferenceSourceKind(d) === 'book');
  const sourceLabel =
    hasBooks && hasSlides
      ? 'Book & Slides'
      : hasSlides
        ? 'Lecture Slides'
        : 'Book Pages';

  params.onProgress?.(
    `Matching Questions to ${sourceLabel} (Matched 0 / ${extractedQuestions.length})...`
  );

  // Optional dense Gemini embedding boost over top candidate chunks across all attached sources
  let embeddingBoostByChunkId: Map<string, { rank: number; similarity: number }> | undefined;
  if (params.token && params.books.length > 0 && !params.signal?.aborted) {
    const combinedQuestionsQuery = extractedQuestions
      .map((q) => q.text)
      .join(' ')
      .slice(0, 600);
    const candidates = selectCandidateChunksForEmbedding(
      params.books,
      combinedQuestionsQuery,
      32
    );
    if (candidates.length >= 2) {
      const ranked = await rankPdfChunksWithGeminiEmbeddings({
        query: combinedQuestionsQuery,
        candidates,
        token: params.token,
        signal: params.signal,
      });
      if (ranked.size > 0) {
        embeddingBoostByChunkId = ranked;
      }
    }
  }

  const aligned = alignQuestionsToReferenceBooks({
    questions: extractedQuestions,
    books: params.books,
    questionPaperTitle: params.questionPaper.title,
    pageRangeLabel: rangeLabel,
    extractionMethod: usedVisionExtractor ? 'vision' : 'text',
    truncatedWarning,
    maxTotalChars: DEFAULT_ALIGNED_BOOK_MAX_CHARS,
    embeddingBoostByChunkId,
    onQuestionProcessed: (_processed, matchedSoFar, total) => {
      params.onProgress?.(
        `Matching Questions to ${sourceLabel} (Matched ${matchedSoFar} / ${total})...`
      );
    },
  });

  // Brief final matched status update before transitioning to solution generation
  params.onProgress?.(
    `Matching Questions to ${sourceLabel} (Matched ${aligned.matchedCount} / ${aligned.totalQuestions})...`
  );
  params.onProgress?.('Generating Exam-Ready Solutions...');

  return {
    attachments: aligned.attachments,
    // Keep clean aligned packet lean when questions were extracted cleanly
    fallbackImages: [],
    renderedImages: renderedScannedImages,
    extractedQuestions,
    matchedCount: aligned.matchedCount,
    totalQuestions: aligned.totalQuestions,
    truncatedWarning,
    usedVisionExtractor,
  };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
