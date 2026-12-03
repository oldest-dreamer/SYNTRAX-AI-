import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import type { AiProviderId } from '../../config/settings';
import { DailyLimitReachedError, type StreamDoneUsage } from './chatApi';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { UserProfileRequestPayload } from './profileClient';

export type StudySuiteMode = 'flashcards' | 'quiz' | 'planner' | 'quick_quiz';
export type QuizDifficulty = 'Foundation' | 'Exam' | 'Hard';

export interface QuickQuizItem {
  id: string;
  question: string;
  answer: string;
}

export interface QuickQuizData {
  title: string;
  questions: QuickQuizItem[];
}

export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  pageRef?: string;
  hint?: string;
}

export interface FlashcardDeckData {
  title: string;
  cards: FlashcardItem[];
}

export interface SavedFlashcardDeck extends FlashcardDeckData {
  id: string;
  sourceTitle: string;
  masteredIds: string[];
  reviewIds: string[];
  provider?: string;
  model?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
  pageRef?: string;
  topicTag: string;
}

export interface QuizData {
  title: string;
  difficulty: QuizDifficulty;
  questions: QuizQuestion[];
}

export interface PlannerTask {
  id: string;
  label: string;
  minutes: number;
  done: boolean;
}

export interface PlannerDay {
  dayNumber: number;
  dateLabel: string;
  focusTopic: string;
  pageRange?: string;
  tasks: PlannerTask[];
}

export interface StudyPlanData {
  title: string;
  summary: string;
  days: PlannerDay[];
}

export interface SavedStudyPlan extends StudyPlanData {
  id: string;
  sourceTitle: string;
  examDate: string;
  dailyHours: number;
  provider?: string;
  model?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GenerateStudySuiteParams {
  token: string;
  mode: StudySuiteMode;
  topic: string;
  sourceTitle?: string;
  sourceContext?: string;
  explanationContext?: string;
  tocOutline?: string[];
  count?: number;
  difficulty?: QuizDifficulty;
  examDate?: string;
  daysAvailable?: number;
  dailyHours?: number;
  weakTopics?: string;
  examMode?: boolean;
  banglaSimple?: boolean;
  userProfile?: UserProfileRequestPayload;
  signal?: AbortSignal;
}

export interface GenerateStudySuiteResponse<T> {
  data: T;
  provider: AiProviderId;
  model: string;
  usage?: StreamDoneUsage;
}

export class StudySuiteClientError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'StudySuiteClientError';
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
  try {
    handleFirestoreError(error, operationType, path);
  } catch {
    // Re-throw cleanly with exact Firebase code and message
  }
  const displayMessage = message.includes(code) ? message : `${code}: ${message}`;
  throw new StudySuiteClientError(code, displayMessage);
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

function createDocId(prefix: string): string {
  const bytes = new Uint8Array(7);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${Date.now().toString(36)}_${hex}`;
}

/**
 * Calls POST /api/study-suite/generate with verified Firebase ID token.
 */
export async function generateStudySuite<T>(
  params: GenerateStudySuiteParams
): Promise<GenerateStudySuiteResponse<T>> {
  const response = await fetch('/api/study-suite/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      mode: params.mode,
      topic: params.topic,
      sourceTitle: params.sourceTitle,
      sourceContext: params.sourceContext,
      ...(params.explanationContext ? { explanationContext: params.explanationContext } : {}),
      tocOutline: params.tocOutline,
      count: params.count,
      difficulty: params.difficulty,
      examDate: params.examDate,
      daysAvailable: params.daysAvailable,
      dailyHours: params.dailyHours,
      weakTopics: params.weakTopics,
      ...(params.examMode ? { examMode: true } : {}),
      ...(params.banglaSimple ? { banglaSimple: true } : {}),
      ...(params.userProfile ? { userProfile: params.userProfile } : {}),
    }),
    signal: params.signal,
  });

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  const jsonBody = contentType.includes('application/json')
    ? ((await response.json().catch(() => null)) as Record<string, unknown> | null)
    : null;

  if (!response.ok) {
    if (
      response.status === 429 &&
      jsonBody &&
      (jsonBody.code === 'daily_limit_reached' || jsonBody.error === 'daily_limit_reached')
    ) {
      throw new DailyLimitReachedError({
        dailyUsed: typeof jsonBody.dailyUsed === 'number' ? jsonBody.dailyUsed : 15,
        dailyLimit: typeof jsonBody.dailyLimit === 'number' ? jsonBody.dailyLimit : 15,
        resetsAtUtc:
          typeof jsonBody.resetsAtUtc === 'string'
            ? jsonBody.resetsAtUtc
            : new Date().toISOString(),
        premiumEnabled: Boolean(jsonBody.premiumEnabled),
        message:
          typeof jsonBody.message === 'string'
            ? jsonBody.message
            : "You've reached today's Free tier limit of 15 messages.",
      });
    }

    const msg =
      jsonBody && typeof jsonBody.message === 'string' && jsonBody.message.trim().length > 0
        ? jsonBody.message
        : `Study Suite generation failed (${response.status}).`;
    throw new StudySuiteClientError(`http-${response.status}`, msg);
  }

  if (!jsonBody || typeof jsonBody.data !== 'object' || jsonBody.data === null) {
    throw new StudySuiteClientError(
      'invalid-response',
      'Received an empty or invalid response from Study Suite generator.'
    );
  }

  return {
    data: jsonBody.data as T,
    provider: (jsonBody.provider as AiProviderId) ?? 'gemini',
    model: typeof jsonBody.model === 'string' ? jsonBody.model : '',
    usage:
      typeof jsonBody.usage === 'object' && jsonBody.usage !== null
        ? (jsonBody.usage as StreamDoneUsage)
        : undefined,
  };
}

function sanitizeCardsForFirestore(cards: FlashcardItem[]): FlashcardItem[] {
  return cards.slice(0, 50).map((card, idx) => {
    const out: FlashcardItem = {
      id: (card.id || `card_${idx + 1}`).slice(0, 80),
      front: card.front.slice(0, 4000),
      back: card.back.slice(0, 6000),
    };
    if (card.pageRef && card.pageRef.trim()) {
      out.pageRef = card.pageRef.trim().slice(0, 60);
    }
    if (card.hint && card.hint.trim()) {
      out.hint = card.hint.trim().slice(0, 400);
    }
    return out;
  });
}

function sanitizeDaysForFirestore(days: PlannerDay[]): PlannerDay[] {
  return days.slice(0, 60).map((day, idx) => {
    const out: PlannerDay = {
      dayNumber: Number.isFinite(day.dayNumber) ? Math.max(1, Math.round(day.dayNumber)) : idx + 1,
      dateLabel: (day.dateLabel || `Day ${idx + 1}`).slice(0, 80),
      focusTopic: (day.focusTopic || `Session ${idx + 1}`).slice(0, 300),
      tasks: (day.tasks ?? []).slice(0, 30).map((task, tIdx) => ({
        id: (task.id || `d${idx + 1}_t${tIdx + 1}`).slice(0, 80),
        label: task.label.slice(0, 300),
        minutes: Number.isFinite(task.minutes) ? Math.max(5, Math.round(task.minutes)) : 30,
        done: Boolean(task.done),
      })),
    };
    if (day.pageRange && day.pageRange.trim()) {
      out.pageRange = day.pageRange.trim().slice(0, 80);
    }
    return out;
  });
}

/**
 * Lists all saved Flashcard Decks under studyDecks/{uid}/decks via client Firebase Web SDK.
 */
export async function listSavedFlashcardDecks(uid: string): Promise<SavedFlashcardDeck[]> {
  const colPath = `studyDecks/${uid}/decks`;
  const colRef = collection(db, 'studyDecks', uid, 'decks');

  try {
    const snap = await getDocs(colRef);
    const nowIso = new Date().toISOString();
    const decks: SavedFlashcardDeck[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      const rawCards = Array.isArray(data.cards) ? (data.cards as FlashcardItem[]) : [];
      if (rawCards.length === 0) return;
      const createdAt = timestampToIso(data.createdAt, nowIso);
      const updatedAt = timestampToIso(data.updatedAt, createdAt);
      decks.push({
        id: docSnap.id,
        title: typeof data.title === 'string' && data.title.trim() ? data.title : 'Saved Deck',
        sourceTitle: typeof data.sourceTitle === 'string' ? data.sourceTitle : '',
        cards: rawCards,
        masteredIds: Array.isArray(data.masteredIds)
          ? data.masteredIds.filter((x): x is string => typeof x === 'string')
          : [],
        reviewIds: Array.isArray(data.reviewIds)
          ? data.reviewIds.filter((x): x is string => typeof x === 'string')
          : [],
        provider: typeof data.provider === 'string' ? data.provider : undefined,
        model: typeof data.model === 'string' ? data.model : undefined,
        createdAt,
        updatedAt,
      });
    });
    decks.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return decks;
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.LIST, colPath);
  }
}

/**
 * Saves a Flashcard Deck into studyDecks/{uid}/decks/{deckId}.
 */
export async function saveFlashcardDeck(
  uid: string,
  input: {
    id?: string;
    title: string;
    sourceTitle?: string;
    cards: FlashcardItem[];
    masteredIds: string[];
    reviewIds: string[];
    provider?: string;
    model?: string;
  }
): Promise<SavedFlashcardDeck> {
  const deckId = input.id || createDocId('deck');
  const docPath = `studyDecks/${uid}/decks/${deckId}`;
  const docRef = doc(db, 'studyDecks', uid, 'decks', deckId);

  const cleanTitle = input.title.trim().slice(0, 200) || 'Study Flashcards';
  const cleanSourceTitle = (input.sourceTitle ?? '').trim().slice(0, 200);
  const cleanCards = sanitizeCardsForFirestore(input.cards);
  const cleanMastered = Array.from(new Set(input.masteredIds)).slice(0, 50);
  const cleanReview = Array.from(new Set(input.reviewIds)).slice(0, 50);

  const payload: Record<string, unknown> = {
    title: cleanTitle,
    sourceTitle: cleanSourceTitle,
    cards: cleanCards,
    masteredIds: cleanMastered,
    reviewIds: cleanReview,
    updatedAt: serverTimestamp(),
  };
  if (input.provider) payload.provider = input.provider.slice(0, 40);
  if (input.model) payload.model = input.model.slice(0, 120);

  try {
    if (input.id) {
      await updateDoc(docRef, payload);
    } else {
      payload.createdAt = serverTimestamp();
      await setDoc(docRef, payload);
    }
  } catch (error) {
    reportAndThrowFirestoreError(
      error,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      docPath
    );
  }

  const nowIso = new Date().toISOString();
  return {
    id: deckId,
    title: cleanTitle,
    sourceTitle: cleanSourceTitle,
    cards: cleanCards,
    masteredIds: cleanMastered,
    reviewIds: cleanReview,
    provider: input.provider,
    model: input.model,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Updates masteredIds / reviewIds on an already saved Flashcard Deck.
 */
export async function updateFlashcardDeckProgress(
  uid: string,
  deckId: string,
  masteredIds: string[],
  reviewIds: string[]
): Promise<void> {
  const docPath = `studyDecks/${uid}/decks/${deckId}`;
  const docRef = doc(db, 'studyDecks', uid, 'decks', deckId);
  try {
    await updateDoc(docRef, {
      masteredIds: Array.from(new Set(masteredIds)).slice(0, 50),
      reviewIds: Array.from(new Set(reviewIds)).slice(0, 50),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

/**
 * Deletes a saved Flashcard Deck.
 */
export async function deleteSavedFlashcardDeck(uid: string, deckId: string): Promise<void> {
  const docPath = `studyDecks/${uid}/decks/${deckId}`;
  const docRef = doc(db, 'studyDecks', uid, 'decks', deckId);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.DELETE, docPath);
  }
}

/**
 * Lists all saved Study Plans under studyPlans/{uid}/plans via client Firebase Web SDK.
 */
export async function listSavedStudyPlans(uid: string): Promise<SavedStudyPlan[]> {
  const colPath = `studyPlans/${uid}/plans`;
  const colRef = collection(db, 'studyPlans', uid, 'plans');

  try {
    const snap = await getDocs(colRef);
    const nowIso = new Date().toISOString();
    const plans: SavedStudyPlan[] = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      const rawDays = Array.isArray(data.days) ? (data.days as PlannerDay[]) : [];
      if (rawDays.length === 0) return;
      const createdAt = timestampToIso(data.createdAt, nowIso);
      const updatedAt = timestampToIso(data.updatedAt, createdAt);
      plans.push({
        id: docSnap.id,
        title: typeof data.title === 'string' && data.title.trim() ? data.title : 'Study Plan',
        summary: typeof data.summary === 'string' ? data.summary : '',
        sourceTitle: typeof data.sourceTitle === 'string' ? data.sourceTitle : '',
        examDate: typeof data.examDate === 'string' ? data.examDate : '',
        dailyHours:
          typeof data.dailyHours === 'number' && Number.isFinite(data.dailyHours)
            ? data.dailyHours
            : 2,
        days: rawDays,
        provider: typeof data.provider === 'string' ? data.provider : undefined,
        model: typeof data.model === 'string' ? data.model : undefined,
        createdAt,
        updatedAt,
      });
    });
    plans.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return plans;
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.LIST, colPath);
  }
}

/**
 * Saves a Study Plan into studyPlans/{uid}/plans/{planId}.
 */
export async function saveStudyPlan(
  uid: string,
  input: {
    id?: string;
    title: string;
    summary: string;
    sourceTitle?: string;
    examDate?: string;
    dailyHours: number;
    days: PlannerDay[];
    provider?: string;
    model?: string;
  }
): Promise<SavedStudyPlan> {
  const planId = input.id || createDocId('plan');
  const docPath = `studyPlans/${uid}/plans/${planId}`;
  const docRef = doc(db, 'studyPlans', uid, 'plans', planId);

  const cleanTitle = input.title.trim().slice(0, 200) || 'Exam Study Plan';
  const cleanSummary = input.summary.trim().slice(0, 1500);
  const cleanSourceTitle = (input.sourceTitle ?? '').trim().slice(0, 200);
  const cleanExamDate = (input.examDate ?? '').trim().slice(0, 60);
  const cleanDailyHours = Number.isFinite(input.dailyHours)
    ? Math.min(24, Math.max(0.5, input.dailyHours))
    : 2;
  const cleanDays = sanitizeDaysForFirestore(input.days);

  const payload: Record<string, unknown> = {
    title: cleanTitle,
    summary: cleanSummary,
    sourceTitle: cleanSourceTitle,
    examDate: cleanExamDate,
    dailyHours: cleanDailyHours,
    days: cleanDays,
    updatedAt: serverTimestamp(),
  };
  if (input.provider) payload.provider = input.provider.slice(0, 40);
  if (input.model) payload.model = input.model.slice(0, 120);

  try {
    if (input.id) {
      await updateDoc(docRef, payload);
    } else {
      payload.createdAt = serverTimestamp();
      await setDoc(docRef, payload);
    }
  } catch (error) {
    reportAndThrowFirestoreError(
      error,
      input.id ? OperationType.UPDATE : OperationType.CREATE,
      docPath
    );
  }

  const nowIso = new Date().toISOString();
  return {
    id: planId,
    title: cleanTitle,
    summary: cleanSummary,
    sourceTitle: cleanSourceTitle,
    examDate: cleanExamDate,
    dailyHours: cleanDailyHours,
    days: cleanDays,
    provider: input.provider,
    model: input.model,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Persists checked/unchecked task progress directly onto a saved Study Plan.
 */
export async function updateStudyPlanDays(
  uid: string,
  planId: string,
  days: PlannerDay[]
): Promise<void> {
  const docPath = `studyPlans/${uid}/plans/${planId}`;
  const docRef = doc(db, 'studyPlans', uid, 'plans', planId);
  try {
    await updateDoc(docRef, {
      days: sanitizeDaysForFirestore(days),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

/**
 * Deletes a saved Study Plan.
 */
export async function deleteSavedStudyPlan(uid: string, planId: string): Promise<void> {
  const docPath = `studyPlans/${uid}/plans/${planId}`;
  const docRef = doc(db, 'studyPlans', uid, 'plans', planId);
  try {
    await deleteDoc(docRef);
  } catch (error) {
    reportAndThrowFirestoreError(error, OperationType.DELETE, docPath);
  }
}
