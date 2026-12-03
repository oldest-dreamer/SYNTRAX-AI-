import { createHash } from 'node:crypto';
import express, { Router } from 'express';
import { GoogleGenAI } from '@google/genai';
import { getServerSecrets } from '../env.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { isVerifiedAdmin } from '../tierService.ts';
import {
  MAX_STUDY_BRAIN_FILES_PER_USER,
  MAX_STUDY_BRAIN_UPLOAD_BYTES,
  STUDY_BRAIN_FILE_ID_REGEX,
  StudyBrainStoreError,
  createStudyBrainFile,
  deleteStudyBrainFile,
  extractTextFromPdfBuffer,
  getStudyBrainFile,
  listStudyBrainFiles,
  type StudyBrainFileType,
} from '../studyBrainStore.ts';

export const studyBrainRouter = Router();

studyBrainRouter.use(requireFirebaseAuth);

function extractBearerIdToken(req: AuthenticatedRequest): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

function detectFileType(fileName: string, mimeType?: string): StudyBrainFileType | null {
  const lowerName = fileName.trim().toLowerCase();
  const lowerMime = (mimeType ?? '').trim().toLowerCase();

  if (lowerName.endsWith('.pdf') || lowerMime === 'application/pdf') {
    return 'pdf';
  }
  if (lowerName.endsWith('.md') || lowerName.endsWith('.markdown') || lowerMime === 'text/markdown') {
    return 'md';
  }
  if (lowerName.endsWith('.csv') || lowerMime === 'text/csv') {
    return 'csv';
  }
  if (lowerName.endsWith('.json') || lowerMime === 'application/json') {
    return 'json';
  }
  if (lowerName.endsWith('.txt') || lowerMime.startsWith('text/plain')) {
    return 'txt';
  }
  return null;
}

function isProbablyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

const MAX_SERVER_RAW_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB for server-side base64/multipart fallback

const ALLOWED_STUDY_FILE_TYPES = new Set<StudyBrainFileType>([
  'note',
  'txt',
  'md',
  'csv',
  'json',
  'pdf',
]);

function normalizeRequestedFileType(rawType: unknown, title: string): StudyBrainFileType {
  if (typeof rawType === 'string') {
    const lower = rawType.trim().toLowerCase();
    if (lower === 'markdown') {
      return 'md';
    }
    if (ALLOWED_STUDY_FILE_TYPES.has(lower as StudyBrainFileType)) {
      return lower as StudyBrainFileType;
    }
  }
  const detected = detectFileType(title);
  return detected ?? 'note';
}

function decodeBase64Payload(rawBase64: string): Buffer {
  const stripped = rawBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!stripped) {
    throw new StudyBrainStoreError(400, 'EmptyUpload', 'Uploaded file data is empty.');
  }
  // Quick pre-decode byte-length guard before allocating full decoded Buffer
  const estimatedBytes = Math.ceil((stripped.length * 3) / 4);
  if (estimatedBytes > MAX_SERVER_RAW_UPLOAD_BYTES + 1024) {
    throw new StudyBrainStoreError(
      413,
      'FileTooLarge',
      'Raw binary uploads are capped at 10 MB; extract text client-side for files up to 50 MB.'
    );
  }
  const buf = Buffer.from(stripped, 'base64');
  if (buf.length === 0) {
    throw new StudyBrainStoreError(400, 'InvalidUpload', 'Uploaded file could not be decoded.');
  }
  if (buf.length > MAX_SERVER_RAW_UPLOAD_BYTES) {
    throw new StudyBrainStoreError(
      413,
      'FileTooLarge',
      'Raw binary uploads are capped at 10 MB; extract text client-side for files up to 50 MB.'
    );
  }
  return buf;
}

function sendStoreError(res: express.Response, error: unknown, fallbackMessage: string): void {
  if (error instanceof StudyBrainStoreError) {
    res.status(error.status).json({
      error: error.code,
      message: error.message,
    });
    return;
  }
  console.error('[StudyBrain] Unexpected route error:', error);
  res.status(500).json({
    error: 'StudyBrainError',
    message: fallbackMessage,
  });
}

/**
 * GET /api/study-brain/files
 * Returns the authenticated user's saved AI_STUDY_BRAIN files metadata list.
 */
studyBrainRouter.get('/files', async (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  const idToken = extractBearerIdToken(req);
  if (!authUser || !idToken) {
    res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
    return;
  }

  try {
    const files = await listStudyBrainFiles(authUser.uid, idToken, { bypassCache: true });
    res.json({
      files,
      maxFiles: MAX_STUDY_BRAIN_FILES_PER_USER,
    });
  } catch (error) {
    sendStoreError(res, error, 'Could not list your Study Brain files right now.');
  }
});

/**
 * POST /api/study-brain/files
 * Creates a new AI_STUDY_BRAIN file from either:
 * 1) Typed/pasted note JSON: { title, subjectTag?, content }
 * 2) Base64 uploaded file JSON: { title?, fileName, mimeType?, contentBase64, subjectTag? }
 * 3) multipart/form-data upload with "file" (+ optional "title", "subjectTag")
 */
studyBrainRouter.post(
  '/files',
  express.raw({
    type: 'multipart/form-data',
    limit: '15mb',
  }),
  async (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser;
    const idToken = extractBearerIdToken(req);
    if (!authUser || !idToken) {
      res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
      return;
    }

    try {
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      let title = '';
      let subjectTag = '';
      let fileType: StudyBrainFileType = 'note';
      let rawContent = '';

      if (contentType.includes('multipart/form-data')) {
        if (!Buffer.isBuffer(req.body)) {
          throw new StudyBrainStoreError(
            400,
            'InvalidMultipart',
            'Malformed multipart upload payload.'
          );
        }
        const webResp = new Response(new Uint8Array(req.body), {
          headers: { 'content-type': String(req.headers['content-type'] ?? '') },
        });
        const form = await webResp.formData();
        const uploaded = form.get('file');
        const formTitle = typeof form.get('title') === 'string' ? String(form.get('title')) : '';
        subjectTag =
          typeof form.get('subjectTag') === 'string' ? String(form.get('subjectTag')) : '';

        if (!(uploaded instanceof File)) {
          throw new StudyBrainStoreError(
            400,
            'MissingFile',
            'Please select a .pdf, .txt, .md, .csv, or .json file to upload.'
          );
        }

        if (uploaded.size > MAX_SERVER_RAW_UPLOAD_BYTES) {
          throw new StudyBrainStoreError(
            413,
            'FileTooLarge',
            'Direct multipart uploads are capped at 10 MB; use browser extraction for files up to 50 MB.'
          );
        }

        const detected = detectFileType(uploaded.name, uploaded.type);
        if (!detected) {
          throw new StudyBrainStoreError(
            415,
            'UnsupportedFileType',
            'Only .pdf, .txt, .md, .csv, and .json files are supported.'
          );
        }

        fileType = detected;
        title = formTitle.trim() || uploaded.name;
        const buf = Buffer.from(await uploaded.arrayBuffer());
        if (detected === 'pdf') {
          try {
            rawContent = await extractTextFromPdfBuffer(buf);
          } catch (pdfError) {
            if (pdfError instanceof StudyBrainStoreError) throw pdfError;
            throw new StudyBrainStoreError(
              415,
              'UnsupportedPdfFile',
              'Could not read that PDF file. Please upload a standard, non-encrypted PDF or a .txt, .md, .csv, or .json file.'
            );
          }
        } else {
          if (isProbablyBinaryBuffer(buf)) {
            throw new StudyBrainStoreError(
              415,
              'BinaryFileUnsupported',
              'This file appears to be binary and cannot be saved as study text.'
            );
          }
          rawContent = buf.toString('utf-8');
        }
      } else {
        const body = (req.body ?? {}) as Record<string, unknown>;
        subjectTag = typeof body.subjectTag === 'string' ? body.subjectTag : '';

        if (typeof body.contentBase64 === 'string' && body.contentBase64.trim().length > 0) {
          const fileName =
            typeof body.fileName === 'string' && body.fileName.trim().length > 0
              ? body.fileName.trim()
              : typeof body.title === 'string'
                ? body.title.trim()
                : '';
          const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';

          const detected = detectFileType(fileName, mimeType);
          if (!detected) {
            throw new StudyBrainStoreError(
              415,
              'UnsupportedFileType',
              'Only .pdf, .txt, .md, .csv, and .json files are supported.'
            );
          }

          const buf = decodeBase64Payload(body.contentBase64);
          fileType = detected;
          title =
            typeof body.title === 'string' && body.title.trim().length > 0
              ? body.title.trim()
              : fileName || `Uploaded ${detected.toUpperCase()}`;

          if (detected === 'pdf') {
            try {
              rawContent = await extractTextFromPdfBuffer(buf);
            } catch (pdfError) {
              if (pdfError instanceof StudyBrainStoreError) throw pdfError;
              throw new StudyBrainStoreError(
                415,
                'UnsupportedPdfFile',
                'Could not read that PDF file. Please upload a standard, non-encrypted PDF or a .txt, .md, .csv, or .json file.'
              );
            }
          } else {
            if (isProbablyBinaryBuffer(buf)) {
              throw new StudyBrainStoreError(
                415,
                'BinaryFileUnsupported',
                'This file appears to be binary and cannot be saved as study text.'
              );
            }
            rawContent = buf.toString('utf-8');
          }
        } else {
          // Lightweight plain-text payload (either client-extracted file up to 50 MB or Quick Note)
          if (body.originalSizeBytes !== undefined) {
            const rawSize = Number(body.originalSizeBytes);
            if (!Number.isFinite(rawSize) || rawSize < 0) {
              throw new StudyBrainStoreError(
                400,
                'InvalidFileSize',
                'Invalid original file size metadata.'
              );
            }
            if (rawSize > MAX_STUDY_BRAIN_UPLOAD_BYTES) {
              throw new StudyBrainStoreError(
                413,
                'FileTooLarge',
                'Uploaded files must be 50 MB or smaller.'
              );
            }
          }

          title = typeof body.title === 'string' ? body.title.trim() : '';
          rawContent = typeof body.content === 'string' ? body.content : '';
          fileType = normalizeRequestedFileType(body.fileType, title);

          if (!title) {
            throw new StudyBrainStoreError(
              400,
              'MissingTitle',
              'Please enter a title for your study file or note.'
            );
          }
          if (!rawContent.trim()) {
            throw new StudyBrainStoreError(
              400,
              'MissingContent',
              'No readable text content was provided.'
            );
          }
        }
      }

      const created = await createStudyBrainFile(authUser.uid, idToken, {
        title,
        subjectTag,
        fileType,
        rawContent,
      });

      res.status(201).json({ file: created });
    } catch (error) {
      sendStoreError(res, error, 'Could not save this file to AI_STUDY_BRAIN.');
    }
  }
);

/**
 * GET /api/study-brain/files/:id
 * Returns the full stored text content of a single file owned by the authenticated user.
 */
studyBrainRouter.get('/files/:id', async (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  const idToken = extractBearerIdToken(req);
  if (!authUser || !idToken) {
    res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
    return;
  }

  const fileId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!STUDY_BRAIN_FILE_ID_REGEX.test(fileId)) {
    res.status(400).json({ error: 'InvalidFileId', message: 'Invalid study file ID.' });
    return;
  }

  try {
    const file = await getStudyBrainFile(authUser.uid, fileId, idToken);
    res.json({ file });
  } catch (error) {
    sendStoreError(res, error, 'Could not read that Study Brain file.');
  }
});

/**
 * DELETE /api/study-brain/files/:id
 * Deletes a study file owned by the authenticated user.
 */
studyBrainRouter.delete('/files/:id', async (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  const idToken = extractBearerIdToken(req);
  if (!authUser || !idToken) {
    res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
    return;
  }

  const fileId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!STUDY_BRAIN_FILE_ID_REGEX.test(fileId)) {
    res.status(400).json({ error: 'InvalidFileId', message: 'Invalid study file ID.' });
    return;
  }

  try {
    await deleteStudyBrainFile(authUser.uid, fileId, idToken);
    res.json({ deleted: true, id: fileId });
  } catch (error) {
    sendStoreError(res, error, 'Could not delete that Study Brain file.');
  }
});

const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';
const MAX_EMBED_CANDIDATES = 48;
const MAX_EMBED_QUERY_CHARS = 2_000;
const MAX_EMBED_CHUNK_CHARS = 2_000;
const EMBED_BATCH_SIZE = 24;
const EMBED_CACHE_MAX_ENTRIES = 2_500;

const chunkEmbeddingCache = new Map<string, number[]>();

function hashEmbeddingText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function getCachedEmbedding(key: string): number[] | undefined {
  const existing = chunkEmbeddingCache.get(key);
  if (!existing) return undefined;
  // Refresh LRU order
  chunkEmbeddingCache.delete(key);
  chunkEmbeddingCache.set(key, existing);
  return existing;
}

function setCachedEmbedding(key: string, vector: number[]): void {
  if (chunkEmbeddingCache.has(key)) {
    chunkEmbeddingCache.delete(key);
  }
  chunkEmbeddingCache.set(key, vector);
  if (chunkEmbeddingCache.size > EMBED_CACHE_MAX_ENTRIES) {
    const oldestKey = chunkEmbeddingCache.keys().next().value;
    if (oldestKey !== undefined) {
      chunkEmbeddingCache.delete(oldestKey);
    }
  }
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!Number.isFinite(denom) || denom <= 0) return 0;
  return dot / denom;
}

function createStudyBrainGeminiClient(): GoogleGenAI | null {
  const { geminiApiKey } = getServerSecrets();
  if (!geminiApiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey: geminiApiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

/**
 * POST /api/study-brain/rank-embeddings
 * Computes Gemini embeddings (`gemini-embedding-2`) for the user query and candidate
 * Study Brain chunks, returning a cosine-similarity semantic ranking for Reciprocal Rank Fusion.
 */
studyBrainRouter.post('/rank-embeddings', async (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  if (!authUser) {
    res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
    return;
  }

  const body = (req.body ?? {}) as {
    query?: unknown;
    chunks?: unknown;
  };

  const query =
    typeof body.query === 'string'
      ? body.query.replace(/\s+/g, ' ').trim().slice(0, MAX_EMBED_QUERY_CHARS)
      : '';
  if (!query) {
    res.status(400).json({ error: 'MissingQuery', message: 'A non-empty query is required.' });
    return;
  }

  const isAdmin = isVerifiedAdmin(authUser);

  if (!Array.isArray(body.chunks) || body.chunks.length === 0) {
    res.json({
      ...(isAdmin ? { model: GEMINI_EMBEDDING_MODEL } : {}),
      unavailable: false,
      cachedHits: 0,
      rankings: [],
    });
    return;
  }

  const candidates: Array<{ id: string; text: string; cacheKey: string }> = [];
  const seenIds = new Set<string>();
  for (const item of body.chunks.slice(0, MAX_EMBED_CANDIDATES)) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 160) : '';
    const text =
      typeof rec.text === 'string'
        ? rec.text.replace(/\u0000/g, '').trim().slice(0, MAX_EMBED_CHUNK_CHARS)
        : '';
    if (!id || !text || seenIds.has(id)) continue;
    seenIds.add(id);
    candidates.push({
      id,
      text,
      cacheKey: hashEmbeddingText(`${GEMINI_EMBEDDING_MODEL}::${text}`),
    });
  }

  if (candidates.length === 0) {
    res.json({
      ...(isAdmin ? { model: GEMINI_EMBEDDING_MODEL } : {}),
      unavailable: false,
      cachedHits: 0,
      rankings: [],
    });
    return;
  }

  const ai = createStudyBrainGeminiClient();
  if (!ai) {
    res.json({
      ...(isAdmin ? { model: GEMINI_EMBEDDING_MODEL } : {}),
      unavailable: true,
      cachedHits: 0,
      rankings: [],
    });
    return;
  }

  try {
    const queryKey = hashEmbeddingText(`${GEMINI_EMBEDDING_MODEL}::query::${query}`);
    let queryVector = getCachedEmbedding(queryKey);
    const chunkVectors = new Map<string, number[]>();
    const toEmbed: Array<{ key: string; text: string; isQuery?: boolean }> = [];
    let cachedHits = 0;

    if (!queryVector) {
      toEmbed.push({ key: queryKey, text: query, isQuery: true });
    }

    const queuedKeys = new Set<string>(toEmbed.map((t) => t.key));
    for (const cand of candidates) {
      const cached = getCachedEmbedding(cand.cacheKey);
      if (cached) {
        chunkVectors.set(cand.id, cached);
        cachedHits += 1;
      } else if (!queuedKeys.has(cand.cacheKey)) {
        queuedKeys.add(cand.cacheKey);
        toEmbed.push({ key: cand.cacheKey, text: cand.text });
      }
    }

    for (let i = 0; i < toEmbed.length; i += EMBED_BATCH_SIZE) {
      const batch = toEmbed.slice(i, i + EMBED_BATCH_SIZE);
      const embedResult = await ai.models.embedContent({
        model: GEMINI_EMBEDDING_MODEL,
        contents: batch.map((entry) => entry.text),
      });

      const returnedEmbeddings = embedResult.embeddings ?? [];
      for (let j = 0; j < batch.length; j++) {
        const values = returnedEmbeddings[j]?.values;
        if (Array.isArray(values) && values.length > 0) {
          setCachedEmbedding(batch[j].key, values);
          if (batch[j].isQuery) {
            queryVector = values;
          }
        }
      }
    }

    if (!queryVector || queryVector.length === 0) {
      res.json({
        ...(isAdmin ? { model: GEMINI_EMBEDDING_MODEL } : {}),
        unavailable: true,
        cachedHits,
        rankings: [],
      });
      return;
    }

    const scored: Array<{ id: string; similarity: number }> = [];
    for (const cand of candidates) {
      const vec = chunkVectors.get(cand.id) ?? getCachedEmbedding(cand.cacheKey);
      if (!vec || vec.length === 0) continue;
      scored.push({
        id: cand.id,
        similarity: Number(cosineSimilarity(queryVector, vec).toFixed(6)),
      });
    }

    scored.sort((a, b) => b.similarity - a.similarity);

    res.json({
      ...(isAdmin ? { model: GEMINI_EMBEDDING_MODEL } : {}),
      unavailable: false,
      cachedHits,
      rankings: scored.map((entry, idx) => ({
        id: entry.id,
        rank: idx + 1,
        similarity: entry.similarity,
      })),
    });
  } catch (error) {
    console.warn('[StudyBrain] Semantic embeddings ranking warning:', error);
    res.status(502).json({
      error: 'EmbeddingRankingFailed',
      message: 'Could not compute semantic ranking right now; falling back to BM25.',
    });
  }
});
