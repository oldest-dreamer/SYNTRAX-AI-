import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { Plus } from 'lucide-react';
import { DEFAULT_ANSWER_STYLE, type AnswerStyle } from '../../config/prompts';
import {
  LAYERS,
  getModeDisplayName,
  type LayerId,
  type PreferredLanguageOption,
  type TierLimitConfig,
  type UserTier,
  type WorkspaceModeId,
} from '../../config/settings';
import { AppSidebar } from '../components/AppSidebar';
import { AppTopBar } from '../components/AppTopBar';
import { useAuth } from '../components/AuthContext';
import { ChatComposer } from '../components/ChatComposer';
import { ChatThread, type ChatMessageItem } from '../components/ChatThread';
import { CommandPalette } from '../components/CommandPalette';
import { ConversationPrintView } from '../components/ConversationPrintView';
import { GuestLockoutOverlay, GuestUnlockModal } from '../components/GuestGateModals';
import { OnboardingFlow, type OnboardingStage } from '../components/OnboardingFlow';
import { SettingsModal } from '../components/SettingsModal';
import { SignInModal } from '../components/SignInModal';
import { STARTER_PROMPTS, type StarterPromptCard } from '../components/starterPrompts';
import { ToolsDrawer, type ToolTabId } from '../components/ToolsDrawer';
import {
  BurstRateLimitError,
  DailyLimitReachedError,
  GuestLimitReachedError,
  auditAssistantResponse,
  extractQuestionsFromScannedPages,
  looksLikeFullCpStatement,
  requestRouteIntent,
  streamChatReply,
  type AuditAssistantResponseResult,
  type ChatApiMessage,
  type ChatContextAttachment,
  type ChatImageAttachment,
  type ChatImageMetadata,
  type ChatVideoAttachment,
  type ChatYouTubeAttachment,
  type ExtractedExamQuestion,
  type StreamDoneUsage,
  type StudyBrainChatFileRef,
} from '../lib/chatApi';
import {
  loadUserProfilePreferences,
  saveUserProfilePreferences,
} from '../lib/firebase';
import {
  loadUserLearningProfile,
  preferredLanguageToProfileLanguage,
  profileLanguageToPreferredLanguage,
  readLocalLearningProfile,
  saveUserAnswerStyle,
  saveUserLearningProfile,
  toUserProfilePayload,
  writeLocalLearningProfile,
  type UserLearningProfile,
} from '../lib/profileClient';
import { listStudyBrainFiles, saveStudyBrainFile } from '../lib/studyBrainClient';
import {
  autoSearchStudyBrainVault,
  getStudyBrainBudgetForQuery,
  retrieveForAttachedStudyBrainFiles,
} from '../lib/studyBrainSearch';
import {
  MAX_VISION_EXTRACT_PAGES,
  SCANNED_RENDER_DEFAULT_QUALITY,
  SCANNED_RENDER_DEFAULT_SCALE,
  alignQuestionsToReferenceBooks,
  buildPdfStudyChatAttachmentsHybridAsync,
  clampPdfPageRange,
  formatActiveExamSheetAttachment,
  getDefaultQuestionPageRange,
  getPageNumbersInRange,
  getReferenceSourceKind,
  indexLocalStudyFile,
  isPageRangeScanned,
  loadSessionPdfStudyDocs,
  removeIndexedPdfDoc,
  renderPdfPagesToJpeg,
  resolveHistoryAwareBookSearchQuery,
  runQuestionToBookAlignmentPipeline,
  updateIndexedPdfSourceKind,
  type IndexedPdfDocument,
  type IndexedStudyUploadResult,
  type PdfIndexingProgress,
  type PdfPageRange,
  type PdfStudySlot,
  type ReferenceSourceKind,
} from '../lib/pdfStudyEngine';
import {
  generateStudySuite,
  type QuickQuizData,
} from '../lib/studySuiteClient';
import {
  buildConversationMarkdownExport,
  createThreadId,
  deleteUserThread,
  generateSmartThreadTitle,
  getUserThread,
  layerIdToThreadCoreUsed,
  listUserThreads,
  renameUserThread,
  saveUserThread,
  sortThreads,
  threadCoreToWorkspaceMode,
  threadCoreUsedToLayerId,
  togglePinUserThread,
  workspaceModeToThreadCore,
  type SavedThreadRecord,
  type StoredThreadMessage,
} from '../lib/threadClient';

const LOCAL_ONBOARDING_KEY = 'flux_ai_onboarding_completed';
const LOCAL_PREFS_KEY = 'flux_ai_user_prefs';
const LOCAL_AUTO_SEARCH_STUDY_BRAIN_KEY = 'flux_ai_study_brain_auto_search_opt_in';
const LOCAL_NOTES_ONLY_STUDY_BRAIN_KEY = 'flux_ai_study_brain_notes_only';
const LOCAL_NEX_EXAM_MODE_KEY = 'flux_ai_nex_exam_mode';
const LOCAL_NEX_BANGLA_SIMPLE_KEY = 'flux_ai_nex_bangla_simple';
const STREAM_FLUSH_INTERVAL_MS = 60;
const MAX_COMPOSER_ATTACHMENTS = 6;
const MAX_COMPOSER_IMAGES = 4;
const DRAFT_SHEET_THREAD_KEY = '__draft__';

interface ActiveExamSheetCache {
  id: string;
  label: string;
  sourceKind: 'image' | 'scanned_pdf';
  images: ChatImageAttachment[];
  extractedQuestions: ExtractedExamQuestion[];
  truncatedWarning: string;
  cachedAt: number;
}

interface LocalUserPrefs {
  displayName: string;
  preferredLanguage: PreferredLanguageOption;
}

interface TierApiResponse {
  verifiedUid: string;
  isAnonymous: boolean;
  tier: UserTier;
  isAdmin: boolean;
  previewOverride?: UserTier | null;
  dailyUsed: number;
  dailyLimit: number | null;
  remaining: number | null;
  premiumEnabled: boolean;
  canPreviewTiers: boolean;
  limits: TierLimitConfig;
}

function readLocalPrefs(): LocalUserPrefs {
  try {
    const raw = localStorage.getItem(LOCAL_PREFS_KEY);
    if (!raw) {
      return { displayName: '', preferredLanguage: 'auto' };
    }
    const parsed = JSON.parse(raw) as Partial<LocalUserPrefs>;
    const lang = parsed.preferredLanguage;
    return {
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName.slice(0, 100) : '',
      preferredLanguage:
        lang === 'en' || lang === 'bn' || lang === 'auto' ? lang : 'auto',
    };
  } catch {
    return { displayName: '', preferredLanguage: 'auto' };
  }
}

function writeLocalPrefs(prefs: LocalUserPrefs): void {
  try {
    localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function isLocalOnboardingComplete(): boolean {
  try {
    return localStorage.getItem(LOCAL_ONBOARDING_KEY) === 'true';
  } catch {
    return false;
  }
}

function markLocalOnboardingComplete(): void {
  try {
    localStorage.setItem(LOCAL_ONBOARDING_KEY, 'true');
  } catch {
    // Ignore storage errors.
  }
}

function readAutoSearchStudyBrainPref(): boolean {
  try {
    return localStorage.getItem(LOCAL_AUTO_SEARCH_STUDY_BRAIN_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeAutoSearchStudyBrainPref(enabled: boolean): void {
  try {
    localStorage.setItem(LOCAL_AUTO_SEARCH_STUDY_BRAIN_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors.
  }
}

function readNotesOnlyStudyBrainPref(): boolean {
  try {
    return localStorage.getItem(LOCAL_NOTES_ONLY_STUDY_BRAIN_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeNotesOnlyStudyBrainPref(enabled: boolean): void {
  try {
    localStorage.setItem(LOCAL_NOTES_ONLY_STUDY_BRAIN_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors.
  }
}

function readNexExamModePref(): boolean {
  try {
    return localStorage.getItem(LOCAL_NEX_EXAM_MODE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeNexExamModePref(enabled: boolean): void {
  try {
    localStorage.setItem(LOCAL_NEX_EXAM_MODE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors.
  }
}

function readNexBanglaSimplePref(): boolean {
  try {
    return localStorage.getItem(LOCAL_NEX_BANGLA_SIMPLE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeNexBanglaSimplePref(enabled: boolean): void {
  try {
    localStorage.setItem(LOCAL_NEX_BANGLA_SIMPLE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors.
  }
}

function createMessageId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function WorkspacePage() {
  const {
    user,
    loading: authLoading,
    getVerifiedIdToken,
    isGuest,
    guestId,
    guestUsage,
    enterGuestMode,
    syncGuestUsage,
    handleGoogleSignIn,
    authActionPending,
  } = useAuth();
  const [activeMode, setActiveMode] = useState<WorkspaceModeId>('auto');
  const [autoPreviewLayer, setAutoPreviewLayer] = useState<LayerId>('cse');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [toolsOpen, setToolsOpen] = useState(false);

  const handleToggleSidebar = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileDrawerOpen((prev) => !prev);
    } else {
      setDesktopSidebarOpen((prev) => !prev);
    }
  }, []);
  const [activeToolsTab, setActiveToolsTab] = useState<ToolTabId>('codeforces');
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [guestUnlockOpen, setGuestUnlockOpen] = useState(false);
  const [guestUnlockFeature, setGuestUnlockFeature] = useState<string | null>(null);

  const guestLocked = !user && guestUsage.locked;

  const openGuestUnlock = useCallback((featureLabel?: string) => {
    setGuestUnlockFeature(featureLabel ?? null);
    setGuestUnlockOpen(true);
  }, []);

  const [prefs, setPrefs] = useState<LocalUserPrefs>(readLocalPrefs);
  const [learningProfile, setLearningProfile] = useState<UserLearningProfile>(() =>
    readLocalLearningProfile(readLocalPrefs().preferredLanguage)
  );
  const [onboardingStage, setOnboardingStage] = useState<OnboardingStage>(() =>
    isLocalOnboardingComplete() ? 'closed' : 'modal'
  );

  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [attachedContexts, setAttachedContexts] = useState<ChatContextAttachment[]>([]);
  const [attachedImages, setAttachedImages] = useState<ChatImageAttachment[]>([]);
  const [attachedVideo, setAttachedVideo] = useState<ChatVideoAttachment | null>(null);
  const [attachedYouTube, setAttachedYouTube] = useState<ChatYouTubeAttachment | null>(null);
  const [studyBrainFiles, setStudyBrainFiles] = useState<StudyBrainChatFileRef[]>([]);
  const [autoSearchStudyBrain, setAutoSearchStudyBrain] = useState<boolean>(
    readAutoSearchStudyBrainPref
  );
  const [answerOnlyFromNotes, setAnswerOnlyFromNotes] = useState<boolean>(
    readNotesOnlyStudyBrainPref
  );
  const [examMode, setExamMode] = useState<boolean>(readNexExamModePref);
  const [banglaSimple, setBanglaSimple] = useState<boolean>(readNexBanglaSimplePref);
  const [answerStyle, setAnswerStyle] = useState<AnswerStyle>(DEFAULT_ANSWER_STYLE);
  const [externalDraft, setExternalDraft] = useState<{ id: number; text: string } | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [tierInfo, setTierInfo] = useState<TierApiResponse | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [deepSolveEnabled, setDeepSolveEnabled] = useState(false);
  const [visualizeDryRunEnabled, setVisualizeDryRunEnabled] = useState(false);
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [questionPaperPdf, setQuestionPaperPdf] = useState<IndexedPdfDocument | null>(null);
  const [questionPageRange, setQuestionPageRange] = useState<PdfPageRange>({
    startPage: 1,
    endPage: 2,
  });
  const [referenceBookPdfs, setReferenceBookPdfs] = useState<IndexedPdfDocument[]>([]);
  const [pdfIndexingProgress, setPdfIndexingProgress] = useState<PdfIndexingProgress | null>(null);
  const [pdfIndexingError, setPdfIndexingError] = useState<string | null>(null);
  const [activeExamSheet, setActiveExamSheet] = useState<ActiveExamSheetCache | null>(null);
  const [rateLimitBanner, setRateLimitBanner] = useState<
    | { kind: 'burst'; retryUntilMs: number; message?: string }
    | { kind: 'daily'; dailyUsed: number; dailyLimit: number; message?: string }
    | null
  >(null);

  const [savedThreads, setSavedThreads] = useState<SavedThreadRecord[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [activeThreadTitle, setActiveThreadTitle] = useState('');
  const [activeThreadPinned, setActiveThreadPinned] = useState(false);
  const [pdfPrintJob, setPdfPrintJob] = useState<{
    title: string;
    activeMode: WorkspaceModeId;
    messages: ChatMessageItem[];
  } | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const printTriggeredRef = useRef(false);
  const printCleanupTimerRef = useRef<number | null>(null);
  const activeExamSheetByThreadRef = useRef<Map<string, ActiveExamSheetCache>>(new Map());
  const activeExamSheetRef = useRef<ActiveExamSheetCache | null>(null);
  activeExamSheetRef.current = activeExamSheet;

  const messagesRef = useRef<ChatMessageItem[]>([]);
  messagesRef.current = messages;

  const attachedContextsRef = useRef<ChatContextAttachment[]>([]);
  attachedContextsRef.current = attachedContexts;

  const attachedImagesRef = useRef<ChatImageAttachment[]>([]);
  attachedImagesRef.current = attachedImages;

  const attachedVideoRef = useRef<ChatVideoAttachment | null>(attachedVideo);
  attachedVideoRef.current = attachedVideo;

  const attachedYouTubeRef = useRef<ChatYouTubeAttachment | null>(attachedYouTube);
  attachedYouTubeRef.current = attachedYouTube;

  const studyBrainFilesRef = useRef<StudyBrainChatFileRef[]>(studyBrainFiles);
  studyBrainFilesRef.current = studyBrainFiles;

  const autoSearchStudyBrainRef = useRef<boolean>(autoSearchStudyBrain);
  autoSearchStudyBrainRef.current = autoSearchStudyBrain;

  const answerOnlyFromNotesRef = useRef<boolean>(answerOnlyFromNotes);
  answerOnlyFromNotesRef.current = answerOnlyFromNotes;

  const examModeRef = useRef<boolean>(examMode);
  examModeRef.current = examMode;

  const banglaSimpleRef = useRef<boolean>(banglaSimple);
  banglaSimpleRef.current = banglaSimple;

  const answerStyleRef = useRef<AnswerStyle>(answerStyle);
  answerStyleRef.current = answerStyle;

  const activeModeRef = useRef<WorkspaceModeId>(activeMode);
  activeModeRef.current = activeMode;

  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;

  const activeThreadTitleRef = useRef<string>(activeThreadTitle);
  activeThreadTitleRef.current = activeThreadTitle;

  const activeThreadPinnedRef = useRef<boolean>(activeThreadPinned);
  activeThreadPinnedRef.current = activeThreadPinned;

  const activeThreadHasCustomTitleRef = useRef<boolean>(false);

  const learningProfileRef = useRef<UserLearningProfile>(learningProfile);
  learningProfileRef.current = learningProfile;

  const deepSolveEnabledRef = useRef<boolean>(deepSolveEnabled);
  deepSolveEnabledRef.current = deepSolveEnabled;

  const visualizeDryRunEnabledRef = useRef<boolean>(visualizeDryRunEnabled);
  visualizeDryRunEnabledRef.current = visualizeDryRunEnabled;

  const webSearchEnabledRef = useRef<boolean>(webSearchEnabled);
  webSearchEnabledRef.current = webSearchEnabled;

  const isAdminRef = useRef<boolean>(false);
  isAdminRef.current = Boolean(tierInfo?.isAdmin);

  const questionPaperPdfRef = useRef<IndexedPdfDocument | null>(questionPaperPdf);
  questionPaperPdfRef.current = questionPaperPdf;

  const questionPageRangeRef = useRef<PdfPageRange>(questionPageRange);
  questionPageRangeRef.current = questionPageRange;

  const referenceBookPdfsRef = useRef<IndexedPdfDocument[]>(referenceBookPdfs);
  referenceBookPdfsRef.current = referenceBookPdfs;

  const isGuestRef = useRef<boolean>(isGuest);
  isGuestRef.current = isGuest;

  const guestIdRef = useRef<string>(guestId);
  guestIdRef.current = guestId;

  const guestLockedRef = useRef<boolean>(guestLocked);
  guestLockedRef.current = guestLocked;

  // Hydrate browser-cached PDF Study Engine documents (Slot A & Slot B) ONLY for signed-in users
  useEffect(() => {
    if (!user) {
      setQuestionPaperPdf(null);
      setReferenceBookPdfs([]);
      return;
    }
    let cancelled = false;
    void loadSessionPdfStudyDocs()
      .then(({ questionPaper, books }) => {
        if (!cancelled) {
          setQuestionPaperPdf(questionPaper);
          if (questionPaper) {
            setQuestionPageRange(getDefaultQuestionPageRange(questionPaper));
          }
          setReferenceBookPdfs(books);
        }
      })
      .catch(() => {
        // Ignore IndexedDB unavailability
      });
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  // Enforce strict ephemeral sandbox whenever Guest Mode is active
  useEffect(() => {
    if (!isGuest || user) {
      return;
    }
    setActiveMode('auto');
    setToolsOpen(false);
    setCommandPaletteOpen(false);
    setSettingsOpen(false);
    setDeepSolveEnabled(false);
    setVisualizeDryRunEnabled(false);
    setWebSearchEnabled(false);
    setAnswerOnlyFromNotes(false);
    setExamMode(false);
    setBanglaSimple(false);
    setAttachedContexts([]);
    setAttachedImages([]);
    setAttachedVideo(null);
    setAttachedYouTube(null);
    setActiveExamSheet(null);
    setAnswerStyle((prev) => (prev === 'detailed' ? 'normal' : prev));
  }, [isGuest, user]);

  // Immediately clear guest unlock modal upon real Google Sign-In
  useEffect(() => {
    if (user) {
      setGuestUnlockOpen(false);
      setGuestUnlockFeature(null);
    }
  }, [user]);

  const canUseDeepSolveRef = useRef<boolean>(false);
  canUseDeepSolveRef.current =
    !isGuest && (Boolean(tierInfo?.isAdmin) || tierInfo?.tier === 'premium');

  const handleNewChatRef = useRef<() => void>(() => {});
  const overlayStateRef = useRef({
    commandPaletteOpen: false,
    settingsOpen: false,
    signInOpen: false,
    guestUnlockOpen: false,
    mobileDrawerOpen: false,
    toolsOpen: false,
    onboardingModalOpen: false,
  });
  overlayStateRef.current = {
    commandPaletteOpen,
    settingsOpen,
    signInOpen,
    guestUnlockOpen,
    mobileDrawerOpen,
    toolsOpen,
    onboardingModalOpen: onboardingStage === 'modal' && !isGuest && !guestLocked,
  };

  // Global power-user keyboard shortcuts:
  // - Ctrl/Cmd + K: Toggle Command Palette
  // - Ctrl/Cmd + Shift + N: Start New Chat
  // - / (outside inputs): Focus chat composer
  // - Esc: Close any open modal or drawer
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      // Non-dismissible lockout gate: block all workspace keyboard shortcuts until sign-in
      if (guestLockedRef.current) {
        return;
      }
      const keyLower = event.key.toLowerCase();

      if ((event.metaKey || event.ctrlKey) && !event.altKey && keyLower === 'k') {
        event.preventDefault();
        if (isGuestRef.current) {
          openGuestUnlock('Search & Command Palette');
          return;
        }
        setCommandPaletteOpen((prev) => !prev);
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && keyLower === 'n') {
        event.preventDefault();
        setCommandPaletteOpen(false);
        setSettingsOpen(false);
        setMobileDrawerOpen(false);
        handleNewChatRef.current();
        window.setTimeout(() => {
          document.getElementById('flux-workspace-composer')?.focus();
        }, 30);
        return;
      }

      if (event.key === 'Escape') {
        const overlays = overlayStateRef.current;
        if (overlays.guestUnlockOpen) {
          event.preventDefault();
          setGuestUnlockOpen(false);
          return;
        }
        if (overlays.commandPaletteOpen) {
          event.preventDefault();
          setCommandPaletteOpen(false);
          return;
        }
        if (overlays.settingsOpen) {
          event.preventDefault();
          setSettingsOpen(false);
          return;
        }
        if (overlays.signInOpen) {
          event.preventDefault();
          setSignInOpen(false);
          return;
        }
        if (overlays.onboardingModalOpen) {
          event.preventDefault();
          setOnboardingStage('closed');
          return;
        }
        if (overlays.mobileDrawerOpen) {
          event.preventDefault();
          setMobileDrawerOpen(false);
          return;
        }
        if (overlays.toolsOpen) {
          event.preventDefault();
          setToolsOpen(false);
          return;
        }
        return;
      }

      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        const overlays = overlayStateRef.current;
        const anyModalOpen =
          overlays.guestUnlockOpen ||
          overlays.commandPaletteOpen ||
          overlays.settingsOpen ||
          overlays.signInOpen ||
          overlays.onboardingModalOpen;
        if (anyModalOpen) return;

        const active = document.activeElement as HTMLElement | null;
        const tag = active?.tagName?.toUpperCase() ?? '';
        const isTypingTarget =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          Boolean(active?.isContentEditable);
        if (isTypingTarget) return;

        const composerEl = document.getElementById('flux-workspace-composer') as HTMLTextAreaElement | null;
        if (composerEl) {
          event.preventDefault();
          composerEl.focus();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [openGuestUnlock]);

  // Mobile/Android smooth swipe-to-open & swipe-to-close sidebar touch gestures (< 768px)
  const sidebarTouchRef = useRef<{
    startX: number;
    startY: number;
    startedAt: number;
    mode: 'open' | 'close';
  } | null>(null);

  const handleWorkspaceTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (typeof window === 'undefined' || window.innerWidth >= 768) {
      sidebarTouchRef.current = null;
      return;
    }
    if (event.touches.length !== 1) {
      sidebarTouchRef.current = null;
      return;
    }
    const touch = event.touches[0];
    const isDrawerOpen = overlayStateRef.current.mobileDrawerOpen;

    // Ignore touches starting inside horizontally scrollable code/table/mermaid containers when closed
    if (!isDrawerOpen) {
      if (touch.clientX > 36) {
        sidebarTouchRef.current = null;
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('pre, table, input, textarea, [data-no-swipe]')) {
        sidebarTouchRef.current = null;
        return;
      }
      sidebarTouchRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startedAt: Date.now(),
        mode: 'open',
      };
    } else {
      sidebarTouchRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startedAt: Date.now(),
        mode: 'close',
      };
    }
  }, []);

  const handleWorkspaceTouchEnd = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    const gesture = sidebarTouchRef.current;
    sidebarTouchRef.current = null;
    if (!gesture || event.changedTouches.length === 0) return;

    const elapsed = Date.now() - gesture.startedAt;
    if (elapsed > 700) return;

    const touch = event.changedTouches[0];
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    // Require clear horizontal intent so vertical scrolling is never hijacked
    if (absDx < absDy * 1.45) return;

    if (gesture.mode === 'open' && dx >= 64) {
      setMobileDrawerOpen(true);
    } else if (gesture.mode === 'close' && dx <= -56) {
      setMobileDrawerOpen(false);
    }
  }, []);

  const handleWorkspaceTouchCancel = useCallback(() => {
    sidebarTouchRef.current = null;
  }, []);

  // Sync profile preferences, learning profile & onboarding status from Firestore when signed in
  useEffect(() => {
    let cancelled = false;

    async function syncUserProfile() {
      if (!user) {
        setAnswerStyle(DEFAULT_ANSWER_STYLE);
        answerStyleRef.current = DEFAULT_ANSWER_STYLE;
        return;
      }
      try {
        const [stored, storedLearning] = await Promise.all([
          loadUserProfilePreferences(user.uid),
          loadUserLearningProfile(user.uid),
        ]);
        if (cancelled) {
          return;
        }

        const resolvedAnswerStyle: AnswerStyle =
          storedLearning?.answerStyle ?? DEFAULT_ANSWER_STYLE;
        setAnswerStyle(resolvedAnswerStyle);
        answerStyleRef.current = resolvedAnswerStyle;

        const resolvedDisplayName =
          storedLearning?.displayName ||
          stored?.displayName ||
          user.displayName ||
          prefs.displayName;
        const resolvedPreferredLanguage: PreferredLanguageOption = storedLearning
          ? profileLanguageToPreferredLanguage(storedLearning.language)
          : stored?.preferredLanguage ?? prefs.preferredLanguage;

        if (stored || storedLearning) {
          const merged: LocalUserPrefs = {
            displayName: resolvedDisplayName,
            preferredLanguage: resolvedPreferredLanguage,
          };
          setPrefs(merged);
          writeLocalPrefs(merged);
        }

        if (storedLearning) {
          const syncedLearning: UserLearningProfile = {
            ...storedLearning,
            displayName: resolvedDisplayName,
            answerStyle: resolvedAnswerStyle,
          };
          setLearningProfile(syncedLearning);
          writeLocalLearningProfile(syncedLearning);
        } else if (stored) {
          setLearningProfile((prev) => {
            const next: UserLearningProfile = {
              ...prev,
              displayName: resolvedDisplayName,
              language: preferredLanguageToProfileLanguage(stored.preferredLanguage),
              answerStyle: resolvedAnswerStyle,
            };
            writeLocalLearningProfile(next);
            return next;
          });
        }

        if (stored?.onboardingCompleted) {
          markLocalOnboardingComplete();
          setOnboardingStage((prev) => (prev === 'modal' ? 'closed' : prev));
        }
      } catch (error) {
        console.error('[Syntrax AI] Unable to load profile preferences:', error);
      }
    }

    void syncUserProfile();
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  const refreshTierFromServer = useCallback(async () => {
    if (!user) {
      setTierInfo(null);
      return;
    }
    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        return;
      }
      const response = await fetch('/api/tier', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as TierApiResponse;
      setTierInfo(data);
    } catch {
      // Keep previous tier info on transient errors.
    }
  }, [getVerifiedIdToken, user]);

  // Fetch verified Admin/tier status immediately whenever Firebase Auth finishes loading or changes user
  useEffect(() => {
    if (authLoading) {
      return;
    }
    void refreshTierFromServer();
  }, [authLoading, refreshTierFromServer, user?.uid, user?.email, user?.emailVerified]);

  // Keep lightweight AI_STUDY_BRAIN file catalog synced for chat awareness via client Firebase Web SDK
  useEffect(() => {
    let cancelled = false;

    async function loadStudyBrainCatalog() {
      if (!user) {
        setStudyBrainFiles([]);
        return;
      }

      try {
        const loaded = await listStudyBrainFiles(user.uid);
        if (!cancelled) {
          setStudyBrainFiles(
            loaded.map((f) => ({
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
        }
      } catch (err) {
        console.warn('[Syntrax AI] Study Brain initial catalog sync warning:', err);
      }
    }

    if (!authLoading) {
      void loadStudyBrainCatalog();
    }
    return () => {
      cancelled = true;
    };
  }, [authLoading, user]);

  // Load saved cloud chat threads directly via client Firebase Web SDK on sign-in
  useEffect(() => {
    let cancelled = false;

    async function loadThreads() {
      if (!user) {
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        setSavedThreads([]);
        setThreadsLoading(false);
        setActiveThreadId(null);
        setActiveThreadTitle('');
        setActiveThreadPinned(false);
        activeThreadHasCustomTitleRef.current = false;
        return;
      }

      setThreadsLoading(true);
      try {
        const loaded = await listUserThreads(user.uid);
        if (!cancelled) {
          setSavedThreads(loaded);
        }
      } catch (err) {
        console.warn('[Syntrax AI] Could not load saved chat threads:', err);
      } finally {
        if (!cancelled) {
          setThreadsLoading(false);
        }
      }
    }

    if (!authLoading) {
      void loadThreads();
    }
    return () => {
      cancelled = true;
    };
  }, [authLoading, user]);

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, []);

  const scheduleThreadAutoSave = useCallback(
    (modeForTurn: WorkspaceModeId) => {
      const uid = user?.uid;
      if (!uid) {
        return;
      }

      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
      }

      const expectedThreadId = activeThreadIdRef.current;

      autoSaveTimerRef.current = window.setTimeout(() => {
        autoSaveTimerRef.current = null;

        // Abort save if user switched threads or cleared chat during the debounce window
        if (activeThreadIdRef.current !== expectedThreadId) {
          return;
        }

        const currentMessages = messagesRef.current;
        const persistable: StoredThreadMessage[] = currentMessages
          .filter(
            (m) =>
              !m.error &&
              !m.dailyLimit &&
              !m.isStreaming &&
              !m.isRouting &&
              m.content.trim().length > 0
          )
          .map((m) => {
            const coreUsed = m.role === 'assistant' ? layerIdToThreadCoreUsed(m.layer) : undefined;
            // Strip base64Data/previewUrl completely; persist only lightweight metadata (images, video, YouTube)
            const lightImageAttachments: ChatImageMetadata[] | undefined =
              m.role === 'user'
                ? m.imageAttachments && m.imageAttachments.length > 0
                  ? m.imageAttachments.slice(0, 4).map(({ name, mimeType, kind, url }) => ({
                      name,
                      mimeType,
                      kind: kind ?? (mimeType.startsWith('video/') ? 'video' : 'image'),
                      ...(url ? { url } : {}),
                    }))
                  : m.images && m.images.length > 0
                    ? m.images.slice(0, MAX_COMPOSER_IMAGES).map(({ name, mimeType }) => ({
                        name,
                        mimeType,
                        kind: 'image' as const,
                      }))
                    : undefined
                : undefined;

            return {
              id: m.id,
              role: m.role,
              content: m.content,
              ...(coreUsed ? { coreUsed } : {}),
              ...(m.role === 'assistant' && m.crisisAlert ? { crisisAlert: true } : {}),
              ...(m.role === 'assistant' &&
              typeof m.thinkingMs === 'number' &&
              Number.isFinite(m.thinkingMs)
                ? { thinkingMs: Math.round(m.thinkingMs) }
                : {}),
              ...(m.role === 'assistant' && m.deepSolve ? { deepSolve: true } : {}),
              ...(m.role === 'assistant' && m.webSearchUsed ? { webSearchUsed: true } : {}),
              ...(m.role === 'assistant' && Array.isArray(m.sources) && m.sources.length > 0
                ? { sources: m.sources.slice(0, 6) }
                : {}),
              ...(lightImageAttachments && lightImageAttachments.length > 0
                ? { attachments: lightImageAttachments }
                : {}),
              createdAt: m.createdAt ?? new Date().toISOString(),
            };
          });

        if (persistable.length === 0) {
          return;
        }

        const isNew = !expectedThreadId;
        const threadId = expectedThreadId ?? createThreadId();
        const firstUserMsg = persistable.find((m) => m.role === 'user');
        const resolvedTitle =
          activeThreadHasCustomTitleRef.current && activeThreadTitleRef.current.trim().length > 0
            ? activeThreadTitleRef.current.trim()
            : generateSmartThreadTitle(firstUserMsg?.content ?? persistable[0].content);

        if (isNew) {
          const draftSheet = activeExamSheetByThreadRef.current.get(DRAFT_SHEET_THREAD_KEY);
          if (draftSheet) {
            activeExamSheetByThreadRef.current.set(threadId, draftSheet);
            activeExamSheetByThreadRef.current.delete(DRAFT_SHEET_THREAD_KEY);
          }
          activeThreadIdRef.current = threadId;
          setActiveThreadId(threadId);
        }
        activeThreadTitleRef.current = resolvedTitle;
        setActiveThreadTitle(resolvedTitle);

        void saveUserThread(uid, {
          id: threadId,
          title: resolvedTitle,
          core: workspaceModeToThreadCore(modeForTurn),
          pinned: activeThreadPinnedRef.current,
          messages: persistable,
          isNew,
        })
          .then((savedRecord) => {
            setSavedThreads((prev) => {
              const existing = prev.find((t) => t.id === savedRecord.id);
              const mergedRecord: SavedThreadRecord = existing
                ? { ...savedRecord, createdAt: existing.createdAt }
                : savedRecord;
              return sortThreads([
                mergedRecord,
                ...prev.filter((t) => t.id !== savedRecord.id),
              ]);
            });
          })
          .catch((saveErr) => {
            console.warn('[Syntrax AI] Non-blocking thread auto-save warning:', saveErr);
          });
      }, 400);
    },
    [user?.uid]
  );

  const handleSwitchPreviewTier = useCallback(
    async (target: UserTier | 'reset') => {
      const token = await getVerifiedIdToken();
      if (!token) return;
      const response = await fetch('/api/tier/demo-switch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ tier: target }),
      });
      if (response.ok) {
        const data = (await response.json()) as TierApiResponse;
        setTierInfo(data);
      }
    },
    [getVerifiedIdToken]
  );

  const persistPreferences = useCallback(
    async (
      nextPrefs: {
        displayName: string;
        preferredLanguage: PreferredLanguageOption;
        learningProfile?: UserLearningProfile;
      },
      onboardingCompleted?: boolean
    ) => {
      const localBasic: LocalUserPrefs = {
        displayName: nextPrefs.displayName,
        preferredLanguage: nextPrefs.preferredLanguage,
      };
      setPrefs(localBasic);
      writeLocalPrefs(localBasic);
      if (onboardingCompleted) {
        markLocalOnboardingComplete();
      }

      const nextLearning: UserLearningProfile = nextPrefs.learningProfile
        ? {
            ...nextPrefs.learningProfile,
            displayName: nextPrefs.displayName,
            answerStyle: nextPrefs.learningProfile.answerStyle ?? answerStyleRef.current,
          }
        : {
            ...learningProfileRef.current,
            displayName: nextPrefs.displayName,
            language: preferredLanguageToProfileLanguage(nextPrefs.preferredLanguage),
            answerStyle: answerStyleRef.current,
          };
      setLearningProfile(nextLearning);
      writeLocalLearningProfile(nextLearning);

      if (user) {
        await Promise.all([
          saveUserProfilePreferences(user, {
            displayName: nextPrefs.displayName,
            preferredLanguage: nextPrefs.preferredLanguage,
            onboardingCompleted,
          }).catch((error) => {
            console.error('[Syntrax AI] Could not sync preferences to Firestore:', error);
          }),
          saveUserLearningProfile(user.uid, nextLearning),
        ]);
      }
    },
    [user]
  );

  const handleChangeAnswerStyle = useCallback(
    (nextStyle: AnswerStyle) => {
      if (isGuestRef.current && nextStyle === 'detailed') {
        openGuestUnlock('Detailed Answer Mode');
        return;
      }
      setAnswerStyle(nextStyle);
      answerStyleRef.current = nextStyle;
      if (isGuestRef.current) {
        return;
      }
      setLearningProfile((prev) => {
        const updated: UserLearningProfile = { ...prev, answerStyle: nextStyle };
        writeLocalLearningProfile(updated);
        return updated;
      });
      if (user?.uid) {
        void saveUserAnswerStyle(user.uid, nextStyle).catch((error) => {
          console.error('[Syntrax AI] Could not save answer style to Firestore:', error);
        });
      }
    },
    [openGuestUnlock, user?.uid]
  );

  const executeChatTurn = useCallback(
    async (
      historyForApi: ChatApiMessage[],
      assistantId: string,
      latestPrompt: string,
      explicitMode?: WorkspaceModeId,
      attachmentsForTurn?: ChatContextAttachment[],
      imagesForTurn?: ChatImageAttachment[],
      deepSolveForTurn?: boolean,
      webSearchForTurn?: boolean,
      extraTurnOptions?: {
        video?: ChatVideoAttachment | null;
        youtubeUrl?: string | null;
      }
    ) => {
      const isGuestTurn = !user && isGuestRef.current;
      if (isGuestTurn && guestLockedRef.current) {
        setMessages((prev) => prev.filter((m) => m.id !== assistantId));
        return;
      }

      const rawModeForTurn: WorkspaceModeId = isGuestTurn
        ? 'auto'
        : (explicitMode ?? activeModeRef.current);
      const modeForTurn: WorkspaceModeId = rawModeForTurn === 'wellness' ? 'auto' : rawModeForTurn;

      let token: string | null = null;
      if (!isGuestTurn) {
        token = await getVerifiedIdToken();
        if (!token) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    isRouting: false,
                    isStreaming: false,
                    error: 'Please sign in with Google or continue as a guest to send messages.',
                  }
                : m
            )
          );
          setSignInOpen(true);
          return;
        }
      }

      streamAbortRef.current?.abort();
      const abortController = new AbortController();
      streamAbortRef.current = abortController;
      setIsStreaming(true);

      // 60ms delta batching buffer to prevent per-byte React/Markdown re-renders on long code streams
      let pendingDelta = '';
      let flushTimer: number | null = null;

      const flushPendingDelta = () => {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (!pendingDelta) {
          return;
        }
        const chunk = pendingDelta;
        pendingDelta = '';
        const nowMs = Date.now();
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  deepSolvePhase: null,
                  thinkingMs:
                    m.thinkingMs ??
                    (typeof m.thinkingStartedAt === 'number'
                      ? Math.max(0, nowMs - m.thinkingStartedAt)
                      : undefined),
                  content: m.content + chunk,
                }
              : m
          )
        );
      };

      const scheduleDeltaFlush = () => {
        if (flushTimer !== null) {
          return;
        }
        flushTimer = window.setTimeout(() => {
          flushTimer = null;
          flushPendingDelta();
        }, STREAM_FLUSH_INTERVAL_MS);
      };

      try {
        // 1. Dynamically run Hybrid BM25 + Semantic Embeddings (RRF top 6) retrieval for attached
        //    Study Brain files (disabled completely in ephemeral Guest Mode)
        let resolvedAttachments = isGuestTurn
          ? []
          : attachmentsForTurn
            ? [...attachmentsForTurn]
            : [];
        let resolvedImagesForTurn = isGuestTurn
          ? []
          : imagesForTurn
            ? [...imagesForTurn]
            : [];
        const strictNotesOnlyForTurn = isGuestTurn ? false : answerOnlyFromNotesRef.current;
        let studyBrainNoStrongMatch = false;
        const priorUserMessagesForRetrieval = historyForApi
          .slice(0, -1)
          .filter((m) => m.role === 'user')
          .map((m) => m.content);
        const effectiveBookSearchQuery = resolveHistoryAwareBookSearchQuery(
          latestPrompt,
          priorUserMessagesForRetrieval
        );

        const updateLiveStatus = (label: string) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    deepSolvePhase: label,
                  }
                : m
            )
          );
        };

        // Helper to update per-thread Active Exam Sheet cache in active session memory
        const turnThreadKey = activeThreadIdRef.current ?? DRAFT_SHEET_THREAD_KEY;
        const storeActiveExamSheet = (sheet: ActiveExamSheetCache) => {
          const currentKey = activeThreadIdRef.current ?? DRAFT_SHEET_THREAD_KEY;
          activeExamSheetByThreadRef.current.set(currentKey, sheet);
          if (currentKey !== turnThreadKey) {
            activeExamSheetByThreadRef.current.set(turnThreadKey, sheet);
          }
          setActiveExamSheet(sheet);
        };
        const mergeExtractedQuestionsIntoSheet = (
          sheetId: string,
          questions: ExtractedExamQuestion[],
          truncatedWarning: string
        ) => {
          if (questions.length === 0) return;
          const candidateKeys = Array.from(
            new Set([activeThreadIdRef.current ?? DRAFT_SHEET_THREAD_KEY, turnThreadKey])
          );
          for (const key of candidateKeys) {
            const existing = activeExamSheetByThreadRef.current.get(key);
            if (existing && existing.id === sheetId) {
              const updated: ActiveExamSheetCache = {
                ...existing,
                extractedQuestions: questions,
                truncatedWarning,
              };
              activeExamSheetByThreadRef.current.set(key, updated);
              const liveKey = activeThreadIdRef.current ?? DRAFT_SHEET_THREAD_KEY;
              if (key === liveKey) {
                setActiveExamSheet(updated);
              }
            }
          }
        };

        // 1a. Cache newly attached exam image(s) for multi-turn follow-up continuity
        const userAttachedImagesCount = resolvedImagesForTurn.length;
        let newlyCachedImageSheet: ActiveExamSheetCache | null = null;
        if (!isGuestTurn && userAttachedImagesCount > 0) {
          const sheetImages = resolvedImagesForTurn.slice(0, MAX_VISION_EXTRACT_PAGES);
          const primaryName = sheetImages[0]?.name || 'exam-sheet.jpg';
          const sheetLabel =
            sheetImages.length === 1
              ? primaryName
              : `${primaryName} (+${sheetImages.length - 1})`;
          newlyCachedImageSheet = {
            id: createMessageId('sheet'),
            label: sheetLabel,
            sourceKind: 'image',
            images: sheetImages,
            extractedQuestions: [],
            truncatedWarning: '',
            cachedAt: Date.now(),
          };
          storeActiveExamSheet(newlyCachedImageSheet);
        }

        // 1b. Automatic Per-Question Book Alignment Pipeline (Slot A + Slot B) OR single-slot PDF study packing
        const activeQuestionPaper = isGuestTurn ? null : questionPaperPdfRef.current;
        const activeReferenceBooks = isGuestTurn ? [] : referenceBookPdfsRef.current;
        if (!isGuestTurn && token && (activeQuestionPaper || activeReferenceBooks.length > 0)) {
          const alreadyHasPdfStudy = resolvedAttachments.some(
            (att) => att.type === 'pdf_question' || att.type === 'pdf_book'
          );
          if (!alreadyHasPdfStudy) {
            const currentRange = activeQuestionPaper
              ? clampPdfPageRange(
                  questionPageRangeRef.current,
                  activeQuestionPaper.totalPages
                )
              : { startPage: 1, endPage: 1 };

            if (activeQuestionPaper && activeReferenceBooks.length > 0) {
              // Full Automatic Per-Question Book Alignment Pipeline (Steps A -> B -> C -> D)
              const aligned = await runQuestionToBookAlignmentPipeline({
                questionPaper: activeQuestionPaper,
                pageRange: currentRange,
                books: activeReferenceBooks,
                userPrompt: latestPrompt,
                token,
                signal: abortController.signal,
                onProgress: updateLiveStatus,
              });
              if (abortController.signal.aborted) {
                return;
              }
              for (const pdfAtt of aligned.attachments) {
                if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                resolvedAttachments.push(pdfAtt);
              }
              if (aligned.fallbackImages.length > 0 && resolvedImagesForTurn.length === 0) {
                resolvedImagesForTurn = aligned.fallbackImages.slice(0, MAX_VISION_EXTRACT_PAGES);
              }
              if (aligned.extractedQuestions.length > 0 || aligned.renderedImages.length > 0) {
                const rangeSuffix =
                  currentRange.startPage === currentRange.endPage
                    ? ` (p.${currentRange.startPage})`
                    : ` (p.${currentRange.startPage}-${currentRange.endPage})`;
                storeActiveExamSheet({
                  id: createMessageId('sheet'),
                  label: `${activeQuestionPaper.title}${rangeSuffix}`,
                  sourceKind: 'scanned_pdf',
                  images: aligned.renderedImages.slice(0, MAX_VISION_EXTRACT_PAGES),
                  extractedQuestions: aligned.extractedQuestions,
                  truncatedWarning: aligned.truncatedWarning,
                  cachedAt: Date.now(),
                });
              }
            } else if (!activeQuestionPaper && newlyCachedImageSheet && activeReferenceBooks.length > 0) {
              // Exam photo attached alongside Reference Book(s): extract ALL visible questions & align to book
              updateLiveStatus('Reading Exam Sheet...');
              try {
                const visionResult = await extractQuestionsFromScannedPages({
                  token,
                  images: newlyCachedImageSheet.images.map((img, idx) => ({
                    base64Data: img.base64Data,
                    mimeType: img.mimeType,
                    pageNumber: idx + 1,
                    name: img.name,
                  })),
                  fileName: newlyCachedImageSheet.label,
                  signal: abortController.signal,
                });
                if (abortController.signal.aborted) {
                  return;
                }
                if (visionResult.questions.length > 0) {
                  mergeExtractedQuestionsIntoSheet(
                    newlyCachedImageSheet.id,
                    visionResult.questions,
                    visionResult.truncatedWarning
                  );
                  updateLiveStatus(
                    `Matching Questions to Book Pages (Matched 0 / ${visionResult.questions.length})...`
                  );
                  const aligned = alignQuestionsToReferenceBooks({
                    questions: visionResult.questions,
                    books: activeReferenceBooks,
                    questionPaperTitle: newlyCachedImageSheet.label,
                    extractionMethod: 'vision',
                    truncatedWarning: visionResult.truncatedWarning,
                    onQuestionProcessed: (_processed, matchedSoFar, total) => {
                      updateLiveStatus(
                        `Matching Questions to Book Pages (Matched ${matchedSoFar} / ${total})...`
                      );
                    },
                  });
                  for (const pdfAtt of aligned.attachments) {
                    if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                    resolvedAttachments.push(pdfAtt);
                  }
                  updateLiveStatus('Generating Exam-Ready Solutions...');
                } else {
                  const packed = await buildPdfStudyChatAttachmentsHybridAsync({
                    questionPaper: null,
                    books: activeReferenceBooks,
                    userPrompt: effectiveBookSearchQuery,
                    priorUserPrompts: priorUserMessagesForRetrieval,
                    token,
                    signal: abortController.signal,
                  });
                  for (const pdfAtt of packed.attachments) {
                    if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                    resolvedAttachments.push(pdfAtt);
                  }
                }
              } catch (extractErr) {
                if (abortController.signal.aborted) {
                  return;
                }
                console.warn('[Syntrax AI] Exam photo question extraction fallback:', extractErr);
                const packed = await buildPdfStudyChatAttachmentsHybridAsync({
                  questionPaper: null,
                  books: activeReferenceBooks,
                  userPrompt: effectiveBookSearchQuery,
                  priorUserPrompts: priorUserMessagesForRetrieval,
                  token,
                  signal: abortController.signal,
                });
                for (const pdfAtt of packed.attachments) {
                  if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                  resolvedAttachments.push(pdfAtt);
                }
              }
            } else {
              // Single-slot Question Paper or Reference Book(s)
              if (
                activeQuestionPaper &&
                resolvedImagesForTurn.length === 0 &&
                isPageRangeScanned(activeQuestionPaper, currentRange)
              ) {
                updateLiveStatus('Reading Question Paper...');
                try {
                  const targetPages = getPageNumbersInRange(
                    currentRange,
                    activeQuestionPaper.totalPages,
                    MAX_VISION_EXTRACT_PAGES
                  );
                  const renderedPages = await renderPdfPagesToJpeg(
                    activeQuestionPaper.id,
                    targetPages,
                    {
                      maxPages: MAX_VISION_EXTRACT_PAGES,
                      scale: SCANNED_RENDER_DEFAULT_SCALE,
                      jpegQuality: SCANNED_RENDER_DEFAULT_QUALITY,
                      labelPrefix: activeQuestionPaper.title.slice(0, 32),
                    }
                  );
                  if (renderedPages.length > 0) {
                    resolvedImagesForTurn = renderedPages;
                    const rangeSuffix =
                      currentRange.startPage === currentRange.endPage
                        ? ` (p.${currentRange.startPage})`
                        : ` (p.${currentRange.startPage}-${currentRange.endPage})`;
                    const scannedSheet: ActiveExamSheetCache = {
                      id: createMessageId('sheet'),
                      label: `${activeQuestionPaper.title}${rangeSuffix}`,
                      sourceKind: 'scanned_pdf',
                      images: renderedPages.slice(0, MAX_VISION_EXTRACT_PAGES),
                      extractedQuestions: [],
                      truncatedWarning: '',
                      cachedAt: Date.now(),
                    };
                    storeActiveExamSheet(scannedSheet);
                    // Non-blocking background extraction so follow-up turns also have the full extracted question JSON
                    void extractQuestionsFromScannedPages({
                      token,
                      images: scannedSheet.images.map((img, idx) => ({
                        base64Data: img.base64Data,
                        mimeType: img.mimeType,
                        pageNumber: targetPages[idx] ?? idx + 1,
                        name: img.name,
                      })),
                      fileName: activeQuestionPaper.fileName,
                      pageRange: `${currentRange.startPage}-${currentRange.endPage}`,
                    })
                      .then((visionRes) => {
                        mergeExtractedQuestionsIntoSheet(
                          scannedSheet.id,
                          visionRes.questions,
                          visionRes.truncatedWarning
                        );
                      })
                      .catch(() => {
                        // Cached rendered images remain available for follow-ups even if background OCR fails
                      });
                  }
                } catch (renderErr) {
                  console.warn('[Syntrax AI] Scanned question paper auto-render warning:', renderErr);
                }
                updateLiveStatus('Generating Exam-Ready Solutions...');
              }

              // If follow-up turn has a cached Active Sheet with extracted questions + Reference Books (no Slot A PDF),
              // align the cached questions to the Reference Books cleanly instead of generic keyword retrieval
              const cachedForBooks =
                !activeQuestionPaper &&
                userAttachedImagesCount === 0 &&
                activeReferenceBooks.length > 0
                  ? activeExamSheetRef.current
                  : null;
              if (cachedForBooks && cachedForBooks.extractedQuestions.length > 0) {
                const aligned = alignQuestionsToReferenceBooks({
                  questions: cachedForBooks.extractedQuestions,
                  books: activeReferenceBooks,
                  questionPaperTitle: cachedForBooks.label,
                  extractionMethod: 'vision',
                  truncatedWarning: cachedForBooks.truncatedWarning,
                });
                for (const pdfAtt of aligned.attachments) {
                  if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                  resolvedAttachments.push(pdfAtt);
                }
              } else {
                const packed = await buildPdfStudyChatAttachmentsHybridAsync({
                  questionPaper: activeQuestionPaper,
                  books: activeReferenceBooks,
                  userPrompt: effectiveBookSearchQuery,
                  priorUserPrompts: priorUserMessagesForRetrieval,
                  questionPageRange: activeQuestionPaper ? currentRange : undefined,
                  token,
                  signal: abortController.signal,
                });
                for (const pdfAtt of packed.attachments) {
                  if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                  resolvedAttachments.push(pdfAtt);
                }
              }
            }
          }
        }

        // 1c. Standalone exam photo (no Reference Book): kick off non-blocking background full-sheet extraction
        //     so all visible questions (e.g. Q1–Q7) are cached in session memory for follow-up turns
        if (
          !isGuestTurn &&
          token &&
          newlyCachedImageSheet &&
          newlyCachedImageSheet.extractedQuestions.length === 0 &&
          activeReferenceBooks.length === 0
        ) {
          const targetSheet = newlyCachedImageSheet;
          void extractQuestionsFromScannedPages({
            token,
            images: targetSheet.images.map((img, idx) => ({
              base64Data: img.base64Data,
              mimeType: img.mimeType,
              pageNumber: idx + 1,
              name: img.name,
            })),
            fileName: targetSheet.label,
          })
            .then((visionRes) => {
              mergeExtractedQuestionsIntoSheet(
                targetSheet.id,
                visionRes.questions,
                visionRes.truncatedWarning
              );
            })
            .catch(() => {
              // Cached image(s) remain attached in session memory even if background OCR fails
            });
        }

        // 1d. Follow-Up Continuity: if user didn't upload new images on this turn, automatically include
        //     the active thread's cached exam sheet (extracted question JSON + image reference)
        const cachedSheetForFollowUp =
          !isGuestTurn && userAttachedImagesCount === 0 && !activeQuestionPaper
            ? activeExamSheetRef.current
            : null;
        if (cachedSheetForFollowUp) {
          if (
            resolvedImagesForTurn.length === 0 &&
            cachedSheetForFollowUp.images.length > 0
          ) {
            resolvedImagesForTurn = cachedSheetForFollowUp.images.slice(
              0,
              MAX_VISION_EXTRACT_PAGES
            );
          }
          const alreadyHasQuestionContext = resolvedAttachments.some(
            (att) => att.type === 'pdf_question'
          );
          if (
            !alreadyHasQuestionContext &&
            cachedSheetForFollowUp.extractedQuestions.length > 0 &&
            resolvedAttachments.length < MAX_COMPOSER_ATTACHMENTS
          ) {
            const cachedSheetAtt = formatActiveExamSheetAttachment({
              label: cachedSheetForFollowUp.label,
              questions: cachedSheetForFollowUp.extractedQuestions,
              truncatedWarning: cachedSheetForFollowUp.truncatedWarning,
            });
            if (cachedSheetAtt) {
              resolvedAttachments.push(cachedSheetAtt);
            }
          }
        }

        if (!isGuestTurn && user?.uid && token) {
          const catalog = studyBrainFilesRef.current;
          const attachedStudyBrain = resolvedAttachments.filter(
            (att) => att.type === 'study_brain'
          );

          if (attachedStudyBrain.length > 0) {
            const matchedSummaries = attachedStudyBrain
              .map((att) => {
                const match =
                  (att.studyBrainFileId
                    ? catalog.find((f) => f.id === att.studyBrainFileId)
                    : undefined) ??
                  catalog.find((f) => f.title.slice(0, 80) === att.label);
                const fileId = att.studyBrainFileId ?? match?.id;
                if (!fileId) return null;
                return {
                  id: fileId,
                  updatedAt: match?.updatedAt ?? '',
                  shardCount: match?.shardCount ?? 0,
                };
              })
              .filter(
                (
                  item
                ): item is { id: string; updatedAt: string; shardCount: number } =>
                  item !== null
              );

            if (matchedSummaries.length > 0) {
              try {
                const retrievedMap = await retrieveForAttachedStudyBrainFiles({
                  uid: user.uid,
                  query: latestPrompt,
                  priorUserPrompts: priorUserMessagesForRetrieval,
                  files: matchedSummaries,
                  totalBudgetChars: getStudyBrainBudgetForQuery(effectiveBookSearchQuery),
                  idToken: token,
                  strictNotesOnly: strictNotesOnlyForTurn,
                  signal: abortController.signal,
                });

                let anyStrongMatch = false;
                const nextAttachments: ChatContextAttachment[] = [];
                for (const att of resolvedAttachments) {
                  if (att.type !== 'study_brain') {
                    nextAttachments.push(att);
                    continue;
                  }
                  const matchId =
                    att.studyBrainFileId ??
                    catalog.find((f) => f.title.slice(0, 80) === att.label)?.id;
                  const smart = matchId ? retrievedMap.get(matchId) : undefined;
                  if (smart) {
                    if (smart.hasStrongMatch) {
                      anyStrongMatch = true;
                    }
                    if (!strictNotesOnlyForTurn || (smart.hasStrongMatch && smart.content.trim())) {
                      nextAttachments.push({ ...att, content: smart.content });
                    }
                  } else if (!strictNotesOnlyForTurn) {
                    nextAttachments.push(att);
                  }
                }
                resolvedAttachments = nextAttachments;
                if (strictNotesOnlyForTurn && !anyStrongMatch) {
                  studyBrainNoStrongMatch = true;
                }
              } catch (retrieveErr) {
                console.warn('[Syntrax AI] Study Brain smart retrieval warning:', retrieveErr);
              }
            }
          } else if (
            (autoSearchStudyBrainRef.current || strictNotesOnlyForTurn) &&
            catalog.length > 0
          ) {
            const searchableCatalog = catalog
              .filter((f): f is StudyBrainChatFileRef & { id: string } => Boolean(f.id))
              .map((f) => ({
                id: f.id,
                title: f.title,
                subjectTag: f.subjectTag ?? '',
                updatedAt: f.updatedAt ?? '',
                shardCount: f.shardCount ?? 0,
              }));

            if (searchableCatalog.length > 0) {
              try {
                const autoHits = await autoSearchStudyBrainVault({
                  uid: user.uid,
                  query: effectiveBookSearchQuery,
                  files: searchableCatalog,
                  totalBudgetChars: getStudyBrainBudgetForQuery(effectiveBookSearchQuery),
                  idToken: token,
                  strictNotesOnly: strictNotesOnlyForTurn,
                  signal: abortController.signal,
                });

                for (const hit of autoHits) {
                  if (resolvedAttachments.length >= MAX_COMPOSER_ATTACHMENTS) break;
                  resolvedAttachments.push({
                    id: createMessageId('sb_auto'),
                    type: 'study_brain',
                    label: hit.label,
                    studyBrainFileId: hit.fileId,
                    content: hit.content,
                    isAutoRetrieved: true,
                  });
                }
                if (autoHits.length > 0) {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId
                        ? {
                            ...m,
                            thinkingContext: {
                              ...m.thinkingContext,
                              userMessage: latestPrompt,
                              hasStudyBrainContext: true,
                              hasToolContext: resolvedAttachments.some(
                                (att) => att.type === 'github' || att.type === 'web'
                              ),
                            },
                          }
                        : m
                    )
                  );
                } else if (strictNotesOnlyForTurn) {
                  studyBrainNoStrongMatch = true;
                }
              } catch (autoErr) {
                console.warn('[Syntrax AI] Auto-search Study Brain warning:', autoErr);
                if (strictNotesOnlyForTurn) {
                  studyBrainNoStrongMatch = true;
                }
              }
            } else if (strictNotesOnlyForTurn) {
              studyBrainNoStrongMatch = true;
            }
          } else if (strictNotesOnlyForTurn) {
            studyBrainNoStrongMatch = true;
          }
        } else if (strictNotesOnlyForTurn) {
          studyBrainNoStrongMatch = true;
        }

        if (abortController.signal.aborted) {
          return;
        }

        // 2. Route intent (include short attachment/image labels so Auto routes accurately)
        const routingMetaParts: string[] = [];
        if (resolvedAttachments.length > 0) {
          routingMetaParts.push(
            ...resolvedAttachments.map((att) => {
              const kind =
                att.type === 'github'
                  ? 'GitHub'
                  : att.type === 'pdf_question'
                    ? 'Question Paper PDF'
                    : att.type === 'pdf_book'
                      ? 'Reference Book PDF'
                      : att.type === 'study_brain' || att.type === 'drive'
                        ? 'Study Brain'
                        : 'Web';
              return `${kind} ${att.label}`;
            })
          );
        }
        if (resolvedImagesForTurn.length > 0) {
          routingMetaParts.push(
            ...resolvedImagesForTurn.map((img) => `Image ${img.name}`)
          );
        }
        if (extraTurnOptions?.video) {
          routingMetaParts.push(`Video ${extraTurnOptions.video.name}`);
        }
        if (extraTurnOptions?.youtubeUrl) {
          routingMetaParts.push(`YouTube ${extraTurnOptions.youtubeUrl}`);
        }

        const routingHint =
          routingMetaParts.length > 0
            ? `[Attached: ${routingMetaParts.join(', ')}]\n${latestPrompt}`
            : latestPrompt;

        const lastAssistantLayer = [...messagesRef.current]
          .reverse()
          .find((m) => m.role === 'assistant' && m.layer && m.id !== assistantId)?.layer;

        const routeResult =
          !isGuestTurn && token
            ? await requestRouteIntent({
                token,
                message: routingHint,
                manualMode: modeForTurn,
                currentLayer: lastAssistantLayer,
                signal: abortController.signal,
              })
            : {
                layer: 'study' as LayerId,
                complexity: 'standard' as const,
                language: /[\u0980-\u09FF]/.test(latestPrompt)
                  ? ('bangla' as const)
                  : ('english' as const),
              };

        if (abortController.signal.aborted) {
          return;
        }

        const shouldForceCseForCp =
          !isGuestTurn &&
          Boolean(deepSolveForTurn) &&
          canUseDeepSolveRef.current &&
          modeForTurn === 'auto' &&
          looksLikeFullCpStatement(latestPrompt);
        const resolvedLayer: LayerId = shouldForceCseForCp ? 'cse' : routeResult.layer;
        const useDeepSolveForTurn =
          !isGuestTurn &&
          Boolean(deepSolveForTurn) &&
          canUseDeepSolveRef.current &&
          resolvedLayer === 'cse';
        const resolvedComplexity = isGuestTurn
          ? 'standard'
          : useDeepSolveForTurn
            ? 'heavy'
            : routeResult.complexity;
        const guestSafeAnswerStyle: AnswerStyle = isGuestTurn
          ? answerStyleRef.current === 'brief'
            ? 'brief'
            : 'normal'
          : answerStyleRef.current;

        const uiResolvedLayer: 'cse' | 'study' | undefined =
          resolvedLayer === 'cse' || resolvedLayer === 'study' ? resolvedLayer : undefined;

        if (modeForTurn === 'auto') {
          setAutoPreviewLayer(resolvedLayer === 'cse' ? 'cse' : 'study');
        }

        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  layer: uiResolvedLayer,
                  deepSolve: useDeepSolveForTurn || undefined,
                  isRouting: false,
                  isStreaming: true,
                }
              : m
          )
        );

        // 3. Stream response from /api/chat with multi-provider zero-downtime failover
        await streamChatReply({
          token: isGuestTurn ? null : token,
          guestId: isGuestTurn ? guestIdRef.current : undefined,
          layer: resolvedLayer,
          selectedCore: modeForTurn,
          messages: historyForApi,
          attachments: !isGuestTurn && resolvedAttachments.length > 0 ? resolvedAttachments : undefined,
          images: !isGuestTurn && resolvedImagesForTurn.length > 0 ? resolvedImagesForTurn : undefined,
          video: !isGuestTurn ? (extraTurnOptions?.video ?? undefined) : undefined,
          youtubeUrl: !isGuestTurn ? (extraTurnOptions?.youtubeUrl ?? undefined) : undefined,
          studyBrainFiles: !isGuestTurn ? studyBrainFilesRef.current : undefined,
          complexity: resolvedComplexity,
          language: routeResult.language,
          preferredLanguage: isGuestTurn ? 'auto' : prefs.preferredLanguage,
          userProfile: !isGuestTurn ? toUserProfilePayload(learningProfileRef.current) : undefined,
          deepSolve: useDeepSolveForTurn,
          webSearch: isGuestTurn ? false : webSearchForTurn,
          answerOnlyFromNotes: strictNotesOnlyForTurn,
          studyBrainNoStrongMatch: isGuestTurn ? false : studyBrainNoStrongMatch,
          answerStyle: guestSafeAnswerStyle,
          explanationStyle: isGuestTurn ? undefined : learningProfileRef.current.explanationStyle,
          examMode: isGuestTurn ? false : examModeRef.current,
          banglaSimple: isGuestTurn ? false : banglaSimpleRef.current,
          visualizeDryRun:
            !isGuestTurn &&
            visualizeDryRunEnabledRef.current &&
            (resolvedLayer === 'cse' || activeModeRef.current === 'cse'),
          modelMode: isGuestTurn ? 'fast' : 'auto',
          signal: abortController.signal,
          onThinkingPing: () => {
            // Heartbeat keeps SSE connection alive while reasoning models think
          },
          onThinkingStatus: (label) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      deepSolvePhase: label,
                    }
                  : m
              )
            );
          },
          onPhase: () => {
            // Dynamic client phrase sequence + live 100ms timer stays active until first token
          },
          onCrisis: ({ crisisAlert, helplines }) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      crisisAlert,
                      crisisHelplines: helplines,
                    }
                  : m
              )
            );
          },
          onMeta: (meta) => {
            const nowMs = Date.now();
            const safeMetaLayer: 'cse' | 'study' | undefined =
              meta.layer === 'cse' || meta.layer === 'study' ? meta.layer : undefined;
            if (modeForTurn === 'auto' && safeMetaLayer) {
              setAutoPreviewLayer(safeMetaLayer);
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      layer: safeMetaLayer,
                      resolvedLane:
                        meta.resolvedLane === 'wellness'
                          ? 'nex'
                          : (meta.resolvedLane ?? m.resolvedLane),
                      resolvedLaneLabel:
                        meta.resolvedLane === 'wellness'
                          ? undefined
                          : (meta.resolvedLaneLabel ?? m.resolvedLaneLabel),
                      provider: undefined,
                      model: undefined,
                      isHeavyModel: undefined,
                      fallbackDowngraded: false,
                      deepSolve: meta.deepSolve ?? m.deepSolve,
                      thinkingMs:
                        typeof meta.thinkingMs === 'number'
                          ? meta.thinkingMs
                          : m.thinkingMs ??
                            (typeof m.thinkingStartedAt === 'number'
                              ? Math.max(0, nowMs - m.thinkingStartedAt)
                              : undefined),
                      crisisAlert: meta.crisisAlert ?? m.crisisAlert,
                      crisisHelplines: meta.crisisHelplines ?? m.crisisHelplines,
                    }
                  : m
              )
            );
          },
          onReset: () => {
            pendingDelta = '';
            if (flushTimer !== null) {
              window.clearTimeout(flushTimer);
              flushTimer = null;
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: '',
                      resolvedLane: undefined,
                      resolvedLaneLabel: undefined,
                      provider: undefined,
                      model: undefined,
                      isHeavyModel: undefined,
                      fallbackDowngraded: false,
                      thinkingMs: undefined,
                      attemptTrace: undefined,
                      sources: undefined,
                      webSearchUsed: undefined,
                      sampleVerification: undefined,
                    }
                  : m
              )
            );
          },
          onDelta: (deltaText) => {
            pendingDelta += deltaText;
            scheduleDeltaFlush();
          },
          onDone: (usage, serving) => {
            flushPendingDelta();
            const safeServingLayer: 'cse' | 'study' | undefined =
              serving?.layer === 'cse' || serving?.layer === 'study' ? serving.layer : undefined;
            if (modeForTurn === 'auto' && safeServingLayer) {
              setAutoPreviewLayer(safeServingLayer);
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      layer:
                        safeServingLayer ??
                        (m.layer === 'cse' || m.layer === 'study' ? m.layer : undefined),
                      resolvedLane:
                        serving?.resolvedLane === 'wellness'
                          ? 'nex'
                          : (serving?.resolvedLane ?? m.resolvedLane),
                      resolvedLaneLabel:
                        serving?.resolvedLane === 'wellness'
                          ? undefined
                          : (serving?.resolvedLaneLabel ?? m.resolvedLaneLabel),
                      provider: undefined,
                      model: undefined,
                      isHeavyModel: undefined,
                      fallbackDowngraded: false,
                      deepSolve: serving?.deepSolve ?? m.deepSolve,
                      deepSolvePhase: null,
                      sampleVerification:
                        serving?.sampleVerification ?? m.sampleVerification,
                      thinkingMs:
                        typeof serving?.thinkingMs === 'number'
                          ? serving.thinkingMs
                          : m.thinkingMs,
                      attemptTrace: undefined,
                      sources: serving?.sources ?? m.sources,
                      referenceImages: serving?.referenceImages ?? m.referenceImages,
                      webSearchUsed: serving?.webSearchUsed ?? m.webSearchUsed,
                      crisisAlert: serving?.crisisAlert ?? m.crisisAlert,
                      crisisHelplines: serving?.crisisHelplines ?? m.crisisHelplines,
                      isRouting: false,
                      isStreaming: false,
                    }
                  : m
              )
            );
            if (serving?.guestUsage) {
              syncGuestUsage(serving.guestUsage);
            }
            if (!isGuestTurn && usage) {
              setTierInfo((prev) =>
                prev
                  ? {
                      ...prev,
                      tier: usage.tier,
                      isAdmin: usage.isAdmin,
                      dailyUsed: usage.dailyUsed,
                      dailyLimit: usage.dailyLimit,
                      remaining: usage.remaining,
                    }
                  : prev
              );
            }
            if (!isGuestTurn) {
              scheduleThreadAutoSave(modeForTurn);
            }
          },
        });
      } catch (error) {
        flushPendingDelta();

        if (abortController.signal.aborted) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    isRouting: false,
                    isStreaming: false,
                  }
                : m
            )
          );
          return;
        }

        if (error instanceof BurstRateLimitError) {
          setRateLimitBanner({
            kind: 'burst',
            retryUntilMs: Date.now() + error.retryAfterSec * 1000,
            message: error.message,
          });
          // Keep chat thread clean without a raw error card and restore unsent prompt to composer
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === assistantId);
            if (idx === -1) return prev;
            const maybeUser = idx > 0 ? prev[idx - 1] : null;
            const isFreshUnansweredPair =
              idx === prev.length - 1 &&
              maybeUser?.role === 'user' &&
              maybeUser.content === latestPrompt;
            if (isFreshUnansweredPair) {
              return prev.slice(0, idx - 1);
            }
            return prev.filter((m) => m.id !== assistantId);
          });
          setExternalDraft({ id: Date.now(), text: latestPrompt });
          return;
        }

        if (error instanceof DailyLimitReachedError) {
          setRateLimitBanner({
            kind: 'daily',
            dailyUsed: error.payload.dailyUsed,
            dailyLimit: error.payload.dailyLimit,
            message: error.payload.message,
          });
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    isRouting: false,
                    isStreaming: false,
                    error: null,
                    dailyLimit: error.payload,
                  }
                : m
            )
          );
          setTierInfo((prev) =>
            prev
              ? {
                  ...prev,
                  dailyUsed: error.payload.dailyUsed,
                  dailyLimit: error.payload.dailyLimit,
                  remaining: 0,
                }
              : prev
          );
          return;
        }

        if (error instanceof GuestLimitReachedError) {
          syncGuestUsage({
            used: error.used,
            limit: error.limit,
            remaining: 0,
            locked: true,
          });
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === assistantId);
            if (idx === -1) return prev;
            const maybeUser = idx > 0 ? prev[idx - 1] : null;
            const isFreshUnansweredPair =
              idx === prev.length - 1 &&
              maybeUser?.role === 'user' &&
              maybeUser.content === latestPrompt;
            if (isFreshUnansweredPair) {
              return prev.slice(0, idx - 1);
            }
            return prev.filter((m) => m.id !== assistantId);
          });
          return;
        }

        const errMessage =
          error instanceof Error
            ? error.message
            : 'Could not complete this reply. Please try again.';

        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  isRouting: false,
                  isStreaming: false,
                  error: errMessage,
                }
              : m
          )
        );
      } finally {
        flushPendingDelta();
        if (streamAbortRef.current === abortController) {
          streamAbortRef.current = null;
        }
        setIsStreaming(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  deepSolvePhase: null,
                  isRouting: false,
                  isStreaming: false,
                }
              : m
          )
        );
      }
    },
    [getVerifiedIdToken, prefs.preferredLanguage, scheduleThreadAutoSave, syncGuestUsage, user]
  );

  const handleSendMessage = useCallback(
    (
      rawText: string,
      explicitMode?: WorkspaceModeId,
      explicitAttachments?: ChatContextAttachment[],
      options?: {
        deepSolve?: boolean;
        webSearch?: boolean;
      }
    ) => {
      if (guestLockedRef.current) {
        return;
      }

      const isGuestSend = !user && isGuestRef.current;
      const trimmedInput = rawText.trim();
      const imagesForTurn =
        !isGuestSend && !explicitAttachments && attachedImagesRef.current.length > 0
          ? [...attachedImagesRef.current]
          : [];
      const videoForTurn = !isGuestSend && !explicitAttachments ? attachedVideoRef.current : null;
      const youtubeForTurn = !isGuestSend && !explicitAttachments ? attachedYouTubeRef.current : null;

      const effectivePrompt =
        trimmedInput ||
        (videoForTurn
          ? 'Please analyze and summarize the attached video.'
          : youtubeForTurn
            ? 'Please summarize this YouTube video and highlight the key concepts with timestamps.'
            : imagesForTurn.length > 0
              ? 'Please analyze the attached image(s).'
              : '');

      if (!effectivePrompt || isStreaming) {
        return;
      }

      if (!user && !isGuestRef.current) {
        setPendingPrompt(effectivePrompt);
        setExternalDraft({ id: Date.now(), text: trimmedInput });
        setSignInOpen(true);
        return;
      }

      const rawModeForTurn: WorkspaceModeId = isGuestSend
        ? 'auto'
        : (explicitMode ?? activeModeRef.current);
      const modeForTurn: WorkspaceModeId = rawModeForTurn === 'wellness' ? 'auto' : rawModeForTurn;
      const attachmentsForTurn = isGuestSend
        ? []
        : explicitAttachments && explicitAttachments.length > 0
          ? explicitAttachments
          : attachedContextsRef.current.length > 0
            ? [...attachedContextsRef.current]
            : [];

      const mediaMetaForTurn: ChatImageMetadata[] = [
        ...imagesForTurn.map(({ name, mimeType }) => ({
          name,
          mimeType,
          kind: 'image' as const,
        })),
        ...(videoForTurn
          ? [
              {
                name: videoForTurn.name,
                mimeType: videoForTurn.mimeType,
                kind: 'video' as const,
              },
            ]
          : []),
        ...(youtubeForTurn
          ? [
              {
                name: youtubeForTurn.label,
                mimeType: 'text/uri-list',
                kind: 'youtube' as const,
                url: youtubeForTurn.url,
              },
            ]
          : []),
      ];

      const deepSolveForTurn =
        !isGuestSend &&
        canUseDeepSolveRef.current &&
        (typeof options?.deepSolve === 'boolean'
          ? options.deepSolve
          : (deepSolveEnabledRef.current && modeForTurn === 'cse') ||
            looksLikeFullCpStatement(effectivePrompt));
      const willStartDeepSolveImmediately =
        deepSolveForTurn &&
        (modeForTurn === 'cse' || looksLikeFullCpStatement(effectivePrompt));
      const webSearchForTurn: boolean | undefined = isGuestSend
        ? false
        : typeof options?.webSearch === 'boolean'
          ? options.webSearch
          : webSearchEnabledRef.current
            ? true
            : undefined;
      const hasVideoContext = Boolean(videoForTurn || youtubeForTurn);

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const userMessage: ChatMessageItem = {
        id: createMessageId('usr'),
        role: 'user',
        content: effectivePrompt,
        attachments: attachmentsForTurn.length > 0 ? attachmentsForTurn : undefined,
        images: imagesForTurn.length > 0 ? imagesForTurn : undefined,
        imageAttachments: mediaMetaForTurn.length > 0 ? mediaMetaForTurn : undefined,
        deepSolve: deepSolveForTurn || undefined,
        createdAt: nowIso,
      };
      const assistantId = createMessageId('ast');
      const assistantPlaceholder: ChatMessageItem = {
        id: assistantId,
        role: 'assistant',
        content: '',
        layer: modeForTurn === 'auto' ? undefined : modeForTurn,
        deepSolve: willStartDeepSolveImmediately || undefined,
        deepSolvePhase: null,
        thinkingStartedAt: nowMs,
        thinkingMs: undefined,
        attemptTrace: undefined,
        sources: undefined,
        webSearchUsed: undefined,
        isRouting: true,
        isStreaming: true,
        error: null,
        dailyLimit: null,
        createdAt: nowIso,
        thinkingContext: {
          userMessage: effectivePrompt,
          hasStudyBrainContext: attachmentsForTurn.some(
            (att) => att.type === 'study_brain' || att.type === 'drive'
          ),
          hasBookPdfContext:
            attachmentsForTurn.some(
              (att) => att.type === 'pdf_question' || att.type === 'pdf_book'
            ) ||
            Boolean(questionPaperPdfRef.current) ||
            referenceBookPdfsRef.current.length > 0,
          hasToolContext: attachmentsForTurn.some(
            (att) => att.type === 'github' || att.type === 'web'
          ),
          hasImageContext: imagesForTurn.length > 0,
          hasVideoContext,
          deepSolve: willStartDeepSolveImmediately,
          webSearch: webSearchForTurn,
        },
      };

      const priorApiHistory: ChatApiMessage[] = messagesRef.current
        .filter((m) => !m.error && !m.dailyLimit && m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content }));
      const nextHistory: ChatApiMessage[] = [
        ...priorApiHistory,
        { role: 'user', content: effectivePrompt },
      ];

      if (!explicitAttachments && attachmentsForTurn.length > 0) {
        // Keep attached Study Brain chips visible until the user explicitly removes them with ×
        setAttachedContexts((prev) =>
          prev.filter((att) => att.type === 'study_brain' || att.type === 'drive')
        );
      }
      if (imagesForTurn.length > 0) {
        setAttachedImages([]);
      }
      if (videoForTurn) {
        setAttachedVideo(null);
      }
      if (youtubeForTurn) {
        setAttachedYouTube(null);
      }
      setMessages((prev) => [...prev, userMessage, assistantPlaceholder]);
      void executeChatTurn(
        nextHistory,
        assistantId,
        effectivePrompt,
        modeForTurn,
        attachmentsForTurn.length > 0 ? attachmentsForTurn : undefined,
        imagesForTurn.length > 0 ? imagesForTurn : undefined,
        deepSolveForTurn,
        webSearchForTurn,
        {
          video: videoForTurn,
          youtubeUrl: youtubeForTurn?.url ?? null,
        }
      );
    },
    [executeChatTurn, isStreaming, user]
  );

  const handleUploadStudyPdf = useCallback(
    async (
      file: File,
      slot: PdfStudySlot,
      sourceKind?: ReferenceSourceKind
    ): Promise<IndexedStudyUploadResult | null> => {
      setPdfIndexingError(null);
      setPdfIndexingProgress({
        slot,
        fileName: file.name,
        indexedPages: 0,
        totalPages: 1,
      });
      try {
        const result = await indexLocalStudyFile(
          file,
          slot,
          (progress) => {
            setPdfIndexingProgress(progress);
          },
          sourceKind
        );
        if (result.kind === 'image') {
          if (attachedImagesRef.current.length >= MAX_COMPOSER_IMAGES) {
            setPdfIndexingError(
              `You already have ${MAX_COMPOSER_IMAGES} images attached — remove one before attaching another photo.`
            );
            return null;
          }
          setAttachedImages((prev) =>
            prev.length >= MAX_COMPOSER_IMAGES ? prev : [...prev, result.image]
          );
          return result;
        }
        if (slot === 'question') {
          setQuestionPaperPdf(result.doc);
          setQuestionPageRange(getDefaultQuestionPageRange(result.doc));
        } else {
          setReferenceBookPdfs((prev) => [...prev, result.doc]);
        }
        return result;
      } catch (err) {
        setPdfIndexingError(
          err instanceof Error
            ? err.message
            : 'Could not read this file in the browser. Please verify it is a valid PDF, DOCX, TXT, MD, CSV, or image.'
        );
        return null;
      } finally {
        setPdfIndexingProgress(null);
      }
    },
    []
  );

  const handleChangeQuestionPageRange = useCallback((nextRange: PdfPageRange) => {
    const qp = questionPaperPdfRef.current;
    if (!qp) {
      setQuestionPageRange(nextRange);
      return;
    }
    setQuestionPageRange(clampPdfPageRange(nextRange, qp.totalPages));
  }, []);

  const handleRemoveQuestionPaper = useCallback(() => {
    const current = questionPaperPdfRef.current;
    setQuestionPaperPdf(null);
    setQuestionPageRange({ startPage: 1, endPage: 2 });
    if (current) {
      void removeIndexedPdfDoc(current.id);
    }
  }, []);

  const handleRemoveReferenceBook = useCallback((bookId: string) => {
    setReferenceBookPdfs((prev) => prev.filter((b) => b.id !== bookId));
    void removeIndexedPdfDoc(bookId);
  }, []);

  const handleToggleReferenceSourceKind = useCallback(
    (bookId: string, nextKind: ReferenceSourceKind) => {
      setReferenceBookPdfs((prev) =>
        prev.map((doc) =>
          doc.id === bookId
            ? {
                ...doc,
                sourceKind: nextKind,
                chunks: doc.chunks.map((c) => ({ ...c, sourceKind: nextKind })),
              }
            : doc
        )
      );
      void updateIndexedPdfSourceKind(bookId, nextKind);
    },
    []
  );

  const handleClearActiveExamSheet = useCallback(() => {
    const key = activeThreadIdRef.current ?? DRAFT_SHEET_THREAD_KEY;
    activeExamSheetByThreadRef.current.delete(key);
    setActiveExamSheet(null);
  }, []);

  const handleSolveFromBook = useCallback(() => {
    const qp = questionPaperPdfRef.current;
    const books = referenceBookPdfsRef.current;
    if (!qp && books.length === 0) {
      return;
    }
    const rangeText = qp
      ? (() => {
          const clamped = clampPdfPageRange(questionPageRangeRef.current, qp.totalPages);
          return clamped.startPage === clamped.endPage
            ? `Page ${clamped.startPage} of ${qp.totalPages}`
            : `Pages ${clamped.startPage}–${clamped.endPage} of ${qp.totalPages}`;
        })()
      : '';

    const textbookDocs = books.filter((d) => getReferenceSourceKind(d) === 'book');
    const slideDocs = books.filter((d) => getReferenceSourceKind(d) === 'slides');
    const hasBothSources = textbookDocs.length > 0 && slideDocs.length > 0;
    const sourceTitles = books.map((b) => `"${b.title}"`).join(', ');

    const prompt =
      qp && hasBothSources
        ? `Align & solve all questions from "${qp.title}" (${rangeText}) by fusing BOTH the attached Textbook(s) (${textbookDocs.map((b) => `"${b.title}"`).join(', ')}) AND Lecture Slides (${slideDocs.map((s) => `"${s.title}"`).join(', ')}). Combine formal definitions, theorems, and proofs from the Textbook with [Book, p. XX] citations alongside professor-specific shortcuts, formulas, and exam hints from the Lecture Slides with [Slides, p. YY] citations. If any question is marked bookMatch: "none", note that clearly and solve it accurately from subject knowledge.`
        : qp && books.length > 0
          ? `Align & solve all questions from "${qp.title}" (${rangeText}) using the attached ${slideDocs.length > 0 ? 'Lecture Slides' : 'Reference Book(s)'} (${sourceTitles}). Prioritize exact definitions, formulas, and worked methods with ${slideDocs.length > 0 ? '[Slides, p. YY]' : '[Book, p. X]'} citations, and if any question is marked bookMatch: "none", note that clearly and solve it accurately from subject knowledge.`
          : qp
            ? `Solve all questions from "${qp.title}" (${rangeText}) clearly step by step with complete derivations and final answers.`
            : hasBothSources
              ? `Fuse the key concepts, formal definitions, proofs, and professor-specific exam shortcuts from the attached Textbook(s) (${textbookDocs.map((b) => `"${b.title}"`).join(', ')}) and Lecture Slides (${slideDocs.map((s) => `"${s.title}"`).join(', ')}) with exact [Book, p. XX] and [Slides, p. YY] citations.`
              : `Summarize the key concepts, formulas, and exam-ready points from the attached ${slideDocs.length > 0 ? 'Lecture Slides' : 'Reference Book(s)'} (${sourceTitles}) with exact ${slideDocs.length > 0 ? '[Slides, p. YY]' : '[Book, p. X]'} citations.`;

    const targetMode: WorkspaceModeId =
      activeModeRef.current === 'cse' ? 'cse' : 'study';
    handleSendMessage(prompt, targetMode);
  }, [handleSendMessage]);

  // Auto-dispatch queued prompt immediately after the user signs in or enters Guest Mode
  useEffect(() => {
    if (user || (isGuest && !guestLocked)) {
      setSignInOpen(false);
      if (pendingPrompt) {
        const queued = pendingPrompt;
        setPendingPrompt(null);
        setExternalDraft({ id: Date.now(), text: '' });
        handleSendMessage(queued);
      }
    }
  }, [user, isGuest, guestLocked, pendingPrompt, handleSendMessage]);

  const handleRegenerate = useCallback(
    (assistantMessageId: string) => {
      if (isStreaming || guestLockedRef.current) {
        return;
      }
      const list = messagesRef.current;
      const targetIndex = list.findIndex((m) => m.id === assistantMessageId);
      if (targetIndex <= 0) {
        return;
      }

      const preceding = list.slice(0, targetIndex);
      const lastUser = [...preceding].reverse().find((m) => m.role === 'user');
      if (!lastUser) {
        return;
      }

      const historyForApi: ChatApiMessage[] = preceding
        .filter((m) => !m.error && !m.dailyLimit && m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content }));

      const isGuestRegen = !user && isGuestRef.current;
      const targetMessage = list[targetIndex];
      const lastUserAttachments = isGuestRegen ? [] : (lastUser.attachments ?? []);
      const lastUserImages = isGuestRegen ? [] : (lastUser.images ?? []);
      const deepSolveForRegen =
        !isGuestRegen &&
        canUseDeepSolveRef.current &&
        Boolean(
          targetMessage?.deepSolve ||
            lastUser.deepSolve ||
            (deepSolveEnabledRef.current && activeModeRef.current === 'cse') ||
            looksLikeFullCpStatement(lastUser.content)
        );
      const webSearchForRegen: boolean | undefined = isGuestRegen
        ? false
        : targetMessage?.webSearchUsed || webSearchEnabledRef.current
          ? true
          : undefined;

      const regenStartedAt = Date.now();
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMessageId
            ? {
                ...m,
                content: '',
                layer:
                  isGuestRegen ||
                  activeModeRef.current === 'auto' ||
                  activeModeRef.current === 'wellness'
                    ? undefined
                    : activeModeRef.current,
                provider: undefined,
                model: undefined,
                isHeavyModel: undefined,
                fallbackDowngraded: false,
                deepSolve: deepSolveForRegen || undefined,
                deepSolvePhase: null,
                thinkingStartedAt: regenStartedAt,
                thinkingMs: undefined,
                attemptTrace: undefined,
                sources: undefined,
                referenceImages: undefined,
                webSearchUsed: undefined,
                isRouting: true,
                isStreaming: true,
                error: null,
                dailyLimit: null,
                crisisAlert: false,
                crisisHelplines: undefined,
                thinkingContext: {
                  userMessage: lastUser.content,
                  hasStudyBrainContext: lastUserAttachments.some(
                    (att) => att.type === 'study_brain' || att.type === 'drive'
                  ),
                  hasToolContext: lastUserAttachments.some(
                    (att) => att.type === 'github' || att.type === 'web'
                  ),
                  hasImageContext: lastUserImages.length > 0,
                  deepSolve: deepSolveForRegen,
                  webSearch: webSearchForRegen,
                },
              }
            : m
        )
      );

      void executeChatTurn(
        historyForApi,
        assistantMessageId,
        lastUser.content,
        isGuestRegen ? 'auto' : undefined,
        lastUserAttachments.length > 0 ? lastUserAttachments : undefined,
        lastUserImages.length > 0 ? lastUserImages : undefined,
        deepSolveForRegen,
        webSearchForRegen
      );
    },
    [executeChatTurn, isStreaming, user]
  );

  const handleEditUserMessage = useCallback(
    (userMessageId: string, editedContent: string) => {
      const trimmed = editedContent.trim();
      if (!trimmed || isStreaming || guestLockedRef.current) {
        return;
      }
      if (!user && !isGuestRef.current) {
        setSignInOpen(true);
        return;
      }

      const isGuestEdit = !user && isGuestRef.current;
      const list = messagesRef.current;
      const targetIndex = list.findIndex(
        (m) => m.id === userMessageId && m.role === 'user'
      );
      if (targetIndex === -1) {
        return;
      }

      const originalUser = list[targetIndex];
      const preceding = list.slice(0, targetIndex);
      const rawModeForTurn: WorkspaceModeId = isGuestEdit ? 'auto' : activeModeRef.current;
      const modeForTurn: WorkspaceModeId = rawModeForTurn === 'wellness' ? 'auto' : rawModeForTurn;
      const nowIso = new Date().toISOString();

      const deepSolveForEdit =
        !isGuestEdit &&
        canUseDeepSolveRef.current &&
        Boolean(
          originalUser.deepSolve ||
            (deepSolveEnabledRef.current && modeForTurn === 'cse') ||
            looksLikeFullCpStatement(trimmed)
        );
      const willStartDeepSolveOnEdit =
        deepSolveForEdit && (modeForTurn === 'cse' || looksLikeFullCpStatement(trimmed));

      const updatedUserMessage: ChatMessageItem = {
        ...originalUser,
        content: trimmed,
        deepSolve: deepSolveForEdit || undefined,
        createdAt: nowIso,
      };

      const userAttachments = isGuestEdit ? [] : (originalUser.attachments ?? []);
      const userImages = isGuestEdit ? [] : (originalUser.images ?? []);

      const editStartedAt = Date.now();
      const webSearchForEdit: boolean | undefined = isGuestEdit
        ? false
        : webSearchEnabledRef.current
          ? true
          : undefined;
      const assistantId = createMessageId('ast');
      const assistantPlaceholder: ChatMessageItem = {
        id: assistantId,
        role: 'assistant',
        content: '',
        layer: modeForTurn === 'auto' ? undefined : modeForTurn,
        deepSolve: willStartDeepSolveOnEdit || undefined,
        deepSolvePhase: null,
        thinkingStartedAt: editStartedAt,
        thinkingMs: undefined,
        attemptTrace: undefined,
        sources: undefined,
        referenceImages: undefined,
        webSearchUsed: undefined,
        isRouting: true,
        isStreaming: true,
        error: null,
        dailyLimit: null,
        createdAt: nowIso,
        thinkingContext: {
          userMessage: trimmed,
          hasStudyBrainContext: userAttachments.some(
            (att) => att.type === 'study_brain' || att.type === 'drive'
          ),
          hasToolContext: userAttachments.some(
            (att) => att.type === 'github' || att.type === 'web'
          ),
          hasImageContext: userImages.length > 0,
          deepSolve: willStartDeepSolveOnEdit,
          webSearch: webSearchForEdit,
        },
      };

      const historyForApi: ChatApiMessage[] = [
        ...preceding
          .filter((m) => !m.error && !m.dailyLimit && m.content.trim().length > 0)
          .map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: trimmed },
      ];

      setMessages([...preceding, updatedUserMessage, assistantPlaceholder]);
      void executeChatTurn(
        historyForApi,
        assistantId,
        trimmed,
        modeForTurn,
        userAttachments.length > 0 ? userAttachments : undefined,
        userImages.length > 0 ? userImages : undefined,
        deepSolveForEdit,
        webSearchForEdit
      );
    },
    [executeChatTurn, isStreaming, user]
  );

  const handleStopStreaming = useCallback(() => {
    streamAbortRef.current?.abort();
  }, []);

  const handleNewChat = useCallback(() => {
    if (guestLockedRef.current) {
      return;
    }
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    streamAbortRef.current?.abort();
    activeExamSheetByThreadRef.current.delete(DRAFT_SHEET_THREAD_KEY);
    setActiveExamSheet(null);
    activeThreadIdRef.current = null;
    activeThreadTitleRef.current = '';
    activeThreadPinnedRef.current = false;
    activeThreadHasCustomTitleRef.current = false;
    setActiveThreadId(null);
    setActiveThreadTitle('');
    setActiveThreadPinned(false);
    setMessages([]);
    setAttachedContexts([]);
    setAttachedImages([]);
    setAttachedVideo(null);
    setAttachedYouTube(null);
    setExternalDraft({ id: Date.now(), text: '' });
  }, []);
  handleNewChatRef.current = handleNewChat;

  const handleSelectThread = useCallback(
    (thread: SavedThreadRecord) => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      streamAbortRef.current?.abort();

      const applyThread = (record: SavedThreadRecord) => {
        const restoredMode = threadCoreToWorkspaceMode(record.core);
        const restoredMessages: ChatMessageItem[] = record.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          imageAttachments: m.role === 'user' ? m.attachments : undefined,
          layer: m.role === 'assistant' ? threadCoreUsedToLayerId(m.coreUsed) : undefined,
          provider: undefined,
          model: undefined,
          crisisAlert: m.crisisAlert,
          thinkingMs: m.thinkingMs,
          deepSolve: m.deepSolve,
          webSearchUsed: m.webSearchUsed,
          sources: m.sources,
          createdAt: m.createdAt,
        }));

        activeThreadIdRef.current = record.id;
        activeThreadTitleRef.current = record.title;
        activeThreadPinnedRef.current = record.pinned;
        activeThreadHasCustomTitleRef.current = true;
        setActiveThreadId(record.id);
        setActiveThreadTitle(record.title);
        setActiveThreadPinned(record.pinned);
        setActiveMode(restoredMode);
        if (restoredMode !== 'auto') {
          setAutoPreviewLayer(restoredMode);
        }
        setActiveExamSheet(activeExamSheetByThreadRef.current.get(record.id) ?? null);
        setAttachedContexts([]);
        setAttachedImages([]);
        setAttachedVideo(null);
        setAttachedYouTube(null);
        setMessages(restoredMessages);
      };

      applyThread(thread);

      if (user?.uid && thread.messages.length === 0 && thread.messageCount > 0) {
        void getUserThread(user.uid, thread.id)
          .then((fresh) => {
            if (fresh && activeThreadIdRef.current === thread.id) {
              applyThread(fresh);
            }
          })
          .catch((err) => {
            console.warn('[Syntrax AI] Could not refresh saved thread:', err);
          });
      }
    },
    [user?.uid]
  );

  const handleTogglePinThread = useCallback(
    async (threadId: string, nextPinned: boolean) => {
      if (!user?.uid) return;

      const nowIso = new Date().toISOString();
      setSavedThreads((prev) =>
        sortThreads(
          prev.map((t) =>
            t.id === threadId ? { ...t, pinned: nextPinned, updatedAt: nowIso } : t
          )
        )
      );
      if (activeThreadIdRef.current === threadId) {
        activeThreadPinnedRef.current = nextPinned;
        setActiveThreadPinned(nextPinned);
      }

      try {
        await togglePinUserThread(user.uid, threadId, nextPinned);
      } catch (err) {
        console.warn('[Syntrax AI] Failed to toggle thread pin:', err);
        try {
          const fresh = await listUserThreads(user.uid);
          setSavedThreads(fresh);
        } catch {
          // Keep current state
        }
      }
    },
    [user?.uid]
  );

  const handleRenameThread = useCallback(
    async (threadId: string, nextTitle: string) => {
      if (!user?.uid) return;
      const clean = nextTitle.trim();
      if (!clean) return;

      const nowIso = new Date().toISOString();
      setSavedThreads((prev) =>
        sortThreads(
          prev.map((t) =>
            t.id === threadId ? { ...t, title: clean, updatedAt: nowIso } : t
          )
        )
      );
      if (activeThreadIdRef.current === threadId) {
        activeThreadTitleRef.current = clean;
        activeThreadHasCustomTitleRef.current = true;
        setActiveThreadTitle(clean);
      }

      try {
        await renameUserThread(user.uid, threadId, clean);
      } catch (err) {
        console.warn('[Syntrax AI] Failed to rename thread:', err);
        try {
          const fresh = await listUserThreads(user.uid);
          setSavedThreads(fresh);
        } catch {
          // Keep current state
        }
      }
    },
    [user?.uid]
  );

  const handleDeleteThread = useCallback(
    async (threadId: string) => {
      if (!user?.uid) return;

      setSavedThreads((prev) => prev.filter((t) => t.id !== threadId));
      if (activeThreadIdRef.current === threadId) {
        handleNewChat();
      }

      try {
        await deleteUserThread(user.uid, threadId);
      } catch (err) {
        console.warn('[Syntrax AI] Failed to delete thread:', err);
        try {
          const fresh = await listUserThreads(user.uid);
          setSavedThreads(fresh);
        } catch {
          // Keep current state
        }
      }
    },
    [handleNewChat, user?.uid]
  );

  const handleSaveMessageToStudyBrain = useCallback(
    async (message: ChatMessageItem, userPrompt: string) => {
      if (!user?.uid) {
        setSignInOpen(true);
        throw new Error('Sign in required to save to Study Brain.');
      }

      const rawTitle = userPrompt.trim()
        ? generateSmartThreadTitle(userPrompt)
        : generateSmartThreadTitle(message.content.split('\n')[0] || 'Saved AI Note');
      const subjectTag = message.layer
        ? LAYERS[message.layer].displayName
        : getModeDisplayName(activeModeRef.current);

      const saved = await saveStudyBrainFile(user.uid, {
        title: rawTitle,
        subjectTag,
        fileType: 'md',
        content: message.content,
      });

      const nextSummary: StudyBrainChatFileRef = {
        id: saved.id,
        title: saved.title,
        subjectTag: saved.subjectTag || undefined,
        fileType: saved.fileType,
        charCount: saved.charCount,
        pageCount: saved.pageCount || undefined,
        chunkCount: saved.chunkCount || undefined,
        shardCount: saved.shardCount || undefined,
        tocOutline: saved.tocOutline.length > 0 ? saved.tocOutline : undefined,
        updatedAt: saved.updatedAt,
        preview: saved.preview,
      };

      setStudyBrainFiles((prev) => [
        nextSummary,
        ...prev.filter((item) => item.id !== saved.id),
      ]);
    },
    [user?.uid]
  );

  const handleExportMarkdown = useCallback(() => {
    const exportable = messagesRef.current
      .filter((m) => !m.error && !m.dailyLimit && m.content.trim().length > 0)
      .map((m) => ({
        role: m.role,
        content: m.content,
        layer: m.layer,
        createdAt: m.createdAt,
      }));

    if (exportable.length === 0) {
      return;
    }

    const firstUser = exportable.find((m) => m.role === 'user');
    const title =
      activeThreadTitleRef.current.trim() ||
      (firstUser ? generateSmartThreadTitle(firstUser.content) : 'Syntrax AI Conversation');

    const { filename, markdown } = buildConversationMarkdownExport({
      title,
      activeMode: activeModeRef.current,
      messages: exportable,
    });

    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const handleExportPdf = useCallback(() => {
    const exportable = messagesRef.current.filter(
      (m) => !m.error && !m.dailyLimit && m.content.trim().length > 0
    );
    if (exportable.length === 0) {
      return;
    }

    const firstUser = exportable.find((m) => m.role === 'user');
    const title =
      activeThreadTitleRef.current.trim() ||
      (firstUser ? generateSmartThreadTitle(firstUser.content) : 'Syntrax AI Conversation');

    if (printCleanupTimerRef.current !== null) {
      window.clearTimeout(printCleanupTimerRef.current);
      printCleanupTimerRef.current = null;
    }
    printTriggeredRef.current = false;
    setPdfPrintJob({
      title,
      activeMode: activeModeRef.current,
      messages: exportable,
    });
  }, []);

  const handleReadyToPrint = useCallback(() => {
    if (printTriggeredRef.current) {
      return;
    }
    printTriggeredRef.current = true;

    const prevTitle = document.title;
    const activeJobTitle = pdfPrintJob?.title?.trim();
    if (activeJobTitle) {
      const slug =
        activeJobTitle
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '')
          .trim()
          .replace(/\s+/g, '-')
          .slice(0, 48)
          .replace(/-+$/g, '') || 'conversation';
      document.title = `syntrax-ai-chat-${slug}`;
    }

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      window.removeEventListener('afterprint', cleanup);
      if (printCleanupTimerRef.current !== null) {
        window.clearTimeout(printCleanupTimerRef.current);
        printCleanupTimerRef.current = null;
      }
      document.title = prevTitle;
      setPdfPrintJob(null);
      printTriggeredRef.current = false;
    };

    window.addEventListener('afterprint', cleanup);
    printCleanupTimerRef.current = window.setTimeout(cleanup, 12000);

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        try {
          window.print();
        } catch {
          cleanup();
        }
      });
    });
  }, [pdfPrintJob?.title]);

  useEffect(() => {
    return () => {
      if (printCleanupTimerRef.current !== null) {
        window.clearTimeout(printCleanupTimerRef.current);
        printCleanupTimerRef.current = null;
      }
    };
  }, []);

  const handleAttachContext = useCallback((item: Omit<ChatContextAttachment, 'id'>) => {
    setAttachedContexts((prev) => {
      const existingIdx = prev.findIndex(
        (existing) => existing.type === item.type && existing.label === item.label
      );
      if (existingIdx !== -1) {
        const updated = [...prev];
        updated[existingIdx] = { ...updated[existingIdx], ...item };
        return updated;
      }
      if (prev.length >= MAX_COMPOSER_ATTACHMENTS) {
        return prev;
      }
      return [
        ...prev,
        {
          ...item,
          id: createMessageId('ctx'),
        },
      ];
    });
  }, []);

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachedContexts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleAddImages = useCallback((items: ChatImageAttachment[]) => {
    setAttachedImages((prev) => {
      const remaining = Math.max(0, MAX_COMPOSER_IMAGES - prev.length);
      if (remaining <= 0) {
        return prev;
      }
      return [...prev, ...items.slice(0, remaining)];
    });
  }, []);

  const handleRemoveImage = useCallback((id: string) => {
    setAttachedImages((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleToggleAutoSearchStudyBrain = useCallback((enabled: boolean) => {
    setAutoSearchStudyBrain(enabled);
    writeAutoSearchStudyBrainPref(enabled);
  }, []);

  const handleToggleAnswerOnlyFromNotes = useCallback((enabled: boolean) => {
    setAnswerOnlyFromNotes(enabled);
    writeNotesOnlyStudyBrainPref(enabled);
  }, []);

  const handleToggleExamMode = useCallback((enabled: boolean) => {
    setExamMode(enabled);
    writeNexExamModePref(enabled);
  }, []);

  const handleToggleBanglaSimple = useCallback((enabled: boolean) => {
    setBanglaSimple(enabled);
    writeNexBanglaSimplePref(enabled);
  }, []);

  const handleSelectMode = useCallback(
    (mode: WorkspaceModeId) => {
      const safeMode: WorkspaceModeId = mode === 'wellness' ? 'auto' : mode;
      if (isGuestRef.current && safeMode !== 'auto') {
        openGuestUnlock(getModeDisplayName(safeMode));
        return;
      }
      setActiveMode(safeMode);
      if (safeMode !== 'auto') {
        setAutoPreviewLayer(safeMode);
      }
    },
    [openGuestUnlock]
  );

  const handleSelectStarter = useCallback(
    (card: StarterPromptCard) => {
      if (guestLockedRef.current) {
        return;
      }
      if (!isGuestRef.current && card.openToolTab) {
        setActiveToolsTab(card.openToolTab);
        setToolsOpen(true);
        return;
      }
      if (activeModeRef.current === 'auto') {
        setAutoPreviewLayer(card.targetLayer === 'cse' ? 'cse' : 'study');
      }
      if (!isGuestRef.current && card.enableVisualizeDryRun) {
        setVisualizeDryRunEnabled(true);
        visualizeDryRunEnabledRef.current = true;
      }
      handleSendMessage(
        card.prompt,
        undefined,
        undefined,
        !isGuestRef.current && card.enableWebSearch ? { webSearch: true } : undefined
      );
    },
    [handleSendMessage]
  );

  const handleClearRateLimitBanner = useCallback(() => {
    setRateLimitBanner(null);
  }, []);

  const handleSendDiagnosticToChat = useCallback(
    (diagnosticPrompt: string) => {
      setActiveMode('cse');
      setAutoPreviewLayer('cse');
      handleSendMessage(diagnosticPrompt, 'cse');
    },
    [handleSendMessage]
  );

  const handleStudyFileInNexCore = useCallback(
    (studyPrompt: string, attachment: Omit<ChatContextAttachment, 'id'>) => {
      setActiveMode('study');
      setAutoPreviewLayer('study');
      handleSendMessage(studyPrompt, 'study', [
        { ...attachment, id: createMessageId('ctx') },
      ]);
    },
    [handleSendMessage]
  );

  const handleFixWeakSpotsInChat = useCallback(
    (reviewPrompt: string) => {
      setActiveMode('study');
      setAutoPreviewLayer('study');
      handleSendMessage(reviewPrompt, 'study');
    },
    [handleSendMessage]
  );

  const handleOpenToolTab = useCallback(
    (tab: ToolTabId) => {
      if (isGuestRef.current) {
        openGuestUnlock('Workspace Tools');
        return;
      }
      setActiveToolsTab(tab);
      setToolsOpen(true);
    },
    [openGuestUnlock]
  );

  const handleAttachStudyBrainFromPalette = useCallback(
    (file: StudyBrainChatFileRef) => {
      handleAttachContext({
        type: 'study_brain',
        label: file.title.slice(0, 80),
        studyBrainFileId: file.id,
        content: file.preview?.trim() || file.title,
      });
      window.setTimeout(() => {
        const composer = document.getElementById('flux-workspace-composer');
        if (composer instanceof HTMLTextAreaElement) {
          composer.focus();
        }
      }, 40);
    },
    [handleAttachContext]
  );

  const handleStudySuiteQuotaUpdate = useCallback((usage: StreamDoneUsage) => {
    setTierInfo((prev) =>
      prev
        ? {
            ...prev,
            tier: usage.tier,
            isAdmin: usage.isAdmin,
            dailyUsed: usage.dailyUsed,
            dailyLimit: usage.dailyLimit,
            remaining: usage.remaining,
          }
        : prev
    );
  }, []);

  const handleQuizMeForMessage = useCallback(
    async (message: ChatMessageItem, userPrompt: string): Promise<QuickQuizData> => {
      if (!user) {
        setSignInOpen(true);
        throw new Error('Sign in to generate quick quiz questions.');
      }
      const token = await getVerifiedIdToken();
      if (!token) {
        setSignInOpen(true);
        throw new Error('Sign in to generate quick quiz questions.');
      }
      const res = await generateStudySuite<QuickQuizData>({
        token,
        mode: 'quick_quiz',
        topic: userPrompt.trim().slice(0, 350) || 'Concept check',
        explanationContext: message.content.slice(0, 15_000),
        examMode: examModeRef.current,
        banglaSimple: banglaSimpleRef.current,
        userProfile: toUserProfilePayload(learningProfileRef.current),
      });
      if (res.usage) {
        handleStudySuiteQuotaUpdate(res.usage);
      }
      return res.data;
    },
    [getVerifiedIdToken, handleStudySuiteQuotaUpdate, user]
  );

  const handleDoubleCheckMessage = useCallback(
    async (
      message: ChatMessageItem,
      userPrompt: string
    ): Promise<AuditAssistantResponseResult> => {
      if (!user) {
        setSignInOpen(true);
        throw new Error('Sign in to double-check answers.');
      }
      const token = await getVerifiedIdToken();
      if (!token) {
        setSignInOpen(true);
        throw new Error('Sign in to double-check answers.');
      }
      return auditAssistantResponse({
        token,
        userPrompt: userPrompt.trim().slice(0, 6000) || 'Double-check this response',
        assistantResponse: message.content.slice(0, 24000),
        core: message.layer ?? activeModeRef.current,
        answerStyle: answerStyleRef.current,
        previousModel: isAdminRef.current ? message.model : undefined,
      });
    },
    [getVerifiedIdToken, user]
  );

  const handleApplyAuditedContent = useCallback(
    (messageId: string, nextContent: string) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, content: nextContent } : m))
      );
      scheduleThreadAutoSave(activeModeRef.current);
    },
    [scheduleThreadAutoSave]
  );

  const currentTier: UserTier = tierInfo?.tier ?? 'free';
  const isAdmin = Boolean(tierInfo?.isAdmin);
  const canUseDeepSolve = isAdmin || currentTier === 'premium';
  const modeTitle = getModeDisplayName(activeMode);
  const starterCards = STARTER_PROMPTS[activeMode];
  const greetingName = prefs.displayName.trim() || user?.displayName?.split(' ')[0] || '';
  const hasMessages = messages.length > 0;
  const effectiveRateLimitBanner =
    rateLimitBanner ??
    (!isAdmin &&
    tierInfo &&
    typeof tierInfo.dailyLimit === 'number' &&
    tierInfo.remaining === 0
      ? {
          kind: 'daily' as const,
          dailyUsed: tierInfo.dailyUsed,
          dailyLimit: tierInfo.dailyLimit,
        }
      : null);

  return (
    <>
    <div
      data-flux-mode={activeMode === 'wellness' ? 'auto' : activeMode}
      onTouchStart={handleWorkspaceTouchStart}
      onTouchEnd={handleWorkspaceTouchEnd}
      onTouchCancel={handleWorkspaceTouchCancel}
      className="flux-screen-root h-[100dvh] overflow-hidden overflow-x-hidden flex bg-[var(--flux-canvas)] text-[var(--flux-ink-primary)] relative"
    >
      {/* Cyber Neon / Cyber Frost Ambient Mesh, Living Aurora & Drifting SVG Energy Beams */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden z-0"
      >
        <div className="absolute inset-0 flux-cyber-grid opacity-55 dark:opacity-70" />
        <div
          className="flux-aurora-cyan absolute -top-36 -left-24 w-[520px] h-[520px] rounded-full blur-[130px] opacity-20 dark:opacity-24"
          style={{
            background:
              'radial-gradient(circle, rgba(0, 240, 255, 0.55) 0%, rgba(14, 165, 233, 0.22) 55%, transparent 75%)',
          }}
        />
        <div
          className="flux-aurora-violet absolute -bottom-40 -right-24 w-[560px] h-[560px] rounded-full blur-[140px] opacity-18 dark:opacity-24"
          style={{
            background:
              'radial-gradient(circle, rgba(168, 85, 247, 0.52) 0%, rgba(99, 102, 241, 0.2) 55%, transparent 75%)',
          }}
        />

        {/* Faint drifting SVG energy beams behind the welcome screen (low opacity so text stays razor-sharp) */}
        {!hasMessages && (
          <svg
            viewBox="0 0 1440 900"
            preserveAspectRatio="xMidYMid slice"
            className="absolute inset-0 w-full h-full opacity-25 dark:opacity-35"
          >
            <defs>
              <linearGradient id="fluxWelcomeBeamCyan" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#00f0ff" stopOpacity="0" />
                <stop offset="48%" stopColor="#00f0ff" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="fluxWelcomeBeamViolet" x1="100%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#a855f7" stopOpacity="0" />
                <stop offset="50%" stopColor="#c084fc" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#00f0ff" stopOpacity="0" />
              </linearGradient>
            </defs>
            <g className="flux-ambient-beam-a">
              <path
                d="M -120 210 Q 480 120 1560 320"
                fill="none"
                stroke="url(#fluxWelcomeBeamCyan)"
                strokeWidth="1.4"
              />
              <path
                d="M -80 680 Q 620 520 1520 620"
                fill="none"
                stroke="url(#fluxWelcomeBeamViolet)"
                strokeWidth="1.2"
              />
            </g>
            <g className="flux-ambient-beam-b">
              <path
                d="M -100 440 Q 720 290 1540 490"
                fill="none"
                stroke="url(#fluxWelcomeBeamCyan)"
                strokeWidth="1"
              />
              <path
                d="M 180 -60 Q 760 410 1240 960"
                fill="none"
                stroke="url(#fluxWelcomeBeamViolet)"
                strokeWidth="1"
              />
            </g>
          </svg>
        )}
      </div>

      {/* Left Sidebar + Mobile Drawer + Mobile Bottom Nav */}
      <AppSidebar
        activeMode={isGuest ? 'auto' : activeMode}
        onSelectMode={handleSelectMode}
        mobileDrawerOpen={mobileDrawerOpen}
        onCloseMobileDrawer={() => setMobileDrawerOpen(false)}
        desktopSidebarOpen={desktopSidebarOpen}
        onToggleDesktopSidebar={() => setDesktopSidebarOpen((prev) => !prev)}
        displayName={isGuest ? 'Guest' : prefs.displayName}
        tier={currentTier}
        isAdmin={!isGuest && isAdmin}
        previewOverride={isGuest ? null : tierInfo?.previewOverride}
        dailyUsed={tierInfo?.dailyUsed}
        dailyLimit={tierInfo?.dailyLimit}
        onOpenSettings={() => {
          if (isGuest) {
            openGuestUnlock('Settings & Learning Profile');
            return;
          }
          setSettingsOpen(true);
        }}
        onOpenSignIn={() => setSignInOpen(true)}
        threads={isGuest ? [] : savedThreads}
        threadsLoading={!isGuest && threadsLoading}
        activeThreadId={isGuest ? null : activeThreadId}
        onSelectThread={handleSelectThread}
        onNewChat={handleNewChat}
        onTogglePinThread={handleTogglePinThread}
        onRenameThread={handleRenameThread}
        onDeleteThread={handleDeleteThread}
        isGuest={isGuest}
        guestUsage={guestUsage}
        guestLocked={guestLocked}
        onRequestGuestUnlock={openGuestUnlock}
      />

      {/* Main Column: Fixed Top Bar + Split Workspace (Chat Scroll + Permanent Composer + Tools Drawer) */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 h-[100dvh] overflow-hidden overflow-x-hidden">
        <AppTopBar
          activeMode={isGuest ? 'auto' : activeMode}
          autoPreviewLayer={autoPreviewLayer}
          onOpenMobileDrawer={() => setMobileDrawerOpen(true)}
          sidebarOpen={desktopSidebarOpen}
          mobileDrawerOpen={mobileDrawerOpen}
          onToggleSidebar={handleToggleSidebar}
          toolsOpen={!isGuest && toolsOpen}
          onToggleTools={() => {
            if (isGuest) {
              openGuestUnlock('Workspace Tools');
              return;
            }
            setToolsOpen((prev) => !prev);
          }}
          canExportConversation={!isGuest && hasMessages}
          isExportingPdf={Boolean(pdfPrintJob)}
          onExportPdf={handleExportPdf}
          onExportMarkdown={handleExportMarkdown}
          onOpenCommandPalette={() => {
            if (isGuest) {
              openGuestUnlock('Search & Command Palette');
              return;
            }
            setCommandPaletteOpen(true);
          }}
          isGuest={isGuest}
          guestUsage={guestUsage}
          onRequestGuestUnlock={openGuestUnlock}
        />

        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Chat Column: Dedicated Scroll Region + Permanently Mounted Footer Composer */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 sm:px-6 lg:px-10 pt-4 sm:pt-6">
              {hasMessages ? (
                <div className="flex flex-col gap-4 min-w-0">
                  <div className="w-full max-w-6xl mx-auto flex items-center justify-between gap-3">
                    <span className="text-xs text-[var(--flux-ink-muted)] truncate">
                      {isGuest
                        ? 'Guest session (not saved) · Auto'
                        : activeThreadTitle
                          ? `${activeThreadTitle} · ${modeTitle}`
                          : `Active session · ${modeTitle}`}
                    </span>
                    <button
                      type="button"
                      onClick={handleNewChat}
                      disabled={guestLocked}
                      className="flux-tactile inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] hover:border-[var(--flux-accent-border)] flux-focus-ring cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>New chat</span>
                    </button>
                  </div>

                  <ChatThread
                    messages={messages}
                    onRegenerate={handleRegenerate}
                    onEditMessage={handleEditUserMessage}
                    onSaveToStudyBrain={handleSaveMessageToStudyBrain}
                    onQuizMe={handleQuizMeForMessage}
                    onDoubleCheck={handleDoubleCheckMessage}
                    onApplyAuditedContent={handleApplyAuditedContent}
                    isBusy={isStreaming}
                    isAdmin={!isGuest && isAdmin}
                    isGuest={isGuest}
                    guestLocked={guestLocked}
                    onRequestGuestUnlock={openGuestUnlock}
                  />
                </div>
              ) : (
                <ChatThread
                  messages={messages}
                  onRegenerate={handleRegenerate}
                  onEditMessage={handleEditUserMessage}
                  onSaveToStudyBrain={handleSaveMessageToStudyBrain}
                  onQuizMe={handleQuizMeForMessage}
                  onDoubleCheck={handleDoubleCheckMessage}
                  onApplyAuditedContent={handleApplyAuditedContent}
                  isBusy={isStreaming}
                  isAdmin={!isGuest && isAdmin}
                  isGuest={isGuest}
                  guestLocked={guestLocked}
                  onRequestGuestUnlock={openGuestUnlock}
                  welcomeState={{
                    activeMode: isGuest ? 'auto' : activeMode,
                    greetingName: isGuest ? '' : greetingName,
                    starterCards,
                    onSelectStarter: handleSelectStarter,
                    onHoverStarter: (card) => {
                      if (activeMode === 'auto') {
                        setAutoPreviewLayer(card.targetLayer);
                      }
                    },
                    unauthenticatedCta:
                      !user && !isGuest && !authLoading
                        ? {
                            onSignInWithGoogle: () => {
                              void handleGoogleSignIn();
                            },
                            onContinueAsGuest: () => {
                              enterGuestMode();
                            },
                            authActionPending,
                            guestUsage,
                          }
                        : undefined,
                  }}
                />
              )}
            </main>

            {/* Dedicated Flex Footer Composer: Never Unmounts on 0 -> 1 & Never Overlaps Messages */}
            <div className="shrink-0 px-4 sm:px-6 lg:px-10 pt-2 pb-[68px] md:pb-4 border-t border-[var(--flux-border)]/40 bg-[var(--flux-canvas)]/90 backdrop-blur-md">
              <ChatComposer
                activeMode={isGuest ? 'auto' : activeMode}
                onSelectMode={handleSelectMode}
                preferredLanguage={isGuest ? 'auto' : prefs.preferredLanguage}
                externalDraft={externalDraft}
                attachments={isGuest ? [] : attachedContexts}
                maxAttachments={MAX_COMPOSER_ATTACHMENTS}
                onRemoveAttachment={handleRemoveAttachment}
                images={isGuest ? [] : attachedImages}
                maxImages={MAX_COMPOSER_IMAGES}
                onAddImages={handleAddImages}
                onRemoveImage={handleRemoveImage}
                video={isGuest ? null : attachedVideo}
                onSetVideo={setAttachedVideo}
                youtube={isGuest ? null : attachedYouTube}
                onSetYouTube={setAttachedYouTube}
                onOpenTools={() => {
                  if (isGuest) {
                    openGuestUnlock('Workspace Tools');
                    return;
                  }
                  setToolsOpen(true);
                }}
                onOpenToolTab={handleOpenToolTab}
                canUseDeepSolve={!isGuest && canUseDeepSolve}
                deepSolveEnabled={!isGuest && deepSolveEnabled}
                onToggleDeepSolve={() => {
                  if (isGuest) {
                    openGuestUnlock('Deep Solve (Cod Cilo)');
                    return;
                  }
                  setDeepSolveEnabled((prev) => !prev);
                }}
                visualizeDryRunEnabled={!isGuest && visualizeDryRunEnabled}
                onToggleVisualizeDryRun={() => {
                  if (isGuest) {
                    openGuestUnlock('Visualize Dry-Run');
                    return;
                  }
                  setVisualizeDryRunEnabled((prev) => !prev);
                }}
                webSearchEnabled={!isGuest && webSearchEnabled}
                onToggleWebSearch={() => {
                  if (isGuest) {
                    openGuestUnlock('Live Web Search');
                    return;
                  }
                  setWebSearchEnabled((prev) => !prev);
                }}
                answerOnlyFromNotes={!isGuest && answerOnlyFromNotes}
                onToggleAnswerOnlyFromNotes={() =>
                  handleToggleAnswerOnlyFromNotes(!answerOnlyFromNotes)
                }
                examMode={!isGuest && examMode}
                onToggleExamMode={() => handleToggleExamMode(!examMode)}
                banglaSimple={!isGuest && banglaSimple}
                onToggleBanglaSimple={() => handleToggleBanglaSimple(!banglaSimple)}
                answerStyle={isGuest && answerStyle === 'detailed' ? 'normal' : answerStyle}
                onChangeAnswerStyle={handleChangeAnswerStyle}
                questionPaper={isGuest ? null : questionPaperPdf}
                questionPageRange={questionPageRange}
                onChangeQuestionPageRange={handleChangeQuestionPageRange}
                referenceBooks={isGuest ? [] : referenceBookPdfs}
                pdfIndexingProgress={isGuest ? null : pdfIndexingProgress}
                pdfIndexingError={isGuest ? null : pdfIndexingError}
                onClearPdfError={() => setPdfIndexingError(null)}
                onUploadStudyPdf={handleUploadStudyPdf}
                onRemoveQuestionPaper={handleRemoveQuestionPaper}
                onRemoveReferenceBook={handleRemoveReferenceBook}
                onToggleReferenceSourceKind={handleToggleReferenceSourceKind}
                onSolveFromBook={handleSolveFromBook}
                activeExamSheet={
                  !isGuest && activeExamSheet
                    ? {
                        label: activeExamSheet.label,
                        questionCount: activeExamSheet.extractedQuestions.length,
                        sourceKind: activeExamSheet.sourceKind,
                      }
                    : null
                }
                onClearActiveExamSheet={handleClearActiveExamSheet}
                onSend={(text, options) =>
                  handleSendMessage(text, undefined, undefined, options)
                }
                onStop={handleStopStreaming}
                isStreaming={isStreaming}
                rateLimitBanner={isGuest ? null : effectiveRateLimitBanner}
                onClearRateLimitBanner={handleClearRateLimitBanner}
                isGuest={isGuest}
                guestUsage={guestUsage}
                guestLocked={guestLocked}
                onRequestGuestUnlock={openGuestUnlock}
              />
            </div>
          </div>

          {/* Collapsible Right-Side Tools Drawer (Desktop) + Drag-to-Close Sheet (Mobile) */}
          <ToolsDrawer
            open={!isGuest && toolsOpen}
            onClose={() => setToolsOpen(false)}
            activeTab={activeToolsTab}
            onSelectTab={setActiveToolsTab}
            messages={messages}
            onSendDiagnostic={handleSendDiagnosticToChat}
            onStudyFileInNexCore={handleStudyFileInNexCore}
            onFixWeakSpotsInChat={handleFixWeakSpotsInChat}
            onQuotaUpdate={handleStudySuiteQuotaUpdate}
            studyBrainFiles={studyBrainFiles}
            isAdmin={!isGuest && isAdmin}
            userProfile={toUserProfilePayload(learningProfile)}
            onStudyBrainFilesChange={setStudyBrainFiles}
            autoSearchStudyBrain={autoSearchStudyBrain}
            onToggleAutoSearchStudyBrain={handleToggleAutoSearchStudyBrain}
            answerOnlyFromNotes={answerOnlyFromNotes}
            onToggleAnswerOnlyFromNotes={handleToggleAnswerOnlyFromNotes}
            examMode={examMode}
            onToggleExamMode={handleToggleExamMode}
            banglaSimple={banglaSimple}
            onToggleBanglaSimple={handleToggleBanglaSimple}
            attachments={attachedContexts}
            maxAttachments={MAX_COMPOSER_ATTACHMENTS}
            onAttachContext={handleAttachContext}
            questionPaper={questionPaperPdf}
            referenceBooks={referenceBookPdfs}
            pdfIndexingProgress={pdfIndexingProgress}
            pdfIndexingError={pdfIndexingError}
            onClearPdfError={() => setPdfIndexingError(null)}
            onUploadStudyPdf={handleUploadStudyPdf}
            onSolveFromBook={handleSolveFromBook}
            onRequireSignIn={() => setSignInOpen(true)}
          />
        </div>
      </div>

      {/* First-Run Onboarding Deck + 4-Tooltip Guided Tour (never interrupts Guest Mode or Lockout) */}
      <OnboardingFlow
        stage={isGuest || guestLocked ? 'closed' : onboardingStage}
        initialDisplayName={prefs.displayName}
        initialLanguage={prefs.preferredLanguage}
        onCompleteOnboarding={async ({ displayName, preferredLanguage }) => {
          await persistPreferences({ displayName, preferredLanguage }, true);
          setOnboardingStage('closed');
        }}
        onStartTour={async ({ displayName, preferredLanguage }) => {
          await persistPreferences({ displayName, preferredLanguage }, true);
          setOnboardingStage('tour');
        }}
        onSkip={async () => {
          await persistPreferences(prefs, true);
          setOnboardingStage('closed');
        }}
        onFinishTour={() => setOnboardingStage('closed')}
      />

      {/* Settings Modal with Learning Profile, Usage Ring, Coming Soon Premium & Admin Preview */}
      <SettingsModal
        open={!isGuest && settingsOpen}
        onClose={() => setSettingsOpen(false)}
        displayName={prefs.displayName}
        preferredLanguage={prefs.preferredLanguage}
        learningProfile={learningProfile}
        tierSummary={tierInfo}
        onSwitchPreviewTier={handleSwitchPreviewTier}
        onSavePreferences={async (nextPrefs) => {
          await persistPreferences(nextPrefs);
        }}
        onReplayTour={() => setOnboardingStage('modal')}
      />

      {/* Global Ctrl+K / Cmd+K Command Palette */}
      <CommandPalette
        open={!isGuest && commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        activeMode={activeMode}
        onSelectMode={handleSelectMode}
        onOpenTool={handleOpenToolTab}
        onOpenSettings={() => setSettingsOpen(true)}
        onNewChat={handleNewChat}
        canExportConversation={hasMessages}
        onExportMarkdown={handleExportMarkdown}
        threads={savedThreads}
        onSelectThread={handleSelectThread}
        studyBrainFiles={studyBrainFiles}
        onAttachStudyBrainFile={handleAttachStudyBrainFromPalette}
        isAdmin={!isGuest && isAdmin}
      />

      {/* Google / Guest Sign-In Modal */}
      <SignInModal open={signInOpen && !guestLocked} onClose={() => setSignInOpen(false)} />

      {/* Dismissible Solid Modal when a Guest clicks any Locked Feature */}
      <GuestUnlockModal
        open={guestUnlockOpen && !user && !guestLocked}
        featureLabel={guestUnlockFeature}
        onClose={() => setGuestUnlockOpen(false)}
      />

      {/* Full-Screen Non-Dismissible Lockout Overlay when Guest hits 20 / 20 Messages */}
      <GuestLockoutOverlay
        open={guestLocked}
        used={guestUsage.used}
        limit={guestUsage.limit}
      />
    </div>

    {/* Dedicated White-Paper Vector Print Sheet (rendered off-screen only during PDF export) */}
    {pdfPrintJob && (
      <ConversationPrintView
        title={pdfPrintJob.title}
        activeMode={pdfPrintJob.activeMode}
        messages={pdfPrintJob.messages}
        onReadyToPrint={handleReadyToPrint}
      />
    )}
    </>
  );
}
