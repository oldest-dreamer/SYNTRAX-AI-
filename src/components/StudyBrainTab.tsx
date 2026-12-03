import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  ListTree,
  Loader2,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { LAYERS } from '../../config/settings';
import type { ChatContextAttachment, StudyBrainChatFileRef } from '../lib/chatApi';
import {
  MAX_STUDY_BRAIN_CHARS,
  MAX_STUDY_BRAIN_FILES_PER_USER,
  MAX_STUDY_BRAIN_UPLOAD_BYTES,
  StudyBrainClientError,
  deleteStudyBrainFile,
  getStudyBrainFile,
  listStudyBrainFiles,
  saveStudyBrainFile,
  type StudyBrainChunk,
  type StudyBrainFileRecord,
  type StudyBrainFileSummary,
} from '../lib/studyBrainClient';
import {
  buildContextForIndexedFile,
  ensureStudyBrainFileIndexed,
  getStudyBrainBudgetForQuery,
  invalidateStudyBrainCache,
  primeStudyBrainCacheFromRecord,
  searchInsideStudyBrainFile,
  type StudyBrainSearchHit,
} from '../lib/studyBrainSearch';
import {
  QUESTION_PAPER_FILE_ACCEPT,
  REFERENCE_BOOK_FILE_ACCEPT,
  extractDocxTextInBrowser,
  formatPdfStudyError,
  hasPdfMagicBytes,
  type IndexedPdfDocument,
  type IndexedStudyUploadResult,
  type PdfIndexingProgress,
  type PdfStudySlot,
} from '../lib/pdfStudyEngine';
import { useAuth } from './AuthContext';

export type { StudyBrainFileSummary };

interface StudyBrainTabProps {
  attachments: readonly ChatContextAttachment[];
  maxAttachments: number;
  onAttachContext: (attachment: Omit<ChatContextAttachment, 'id'>) => void;
  onStudyFileInNexCore: (prompt: string, attachment: Omit<ChatContextAttachment, 'id'>) => void;
  onStudyBrainFilesChange?: (files: StudyBrainChatFileRef[]) => void;
  autoSearchStudyBrain?: boolean;
  onToggleAutoSearchStudyBrain?: (enabled: boolean) => void;
  answerOnlyFromNotes?: boolean;
  onToggleAnswerOnlyFromNotes?: (enabled: boolean) => void;
  questionPaper?: IndexedPdfDocument | null;
  referenceBooks?: readonly IndexedPdfDocument[];
  pdfIndexingProgress?: PdfIndexingProgress | null;
  pdfIndexingError?: string | null;
  onClearPdfError?: () => void;
  onUploadStudyPdf?: (file: File, slot: PdfStudySlot) => Promise<IndexedStudyUploadResult | null | void>;
  onSolveFromBook?: () => void;
  onRequireSignIn: () => void;
}

const MAX_UPLOAD_BYTES = MAX_STUDY_BRAIN_UPLOAD_BYTES; // 50 MB
const MAX_STORED_CHARS = MAX_STUDY_BRAIN_CHARS; // 2,000,000 chars
const MAX_CLIENT_EXTRACT_CHARS = MAX_STUDY_BRAIN_CHARS + 5_000;
const ACCEPTED_EXTENSIONS =
  '.pdf,application/pdf,.txt,.md,.csv,.json,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function formatCharLength(chars: number): string {
  if (chars >= 1_000_000) {
    return `${(chars / 1_000_000).toFixed(2)}M chars`;
  }
  if (chars >= 1000) {
    return `${(chars / 1000).toFixed(1)}k chars`;
  }
  return `${chars} chars`;
}

function formatDateShort(iso: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

function formatPageRange(pageStart: number, pageEnd: number): string {
  if (pageStart <= 0) return 'Match';
  if (pageEnd > pageStart) return `Pages ${pageStart}–${pageEnd}`;
  return `Page ${pageStart}`;
}

function detectSelectedFileType(
  fileName: string
): 'pdf' | 'docx' | 'txt' | 'md' | 'csv' | 'json' | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

/**
 * Surfaces the exact Firebase error code and message cleanly in the Study Brain UI.
 */
function formatStudyBrainError(err: unknown, fallback: string): string {
  if (err instanceof StudyBrainClientError) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null) {
    const code =
      'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : null;
    const message = err instanceof Error ? err.message : null;
    if (code && message) {
      return message.includes(code) ? message : `${code}: ${message}`;
    }
    if (message) {
      return message;
    }
  }
  return fallback;
}

async function extractPdfTextInBrowser(
  file: File,
  onProgress: (label: string) => void
): Promise<{ text: string; pageCount: number }> {
  onProgress('Opening PDF…');
  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    verbosity: 0,
  });

  let pdfDocument: Awaited<typeof loadingTask.promise> | null = null;
  try {
    pdfDocument = await loadingTask.promise;
    const totalPages = pdfDocument.numPages;
    const pageTexts: string[] = [];
    let collectedChars = 0;

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      onProgress(`Extracting page ${pageNum} of ${totalPages}...`);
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
        const markedPage = `[Page ${pageNum}]\n${pageText}`;
        pageTexts.push(markedPage);
        collectedChars += markedPage.length;
      }

      // Yield briefly on multi-page PDFs so progress text updates smoothly
      if (pageNum % 5 === 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }

      if (collectedChars >= MAX_CLIENT_EXTRACT_CHARS) {
        break;
      }
    }

    const joined = pageTexts.join('\n\n').trim();
    if (joined.length === 0) {
      throw new Error(
        'No extractable text was found in this PDF. It appears to be a scanned image-only PDF—please copy/paste key sections via "+ Quick Note" or upload a text-based/OCR PDF.'
      );
    }

    return { text: joined, pageCount: totalPages };
  } catch (err) {
    if (err instanceof Error && err.message.includes('No extractable text')) {
      throw err;
    }
    throw new Error(formatPdfStudyError(err));
  } finally {
    if (pdfDocument) {
      await pdfDocument.cleanup().catch(() => {});
    }
    await loadingTask.destroy().catch(() => {});
  }
}

export function StudyBrainTab({
  attachments,
  maxAttachments,
  onAttachContext,
  onStudyFileInNexCore,
  onStudyBrainFilesChange,
  autoSearchStudyBrain = false,
  onToggleAutoSearchStudyBrain,
  answerOnlyFromNotes = false,
  onToggleAnswerOnlyFromNotes,
  questionPaper = null,
  referenceBooks = [],
  pdfIndexingProgress = null,
  pdfIndexingError = null,
  onClearPdfError,
  onUploadStudyPdf,
  onSolveFromBook,
  onRequireSignIn,
}: StudyBrainTabProps) {
  const { user } = useAuth();
  const quickQuestionInputRef = useRef<HTMLInputElement | null>(null);
  const quickBookInputRef = useRef<HTMLInputElement | null>(null);

  const [files, setFiles] = useState<StudyBrainFileSummary[]>([]);
  const maxFiles = MAX_STUDY_BRAIN_FILES_PER_USER;
  const [loadingList, setLoadingList] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [expandedPreviewId, setExpandedPreviewId] = useState<string | null>(null);
  const [expandedOutlineId, setExpandedOutlineId] = useState<string | null>(null);
  const [fullContentCache, setFullContentCache] = useState<Record<string, StudyBrainFileRecord>>({});

  // Per-file in-file BM25 search state
  const [searchQueries, setSearchQueries] = useState<Record<string, string>>({});
  const [searchingFileId, setSearchingFileId] = useState<string | null>(null);
  const [searchHitsByFile, setSearchHitsByFile] = useState<Record<string, StudyBrainSearchHit[]>>({});
  const [searchRanForFile, setSearchRanForFile] = useState<Record<string, boolean>>({});
  const [jumpedChunkByFile, setJumpedChunkByFile] = useState<Record<string, StudyBrainChunk | null>>({});

  const [uploadSubjectTag, setUploadSubjectTag] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const [showQuickNote, setShowQuickNote] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteSubjectTag, setNoteSubjectTag] = useState('');
  const [noteContent, setNoteContent] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [justAttachedId, setJustAttachedId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hasSyncedFilesRef = useRef(false);

  const publishCatalog = useCallback(
    (nextFiles: StudyBrainFileSummary[]) => {
      onStudyBrainFilesChange?.(
        nextFiles.map((f) => ({
          id: f.id,
          title: f.title,
          subjectTag: f.subjectTag || undefined,
          fileType: f.fileType,
          charCount: f.charCount,
          pageCount: f.pageCount || undefined,
          chunkCount: f.chunkCount || undefined,
          shardCount: f.shardCount || undefined,
          tocOutline: f.tocOutline.length > 0 ? f.tocOutline : undefined,
          updatedAt: f.updatedAt,
          preview: f.preview,
        }))
      );
    },
    [onStudyBrainFilesChange]
  );

  // Sync catalog changes to WorkspacePage strictly after commit (never inside a setState updater)
  useEffect(() => {
    if (!hasSyncedFilesRef.current) {
      return;
    }
    publishCatalog(files);
  }, [files, publishCatalog]);

  const fetchFiles = useCallback(async () => {
    if (!user) {
      hasSyncedFilesRef.current = true;
      setFiles([]);
      publishCatalog([]);
      return;
    }

    setLoadingList(true);
    setError(null);
    try {
      const loaded = await listStudyBrainFiles(user.uid);
      hasSyncedFilesRef.current = true;
      setFiles(loaded);
    } catch (err) {
      setError(formatStudyBrainError(err, 'Could not load AI_STUDY_BRAIN files.'));
    } finally {
      setLoadingList(false);
    }
  }, [publishCatalog, user]);

  useEffect(() => {
    void fetchFiles();
  }, [fetchFiles]);

  async function uploadSelectedFile(file: File) {
    if (!user) {
      onRequireSignIn();
      return;
    }

    if (file.size === 0) {
      setError(`"${file.name}" is empty (0 bytes).`);
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setError('File exceeds the 50 MB Study Brain vault limit (use the 150 MB Book Engine above for large textbooks).');
      return;
    }

    const head = new Uint8Array(await file.slice(0, Math.min(file.size, 16)).arrayBuffer());
    const lowerName = file.name.trim().toLowerCase();
    const isPdfByMagic = await hasPdfMagicBytes(file);
    const isZipByMagic =
      head.length >= 4 &&
      head[0] === 0x50 &&
      head[1] === 0x4b &&
      (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);

    if (
      (head.length >= 4 && head[0] === 0x52 && head[1] === 0x61 && head[2] === 0x72 && head[3] === 0x21) ||
      lowerName.endsWith('.rar')
    ) {
      setError('Extract files from the .rar archive before uploading.');
      return;
    }
    if (
      (head.length >= 6 &&
        head[0] === 0x37 &&
        head[1] === 0x7a &&
        head[2] === 0xbc &&
        head[3] === 0xaf &&
        head[4] === 0x27 &&
        head[5] === 0x1c) ||
      lowerName.endsWith('.7z')
    ) {
      setError('Extract files from the .7z archive before uploading.');
      return;
    }

    let detectedType: 'pdf' | 'docx' | 'txt' | 'md' | 'csv' | 'json' | null = isPdfByMagic
      ? 'pdf'
      : isZipByMagic || lowerName.endsWith('.docx')
        ? 'docx'
        : detectSelectedFileType(file.name);

    if (!detectedType) {
      if (lowerName.endsWith('.zip')) {
        setError('Extract files from the .zip archive before uploading.');
        return;
      }
      setError('Supported Study Brain formats: .pdf, .docx, .txt, .md, .csv, and .json.');
      return;
    }

    setUploading(true);
    setUploadProgress(
      detectedType === 'pdf'
        ? 'Opening PDF…'
        : detectedType === 'docx'
          ? 'Extracting Word (.docx) text…'
          : 'Reading file text…'
    );
    setError(null);
    setStatusMessage(null);
    try {
      let extractedText = '';
      let detectedPageCount: number | undefined;

      if (detectedType === 'pdf') {
        try {
          const extracted = await extractPdfTextInBrowser(file, (progressText) => {
            setUploadProgress(progressText);
          });
          extractedText = extracted.text;
          detectedPageCount = extracted.pageCount;
        } catch (pdfErr) {
          throw new Error(formatPdfStudyError(pdfErr));
        }
      } else if (detectedType === 'docx') {
        const extracted = await extractDocxTextInBrowser(file);
        extractedText = extracted.text;
        detectedPageCount = extracted.pages.length;
        if (extractedText.length > MAX_CLIENT_EXTRACT_CHARS) {
          extractedText = extractedText.slice(0, MAX_CLIENT_EXTRACT_CHARS);
        }
      } else {
        const rawText = await file.text();
        if (rawText.includes('\u0000')) {
          throw new Error('This file appears to be binary and cannot be saved as plain text.');
        }
        extractedText = rawText.trim();
        if (!extractedText) {
          throw new Error('This file is empty and has no readable text to save.');
        }
        if (extractedText.length > MAX_CLIENT_EXTRACT_CHARS) {
          extractedText = extractedText.slice(0, MAX_CLIENT_EXTRACT_CHARS);
        }
      }

      // Preserve exact Firestore allowed fileType enum ('pdf' | 'txt' | 'md' | 'csv' | 'json' | 'note')
      const firestoreFileType: 'pdf' | 'txt' | 'md' | 'csv' | 'json' =
        detectedType === 'docx' ? 'txt' : detectedType;

      const saved = await saveStudyBrainFile(user.uid, {
        title: file.name,
        subjectTag: uploadSubjectTag.trim(),
        fileType: firestoreFileType,
        content: extractedText,
        pageCount: detectedPageCount,
        originalSizeBytes: file.size,
        onProgress: (progressText) => setUploadProgress(progressText),
      });

      primeStudyBrainCacheFromRecord(user.uid, saved);
      setFullContentCache((prev) => ({ ...prev, [saved.id]: saved }));
      hasSyncedFilesRef.current = true;
      setFiles((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
      const statsLabel =
        saved.pageCount > 1
          ? `${saved.pageCount} pages · ${saved.chunkCount} chunks`
          : `${saved.chunkCount} chunks`;
      setStatusMessage(
        saved.truncated
          ? `Saved "${saved.title}" (${statsLabel}; text capped at ${MAX_STORED_CHARS.toLocaleString()} characters).`
          : `Saved "${saved.title}" (${statsLabel}) to AI_STUDY_BRAIN.`
      );
      setUploadSubjectTag('');
    } catch (err) {
      setError(formatStudyBrainError(err, 'Upload failed. Please try again.'));
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void uploadSelectedFile(file);
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void uploadSelectedFile(file);
    }
  }

  async function handleSaveQuickNote(event: FormEvent) {
    event.preventDefault();
    if (!user) {
      onRequireSignIn();
      return;
    }

    const trimmedTitle = noteTitle.trim();
    const trimmedContent = noteContent.trim();
    if (!trimmedTitle || !trimmedContent) {
      setError('Enter both a title and note content to save.');
      return;
    }

    setSavingNote(true);
    setError(null);
    setStatusMessage(null);
    try {
      const saved = await saveStudyBrainFile(user.uid, {
        title: trimmedTitle,
        subjectTag: noteSubjectTag.trim(),
        fileType: 'note',
        content: trimmedContent,
      });

      primeStudyBrainCacheFromRecord(user.uid, saved);
      setFullContentCache((prev) => ({ ...prev, [saved.id]: saved }));
      hasSyncedFilesRef.current = true;
      setFiles((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
      setNoteTitle('');
      setNoteSubjectTag('');
      setNoteContent('');
      setShowQuickNote(false);
      setStatusMessage(
        saved.truncated
          ? `Saved "${saved.title}" (capped at ${MAX_STORED_CHARS.toLocaleString()} characters).`
          : `Saved "${saved.title}" to AI_STUDY_BRAIN.`
      );
    } catch (err) {
      setError(formatStudyBrainError(err, 'Could not save your quick note.'));
    } finally {
      setSavingNote(false);
    }
  }

  async function ensureFullFile(summary: StudyBrainFileSummary): Promise<StudyBrainFileRecord | null> {
    const cached = fullContentCache[summary.id];
    if (cached) {
      return cached;
    }

    if (!user) {
      onRequireSignIn();
      return null;
    }

    setBusyFileId(summary.id);
    setError(null);
    try {
      const full = await getStudyBrainFile(user.uid, summary.id);
      primeStudyBrainCacheFromRecord(user.uid, full);
      setFullContentCache((prev) => ({ ...prev, [summary.id]: full }));
      return full;
    } catch (err) {
      setError(formatStudyBrainError(err, `Could not open "${summary.title}".`));
      return null;
    } finally {
      setBusyFileId(null);
    }
  }

  async function buildSmartAttachment(
    summary: StudyBrainFileSummary,
    seedPrompt: string
  ): Promise<Omit<ChatContextAttachment, 'id'> | null> {
    if (!user) {
      onRequireSignIn();
      return null;
    }

    setBusyFileId(summary.id);
    setError(null);
    try {
      const indexed = await ensureStudyBrainFileIndexed(user.uid, summary);
      const retrieved = buildContextForIndexedFile(
        indexed,
        seedPrompt,
        getStudyBrainBudgetForQuery(seedPrompt)
      );
      return {
        type: 'study_brain',
        label: summary.title.slice(0, 80),
        studyBrainFileId: summary.id,
        content: retrieved.content,
      };
    } catch (err) {
      setError(formatStudyBrainError(err, `Could not open "${summary.title}".`));
      return null;
    } finally {
      setBusyFileId(null);
    }
  }

  async function handleAttachFile(summary: StudyBrainFileSummary) {
    const label = summary.title.slice(0, 80);
    const alreadyAttached = attachments.some(
      (att) =>
        att.type === 'study_brain' &&
        (att.studyBrainFileId === summary.id || att.label === label)
    );
    if (attachments.length >= maxAttachments && !alreadyAttached) {
      setError(`You can attach up to ${maxAttachments} items per message.`);
      return;
    }

    const payload = await buildSmartAttachment(summary, summary.title);
    if (!payload) return;

    onAttachContext(payload);
    setJustAttachedId(summary.id);
    window.setTimeout(() => setJustAttachedId(null), 1600);
  }

  async function handleStudyInNexCore(summary: StudyBrainFileSummary) {
    const prompt = `Using my attached AI_STUDY_BRAIN study file "${summary.title}", give me a structured overview and concept breakdown across the full document, key formulas or takeaways, a worked example, and 3 active-recall self-test questions.`;
    const payload = await buildSmartAttachment(summary, prompt);
    if (!payload) return;
    onStudyFileInNexCore(prompt, payload);
  }

  async function handleTogglePreview(summary: StudyBrainFileSummary) {
    if (expandedPreviewId === summary.id) {
      setExpandedPreviewId(null);
      return;
    }
    setExpandedPreviewId(summary.id);
    if (!fullContentCache[summary.id]) {
      await ensureFullFile(summary);
    }
  }

  async function runInFileSearch(summary: StudyBrainFileSummary, rawQuery: string) {
    if (!user) {
      onRequireSignIn();
      return;
    }
    const query = rawQuery.trim();
    if (!query) {
      setSearchHitsByFile((prev) => {
        const next = { ...prev };
        delete next[summary.id];
        return next;
      });
      setSearchRanForFile((prev) => ({ ...prev, [summary.id]: false }));
      return;
    }

    setSearchingFileId(summary.id);
    setError(null);
    try {
      const hits = await searchInsideStudyBrainFile(user.uid, summary, query, 8);
      setSearchHitsByFile((prev) => ({ ...prev, [summary.id]: hits }));
      setSearchRanForFile((prev) => ({ ...prev, [summary.id]: true }));
    } catch (err) {
      setError(formatStudyBrainError(err, `Could not search inside "${summary.title}".`));
    } finally {
      setSearchingFileId(null);
    }
  }

  function handleJumpToChunk(fileId: string, chunk: StudyBrainChunk) {
    setJumpedChunkByFile((prev) => ({ ...prev, [fileId]: chunk }));
    setExpandedPreviewId(fileId);
  }

  async function handleJumpToOutlineEntry(summary: StudyBrainFileSummary, entry: string) {
    // Extract page number if present (e.g., "Week 9: Reasoning models I (p. 133)")
    const pageMatch = /\(p\.\s*(\d+)\)\s*$/i.exec(entry);
    const searchQuery = pageMatch ? `page ${pageMatch[1]} ${entry.replace(pageMatch[0], '').trim()}` : entry;
    setSearchQueries((prev) => ({ ...prev, [summary.id]: entry }));
    if (!user) {
      onRequireSignIn();
      return;
    }
    setSearchingFileId(summary.id);
    setError(null);
    try {
      const hits = await searchInsideStudyBrainFile(user.uid, summary, searchQuery, 6);
      setSearchHitsByFile((prev) => ({ ...prev, [summary.id]: hits }));
      setSearchRanForFile((prev) => ({ ...prev, [summary.id]: true }));
      if (hits.length > 0) {
        handleJumpToChunk(summary.id, hits[0].chunk);
      }
    } catch (err) {
      setError(formatStudyBrainError(err, `Could not jump to "${entry}".`));
    } finally {
      setSearchingFileId(null);
    }
  }

  async function handleDeleteFile(summary: StudyBrainFileSummary) {
    if (!user) {
      onRequireSignIn();
      return;
    }

    setDeletingFileId(summary.id);
    setError(null);
    setStatusMessage(null);
    try {
      await deleteStudyBrainFile(user.uid, summary.id);
      invalidateStudyBrainCache(user.uid, summary.id);

      if (expandedPreviewId === summary.id) {
        setExpandedPreviewId(null);
      }
      if (expandedOutlineId === summary.id) {
        setExpandedOutlineId(null);
      }
      setFullContentCache((prev) => {
        const next = { ...prev };
        delete next[summary.id];
        return next;
      });
      setSearchHitsByFile((prev) => {
        const next = { ...prev };
        delete next[summary.id];
        return next;
      });
      setJumpedChunkByFile((prev) => {
        const next = { ...prev };
        delete next[summary.id];
        return next;
      });
      hasSyncedFilesRef.current = true;
      setFiles((prev) => prev.filter((item) => item.id !== summary.id));
      setStatusMessage(`Deleted "${summary.title}" and all its stored shards.`);
    } catch (err) {
      setError(formatStudyBrainError(err, `Could not delete "${summary.title}".`));
    } finally {
      setDeletingFileId(null);
    }
  }

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--flux-ink-primary)]">
            <Brain
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--flux-accent)' }}
              aria-hidden="true"
            />
            <span>AI_STUDY_BRAIN · Study Vault</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-mono tabular-nums text-[var(--flux-ink-muted)]">
              {files.length}/{maxFiles}
            </span>
            {user && (
              <button
                type="button"
                onClick={() => void fetchFiles()}
                disabled={loadingList}
                title="Refresh saved files"
                className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
          Upload full 300–600 page PDFs, Markdown, or notes into your private sharded vault—no Drive OAuth required. {LAYERS.study.displayName} ranks chunks with BM25 + semantic embeddings (RRF top 6) and cites [Book name, p. X].
        </p>

        {/* Optional Auto-search Study Brain Toggle */}
        {user && onToggleAutoSearchStudyBrain && (
          <div className="pt-2 border-t border-[var(--flux-border)]/70 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--flux-ink-primary)]">
                <Sparkles
                  className="w-3 h-3 shrink-0"
                  style={{ color: 'var(--flux-accent)' }}
                  aria-hidden="true"
                />
                <span>Auto-search Study Brain</span>
              </div>
              <p className="text-[10px] text-[var(--flux-ink-muted)] leading-snug">
                Off by default (opt-in). When OFF, only files you attach are searched.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoSearchStudyBrain}
              aria-label="Toggle Auto-search Study Brain"
              onClick={() => onToggleAutoSearchStudyBrain(!autoSearchStudyBrain)}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer flux-focus-ring ${
                autoSearchStudyBrain
                  ? 'bg-[var(--flux-accent)] border-[var(--flux-accent)]'
                  : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border-strong)]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                  autoSearchStudyBrain ? 'translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        )}

        {/* Strict "Answer only from my notes" Toggle (nex lane) */}
        {user && onToggleAnswerOnlyFromNotes && (
          <div className="pt-2 border-t border-[var(--flux-border)]/70 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--flux-ink-primary)]">
                <BookOpen
                  className="w-3 h-3 shrink-0"
                  style={{ color: 'var(--flux-accent)' }}
                  aria-hidden="true"
                />
                <span>Answer only from my notes</span>
              </div>
              <p className="text-[10px] text-[var(--flux-ink-muted)] leading-snug">
                When ON, if no chunk matches well, Flux replies &ldquo;I could not find this in your notes.&rdquo; instead of guessing.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={answerOnlyFromNotes}
              aria-label="Toggle Answer only from my notes"
              onClick={() => onToggleAnswerOnlyFromNotes(!answerOnlyFromNotes)}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer flux-focus-ring ${
                answerOnlyFromNotes
                  ? 'bg-[var(--flux-accent)] border-[var(--flux-accent)]'
                  : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border-strong)]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                  answerOnlyFromNotes ? 'translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        )}
      </div>

      {/* High-Capacity Browser PDF & Book Engine Quick-Attach (up to 150 MB, zero Firestore limit) */}
      {onUploadStudyPdf && (
        <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-accent-border)]/70 space-y-2.5">
          <input
            ref={quickQuestionInputRef}
            type="file"
            accept={QUESTION_PAPER_FILE_ACCEPT}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void onUploadStudyPdf(file, 'question');
            }}
            className="hidden"
            aria-label="Quick attach Question Paper, Photo, DOCX, or TXT"
          />
          <input
            ref={quickBookInputRef}
            type="file"
            accept={REFERENCE_BOOK_FILE_ACCEPT}
            multiple
            onChange={(e) => {
              const chosen = Array.from(e.target.files ?? []);
              e.target.value = '';
              void (async () => {
                for (const file of chosen) {
                  await onUploadStudyPdf(file, 'book');
                }
              })();
            }}
            className="hidden"
            aria-label="Quick attach Reference Book (PDF, DOCX, TXT, MD)"
          />

          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--flux-ink-primary)]">
              <BookOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--flux-accent)' }} aria-hidden="true" />
              <span>Large PDF &amp; Book Engine (150 MB)</span>
            </div>
            {(questionPaper || referenceBooks.length > 0) && (
              <span className="text-[10px] font-mono tabular-nums text-[var(--flux-accent-ink)]">
                {(questionPaper ? 1 : 0) + referenceBooks.length} active
              </span>
            )}
          </div>

          <p className="text-[11px] leading-snug text-[var(--flux-ink-muted)]">
            Index textbooks &amp; semester sheets locally in your browser (PDF, DOCX, TXT, MD, or Photos in Slot A) with instant [Book, p. X] citations.
          </p>

          {pdfIndexingError && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-rose-50 dark:bg-[#190a17] border border-rose-500/55 shadow-[0_0_18px_-6px_rgba(244,63,94,0.45)] text-[11px] text-rose-800 dark:text-rose-200 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-1.5 min-w-0">
                <AlertCircle className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="leading-snug break-words">{pdfIndexingError}</span>
              </div>
              {onClearPdfError && (
                <button
                  type="button"
                  onClick={onClearPdfError}
                  className="text-[10px] font-semibold text-rose-700 dark:text-rose-300 hover:underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}

          {pdfIndexingProgress && (
            <div className="px-2.5 py-1.5 rounded-lg bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] flex items-center justify-between gap-2 text-[11px] text-[var(--flux-accent-ink)]">
              <span className="inline-flex items-center gap-1.5 truncate">
                <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
                <span className="truncate">{pdfIndexingProgress.fileName}</span>
              </span>
              <span className="font-mono tabular-nums text-[10px] shrink-0">
                Indexed {pdfIndexingProgress.indexedPages} / {pdfIndexingProgress.totalPages} pages
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={Boolean(pdfIndexingProgress)}
              onClick={() => quickQuestionInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/75 text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <FileText className="w-3 h-3 text-amber-500 shrink-0" aria-hidden="true" />
              <span>{questionPaper ? 'Replace Question Paper' : 'Slot A: Question Paper'}</span>
            </button>
            <button
              type="button"
              disabled={Boolean(pdfIndexingProgress)}
              onClick={() => quickBookInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
            >
              <BookOpen className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>{referenceBooks.length > 0 ? '+ Add Reference Book' : 'Slot B: Reference Book'}</span>
            </button>
            {onSolveFromBook && (questionPaper || referenceBooks.length > 0) && !pdfIndexingProgress && (
              <button
                type="button"
                onClick={onSolveFromBook}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity cursor-pointer"
              >
                <Sparkles className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>Solve from Book</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Sign-in guard */}
      {!user ? (
        <div className="p-4 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-center space-y-3">
          <p className="text-xs text-[var(--flux-ink-secondary)]">
            Sign in with Google or continue as a Guest to upload PDFs and save notes to your personal AI_STUDY_BRAIN vault.
          </p>
          <button
            type="button"
            onClick={onRequireSignIn}
            className="w-full px-4 py-2 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
          >
            Sign in to open Study Brain
          </button>
        </div>
      ) : (
        <>
          {/* Alerts */}
          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {statusMessage && !error && (
            <div
              role="status"
              className="px-3 py-2 rounded-xl bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] text-[11px] text-[var(--flux-accent-ink)]"
            >
              {statusMessage}
            </div>
          )}

          {/* Upload File Dropzone */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={uploadSubjectTag}
                onChange={(e) => setUploadSubjectTag(e.target.value)}
                maxLength={60}
                placeholder="Optional subject tag for upload (e.g., Physics, CSE-1102)"
                className="flex-1 px-2.5 py-1.5 rounded-xl text-xs bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
              />
            </div>

            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`rounded-xl border border-dashed p-3.5 text-center transition-colors ${
                isDragging
                  ? 'border-[var(--flux-accent)] bg-[var(--flux-accent-tint)]'
                  : 'border-[var(--flux-border-strong)] bg-[var(--flux-surface-solid)]/80 hover:border-[var(--flux-accent-border)]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                onChange={handleFileInputChange}
                className="hidden"
                aria-label="Upload study file"
              />
              <div className="flex flex-col items-center gap-2">
                {uploading ? (
                  <Loader2
                    className="w-5 h-5 animate-spin"
                    style={{ color: 'var(--flux-accent)' }}
                    aria-hidden="true"
                  />
                ) : (
                  <Upload
                    className="w-5 h-5 text-[var(--flux-ink-muted)]"
                    aria-hidden="true"
                  />
                )}
                <div className="space-y-0.5">
                  <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
                    {uploading
                      ? (uploadProgress ?? 'Extracting text & saving…')
                      : 'Drop a study file or browse'}
                  </p>
                  <p className="text-[10px] text-[var(--flux-ink-muted)]">
                    .pdf, .docx, .txt, .md, .csv, .json · Max 50 MB · Full books up to 2M chars
                  </p>
                </div>
                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Upload File</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowQuickNote((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-accent-border)] transition-colors flux-focus-ring cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Quick Note</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* + Quick Note Form */}
          {showQuickNote && (
            <form
              onSubmit={(e) => void handleSaveQuickNote(e)}
              className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-accent-border)] space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                  New Quick Note
                </h3>
                <button
                  type="button"
                  onClick={() => setShowQuickNote(false)}
                  className="text-[11px] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              <input
                type="text"
                required
                maxLength={160}
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Note title (e.g., Dijkstra & Bellman-Ford Summary)"
                className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
              />

              <input
                type="text"
                maxLength={60}
                value={noteSubjectTag}
                onChange={(e) => setNoteSubjectTag(e.target.value)}
                placeholder="Subject tag (optional, e.g., CSE-1102, Physics)"
                className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
              />

              <textarea
                required
                rows={5}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Paste lecture notes, formulas, definitions, or syllabus topics…"
                className="w-full px-2.5 py-2 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)] resize-y"
              />

              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[var(--flux-ink-muted)] tabular-nums">
                  {noteContent.length.toLocaleString()} / {MAX_STORED_CHARS.toLocaleString()} chars
                </span>
                <button
                  type="submit"
                  disabled={savingNote || !noteTitle.trim() || !noteContent.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45"
                >
                  {savingNote && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span>Save Note</span>
                </button>
              </div>
            </form>
          )}

          {/* Saved AI_STUDY_BRAIN Files List */}
          <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                Saved AI_STUDY_BRAIN Files ({files.length})
              </span>
              <span className="text-[10px] text-[var(--flux-ink-muted)]">
                BM25 + Semantic RRF
              </span>
            </div>

            {loadingList && files.length === 0 ? (
              <div className="p-3 space-y-2" aria-busy="true">
                <div className="h-14 rounded-lg bg-[var(--flux-surface-muted)] animate-pulse" />
                <div className="h-14 rounded-lg bg-[var(--flux-surface-muted)] animate-pulse" />
              </div>
            ) : files.length === 0 ? (
              <div className="p-4 text-center space-y-1">
                <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
                  Your Study Brain vault is empty
                </p>
                <p className="text-[11px] text-[var(--flux-ink-muted)]">
                  Upload a lecture PDF, textbook, Markdown, or text file above—or click + Quick Note to save your first study note.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[var(--flux-border)]/70">
                {files.map((file) => {
                  const label = file.title.slice(0, 80);
                  const isAttached = attachments.some(
                    (att) =>
                      att.type === 'study_brain' &&
                      (att.studyBrainFileId === file.id || att.label === label)
                  );
                  const atLimit = attachments.length >= maxAttachments && !isAttached;
                  const isPreviewExpanded = expandedPreviewId === file.id;
                  const isOutlineExpanded = expandedOutlineId === file.id;
                  const isBusy = busyFileId === file.id;
                  const isDeleting = deletingFileId === file.id;
                  const isSearching = searchingFileId === file.id;
                  const cachedFull = fullContentCache[file.id];
                  const searchQuery = searchQueries[file.id] ?? '';
                  const searchHits = searchHitsByFile[file.id];
                  const searchRan = Boolean(searchRanForFile[file.id]);
                  const jumpedChunk = jumpedChunkByFile[file.id] ?? null;

                  return (
                    <div key={file.id} className="p-3 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <FileText
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--flux-accent)' }}
                              aria-hidden="true"
                            />
                            <h4 className="text-xs font-semibold text-[var(--flux-ink-primary)] truncate">
                              {file.title}
                            </h4>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--flux-ink-muted)]">
                            {file.subjectTag && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] text-[var(--flux-accent-ink)] font-medium">
                                {file.subjectTag}
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 rounded bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] uppercase font-mono">
                              {file.fileType}
                            </span>
                            {file.pageCount > 0 && (
                              <span className="tabular-nums">
                                {file.pageCount} {file.pageCount === 1 ? 'page' : 'pages'}
                              </span>
                            )}
                            {file.chunkCount > 0 && (
                              <span className="tabular-nums">
                                {file.chunkCount} {file.chunkCount === 1 ? 'chunk' : 'chunks'}
                              </span>
                            )}
                            <span className="tabular-nums">{formatCharLength(file.charCount)}</span>
                            {file.truncated && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                                2M cap
                              </span>
                            )}
                            {file.updatedAt && (
                              <span className="tabular-nums">{formatDateShort(file.updatedAt)}</span>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleDeleteFile(file)}
                          disabled={isDeleting}
                          aria-label={`Delete ${file.title}`}
                          title="Delete file"
                          className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors shrink-0 cursor-pointer disabled:opacity-45"
                        >
                          {isDeleting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>

                      {/* Action Buttons */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleAttachFile(file)}
                          disabled={isBusy || atLimit}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                          ) : justAttachedId === file.id || isAttached ? (
                            <Check className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <Paperclip className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>
                            {isAttached
                              ? 'Attached'
                              : atLimit
                                ? `Max ${maxAttachments}`
                                : 'Attach to chat'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleStudyInNexCore(file)}
                          disabled={isBusy}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-accent-border)] transition-colors flux-focus-ring cursor-pointer disabled:opacity-45"
                        >
                          <BookOpen className="w-3 h-3" aria-hidden="true" />
                          <span>Study</span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedOutlineId((prev) => (prev === file.id ? null : file.id))
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                        >
                          <ListTree className="w-3 h-3" aria-hidden="true" />
                          <span>
                            View Outline
                            {file.tocOutline.length > 0 ? ` (${file.tocOutline.length})` : ''}
                          </span>
                          {isOutlineExpanded ? (
                            <ChevronUp className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="w-3 h-3" aria-hidden="true" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleTogglePreview(file)}
                          className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                        >
                          <span>Preview</span>
                          {isPreviewExpanded ? (
                            <ChevronUp className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="w-3 h-3" aria-hidden="true" />
                          )}
                        </button>
                      </div>

                      {/* Quick "Search inside file" Input */}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void runInFileSearch(file, searchQuery);
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <div className="relative flex-1 min-w-0">
                          <Search
                            className="w-3 h-3 text-[var(--flux-ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) =>
                              setSearchQueries((prev) => ({
                                ...prev,
                                [file.id]: e.target.value,
                              }))
                            }
                            placeholder="Search inside file (e.g. Week 9, page 133, topic…)"
                            aria-label={`Search inside ${file.title}`}
                            className="w-full pl-7 pr-6 py-1 rounded-lg text-[11px] bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                          />
                          {searchQuery && (
                            <button
                              type="button"
                              aria-label="Clear file search"
                              onClick={() => {
                                setSearchQueries((prev) => ({ ...prev, [file.id]: '' }));
                                setSearchHitsByFile((prev) => {
                                  const next = { ...prev };
                                  delete next[file.id];
                                  return next;
                                });
                                setSearchRanForFile((prev) => ({ ...prev, [file.id]: false }));
                              }}
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
                            >
                              <X className="w-3 h-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <button
                          type="submit"
                          disabled={isSearching || !searchQuery.trim()}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer disabled:opacity-45 shrink-0"
                        >
                          {isSearching ? (
                            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                          ) : (
                            'Find'
                          )}
                        </button>
                      </form>

                      {/* In-File Search Matches */}
                      {searchRan && (
                        <div className="rounded-lg bg-[var(--flux-surface-muted)]/50 border border-[var(--flux-border)]/80 p-2 space-y-1.5">
                          {searchHits && searchHits.length > 0 ? (
                            <>
                              <div className="flex items-center justify-between text-[10px] text-[var(--flux-ink-muted)]">
                                <span>
                                  {searchHits.length} matching{' '}
                                  {searchHits.length === 1 ? 'section' : 'sections'} (click to jump)
                                </span>
                              </div>
                              <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
                                {searchHits.map((hit) => (
                                  <button
                                    key={`${hit.fileId}_${hit.chunk.index}`}
                                    type="button"
                                    onClick={() => handleJumpToChunk(file.id, hit.chunk)}
                                    className="w-full text-left p-1.5 rounded-md bg-[var(--flux-surface-solid)]/80 hover:bg-[var(--flux-accent-tint)] border border-[var(--flux-border)]/60 hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer space-y-0.5"
                                  >
                                    <div className="flex items-center gap-1.5 text-[10px]">
                                      <span className="font-mono font-semibold text-[var(--flux-accent-ink)] shrink-0">
                                        {formatPageRange(
                                          hit.chunk.pageNumber || hit.chunk.pageStart,
                                          hit.chunk.pageEnd
                                        )}
                                      </span>
                                      {(hit.chunk.chapterHeading || hit.chunk.heading) && (
                                        <span className="text-[var(--flux-ink-primary)] font-medium truncate">
                                          · {hit.chunk.chapterHeading || hit.chunk.heading}
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[10px] leading-snug text-[var(--flux-ink-secondary)] line-clamp-2">
                                      {hit.snippet}
                                    </p>
                                  </button>
                                ))}
                              </div>
                            </>
                          ) : (
                            <p className="text-[11px] text-[var(--flux-ink-muted)]">
                              No matching pages found for &ldquo;{searchQuery.trim()}&rdquo;.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Collapsible View Outline Panel */}
                      {isOutlineExpanded && (
                        <div className="p-2.5 rounded-lg bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)]/70 space-y-1.5">
                          <div className="flex items-center justify-between text-[10px] font-medium text-[var(--flux-ink-secondary)]">
                            <span>Detected Outline ({file.tocOutline.length})</span>
                            {file.tocOutline.length > 0 && (
                              <span className="text-[var(--flux-ink-muted)]">
                                Click heading to jump
                              </span>
                            )}
                          </div>
                          {file.tocOutline.length > 0 ? (
                            <ul className="max-h-44 overflow-y-auto space-y-0.5 pr-1">
                              {file.tocOutline.map((entry, idx) => (
                                <li key={`${file.id}_toc_${idx}`}>
                                  <button
                                    type="button"
                                    onClick={() => void handleJumpToOutlineEntry(file, entry)}
                                    className="w-full text-left px-1.5 py-1 rounded text-[11px] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-solid)] transition-colors cursor-pointer truncate"
                                    title={entry}
                                  >
                                    {entry}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-[11px] text-[var(--flux-ink-muted)]">
                              No chapter or section headings were detected in this file.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Expandable Preview / Jumped Page Pane */}
                      {isPreviewExpanded && (
                        <div className="p-2.5 rounded-lg bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)]/70 space-y-1.5">
                          {jumpedChunk && (
                            <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--flux-border)]/60 text-[10px]">
                              <span className="font-mono font-semibold text-[var(--flux-accent-ink)] truncate">
                                Jumped to{' '}
                                {formatPageRange(
                                  jumpedChunk.pageNumber || jumpedChunk.pageStart,
                                  jumpedChunk.pageEnd
                                )}
                                {jumpedChunk.chapterHeading || jumpedChunk.heading
                                  ? ` · ${jumpedChunk.chapterHeading || jumpedChunk.heading}`
                                  : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setJumpedChunkByFile((prev) => ({ ...prev, [file.id]: null }))
                                }
                                className="text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] shrink-0 cursor-pointer"
                              >
                                Back to start
                              </button>
                            </div>
                          )}
                          <div className="text-[11px] leading-relaxed text-[var(--flux-ink-secondary)] max-h-48 overflow-y-auto whitespace-pre-wrap break-words">
                            {jumpedChunk
                              ? jumpedChunk.text
                              : cachedFull
                                ? `${cachedFull.content.slice(0, 3000)}${cachedFull.content.length > 3000 ? '\n…' : ''}`
                                : file.preview || 'Loading preview…'}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
