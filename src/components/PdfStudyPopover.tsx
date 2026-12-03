import { useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Eye,
  FileText,
  Loader2,
  Plus,
  Presentation,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_SCANNED_RENDER_PAGES,
  MAX_VISION_EXTRACT_PAGES,
  QUESTION_PAPER_FILE_ACCEPT,
  REFERENCE_BOOK_FILE_ACCEPT,
  SCANNED_RENDER_DEFAULT_QUALITY,
  SCANNED_RENDER_DEFAULT_SCALE,
  clampPdfPageRange,
  formatBytesCompact,
  getDefaultQuestionPageRange,
  getPageNumbersInRange,
  getReferenceSourceKind,
  isPdfLikelyScanned,
  renderPdfPagesToJpeg,
  type IndexedPdfDocument,
  type IndexedStudyUploadResult,
  type PdfIndexingProgress,
  type PdfPageRange,
  type PdfStudySlot,
  type ReferenceSourceKind,
} from '../lib/pdfStudyEngine';
import type { ChatImageAttachment } from '../lib/chatApi';

interface PdfStudyPopoverProps {
  open: boolean;
  onClose: () => void;
  questionPaper: IndexedPdfDocument | null;
  questionPageRange?: PdfPageRange;
  onChangeQuestionPageRange?: (range: PdfPageRange) => void;
  referenceBooks: readonly IndexedPdfDocument[];
  indexingProgress: PdfIndexingProgress | null;
  indexingError: string | null;
  onClearError: () => void;
  onUploadPdf: (
    file: File,
    slot: PdfStudySlot,
    sourceKind?: ReferenceSourceKind
  ) => Promise<IndexedStudyUploadResult | null | void>;
  onRemoveQuestionPaper: () => void;
  onRemoveReferenceBook: (bookId: string) => void;
  onToggleReferenceSourceKind?: (bookId: string, nextKind: ReferenceSourceKind) => void;
  onAttachRenderedImages: (images: ChatImageAttachment[]) => void;
  onSolveFromBook: () => void;
  isStreaming: boolean;
}

export function PdfStudyPopover({
  open,
  onClose,
  questionPaper,
  questionPageRange,
  onChangeQuestionPageRange,
  referenceBooks,
  indexingProgress,
  indexingError,
  onClearError,
  onUploadPdf,
  onRemoveQuestionPaper,
  onRemoveReferenceBook,
  onToggleReferenceSourceKind,
  onAttachRenderedImages,
  onSolveFromBook,
  isStreaming,
}: PdfStudyPopoverProps) {
  const questionInputRef = useRef<HTMLInputElement | null>(null);
  const bookInputRef = useRef<HTMLInputElement | null>(null);
  const slidesInputRef = useRef<HTMLInputElement | null>(null);
  const [renderingDocId, setRenderingDocId] = useState<string | null>(null);
  const [renderNotice, setRenderNotice] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [customPageSpecByDoc, setCustomPageSpecByDoc] = useState<Record<string, string>>({});

  function handleSpotlightMove(e: React.MouseEvent<HTMLElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
  }

  if (!open) {
    return null;
  }

  const isIndexing = indexingProgress !== null;
  const indexingPercent =
    indexingProgress && indexingProgress.totalPages > 0
      ? Math.min(100, Math.round((indexingProgress.indexedPages / indexingProgress.totalPages) * 100))
      : 0;

  async function handleQuestionFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    onClearError();
    setRenderError(null);
    setRenderNotice(null);
    const result = await onUploadPdf(file, 'question');
    if (result && result.kind === 'image') {
      setRenderNotice(
        `Attached "${result.image.name}" to the Vision pipeline — ready to solve.`
      );
    }
  }

  async function handleReferenceFilesChange(
    event: ChangeEvent<HTMLInputElement>,
    sourceKind: ReferenceSourceKind
  ) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    onClearError();
    setRenderError(null);
    setRenderNotice(null);
    for (const file of files) {
      await onUploadPdf(file, 'book', sourceKind);
    }
  }

  function parsePageSpec(spec: string, fallbackPages: number[], maxPage: number): number[] {
    const trimmed = spec.trim();
    if (!trimmed) {
      return fallbackPages.slice(0, MAX_SCANNED_RENDER_PAGES);
    }
    const pages: number[] = [];
    for (const part of trimmed.split(',')) {
      const token = part.trim();
      if (!token) continue;
      if (token.includes('-')) {
        const [startRaw, endRaw] = token.split('-').map((s) => Number(s.trim()));
        if (Number.isFinite(startRaw) && Number.isFinite(endRaw)) {
          const start = Math.max(1, Math.min(startRaw, endRaw));
          const end = Math.min(maxPage, Math.max(startRaw, endRaw));
          for (let p = start; p <= end && pages.length < MAX_SCANNED_RENDER_PAGES; p++) {
            pages.push(p);
          }
        }
      } else {
        const num = Number(token);
        if (Number.isFinite(num) && num >= 1 && num <= maxPage) {
          pages.push(Math.floor(num));
        }
      }
      if (pages.length >= MAX_SCANNED_RENDER_PAGES) break;
    }
    return pages.length > 0 ? pages.slice(0, MAX_SCANNED_RENDER_PAGES) : fallbackPages.slice(0, MAX_SCANNED_RENDER_PAGES);
  }

  const effectiveQuestionRange: PdfPageRange | null = questionPaper
    ? clampPdfPageRange(
        questionPageRange ?? getDefaultQuestionPageRange(questionPaper),
        questionPaper.totalPages
      )
    : null;
  const questionPaperIsScanned = questionPaper ? isPdfLikelyScanned(questionPaper) : false;

  function updateQuestionRange(nextStart: number, nextEnd: number) {
    if (!questionPaper || !onChangeQuestionPageRange) return;
    const safeStart = Math.max(1, Math.min(questionPaper.totalPages, Math.floor(nextStart || 1)));
    let safeEnd = Math.max(safeStart, Math.min(questionPaper.totalPages, Math.floor(nextEnd || safeStart)));
    // Keep scanned page batches cleanly within 3 pages per Vision scan
    if (questionPaperIsScanned && safeEnd - safeStart + 1 > MAX_VISION_EXTRACT_PAGES) {
      safeEnd = Math.min(questionPaper.totalPages, safeStart + MAX_VISION_EXTRACT_PAGES - 1);
    }
    onChangeQuestionPageRange({ startPage: safeStart, endPage: safeEnd });
  }

  async function handleRenderScannedPages(doc: IndexedPdfDocument, useQuestionRange = false) {
    setRenderingDocId(doc.id);
    setRenderError(null);
    setRenderNotice(null);
    try {
      let targetPages: number[];
      if (useQuestionRange && effectiveQuestionRange) {
        targetPages = getPageNumbersInRange(
          effectiveQuestionRange,
          doc.totalPages,
          MAX_VISION_EXTRACT_PAGES
        );
      } else {
        const defaultPages =
          doc.scannedPages.length > 0
            ? doc.scannedPages.slice(0, MAX_SCANNED_RENDER_PAGES)
            : [1];
        const spec = customPageSpecByDoc[doc.id] ?? '';
        targetPages = parsePageSpec(spec, defaultPages, doc.totalPages);
      }
      const rendered = await renderPdfPagesToJpeg(doc.id, targetPages, {
        maxPages: useQuestionRange ? MAX_VISION_EXTRACT_PAGES : MAX_SCANNED_RENDER_PAGES,
        scale: SCANNED_RENDER_DEFAULT_SCALE,
        jpegQuality: SCANNED_RENDER_DEFAULT_QUALITY,
        labelPrefix: doc.title.slice(0, 28),
      });
      if (rendered.length === 0) {
        setRenderError('No pages could be rendered from this PDF.');
        return;
      }
      onAttachRenderedImages(rendered);
      setRenderNotice(
        `Attached ${rendered.length} full-page image${rendered.length === 1 ? '' : 's'} (p. ${targetPages.join(', ')}) at 1.85× for Vision.`
      );
    } catch (err) {
      setRenderError(
        err instanceof Error ? err.message : 'Could not render scanned PDF pages.'
      );
    } finally {
      setRenderingDocId(null);
    }
  }

  const hasBothSlots = Boolean(questionPaper && referenceBooks.length > 0);
  const hasBookDoc = referenceBooks.some((d) => getReferenceSourceKind(d) === 'book');
  const hasSlidesDoc = referenceBooks.some((d) => getReferenceSourceKind(d) === 'slides');
  const hasBookAndSlides = hasBookDoc && hasSlidesDoc;
  const canSolve = Boolean(questionPaper || referenceBooks.length > 0) && !isIndexing && !isStreaming;

  return (
    <div
      role="dialog"
      aria-label="PDF & Book Study Engine"
      className="absolute bottom-full left-0 mb-2.5 w-[min(440px,calc(100vw-2rem))] rounded-2xl flux-popover-solid border border-[var(--flux-border-strong)] shadow-2xl p-3.5 z-50 space-y-3"
    >
      {/* Hidden file inputs */}
      <input
        ref={questionInputRef}
        type="file"
        accept={QUESTION_PAPER_FILE_ACCEPT}
        onChange={(e) => void handleQuestionFileChange(e)}
        className="hidden"
        aria-label="Attach Question Paper, Photo, DOCX, or TXT file"
      />
      <input
        ref={bookInputRef}
        type="file"
        accept={REFERENCE_BOOK_FILE_ACCEPT}
        multiple
        onChange={(e) => void handleReferenceFilesChange(e, 'book')}
        className="hidden"
        aria-label="Attach Reference Textbook (PDF, DOCX, TXT, MD)"
      />
      <input
        ref={slidesInputRef}
        type="file"
        accept={REFERENCE_BOOK_FILE_ACCEPT}
        multiple
        onChange={(e) => void handleReferenceFilesChange(e, 'slides')}
        className="hidden"
        aria-label="Attach Lecture Slides or Class Notes (PDF, DOCX, TXT, MD)"
      />

      {/* Popover Header */}
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-[var(--flux-border)]">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <BookOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--flux-accent)' }} aria-hidden="true" />
            <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)] tracking-tight">
              PDF &amp; Book Study Engine
            </h3>
          </div>
          <p className="text-[11px] text-[var(--flux-ink-muted)] mt-0.5 leading-snug">
            Hybrid Semantic search · Attach Textbooks &amp; Lecture Slides · [Book, p. X] + [Slides, p. Y]
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close PDF study panel"
          className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Live Page-Indexing Progress Bar */}
      {indexingProgress && (
        <div className="p-2.5 rounded-xl bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--flux-accent-ink)] truncate">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
              <span className="truncate">{indexingProgress.fileName}</span>
            </span>
            <span className="font-mono tabular-nums text-[10px] font-semibold text-[var(--flux-accent-ink)] shrink-0">
              Indexed {indexingProgress.indexedPages} / {indexingProgress.totalPages} pages
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-150"
              style={{
                width: `${indexingPercent}%`,
                backgroundColor: 'var(--flux-accent)',
              }}
            />
          </div>
        </div>
      )}

      {/* Crisp Cyber Neon Diagnostic Error Banner */}
      {(indexingError || renderError) && (
        <div
          role="alert"
          className="p-2.5 rounded-xl bg-rose-50 dark:bg-[#190a17] border border-rose-500/55 shadow-[0_0_20px_-6px_rgba(244,63,94,0.45)] text-[11px] text-rose-800 dark:text-rose-200 flex items-start justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-300">
                Could not load file
              </p>
              <p className="leading-snug break-words">{indexingError ?? renderError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              onClearError();
              setRenderError(null);
            }}
            className="text-[10px] font-semibold text-rose-700 dark:text-rose-300 hover:underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {renderNotice && (
        <div
          role="status"
          className="px-2.5 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5"
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{renderNotice}</span>
        </div>
      )}

      {/* SLOT A: Question Paper / Assignment Attachment */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--flux-ink-primary)] flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden="true" />
            <span>Slot A · Question Paper / Attachment</span>
          </span>
          {questionPaper && (
            <button
              type="button"
              disabled={isIndexing}
              onClick={() => questionInputRef.current?.click()}
              className="text-[10px] font-medium text-[var(--flux-accent-ink)] hover:underline cursor-pointer disabled:opacity-45"
            >
              Replace
            </button>
          )}
        </div>

        {questionPaper ? (
          <div
            onMouseMove={handleSpotlightMove}
            className="flux-spotlight-card p-2.5 rounded-xl bg-[var(--flux-surface-muted)]/85 border border-[var(--flux-border)] space-y-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--flux-ink-primary)] truncate" title={questionPaper.fileName}>
                  {questionPaper.title}
                </p>
                <p className="text-[10px] font-mono tabular-nums text-[var(--flux-ink-muted)] mt-0.5">
                  Indexed {questionPaper.totalPages} / {questionPaper.totalPages} pages · {formatBytesCompact(questionPaper.sizeBytes)}
                  {questionPaper.scannedPages.length > 0
                    ? ` · ${questionPaper.scannedPages.length} scanned`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={onRemoveQuestionPaper}
                aria-label="Remove Question Paper PDF"
                className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Compact Cyber Neon Page Range Selector for Slot A Question Paper */}
            {effectiveQuestionRange && (
              <div className="pt-1.5 border-t border-[var(--flux-border)] space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-[var(--flux-ink-secondary)]">
                    <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-cyan-600 dark:text-cyan-300">
                      Pages
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={questionPaper.totalPages}
                      value={effectiveQuestionRange.startPage}
                      disabled={questionPaper.totalPages <= 1 || !onChangeQuestionPageRange}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value, 10);
                        if (!Number.isNaN(val)) {
                          updateQuestionRange(val, Math.max(val, effectiveQuestionRange.endPage));
                        }
                      }}
                      aria-label="Question paper start page"
                      className="w-11 px-1.5 py-0.5 rounded-md text-center text-[11px] font-mono tabular-nums bg-[var(--flux-surface)] border border-cyan-500/40 text-[var(--flux-ink-primary)] focus:outline-none focus:border-cyan-400 disabled:opacity-55"
                    />
                    <span className="text-[10px] text-[var(--flux-ink-muted)]">to</span>
                    <input
                      type="number"
                      min={effectiveQuestionRange.startPage}
                      max={questionPaper.totalPages}
                      value={effectiveQuestionRange.endPage}
                      disabled={questionPaper.totalPages <= 1 || !onChangeQuestionPageRange}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value, 10);
                        if (!Number.isNaN(val)) {
                          updateQuestionRange(effectiveQuestionRange.startPage, val);
                        }
                      }}
                      aria-label="Question paper end page"
                      className="w-11 px-1.5 py-0.5 rounded-md text-center text-[11px] font-mono tabular-nums bg-[var(--flux-surface)] border border-cyan-500/40 text-[var(--flux-ink-primary)] focus:outline-none focus:border-cyan-400 disabled:opacity-55"
                    />
                    <span className="text-[10px] text-[var(--flux-ink-muted)]">
                      / {questionPaper.totalPages}
                    </span>
                  </div>

                  {questionPaperIsScanned && (
                    <button
                      type="button"
                      disabled={renderingDocId !== null}
                      onClick={() => void handleRenderScannedPages(questionPaper, true)}
                      title="Preview & attach uncropped 1.85× full-page JPEG scans of the selected page range"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/35 hover:bg-amber-500/25 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {renderingDocId === questionPaper.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Eye className="w-3 h-3" />
                      )}
                      <span>Render p.{effectiveQuestionRange.startPage}–{effectiveQuestionRange.endPage}</span>
                    </button>
                  )}
                </div>

                {questionPaperIsScanned && (
                  <p className="text-[10px] text-[var(--flux-ink-muted)] leading-snug">
                    Scanned PDF detected · Auto-renders full uncropped pages (1.85×) · Solve 1–2 pages at a time (max {MAX_VISION_EXTRACT_PAGES}).
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            disabled={isIndexing}
            onMouseMove={handleSpotlightMove}
            onClick={() => questionInputRef.current?.click()}
            className="flux-spotlight-card w-full px-3 py-2.5 rounded-xl border border-dashed border-[var(--flux-border-strong)] bg-[var(--flux-surface-muted)]/55 hover:border-[var(--flux-accent-border)] hover:bg-[var(--flux-accent-tint)]/35 flex items-center justify-center gap-2 text-xs font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Attach Question Paper · PDF, Photo, DOCX, TXT</span>
          </button>
        )}
      </div>

      {/* SLOT B: Reference Books & Lecture Slides (Multi-Source Fusion up to 150 MB each) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--flux-ink-primary)] flex items-center gap-1.5 min-w-0">
            <BookOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--flux-accent)' }} aria-hidden="true" />
            <span className="truncate">Slot B · Books &amp; Lecture Slides</span>
          </span>
          <div className="inline-flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={isIndexing}
              onClick={() => bookInputRef.current?.click()}
              title="Attach Textbook PDF/DOCX/TXT (cited as [Book, p. XX])"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border border-[var(--flux-accent-border)] hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-45"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>Book</span>
            </button>
            <button
              type="button"
              disabled={isIndexing}
              onClick={() => slidesInputRef.current?.click()}
              title="Attach Lecture Slides or Class Notes (cited as [Slides, p. YY])"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/35 hover:bg-violet-500/25 transition-colors cursor-pointer disabled:opacity-45"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span>Slides</span>
            </button>
          </div>
        </div>

        {referenceBooks.length > 0 ? (
          <div className="space-y-1.5 max-h-[180px] overflow-y-auto pr-0.5">
            {referenceBooks.map((book) => {
              const sourceKind = getReferenceSourceKind(book);
              const isSlides = sourceKind === 'slides';
              return (
                <div
                  key={book.id}
                  onMouseMove={handleSpotlightMove}
                  className="flux-spotlight-card p-2.5 rounded-xl bg-[var(--flux-surface-muted)]/85 border border-[var(--flux-border)] space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {onToggleReferenceSourceKind ? (
                          <button
                            type="button"
                            onClick={() =>
                              onToggleReferenceSourceKind(
                                book.id,
                                isSlides ? 'book' : 'slides'
                              )
                            }
                            title={`Tagged as ${isSlides ? 'Lecture Slides ([Slides, p. YY])' : 'Textbook ([Book, p. XX])'} — click to switch`}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 transition-colors cursor-pointer ${
                              isSlides
                                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35 hover:bg-violet-500/25'
                                : 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border-[var(--flux-accent-border)] hover:opacity-90'
                            }`}
                          >
                            {isSlides ? (
                              <Presentation className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <BookOpen className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>{isSlides ? 'Slides' : 'Book'}</span>
                          </button>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold border shrink-0 ${
                              isSlides
                                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35'
                                : 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border-[var(--flux-accent-border)]'
                            }`}
                          >
                            {isSlides ? 'Slides' : 'Book'}
                          </span>
                        )}
                        <p
                          className="text-xs font-medium text-[var(--flux-ink-primary)] truncate"
                          title={book.fileName}
                        >
                          {book.title}
                        </p>
                      </div>
                      <p className="text-[10px] font-mono tabular-nums text-[var(--flux-ink-muted)] mt-0.5">
                        Indexed {book.totalPages} / {book.totalPages}{' '}
                        {isSlides ? 'slides' : 'pages'} · {formatBytesCompact(book.sizeBytes)}
                        {book.scannedPages.length > 0
                          ? ` · ${book.scannedPages.length} scanned`
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveReferenceBook(book.id)}
                      aria-label={`Remove ${book.title}`}
                      className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {book.scannedPages.length > 0 && (
                    <div className="pt-1 border-t border-[var(--flux-border)] flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        value={customPageSpecByDoc[book.id] ?? ''}
                        onChange={(e) =>
                          setCustomPageSpecByDoc((prev) => ({
                            ...prev,
                            [book.id]: e.target.value,
                          }))
                        }
                        placeholder={`Pages (e.g. ${book.scannedPages.slice(0, 2).join(',')})`}
                        aria-label={`Scanned pages of ${book.title} to render`}
                        className="flex-1 min-w-[110px] px-2 py-1 rounded-lg text-[10px] font-mono bg-[var(--flux-surface)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                      />
                      <button
                        type="button"
                        disabled={renderingDocId !== null}
                        onClick={() => void handleRenderScannedPages(book)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/35 hover:bg-amber-500/25 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {renderingDocId === book.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Eye className="w-3 h-3" />
                        )}
                        <span>Render for Vision</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={isIndexing}
              onMouseMove={handleSpotlightMove}
              onClick={() => bookInputRef.current?.click()}
              className="flux-spotlight-card px-2.5 py-2.5 rounded-xl border border-dashed border-[var(--flux-border-strong)] bg-[var(--flux-surface-muted)]/55 hover:border-[var(--flux-accent-border)] hover:bg-[var(--flux-accent-tint)]/35 flex items-center justify-center gap-1.5 text-[11px] font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] cursor-pointer disabled:opacity-50"
            >
              <BookOpen className="w-3.5 h-3.5 shrink-0 text-[var(--flux-accent)]" aria-hidden="true" />
              <span>Attach Textbook</span>
            </button>
            <button
              type="button"
              disabled={isIndexing}
              onMouseMove={handleSpotlightMove}
              onClick={() => slidesInputRef.current?.click()}
              className="flux-spotlight-card px-2.5 py-2.5 rounded-xl border border-dashed border-[var(--flux-border-strong)] bg-[var(--flux-surface-muted)]/55 hover:border-violet-500/45 hover:bg-violet-500/10 flex items-center justify-center gap-1.5 text-[11px] font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] cursor-pointer disabled:opacity-50"
            >
              <Presentation className="w-3.5 h-3.5 shrink-0 text-violet-500 dark:text-violet-400" aria-hidden="true" />
              <span>Lecture Slides</span>
            </button>
          </div>
        )}
      </div>

      {/* Primary Action Footer */}
      <div className="pt-2 border-t border-[var(--flux-border)] flex items-center justify-between gap-2">
        <p className="text-[10px] text-[var(--flux-ink-muted)] leading-snug">
          {hasBothSlots && hasBookAndSlides
            ? 'Fuses Textbook [Book, p. X] proofs + Lecture Slides [Slides, p. Y] hints per Q.'
            : hasBothSlots
              ? 'Hybrid Semantic matching aligns top excerpts per question (~22K cap).'
              : hasBookAndSlides
                ? 'Fuses matching [Book, p. X] & [Slides, p. Y] excerpts automatically.'
                : 'Hybrid Semantic retrieval auto-packs matching pages with exact citations.'}
        </p>
        <button
          type="button"
          disabled={!canSolve}
          onClick={() => {
            onClose();
            onSolveFromBook();
          }}
          className="flux-tactile inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 flux-focus-ring cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            {hasBothSlots
              ? hasBookAndSlides
                ? 'Fuse & Solve'
                : 'Align & Solve'
              : hasBookAndSlides
                ? 'Fuse Book + Slides'
                : 'Solve from Source'}
          </span>
        </button>
      </div>
    </div>
  );
}
