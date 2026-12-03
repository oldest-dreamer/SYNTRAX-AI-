import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type StudyBrainFileType = 'note' | 'txt' | 'md' | 'csv' | 'json' | 'pdf';

export interface StudyBrainFileSummary {
  id: string;
  title: string;
  subjectTag: string;
  fileType: StudyBrainFileType;
  charCount: number;
  truncated: boolean;
  updatedAt: string;
  preview: string;
}

export interface StudyBrainFileRecord extends StudyBrainFileSummary {
  content: string;
  createdAt: string;
}

export class StudyBrainStoreError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'StudyBrainStoreError';
    this.status = status;
    this.code = code;
  }
}

export const MAX_STUDY_BRAIN_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_STUDY_BRAIN_CHARS = 150_000;
export const MAX_STUDY_BRAIN_FILES_PER_USER = 50;
export const STUDY_BRAIN_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{4,128}$/;

const TRUNCATION_NOTICE =
  '\n\n[Truncated at 150,000 characters to stay fast and within AI_STUDY_BRAIN storage limits]';
const FIRESTORE_REST_TIMEOUT_MS = 10_000;
const CATALOG_CACHE_TTL_MS = 60_000;

interface FirebaseConfigInfo {
  projectId: string;
  databaseId: string;
}

let cachedConfig: FirebaseConfigInfo | null = null;

function getFirebaseConfigInfo(): FirebaseConfigInfo {
  if (cachedConfig) {
    return cachedConfig;
  }
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf-8');
  const parsed = JSON.parse(raw) as {
    projectId?: string;
    firestoreDatabaseId?: string;
  };
  if (!parsed.projectId || parsed.projectId === 'remixed-project-id') {
    throw new StudyBrainStoreError(
      503,
      'FirebaseUnconfigured',
      'Firebase project configuration is not initialized.'
    );
  }
  cachedConfig = {
    projectId: parsed.projectId,
    databaseId: parsed.firestoreDatabaseId?.trim() || '(default)',
  };
  return cachedConfig;
}

function getCollectionUrl(uid: string): string {
  const { projectId, databaseId } = getFirebaseConfigInfo();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/studyBrain/${encodeURIComponent(uid)}/files`;
}

interface FirestoreFieldValue {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
}

interface FirestoreRestDocument {
  name?: string;
  fields?: Record<string, FirestoreFieldValue>;
}

const VALID_FILE_TYPES = new Set<StudyBrainFileType>([
  'note',
  'txt',
  'md',
  'csv',
  'json',
  'pdf',
]);

function decodeDocument(doc: FirestoreRestDocument): StudyBrainFileRecord | null {
  const fullName = doc.name ?? '';
  const id = fullName.split('/').pop() ?? '';
  const fields = doc.fields;
  if (!id || !fields) {
    return null;
  }

  const rawType = fields.fileType?.stringValue ?? 'note';
  const fileType: StudyBrainFileType = VALID_FILE_TYPES.has(rawType as StudyBrainFileType)
    ? (rawType as StudyBrainFileType)
    : 'note';

  const title = fields.title?.stringValue ?? 'Untitled Note';
  const subjectTag = fields.subjectTag?.stringValue ?? '';
  const content = fields.content?.stringValue ?? '';
  const preview = fields.preview?.stringValue ?? buildPreview(content);
  const parsedCharCount = Number(fields.charCount?.integerValue ?? content.length);
  const charCount = Number.isFinite(parsedCharCount) && parsedCharCount > 0 ? parsedCharCount : content.length;
  const truncated = Boolean(fields.truncated?.booleanValue);
  const createdAt =
    fields.createdAt?.timestampValue ??
    fields.createdAt?.stringValue ??
    new Date().toISOString();
  const updatedAt =
    fields.updatedAt?.timestampValue ??
    fields.updatedAt?.stringValue ??
    createdAt;

  return {
    id,
    title,
    subjectTag,
    fileType,
    content,
    preview,
    charCount,
    truncated,
    createdAt,
    updatedAt,
  };
}

function toSummary(record: StudyBrainFileRecord): StudyBrainFileSummary {
  return {
    id: record.id,
    title: record.title,
    subjectTag: record.subjectTag,
    fileType: record.fileType,
    charCount: record.charCount,
    truncated: record.truncated,
    updatedAt: record.updatedAt,
    preview: record.preview,
  };
}

export function buildPreview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= 300) {
    return flat;
  }
  return `${flat.slice(0, 299).trimEnd()}…`;
}

export function normalizeStudyText(rawText: string): {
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
    throw new StudyBrainStoreError(
      422,
      'EmptyStudyContent',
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

/**
 * Extracts clean plain text from a PDF buffer using pdfjs-dist (pure JS, Node ESM).
 */
export async function extractTextFromPdfBuffer(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  let pdfDocument: Awaited<typeof loadingTask.promise> | null = null;
  try {
    pdfDocument = await loadingTask.promise;
    const maxPages = Math.min(pdfDocument.numPages, 500);
    const pageTexts: string[] = [];
    let collectedChars = 0;

    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const page = await pdfDocument.getPage(pageNum);
      const textContent = await page.getTextContent();
      const parts: string[] = [];

      for (const item of textContent.items) {
        if (typeof item === 'object' && item !== null && 'str' in item) {
          const str = typeof item.str === 'string' ? item.str : '';
          if (str) {
            parts.push(str);
          }
          if ('hasEOL' in item && item.hasEOL) {
            parts.push('\n');
          } else if (str) {
            parts.push(' ');
          }
        }
      }

      const pageText = parts
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      if (pageText) {
        pageTexts.push(pageText);
        collectedChars += pageText.length;
      }

      if (collectedChars >= MAX_STUDY_BRAIN_CHARS + 2_000) {
        break;
      }
    }

    const joined = pageTexts.join('\n\n').trim();
    if (joined.length < 15) {
      throw new StudyBrainStoreError(
        422,
        'PdfNoSelectableText',
        'This PDF appears to be scanned images without embedded selectable text. Copy/paste the notes using "+ Quick Note" or upload a text-based PDF.'
      );
    }

    return joined;
  } catch (error) {
    if (error instanceof StudyBrainStoreError) {
      throw error;
    }
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    if (msg.includes('password')) {
      throw new StudyBrainStoreError(
        422,
        'PdfPasswordProtected',
        'Password-protected PDFs cannot be extracted. Please upload an unlocked PDF.'
      );
    }
    throw new StudyBrainStoreError(
      422,
      'PdfParseFailed',
      'Could not extract text from this PDF. Verify it is a valid text-based PDF file.'
    );
  } finally {
    if (pdfDocument) {
      await pdfDocument.cleanup().catch(() => {});
    }
    await loadingTask.destroy().catch(() => {});
  }
}

// Per-UID lightweight metadata cache so /api/chat gets instant awareness of saved files
interface CachedCatalog {
  files: StudyBrainFileSummary[];
  expiresAt: number;
}

const catalogCache = new Map<string, CachedCatalog>();

export function invalidateStudyBrainCache(uid: string): void {
  catalogCache.delete(uid);
}

function updateStudyBrainCache(uid: string, files: StudyBrainFileSummary[]): void {
  catalogCache.set(uid, {
    files,
    expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
  });
}

async function firestoreRestFetch(
  url: string,
  idToken: string,
  init?: RequestInit,
  timeoutMs = FIRESTORE_REST_TIMEOUT_MS
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${idToken}`,
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === 'TimeoutError';
    throw new StudyBrainStoreError(
      504,
      'StudyBrainTimeout',
      isTimeout
        ? 'Study Brain storage timed out. Please try again.'
        : 'Could not reach Study Brain storage right now.'
    );
  }
}

export async function listStudyBrainFiles(
  uid: string,
  idToken: string,
  options?: { timeoutMs?: number; bypassCache?: boolean }
): Promise<StudyBrainFileSummary[]> {
  if (!options?.bypassCache) {
    const cached = catalogCache.get(uid);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.files;
    }
  }

  const url = `${getCollectionUrl(uid)}?pageSize=60`;
  const resp = await firestoreRestFetch(
    url,
    idToken,
    { method: 'GET' },
    options?.timeoutMs ?? FIRESTORE_REST_TIMEOUT_MS
  );

  if (resp.status === 404) {
    updateStudyBrainCache(uid, []);
    return [];
  }

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    if (resp.status === 401 || resp.status === 403) {
      throw new StudyBrainStoreError(
        resp.status,
        'StudyBrainForbidden',
        'Your session could not access Study Brain storage. Please sign in again.'
      );
    }
    throw new StudyBrainStoreError(
      502,
      'StudyBrainListError',
      `Unable to load AI_STUDY_BRAIN files (${resp.status})${bodyText ? '' : '.'}`
    );
  }

  const json = (await resp.json()) as { documents?: FirestoreRestDocument[] };
  const summaries = (json.documents ?? [])
    .map(decodeDocument)
    .filter((doc): doc is StudyBrainFileRecord => doc !== null)
    .map(toSummary)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  updateStudyBrainCache(uid, summaries);
  return summaries;
}

/**
 * Fast, non-fatal catalog lookup used automatically by /api/chat so every chat turn
 * knows the user's saved AI_STUDY_BRAIN titles and subject tags without ever delaying chat.
 */
export async function getStudyBrainCatalogForChat(
  uid: string,
  idToken: string | null
): Promise<StudyBrainFileSummary[]> {
  const cached = catalogCache.get(uid);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.files;
  }
  if (!idToken) {
    return cached?.files ?? [];
  }
  try {
    return await listStudyBrainFiles(uid, idToken, { timeoutMs: 2_500 });
  } catch {
    return cached?.files ?? [];
  }
}

export async function getStudyBrainFile(
  uid: string,
  fileId: string,
  idToken: string
): Promise<StudyBrainFileRecord> {
  if (!STUDY_BRAIN_FILE_ID_REGEX.test(fileId)) {
    throw new StudyBrainStoreError(400, 'InvalidFileId', 'Invalid study file ID.');
  }

  const url = `${getCollectionUrl(uid)}/${encodeURIComponent(fileId)}`;
  const resp = await firestoreRestFetch(url, idToken, { method: 'GET' });

  if (resp.status === 404) {
    throw new StudyBrainStoreError(404, 'FileNotFound', 'That study file was not found.');
  }

  if (!resp.ok) {
    throw new StudyBrainStoreError(
      resp.status === 401 || resp.status === 403 ? resp.status : 502,
      'StudyBrainReadError',
      'Unable to read that study file right now.'
    );
  }

  const doc = (await resp.json()) as FirestoreRestDocument;
  const decoded = decodeDocument(doc);
  if (!decoded) {
    throw new StudyBrainStoreError(404, 'FileNotFound', 'That study file could not be read.');
  }
  return decoded;
}

export async function createStudyBrainFile(
  uid: string,
  idToken: string,
  input: {
    title: string;
    subjectTag: string;
    fileType: StudyBrainFileType;
    rawContent: string;
  }
): Promise<StudyBrainFileRecord> {
  const existing = await listStudyBrainFiles(uid, idToken, { bypassCache: true });
  if (existing.length >= MAX_STUDY_BRAIN_FILES_PER_USER) {
    throw new StudyBrainStoreError(
      409,
      'StudyBrainLimitReached',
      `Your AI_STUDY_BRAIN vault has reached the maximum of ${MAX_STUDY_BRAIN_FILES_PER_USER} files. Delete an older file to add a new one.`
    );
  }

  const title = input.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160);
  if (!title) {
    throw new StudyBrainStoreError(400, 'InvalidTitle', 'Please provide a title for this study file.');
  }

  const subjectTag = input.subjectTag.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60);
  const normalized = normalizeStudyText(input.rawContent);
  const nowIso = new Date().toISOString();
  const fileId = `sb_${crypto.randomBytes(9).toString('hex')}`;

  const payload = {
    fields: {
      title: { stringValue: title },
      subjectTag: { stringValue: subjectTag },
      fileType: { stringValue: input.fileType },
      content: { stringValue: normalized.content },
      preview: { stringValue: normalized.preview },
      charCount: { integerValue: String(normalized.charCount) },
      truncated: { booleanValue: normalized.truncated },
      createdAt: { timestampValue: nowIso },
      updatedAt: { timestampValue: nowIso },
    },
  };

  const url = `${getCollectionUrl(uid)}?documentId=${encodeURIComponent(fileId)}`;
  const resp = await firestoreRestFetch(url, idToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403) {
      throw new StudyBrainStoreError(
        resp.status,
        'StudyBrainForbidden',
        'Unable to save to Study Brain. Please refresh your sign-in and try again.'
      );
    }
    throw new StudyBrainStoreError(
      502,
      'StudyBrainSaveError',
      `Could not save study file (${resp.status}). Please try again.`
    );
  }

  const created: StudyBrainFileRecord = {
    id: fileId,
    title,
    subjectTag,
    fileType: input.fileType,
    content: normalized.content,
    preview: normalized.preview,
    charCount: normalized.charCount,
    truncated: normalized.truncated,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  updateStudyBrainCache(uid, [toSummary(created), ...existing]);
  return created;
}

export async function deleteStudyBrainFile(
  uid: string,
  fileId: string,
  idToken: string
): Promise<void> {
  if (!STUDY_BRAIN_FILE_ID_REGEX.test(fileId)) {
    throw new StudyBrainStoreError(400, 'InvalidFileId', 'Invalid study file ID.');
  }

  const url = `${getCollectionUrl(uid)}/${encodeURIComponent(fileId)}`;
  const resp = await firestoreRestFetch(url, idToken, { method: 'DELETE' });

  if (resp.status === 404) {
    invalidateStudyBrainCache(uid);
    return;
  }

  if (!resp.ok) {
    throw new StudyBrainStoreError(
      resp.status === 401 || resp.status === 403 ? resp.status : 502,
      'StudyBrainDeleteError',
      'Unable to delete that study file right now.'
    );
  }

  const cached = catalogCache.get(uid);
  if (cached) {
    updateStudyBrainCache(
      uid,
      cached.files.filter((f) => f.id !== fileId)
    );
  } else {
    invalidateStudyBrainCache(uid);
  }
}
