import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  FileText,
  GraduationCap,
  HelpCircle,
  History,
  Languages,
  Layers,
  Loader2,
  MessageSquarePlus,
  Play,
  RotateCcw,
  Save,
  Shuffle,
  Sparkles,
  Timer,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  DailyLimitReachedError,
  type StreamDoneUsage,
  type StudyBrainChatFileRef,
} from '../lib/chatApi';
import {
  MockExamClientError,
  buildMockExamContextFromLocalPdfs,
  buildWeakTopicsDrillPrompt,
  clearActiveMockExamSession,
  deleteMockExamHistoryEntry,
  generateMockExam,
  gradeMockExam,
  loadActiveMockExamSession,
  loadMockExamHistory,
  saveActiveMockExamSession,
  saveMockExamHistoryEntry,
  type ActiveMockExamSession,
  type MockExamCount,
  type MockExamDurationMinutes,
  type MockExamGradeResult,
  type MockExamHistoryEntry,
  type MockExamModeType,
  type MockExamPaper,
} from '../lib/mockExamClient';
import {
  getReferenceSourceKind,
  type IndexedPdfDocument,
} from '../lib/pdfStudyEngine';
import {
  STUDY_BRAIN_RETRIEVAL_MAX_CHARS,
  buildContextForIndexedFile,
  ensureStudyBrainFileIndexed,
} from '../lib/studyBrainSearch';
import {
  StudySuiteClientError,
  deleteSavedFlashcardDeck,
  deleteSavedStudyPlan,
  generateStudySuite,
  listSavedFlashcardDecks,
  listSavedStudyPlans,
  saveFlashcardDeck,
  saveStudyPlan,
  updateFlashcardDeckProgress,
  updateStudyPlanDays,
  type FlashcardDeckData,
  type FlashcardItem,
  type PlannerDay,
  type QuizData,
  type QuizDifficulty,
  type SavedFlashcardDeck,
  type SavedStudyPlan,
  type StudyPlanData,
  type StudySuiteMode,
} from '../lib/studySuiteClient';
import type { UserProfileRequestPayload } from '../lib/profileClient';
import { useAuth } from './AuthContext';
import { MarkdownRenderer } from './MarkdownRenderer';
import { MockExamModal } from './MockExamModal';

interface StudySuiteTabProps {
  studyBrainFiles: readonly StudyBrainChatFileRef[];
  questionPaper?: IndexedPdfDocument | null;
  referenceBooks?: readonly IndexedPdfDocument[];
  isAdmin: boolean;
  userProfile?: UserProfileRequestPayload;
  examMode?: boolean;
  onToggleExamMode?: (enabled: boolean) => void;
  banglaSimple?: boolean;
  onToggleBanglaSimple?: (enabled: boolean) => void;
  onFixWeakSpotsInChat: (prompt: string) => void;
  onQuotaUpdate?: (usage: StreamDoneUsage) => void;
  onRequireSignIn: () => void;
}

const FLASHCARD_COUNTS = [8, 12, 16, 20] as const;
const QUIZ_COUNTS = [5, 10, 15] as const;
const QUIZ_DIFFICULTIES: readonly QuizDifficulty[] = ['Foundation', 'Exam', 'Hard'];
const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;
const MOCK_EXAM_COUNTS: readonly MockExamCount[] = [5, 10, 15];
const MOCK_EXAM_DURATIONS: readonly MockExamDurationMinutes[] = [15, 30, 60];
const MOCK_EXAM_MODES: readonly {
  id: MockExamModeType;
  label: string;
  desc: string;
}[] = [
  { id: 'mcq', label: 'MCQ Only', desc: 'Instant auto-graded objective questions' },
  { id: 'written', label: 'Written', desc: 'Short & long university rubric answers' },
  { id: 'mixed', label: 'Mixed Paper', desc: 'Sections A (MCQ), B (Short), C (Long)' },
];

function formatSuiteError(err: unknown, fallback: string): string {
  if (err instanceof DailyLimitReachedError) {
    return err.message;
  }
  if (err instanceof StudySuiteClientError || err instanceof MockExamClientError) {
    return err.message;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

function AdminModelBadge(_props: {
  isAdmin: boolean;
  provider?: string;
  model?: string;
}) {
  return null;
}

export function StudySuiteTab({
  studyBrainFiles,
  questionPaper = null,
  referenceBooks = [],
  isAdmin,
  userProfile,
  examMode = false,
  onToggleExamMode,
  banglaSimple = false,
  onToggleBanglaSimple,
  onFixWeakSpotsInChat,
  onQuotaUpdate,
  onRequireSignIn,
}: StudySuiteTabProps) {
  const { user, getVerifiedIdToken } = useAuth();

  // Sub-tab switcher: Flashcards | Quiz | Mock Exam | Planner
  const [subTab, setSubTab] = useState<
    Exclude<StudySuiteMode, 'quick_quiz'> | 'mock_exam'
  >('flashcards');

  // Shared source selector across all sub-tabs (supports Custom Topic, Study Brain, or Attached PDFs)
  const [sourceMode, setSourceMode] = useState<'topic' | 'study_brain' | 'attached_pdf'>('topic');
  const [customTopic, setCustomTopic] = useState('');
  const [selectedFileId, setSelectedFileId] = useState('');
  const [selectedAttachedPdfId, setSelectedAttachedPdfId] = useState('all');
  const [focusQuery, setFocusQuery] = useState('');

  // Shared status / error banners
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // ---------------- FLASHCARDS STATE ----------------
  const [cardCount, setCardCount] = useState<number>(12);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [deckTitle, setDeckTitle] = useState('');
  const [deckSourceTitle, setDeckSourceTitle] = useState('');
  const [cards, setCards] = useState<FlashcardItem[]>([]);
  const [cardIndex, setCardIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [masteredIds, setMasteredIds] = useState<string[]>([]);
  const [reviewIds, setReviewIds] = useState<string[]>([]);
  const [deckServing, setDeckServing] = useState<{ provider?: string; model?: string }>({});
  const [savedDecks, setSavedDecks] = useState<SavedFlashcardDeck[]>([]);
  const [savingDeck, setSavingDeck] = useState(false);
  const [deletingDeckId, setDeletingDeckId] = useState<string | null>(null);

  // ---------------- PRACTICE QUIZ STATE ----------------
  const [quizCount, setQuizCount] = useState<number>(10);
  const [quizDifficulty, setQuizDifficulty] = useState<QuizDifficulty>('Exam');
  const [gradingMode, setGradingMode] = useState<'instant' | 'submit_all'>('instant');
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [quiz, setQuiz] = useState<QuizData | null>(null);
  const [quizServing, setQuizServing] = useState<{ provider?: string; model?: string }>({});
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);

  // ---------------- STUDY PLANNER STATE ----------------
  const [examName, setExamName] = useState('');
  const [examDate, setExamDate] = useState('');
  const [daysAvailable, setDaysAvailable] = useState<number>(7);
  const [dailyHours, setDailyHours] = useState<number>(2);
  const [weakTopics, setWeakTopics] = useState('');
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [plan, setPlan] = useState<StudyPlanData | null>(null);
  const [planSourceTitle, setPlanSourceTitle] = useState('');
  const [planServing, setPlanServing] = useState<{ provider?: string; model?: string }>({});
  const [savedPlans, setSavedPlans] = useState<SavedStudyPlan[]>([]);
  const [savingPlan, setSavingPlan] = useState(false);
  const [deletingPlanId, setDeletingPlanId] = useState<string | null>(null);

  // ---------------- TIMED MOCK EXAM STATE (BROWSER LOCALSTORAGE ONLY) ----------------
  const [mockQuestionCount, setMockQuestionCount] = useState<MockExamCount>(10);
  const [mockExamModeType, setMockExamModeType] = useState<MockExamModeType>('mixed');
  const [mockDurationMinutes, setMockDurationMinutes] = useState<MockExamDurationMinutes>(30);
  const [generatingMockExam, setGeneratingMockExam] = useState(false);
  const [mockExamModalOpen, setMockExamModalOpen] = useState(false);
  const [activeMockSession, setActiveMockSession] = useState<ActiveMockExamSession | null>(null);
  const [gradingMockExam, setGradingMockExam] = useState(false);
  const [mockGradingError, setMockGradingError] = useState<string | null>(null);
  const [activeGradeResult, setActiveGradeResult] = useState<MockExamGradeResult | null>(null);
  const [activeGradedPaper, setActiveGradedPaper] = useState<MockExamPaper | null>(null);
  const [mockServingMeta, setMockServingMeta] = useState<{ provider?: string; model?: string }>({});
  const [mockHistory, setMockHistory] = useState<MockExamHistoryEntry[]>([]);

  const attachedPdfDocs = useMemo<IndexedPdfDocument[]>(
    () => [...(questionPaper ? [questionPaper] : []), ...referenceBooks],
    [questionPaper, referenceBooks]
  );

  // Keep selectedAttachedPdfId valid as PDFs are added/removed
  useEffect(() => {
    if (
      selectedAttachedPdfId !== 'all' &&
      !attachedPdfDocs.some((d) => d.id === selectedAttachedPdfId)
    ) {
      setSelectedAttachedPdfId('all');
    }
  }, [attachedPdfDocs, selectedAttachedPdfId]);

  // Hydrate browser-local active mock exam session & attempt history (zero Firestore usage)
  useEffect(() => {
    const uid = user?.uid ?? null;
    setActiveMockSession(loadActiveMockExamSession(uid));
    setMockHistory(loadMockExamHistory(uid));
  }, [user?.uid]);

  // Keep selectedFileId valid if Study Brain catalog updates
  useEffect(() => {
    if (studyBrainFiles.length === 0) {
      setSelectedFileId('');
      return;
    }
    if (!selectedFileId || !studyBrainFiles.some((f) => f.id === selectedFileId)) {
      const firstId = studyBrainFiles[0]?.id ?? '';
      if (firstId) setSelectedFileId(firstId);
    }
  }, [selectedFileId, studyBrainFiles]);

  // Load saved decks and plans from client-side Firebase Web SDK when signed in
  const loadSavedCollections = useCallback(async () => {
    if (!user) {
      setSavedDecks([]);
      setSavedPlans([]);
      return;
    }
    try {
      const [decks, plans] = await Promise.all([
        listSavedFlashcardDecks(user.uid),
        listSavedStudyPlans(user.uid),
      ]);
      setSavedDecks(decks);
      setSavedPlans(plans);
    } catch (err) {
      console.warn('[StudySuite] Could not load saved decks/plans:', err);
    }
  }, [user]);

  useEffect(() => {
    void loadSavedCollections();
  }, [loadSavedCollections]);

  const selectedStudyBrainFile = useMemo(
    () => studyBrainFiles.find((f) => f.id === selectedFileId) ?? null,
    [selectedFileId, studyBrainFiles]
  );

  /**
   * Resolves shared source input: either custom topic or live BM25/overview retrieval
   * from the selected AI_STUDY_BRAIN file via studyBrainSearch.ts.
   */
  async function resolveStudySource(fallbackTopic?: string): Promise<{
    topic: string;
    sourceTitle?: string;
    sourceContext?: string;
    tocOutline?: string[];
  }> {
    if (sourceMode === 'attached_pdf') {
      if (attachedPdfDocs.length === 0) {
        throw new Error(
          'Attach a Book, Lecture Slides, or Past Question Paper PDF in the composer first, or switch to Study Brain / Custom Topic.'
        );
      }
      const packed = buildMockExamContextFromLocalPdfs({
        questionPaper,
        referenceBooks,
        selectedDocId: selectedAttachedPdfId,
        focusQuery,
      });
      if (!packed.sourceContext.trim()) {
        throw new Error(
          'The selected PDF appears to contain scanned images with no selectable text yet. Switch to a text PDF, Study Brain note, or Custom Topic.'
        );
      }
      const topicLabel = focusQuery.trim()
        ? `${packed.sourceTitle} — ${focusQuery.trim()}`
        : fallbackTopic?.trim() || packed.sourceTitle;
      return {
        topic: topicLabel,
        sourceTitle: packed.sourceTitle,
        sourceContext: packed.sourceContext,
      };
    }

    if (sourceMode === 'study_brain' && selectedStudyBrainFile && selectedStudyBrainFile.id) {
      if (!user) {
        onRequireSignIn();
        throw new Error('Please sign in to read your AI_STUDY_BRAIN files.');
      }

      const indexed = await ensureStudyBrainFileIndexed(user.uid, {
        id: selectedStudyBrainFile.id,
        updatedAt: selectedStudyBrainFile.updatedAt ?? '',
        shardCount: selectedStudyBrainFile.shardCount ?? 0,
      });

      const queryForSearch = focusQuery.trim() || 'overview';
      const retrieved = buildContextForIndexedFile(
        indexed,
        queryForSearch,
        STUDY_BRAIN_RETRIEVAL_MAX_CHARS
      );

      const topicLabel = focusQuery.trim()
        ? `${selectedStudyBrainFile.title} — ${focusQuery.trim()}`
        : fallbackTopic?.trim() || selectedStudyBrainFile.title;

      return {
        topic: topicLabel,
        sourceTitle: selectedStudyBrainFile.title,
        sourceContext: retrieved.content,
        tocOutline:
          indexed.tocOutline.length > 0
            ? indexed.tocOutline
            : selectedStudyBrainFile.tocOutline,
      };
    }

    const topicText = (fallbackTopic?.trim() || customTopic.trim()).slice(0, 400);
    if (!topicText) {
      throw new Error(
        sourceMode === 'study_brain'
          ? 'Select a saved AI_STUDY_BRAIN file first, or switch to Custom Topic.'
          : 'Enter a topic or exam subject first.'
      );
    }
    return { topic: topicText };
  }

  // ==================== TIMED MOCK EXAM HANDLERS ====================
  async function handleGenerateMockExam() {
    if (!user) {
      onRequireSignIn();
      return;
    }
    setGeneratingMockExam(true);
    setError(null);
    setStatusMessage(null);
    setMockGradingError(null);
    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        onRequireSignIn();
        return;
      }

      const source = await resolveStudySource();
      const res = await generateMockExam({
        token,
        topic: source.topic,
        sourceTitle: source.sourceTitle,
        sourceContext: source.sourceContext,
        questionCount: mockQuestionCount,
        examMode: mockExamModeType,
        durationMinutes: mockDurationMinutes,
        banglaSimple,
        userProfile,
      });

      if (res.usage) onQuotaUpdate?.(res.usage);

      const now = Date.now();
      const newSession: ActiveMockExamSession = {
        exam: res.exam,
        sourceContextSnapshot: (source.sourceContext ?? '').slice(0, 14_000),
        answers: {},
        flaggedIds: [],
        currentIndex: 0,
        startedAtMs: now,
        endsAtMs: now + res.exam.durationMinutes * 60 * 1000,
        banglaSimple,
        provider: res.provider,
        model: res.model,
      };

      saveActiveMockExamSession(user.uid, newSession);
      setActiveMockSession(newSession);
      setActiveGradeResult(null);
      setActiveGradedPaper(null);
      setMockServingMeta({ provider: res.provider, model: res.model });
      setMockExamModalOpen(true);
      setStatusMessage(
        `Mock exam ready (${res.exam.questions.length} questions · ${res.exam.totalMarks} marks · ${res.exam.durationMinutes}m).`
      );
    } catch (err) {
      setError(formatSuiteError(err, 'Could not generate your timed mock exam.'));
    } finally {
      setGeneratingMockExam(false);
    }
  }

  const handleUpdateActiveMockSession = useCallback(
    (updater: (prev: ActiveMockExamSession) => ActiveMockExamSession) => {
      setActiveMockSession((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        saveActiveMockExamSession(user?.uid ?? null, next);
        return next;
      });
    },
    [user?.uid]
  );

  async function handleSubmitMockExam(autoSubmitted: boolean) {
    if (!activeMockSession || gradingMockExam) return;
    if (!user) {
      onRequireSignIn();
      return;
    }

    setGradingMockExam(true);
    setMockGradingError(null);
    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        onRequireSignIn();
        return;
      }

      const elapsedSeconds = Math.max(
        1,
        Math.min(
          activeMockSession.exam.durationMinutes * 60,
          Math.round((Date.now() - activeMockSession.startedAtMs) / 1000)
        )
      );

      const res = await gradeMockExam({
        token,
        examTitle: activeMockSession.exam.title,
        sourceContext: activeMockSession.sourceContextSnapshot,
        questions: activeMockSession.exam.questions,
        answers: activeMockSession.answers,
        timeUsedSeconds: elapsedSeconds,
        durationMinutes: activeMockSession.exam.durationMinutes,
        autoSubmitted,
        banglaSimple: activeMockSession.banglaSimple,
      });

      if (res.usage) onQuotaUpdate?.(res.usage);

      const completedExam = activeMockSession.exam;
      const historyEntry: MockExamHistoryEntry = {
        id: `attempt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        completedAtIso: new Date().toISOString(),
        exam: completedExam,
        grade: res.grade,
        provider: res.provider ?? activeMockSession.provider,
        model: res.model ?? activeMockSession.model,
      };

      const nextHistory = saveMockExamHistoryEntry(user.uid, historyEntry);
      clearActiveMockExamSession(user.uid);
      setActiveMockSession(null);
      setMockHistory(nextHistory);
      setActiveGradedPaper(completedExam);
      setActiveGradeResult(res.grade);
      setMockServingMeta({
        provider: historyEntry.provider,
        model: historyEntry.model,
      });
      setMockExamModalOpen(true);
    } catch (err) {
      setMockGradingError(formatSuiteError(err, 'Could not grade your mock exam right now.'));
    } finally {
      setGradingMockExam(false);
    }
  }

  function handleRetakeMockExam(examPaper: MockExamPaper) {
    const now = Date.now();
    const restarted: ActiveMockExamSession = {
      exam: {
        ...examPaper,
        id: `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      },
      sourceContextSnapshot: '',
      answers: {},
      flaggedIds: [],
      currentIndex: 0,
      startedAtMs: now,
      endsAtMs: now + examPaper.durationMinutes * 60 * 1000,
      banglaSimple,
    };
    saveActiveMockExamSession(user?.uid ?? null, restarted);
    setActiveMockSession(restarted);
    setActiveGradeResult(null);
    setActiveGradedPaper(null);
    setMockGradingError(null);
    setMockExamModalOpen(true);
  }

  function handleDiscardActiveMockSession() {
    clearActiveMockExamSession(user?.uid ?? null);
    setActiveMockSession(null);
    setMockGradingError(null);
  }

  function handleOpenHistoryScorecard(entry: MockExamHistoryEntry) {
    setActiveGradedPaper(entry.exam);
    setActiveGradeResult(entry.grade);
    setMockServingMeta({ provider: entry.provider, model: entry.model });
    setMockExamModalOpen(true);
  }

  function handleDeleteHistoryEntry(entryId: string) {
    const next = deleteMockExamHistoryEntry(user?.uid ?? null, entryId);
    setMockHistory(next);
  }

  function handleDrillMockWeakTopics(examPaper: MockExamPaper, grade: MockExamGradeResult) {
    const prompt = buildWeakTopicsDrillPrompt(examPaper, grade);
    setMockExamModalOpen(false);
    onFixWeakSpotsInChat(prompt);
  }

  // ==================== FLASHCARDS HANDLERS ====================
  async function handleGenerateFlashcards() {
    if (!user) {
      onRequireSignIn();
      return;
    }
    setGeneratingCards(true);
    setError(null);
    setStatusMessage(null);
    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        onRequireSignIn();
        return;
      }

      const source = await resolveStudySource();
      const res = await generateStudySuite<FlashcardDeckData>({
        token,
        mode: 'flashcards',
        topic: source.topic,
        sourceTitle: source.sourceTitle,
        sourceContext: source.sourceContext,
        tocOutline: source.tocOutline,
        count: cardCount,
        examMode,
        banglaSimple,
        userProfile,
      });

      if (res.usage) onQuotaUpdate?.(res.usage);

      setActiveDeckId(null);
      setDeckTitle(res.data.title);
      setDeckSourceTitle(source.sourceTitle ?? source.topic);
      setCards(res.data.cards);
      setCardIndex(0);
      setIsFlipped(false);
      setShowHint(false);
      setMasteredIds([]);
      setReviewIds([]);
      setDeckServing({ provider: res.provider, model: res.model });
      setStatusMessage(`Generated ${res.data.cards.length} flashcards.`);
    } catch (err) {
      setError(formatSuiteError(err, 'Could not generate flashcards.'));
    } finally {
      setGeneratingCards(false);
    }
  }

  function handleShuffleCards() {
    if (cards.length <= 1) return;
    const shuffled = [...cards];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setCards(shuffled);
    setCardIndex(0);
    setIsFlipped(false);
    setShowHint(false);
  }

  async function handleRateCard(rating: 'mastered' | 'review') {
    const current = cards[cardIndex];
    if (!current) return;

    const nextMastered =
      rating === 'mastered'
        ? Array.from(new Set([...masteredIds, current.id]))
        : masteredIds.filter((id) => id !== current.id);
    const nextReview =
      rating === 'review'
        ? Array.from(new Set([...reviewIds, current.id]))
        : reviewIds.filter((id) => id !== current.id);

    setMasteredIds(nextMastered);
    setReviewIds(nextReview);

    // Advance cleanly to next card
    if (cardIndex < cards.length - 1) {
      setCardIndex((prev) => prev + 1);
      setIsFlipped(false);
      setShowHint(false);
    } else {
      setIsFlipped(false);
      setShowHint(false);
    }

    if (user && activeDeckId) {
      try {
        await updateFlashcardDeckProgress(user.uid, activeDeckId, nextMastered, nextReview);
        setSavedDecks((prev) =>
          prev.map((d) =>
            d.id === activeDeckId
              ? { ...d, masteredIds: nextMastered, reviewIds: nextReview }
              : d
          )
        );
      } catch (err) {
        setError(formatSuiteError(err, 'Could not sync flashcard progress.'));
      }
    }
  }

  async function handleSaveDeck() {
    if (!user) {
      onRequireSignIn();
      return;
    }
    if (cards.length === 0) return;

    setSavingDeck(true);
    setError(null);
    setStatusMessage(null);
    try {
      const saved = await saveFlashcardDeck(user.uid, {
        id: activeDeckId ?? undefined,
        title: deckTitle || 'Study Flashcards',
        sourceTitle: deckSourceTitle,
        cards,
        masteredIds,
        reviewIds,
        provider: deckServing.provider,
        model: deckServing.model,
      });

      setActiveDeckId(saved.id);
      setSavedDecks((prev) => [saved, ...prev.filter((d) => d.id !== saved.id)]);
      setStatusMessage(`Saved deck "${saved.title}" to your Study Suite.`);
    } catch (err) {
      setError(formatSuiteError(err, 'Could not save flashcard deck.'));
    } finally {
      setSavingDeck(false);
    }
  }

  function handleLoadSavedDeck(deck: SavedFlashcardDeck) {
    setActiveDeckId(deck.id);
    setDeckTitle(deck.title);
    setDeckSourceTitle(deck.sourceTitle);
    setCards(deck.cards);
    setCardIndex(0);
    setIsFlipped(false);
    setShowHint(false);
    setMasteredIds(deck.masteredIds);
    setReviewIds(deck.reviewIds);
    setDeckServing({ provider: deck.provider, model: deck.model });
    setError(null);
    setStatusMessage(null);
  }

  async function handleDeleteSavedDeck(deck: SavedFlashcardDeck) {
    if (!user) {
      onRequireSignIn();
      return;
    }
    setDeletingDeckId(deck.id);
    setError(null);
    try {
      await deleteSavedFlashcardDeck(user.uid, deck.id);
      setSavedDecks((prev) => prev.filter((d) => d.id !== deck.id));
      if (activeDeckId === deck.id) {
        setActiveDeckId(null);
      }
      setStatusMessage(`Deleted deck "${deck.title}".`);
    } catch (err) {
      setError(formatSuiteError(err, `Could not delete "${deck.title}".`));
    } finally {
      setDeletingDeckId(null);
    }
  }

  // ==================== QUIZ HANDLERS ====================
  async function handleGenerateQuiz() {
    if (!user) {
      onRequireSignIn();
      return;
    }
    setGeneratingQuiz(true);
    setError(null);
    setStatusMessage(null);
    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        onRequireSignIn();
        return;
      }

      const source = await resolveStudySource();
      const res = await generateStudySuite<QuizData>({
        token,
        mode: 'quiz',
        topic: source.topic,
        sourceTitle: source.sourceTitle,
        sourceContext: source.sourceContext,
        tocOutline: source.tocOutline,
        count: quizCount,
        difficulty: quizDifficulty,
        examMode,
        banglaSimple,
        userProfile,
      });

      if (res.usage) onQuotaUpdate?.(res.usage);

      setQuiz(res.data);
      setQuizServing({ provider: res.provider, model: res.model });
      setSelectedAnswers({});
      setQuizSubmitted(false);
      setStatusMessage(
        `Generated ${res.data.questions.length} ${res.data.difficulty} practice questions.`
      );
    } catch (err) {
      setError(formatSuiteError(err, 'Could not generate practice quiz.'));
    } finally {
      setGeneratingQuiz(false);
    }
  }

  function handleSelectQuizOption(questionId: string, optIdx: number) {
    if (quizSubmitted) return;
    if (gradingMode === 'instant' && selectedAnswers[questionId] !== undefined) {
      return; // Lock once answered in instant feedback mode
    }
    setSelectedAnswers((prev) => ({ ...prev, [questionId]: optIdx }));
  }

  const quizStats = useMemo(() => {
    if (!quiz) {
      return { answered: 0, total: 0, correct: 0, pct: 0, isGraded: false, missed: [] as QuizData['questions'] };
    }
    const total = quiz.questions.length;
    const answered = quiz.questions.filter((q) => selectedAnswers[q.id] !== undefined).length;
    const isGraded = quizSubmitted || (gradingMode === 'instant' && answered === total && total > 0);
    let correct = 0;
    const missed: QuizData['questions'] = [];
    for (const q of quiz.questions) {
      const picked = selectedAnswers[q.id];
      if (picked === q.correctIndex) {
        correct += 1;
      } else if (picked !== undefined || quizSubmitted) {
        missed.push(q);
      }
    }
    const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
    return { answered, total, correct, pct, isGraded, missed };
  }, [gradingMode, quiz, quizSubmitted, selectedAnswers]);

  function handleFixWeakSpotsInChat() {
    if (!quiz) return;
    const missed = quizStats.missed;
    if (missed.length === 0) return;

    const lines: string[] = [
      `I just took the "${quiz.title}" (${quiz.difficulty}) practice quiz and scored ${quizStats.correct}/${quizStats.total} (${quizStats.pct}%).`,
      `Please help me fix my weak spots on these ${missed.length} missed question(s) — explain the underlying concept, why my answer was wrong, give a worked example, and end with 2 quick check questions:`,
      '',
    ];

    missed.slice(0, 8).forEach((q, idx) => {
      const chosenIdx = selectedAnswers[q.id];
      const chosenLabel =
        chosenIdx !== undefined
          ? `${OPTION_LETTERS[chosenIdx]}. ${q.options[chosenIdx]}`
          : 'Unanswered';
      const rightLabel = `${OPTION_LETTERS[q.correctIndex]}. ${q.options[q.correctIndex]}`;
      const pageNote = q.pageRef ? ` ${q.pageRef}` : '';
      lines.push(`${idx + 1}. [${q.topicTag}${pageNote}] ${q.question}`);
      lines.push(`   - My answer: ${chosenLabel}`);
      lines.push(`   - Correct answer: ${rightLabel}`);
    });

    onFixWeakSpotsInChat(lines.join('\n'));
  }

  // ==================== STUDY PLANNER HANDLERS ====================
  function handleExamDateChange(nextDate: string) {
    setExamDate(nextDate);
    if (nextDate) {
      const targetMs = Date.parse(nextDate);
      if (Number.isFinite(targetMs)) {
        const diffDays = Math.ceil((targetMs - Date.now()) / (1000 * 60 * 60 * 24));
        setDaysAvailable(Math.min(30, Math.max(1, diffDays)));
      }
    }
  }

  async function handleGeneratePlan() {
    if (!user) {
      onRequireSignIn();
      return;
    }
    setGeneratingPlan(true);
    setError(null);
    setStatusMessage(null);
    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        onRequireSignIn();
        return;
      }

      const source = await resolveStudySource(examName.trim() || customTopic.trim());
      const topicForPlan = examName.trim() || source.topic;

      const res = await generateStudySuite<StudyPlanData>({
        token,
        mode: 'planner',
        topic: topicForPlan,
        sourceTitle: source.sourceTitle,
        sourceContext: source.sourceContext,
        tocOutline: source.tocOutline,
        examDate: examDate || undefined,
        daysAvailable,
        dailyHours,
        weakTopics: weakTopics.trim() || undefined,
        examMode,
        banglaSimple,
        userProfile,
      });

      if (res.usage) onQuotaUpdate?.(res.usage);

      setActivePlanId(null);
      setPlan(res.data);
      setPlanSourceTitle(source.sourceTitle ?? topicForPlan);
      setPlanServing({ provider: res.provider, model: res.model });
      setStatusMessage(`Generated ${res.data.days.length}-day exam study plan.`);
    } catch (err) {
      setError(formatSuiteError(err, 'Could not generate study plan.'));
    } finally {
      setGeneratingPlan(false);
    }
  }

  async function handleTogglePlanTask(dayIndex: number, taskId: string) {
    if (!plan) return;
    const nextDays: PlannerDay[] = plan.days.map((day, idx) =>
      idx === dayIndex
        ? {
            ...day,
            tasks: day.tasks.map((task) =>
              task.id === taskId ? { ...task, done: !task.done } : task
            ),
          }
        : day
    );

    setPlan({ ...plan, days: nextDays });

    if (user && activePlanId) {
      try {
        await updateStudyPlanDays(user.uid, activePlanId, nextDays);
        setSavedPlans((prev) =>
          prev.map((p) => (p.id === activePlanId ? { ...p, days: nextDays } : p))
        );
      } catch (err) {
        setError(formatSuiteError(err, 'Could not save task checkbox update.'));
      }
    }
  }

  async function handleSavePlan() {
    if (!user) {
      onRequireSignIn();
      return;
    }
    if (!plan) return;

    setSavingPlan(true);
    setError(null);
    setStatusMessage(null);
    try {
      const saved = await saveStudyPlan(user.uid, {
        id: activePlanId ?? undefined,
        title: plan.title,
        summary: plan.summary,
        sourceTitle: planSourceTitle,
        examDate,
        dailyHours,
        days: plan.days,
        provider: planServing.provider,
        model: planServing.model,
      });

      setActivePlanId(saved.id);
      setSavedPlans((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
      setStatusMessage(`Saved plan "${saved.title}". Checked tasks now auto-save.`);
    } catch (err) {
      setError(formatSuiteError(err, 'Could not save study plan.'));
    } finally {
      setSavingPlan(false);
    }
  }

  function handleLoadSavedPlan(saved: SavedStudyPlan) {
    setActivePlanId(saved.id);
    setPlan({ title: saved.title, summary: saved.summary, days: saved.days });
    setPlanSourceTitle(saved.sourceTitle);
    setExamDate(saved.examDate);
    setDailyHours(saved.dailyHours);
    setPlanServing({ provider: saved.provider, model: saved.model });
    setError(null);
    setStatusMessage(null);
  }

  async function handleDeleteSavedPlan(saved: SavedStudyPlan) {
    if (!user) {
      onRequireSignIn();
      return;
    }
    setDeletingPlanId(saved.id);
    setError(null);
    try {
      await deleteSavedStudyPlan(user.uid, saved.id);
      setSavedPlans((prev) => prev.filter((p) => p.id !== saved.id));
      if (activePlanId === saved.id) {
        setActivePlanId(null);
      }
      setStatusMessage(`Deleted plan "${saved.title}".`);
    } catch (err) {
      setError(formatSuiteError(err, `Could not delete "${saved.title}".`));
    } finally {
      setDeletingPlanId(null);
    }
  }

  const planProgress = useMemo(() => {
    if (!plan) return { done: 0, total: 0, pct: 0 };
    let done = 0;
    let total = 0;
    for (const day of plan.days) {
      for (const task of day.tasks) {
        total += 1;
        if (task.done) done += 1;
      }
    }
    return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
  }, [plan]);

  const currentCard = cards[cardIndex] ?? null;
  const masteryPct = cards.length > 0 ? Math.round((masteredIds.length / cards.length) * 100) : 0;

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--flux-ink-primary)]">
            <GraduationCap
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--flux-accent)' }}
              aria-hidden="true"
            />
            <span>Study Suite · Active Recall &amp; Exam Prep</span>
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
          Generate interactive flashcards, practice quizzes, timed mock exams with AI grading, and day-by-day study plans from any topic, attached PDFs, or your AI_STUDY_BRAIN vault.
        </p>

        {/* 4-Tab Switcher */}
        <div
          role="tablist"
          aria-label="Study Suite tools"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-1"
        >
          {(
            [
              { id: 'flashcards', label: 'Flashcards', icon: Layers },
              { id: 'quiz', label: 'Quiz', icon: ClipboardCheck },
              { id: 'mock_exam', label: 'Mock Exam', icon: Timer },
              { id: 'planner', label: 'Planner', icon: Calendar },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setSubTab(item.id);
                  setError(null);
                  setStatusMessage(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap flux-focus-ring ${
                  active
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Synced Nex Study Toggles: Exam mode & Simple Bangla */}
        {(onToggleExamMode || onToggleBanglaSimple) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-[var(--flux-border)]/70">
            {onToggleExamMode && (
              <button
                type="button"
                onClick={() => onToggleExamMode(!examMode)}
                aria-pressed={examMode}
                title="University exam marks-style format (Definition, Steps, Final Answer, Diagram description)"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer flux-focus-ring ${
                  examMode
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                }`}
              >
                <GraduationCap className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>Exam mode: {examMode ? 'ON' : 'OFF'}</span>
              </button>
            )}
            {onToggleBanglaSimple && (
              <button
                type="button"
                onClick={() => onToggleBanglaSimple(!banglaSimple)}
                aria-pressed={banglaSimple}
                title="Explain in simple Bangla while keeping formulas and technical terms in English"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer flux-focus-ring ${
                  banglaSimple
                    ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                }`}
              >
                <Languages className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span className="font-bangla">Simple বাংলা: {banglaSimple ? 'ON' : 'OFF'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Sign-In Guard */}
      {!user ? (
        <div className="p-4 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-center space-y-3">
          <p className="text-xs text-[var(--flux-ink-secondary)]">
            Sign in with Google or continue as a Guest to generate flashcards, practice quizzes, and saved study plans.
          </p>
          <button
            type="button"
            onClick={onRequireSignIn}
            className="w-full px-4 py-2 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
          >
            Sign in to open Study Suite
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

          {/* Shared Source Selector across Flashcards, Quiz, Mock Exam, and Planner */}
          <div className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--flux-ink-primary)]">
                Study Source
              </span>
              <div className="inline-flex rounded-lg p-0.5 bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[10px]">
                <button
                  type="button"
                  onClick={() => setSourceMode('topic')}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    sourceMode === 'topic'
                      ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                  }`}
                >
                  Topic
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('study_brain')}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    sourceMode === 'study_brain'
                      ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                  }`}
                >
                  Brain ({studyBrainFiles.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSourceMode('attached_pdf')}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    sourceMode === 'attached_pdf'
                      ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                  }`}
                >
                  PDFs ({attachedPdfDocs.length})
                </button>
              </div>
            </div>

            {sourceMode === 'topic' ? (
              <input
                type="text"
                value={customTopic}
                onChange={(e) => setCustomTopic(e.target.value)}
                maxLength={400}
                placeholder="e.g., Operating Systems Deadlocks & Paging, Graph Algorithms, Computer Networks"
                aria-label="Custom study topic"
                className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
              />
            ) : sourceMode === 'attached_pdf' ? (
              attachedPdfDocs.length === 0 ? (
                <p className="text-[11px] text-[var(--flux-ink-muted)] leading-relaxed">
                  No Book, Lecture Slides, or Past Question Paper PDFs attached yet. Attach PDFs using the book icon in the chat composer, or switch to Study Brain / Topic.
                </p>
              ) : (
                <div className="space-y-2">
                  <select
                    value={selectedAttachedPdfId}
                    onChange={(e) => setSelectedAttachedPdfId(e.target.value)}
                    aria-label="Select attached Book, Slides, or Question Paper PDF"
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border-strong)] text-[var(--flux-ink-primary)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                  >
                    {attachedPdfDocs.length > 1 && (
                      <option
                        value="all"
                        className="bg-[#ffffff] dark:bg-[#0e1528] text-[var(--flux-ink-primary)]"
                      >
                        All Attached PDFs ({attachedPdfDocs.length} files fused)
                      </option>
                    )}
                    {attachedPdfDocs.map((doc) => {
                      const tag =
                        doc.slot === 'question'
                          ? 'Q-Paper'
                          : getReferenceSourceKind(doc) === 'slides'
                            ? 'Slides'
                            : 'Book';
                      return (
                        <option
                          key={doc.id}
                          value={doc.id}
                          className="bg-[#ffffff] dark:bg-[#0e1528] text-[var(--flux-ink-primary)]"
                        >
                          [{tag}] {doc.title} ({doc.totalPages}p)
                        </option>
                      );
                    })}
                  </select>
                  <input
                    type="text"
                    value={focusQuery}
                    onChange={(e) => setFocusQuery(e.target.value)}
                    maxLength={240}
                    placeholder="Optional chapters / focus topics (e.g., Memory Hierarchy, Virtual Memory)"
                    aria-label="Optional chapter or focus query"
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                  />
                </div>
              )
            ) : studyBrainFiles.length === 0 ? (
              <p className="text-[11px] text-[var(--flux-ink-muted)]">
                No saved files in AI_STUDY_BRAIN yet. Upload a PDF or note in the Study Brain tab, or switch to Topic / Attached PDFs.
              </p>
            ) : (
              <div className="space-y-2">
                <select
                  value={selectedFileId}
                  onChange={(e) => setSelectedFileId(e.target.value)}
                  aria-label="Select AI_STUDY_BRAIN file"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border-strong)] text-[var(--flux-ink-primary)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                >
                  {studyBrainFiles.map((file) => (
                    <option
                      key={file.id ?? file.title}
                      value={file.id ?? ''}
                      className="bg-[#ffffff] dark:bg-[#0e1528] text-[var(--flux-ink-primary)]"
                    >
                      {file.title}
                      {file.pageCount && file.pageCount > 1 ? ` (${file.pageCount}p)` : ''}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={focusQuery}
                  onChange={(e) => setFocusQuery(e.target.value)}
                  maxLength={240}
                  placeholder="Optional chapter / focus query (e.g., Week 8 Knowledge Distillation, Week 11 McNemar test)"
                  aria-label="Optional chapter or focus query"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                />
              </div>
            )}
          </div>

          {/* ================================================================ */}
          {/* SUB-TAB 1: FLASHCARDS                                            */}
          {/* ================================================================ */}
          {subTab === 'flashcards' && (
            <div className="space-y-3.5">
              {/* Generator Controls */}
              <div className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    Cards to generate
                  </span>
                  <div className="flex items-center gap-1">
                    {FLASHCARD_COUNTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setCardCount(n)}
                        className={`px-2 py-0.5 rounded-lg text-[11px] font-mono border transition-colors cursor-pointer ${
                          cardCount === n
                            ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                            : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={generatingCards}
                  onClick={() => void handleGenerateFlashcards()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-50"
                >
                  {generatingCards ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Generating flashcards…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Generate Flashcards</span>
                    </>
                  )}
                </button>
              </div>

              {/* Active Flashcard Deck Runner */}
              {currentCard && (
                <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)] truncate">
                        {deckTitle}
                      </h3>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-mono text-[var(--flux-ink-muted)] tabular-nums">
                          Card {cardIndex + 1} / {cards.length}
                        </span>
                        {currentCard.pageRef && (
                          <span className="px-1.5 py-0.5 rounded bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] text-[10px] font-mono text-[var(--flux-accent-ink)]">
                            {currentCard.pageRef}
                          </span>
                        )}
                        <AdminModelBadge
                          isAdmin={isAdmin}
                          provider={deckServing.provider}
                          model={deckServing.model}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={savingDeck}
                      onClick={() => void handleSaveDeck()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {savingDeck ? (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      ) : activeDeckId ? (
                        <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                      ) : (
                        <Save className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>{activeDeckId ? 'Saved' : 'Save Deck'}</span>
                    </button>
                  </div>

                  {/* Mastery Progress Bar */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[var(--flux-ink-muted)] tabular-nums">
                      <span>
                        Mastery: {masteredIds.length}/{cards.length} ({masteryPct}%)
                      </span>
                      {reviewIds.length > 0 && (
                        <span className="text-amber-600 dark:text-amber-400">
                          {reviewIds.length} to review
                        </span>
                      )}
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${masteryPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Click-to-Flip Card */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setIsFlipped((prev) => !prev)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setIsFlipped((prev) => !prev);
                      }
                    }}
                    aria-label={isFlipped ? 'Flashcard answer — click to flip to front' : 'Flashcard question — click to flip to answer'}
                    className={`min-h-[168px] p-4 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-3 flux-focus-ring ${
                      isFlipped
                        ? 'bg-[var(--flux-accent-tint)]/55 border-[var(--flux-accent-border)]'
                        : 'bg-[var(--flux-surface-muted)]/50 border-[var(--flux-border-strong)] hover:border-[var(--flux-accent-border)]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider font-semibold text-[var(--flux-ink-muted)]">
                      <span>{isFlipped ? 'Back · Answer' : 'Front · Prompt'}</span>
                      <span>Click to flip</span>
                    </div>

                    <div className="text-xs">
                      <MarkdownRenderer content={isFlipped ? currentCard.back : currentCard.front} />
                    </div>

                    {!isFlipped && currentCard.hint && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="pt-1 border-t border-[var(--flux-border)]/60"
                      >
                        {showHint ? (
                          <p className="text-[11px] text-[var(--flux-ink-secondary)]">
                            <span className="font-semibold">Hint:</span> {currentCard.hint}
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setShowHint(true)}
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--flux-accent-ink)] hover:underline cursor-pointer"
                          >
                            <HelpCircle className="w-3 h-3" aria-hidden="true" />
                            <span>Show hint</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Got It / Review Again Rating Buttons */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => void handleRateCard('review')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                        reviewIds.includes(currentCard.id)
                          ? 'bg-amber-500/20 border-amber-500/50 text-amber-700 dark:text-amber-300'
                          : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border)] text-[var(--flux-ink-primary)] hover:border-amber-500/50'
                      }`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Review Again</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRateCard('mastered')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                        masteredIds.includes(currentCard.id)
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                          : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border)] text-[var(--flux-ink-primary)] hover:border-emerald-500/50'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Got It</span>
                    </button>
                  </div>

                  {/* Navigation & Shuffle */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--flux-border)]/70">
                    <button
                      type="button"
                      disabled={cardIndex === 0}
                      onClick={() => {
                        setCardIndex((prev) => Math.max(0, prev - 1));
                        setIsFlipped(false);
                        setShowHint(false);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Prev</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleShuffleCards}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] cursor-pointer"
                    >
                      <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Shuffle</span>
                    </button>

                    <button
                      type="button"
                      disabled={cardIndex >= cards.length - 1}
                      onClick={() => {
                        setCardIndex((prev) => Math.min(cards.length - 1, prev + 1));
                        setIsFlipped(false);
                        setShowHint(false);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] disabled:opacity-40 cursor-pointer"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {/* Saved Decks Switcher */}
              {savedDecks.length > 0 && (
                <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
                  <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    <span className="inline-flex items-center gap-1.5">
                      <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Saved Decks ({savedDecks.length})</span>
                    </span>
                  </div>
                  <div className="divide-y divide-[var(--flux-border)]/70 max-h-48 overflow-y-auto">
                    {savedDecks.map((deck) => {
                      const isSelected = activeDeckId === deck.id;
                      const pct =
                        deck.cards.length > 0
                          ? Math.round((deck.masteredIds.length / deck.cards.length) * 100)
                          : 0;
                      return (
                        <div
                          key={deck.id}
                          className={`px-3 py-2 flex items-center justify-between gap-2 ${
                            isSelected ? 'bg-[var(--flux-accent-tint)]/45' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleLoadSavedDeck(deck)}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <p className="text-xs font-medium text-[var(--flux-ink-primary)] truncate">
                              {deck.title}
                            </p>
                            <p className="text-[10px] text-[var(--flux-ink-muted)] tabular-nums">
                              {deck.cards.length} cards · {pct}% mastered
                            </p>
                          </button>
                          <button
                            type="button"
                            disabled={deletingDeckId === deck.id}
                            onClick={() => void handleDeleteSavedDeck(deck)}
                            aria-label={`Delete deck ${deck.title}`}
                            className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-45"
                          >
                            {deletingDeckId === deck.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* SUB-TAB 2: PRACTICE QUIZ                                         */}
          {/* ================================================================ */}
          {subTab === 'quiz' && (
            <div className="space-y-3.5">
              {/* Quiz Settings */}
              <div className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    Questions
                  </span>
                  <div className="flex items-center gap-1">
                    {QUIZ_COUNTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setQuizCount(n)}
                        className={`px-2 py-0.5 rounded-lg text-[11px] font-mono border transition-colors cursor-pointer ${
                          quizCount === n
                            ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                            : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    Difficulty
                  </span>
                  <div className="flex items-center gap-1">
                    {QUIZ_DIFFICULTIES.map((diff) => (
                      <button
                        key={diff}
                        type="button"
                        onClick={() => setQuizDifficulty(diff)}
                        className={`px-2 py-0.5 rounded-lg text-[11px] border transition-colors cursor-pointer ${
                          quizDifficulty === diff
                            ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                            : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                        }`}
                      >
                        {diff}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    Grading
                  </span>
                  <div className="inline-flex rounded-lg p-0.5 bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[10px]">
                    <button
                      type="button"
                      onClick={() => setGradingMode('instant')}
                      className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                        gradingMode === 'instant'
                          ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                          : 'text-[var(--flux-ink-muted)]'
                      }`}
                    >
                      Instant Feedback
                    </button>
                    <button
                      type="button"
                      onClick={() => setGradingMode('submit_all')}
                      className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                        gradingMode === 'submit_all'
                          ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                          : 'text-[var(--flux-ink-muted)]'
                      }`}
                    >
                      Submit All
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={generatingQuiz}
                  onClick={() => void handleGenerateQuiz()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-50"
                >
                  {generatingQuiz ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Generating practice quiz…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Generate Practice Quiz</span>
                    </>
                  )}
                </button>
              </div>

              {/* Active Quiz Runner */}
              {quiz && (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                          {quiz.title}
                        </h3>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="px-1.5 py-0.5 rounded bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] text-[var(--flux-accent-ink)] font-medium">
                            {quiz.difficulty}
                          </span>
                          <span className="text-[var(--flux-ink-muted)] tabular-nums">
                            {quizStats.answered}/{quizStats.total} answered
                          </span>
                          <AdminModelBadge
                            isAdmin={isAdmin}
                            provider={quizServing.provider}
                            model={quizServing.model}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAnswers({});
                          setQuizSubmitted(false);
                        }}
                        title="Reset quiz answers"
                        className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    {/* Score Summary & Fix Weak Spots CTA */}
                    {quizStats.isGraded && (
                      <div className="p-2.5 rounded-lg bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                            Final Score: {quizStats.pct}%
                          </span>
                          <span className="text-[11px] font-mono text-[var(--flux-ink-secondary)] tabular-nums">
                            {quizStats.correct} / {quizStats.total} correct
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[var(--flux-surface-solid)] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              quizStats.pct >= 80
                                ? 'bg-emerald-500'
                                : quizStats.pct >= 50
                                  ? 'bg-amber-500'
                                  : 'bg-red-500'
                            }`}
                            style={{ width: `${quizStats.pct}%` }}
                          />
                        </div>
                        {quizStats.missed.length > 0 ? (
                          <button
                            type="button"
                            onClick={handleFixWeakSpotsInChat}
                            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
                          >
                            <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              Fix Weak Spots in Chat ({quizStats.missed.length} missed)
                            </span>
                          </button>
                        ) : (
                          <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                            Perfect score! Try increasing difficulty to Hard or generating a fresh set.
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Question Cards */}
                  <div className="space-y-2.5">
                    {quiz.questions.map((q, qIdx) => {
                      const picked = selectedAnswers[q.id];
                      const revealed =
                        quizSubmitted || (gradingMode === 'instant' && picked !== undefined);
                      const isCorrect = picked === q.correctIndex;

                      return (
                        <div
                          key={q.id}
                          className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                            <span className="font-mono font-semibold text-[var(--flux-ink-muted)]">
                              Q{qIdx + 1} · {q.topicTag}
                            </span>
                            {q.pageRef && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] font-mono text-[var(--flux-accent-ink)]">
                                {q.pageRef}
                              </span>
                            )}
                          </div>

                          <div className="text-xs">
                            <MarkdownRenderer content={q.question} />
                          </div>

                          <div className="space-y-1.5">
                            {q.options.map((opt, optIdx) => {
                              const isPicked = picked === optIdx;
                              const isRightOpt = optIdx === q.correctIndex;

                              let optionClasses =
                                'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/40 text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)]';
                              if (revealed) {
                                if (isRightOpt) {
                                  optionClasses =
                                    'border-emerald-500/60 bg-emerald-500/15 text-[var(--flux-ink-primary)]';
                                } else if (isPicked && !isRightOpt) {
                                  optionClasses =
                                    'border-red-500/60 bg-red-500/15 text-[var(--flux-ink-primary)]';
                                } else {
                                  optionClasses =
                                    'border-[var(--flux-border)]/60 bg-[var(--flux-surface-muted)]/20 text-[var(--flux-ink-muted)]';
                                }
                              } else if (isPicked) {
                                optionClasses =
                                  'border-[var(--flux-accent)] bg-[var(--flux-accent-tint)] text-[var(--flux-ink-primary)]';
                              }

                              return (
                                <button
                                  key={`${q.id}_opt_${optIdx}`}
                                  type="button"
                                  onClick={() => handleSelectQuizOption(q.id, optIdx)}
                                  className={`w-full text-left px-2.5 py-2 rounded-lg border text-xs transition-colors flex items-start gap-2 cursor-pointer ${optionClasses}`}
                                >
                                  <span className="font-mono font-semibold shrink-0 mt-0.5 text-[11px]">
                                    {OPTION_LETTERS[optIdx]}.
                                  </span>
                                  <div className="flex-1 min-w-0 text-xs">
                                    <MarkdownRenderer content={opt} />
                                  </div>
                                  {revealed && isRightOpt && (
                                    <CheckCircle2
                                      className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5"
                                      aria-hidden="true"
                                    />
                                  )}
                                  {revealed && isPicked && !isRightOpt && (
                                    <XCircle
                                      className="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5"
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>

                          {revealed && (
                            <div
                              className={`p-2.5 rounded-lg border text-[11px] space-y-1 ${
                                isCorrect
                                  ? 'bg-emerald-500/10 border-emerald-500/30'
                                  : 'bg-amber-500/10 border-amber-500/30'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 font-semibold">
                                <span
                                  className={
                                    isCorrect
                                      ? 'text-emerald-700 dark:text-emerald-300'
                                      : 'text-amber-700 dark:text-amber-300'
                                  }
                                >
                                  {isCorrect
                                    ? 'Correct'
                                    : `Correct answer: ${OPTION_LETTERS[q.correctIndex]}`}
                                </span>
                                {q.pageRef && (
                                  <span className="font-mono text-[10px] text-[var(--flux-ink-muted)]">
                                    {q.pageRef}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs">
                                <MarkdownRenderer content={q.explanation} />
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Submit All Button */}
                  {gradingMode === 'submit_all' && !quizSubmitted && (
                    <button
                      type="button"
                      disabled={quizStats.answered === 0}
                      onClick={() => setQuizSubmitted(true)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45"
                    >
                      <ClipboardCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        Submit Quiz ({quizStats.answered}/{quizStats.total} answered)
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* SUB-TAB 3: STUDY PLANNER                                         */}
          {/* ================================================================ */}
          {subTab === 'planner' && (
            <div className="space-y-3.5">
              {/* Planner Form */}
              <div className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2.5">
                <input
                  type="text"
                  value={examName}
                  onChange={(e) => setExamName(e.target.value)}
                  maxLength={160}
                  placeholder="Exam / course name (optional if set in Study Source above)"
                  aria-label="Exam or course name"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                />

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] font-medium text-[var(--flux-ink-muted)]">
                      Target Exam Date
                    </span>
                    <input
                      type="date"
                      value={examDate}
                      onChange={(e) => handleExamDateChange(e.target.value)}
                      className="w-full px-2 py-1 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-[10px] font-medium text-[var(--flux-ink-muted)]">
                      Days Available (1–30)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={daysAvailable}
                      onChange={(e) =>
                        setDaysAvailable(
                          Math.min(30, Math.max(1, Number.parseInt(e.target.value || '7', 10)))
                        )
                      }
                      className="w-full px-2 py-1 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-medium text-[var(--flux-ink-muted)]">
                    <span>Daily Study Hours</span>
                    <span className="font-mono text-[var(--flux-ink-primary)] tabular-nums">
                      {dailyHours}h / day
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={8}
                    step={0.5}
                    value={dailyHours}
                    onChange={(e) => setDailyHours(Number(e.target.value))}
                    className="w-full accent-[var(--flux-accent)] cursor-pointer"
                  />
                </label>

                <input
                  type="text"
                  value={weakTopics}
                  onChange={(e) => setWeakTopics(e.target.value)}
                  maxLength={600}
                  placeholder="Weak topics to prioritize (e.g., Backpropagation, Week 11 GRPO, Proofs)"
                  aria-label="Weak topics"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
                />

                <button
                  type="button"
                  disabled={generatingPlan}
                  onClick={() => void handleGeneratePlan()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-50"
                >
                  {generatingPlan ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Building exam schedule…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Generate Study Plan</span>
                    </>
                  )}
                </button>
              </div>

              {/* Active Study Plan Checklist */}
              {plan && (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                          {plan.title}
                        </h3>
                        <AdminModelBadge
                          isAdmin={isAdmin}
                          provider={planServing.provider}
                          model={planServing.model}
                        />
                      </div>

                      <button
                        type="button"
                        disabled={savingPlan}
                        onClick={() => void handleSavePlan()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {savingPlan ? (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        ) : activePlanId ? (
                          <Check className="w-3 h-3 text-emerald-500" aria-hidden="true" />
                        ) : (
                          <Save className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{activePlanId ? 'Saved' : 'Save Plan'}</span>
                      </button>
                    </div>

                    {plan.summary && (
                      <p className="text-[11px] leading-relaxed text-[var(--flux-ink-secondary)]">
                        {plan.summary}
                      </p>
                    )}

                    {/* Total Progress Bar */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] text-[var(--flux-ink-muted)] tabular-nums">
                        <span>
                          Completed: {planProgress.done}/{planProgress.total} tasks
                        </span>
                        <span className="font-mono font-semibold text-[var(--flux-ink-primary)]">
                          {planProgress.pct}%
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                          style={{ width: `${planProgress.pct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Day-by-Day Cards */}
                  <div className="space-y-2.5">
                    {plan.days.map((day, dIdx) => {
                      const dayMins = day.tasks.reduce((sum, t) => sum + t.minutes, 0);
                      const dayDone = day.tasks.filter((t) => t.done).length;
                      return (
                        <div
                          key={`${day.dayNumber}_${dIdx}`}
                          className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                <span className="font-mono font-semibold text-[var(--flux-accent-ink)]">
                                  {day.dateLabel || `Day ${day.dayNumber}`}
                                </span>
                                {day.pageRange && (
                                  <span className="px-1.5 py-0.5 rounded bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] font-mono text-[var(--flux-accent-ink)]">
                                    {day.pageRange}
                                  </span>
                                )}
                              </div>
                              <h4 className="text-xs font-semibold text-[var(--flux-ink-primary)] mt-0.5">
                                {day.focusTopic}
                              </h4>
                            </div>
                            <span className="text-[10px] font-mono text-[var(--flux-ink-muted)] shrink-0 tabular-nums">
                              {dayDone}/{day.tasks.length} · {dayMins}m
                            </span>
                          </div>

                          <ul className="space-y-1.5">
                            {day.tasks.map((task) => (
                              <li key={task.id}>
                                <label className="flex items-start gap-2 p-1.5 rounded-lg hover:bg-[var(--flux-surface-muted)]/60 transition-colors cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={task.done}
                                    onChange={() => void handleTogglePlanTask(dIdx, task.id)}
                                    className="mt-0.5 rounded accent-[var(--flux-accent)] cursor-pointer shrink-0"
                                  />
                                  <span
                                    className={`flex-1 text-xs leading-snug ${
                                      task.done
                                        ? 'line-through text-[var(--flux-ink-muted)]'
                                        : 'text-[var(--flux-ink-primary)]'
                                    }`}
                                  >
                                    {task.label}
                                  </span>
                                  <span className="text-[10px] font-mono text-[var(--flux-ink-muted)] shrink-0 tabular-nums">
                                    {task.minutes}m
                                  </span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Saved Plans Switcher */}
              {savedPlans.length > 0 && (
                <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
                  <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    <span className="inline-flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Saved Study Plans ({savedPlans.length})</span>
                    </span>
                  </div>
                  <div className="divide-y divide-[var(--flux-border)]/70 max-h-48 overflow-y-auto">
                    {savedPlans.map((saved) => {
                      const isSelected = activePlanId === saved.id;
                      const totalTasks = saved.days.reduce((acc, d) => acc + d.tasks.length, 0);
                      const doneTasks = saved.days.reduce(
                        (acc, d) => acc + d.tasks.filter((t) => t.done).length,
                        0
                      );
                      const pct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
                      return (
                        <div
                          key={saved.id}
                          className={`px-3 py-2 flex items-center justify-between gap-2 ${
                            isSelected ? 'bg-[var(--flux-accent-tint)]/45' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleLoadSavedPlan(saved)}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <p className="text-xs font-medium text-[var(--flux-ink-primary)] truncate">
                              {saved.title}
                            </p>
                            <p className="text-[10px] text-[var(--flux-ink-muted)] tabular-nums">
                              {saved.days.length} days · {doneTasks}/{totalTasks} done ({pct}%)
                            </p>
                          </button>
                          <button
                            type="button"
                            disabled={deletingPlanId === saved.id}
                            onClick={() => void handleDeleteSavedPlan(saved)}
                            aria-label={`Delete plan ${saved.title}`}
                            className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-45"
                          >
                            {deletingPlanId === saved.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* SUB-TAB 4: INTERACTIVE TIMED MOCK EXAM                           */}
          {/* ================================================================ */}
          {subTab === 'mock_exam' && (
            <div className="space-y-3.5">
              {/* Active In-Progress Session Resume Card (from browser localStorage) */}
              {activeMockSession && (
                <div className="p-3.5 rounded-xl bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--flux-accent-ink)] truncate">
                        Exam in Progress: {activeMockSession.exam.title}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-[var(--flux-ink-secondary)] mt-0.5">
                        {
                          activeMockSession.exam.questions.filter((q) => {
                            const ans = activeMockSession.answers[q.id];
                            if (!ans) return false;
                            return q.kind === 'mcq'
                              ? typeof ans.selectedOption === 'number'
                              : Boolean(ans.writtenText?.trim());
                          }).length
                        }
                        /{activeMockSession.exam.questions.length} answered ·{' '}
                        {Math.max(
                          0,
                          Math.ceil((activeMockSession.endsAtMs - Date.now()) / 60_000)
                        )}m left
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveGradeResult(null);
                        setActiveGradedPaper(null);
                        setMockExamModalOpen(true);
                      }}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Resume Timed Exam</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDiscardActiveMockSession}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-solid)] text-[var(--flux-ink-muted)] hover:text-rose-500 cursor-pointer"
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}

              {/* Exam Generator Setup Card */}
              <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--flux-ink-primary)] inline-flex items-center gap-1.5">
                    <Timer className="w-3.5 h-3.5 text-[var(--flux-accent)]" aria-hidden="true" />
                    <span>Timed Mock Exam Setup</span>
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-[var(--flux-ink-muted)]">
                    Saved locally
                  </span>
                </div>

                {/* Question Count (5 / 10 / 15) */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    Questions
                  </span>
                  <div className="flex items-center gap-1">
                    {MOCK_EXAM_COUNTS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setMockQuestionCount(n)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors cursor-pointer ${
                          mockQuestionCount === n
                            ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                            : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Countdown Timer (15 / 30 / 60 mins) */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                    Countdown Timer
                  </span>
                  <div className="flex items-center gap-1">
                    {MOCK_EXAM_DURATIONS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => setMockDurationMinutes(mins)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors cursor-pointer whitespace-nowrap ${
                          mockDurationMinutes === mins
                            ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                            : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                        }`}
                      >
                        {mins} min
                      </button>
                    ))}
                  </div>
                </div>

                {/* Exam Mode (MCQ Only / Written / University Mixed Paper) */}
                <div className="space-y-1.5">
                  <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)] block">
                    Paper Format
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {MOCK_EXAM_MODES.map((m) => {
                      const active = mockExamModeType === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          title={m.desc}
                          onClick={() => setMockExamModeType(m.id)}
                          className={`p-2 rounded-xl border text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                              : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
                          }`}
                        >
                          <div className="text-[11px] font-semibold leading-tight">
                            {m.label}
                          </div>
                          <div className="text-[10px] text-[var(--flux-ink-muted)] leading-snug mt-0.5 line-clamp-2">
                            {m.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={generatingMockExam}
                  onClick={() => void handleGenerateMockExam()}
                  className="flux-tactile w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-50"
                >
                  {generatingMockExam ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>Setting Exam Paper…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Start Timed Mock Exam</span>
                    </>
                  )}
                </button>
              </div>

              {/* Recent Mock Exam Attempts (Stored in browser localStorage) */}
              {mockHistory.length > 0 && (
                <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
                  <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[var(--flux-ink-primary)] inline-flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-[var(--flux-accent)]" aria-hidden="true" />
                      <span>Recent Exam Attempts ({mockHistory.length})</span>
                    </span>
                    <span className="text-[10px] text-[var(--flux-ink-muted)]">
                      Local browser history
                    </span>
                  </div>

                  <div className="divide-y divide-[var(--flux-border)] max-h-[240px] overflow-y-auto">
                    {mockHistory.map((entry) => {
                      const pct = entry.grade.percentage;
                      const pctColor =
                        pct >= 80
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : pct >= 60
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400';
                      const dateStr = new Date(entry.completedAtIso).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                      });

                      return (
                        <div
                          key={entry.id}
                          className="px-3 py-2.5 flex items-center justify-between gap-2"
                        >
                          <button
                            type="button"
                            onClick={() => handleOpenHistoryScorecard(entry)}
                            className="min-w-0 flex-1 text-left cursor-pointer group"
                          >
                            <p className="text-xs font-medium text-[var(--flux-ink-primary)] group-hover:text-[var(--flux-accent-ink)] truncate">
                              {entry.exam.title}
                            </p>
                            <p className="text-[10px] font-mono tabular-nums text-[var(--flux-ink-muted)] mt-0.5 flex items-center gap-1.5 flex-wrap">
                              <span className={`font-semibold ${pctColor}`}>
                                {entry.grade.earnedMarks}/{entry.grade.totalMarks} ({pct}% · {entry.grade.gradeLetter})
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{dateStr}</span>
                              {entry.grade.weakTopics.length > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{entry.grade.weakTopics.length} weak topic{entry.grade.weakTopics.length === 1 ? '' : 's'}</span>
                                </>
                              )}
                            </p>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              title="View Scorecard"
                              onClick={() => handleOpenHistoryScorecard(entry)}
                              className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-accent-ink)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title="Drill Weak Topics in Chat"
                              onClick={() => handleDrillMockWeakTopics(entry.exam, entry.grade)}
                              className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-accent-ink)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                            >
                              <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title="Delete attempt from browser history"
                              onClick={() => handleDeleteHistoryEntry(entry.id)}
                              aria-label={`Delete attempt ${entry.exam.title}`}
                              className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quick Info Footer */}
              <div className="px-3 py-2.5 rounded-xl bg-[var(--flux-surface-muted)]/60 border border-[var(--flux-border)] text-[11px] text-[var(--flux-ink-muted)] leading-relaxed flex items-start gap-2">
                <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--flux-accent)]" aria-hidden="true" />
                <span>
                  Opens a distraction-free timed exam window with question navigation pills, 5-minute amber &amp; 1-minute red warnings, automatic submission at timeout, and AI rubric grading.
                </span>
              </div>
            </div>
          )}
        </>
      )}

      {/* Full-Screen Distraction-Free Timed Mock Exam Runner & Scorecard Portal */}
      <MockExamModal
        open={mockExamModalOpen}
        session={activeMockSession}
        gradeResult={activeGradeResult}
        gradedExamPaper={activeGradedPaper}
        grading={gradingMockExam}
        gradingError={mockGradingError}
        isAdmin={isAdmin}
        servingMeta={mockServingMeta}
        onUpdateSession={handleUpdateActiveMockSession}
        onSubmitExam={(autoSubmitted) => void handleSubmitMockExam(autoSubmitted)}
        onMinimize={() => setMockExamModalOpen(false)}
        onCloseScorecard={() => {
          setMockExamModalOpen(false);
          setActiveGradeResult(null);
          setActiveGradedPaper(null);
        }}
        onRetakeExam={handleRetakeMockExam}
        onDrillWeakTopics={handleDrillMockWeakTopics}
      />
    </div>
  );
}
