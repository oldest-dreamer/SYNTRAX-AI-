import { DailyLimitReachedError, type StreamDoneUsage } from './chatApi';
import {
  formatSourceCitationTag,
  getReferenceSourceKind,
  retrieveRelevantBookPages,
  type IndexedPdfDocument,
} from './pdfStudyEngine';
import type { UserProfileRequestPayload } from './profileClient';

export type MockExamModeType = 'mcq' | 'written' | 'mixed';
export type MockExamQuestionKind = 'mcq' | 'short' | 'long';
export type MockExamCount = 5 | 10 | 15;
export type MockExamDurationMinutes = 15 | 30 | 60;

export interface MockExamQuestion {
  id: string;
  number: number;
  section: string;
  kind: MockExamQuestionKind;
  marks: number;
  topicTag: string;
  pageRef?: string;
  question: string;
  options?: [string, string, string, string];
  correctIndex?: 0 | 1 | 2 | 3;
  rubricPoints: string[];
  modelAnswer: string;
}

export interface MockExamPaper {
  id: string;
  title: string;
  sourceLabel: string;
  examMode: MockExamModeType;
  durationMinutes: MockExamDurationMinutes;
  totalMarks: number;
  instructions: string;
  questions: MockExamQuestion[];
}

export interface MockExamAnswerEntry {
  selectedOption?: number;
  writtenText?: string;
}

export type MockExamAnswerMap = Record<string, MockExamAnswerEntry>;

export interface GradedQuestionResult {
  questionId: string;
  number: number;
  kind: MockExamQuestionKind;
  topicTag: string;
  pageRef?: string;
  question: string;
  marks: number;
  earnedMarks: number;
  isCorrect: boolean;
  isPartiallyCorrect: boolean;
  userAnswerDisplay: string;
  correctOptionIndex?: number;
  selectedOptionIndex?: number;
  idealAnswer: string;
  feedback: string;
  missedPoints: string[];
}

export interface WeakTopicSummary {
  topic: string;
  earnedMarks: number;
  totalMarks: number;
  accuracyPct: number;
  missedCount: number;
  questionNumbers: number[];
}

export interface MockExamGradeResult {
  examTitle: string;
  earnedMarks: number;
  totalMarks: number;
  percentage: number;
  gradeLetter: string;
  mcqEarned: number;
  mcqTotal: number;
  writtenEarned: number;
  writtenTotal: number;
  answeredCount: number;
  totalQuestions: number;
  timeUsedSeconds: number;
  durationMinutes: number;
  autoSubmitted: boolean;
  summaryFeedback: string;
  results: GradedQuestionResult[];
  weakTopics: WeakTopicSummary[];
}

export interface ActiveMockExamSession {
  exam: MockExamPaper;
  sourceContextSnapshot: string;
  answers: MockExamAnswerMap;
  flaggedIds: string[];
  currentIndex: number;
  startedAtMs: number;
  endsAtMs: number;
  banglaSimple: boolean;
  provider?: string;
  model?: string;
}

export interface MockExamHistoryEntry {
  id: string;
  completedAtIso: string;
  exam: MockExamPaper;
  grade: MockExamGradeResult;
  provider?: string;
  model?: string;
}

export class MockExamClientError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'MockExamClientError';
    this.code = code;
  }
}

const ACTIVE_SESSION_KEY_PREFIX = 'flux_ai_mock_exam_active_v1_';
const HISTORY_KEY_PREFIX = 'flux_ai_mock_exam_history_v1_';
const MAX_LOCAL_HISTORY_ENTRIES = 20;

function getStorageKey(prefix: string, uid?: string | null): string {
  return `${prefix}${uid && uid.trim() ? uid.trim() : 'guest'}`;
}

export function loadActiveMockExamSession(uid?: string | null): ActiveMockExamSession | null {
  try {
    const raw = window.localStorage.getItem(getStorageKey(ACTIVE_SESSION_KEY_PREFIX, uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveMockExamSession;
    if (!parsed || !parsed.exam || !Array.isArray(parsed.exam.questions) || parsed.exam.questions.length === 0) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveMockExamSession(
  uid: string | null | undefined,
  session: ActiveMockExamSession
): void {
  try {
    const compact: ActiveMockExamSession = {
      ...session,
      sourceContextSnapshot: (session.sourceContextSnapshot ?? '').slice(0, 14_000),
    };
    window.localStorage.setItem(
      getStorageKey(ACTIVE_SESSION_KEY_PREFIX, uid),
      JSON.stringify(compact)
    );
  } catch {
    // Ignore localStorage quota failures cleanly
  }
}

export function clearActiveMockExamSession(uid?: string | null): void {
  try {
    window.localStorage.removeItem(getStorageKey(ACTIVE_SESSION_KEY_PREFIX, uid));
  } catch {
    // Ignore storage unavailability
  }
}

export function loadMockExamHistory(uid?: string | null): MockExamHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(getStorageKey(HISTORY_KEY_PREFIX, uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is MockExamHistoryEntry =>
        Boolean(entry && typeof entry.id === 'string' && entry.exam && entry.grade)
    );
  } catch {
    return [];
  }
}

export function saveMockExamHistoryEntry(
  uid: string | null | undefined,
  entry: MockExamHistoryEntry
): MockExamHistoryEntry[] {
  const existing = loadMockExamHistory(uid);
  const next = [entry, ...existing.filter((item) => item.id !== entry.id)].slice(
    0,
    MAX_LOCAL_HISTORY_ENTRIES
  );
  try {
    window.localStorage.setItem(getStorageKey(HISTORY_KEY_PREFIX, uid), JSON.stringify(next));
  } catch {
    // If storage is tight, retry keeping 8 most recent entries
    try {
      window.localStorage.setItem(
        getStorageKey(HISTORY_KEY_PREFIX, uid),
        JSON.stringify(next.slice(0, 8))
      );
    } catch {
      // Non-fatal
    }
  }
  return next;
}

export function deleteMockExamHistoryEntry(
  uid: string | null | undefined,
  entryId: string
): MockExamHistoryEntry[] {
  const next = loadMockExamHistory(uid).filter((item) => item.id !== entryId);
  try {
    window.localStorage.setItem(getStorageKey(HISTORY_KEY_PREFIX, uid), JSON.stringify(next));
  } catch {
    // Non-fatal
  }
  return next;
}

/**
 * Packs text from currently attached Book / Lecture Slides / Question Paper PDFs into
 * a clean, cited source excerpt block (<= 26,000 chars) for timed mock exam generation.
 */
export function buildMockExamContextFromLocalPdfs(params: {
  questionPaper: IndexedPdfDocument | null;
  referenceBooks: readonly IndexedPdfDocument[];
  selectedDocId: string; // 'all' or specific doc.id
  focusQuery?: string;
}): {
  sourceTitle: string;
  sourceContext: string;
} {
  const allDocs: IndexedPdfDocument[] = [
    ...(params.questionPaper ? [params.questionPaper] : []),
    ...params.referenceBooks,
  ];
  const targetDocs =
    params.selectedDocId === 'all'
      ? allDocs
      : allDocs.filter((d) => d.id === params.selectedDocId);

  if (targetDocs.length === 0) {
    return { sourceTitle: '', sourceContext: '' };
  }

  const focus = (params.focusQuery ?? '').trim();
  const parts: string[] = [];
  let usedChars = 0;
  const maxTotal = 26_000;

  // Include Question Paper pages first if selected
  const qpDocs = targetDocs.filter((d) => d.slot === 'question');
  const refDocs = targetDocs.filter((d) => d.slot !== 'question');

  for (const qp of qpDocs) {
    const qpBudget = refDocs.length > 0 ? 7_500 : maxTotal;
    const qpLines: string[] = [`=== PAST QUESTION PAPER: "${qp.title}" ===`];
    let qpUsed = 0;
    for (const page of qp.pages) {
      if (!page.text.trim()) continue;
      const chunk = `--- [${qp.title}, p. ${page.pageNumber}] ---\n${page.text.trim()}`;
      if (qpUsed + chunk.length > qpBudget) {
        const remain = qpBudget - qpUsed;
        if (remain > 200) qpLines.push(`${chunk.slice(0, remain)}…`);
        break;
      }
      qpLines.push(chunk);
      qpUsed += chunk.length + 2;
    }
    const block = qpLines.join('\n\n');
    parts.push(block);
    usedChars += block.length + 2;
  }

  if (refDocs.length > 0 && usedChars < maxTotal - 400) {
    const remainingBudget = maxTotal - usedChars;
    if (focus.length >= 2) {
      const retrieval = retrieveRelevantBookPages(refDocs, focus, {
        minPages: 6,
        maxPages: 14,
        maxChars: remainingBudget,
      });
      if (retrieval.content.trim()) {
        parts.push(retrieval.content);
      }
    } else {
      // Sample evenly across every attached textbook & slide deck so exam spans the whole material
      const perDocBudget = Math.floor(remainingBudget / refDocs.length);
      for (const doc of refDocs) {
        const nonEmptyPages = doc.pages.filter((p) => p.text.trim().length > 30);
        if (nonEmptyPages.length === 0) continue;
        const kind = getReferenceSourceKind(doc);
        const sampleCount = Math.min(nonEmptyPages.length, 10);
        const step = Math.max(1, Math.floor(nonEmptyPages.length / sampleCount));
        let docUsed = 0;
        const docBlocks: string[] = [];
        for (let i = 0; i < nonEmptyPages.length && docBlocks.length < sampleCount; i += step) {
          const page = nonEmptyPages[i];
          const tag = formatSourceCitationTag(kind, doc.title, page.pageNumber);
          const header = `=== ${tag} ===\n`;
          const cap = Math.min(2_100, perDocBudget - docUsed - header.length - 4);
          if (cap < 180) break;
          const snippet =
            page.text.length > cap ? `${page.text.slice(0, cap).trimEnd()}…` : page.text;
          const formatted = `${header}${snippet}`;
          docBlocks.push(formatted);
          docUsed += formatted.length + 2;
        }
        if (docBlocks.length > 0) {
          parts.push(docBlocks.join('\n\n'));
        }
      }
    }
  }

  const sourceTitle =
    targetDocs.length === 1
      ? targetDocs[0].title
      : `${targetDocs.map((d) => d.title).slice(0, 2).join(' + ')}${targetDocs.length > 2 ? ` (+${targetDocs.length - 2})` : ''}`;

  return {
    sourceTitle,
    sourceContext: parts.join('\n\n').slice(0, maxTotal),
  };
}

export async function generateMockExam(params: {
  token: string;
  topic: string;
  sourceTitle?: string;
  sourceContext?: string;
  questionCount: MockExamCount;
  examMode: MockExamModeType;
  durationMinutes: MockExamDurationMinutes;
  banglaSimple?: boolean;
  userProfile?: UserProfileRequestPayload;
  signal?: AbortSignal;
}): Promise<{
  exam: MockExamPaper;
  provider?: string;
  model?: string;
  usage?: StreamDoneUsage;
}> {
  const response = await fetch('/api/study/mock-exam', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      topic: params.topic,
      sourceTitle: params.sourceTitle,
      sourceContext: params.sourceContext,
      questionCount: params.questionCount,
      examMode: params.examMode,
      durationMinutes: params.durationMinutes,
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
            : "You've reached today's Free tier limit.",
      });
    }
    const msg =
      jsonBody && typeof jsonBody.message === 'string' && jsonBody.message.trim().length > 0
        ? jsonBody.message
        : `Mock exam generation failed (${response.status}).`;
    throw new MockExamClientError(`http-${response.status}`, msg);
  }

  if (!jsonBody || typeof jsonBody.exam !== 'object' || jsonBody.exam === null) {
    throw new MockExamClientError(
      'invalid-response',
      'Received an empty or invalid mock exam payload.'
    );
  }

  return {
    exam: jsonBody.exam as MockExamPaper,
    provider: typeof jsonBody.provider === 'string' ? jsonBody.provider : undefined,
    model: typeof jsonBody.model === 'string' ? jsonBody.model : undefined,
    usage:
      typeof jsonBody.usage === 'object' && jsonBody.usage !== null
        ? (jsonBody.usage as StreamDoneUsage)
        : undefined,
  };
}

export async function gradeMockExam(params: {
  token: string;
  examTitle: string;
  sourceContext?: string;
  questions: readonly MockExamQuestion[];
  answers: MockExamAnswerMap;
  timeUsedSeconds: number;
  durationMinutes: MockExamDurationMinutes;
  autoSubmitted: boolean;
  banglaSimple?: boolean;
  signal?: AbortSignal;
}): Promise<{
  grade: MockExamGradeResult;
  provider?: string;
  model?: string;
  usage?: StreamDoneUsage;
}> {
  const response = await fetch('/api/study/grade-exam', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      examTitle: params.examTitle,
      sourceContext: params.sourceContext,
      questions: params.questions,
      answers: params.answers,
      timeUsedSeconds: params.timeUsedSeconds,
      durationMinutes: params.durationMinutes,
      autoSubmitted: params.autoSubmitted,
      ...(params.banglaSimple ? { banglaSimple: true } : {}),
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
            : "You've reached today's Free tier limit.",
      });
    }
    const msg =
      jsonBody && typeof jsonBody.message === 'string' && jsonBody.message.trim().length > 0
        ? jsonBody.message
        : `Exam grading failed (${response.status}).`;
    throw new MockExamClientError(`http-${response.status}`, msg);
  }

  if (!jsonBody || typeof jsonBody.grade !== 'object' || jsonBody.grade === null) {
    throw new MockExamClientError(
      'invalid-response',
      'Received an empty or invalid exam grade payload.'
    );
  }

  return {
    grade: jsonBody.grade as MockExamGradeResult,
    provider: typeof jsonBody.provider === 'string' ? jsonBody.provider : undefined,
    model: typeof jsonBody.model === 'string' ? jsonBody.model : undefined,
    usage:
      typeof jsonBody.usage === 'object' && jsonBody.usage !== null
        ? (jsonBody.usage as StreamDoneUsage)
        : undefined,
  };
}

/**
 * Formats a high-impact diagnostic prompt for 1-click "Drill My Weak Topics in Chat".
 */
export function buildWeakTopicsDrillPrompt(
  exam: MockExamPaper,
  grade: MockExamGradeResult
): string {
  const weakList =
    grade.weakTopics.length > 0
      ? grade.weakTopics
          .slice(0, 5)
          .map(
            (w) =>
              `- **${w.topic}** (${w.earnedMarks}/${w.totalMarks} marks, ${w.accuracyPct}% — missed Q${w.questionNumbers.join(', Q')})`
          )
          .join('\n')
      : '- General review of lower-scoring questions';

  const missedDetails = grade.results
    .filter((r) => !r.isCorrect)
    .slice(0, 4)
    .map((r) => {
      const missedNote =
        r.missedPoints.length > 0 ? ` Missed: ${r.missedPoints.join('; ')}.` : '';
      return `Q${r.number} [${r.topicTag}] (${r.earnedMarks}/${r.marks} marks): ${r.question.slice(0, 160)}${r.question.length > 160 ? '…' : ''}${missedNote}`;
    })
    .join('\n');

  return [
    `I just finished a timed mock exam on **"${exam.title}"** and scored **${grade.earnedMarks}/${grade.totalMarks} (${grade.percentage}%, Grade ${grade.gradeLetter})**.`,
    '',
    '### Weak Topics Detected:',
    weakList,
    missedDetails ? `\n### Specific Questions I Missed:\n${missedDetails}` : '',
    '',
    'Please drill my weak topics right now:',
    '1. Briefly diagnose the exact conceptual gap or exam trap behind each weak topic.',
    '2. Give me crisp, exam-ready formulas/definitions/intuition to fix each gap.',
    '3. Give me 3 targeted follow-up practice questions (increasing difficulty) so I can prove I mastered them.',
  ]
    .filter(Boolean)
    .join('\n');
}
