import { Router } from 'express';
import { streamChatWithFallback } from '../chatEngine.ts';
import { formatSafeUserErrorMessage } from '../lib/errorSanitizer.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { toolsBurstRateLimit } from '../middleware/rateLimit.ts';
import {
  computeTokenBudget,
  releaseDailyMessageQuota,
  reserveDailyMessageQuota,
} from '../tierService.ts';
import { extractAndRepairJson } from './studySuite.ts';

export const mockExamRouter = Router();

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

type AllowedProfileLanguage = 'English' | 'Bangla (বাংলা)' | 'English + Bangla Mix';
type AllowedProfileCodingLanguage = 'C++20' | 'Python' | 'TypeScript / JS' | 'Java' | 'Auto';
type AllowedProfileExplanationStyle =
  | 'Concise & Exam-Focused'
  | 'Step-by-Step Worked Solutions'
  | 'Deep Conceptual & Intuition';

interface SanitizedUserProfile {
  role?: string;
  language?: AllowedProfileLanguage;
  codingLanguage?: AllowedProfileCodingLanguage;
  explanationStyle?: AllowedProfileExplanationStyle;
  customInstructions?: string;
}

const MAX_SOURCE_CONTEXT_CHARS = 36_000;
const MAX_WRITTEN_ANSWER_CHARS = 4_000;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const VALID_LANGUAGES = new Set<AllowedProfileLanguage>([
  'English',
  'Bangla (বাংলা)',
  'English + Bangla Mix',
]);
const VALID_CODING_LANGUAGES = new Set<AllowedProfileCodingLanguage>([
  'C++20',
  'Python',
  'TypeScript / JS',
  'Java',
  'Auto',
]);
const VALID_STYLES = new Set<AllowedProfileExplanationStyle>([
  'Concise & Exam-Focused',
  'Step-by-Step Worked Solutions',
  'Deep Conceptual & Intuition',
]);

function sanitizeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n/g, '\n')
    .replace(CONTROL_CHARS_REGEX, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeUserProfile(raw: unknown): SanitizedUserProfile | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const role =
    typeof rec.role === 'string'
      ? rec.role.replace(CONTROL_CHARS_REGEX, '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100) || undefined
      : undefined;
  const language =
    typeof rec.language === 'string' && VALID_LANGUAGES.has(rec.language as AllowedProfileLanguage)
      ? (rec.language as AllowedProfileLanguage)
      : undefined;
  const codingLanguage =
    typeof rec.codingLanguage === 'string' &&
    VALID_CODING_LANGUAGES.has(rec.codingLanguage as AllowedProfileCodingLanguage)
      ? (rec.codingLanguage as AllowedProfileCodingLanguage)
      : undefined;
  const explanationStyle =
    typeof rec.explanationStyle === 'string' &&
    VALID_STYLES.has(rec.explanationStyle as AllowedProfileExplanationStyle)
      ? (rec.explanationStyle as AllowedProfileExplanationStyle)
      : undefined;
  const customInstructions =
    typeof rec.customInstructions === 'string'
      ? rec.customInstructions.replace(/\r\n/g, '\n').replace(CONTROL_CHARS_REGEX, '').trim().slice(0, 500) || undefined
      : undefined;
  if (!role && !language && !codingLanguage && !explanationStyle && !customInstructions) {
    return undefined;
  }
  return { role, language, codingLanguage, explanationStyle, customInstructions };
}

function normalizePageRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 80);
  if (!trimmed || /^(none|n\/a|null|undefined)$/i.test(trimmed)) return undefined;
  return trimmed;
}

function coerceQuestionCount(raw: unknown): MockExamCount {
  const n = Number(raw);
  if (n === 5 || n === 10 || n === 15) return n;
  if (Number.isFinite(n)) {
    return n <= 7 ? 5 : n <= 12 ? 10 : 15;
  }
  return 10;
}

function coerceDurationMinutes(raw: unknown): MockExamDurationMinutes {
  const n = Number(raw);
  if (n === 15 || n === 30 || n === 60) return n;
  if (Number.isFinite(n)) {
    return n <= 22 ? 15 : n <= 45 ? 30 : 60;
  }
  return 30;
}

function coerceExamMode(raw: unknown): MockExamModeType {
  if (raw === 'mcq' || raw === 'written' || raw === 'mixed') return raw;
  return 'mixed';
}

function computeGradeLetter(percentage: number): string {
  if (percentage >= 90) return 'A+';
  if (percentage >= 85) return 'A';
  if (percentage >= 80) return 'A-';
  if (percentage >= 75) return 'B+';
  if (percentage >= 70) return 'B';
  if (percentage >= 65) return 'B-';
  if (percentage >= 60) return 'C+';
  if (percentage >= 50) return 'C';
  if (percentage >= 40) return 'D';
  return 'F';
}

function getMixedDistribution(count: MockExamCount): {
  mcqCount: number;
  shortCount: number;
  longCount: number;
} {
  if (count === 5) return { mcqCount: 2, shortCount: 2, longCount: 1 };
  if (count === 10) return { mcqCount: 4, shortCount: 4, longCount: 2 };
  return { mcqCount: 6, shortCount: 5, longCount: 4 };
}

function getWrittenDistribution(count: MockExamCount): {
  shortCount: number;
  longCount: number;
} {
  if (count === 5) return { shortCount: 3, longCount: 2 };
  if (count === 10) return { shortCount: 6, longCount: 4 };
  return { shortCount: 9, longCount: 6 };
}

function buildExamGenerationPrompts(params: {
  topic: string;
  sourceTitle: string;
  sourceContext: string;
  questionCount: MockExamCount;
  examMode: MockExamModeType;
  durationMinutes: MockExamDurationMinutes;
  banglaSimple: boolean;
  userProfile?: SanitizedUserProfile;
}): { systemInstruction: string; userPrompt: string } {
  let compositionRule: string;
  if (params.examMode === 'mcq') {
    compositionRule = `Generate EXACTLY ${params.questionCount} MCQ questions (all kind: "mcq", section: "Section A · Multiple Choice", marks: 2 each). Every MCQ MUST include "options" (4 distinct strings without "A."/"B." prefixes) and "correctIndex" (integer 0..3, varied evenly across 0, 1, 2, 3).`;
  } else if (params.examMode === 'written') {
    const dist = getWrittenDistribution(params.questionCount);
    compositionRule = `Generate EXACTLY ${params.questionCount} written university exam questions: ${dist.shortCount} Short-Answer questions (kind: "short", section: "Section A · Short Answer", marks: 4 or 5 each) followed by ${dist.longCount} Long / Derivation / Design questions (kind: "long", section: "Section B · Long / Problem Solving", marks: 8 or 10 each). Do NOT include "options" or "correctIndex" on written questions.`;
  } else {
    const dist = getMixedDistribution(params.questionCount);
    compositionRule = `Generate an authentic University Mixed Paper with EXACTLY ${params.questionCount} questions in order:
- First ${dist.mcqCount} questions: kind: "mcq", section: "Section A · Objective (MCQ)", marks: 2 each (with 4 distinct "options" and "correctIndex" 0..3).
- Next ${dist.shortCount} questions: kind: "short", section: "Section B · Short Answer", marks: 4 or 5 each (concise conceptual, trace, or calculation questions).
- Final ${dist.longCount} questions: kind: "long", section: "Section C · Long / Analytical", marks: 8 or 10 each (multi-step derivations, algorithm design, proofs, or system comparisons).`;
  }

  const profileLines: string[] = [];
  if (params.userProfile?.role) profileLines.push(`- Learner Role: ${params.userProfile.role}`);
  if (params.userProfile?.codingLanguage && params.userProfile.codingLanguage !== 'Auto') {
    profileLines.push(`- Preferred Coding Language: ${params.userProfile.codingLanguage}`);
  }
  if (params.userProfile?.language) {
    profileLines.push(`- Preferred Language: ${params.userProfile.language}`);
  }

  const systemInstruction = [
    'You are Std Arther (Syntrax AI) — University Timed Mock Exam Setter.',
    'Return ONLY a single valid JSON object matching the exact schema below. Do NOT wrap in markdown code fences or add any text outside the JSON.',
    'If you include LaTeX math (e.g. $O(n \\\\log n)$, $\\\\frac{a}{b}$), double-escape every backslash inside JSON strings so JSON.parse succeeds.',
    'Ground questions strictly in the provided Textbook, Lecture Slides, Past Paper, or Study Brain excerpts whenever supplied. Preserve exact source markers like "[Book, p. XX]", "[Slides, p. YY]", or "[Page X]" in pageRef when grounded in the provided text; omit pageRef if no page markers appear.',
    'Make every question realistic, rigorous, non-repetitive, and clearly tagged with a crisp 2-4 word topicTag so weak-topic diagnostics are genuinely useful.',
    params.banglaSimple
      ? 'BANGLA OPTION ON: Phrase questions and model answers in clear everyday Bangla (সহজ বাংলা), keeping ALL formulas ($...$), code, and subject-specific technical terms in English.'
      : 'Match the language of the topic/source naturally (English by default; keep formulas and technical terms in English).',
    profileLines.length > 0 ? `\n[LEARNER CONTEXT]\n${profileLines.join('\n')}` : '',
    '',
    'REQUIRED JSON SCHEMA:',
    '{',
    '  "title": "Official-sounding concise exam paper title",',
    '  "instructions": "1-2 sentence candidate instruction note (marks, pacing, clarity)",',
    '  "questions": [',
    '    {',
    '      "id": "q_1",',
    '      "number": 1,',
    '      "section": "Section A · Objective (MCQ)",',
    '      "kind": "mcq" | "short" | "long",',
    '      "marks": 2,',
    '      "topicTag": "Short topic label (2-4 words)",',
    '      "pageRef": "[Book, p. 42] or [Slides, p. 12] (optional)",',
    '      "question": "Clear, complete exam question (supports Markdown & LaTeX)",',
    '      "options": ["Option A", "Option B", "Option C", "Option D"],',
    '      "correctIndex": 0,',
    '      "rubricPoints": ["Key criterion 1 (1 mark)", "Key criterion 2 (1 mark)"],',
    '      "modelAnswer": "Complete ideal university-grade solution or MCQ rationale (supports Markdown & LaTeX)"',
    '    }',
    '  ]',
    '}',
    '',
    compositionRule,
  ]
    .filter(Boolean)
    .join('\n');

  const userPromptParts = [
    `Create a ${params.durationMinutes}-minute timed university mock exam on: "${params.topic}".`,
    params.sourceTitle ? `Primary Source Material: ${params.sourceTitle}` : '',
    params.sourceContext
      ? `\n--- STUDY SOURCE EXCERPTS (GROUND QUESTIONS & RUBRICS IN THIS MATERIAL) ---\n${params.sourceContext}\n--- END STUDY SOURCE ---`
      : 'No attached notes were provided — craft authoritative university academic exam questions covering core principles, applied calculations/analyses, and common exam pitfalls for this topic.',
  ].filter(Boolean);

  return {
    systemInstruction,
    userPrompt: userPromptParts.join('\n'),
  };
}

function normalizeMockExamPaper(
  raw: Record<string, unknown>,
  params: {
    topic: string;
    sourceLabel: string;
    examMode: MockExamModeType;
    durationMinutes: MockExamDurationMinutes;
    questionCount: MockExamCount;
  }
): MockExamPaper {
  const title = sanitizeString(raw.title, 180) || `${params.topic} — Timed Mock Exam`;
  const instructions =
    sanitizeString(raw.instructions, 400) ||
    `Answer all ${params.questionCount} questions within ${params.durationMinutes} minutes. Show clear steps and definitions for written questions to earn full marks.`;

  const rawQuestions = Array.isArray(raw.questions) ? raw.questions : [];
  const questions: MockExamQuestion[] = [];

  for (let i = 0; i < rawQuestions.length && questions.length < 15; i++) {
    const item = rawQuestions[i];
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const questionText = sanitizeString(rec.question, 3_500);
    if (!questionText) continue;

    let kind: MockExamQuestionKind =
      rec.kind === 'mcq' || rec.kind === 'short' || rec.kind === 'long'
        ? rec.kind
        : params.examMode === 'mcq'
          ? 'mcq'
          : 'short';

    if (params.examMode === 'mcq') {
      kind = 'mcq';
    } else if (params.examMode === 'written' && kind === 'mcq') {
      kind = 'short';
    }

    let options: [string, string, string, string] | undefined;
    let correctIndex: 0 | 1 | 2 | 3 | undefined;

    if (kind === 'mcq') {
      const rawOpts = Array.isArray(rec.options)
        ? rec.options
            .map((o) => sanitizeString(o, 600).replace(/^[A-D][).:\-]\s+/i, '').trim())
            .filter((o) => o.length > 0)
        : [];
      if (rawOpts.length < 4) {
        if (params.examMode === 'mcq') continue;
        kind = 'short';
      } else {
        options = [rawOpts[0], rawOpts[1], rawOpts[2], rawOpts[3]];
        const idx = Number(rec.correctIndex);
        correctIndex =
          Number.isInteger(idx) && idx >= 0 && idx <= 3 ? (idx as 0 | 1 | 2 | 3) : 0;
      }
    }

    const rawMarks = Number(rec.marks);
    const defaultMarks = kind === 'mcq' ? 2 : kind === 'short' ? 4 : 8;
    const marks =
      Number.isFinite(rawMarks) && rawMarks >= 1 && rawMarks <= 25
        ? Math.round(rawMarks)
        : defaultMarks;

    const rawRubric = Array.isArray(rec.rubricPoints)
      ? rec.rubricPoints
          .map((p) => sanitizeString(p, 300))
          .filter((p) => p.length > 0)
          .slice(0, 6)
      : [];

    const modelAnswer =
      sanitizeString(rec.modelAnswer, 4_500) ||
      (kind === 'mcq' && options && correctIndex !== undefined
        ? `Correct option: ${options[correctIndex]}`
        : 'Refer to core textbook definitions and worked derivation steps.');

    const section =
      sanitizeString(rec.section, 80) ||
      (kind === 'mcq'
        ? 'Section A · Multiple Choice'
        : kind === 'short'
          ? 'Section B · Short Answer'
          : 'Section C · Long / Analytical');

    const topicTag = sanitizeString(rec.topicTag, 60) || params.topic.slice(0, 40) || 'General';
    const pageRef = normalizePageRef(rec.pageRef);
    const num = questions.length + 1;

    questions.push({
      id: sanitizeString(rec.id, 60) || `q_${num}`,
      number: num,
      section,
      kind,
      marks,
      topicTag,
      ...(pageRef ? { pageRef } : {}),
      question: questionText,
      ...(kind === 'mcq' && options && correctIndex !== undefined ? { options, correctIndex } : {}),
      rubricPoints:
        rawRubric.length > 0
          ? rawRubric
          : kind === 'mcq'
            ? ['Select the single accurate option based on core principles']
            : ['Accurate core definition/formula', 'Clear step-by-step reasoning or example'],
      modelAnswer,
    });
  }

  if (questions.length === 0) {
    throw new Error('Could not parse valid mock exam questions. Please try generating again.');
  }

  const totalMarks = questions.reduce((sum, q) => sum + q.marks, 0);

  return {
    id: `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    title,
    sourceLabel: params.sourceLabel,
    examMode: params.examMode,
    durationMinutes: params.durationMinutes,
    totalMarks,
    instructions,
    questions,
  };
}

/**
 * POST /api/study/mock-exam
 * Generates a timed university mock exam paper from Study Brain notes, attached Book/Slides/Q-Paper PDFs,
 * or a custom CSE/university topic. Strictly enforces auth, quota, and Stealth Mode.
 */
mockExamRouter.post(
  '/mock-exam',
  requireFirebaseAuth,
  toolsBurstRateLimit,
  async (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Verified Firebase user is required.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const topic = sanitizeString(body.topic, 400);
    const sourceTitle = sanitizeString(body.sourceTitle, 200);
    const sourceContext = sanitizeString(body.sourceContext, MAX_SOURCE_CONTEXT_CHARS);

    if (!topic && !sourceTitle && !sourceContext) {
      res.status(400).json({
        error: 'InvalidRequest',
        message: 'Provide a topic, Study Brain note, or attached PDF source to generate a mock exam.',
      });
      return;
    }

    const questionCount = coerceQuestionCount(body.questionCount);
    const examMode = coerceExamMode(body.examMode);
    const durationMinutes = coerceDurationMinutes(body.durationMinutes);
    const banglaSimple = body.banglaSimple === true;
    const userProfile = sanitizeUserProfile(body.userProfile);

    const quota = reserveDailyMessageQuota(authUser);
    if (!quota.allowed) {
      res.status(429).json({
        error: 'daily_limit_reached',
        code: 'daily_limit_reached',
        dailyUsed: quota.state.dailyUsed,
        dailyLimit: quota.state.dailyLimit,
        remaining: 0,
        resetsAtUtc: quota.state.resetsAtUtc,
        premiumEnabled: quota.state.premiumEnabled,
        message: `You have reached today's Free tier limit of ${quota.state.dailyLimit ?? 15} messages. Your daily quota resets automatically at midnight UTC.`,
      });
      return;
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    const baseBudget = computeTokenBudget(quota.state, 'en');
    const examBudget = {
      ...baseBudget,
      geminiMaxOutputTokens: Math.max(baseBudget.geminiMaxOutputTokens, 7168),
      openAiMaxOutputTokens: Math.max(baseBudget.openAiMaxOutputTokens, 4096),
    };

    const effectiveTopic = topic || sourceTitle || 'University Mock Exam';
    const sourceLabel = sourceTitle || effectiveTopic;
    const { systemInstruction, userPrompt } = buildExamGenerationPrompts({
      topic: effectiveTopic,
      sourceTitle,
      sourceContext,
      questionCount,
      examMode,
      durationMinutes,
      banglaSimple,
      userProfile,
    });

    let collected = '';

    try {
      const result = await streamChatWithFallback({
        layer: 'study',
        messages: [{ role: 'user', content: userPrompt }],
        systemInstructionOverride: systemInstruction,
        jsonMode: true,
        complexity: 'standard',
        tierBudget: examBudget,
        signal: abortController.signal,
        onMeta: () => {},
        onReset: () => {
          collected = '';
        },
        onDelta: (delta) => {
          collected += delta;
        },
      });

      const parsedJson = extractAndRepairJson(collected);
      const exam = normalizeMockExamPaper(parsedJson, {
        topic: effectiveTopic,
        sourceLabel,
        examMode,
        durationMinutes,
        questionCount,
      });

      res.status(200).json({
        exam,
        ...(quota.state.isAdmin
          ? {
              provider: result.provider,
              model: result.model,
            }
          : {}),
        usage: {
          tier: quota.state.tier,
          isAdmin: quota.state.isAdmin,
          dailyUsed: quota.state.dailyUsed,
          dailyLimit: quota.state.dailyLimit,
          remaining: quota.state.remaining,
        },
      });
    } catch (error) {
      if (quota.reserved) {
        releaseDailyMessageQuota(authUser.uid);
      }
      if (!res.writableEnded) {
        res.status(502).json({
          error: 'GenerationFailed',
          message: formatSafeUserErrorMessage(error, {
            isAdmin: quota.state.isAdmin,
            fallbackMessage: 'Could not generate your mock exam right now. Please try again.',
          }),
        });
      }
    }
  }
);

interface SanitizedGradeQuestionInput {
  id: string;
  number: number;
  kind: MockExamQuestionKind;
  marks: number;
  topicTag: string;
  pageRef?: string;
  question: string;
  options?: [string, string, string, string];
  correctIndex?: number;
  rubricPoints: string[];
  modelAnswer: string;
  selectedOptionIndex?: number;
  writtenAnswer: string;
}

function sanitizeGradeQuestions(
  rawQuestions: unknown,
  rawAnswers: unknown
): SanitizedGradeQuestionInput[] {
  if (!Array.isArray(rawQuestions)) return [];
  const answerMap =
    typeof rawAnswers === 'object' && rawAnswers !== null && !Array.isArray(rawAnswers)
      ? (rawAnswers as Record<string, unknown>)
      : {};

  const out: SanitizedGradeQuestionInput[] = [];
  for (let i = 0; i < rawQuestions.length && out.length < 15; i++) {
    const item = rawQuestions[i];
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = sanitizeString(rec.id, 60) || `q_${i + 1}`;
    const kind: MockExamQuestionKind =
      rec.kind === 'mcq' || rec.kind === 'short' || rec.kind === 'long' ? rec.kind : 'short';
    const rawMarks = Number(rec.marks);
    const marks =
      Number.isFinite(rawMarks) && rawMarks >= 1 && rawMarks <= 25 ? Math.round(rawMarks) : 2;
    const question = sanitizeString(rec.question, 3_500);
    if (!question) continue;

    const topicTag = sanitizeString(rec.topicTag, 60) || 'General';
    const pageRef = normalizePageRef(rec.pageRef);
    const rubricPoints = Array.isArray(rec.rubricPoints)
      ? rec.rubricPoints.map((p) => sanitizeString(p, 300)).filter(Boolean).slice(0, 6)
      : [];
    const modelAnswer = sanitizeString(rec.modelAnswer, 4_500);

    let options: [string, string, string, string] | undefined;
    let correctIndex: number | undefined;
    if (kind === 'mcq' && Array.isArray(rec.options) && rec.options.length >= 4) {
      options = [
        sanitizeString(rec.options[0], 600),
        sanitizeString(rec.options[1], 600),
        sanitizeString(rec.options[2], 600),
        sanitizeString(rec.options[3], 600),
      ];
      const ci = Number(rec.correctIndex);
      correctIndex = Number.isInteger(ci) && ci >= 0 && ci <= 3 ? ci : 0;
    }

    const rawAns = answerMap[id];
    let selectedOptionIndex: number | undefined;
    let writtenAnswer = '';

    if (typeof rawAns === 'object' && rawAns !== null && !Array.isArray(rawAns)) {
      const aRec = rawAns as Record<string, unknown>;
      if (typeof aRec.selectedOption === 'number' && Number.isInteger(aRec.selectedOption)) {
        if (aRec.selectedOption >= 0 && aRec.selectedOption <= 3) {
          selectedOptionIndex = aRec.selectedOption;
        }
      }
      if (typeof aRec.writtenText === 'string') {
        writtenAnswer = sanitizeString(aRec.writtenText, MAX_WRITTEN_ANSWER_CHARS);
      }
    }

    out.push({
      id,
      number: out.length + 1,
      kind,
      marks,
      topicTag,
      pageRef,
      question,
      options,
      correctIndex,
      rubricPoints,
      modelAnswer,
      selectedOptionIndex,
      writtenAnswer,
    });
  }
  return out;
}

/**
 * POST /api/study/grade-exam
 * Instantly grades MCQs deterministically and evaluates written answers against marks,
 * rubric criteria, and textbook/slide excerpts. Enforces Stealth Mode.
 */
mockExamRouter.post(
  '/grade-exam',
  requireFirebaseAuth,
  toolsBurstRateLimit,
  async (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Verified Firebase user is required.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const examTitle = sanitizeString(body.examTitle, 180) || 'Timed Mock Exam';
    const sourceContext = sanitizeString(body.sourceContext, 18_000);
    const banglaSimple = body.banglaSimple === true;
    const autoSubmitted = body.autoSubmitted === true;
    const durationMinutes = coerceDurationMinutes(body.durationMinutes);
    const rawTimeUsed = Number(body.timeUsedSeconds);
    const timeUsedSeconds = Number.isFinite(rawTimeUsed)
      ? Math.max(0, Math.min(durationMinutes * 60, Math.round(rawTimeUsed)))
      : 0;

    const questions = sanitizeGradeQuestions(body.questions, body.answers);
    if (questions.length === 0) {
      res.status(400).json({
        error: 'InvalidRequest',
        message: 'No exam questions were submitted for grading.',
      });
      return;
    }

    const writtenAnswered = questions.filter(
      (q) => q.kind !== 'mcq' && q.writtenAnswer.trim().length > 0
    );

    // Only consume a quota message if we actually invoke the AI written grader
    let quota =
      writtenAnswered.length > 0 ? reserveDailyMessageQuota(authUser) : null;
    if (quota && !quota.allowed) {
      res.status(429).json({
        error: 'daily_limit_reached',
        code: 'daily_limit_reached',
        dailyUsed: quota.state.dailyUsed,
        dailyLimit: quota.state.dailyLimit,
        remaining: 0,
        resetsAtUtc: quota.state.resetsAtUtc,
        premiumEnabled: quota.state.premiumEnabled,
        message: `You have reached today's Free tier limit of ${quota.state.dailyLimit ?? 15} messages. Your daily quota resets automatically at midnight UTC.`,
      });
      return;
    }

    const isAdminUser = Boolean(quota?.state.isAdmin);

    const aiWrittenGrades = new Map<
      string,
      {
        earnedMarks: number;
        feedback: string;
        missedPoints: string[];
        idealAnswer?: string;
      }
    >();

    let servedProvider: string | undefined;
    let servedModel: string | undefined;

    if (writtenAnswered.length > 0 && quota) {
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      const baseBudget = computeTokenBudget(quota.state, 'en');
      const graderBudget = {
        ...baseBudget,
        geminiMaxOutputTokens: Math.max(baseBudget.geminiMaxOutputTokens, 6144),
        openAiMaxOutputTokens: Math.max(baseBudget.openAiMaxOutputTokens, 4096),
      };

      const systemInstruction = [
        'You are Std Arther (Syntrax AI) — Fair, Rigorous University Exam Grader.',
        'Grade each written student response strictly against the allocated marks, rubric criteria, model answer, and source excerpts (when provided).',
        'Award fair partial credit (in 0.5 or 1.0 mark increments) when core reasoning is right even if minor details are missing; award 0 for completely off-topic or wrong answers.',
        'Return ONLY a single valid JSON object matching the schema below. Double-escape LaTeX backslashes inside JSON strings.',
        banglaSimple
          ? 'Write feedback and missedPoints in simple clear Bangla (সহজ বাংলা), keeping technical terms and formulas in English.'
          : 'Write concise, constructive academic feedback in clear English.',
        '',
        'REQUIRED JSON SCHEMA:',
        '{',
        '  "summaryFeedback": "2-sentence overall performance diagnostic highlighting strengths and top priority gap",',
        '  "grades": [',
        '    {',
        '      "questionId": "q_5",',
        '      "earnedMarks": 3.5,',
        '      "feedback": "1-2 sentences explaining marks awarded",',
        '      "missedPoints": ["Specific missing formula, edge case, or justification (empty array if full marks)"],',
        '      "idealAnswer": "Concise, exam-ready ideal model answer (supports LaTeX)"',
        '    }',
        '  ]',
        '}',
      ].join('\n');

      const gradingItemsPayload = writtenAnswered.map((q) => ({
        questionId: q.id,
        number: q.number,
        marks: q.marks,
        topicTag: q.topicTag,
        pageRef: q.pageRef ?? '',
        question: q.question,
        rubricPoints: q.rubricPoints,
        referenceModelAnswer: q.modelAnswer,
        studentAnswer: q.writtenAnswer,
      }));

      const userPrompt = [
        `Grade the ${writtenAnswered.length} written answer(s) for exam "${examTitle}".`,
        sourceContext
          ? `\n--- REFERENCE TEXTBOOK / SLIDES EXCERPTS ---\n${sourceContext}\n--- END REFERENCE EXCERPTS ---`
          : '',
        `\n--- WRITTEN QUESTIONS & STUDENT ANSWERS ---\n${JSON.stringify(gradingItemsPayload, null, 2)}`,
      ]
        .filter(Boolean)
        .join('\n');

      let collected = '';
      let summaryFeedbackFromAi = '';

      try {
        const aiResult = await streamChatWithFallback({
          layer: 'study',
          messages: [{ role: 'user', content: userPrompt }],
          systemInstructionOverride: systemInstruction,
          jsonMode: true,
          complexity: 'standard',
          tierBudget: graderBudget,
          signal: abortController.signal,
          onMeta: () => {},
          onReset: () => {
            collected = '';
          },
          onDelta: (delta) => {
            collected += delta;
          },
        });

        servedProvider = aiResult.provider;
        servedModel = aiResult.model;

        const parsed = extractAndRepairJson(collected);
        summaryFeedbackFromAi = sanitizeString(parsed.summaryFeedback, 600);
        const rawGrades = Array.isArray(parsed.grades) ? parsed.grades : [];

        for (const g of rawGrades) {
          if (typeof g !== 'object' || g === null) continue;
          const gRec = g as Record<string, unknown>;
          const qId = sanitizeString(gRec.questionId, 60);
          const matchQ = writtenAnswered.find((w) => w.id === qId);
          if (!matchQ) continue;
          const rawScore = Number(gRec.earnedMarks);
          const clampedScore = Number.isFinite(rawScore)
            ? Math.max(0, Math.min(matchQ.marks, Math.round(rawScore * 2) / 2))
            : 0;
          const feedback =
            sanitizeString(gRec.feedback, 800) ||
            `Awarded ${clampedScore} / ${matchQ.marks} marks based on rubric alignment.`;
          const missedPoints = Array.isArray(gRec.missedPoints)
            ? gRec.missedPoints.map((m) => sanitizeString(m, 300)).filter(Boolean).slice(0, 6)
            : [];
          const idealAnswer = sanitizeString(gRec.idealAnswer, 4_000) || undefined;
          aiWrittenGrades.set(qId, {
            earnedMarks: clampedScore,
            feedback,
            missedPoints,
            idealAnswer,
          });
        }

        // Attach summary feedback for later assembly
        (req as AuthenticatedRequest & { _summaryFeedback?: string })._summaryFeedback =
          summaryFeedbackFromAi;
      } catch (error) {
        if (quota.reserved) {
          releaseDailyMessageQuota(authUser.uid);
        }
        if (!res.writableEnded) {
          res.status(502).json({
            error: 'GradingFailed',
            message: formatSafeUserErrorMessage(error, {
              isAdmin: quota.state.isAdmin,
              fallbackMessage: 'Could not grade written exam answers right now. Please try again.',
            }),
          });
        }
        return;
      }
    }

    // Assemble complete scorecard deterministically for MCQs + blank written + AI-graded written
    const OPTION_LETTERS = ['A', 'B', 'C', 'D'];
    const results: GradedQuestionResult[] = [];
    let mcqEarned = 0;
    let mcqTotal = 0;
    let writtenEarned = 0;
    let writtenTotal = 0;
    let answeredCount = 0;

    for (const q of questions) {
      if (q.kind === 'mcq') {
        mcqTotal += q.marks;
        const selected = q.selectedOptionIndex;
        const correct = q.correctIndex ?? 0;
        const answered = selected !== undefined;
        if (answered) answeredCount += 1;

        const isCorrect = answered && selected === correct;
        const earned = isCorrect ? q.marks : 0;
        mcqEarned += earned;

        const selectedText =
          answered && q.options && q.options[selected]
            ? `${OPTION_LETTERS[selected]}. ${q.options[selected]}`
            : 'No answer selected';
        const correctText =
          q.options && q.options[correct]
            ? `${OPTION_LETTERS[correct]}. ${q.options[correct]}`
            : `Option ${OPTION_LETTERS[correct]}`;

        results.push({
          questionId: q.id,
          number: q.number,
          kind: 'mcq',
          topicTag: q.topicTag,
          ...(q.pageRef ? { pageRef: q.pageRef } : {}),
          question: q.question,
          marks: q.marks,
          earnedMarks: earned,
          isCorrect,
          isPartiallyCorrect: false,
          userAnswerDisplay: selectedText,
          correctOptionIndex: correct,
          selectedOptionIndex: selected,
          idealAnswer: `**Correct Answer:** ${correctText}\n\n${q.modelAnswer}`,
          feedback: isCorrect
            ? 'Correct choice.'
            : answered
              ? `You chose ${OPTION_LETTERS[selected]}, but the correct option is ${OPTION_LETTERS[correct]}.`
              : `Left unanswered. The correct option is ${OPTION_LETTERS[correct]}.`,
          missedPoints: isCorrect
            ? []
            : answered
              ? [`Selected ${selectedText} instead of ${correctText}`]
              : ['Question left unanswered before submission'],
        });
      } else {
        writtenTotal += q.marks;
        const hasWritten = q.writtenAnswer.trim().length > 0;
        if (hasWritten) answeredCount += 1;

        if (!hasWritten) {
          results.push({
            questionId: q.id,
            number: q.number,
            kind: q.kind,
            topicTag: q.topicTag,
            ...(q.pageRef ? { pageRef: q.pageRef } : {}),
            question: q.question,
            marks: q.marks,
            earnedMarks: 0,
            isCorrect: false,
            isPartiallyCorrect: false,
            userAnswerDisplay: 'No answer written',
            idealAnswer: q.modelAnswer,
            feedback: 'Left unanswered — 0 marks awarded.',
            missedPoints:
              q.rubricPoints.length > 0
                ? q.rubricPoints
                : ['Question left unanswered before submission'],
          });
        } else {
          const graded = aiWrittenGrades.get(q.id);
          const earned = graded ? graded.earnedMarks : 0;
          writtenEarned += earned;
          const isFull = earned >= q.marks * 0.9;
          const isPartial = !isFull && earned > 0;

          results.push({
            questionId: q.id,
            number: q.number,
            kind: q.kind,
            topicTag: q.topicTag,
            ...(q.pageRef ? { pageRef: q.pageRef } : {}),
            question: q.question,
            marks: q.marks,
            earnedMarks: earned,
            isCorrect: isFull,
            isPartiallyCorrect: isPartial,
            userAnswerDisplay: q.writtenAnswer,
            idealAnswer: graded?.idealAnswer || q.modelAnswer,
            feedback:
              graded?.feedback ||
              `Evaluated against rubric criteria (${earned}/${q.marks} marks).`,
            missedPoints: graded?.missedPoints ?? [],
          });
        }
      }
    }

    const totalMarks = mcqTotal + writtenTotal;
    const earnedMarks = Math.round((mcqEarned + writtenEarned) * 10) / 10;
    const percentage = totalMarks > 0 ? Math.round((earnedMarks / totalMarks) * 100) : 0;
    const gradeLetter = computeGradeLetter(percentage);

    // Aggregate per-topic accuracy to detect Weak Topics cleanly
    const topicStats = new Map<
      string,
      { earned: number; total: number; missedCount: number; questionNumbers: number[] }
    >();
    for (const r of results) {
      const key = r.topicTag.trim() || 'General';
      const prev = topicStats.get(key) ?? {
        earned: 0,
        total: 0,
        missedCount: 0,
        questionNumbers: [],
      };
      prev.earned += r.earnedMarks;
      prev.total += r.marks;
      if (!r.isCorrect) {
        prev.missedCount += 1;
        prev.questionNumbers.push(r.number);
      }
      topicStats.set(key, prev);
    }

    const weakTopics: WeakTopicSummary[] = Array.from(topicStats.entries())
      .map(([topic, s]) => ({
        topic,
        earnedMarks: Math.round(s.earned * 10) / 10,
        totalMarks: s.total,
        accuracyPct: s.total > 0 ? Math.round((s.earned / s.total) * 100) : 0,
        missedCount: s.missedCount,
        questionNumbers: s.questionNumbers,
      }))
      .filter((t) => t.accuracyPct < 80 || t.missedCount > 0)
      .sort((a, b) => a.accuracyPct - b.accuracyPct || b.missedCount - a.missedCount);

    const aiSummary = (req as AuthenticatedRequest & { _summaryFeedback?: string })._summaryFeedback;
    const summaryFeedback =
      aiSummary && aiSummary.trim().length > 0
        ? aiSummary
        : percentage >= 85
          ? `Strong exam performance (${earnedMarks}/${totalMarks}, ${percentage}%). Review any minor missed points below to lock in full marks.`
          : weakTopics.length > 0
            ? `Scored ${earnedMarks}/${totalMarks} (${percentage}%). Focus revision on ${weakTopics
                .slice(0, 3)
                .map((w) => w.topic)
                .join(', ')} to boost your exam readiness.`
            : `Scored ${earnedMarks}/${totalMarks} (${percentage}%). Review the ideal model answers below to sharpen exam presentation.`;

    const gradeResult: MockExamGradeResult = {
      examTitle,
      earnedMarks,
      totalMarks,
      percentage,
      gradeLetter,
      mcqEarned: Math.round(mcqEarned * 10) / 10,
      mcqTotal,
      writtenEarned: Math.round(writtenEarned * 10) / 10,
      writtenTotal,
      answeredCount,
      totalQuestions: questions.length,
      timeUsedSeconds,
      durationMinutes,
      autoSubmitted,
      summaryFeedback,
      results,
      weakTopics,
    };

    res.status(200).json({
      grade: gradeResult,
      ...(isAdminUser && servedProvider && servedModel
        ? {
            provider: servedProvider,
            model: servedModel,
          }
        : {}),
      ...(quota
        ? {
            usage: {
              tier: quota.state.tier,
              isAdmin: quota.state.isAdmin,
              dailyUsed: quota.state.dailyUsed,
              dailyLimit: quota.state.dailyLimit,
              remaining: quota.state.remaining,
            },
          }
        : {}),
    });
  }
);
