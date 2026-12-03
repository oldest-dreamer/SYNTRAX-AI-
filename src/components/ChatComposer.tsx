import {
  memo,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Brain,
  Camera,
  Check,
  ChevronDown,
  Clock,
  Code2,
  FileText,
  Film,
  Globe,
  GraduationCap,
  ImagePlus,
  Languages,
  Loader2,
  Lock,
  Plus,
  Presentation,
  Send,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  X,
  Youtube,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AUTO_MODE,
  LAYERS,
  getModeDisplayName,
  type PreferredLanguageOption,
  type WorkspaceModeId,
} from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import {
  looksLikeFullCpStatement,
  looksLikeLiveWebQuery,
  parseYouTubeUrl,
  type AnswerStyle,
  type ChatContextAttachment,
  type ChatImageAttachment,
  type ChatVideoAttachment,
  type ChatVideoMimeType,
  type ChatYouTubeAttachment,
} from '../lib/chatApi';
import {
  MAX_VISION_EXTRACT_PAGES,
  clampPdfPageRange,
  getDefaultQuestionPageRange,
  getReferenceSourceKind,
  isPdfLikelyScanned,
  type IndexedPdfDocument,
  type IndexedStudyUploadResult,
  type PdfIndexingProgress,
  type PdfPageRange,
  type PdfStudySlot,
  type ReferenceSourceKind,
} from '../lib/pdfStudyEngine';
import { CameraCaptureModal } from './CameraCaptureModal';
import { PdfStudyPopover } from './PdfStudyPopover';
import type { ToolTabId } from './ToolsDrawer';
import type { GuestUsageState } from '../lib/guestSession';

interface ChatComposerProps {
  activeMode: WorkspaceModeId;
  onSelectMode?: (mode: WorkspaceModeId) => void;
  preferredLanguage: PreferredLanguageOption;
  externalDraft?: { id: number; text: string } | null;
  attachments?: readonly ChatContextAttachment[];
  maxAttachments?: number;
  onRemoveAttachment?: (id: string) => void;
  images?: readonly ChatImageAttachment[];
  maxImages?: number;
  onAddImages?: (items: ChatImageAttachment[]) => void;
  onRemoveImage?: (id: string) => void;
  video?: ChatVideoAttachment | null;
  onSetVideo?: (video: ChatVideoAttachment | null) => void;
  youtube?: ChatYouTubeAttachment | null;
  onSetYouTube?: (youtube: ChatYouTubeAttachment | null) => void;
  onOpenTools?: () => void;
  onOpenToolTab?: (tab: ToolTabId) => void;
  canUseDeepSolve?: boolean;
  deepSolveEnabled?: boolean;
  onToggleDeepSolve?: () => void;
  visualizeDryRunEnabled?: boolean;
  onToggleVisualizeDryRun?: () => void;
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  answerOnlyFromNotes?: boolean;
  onToggleAnswerOnlyFromNotes?: () => void;
  examMode?: boolean;
  onToggleExamMode?: () => void;
  banglaSimple?: boolean;
  onToggleBanglaSimple?: () => void;
  answerStyle?: AnswerStyle;
  onChangeAnswerStyle?: (style: AnswerStyle) => void;
  onSend: (
    text: string,
    options?: {
      deepSolve?: boolean;
      webSearch?: boolean;
    }
  ) => void;
  onStop?: () => void;
  isStreaming: boolean;
  questionPaper?: IndexedPdfDocument | null;
  questionPageRange?: PdfPageRange;
  onChangeQuestionPageRange?: (range: PdfPageRange) => void;
  referenceBooks?: readonly IndexedPdfDocument[];
  pdfIndexingProgress?: PdfIndexingProgress | null;
  pdfIndexingError?: string | null;
  onClearPdfError?: () => void;
  onUploadStudyPdf?: (
    file: File,
    slot: PdfStudySlot,
    sourceKind?: ReferenceSourceKind
  ) => Promise<IndexedStudyUploadResult | null | void>;
  onRemoveQuestionPaper?: () => void;
  onRemoveReferenceBook?: (bookId: string) => void;
  onToggleReferenceSourceKind?: (bookId: string, nextKind: ReferenceSourceKind) => void;
  onSolveFromBook?: () => void;
  activeExamSheet?: {
    label: string;
    questionCount?: number;
    sourceKind: 'image' | 'scanned_pdf';
  } | null;
  onClearActiveExamSheet?: () => void;
  rateLimitBanner?:
    | { kind: 'burst'; retryUntilMs: number; message?: string }
    | { kind: 'daily'; dailyUsed: number; dailyLimit: number; message?: string }
    | null;
  onClearRateLimitBanner?: () => void;
  isGuest?: boolean;
  guestUsage?: GuestUsageState;
  guestLocked?: boolean;
  onRequestGuestUnlock?: (featureLabel?: string) => void;
}

const MAX_TEXTAREA_HEIGHT_PX = 192; // max-h-48
const MAX_IMAGE_DIMENSION_PX = 1280;
const JPEG_COMPRESSION_QUALITY = 0.82;
const MAX_VIDEO_FILE_BYTES = 12 * 1024 * 1024; // 12 MB client-side cap
const ACCEPTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ACCEPTED_IMAGE_EXT_REGEX = /\.(png|jpe?g|webp)$/i;
const ACCEPTED_VIDEO_TYPES = new Set<ChatVideoMimeType>([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);
const ACCEPTED_VIDEO_EXT_MAP: Record<string, ChatVideoMimeType> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

const COMPOSER_ENGINE_IDS = ['auto', 'cse', 'study'] as const;

const CORE_IDENTITY_COLORS: Record<'auto' | 'cse' | 'study', string> = {
  auto: '#22D3EE',
  cse: '#10B981',
  study: '#8B5CF6',
};

const CORE_ICONS: Record<'auto' | 'cse' | 'study', typeof Shuffle> = {
  auto: Shuffle,
  cse: Code2,
  study: BookOpen,
};

const ANSWER_STYLE_OPTIONS: readonly {
  id: AnswerStyle;
  label: string;
  desc: string;
}[] = [
  {
    id: 'brief',
    label: 'Brief',
    desc: 'Max 6 lines · direct answer + short reason',
  },
  {
    id: 'normal',
    label: 'Normal',
    desc: 'Answer first · short explanation & example',
  },
  {
    id: 'detailed',
    label: 'Detailed',
    desc: 'Full structured deep-dive explanation',
  },
] as const;

const ANSWER_STYLE_LABELS: Record<AnswerStyle, string> = {
  brief: 'Brief',
  normal: 'Normal',
  detailed: 'Detailed',
};

function isSupportedImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (ACCEPTED_IMAGE_TYPES.has(mime) || mime.startsWith('image/')) {
    return true;
  }
  return (mime === '' || mime === 'application/octet-stream') && ACCEPTED_IMAGE_EXT_REGEX.test(file.name);
}

function resolveVideoMimeType(file: File): ChatVideoMimeType | null {
  const mime = file.type.toLowerCase();
  if (ACCEPTED_VIDEO_TYPES.has(mime as ChatVideoMimeType)) {
    return mime as ChatVideoMimeType;
  }
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return ACCEPTED_VIDEO_EXT_MAP[ext] ?? null;
}

function createImageAttachmentId(): string {
  return `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function formatFileSizeMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 0.1) {
    return `${mb.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Resizes and compresses an uploaded or pasted image client-side using HTML <canvas>
 * (max 1280px longest edge, JPEG quality 0.82) so payloads stay fast (~150-400 KB).
 */
async function compressImageToJpegAttachment(file: File): Promise<ChatImageAttachment> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = objectUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (naturalW <= 0 || naturalH <= 0) {
      throw new Error('Image has invalid dimensions.');
    }

    const scale = Math.min(1, MAX_IMAGE_DIMENSION_PX / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable.');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_COMPRESSION_QUALITY);
    const prefix = 'data:image/jpeg;base64,';
    if (!dataUrl.startsWith(prefix)) {
      throw new Error('Could not encode compressed image.');
    }
    const base64Data = dataUrl.slice(prefix.length);
    const approxBytes = Math.round((base64Data.length * 3) / 4);
    const baseName =
      file.name?.trim() ||
      `screenshot-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.jpg`;
    const cleanName = baseName.replace(/\.[^.]+$/, '') + '.jpg';

    return {
      id: createImageAttachmentId(),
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

function readVideoFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Failed to encode video file.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Could not read selected video file.'));
    reader.readAsDataURL(file);
  });
}

export const ChatComposer = memo(function ChatComposer({
  activeMode,
  onSelectMode,
  preferredLanguage,
  externalDraft,
  attachments = [],
  maxAttachments = 3,
  onRemoveAttachment,
  images = [],
  maxImages = 2,
  onAddImages,
  onRemoveImage,
  video = null,
  onSetVideo,
  youtube = null,
  onSetYouTube,
  onOpenTools,
  onOpenToolTab,
  canUseDeepSolve = false,
  deepSolveEnabled = false,
  onToggleDeepSolve,
  visualizeDryRunEnabled = false,
  onToggleVisualizeDryRun,
  webSearchEnabled = false,
  onToggleWebSearch,
  answerOnlyFromNotes = false,
  onToggleAnswerOnlyFromNotes,
  examMode = false,
  onToggleExamMode,
  banglaSimple = false,
  onToggleBanglaSimple,
  answerStyle = 'normal',
  onChangeAnswerStyle,
  onSend,
  onStop,
  isStreaming,
  questionPaper = null,
  questionPageRange,
  onChangeQuestionPageRange,
  referenceBooks = [],
  pdfIndexingProgress = null,
  pdfIndexingError = null,
  onClearPdfError,
  onUploadStudyPdf,
  onRemoveQuestionPaper,
  onRemoveReferenceBook,
  onToggleReferenceSourceKind,
  onSolveFromBook,
  activeExamSheet = null,
  onClearActiveExamSheet,
  rateLimitBanner = null,
  onClearRateLimitBanner,
  isGuest = false,
  guestUsage,
  guestLocked = false,
  onRequestGuestUnlock,
}: ChatComposerProps) {
  const [draft, setDraft] = useState('');
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [pdfPopoverOpen, setPdfPopoverOpen] = useState(false);
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [answerStyleOpen, setAnswerStyleOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [youtubePromptOpen, setYoutubePromptOpen] = useState(false);
  const [youtubeInput, setYoutubeInput] = useState('');
  const [youtubeError, setYoutubeError] = useState<string | null>(null);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [isCompressingImages, setIsCompressingImages] = useState(false);
  const [isReadingVideo, setIsReadingVideo] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [autoSuppressedForDraft, setAutoSuppressedForDraft] = useState(false);
  const [webSearchSuppressedForDraft, setWebSearchSuppressedForDraft] = useState(false);
  const [burstRemainingSec, setBurstRemainingSec] = useState(0);

  useEffect(() => {
    if (!rateLimitBanner || rateLimitBanner.kind !== 'burst') {
      setBurstRemainingSec(0);
      return;
    }

    const updateRemaining = () => {
      const next = Math.max(0, Math.ceil((rateLimitBanner.retryUntilMs - Date.now()) / 1000));
      setBurstRemainingSec(next);
      if (next <= 0) {
        onClearRateLimitBanner?.();
      }
    };

    updateRemaining();
    const timer = window.setInterval(updateRemaining, 500);
    return () => window.clearInterval(timer);
  }, [rateLimitBanner, onClearRateLimitBanner]);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const youtubeInputRef = useRef<HTMLInputElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const pdfPopoverRef = useRef<HTMLDivElement | null>(null);
  const selectorRef = useRef<HTMLDivElement | null>(null);
  const answerStyleRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const resizeFrameRef = useRef<number | null>(null);

  const safeActiveMode: 'auto' | 'cse' | 'study' =
    activeMode === 'cse' || activeMode === 'study' ? activeMode : 'auto';
  const modeTitle = getModeDisplayName(safeActiveMode);

  const effectiveAnswerStyle: AnswerStyle =
    isGuest && answerStyle === 'detailed' ? 'normal' : answerStyle;
  const effectiveActiveMode: 'auto' | 'cse' | 'study' = isGuest ? 'auto' : safeActiveMode;

  const autoCpDetected =
    !isGuest && Boolean(canUseDeepSolve) && looksLikeFullCpStatement(draft);
  const effectiveDeepSolve =
    !isGuest &&
    Boolean(canUseDeepSolve) &&
    (Boolean(deepSolveEnabled) || (autoCpDetected && !autoSuppressedForDraft));
  const isAutoOnlyDeepSolve =
    !isGuest &&
    Boolean(canUseDeepSolve) &&
    !deepSolveEnabled &&
    autoCpDetected &&
    !autoSuppressedForDraft;
  const showDeepSolveOption = isGuest || activeMode === 'cse' || autoCpDetected;

  const hasStudyBrainAttachment = attachments.some(
    (att) => att.type === 'study_brain' || att.type === 'drive'
  );
  const autoWebSearchDetected =
    !isGuest && !hasStudyBrainAttachment && looksLikeLiveWebQuery(draft);
  const effectiveWebSearch =
    !isGuest &&
    (Boolean(webSearchEnabled) || (autoWebSearchDetected && !webSearchSuppressedForDraft));
  const isAutoOnlyWebSearch =
    !isGuest && !webSearchEnabled && autoWebSearchDetected && !webSearchSuppressedForDraft;

  useEffect(() => {
    if (!autoCpDetected && autoSuppressedForDraft) {
      setAutoSuppressedForDraft(false);
    }
  }, [autoCpDetected, autoSuppressedForDraft]);

  useEffect(() => {
    if (!autoWebSearchDetected && webSearchSuppressedForDraft) {
      setWebSearchSuppressedForDraft(false);
    }
  }, [autoWebSearchDetected, webSearchSuppressedForDraft]);

  // Sync externally restored draft (e.g., queued prompt after sign-in or Clear)
  useEffect(() => {
    if (externalDraft) {
      setDraft(externalDraft.text);
      setAutoSuppressedForDraft(false);
      setWebSearchSuppressedForDraft(false);
    }
  }, [externalDraft]);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!plusMenuOpen && !pdfPopoverOpen && !selectorOpen && !answerStyleOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (plusMenuOpen && plusMenuRef.current && target && !plusMenuRef.current.contains(target)) {
        setPlusMenuOpen(false);
      }
      if (
        pdfPopoverOpen &&
        pdfPopoverRef.current &&
        target &&
        !pdfPopoverRef.current.contains(target)
      ) {
        setPdfPopoverOpen(false);
      }
      if (selectorOpen && selectorRef.current && target && !selectorRef.current.contains(target)) {
        setSelectorOpen(false);
      }
      if (
        answerStyleOpen &&
        answerStyleRef.current &&
        target &&
        !answerStyleRef.current.contains(target)
      ) {
        setAnswerStyleOpen(false);
      }
    };

    const handleKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusMenuOpen(false);
        setPdfPopoverOpen(false);
        setSelectorOpen(false);
        setAnswerStyleOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [plusMenuOpen, pdfPopoverOpen, selectorOpen, answerStyleOpen]);

  useEffect(() => {
    if (youtubePromptOpen) {
      const t = window.setTimeout(() => youtubeInputRef.current?.focus(), 20);
      return () => window.clearTimeout(t);
    }
  }, [youtubePromptOpen]);

  // Smooth rAF auto-resize capped at max-h-48 (192px)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) {
      return;
    }
    if (resizeFrameRef.current !== null) {
      window.cancelAnimationFrame(resizeFrameRef.current);
    }
    resizeFrameRef.current = window.requestAnimationFrame(() => {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
      resizeFrameRef.current = null;
    });

    return () => {
      if (resizeFrameRef.current !== null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
    };
  }, [draft]);

  async function processIncomingImageFiles(rawFiles: File[]) {
    if (!onAddImages || rawFiles.length === 0) {
      return;
    }

    const remainingSlots = Math.max(0, maxImages - images.length);
    if (remainingSlots <= 0) {
      setMediaNotice(`You can attach up to ${maxImages} images per message.`);
      return;
    }

    const validFiles = rawFiles.filter(isSupportedImageFile);
    const rejectedCount = rawFiles.length - validFiles.length;

    if (validFiles.length === 0) {
      setMediaNotice('Only PNG, JPG, JPEG, and WebP images are supported.');
      return;
    }

    const toProcess = validFiles.slice(0, remainingSlots);
    const skippedForLimit = validFiles.length - toProcess.length;

    setMediaNotice(null);
    setIsCompressingImages(true);

    try {
      const compressed: ChatImageAttachment[] = [];
      for (const file of toProcess) {
        const item = await compressImageToJpegAttachment(file);
        compressed.push(item);
      }

      if (compressed.length > 0) {
        onAddImages(compressed);
      }

      if (rejectedCount > 0) {
        setMediaNotice('Skipped unsupported file(s). Only PNG, JPG, JPEG, and WebP are accepted.');
      } else if (skippedForLimit > 0) {
        setMediaNotice(
          `Attached the first ${toProcess.length} image(s) (limit ${maxImages} per message).`
        );
      }
    } catch {
      setMediaNotice(
        'Could not process one of the selected images. Please try a PNG, JPG, or WebP file.'
      );
    } finally {
      setIsCompressingImages(false);
    }
  }

  async function processIncomingVideoFile(file: File) {
    if (!onSetVideo) return;
    const mimeType = resolveVideoMimeType(file);
    if (!mimeType) {
      setMediaNotice('Only .mp4, .webm, and .mov short videos are supported.');
      return;
    }
    if (file.size > MAX_VIDEO_FILE_BYTES) {
      setMediaNotice(
        `Video "${file.name}" is ${formatFileSizeMb(file.size)} — please choose a short clip up to 12 MB.`
      );
      return;
    }
    setMediaNotice(null);
    setIsReadingVideo(true);
    try {
      const base64Data = await readVideoFileAsBase64(file);
      onSetVideo({
        id: `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: file.name.trim().slice(0, 120) || 'clip.mp4',
        mimeType,
        base64Data,
        sizeBytes: file.size,
      });
    } catch {
      setMediaNotice('Could not read the selected video file. Please try another short clip.');
    } finally {
      setIsReadingVideo(false);
    }
  }

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (files.length > 0) {
      void processIncomingImageFiles(files);
    }
  }

  function handleVideoInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      void processIncomingVideoFile(file);
    }
  }

  function handleCameraCapture(captured: ChatImageAttachment) {
    if (!onAddImages) return;
    if (images.length >= maxImages) {
      setMediaNotice(`You can attach up to ${maxImages} images per message.`);
      return;
    }
    setMediaNotice(null);
    onAddImages([captured]);
  }

  function handleAttachYouTubeSubmit() {
    const parsed = parseYouTubeUrl(youtubeInput);
    if (!parsed) {
      setYoutubeError(
        'Enter a valid public YouTube link (e.g. https://www.youtube.com/watch?v=... or https://youtu.be/...).'
      );
      return;
    }
    setYoutubeError(null);
    setYoutubeInput('');
    setYoutubePromptOpen(false);
    setMediaNotice(null);
    onSetYouTube?.(parsed);
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = event.clipboardData?.items;
    if (!items || items.length === 0) {
      return;
    }
    const pastedImages: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          pastedImages.push(file);
        }
      }
    }
    if (pastedImages.length > 0) {
      event.preventDefault();
      if (isGuest) {
        onRequestGuestUnlock?.('Image & Screenshot Uploads');
        return;
      }
      void processIncomingImageFiles(pastedImages);
    }
  }

  function hasDraggedFiles(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  }

  function handleDragEnter(event: DragEvent<HTMLFormElement>) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingImage(true);
  }

  function handleDragOver(event: DragEvent<HTMLFormElement>) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(event: DragEvent<HTMLFormElement>) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingImage(false);
    }
  }

  function handleDrop(event: DragEvent<HTMLFormElement>) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingImage(false);
    if (isGuest) {
      onRequestGuestUnlock?.('File, Image, Video & PDF Uploads');
      return;
    }
    const droppedFiles = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
    if (droppedFiles.length === 0) return;

    const videoFile = droppedFiles.find((f) => resolveVideoMimeType(f) !== null);
    const imageFiles = droppedFiles.filter(isSupportedImageFile);
    const otherFiles = droppedFiles.filter(
      (f) => f !== videoFile && !isSupportedImageFile(f)
    );

    if (videoFile) {
      void processIncomingVideoFile(videoFile);
    }
    if (imageFiles.length > 0) {
      void processIncomingImageFiles(imageFiles);
    }
    if (otherFiles.length > 0) {
      if (onUploadStudyPdf) {
        void onUploadStudyPdf(otherFiles[0], 'question');
      } else {
        setMediaNotice(
          'Only PNG, JPG, WebP images or MP4/WebM/MOV short videos (<= 12 MB) are supported.'
        );
      }
    }
  }

  function handleDeepSolveToggle() {
    if (isGuest) {
      onRequestGuestUnlock?.('Deep Solve (Cod Core)');
      return;
    }
    if (!canUseDeepSolve) {
      return;
    }
    if (!deepSolveEnabled && autoCpDetected) {
      setAutoSuppressedForDraft((prev) => !prev);
      return;
    }
    setAutoSuppressedForDraft(false);
    onToggleDeepSolve?.();
  }

  function handleWebSearchToggle() {
    if (isGuest) {
      onRequestGuestUnlock?.('Live Web Search');
      return;
    }
    if (!webSearchEnabled && autoWebSearchDetected) {
      setWebSearchSuppressedForDraft((prev) => !prev);
      return;
    }
    setWebSearchSuppressedForDraft(false);
    onToggleWebSearch?.();
  }

  function dispatchMessage() {
    if (guestLocked) {
      return;
    }
    const trimmed = draft.trim();
    const hasMedia = !isGuest && (images.length > 0 || Boolean(video) || Boolean(youtube));
    if (
      (!trimmed && !hasMedia) ||
      isStreaming ||
      isCompressingImages ||
      isReadingVideo ||
      burstRemainingSec > 0
    ) {
      return;
    }
    const shouldDeepSolve = isGuest ? false : effectiveDeepSolve;
    const explicitWebSearchOption: boolean | undefined = isGuest
      ? false
      : webSearchEnabled
        ? true
        : autoWebSearchDetected && webSearchSuppressedForDraft
          ? false
          : undefined;
    setDraft('');
    setMediaNotice(null);
    setPlusMenuOpen(false);
    setPdfPopoverOpen(false);
    setSelectorOpen(false);
    setAnswerStyleOpen(false);
    setAutoSuppressedForDraft(false);
    setWebSearchSuppressedForDraft(false);
    onSend(trimmed, {
      deepSolve: shouldDeepSolve,
      ...(typeof explicitWebSearchOption === 'boolean'
        ? { webSearch: explicitWebSearchOption }
        : {}),
    });
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    dispatchMessage();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      dispatchMessage();
    }
  }

  const conciseSelectorLabel = isGuest
    ? AUTO_MODE.displayName
    : effectiveActiveMode === 'auto'
      ? AUTO_MODE.displayName
      : LAYERS[effectiveActiveMode].displayName;
  const activeCoreColor = CORE_IDENTITY_COLORS[effectiveActiveMode];
  const pdfSlotCount = isGuest ? 0 : (questionPaper ? 1 : 0) + referenceBooks.length;
  const hasAnyPdfStudyChip = !isGuest && (pdfSlotCount > 0 || pdfIndexingProgress !== null);
  const hasAnyMediaChip =
    !isGuest &&
    (images.length > 0 ||
      isCompressingImages ||
      Boolean(video) ||
      isReadingVideo ||
      Boolean(youtube));
  const canSend =
    !guestLocked &&
    (draft.trim().length > 0 ||
      (!isGuest && (images.length > 0 || Boolean(video) || Boolean(youtube)))) &&
    !isCompressingImages &&
    !isReadingVideo &&
    burstRemainingSec <= 0;

  const showBurstBanner = rateLimitBanner?.kind === 'burst' && burstRemainingSec > 0;
  const showDailyBanner = rateLimitBanner?.kind === 'daily';

  return (
    <div className="w-full max-w-6xl mx-auto relative z-30">
      {/* Calm Inline Rate-Limit / Daily-Quota Banner */}
      <AnimatePresence>
        {(showBurstBanner || showDailyBanner) && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16 }}
            role="status"
            aria-live="polite"
            className="mb-2 px-3.5 py-2 rounded-xl flux-glass-elevated border border-amber-500/35 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Clock className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span className="tabular-nums">
                {showBurstBanner
                  ? `Slow down for ${burstRemainingSec}s to keep Syntrax AI fast for everyone`
                  : rateLimitBanner?.kind === 'daily'
                    ? `You've used all ${rateLimitBanner.dailyUsed}/${rateLimitBanner.dailyLimit} free messages today — resets at midnight UTC`
                    : null}
              </span>
            </span>
            {onClearRateLimitBanner && (
              <button
                type="button"
                onClick={onClearRateLimitBanner}
                className="text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Cyber Neon Diagnostic Upload Error Banner (visible whenever popover is closed) */}
      <AnimatePresence>
        {pdfIndexingError && !pdfPopoverOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16 }}
            role="alert"
            className="mb-2 px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-[#190a17] border border-rose-500/55 shadow-[0_0_22px_-6px_rgba(244,63,94,0.45)] text-xs text-rose-800 dark:text-rose-200 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-300">
                  File upload issue
                </p>
                <p className="leading-snug break-words">{pdfIndexingError}</p>
              </div>
            </div>
            {onClearPdfError && (
              <button
                type="button"
                onClick={onClearPdfError}
                className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 hover:underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Status / Validation Notice */}
      <AnimatePresence>
        {mediaNotice && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16 }}
            role="status"
            className="mb-2 px-3.5 py-2 rounded-xl flux-glass-elevated border border-amber-500/35 text-xs text-[var(--flux-ink-secondary)] flex items-center justify-between gap-3"
          >
            <span>{mediaNotice}</span>
            <button
              type="button"
              onClick={() => setMediaNotice(null)}
              className="text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Inline YouTube Lecture URL Prompt */}
      <AnimatePresence>
        {youtubePromptOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16 }}
            className="mb-2 p-3 rounded-2xl flux-glass-elevated border border-[var(--flux-accent-border)] shadow-lg space-y-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--flux-ink-primary)]">
                <Youtube className="w-4 h-4 text-rose-500" aria-hidden="true" />
                <span>Add Public YouTube Video Link</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setYoutubePromptOpen(false);
                  setYoutubeError(null);
                }}
                aria-label="Close YouTube link input"
                className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={youtubeInputRef}
                type="url"
                value={youtubeInput}
                onChange={(e) => {
                  setYoutubeInput(e.target.value);
                  if (youtubeError) setYoutubeError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAttachYouTubeSubmit();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setYoutubePromptOpen(false);
                  }
                }}
                placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..."
                aria-label="Public YouTube video URL"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
              />
              <button
                type="button"
                onClick={handleAttachYouTubeSubmit}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity cursor-pointer shrink-0"
              >
                Attach
              </button>
            </div>
            {youtubeError && (
              <p className="text-[11px] text-rose-500 dark:text-rose-300">{youtubeError}</p>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Hidden file pickers for Images (PNG/JPG/WebP) and Short Video (MP4/WebM/MOV) */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,image/*"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
        onChange={handleVideoInputChange}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Subtle Active Sheet Session Memory Pill (Follow-Up Continuity) */}
      <AnimatePresence initial={false}>
        {activeExamSheet && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.14 }}
            className="flex items-center gap-2 mb-1.5 px-1 max-w-full"
            aria-label="Active cached exam sheet"
          >
            <span
              className="inline-flex items-center gap-1.5 max-w-full pl-2.5 pr-1.5 py-1 rounded-full text-[11px] font-medium border border-cyan-500/35 bg-cyan-500/10 text-cyan-900 dark:text-cyan-200 shadow-xs"
              title={`Active Sheet: ${activeExamSheet.label} — cached in session memory for follow-up turns`}
            >
              <FileText
                className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-300"
                aria-hidden="true"
              />
              <span className="truncate">
                <span className="font-semibold">Active Sheet:</span> {activeExamSheet.label}{' '}
                <span className="opacity-75">
                  (cached for follow-ups
                  {typeof activeExamSheet.questionCount === 'number' &&
                  activeExamSheet.questionCount > 0
                    ? ` · ${activeExamSheet.questionCount} Qs`
                    : ''}
                  )
                </span>
              </span>
              {onClearActiveExamSheet && (
                <button
                  type="button"
                  onClick={onClearActiveExamSheet}
                  aria-label={`Clear cached active sheet ${activeExamSheet.label}`}
                  title="Clear cached sheet for follow-ups"
                  className="p-0.5 rounded-full hover:bg-cyan-500/20 transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modern Syntrax AI Bottom Composer Bar — strictly NO voice/mic/TTS */}
      <div
        className="flux-composer-shell"
        data-deep-solve={effectiveDeepSolve ? 'true' : 'false'}
        data-book-attached={pdfSlotCount > 0 ? 'true' : 'false'}
        data-dragging={isDraggingImage ? 'true' : 'false'}
      >
        <div aria-hidden="true" className="flux-composer-shell-glow" />
        <form
          onSubmit={handleSubmit}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative z-10 rounded-[14.5px] bg-white/95 dark:bg-[#090f1f]/95 backdrop-blur-xl border border-slate-200/80 dark:border-cyan-400/18 p-2.5 sm:p-3 flex flex-col gap-2 shadow-lg transition-colors ${
            isDraggingImage ? 'ring-2 ring-[var(--flux-accent)]/40' : ''
          }`}
        >
        {/* Subtle Drag-and-Drop Overlay */}
        <AnimatePresence>
          {isDraggingImage && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="pointer-events-none absolute inset-0 z-20 rounded-2xl bg-[var(--flux-surface-solid)]/90 backdrop-blur-xs border-2 border-dashed border-[var(--flux-accent)] flex items-center justify-center gap-2 text-xs sm:text-sm font-medium text-[var(--flux-accent-ink)]"
            >
              <ImagePlus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Drop PDF, DOCX, TXT, photo, or short video (≤ 12 MB) to attach</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Removable Media Chips (Images, Short Video, YouTube Lecture) */}
        <AnimatePresence initial={false}>
          {hasAnyMediaChip && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16 }}
              className="flex flex-nowrap sm:flex-wrap items-center gap-2 pb-1.5 border-b border-[var(--flux-border)]/70 overflow-x-auto no-scrollbar max-w-full"
              aria-label="Attached media"
            >
              {images.map((img) => (
                <motion.div
                  key={img.id}
                  layout
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.92 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-2 shrink-0 max-w-[240px] pl-1.5 pr-1.5 py-1 rounded-xl border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]"
                  title={img.name}
                >
                  <img
                    src={img.previewUrl}
                    alt={img.name}
                    className="w-8 h-8 rounded-lg object-cover border border-[var(--flux-border)] shrink-0 bg-white"
                  />
                  <div className="min-w-0 flex flex-col">
                    <span className="text-xs font-medium truncate max-w-[140px]">
                      {img.name}
                    </span>
                    {typeof img.sizeBytes === 'number' && (
                      <span className="text-[10px] opacity-75 font-mono tabular-nums">
                        {Math.max(1, Math.round(img.sizeBytes / 1024))} KB
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemoveImage?.(img.id)}
                    aria-label={`Remove image ${img.name}`}
                    className="p-1 rounded-full hover:bg-[var(--flux-surface-solid)]/60 transition-colors shrink-0 cursor-pointer"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </motion.div>
              ))}

              {video && (
                <motion.span
                  key={video.id}
                  layout
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.92 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-1.5 shrink-0 max-w-[240px] sm:max-w-[280px] pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]"
                  title={`${video.name} · ${formatFileSizeMb(video.sizeBytes)}`}
                >
                  <Film className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {video.name} · {formatFileSizeMb(video.sizeBytes)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSetVideo?.(null)}
                    aria-label={`Remove video ${video.name}`}
                    className="p-0.5 rounded-full hover:bg-[var(--flux-surface-solid)]/60 transition-colors shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </motion.span>
              )}

              {youtube && (
                <motion.span
                  key={youtube.videoId}
                  layout
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.92 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center gap-1.5 shrink-0 max-w-[240px] sm:max-w-[260px] pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium border border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300"
                  title={youtube.url}
                >
                  <Youtube className="w-3.5 h-3.5 shrink-0 text-rose-500" aria-hidden="true" />
                  <span className="truncate">YouTube Lecture</span>
                  <button
                    type="button"
                    onClick={() => onSetYouTube?.(null)}
                    aria-label="Remove YouTube Lecture link"
                    className="p-0.5 rounded-full hover:bg-rose-500/20 transition-colors shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </motion.span>
              )}

              {(isCompressingImages || isReadingVideo) && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs text-[var(--flux-ink-muted)] bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>{isReadingVideo ? 'Preparing video…' : 'Optimizing image…'}</span>
                </span>
              )}

              {images.length > 0 && (
                <span className="text-[10px] text-[var(--flux-ink-muted)] ml-auto tabular-nums">
                  {images.length}/{maxImages} images
                </span>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Removable Context Chips (Study Brain, GitHub, Web) */}
        <AnimatePresence initial={false}>
          {attachments.length > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16 }}
              className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 pb-1.5 border-b border-[var(--flux-border)]/70 overflow-x-auto no-scrollbar max-w-full"
              aria-label="Attached context items"
            >
              {attachments.map((att) => {
                const isStudyBrain = att.type === 'study_brain' || att.type === 'drive';
                const Icon =
                  att.type === 'github' ? Code2 : isStudyBrain ? Brain : Globe;
                const prefix =
                  att.type === 'github' ? 'GitHub' : isStudyBrain ? 'Attached' : 'Web';
                return (
                  <motion.span
                    key={att.id}
                    layout
                    initial={{ opacity: 0, scale: 0.94 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.92 }}
                    transition={{ duration: 0.14 }}
                    className={
                      isStudyBrain
                        ? 'inline-flex items-center gap-1.5 shrink-0 max-w-[260px] sm:max-w-[320px] pl-2.5 pr-1.5 py-1 rounded-full text-xs font-semibold border border-[var(--flux-accent)] bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] shadow-sm ring-2 ring-[var(--flux-accent)]/25'
                        : 'inline-flex items-center gap-1.5 shrink-0 max-w-[240px] sm:max-w-[260px] pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                    }
                    title={
                      isStudyBrain
                        ? `Attached Study Brain file: ${att.label} (click × to detach)`
                        : `${prefix}: ${att.label}`
                    }
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {prefix}: {att.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment?.(att.id)}
                      aria-label={`Remove ${prefix}: ${att.label}`}
                      title="Detach from chat"
                      className={
                        isStudyBrain
                          ? 'p-0.5 rounded-full hover:bg-black/20 transition-colors shrink-0 cursor-pointer'
                          : 'p-0.5 rounded-full hover:bg-[var(--flux-surface-solid)]/60 transition-colors shrink-0 cursor-pointer'
                      }
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </motion.span>
                );
              })}
              <span className="text-[10px] text-[var(--flux-ink-muted)] ml-auto tabular-nums">
                {attachments.length}/{maxAttachments}
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Removable PDF & Book Study Engine Chips (Slot A: Question Paper, Slot B: Reference Books) */}
        <AnimatePresence initial={false}>
          {hasAnyPdfStudyChip && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16 }}
              className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 pb-1.5 border-b border-[var(--flux-border)]/70 overflow-x-auto no-scrollbar max-w-full"
              aria-label="Attached PDF study documents"
            >
              {pdfIndexingProgress && (
                <span className="inline-flex items-center gap-1.5 shrink-0 px-2.5 py-1 rounded-full text-xs font-medium border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span className="font-mono tabular-nums">
                    Indexed {pdfIndexingProgress.indexedPages} / {pdfIndexingProgress.totalPages} pages
                  </span>
                </span>
              )}

              {questionPaper && (() => {
                const effectiveRange = clampPdfPageRange(
                  questionPageRange ?? getDefaultQuestionPageRange(questionPaper),
                  questionPaper.totalPages
                );
                const isScannedPaper = isPdfLikelyScanned(questionPaper);
                const handleRangeChange = (nextStart: number, nextEnd: number) => {
                  if (!onChangeQuestionPageRange) return;
                  const safeStart = Math.max(
                    1,
                    Math.min(questionPaper.totalPages, Math.floor(nextStart || 1))
                  );
                  let safeEnd = Math.max(
                    safeStart,
                    Math.min(questionPaper.totalPages, Math.floor(nextEnd || safeStart))
                  );
                  if (isScannedPaper && safeEnd - safeStart + 1 > MAX_VISION_EXTRACT_PAGES) {
                    safeEnd = Math.min(
                      questionPaper.totalPages,
                      safeStart + MAX_VISION_EXTRACT_PAGES - 1
                    );
                  }
                  onChangeQuestionPageRange({ startPage: safeStart, endPage: safeEnd });
                };

                return (
                  <div className="inline-flex items-center gap-1.5 shrink-0 rounded-full pl-2.5 pr-1.5 py-0.5 text-xs font-medium border border-amber-500/40 bg-amber-500/12 text-amber-900 dark:text-amber-200">
                    <FileText className="w-3.5 h-3.5 shrink-0 text-amber-500" aria-hidden="true" />
                    <span
                      title={`Slot A Question Paper: ${questionPaper.fileName} (${questionPaper.totalPages} pages${isScannedPaper ? ' · Scanned' : ''})`}
                      className="max-w-[155px] truncate"
                    >
                      Q-Paper: {questionPaper.title}
                    </span>

                    {/* Compact Cyber Neon Page Range Selector: Pages: [1] to [2] / 8 */}
                    <span
                      className="inline-flex items-center gap-1 pl-1.5 ml-0.5 border-l border-amber-500/35 text-[10px] font-mono tabular-nums text-[var(--flux-ink-secondary)]"
                      title={
                        isScannedPaper
                          ? `Selected page range for full-page Vision extraction (max ${MAX_VISION_EXTRACT_PAGES} pages per batch)`
                          : 'Selected page range of the Question Paper to solve'
                      }
                    >
                      <span className="text-[10px] font-sans font-semibold text-cyan-700 dark:text-cyan-300">
                        Pages:
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={questionPaper.totalPages}
                        value={effectiveRange.startPage}
                        disabled={
                          isStreaming ||
                          questionPaper.totalPages <= 1 ||
                          !onChangeQuestionPageRange
                        }
                        onChange={(e) => {
                          const val = Number.parseInt(e.target.value, 10);
                          if (!Number.isNaN(val)) {
                            handleRangeChange(val, Math.max(val, effectiveRange.endPage));
                          }
                        }}
                        aria-label="Question paper start page"
                        className="min-w-[3rem] w-12 px-2 py-0.5 rounded-md text-center text-[10px] font-mono tabular-nums whitespace-nowrap bg-[var(--flux-surface-solid)] border border-cyan-500/45 text-[var(--flux-ink-primary)] focus:outline-none focus:border-cyan-400 disabled:opacity-55"
                      />
                      <span className="opacity-70">to</span>
                      <input
                        type="number"
                        min={effectiveRange.startPage}
                        max={questionPaper.totalPages}
                        value={effectiveRange.endPage}
                        disabled={
                          isStreaming ||
                          questionPaper.totalPages <= 1 ||
                          !onChangeQuestionPageRange
                        }
                        onChange={(e) => {
                          const val = Number.parseInt(e.target.value, 10);
                          if (!Number.isNaN(val)) {
                            handleRangeChange(effectiveRange.startPage, val);
                          }
                        }}
                        aria-label="Question paper end page"
                        className="min-w-[3rem] w-12 px-2 py-0.5 rounded-md text-center text-[10px] font-mono tabular-nums whitespace-nowrap bg-[var(--flux-surface-solid)] border border-cyan-500/45 text-[var(--flux-ink-primary)] focus:outline-none focus:border-cyan-400 disabled:opacity-55"
                      />
                      <span className="opacity-75 whitespace-nowrap tabular-nums">/ {questionPaper.totalPages}</span>
                    </span>

                    {onRemoveQuestionPaper && (
                      <button
                        type="button"
                        onClick={onRemoveQuestionPaper}
                        aria-label={`Remove question paper ${questionPaper.title}`}
                        className="p-0.5 rounded-full hover:bg-black/15 transition-colors shrink-0 cursor-pointer"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })()}

              {referenceBooks.map((book) => {
                const isSlides = getReferenceSourceKind(book) === 'slides';
                return (
                  <span
                    key={book.id}
                    title={`Slot B ${isSlides ? 'Lecture Slides' : 'Reference Textbook'}: ${book.fileName} (${book.totalPages} ${isSlides ? 'slides' : 'pages'} indexed locally)`}
                    className={`inline-flex items-center gap-1.5 shrink-0 max-w-[270px] pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium border ${
                      isSlides
                        ? 'border-violet-500/40 bg-violet-500/12 text-violet-700 dark:text-violet-300'
                        : 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                    }`}
                  >
                    {isSlides ? (
                      <Presentation className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">
                      {isSlides ? 'Slides' : 'Book'}: {book.title}
                    </span>
                    <span className="shrink-0 whitespace-nowrap tabular-nums font-mono text-[11px] opacity-85">
                      ({book.totalPages}p)
                    </span>
                    {onRemoveReferenceBook && (
                      <button
                        type="button"
                        onClick={() => onRemoveReferenceBook(book.id)}
                        aria-label={`Remove ${isSlides ? 'lecture slides' : 'reference book'} ${book.title}`}
                        className="p-0.5 rounded-full hover:bg-black/15 transition-colors shrink-0 cursor-pointer"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                );
              })}

              {onSolveFromBook && pdfSlotCount > 0 && !pdfIndexingProgress && (() => {
                const hasBookSrc = referenceBooks.some((d) => getReferenceSourceKind(d) === 'book');
                const hasSlideSrc = referenceBooks.some((d) => getReferenceSourceKind(d) === 'slides');
                const hasFusion = hasBookSrc && hasSlideSrc;
                return (
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={onSolveFromBook}
                    title={
                      questionPaper && referenceBooks.length > 0
                        ? hasFusion
                          ? 'Extract every question in the selected Page Range, align each question to BOTH Textbook & Lecture Slides via Hybrid Semantic search, and fuse exam-ready solutions'
                          : 'Extract every question in the selected Page Range, align each question to matching Reference pages via Hybrid Semantic search, and generate exam-ready solutions'
                        : 'Solve questions using the attached PDF(s)'
                    }
                    className="ml-auto inline-flex items-center gap-1 shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity cursor-pointer disabled:opacity-45 shadow-[0_0_16px_-6px_var(--flux-accent-glow)]"
                  >
                    <Sparkles className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>
                      {questionPaper && referenceBooks.length > 0
                        ? hasFusion
                          ? 'Fuse & Solve'
                          : 'Align & Solve'
                        : hasFusion
                          ? 'Fuse Book + Slides'
                          : 'Solve from Source'}
                    </span>
                  </button>
                );
              })()}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Input Row */}
        <div className="flex items-end gap-2">
          {/* Unified Circular '+' Attachments & Media Menu */}
          <div ref={plusMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isGuest) {
                  onRequestGuestUnlock?.('Attachments, Camera, Video & Study Brain');
                  return;
                }
                setPdfPopoverOpen(false);
                setSelectorOpen(false);
                setAnswerStyleOpen(false);
                setPlusMenuOpen((prev) => !prev);
              }}
              disabled={isStreaming || guestLocked}
              aria-label={
                isGuest
                  ? 'Attachments locked in Guest Mode — sign in to unlock'
                  : 'Add attachments, camera photo, video, YouTube link, or tools'
              }
              aria-expanded={!isGuest && plusMenuOpen}
              aria-haspopup="menu"
              title={
                isGuest
                  ? 'Sign in with Google to attach photos, videos, YouTube links, or Study Brain files'
                  : 'Attach photo, camera, short video, YouTube link, or Study Brain'
              }
              className={`flux-interactive w-9 h-9 rounded-full flex items-center justify-center border flux-focus-ring cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                !isGuest && plusMenuOpen
                  ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] rotate-45'
                  : isGuest
                    ? 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)]'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/70 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)]'
              }`}
            >
              {isGuest ? (
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Plus className="w-4.5 h-4.5 transition-transform" aria-hidden="true" />
              )}
            </button>

            <AnimatePresence>
              {plusMenuOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.97 }}
                  transition={{ duration: 0.15, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                  role="menu"
                  aria-label="Attachments and quick tools"
                  className="flux-popover-solid absolute bottom-full left-0 mb-2.5 w-[272px] max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto rounded-2xl p-1.5 z-50 space-y-1"
                >
                  <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                    Media &amp; Capture
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={images.length >= maxImages || isCompressingImages}
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setCameraOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <Camera className="w-4 h-4 text-[var(--flux-accent)] shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div>Take Photo (Camera)</div>
                      <div className="text-[10px] text-[var(--flux-ink-muted)] font-normal">
                        Live camera snap · no audio
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={images.length >= maxImages || isCompressingImages}
                    onClick={() => {
                      setPlusMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <ImagePlus className="w-4 h-4 text-[var(--flux-accent)] shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div>Upload Photo</div>
                      <div className="text-[10px] text-[var(--flux-ink-muted)] font-normal">
                        PNG, JPG, WebP · up to {maxImages} (or Ctrl+V)
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    disabled={isReadingVideo}
                    onClick={() => {
                      setPlusMenuOpen(false);
                      videoInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer disabled:opacity-45"
                  >
                    <Film className="w-4 h-4 text-[var(--flux-accent)] shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div>Upload Short Video</div>
                      <div className="text-[10px] text-[var(--flux-ink-muted)] font-normal">
                        MP4, WebM, MOV · max 12 MB
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setYoutubeInput(youtube?.url ?? '');
                      setYoutubeError(null);
                      setYoutubePromptOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                  >
                    <Youtube className="w-4 h-4 text-rose-500 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div>Add YouTube Video Link</div>
                      <div className="text-[10px] text-[var(--flux-ink-muted)] font-normal">
                        Summarize or ask timestamped questions
                      </div>
                    </div>
                  </button>

                  <div className="my-1 border-t border-[var(--flux-border)]/80" />

                  <div className="px-2.5 pt-0.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                    Study Brain &amp; Quick Tools
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      if (onOpenToolTab) {
                        onOpenToolTab('study_brain');
                      } else {
                        onOpenTools?.();
                      }
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                  >
                    <Brain className="w-4 h-4 text-[var(--flux-accent)] shrink-0" aria-hidden="true" />
                    <span className="truncate">Attach Study Brain File</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      handleWebSearchToggle();
                      setPlusMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <Globe className="w-4 h-4 text-[var(--flux-accent)] shrink-0" aria-hidden="true" />
                      <span className="truncate">Web Search</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${
                        effectiveWebSearch
                          ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                          : 'bg-[var(--flux-surface-muted)] text-[var(--flux-ink-muted)]'
                      }`}
                    >
                      {effectiveWebSearch ? 'ON' : 'OFF'}
                    </span>
                  </button>

                  {showDeepSolveOption && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!canUseDeepSolve}
                      onClick={() => {
                        handleDeepSolveToggle();
                        setPlusMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <ShieldCheck
                          className="w-4 h-4 text-[var(--flux-accent)] shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">Deep Solve (Cod Core)</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${
                          effectiveDeepSolve
                            ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                            : 'bg-[var(--flux-surface-muted)] text-[var(--flux-ink-muted)]'
                        }`}
                      >
                        {effectiveDeepSolve ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  )}

                  {onToggleVisualizeDryRun && (activeMode === 'cse' || visualizeDryRunEnabled) && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onToggleVisualizeDryRun();
                        setPlusMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <Activity
                          className="w-4 h-4 text-[var(--flux-accent)] shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">Visualize Dry-Run (DP / Graph / Tree)</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${
                          visualizeDryRunEnabled
                            ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                            : 'bg-[var(--flux-surface-muted)] text-[var(--flux-ink-muted)]'
                        }`}
                      >
                        {visualizeDryRunEnabled ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  )}

                  <div className="grid grid-cols-2 gap-1 pt-0.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        if (onOpenToolTab) {
                          onOpenToolTab('study_suite');
                        } else {
                          onOpenTools?.();
                        }
                      }}
                      className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-xl text-[11px] font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] bg-[var(--flux-surface-muted)]/60 hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                    >
                      <GraduationCap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Study Suite</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        if (onOpenToolTab) {
                          onOpenToolTab('lab');
                        } else {
                          onOpenTools?.();
                        }
                      }}
                      className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-xl text-[11px] font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] bg-[var(--flux-surface-muted)]/60 hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                    >
                      <Terminal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Code Lab</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Dedicated Side Attachment Button for High-Capacity PDF & Book Study Engine (up to 150 MB) */}
          {onUploadStudyPdf && (
            <div ref={pdfPopoverRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (isGuest) {
                    onRequestGuestUnlock?.('PDF Books & Lecture Slides');
                    return;
                  }
                  setPlusMenuOpen(false);
                  setSelectorOpen(false);
                  setAnswerStyleOpen(false);
                  setPdfPopoverOpen((prev) => !prev);
                }}
                disabled={isStreaming || guestLocked}
                aria-label={
                  isGuest
                    ? 'PDF Book & Slide Engine locked in Guest Mode — sign in to unlock'
                    : 'Attach Question Paper or Reference Book PDF (up to 150 MB)'
                }
                aria-expanded={!isGuest && pdfPopoverOpen}
                aria-haspopup="dialog"
                title={
                  isGuest
                    ? 'Sign in with Google to use the PDF Book & Lecture Slides Study Engine'
                    : 'PDF & Book Study Engine — Attach Question Paper + Reference Book PDFs (up to 150 MB)'
                }
                className={`flux-tactile relative w-9 h-9 rounded-full flex items-center justify-center border flux-focus-ring cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  !isGuest && (pdfPopoverOpen || pdfSlotCount > 0 || pdfIndexingProgress)
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_18px_-5px_var(--flux-accent-glow)]'
                    : isGuest
                      ? 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)]'
                      : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/70 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                {isGuest ? (
                  <span className="relative inline-flex items-center justify-center">
                    <BookOpen className="w-4 h-4 opacity-60" aria-hidden="true" />
                    <Lock className="w-2.5 h-2.5 absolute -bottom-1 -right-1 text-[var(--flux-accent)]" aria-hidden="true" />
                  </span>
                ) : pdfIndexingProgress ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <BookOpen className="w-4 h-4" aria-hidden="true" />
                )}
                {!isGuest && pdfSlotCount > 0 && !pdfIndexingProgress && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold leading-4 text-center bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] shadow">
                    {pdfSlotCount}
                  </span>
                )}
              </button>

              {!isGuest && (
                <PdfStudyPopover
                  open={pdfPopoverOpen}
                  onClose={() => setPdfPopoverOpen(false)}
                  questionPaper={questionPaper}
                  questionPageRange={questionPageRange}
                  onChangeQuestionPageRange={onChangeQuestionPageRange}
                  referenceBooks={referenceBooks}
                  indexingProgress={pdfIndexingProgress}
                  indexingError={pdfIndexingError}
                  onClearError={() => onClearPdfError?.()}
                  onUploadPdf={onUploadStudyPdf}
                  onRemoveQuestionPaper={() => onRemoveQuestionPaper?.()}
                  onRemoveReferenceBook={(id) => onRemoveReferenceBook?.(id)}
                  onToggleReferenceSourceKind={onToggleReferenceSourceKind}
                  onAttachRenderedImages={(rendered) => onAddImages?.(rendered)}
                  onSolveFromBook={() => onSolveFromBook?.()}
                  isStreaming={isStreaming}
                />
              )}
            </div>
          )}

          <label htmlFor="flux-workspace-composer" className="sr-only">
            Message for {modeTitle}
          </label>
          <textarea
            ref={textareaRef}
            id="flux-workspace-composer"
            rows={1}
            value={draft}
            disabled={guestLocked}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            lang={preferredLanguage === 'bn' ? 'bn' : undefined}
            placeholder={
              guestLocked
                ? 'Guest limit reached (20 / 20). Sign in with Google to continue…'
                : isGuest
                  ? 'Ask Syntrax AI in Guest Mode (fast replies · history not saved)…'
                  : video || youtube
                    ? 'Ask to summarize, extract key moments, or explain this video…'
                    : images.length > 0
                      ? 'Describe what to solve, debug, or check in the image…'
                      : attachments.length > 0
                        ? 'Ask about the attached context…'
                        : activeMode === 'auto'
                          ? 'Ask anything, use + for camera/video, or paste a screenshot (Ctrl+V)…'
                          : `Message ${modeTitle} or paste a screenshot…`
            }
            className={`flex-1 resize-none overflow-y-auto bg-transparent px-1 py-2 text-sm text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none max-h-48 disabled:opacity-50 disabled:cursor-not-allowed ${
              preferredLanguage === 'bn' ? 'font-bangla' : ''
            }`}
          />
        </div>

        {/* Bottom Action Strip: Active Tool Toggles + Inline Model & Core Selector + Send/Stop */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--flux-border)]/50 min-w-0">
          {/* Left Quick Pills: Web Search & Deep Solve (compact, toggleable in 1 click) */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleWebSearchToggle}
              disabled={isStreaming || guestLocked}
              aria-pressed={!isGuest && effectiveWebSearch}
              title={
                isGuest
                  ? 'Web Search is locked in Guest Mode — sign in with Google to unlock'
                  : isAutoOnlyWebSearch
                    ? 'Live Web Search auto-enabled for current-events query (click to disable for this draft)'
                    : effectiveWebSearch
                      ? 'Web Search ON: Ground answers with live Google Search sources (click to turn off)'
                      : 'Enable live Google Web Search grounding with clickable sources'
              }
              className={`flux-interactive inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                !isGuest && effectiveWebSearch
                  ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_16px_-6px_rgba(56,189,248,0.65)]'
                  : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Web Search</span>
              {isGuest && <Lock className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />}
            </button>

            {showDeepSolveOption && (
              <button
                type="button"
                onClick={handleDeepSolveToggle}
                disabled={(!isGuest && !canUseDeepSolve) || isStreaming || guestLocked}
                aria-pressed={!isGuest && effectiveDeepSolve}
                title={
                  isGuest
                    ? 'Deep Solve is locked in Guest Mode — sign in with Google to unlock'
                    : !canUseDeepSolve
                      ? 'Deep Solve requires Admin or Premium heavy reasoning access'
                      : isAutoOnlyDeepSolve
                        ? 'Deep Solve auto-enabled for detected CP problem statement (click to disable for this draft)'
                        : effectiveDeepSolve
                          ? 'Deep Solve ON: Heavy reasoning & sample verification active (click to turn off)'
                          : 'Enable Deep Solve: Heavy reasoning & adversarial sample verifier'
                }
                className={`flux-interactive inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap shrink-0 ${
                  isGuest
                    ? 'cursor-pointer border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
                    : !canUseDeepSolve
                      ? 'opacity-45 cursor-not-allowed border-[var(--flux-border)] text-[var(--flux-ink-muted)] bg-[var(--flux-surface-muted)]/60'
                      : effectiveDeepSolve
                        ? 'cursor-pointer border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_16px_-6px_rgba(0,240,255,0.7)]'
                        : 'cursor-pointer border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Deep Solve</span>
                {isGuest && <Lock className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />}
              </button>
            )}

            {isGuest && guestUsage && (
              <span
                title={`Guest Mode: ${guestUsage.remaining} of ${guestUsage.limit} free messages remaining`}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold border tabular-nums whitespace-nowrap ${
                  guestUsage.locked || guestUsage.remaining <= 0
                    ? 'border-rose-500/60 bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-200'
                    : guestUsage.remaining <= 5
                      ? 'border-amber-500/60 bg-amber-50 dark:bg-amber-950 text-amber-800 dark:text-amber-200'
                      : 'border-[var(--flux-accent-border)] bg-[var(--flux-surface-solid)] text-[var(--flux-ink-secondary)]'
                }`}
              >
                <span className="hidden xs:inline">Guest ·</span>
                <span>
                  {guestUsage.remaining} / {guestUsage.limit} left
                </span>
              </span>
            )}

            {!isGuest && onToggleVisualizeDryRun && (activeMode === 'cse' || visualizeDryRunEnabled) && (
              <button
                type="button"
                onClick={onToggleVisualizeDryRun}
                disabled={isStreaming}
                aria-pressed={visualizeDryRunEnabled}
                aria-label="Visualize Dry-Run"
                title={
                  visualizeDryRunEnabled
                    ? 'Visualize Dry-Run ON: Includes an interactive step-by-step DP table, tree, or graph visualizer alongside clean C++20 code'
                    : 'Visualize Dry-Run OFF: Click to emit an interactive step-by-step DP/Tree/Graph dry-run alongside your C++20 solution'
                }
                className={`flux-interactive inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  visualizeDryRunEnabled
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_16px_-6px_rgba(0,240,255,0.7)]'
                    : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                <Activity className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Visualize Dry-Run</span>
              </button>
            )}

            {!isGuest &&
              onToggleAnswerOnlyFromNotes &&
              (activeMode === 'study' ||
                answerOnlyFromNotes ||
                attachments.some((att) => att.type === 'study_brain')) && (
                <button
                  type="button"
                  onClick={onToggleAnswerOnlyFromNotes}
                  disabled={isStreaming}
                  aria-pressed={answerOnlyFromNotes}
                  aria-label="Answer only from my notes"
                  title={
                    answerOnlyFromNotes
                      ? 'Answer only from my notes ON: Uses only your Study Brain notes with [Book name, p. X] citations, or says "I could not find this in your notes."'
                      : 'Answer only from my notes OFF: Click to restrict Std Arther strictly to your saved notes'
                  }
                  className={`flux-interactive inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    answerOnlyFromNotes
                      ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_16px_-6px_rgba(0,240,255,0.65)]'
                      : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Answer only from my notes</span>
                </button>
              )}

            {!isGuest && onToggleExamMode && (activeMode === 'study' || examMode) && (
              <button
                type="button"
                onClick={onToggleExamMode}
                disabled={isStreaming}
                aria-pressed={examMode}
                aria-label="Exam mode"
                title={
                  examMode
                    ? 'Exam mode ON: Answers like a university exam script (Definition, Steps, Final Answer, Diagram description if needed)'
                    : 'Exam mode OFF: Click for marks-style university exam answers in Study mode'
                }
                className={`flux-interactive inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  examMode
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_16px_-6px_rgba(0,240,255,0.65)]'
                    : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                <GraduationCap className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Exam mode</span>
              </button>
            )}

            {!isGuest && onToggleBanglaSimple && (activeMode === 'study' || banglaSimple) && (
              <button
                type="button"
                onClick={onToggleBanglaSimple}
                disabled={isStreaming}
                aria-pressed={banglaSimple}
                aria-label="Explain in simple Bangla"
                title={
                  banglaSimple
                    ? 'Simple Bangla ON: Explains in simple Bangla while keeping formulas and technical terms in English'
                    : 'Simple Bangla OFF: Click to explain in simple Bangla with English formulas & technical terms'
                }
                className={`flux-interactive inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  banglaSimple
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_16px_-6px_rgba(0,240,255,0.65)]'
                    : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                <Languages className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="font-bangla">বাংলা</span>
              </button>
            )}
          </div>

          {/* Right Controls: Answer Style Pill + Inline Core & Model Selector Dropdown + Send / Stop */}
          <div className="flex items-center gap-1.5 sm:gap-2 ml-auto min-w-0 max-w-full shrink-0">
            <div ref={answerStyleRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setPdfPopoverOpen(false);
                  setSelectorOpen(false);
                  setAnswerStyleOpen((prev) => !prev);
                }}
                disabled={isStreaming || guestLocked}
                aria-expanded={answerStyleOpen}
                aria-haspopup="menu"
                aria-label={`Answer style: ${ANSWER_STYLE_LABELS[effectiveAnswerStyle]}`}
                title={`Answer style: ${ANSWER_STYLE_LABELS[effectiveAnswerStyle]} (Brief / Normal${isGuest ? ' · Detailed locked' : ' / Detailed'})`}
                className={`flux-interactive inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                  answerStyleOpen || effectiveAnswerStyle !== 'normal'
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_14px_-6px_var(--flux-accent-glow)]'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{ANSWER_STYLE_LABELS[effectiveAnswerStyle]}</span>
                <ChevronDown
                  className={`w-3 h-3 shrink-0 opacity-75 transition-transform ${
                    answerStyleOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              <AnimatePresence>
                {answerStyleOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.97 }}
                    transition={{ duration: 0.15, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                    role="menu"
                    aria-label="Answer style"
                    className="flux-popover-solid absolute bottom-full right-0 mb-2.5 w-[240px] max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 z-50 space-y-1"
                  >
                    <div className="px-2 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                      Answer style
                    </div>
                    {ANSWER_STYLE_OPTIONS.map((opt) => {
                      const lockedInGuest = isGuest && opt.id === 'detailed';
                      const active = !lockedInGuest && effectiveAnswerStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setAnswerStyleOpen(false);
                            if (lockedInGuest) {
                              onRequestGuestUnlock?.('Detailed Answer Mode');
                              return;
                            }
                            onChangeAnswerStyle?.(opt.id);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left transition-colors cursor-pointer border ${
                            active
                              ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                              : lockedInGuest
                                ? 'border-transparent text-[var(--flux-ink-muted)] hover:bg-[var(--flux-surface-muted)]'
                                : 'border-transparent text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{opt.label}</div>
                            <div className="text-[10px] text-[var(--flux-ink-muted)] truncate">
                              {lockedInGuest ? 'Sign in with Google to unlock' : opt.desc}
                            </div>
                          </div>
                          {lockedInGuest ? (
                            <Lock className="w-3.5 h-3.5 shrink-0 text-[var(--flux-ink-muted)]" aria-hidden="true" />
                          ) : active ? (
                            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          ) : null}
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <div ref={selectorRef} className="relative min-w-0">
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setPdfPopoverOpen(false);
                  setAnswerStyleOpen(false);
                  setSelectorOpen((prev) => !prev);
                }}
                disabled={isStreaming || guestLocked}
                aria-expanded={selectorOpen}
                aria-haspopup="menu"
                title={
                  isGuest
                    ? 'Locked to Auto in Guest Mode — sign in to switch Syntrax Engines'
                    : 'Select Syntrax Engine'
                }
                className={`flux-interactive inline-flex items-center gap-1.5 max-w-full px-2.5 py-1.5 rounded-full text-xs font-medium border flux-focus-ring cursor-pointer disabled:opacity-45 ${
                  selectorOpen || effectiveActiveMode !== 'auto'
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] shadow-[0_0_14px_-6px_var(--flux-accent-glow)]'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor: activeCoreColor,
                    boxShadow: `0 0 8px ${activeCoreColor}`,
                  }}
                />
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="max-w-[140px] sm:max-w-[180px] truncate">{conciseSelectorLabel}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 opacity-75 transition-transform ${
                    selectorOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              <AnimatePresence>
                {selectorOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.97 }}
                    transition={{ duration: 0.15, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                    role="menu"
                    aria-label="Syntrax Engine Selector"
                    className="flux-popover-solid absolute bottom-full right-0 mb-2.5 w-[272px] max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto rounded-2xl p-2 z-50 space-y-2"
                  >
                    {/* Syntrax Engine Selector (synced with left sidebar) */}
                    <div className="space-y-1">
                      <div className="px-2 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                        Syntrax Engine
                      </div>
                      <div className="space-y-1">
                        {COMPOSER_ENGINE_IDS.map((modeId) => {
                          const Icon = CORE_ICONS[modeId];
                          const dotColor = CORE_IDENTITY_COLORS[modeId];
                          const lockedInGuest = isGuest && modeId !== 'auto';
                          const isSelected = effectiveActiveMode === modeId;
                          const label =
                            modeId === 'auto'
                              ? AUTO_MODE.displayName
                              : LAYERS[modeId].displayName;
                          const subtitle =
                            modeId === 'auto'
                              ? 'Smart Technical Router'
                              : modeId === 'cse'
                                ? 'CP/DSA · Dev · Security'
                                : 'Study · Exams · Research';
                          return (
                            <button
                              key={modeId}
                              type="button"
                              role="menuitemradio"
                              aria-checked={isSelected}
                              onClick={() => {
                                if (lockedInGuest) {
                                  setSelectorOpen(false);
                                  onRequestGuestUnlock?.(label);
                                  return;
                                }
                                onSelectMode?.(modeId);
                                setSelectorOpen(false);
                              }}
                              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-xs font-medium border transition-colors cursor-pointer ${
                                isSelected
                                  ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                                  : lockedInGuest
                                    ? 'border-transparent text-[var(--flux-ink-muted)] hover:bg-[var(--flux-surface-muted)]'
                                    : 'border-transparent text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] hover:text-[var(--flux-ink-primary)]'
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{
                                  backgroundColor: dotColor,
                                  boxShadow: isSelected ? `0 0 8px ${dotColor}` : 'none',
                                }}
                              />
                              <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-semibold">{label}</div>
                                <div className="text-[10px] text-[var(--flux-ink-muted)] truncate">
                                  {subtitle}
                                </div>
                              </div>
                              {lockedInGuest ? (
                                <Lock className="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
                              ) : isSelected ? (
                                <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                className="flux-tactile inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium rounded-xl bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-border-strong)] flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span className="hidden sm:inline">Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canSend || guestLocked}
                className="flux-tactile inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 shadow-[0_6px_22px_-6px_var(--flux-accent-glow)] flux-focus-ring whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <span>{guestLocked ? 'Locked' : 'Send'}</span>
                {guestLocked ? <Lock className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>
        </div>
        </form>
      </div>

      {/* Live Video-Only Camera Capture Modal (strictly audio: false) */}
      <CameraCaptureModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={handleCameraCapture}
      />
    </div>
  );
});
