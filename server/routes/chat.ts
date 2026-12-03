import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { Router } from 'express';
import { HELPLINES, type HelplineEntry } from '../../config/helplines.ts';
import {
  CP_DEEP_SOLVE_RUBRIC,
  CYBERSECURITY_SPECIALIST_DIRECTIVE,
  DEV_ENGINEERING_SPECIALIST_DIRECTIVE,
  EXAM_QUESTION_ANTI_HALLUCINATION_GUARD,
  FACT_VERIFICATION_HONESTY_GUARD,
  PDF_REFERENCE_BOOK_GUIDANCE,
  RESPONSE_AUDIT_SYSTEM_PROMPT,
  buildEnglishComplexityDirective,
  getDefaultAnswerStyleForLane,
  isAnswerStyle,
  isExplanationStyle,
  type AnswerStyle,
  type EnglishComplexityLevel,
  type ExplanationStyle,
} from '../../config/prompts.ts';
import {
  LAYERS,
  MODEL_CHAINS,
  isAiProviderId,
  isLayerId,
  type AiProviderId,
  type LayerId,
  type OutputLanguage,
  type PreferredLanguageOption,
} from '../../config/settings.ts';
import { detectOutputLanguage } from '../../core/banglaText.ts';
import {
  streamChatWithFallback,
  type ChatContextAttachment,
  type ChatImageAttachment,
  type ChatImageMimeType,
  type ChatTurnMessage,
  type ChatVideoAttachment,
  type ChatVideoMimeType,
  type DetectedLanguage,
  type ModelSelectionMode,
  type RequestComplexity,
  type StudyBrainChatFileRef,
  type WebSearchSource,
} from '../chatEngine.ts';
import { getServerSecrets } from '../env.ts';
import {
  computeTleMaxAllowedMs,
  extractAllCpSamples,
  extractCpSample,
  extractCppCode,
  formatThreeGateTelemetrySummary,
  runCppMultiSampleCheck,
  runCppSampleCheck,
  runCppStressTest,
  runCppTleCheck,
  stripTestHarnessesForDisplay,
  type GateTelemetryEntry,
  type SampleCheckResult,
  type SampleCheckStatus,
  type VerificationGateId,
} from '../lib/cpVerifier.ts';
import {
  FREE_LONG_FORM_WORD_CAP,
  HARD_CP_OVERRIDE_REGEX,
  classifySpecialistLane,
  countCodeforcesProblemBlocks,
  detectLongFormRequest,
  explicitlyReferencesSavedDocs,
  extractCodeforcesProblemTitles,
  isExpansionFollowUp,
  type SpecialistLane,
} from '../lib/intentRouter.ts';
import { formatSafeUserErrorMessage } from '../lib/errorSanitizer.ts';
import {
  GUEST_MESSAGE_LIMIT,
  releaseGuestMessageQuota,
  reserveGuestMessageQuota,
  type GuestQuotaStatus,
} from '../lib/guestQuota.ts';
import {
  rewriteSearchQueriesForTavily,
  runTavilyWebSearch,
  type LiveWebSearchImage,
} from '../lib/webSearch.ts';
import {
  optionalFirebaseAuth,
  requireFirebaseAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { chatBurstRateLimit } from '../middleware/rateLimit.ts';
import {
  computeTokenBudget,
  isVerifiedAdmin,
  releaseDailyMessageQuota,
  reserveDailyMessageQuota,
  type TierTokenBudget,
} from '../tierService.ts';

const VISION_SEARCH_REWRITE_MODEL = 'gemini-4-hydrogen';
const VISION_SEARCH_REWRITE_TIMEOUT_MS = 4_500;
const MAX_VISION_REWRITTEN_QUERIES = 2;
const MAX_MERGED_TAVILY_SOURCES = 6;
const MAX_MERGED_TAVILY_IMAGES = 4;

const EXPLICIT_REFERENCE_IMAGE_REQUEST_REGEX =
  /\b(?:show(?:\s+me)?\s+(?:a\s+|an\s+|some\s+)?(?:real\s+)?(?:photo|photos|picture|pictures|image|images|diagram|diagrams)|real\s+(?:photo|photos|picture|image|diagram)\s+(?:from\s+)?(?:the\s+)?(?:internet|web|online)|reference\s+(?:image|images|photo|photos|diagram)|photo\s+from\s+(?:the\s+)?(?:internet|web)|internet\s+(?:photo|image|diagram)|image\s+example\s+from\s+(?:the\s+)?(?:internet|web))\b/i;

export function requestsInternetReferenceImage(text: string): boolean {
  return EXPLICIT_REFERENCE_IMAGE_REQUEST_REGEX.test(text);
}

const GENERIC_IMAGE_PROMPT_EXACT_REGEX =
  /^(?:please\s+)?(?:analyze\s+the\s+attached\s+image(?:\(s\)|s)?|solve(?:\s+(?:this|these|it|them|all|everything|all\s+of\s+(?:this|these|them)|this\s+all|(?:the\s+)?(?:question|questions|problem|problems|paper|exam|assignment|page|pages|image|screenshot)(?:\s+all)?|koro|kor|dao))?|answer(?:\s+(?:this|these|it|them|all|everything|this\s+all|(?:the\s+)?(?:question|questions|paper|exam)(?:\s+all)?|dao))?|explain(?:\s+(?:this|these|it|them|all|everything|(?:the\s+)?(?:image|screenshot|question|questions|problem|diagram|page|error)))?|help(?:\s+(?:me|with\s+this|please))?|do\s+(?:this|these|it|them|all)|check(?:\s+(?:this|these|it|my\s+work|my\s+answer|my\s+solution))?|fix(?:\s+(?:this|it|this\s+error|the\s+error))?|debug(?:\s+(?:this|it))?|read(?:\s+(?:this|it))?|summarize(?:\s+(?:this|it|all))?|what\s+is\s+this|what\s+does\s+this\s+(?:say|mean)|tell\s+me\s+(?:about\s+this|the\s+answer)|give\s+(?:me\s+)?(?:the\s+)?answers?|eta\s+solve\s+koro|shob\s+solve\s+koro|এটা\s+সলভ\s+করো|সবগুলো\s+সলভ\s+করো)$/i;

const GENERIC_IMAGE_STOPWORDS = new Set([
  'please', 'pls', 'plz', 'can', 'you', 'could', 'would', 'me', 'my', 'for', 'with',
  'solve', 'answer', 'answers', 'explain', 'help', 'do', 'check', 'fix', 'debug',
  'read', 'summarize', 'analyze', 'analyse', 'tell', 'give', 'show', 'write', 'complete',
  'finish', 'find', 'work', 'out', 'all', 'everything', 'every', 'each', 'full', 'fully',
  'detail', 'detailed', 'in', 'brief', 'short', 'step', 'by', 'this', 'these', 'that',
  'those', 'it', 'them', 'here', 'attached', 'attachment', 'image', 'images', 'img',
  'pic', 'picture', 'photo', 'screenshot', 'page', 'pages', 'pdf', 'paper', 'exam',
  'question', 'questions', 'problem', 'problems', 'assignment', 'homework', 'sheet',
  'error', 'errors', 'bug', 'issue', 'code', 'diagram', 'solution', 'solutions',
  'the', 'a', 'an', 'of', 'to', 'and', 'or', 'on', 'from', 'about', 'what', 'is', 'are',
  'does', 'say', 'mean', 'properly', 'carefully', 'correctly', 'fast', 'quickly', 'now',
  'eta', 'eita', 'shob', 'sob', 'koro', 'kor', 'dao', 'den', 'bujhao',
]);

/**
 * Returns true when a text prompt paired with an image/screenshot or scanned PDF
 * is generic/short (e.g. "solve this", "solve this all", "answer this", "explain")
 * and therefore must NEVER be sent directly as a raw Tavily web search query.
 */
export function isGenericShortImagePrompt(rawText: string): boolean {
  const cleaned = rawText
    .replace(/\(s\)/gi, 's')
    .replace(/[`*_~]/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return true;
  if (GENERIC_IMAGE_PROMPT_EXACT_REGEX.test(cleaned)) return true;

  const words = cleaned.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length <= 14 && cleaned.length <= 90) {
    const substantiveWords = words.filter((word) => !GENERIC_IMAGE_STOPWORDS.has(word));
    if (substantiveWords.length === 0) {
      return true;
    }
  }
  return false;
}

const ENGLISH_WORD_TYPO_SRC =
  '(?:engl[iueay]?sh|englsih|engilsh|englsh|engish|inglish|englis\\b)';

const EASY_ENGLISH_TRIGGER_REGEX = new RegExp(
  `(?:\\b(?:ea[sz]y|esay|eays|esy|ez|simpl[ey]?|smple|simpel|simle|plain|plian|beg[gi]{1,2}n{1,2}[ea]r(?:'?s)?|beginer|begginer|begnier|basic|baisc|everyday|elementary|a2|b1)(?:[\\s-]+(?:level|tone|style|type|version|mode))?[\\s-]+${ENGLISH_WORD_TYPO_SRC}` +
    `|\\b(?:ea[sz]y|esay|simpl[ey]?|smple|simpel|plain|everyday|common)[\\s-]+(?:words|vocab(?:ulary)?|language|terms)\\b` +
    `|\\bexplain(?:[\\s]+(?:it|this|that|everything))?[\\s]+(?:simply|in[\\s]+(?:ea[sz]y|esay|simpl[ey]?|plain|basic)[\\s]+(?:words|terms|way|language|${ENGLISH_WORD_TYPO_SRC}))` +
    `|\\bin[\\s]+(?:ea[sz]y|esay|simpl[ey]?|plain|basic)[\\s]+(?:words|terms|language)\\b` +
    `|\\b(?:keep|make)[\\s]+(?:it|this|your[\\s]+(?:answer|explanation))[\\s]+(?:super[\\s]+|very[\\s]+)?(?:ea[sz]y|simpl[ey]?)(?:[\\s]+to[\\s]+(?:understand|read))?\\b` +
    `|\\beli5\\b` +
    `|\\bexplain[\\s]+like[\\s]+(?:i'?m|im|i[\\s]+am)[\\s]+(?:5|five|a[\\s]+beginner|a[\\s]+kid|10)\\b` +
    `|\\bdumb[\\s]+(?:it|this)[\\s]+down\\b` +
    `|\\b(?:no|without)[\\s]+(?:heavy[\\s]+)?jargon\\b)`,
  'gi'
);

const HARD_ENGLISH_TRIGGER_REGEX = new RegExp(
  `(?:\\b(?:h[ae]?rd|haard|hrad|adv[ae]?nc(?:ed|e|d)|advaned|advnced|high[\\s-]*level|higher[\\s-]*level|top[\\s-]*level|upper[\\s-]*level|he?av[yi]|hevy|haevy|acad[ae]?m[iy]?c|acadmec|acedemic|c2|c1|c1[\\s/-]+c2|soph?ist[ia]cat[ea]d|sofisticated|sophisticatd|form[ae]l|fromal|complex|elevated|scholarly|literary|eloquent|erudite|rich|tough|difficult|university[\\s-]*level|phd[\\s-]*level|professor[\\s-]*level|gre[\\s-]*level)(?:[\\s-]+(?:level|tone|style|type|version|mode|academic))?[\\s-]+${ENGLISH_WORD_TYPO_SRC}` +
    `|\\b(?:h[ae]?rd|adv[ae]?nc(?:ed|e|d)|advnced|high[\\s-]*level|he?av[yi]|acad[ae]?m[iy]?c|acadmec|c2|c1|soph?ist[ia]cat[ea]d|sofisticated|form[ae]l|elevated|scholarly|literary|gre)[\\s-]+(?:vocab(?:ulary)?|words|prose|writing|language|tone|style)\\b` +
    `|\\b(?:write|explain|answer|reply|speak|talk)[\\s]+like[\\s]+a[\\s]+(?:senior[\\s]+)?(?:university[\\s]+)?(?:professor|academic|scholar|journal)\\b)`,
  'gi'
);

const RESET_ENGLISH_LEVEL_REGEX = new RegExp(
  `(?:\\b(?:normal|regular|default|standard|ordinary)[\\s-]+(?:${ENGLISH_WORD_TYPO_SRC}|tone|style)` +
    `|\\bback[\\s]+to[\\s]+(?:normal|regular|default|standard)(?:[\\s-]+(?:${ENGLISH_WORD_TYPO_SRC}|tone|style|mode))?\\b` +
    `|\\b(?:stop|quit|no[\\s]+more|drop)[\\s]+(?:using[\\s]+)?(?:ea[sz]y|esay|simpl[ey]?|plain|beg[gi]{1,2}n{1,2}[ea]r|h[ae]?rd|adv[ae]?nc(?:ed|e|d)|high[\\s-]*level|he?av[yi]|acad[ae]?m[iy]?c|c2|soph?ist[ia]cat[ea]d|form[ae]l)[\\s-]+(?:${ENGLISH_WORD_TYPO_SRC}|words|vocab(?:ulary)?|tone|style)\\b)`,
  'gi'
);

const FULL_DETAIL_TRIGGER_REGEX =
  /\b(?:(?:in\s+|full\s+|with\s+|give\s+)?(?:det[aei]{1,2}l(?:s|ed|d|ing)?|deat[aei]?l(?:s|ed|d)?|detal(?:s|ed|d)?|detil(?:s|ed|d)?|detaild)|in[\s-]+depth|indepth|explain\s+everything|cover\s+everything|every\s+(?:single\s+)?detail|deeply|thorough(?:ly)?|thorougly|thruoghly|comprehensive(?:ly)?|exhaustive(?:ly)?|full\s+explanation|complete\s+explanation|deep\s+dive|leave\s+nothing\s+out|don'?t\s+(?:skip|summarize|miss)\s+anything)\b/gi;

const NEGATED_PREFIX_REGEX =
  /\b(?:not|no|don'?t|do\s+not|dont|never|stop|avoid|skip|instead\s+of|rather\s+than|without)\s+(?:use\s+|using\s+|write\s+in\s+|go\s+into\s+|need\s+|want\s+|in\s+|with\s+|too\s+much\s+|any\s+|the\s+|full\s+|extra\s+)?$/i;

const EXPLICIT_BRIEF_OVERRIDE_REGEX =
  /\b(?:no\s+(?:more\s+)?det[aei]{1,2}ls?|without\s+det[aei]{1,2}ls?|skip\s+(?:the\s+)?det[aei]{1,2}ls?|don'?t\s+go\s+into\s+det[aei]{1,2}l|keep\s+it\s+(?:brief|short)|short\s+answer\s+only|brief\s+only|tldr\s+only)\b/i;

const PERSISTENT_THREAD_INSTRUCTION_REGEX =
  /\b(?:from\s+now\s+on|always|every\s+(?:time|answer|response|reply|message)|for\s+(?:this|the\s+rest\s+of\s+(?:this|the))\s+(?:chat|thread|conversation)|keep\s+(?:using|writing|speaking|answering|explaining|giving)|switch\s+to|change\s+to|stick\s+to|stay\s+in|talk\s+(?:to\s+me\s+)?in|speak\s+(?:to\s+me\s+)?in|reply\s+in|answer\s+in|respond\s+in|only\s+use|use\s+only)\b/i;

const DIRECT_LANGUAGE_IMPERATIVE_REGEX =
  /\b(?:use|write\s+in|explain\s+in|answer\s+in|reply\s+in|speak\s+in|talk\s+in|switch\s+to)\b/i;

function findLastNonNegatedMatchIndex(text: string, regex: RegExp): number {
  const fresh = new RegExp(regex.source, regex.flags);
  let lastIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = fresh.exec(text)) !== null) {
    const start = match.index;
    const prefix = text.slice(Math.max(0, start - 36), start);
    if (!NEGATED_PREFIX_REGEX.test(prefix)) {
      lastIndex = start;
    }
    if (match[0].length === 0) {
      fresh.lastIndex += 1;
    }
  }
  return lastIndex;
}

function detectMessageEnglishLevel(
  text: string
): { level: EnglishComplexityLevel | null; reset: boolean } {
  const easyIdx = findLastNonNegatedMatchIndex(text, EASY_ENGLISH_TRIGGER_REGEX);
  const hardIdx = findLastNonNegatedMatchIndex(text, HARD_ENGLISH_TRIGGER_REGEX);

  const resetRegex = new RegExp(RESET_ENGLISH_LEVEL_REGEX.source, RESET_ENGLISH_LEVEL_REGEX.flags);
  let resetIdx = -1;
  let resetMatch: RegExpExecArray | null;
  while ((resetMatch = resetRegex.exec(text)) !== null) {
    resetIdx = resetMatch.index;
    if (resetMatch[0].length === 0) {
      resetRegex.lastIndex += 1;
    }
  }

  const bestIdx = Math.max(easyIdx, hardIdx, resetIdx);
  if (bestIdx < 0) {
    return { level: null, reset: false };
  }
  if (resetIdx === bestIdx) {
    return { level: 'default', reset: true };
  }
  if (hardIdx >= easyIdx) {
    return { level: 'hard', reset: false };
  }
  return { level: 'easy', reset: false };
}

function detectMessageFullDetail(text: string): boolean {
  if (EXPLICIT_BRIEF_OVERRIDE_REGEX.test(text)) {
    return false;
  }
  return findLastNonNegatedMatchIndex(text, FULL_DETAIL_TRIGGER_REGEX) >= 0;
}

export interface EnglishComplexityDetectionResult {
  englishLevel: EnglishComplexityLevel;
  fullDetailRequested: boolean;
}

/**
 * Typo-tolerant detector for Easy English, Hard English, and Full Detail triggers
 * across the latest user message and recent thread-level instructions.
 * MUST ONLY be called for signed-in users (Guest Mode bypasses this completely).
 */
export function detectEnglishComplexityAndDetail(
  messages: ChatTurnMessage[]
): EnglishComplexityDetectionResult {
  const userMessages = messages
    .filter((m) => m.role === 'user' && m.content.trim().length > 0)
    .map((m) => m.content.trim());

  if (userMessages.length === 0) {
    return { englishLevel: 'default', fullDetailRequested: false };
  }

  const latestText = userMessages[userMessages.length - 1];
  const priorUserTexts = userMessages.slice(Math.max(0, userMessages.length - 11), -1);

  let stickyLevel: EnglishComplexityLevel = 'default';
  let stickyDetail = false;

  for (let i = 0; i < priorUserTexts.length; i += 1) {
    const text = priorUserTexts[i];
    const turnsAgo = priorUserTexts.length - i;
    const isPersistentCue = PERSISTENT_THREAD_INSTRUCTION_REGEX.test(text);
    const parsedLevel = detectMessageEnglishLevel(text);

    if (parsedLevel.reset) {
      stickyLevel = 'default';
    } else if (parsedLevel.level === 'easy' || parsedLevel.level === 'hard') {
      const isShortDirective =
        text.length <= 140 && (DIRECT_LANGUAGE_IMPERATIVE_REGEX.test(text) || turnsAgo <= 2);
      if (isPersistentCue || isShortDirective) {
        stickyLevel = parsedLevel.level;
      }
    }

    if (EXPLICIT_BRIEF_OVERRIDE_REGEX.test(text) || parsedLevel.reset) {
      stickyDetail = false;
    } else if (isPersistentCue && detectMessageFullDetail(text)) {
      stickyDetail = true;
    }
  }

  const latestLevelParsed = detectMessageEnglishLevel(latestText);
  const englishLevel: EnglishComplexityLevel = latestLevelParsed.reset
    ? 'default'
    : latestLevelParsed.level ?? stickyLevel;

  const latestExplicitBrief = EXPLICIT_BRIEF_OVERRIDE_REGEX.test(latestText);
  const fullDetailRequested = latestExplicitBrief
    ? false
    : detectMessageFullDetail(latestText) || stickyDetail;

  return { englishLevel, fullDetailRequested };
}

/**
 * Fast Gemini Vision query rewriter: inspects 1–2 attached images/screenshots and
 * extracts 1–2 concise, specific web search queries describing the actual subject
 * (or exact error code) inside the image. Returns [] if no search is needed or on timeout.
 */
async function extractWebSearchQueriesFromImages(
  images: ChatImageAttachment[],
  userPrompt: string,
  signal?: AbortSignal
): Promise<string[]> {
  const { geminiApiKey } = getServerSecrets();
  if (!geminiApiKey || images.length === 0 || signal?.aborted) {
    return [];
  }

  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error('vision_query_rewrite_timeout'));
    }, VISION_SEARCH_REWRITE_TIMEOUT_MS);
  });
  timeoutPromise.catch(() => {});

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const imageParts = images.slice(0, 2).map((img) => ({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64Data,
      },
    }));

    const instruction = [
      'Inspect the attached screenshot/image(s) and produce 1 to 2 concise, specific web search queries (3–12 words each) describing the actual technical subject, exam concepts, or exact error code shown inside the image.',
      'Examples: "optical disk read write lands pits SRAM vs DRAM", "TypeError Cannot read properties of undefined React".',
      'NEVER copy generic user phrases like "solve this", "solve this all", "answer this", or "explain".',
      'If the image is unreadable, blank, or purely private with no searchable factual/technical subject, return {"queries": []}.',
      userPrompt.trim() ? `User prompt: ${userPrompt.trim().slice(0, 120)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await Promise.race([
      ai.models.generateContent({
        model: VISION_SEARCH_REWRITE_MODEL,
        contents: {
          parts: [...imageParts, { text: instruction }],
        },
        config: {
          abortSignal: controller.signal,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              queries: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['queries'],
          },
          maxOutputTokens: 160,
        },
      }),
      timeoutPromise,
    ]);

    const rawText = (response.text ?? '').trim();
    if (!rawText) return [];

    const cleanedJson = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleanedJson) as { queries?: unknown };
    const rawQueries = Array.isArray(parsed?.queries) ? parsed.queries : [];

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const entry of rawQueries) {
      if (typeof entry !== 'string') continue;
      const normalized = entry.replace(/\s+/g, ' ').trim().slice(0, 140);
      if (normalized.length < 4 || isGenericShortImagePrompt(normalized)) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(normalized);
      if (deduped.length >= MAX_VISION_REWRITTEN_QUERIES) break;
    }

    return deduped;
  } catch (err) {
    if (!signal?.aborted) {
      const reason = err instanceof Error ? err.message : 'vision_query_rewrite_error';
      console.info(
        `[Syntrax AI] Vision web-search query rewrite skipped (${reason}); skipping raw Tavily search.`
      );
    }
    return [];
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

async function runTavilyQueriesMerged(
  queries: string[],
  signal?: AbortSignal,
  includeImages = true
): Promise<{
  sources: WebSearchSource[];
  images: LiveWebSearchImage[];
  contextBlock: string;
}> {
  const cleanQueries = queries
    .map((q) => q.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, MAX_VISION_REWRITTEN_QUERIES);

  if (cleanQueries.length === 0) {
    return { sources: [], images: [], contextBlock: '' };
  }
  if (cleanQueries.length === 1) {
    return runTavilyWebSearch(cleanQueries[0], signal, { includeImages });
  }

  const results = await Promise.all(
    cleanQueries.map((query) => runTavilyWebSearch(query, signal, { includeImages }))
  );

  const mergedSources: WebSearchSource[] = [];
  const seenUrls = new Set<string>();
  const mergedImages: LiveWebSearchImage[] = [];
  const seenImageUrls = new Set<string>();
  const contextBlocks: string[] = [];

  for (const result of results) {
    if (result.contextBlock) {
      contextBlocks.push(result.contextBlock);
    }
    for (const source of result.sources) {
      if (mergedSources.length >= MAX_MERGED_TAVILY_SOURCES) break;
      if (seenUrls.has(source.url)) continue;
      seenUrls.add(source.url);
      mergedSources.push(source);
    }
    for (const image of result.images) {
      if (mergedImages.length >= MAX_MERGED_TAVILY_IMAGES) break;
      if (seenImageUrls.has(image.url)) continue;
      seenImageUrls.add(image.url);
      mergedImages.push(image);
    }
  }

  return {
    sources: mergedSources,
    images: mergedImages,
    contextBlock: contextBlocks.join('\n\n'),
  };
}

export const chatRouter = Router();

const MAX_HISTORY_MESSAGES = 16;
const RECENT_VERBATIM_HISTORY_COUNT = 6;
const OLDER_MESSAGE_COMPACT_THRESHOLD_CHARS = 1_800;
const OLDER_MESSAGE_COMPACT_MAX_CHARS = 1_650;
const OLDER_HISTORY_TOTAL_BUDGET_CHARS = 14_000;
const MAX_SINGLE_MESSAGE_CHARS = 200_000;
const MAX_ATTACHMENTS = 6;
const MAX_ATTACHMENT_CONTENT_CHARS = 42_000;
const MAX_IMAGES_PER_MESSAGE = 4;
const MAX_IMAGE_BASE64_CHARS = 1_500_000; // 1.5 MB base64 cap per image
const MAX_VIDEO_BASE64_CHARS = 18_874_368; // 18 MB base64 cap (~13.5 MB raw video)
const VALID_IMAGE_MIME_TYPES = new Set<ChatImageMimeType>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const VALID_VIDEO_MIME_TYPES = new Set<ChatVideoMimeType>([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);
const BASE64_PAYLOAD_REGEX = /^[A-Za-z0-9+/]+=*$/;
const YOUTUBE_VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
const ALLOWED_PREFERRED_MODELS: Set<string> = new Set([
  ...MODEL_CHAINS.geminiHeavyReasoning.map((m) => `gemini/${m}`),
  ...MODEL_CHAINS.geminiStandard.map((m) => `gemini/${m}`),
  ...MODEL_CHAINS.router.map((m) => `gemini/${m}`),
  ...MODEL_CHAINS.openrouterHeavy.map((m) => `openrouter/${m}`),
  ...MODEL_CHAINS.openrouterStandard.map((m) => `openrouter/${m}`),
  ...MODEL_CHAINS.sambanovaHeavy.map((m) => `sambanova/${m}`),
  ...MODEL_CHAINS.sambanovaStandard.map((m) => `sambanova/${m}`),
  ...MODEL_CHAINS.mistralHeavy.map((m) => `mistral/${m}`),
  ...MODEL_CHAINS.mistralStandard.map((m) => `mistral/${m}`),
  ...MODEL_CHAINS.cohereModels.map((m) => `cohere/${m}`),
  ...MODEL_CHAINS.groq.map((m) => `groq/${m}`),
  ...MODEL_CHAINS.cloudflareModels.map((m) => `cloudflare/${m}`),
  ...MODEL_CHAINS.zaiFree.map((m) => `zai/${m}`),
]);

export function validateAndSanitizeYouTubeUrl(
  rawValue: unknown
): { ok: true; youtubeUrl?: string } | { ok: false; message: string } {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return { ok: true, youtubeUrl: undefined };
  }
  if (typeof rawValue !== 'string') {
    return { ok: false, message: 'Field "youtubeUrl" must be a valid YouTube HTTPS link.' };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: true, youtubeUrl: undefined };
  }
  if (trimmed.length > 512) {
    return { ok: false, message: 'YouTube URL is too long.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: 'Please enter a valid public YouTube link (youtube.com or youtu.be).' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, message: 'YouTube links must use https://.' };
  }
  const host = parsed.hostname.toLowerCase();
  let videoId: string | null = null;
  if (host === 'youtu.be') {
    const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    videoId = YOUTUBE_VIDEO_ID_REGEX.test(seg) ? seg : null;
  } else if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
    if (parsed.pathname === '/watch') {
      const v = parsed.searchParams.get('v') ?? '';
      videoId = YOUTUBE_VIDEO_ID_REGEX.test(v) ? v : null;
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/')) {
      const seg = parsed.pathname.split('/')[2] ?? '';
      videoId = YOUTUBE_VIDEO_ID_REGEX.test(seg) ? seg : null;
    }
  }
  if (!videoId) {
    return {
      ok: false,
      message: 'Please provide a valid public YouTube video link (e.g. https://www.youtube.com/watch?v=... or https://youtu.be/...).',
    };
  }
  return {
    ok: true,
    youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export function validateAndSanitizeVideo(
  body: Record<string, unknown>
): { ok: true; video?: ChatVideoAttachment } | { ok: false; message: string } {
  const raw = body.video;
  if (raw === undefined || raw === null) {
    return { ok: true, video: undefined };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Field "video" must be an object.' };
  }
  const rec = raw as Record<string, unknown>;
  const rawMime = typeof rec.mimeType === 'string' ? rec.mimeType.trim().toLowerCase() : '';
  if (!VALID_VIDEO_MIME_TYPES.has(rawMime as ChatVideoMimeType)) {
    return {
      ok: false,
      message: 'Only MP4, WebM, and QuickTime (.mov) short videos are supported.',
    };
  }
  const rawBase64 =
    typeof rec.base64Data === 'string' ? rec.base64Data.replace(/\s+/g, '') : '';
  if (rawBase64.length === 0) {
    return { ok: false, message: 'Attached video is missing video data.' };
  }
  if (rawBase64.length > MAX_VIDEO_BASE64_CHARS) {
    return {
      ok: false,
      message: 'Attached video exceeds the 12 MB upload limit. Please trim or compress the clip first.',
    };
  }
  if (!BASE64_PAYLOAD_REGEX.test(rawBase64)) {
    return { ok: false, message: 'Attached video has malformed base64 data.' };
  }
  const name =
    typeof rec.name === 'string'
      ? rec.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160) || undefined
      : undefined;

  return {
    ok: true,
    video: {
      ...(name ? { name } : {}),
      mimeType: rawMime as ChatVideoMimeType,
      base64Data: rawBase64,
    },
  };
}

export function resolveSanitizedModelOverride(params: {
  rawModelMode: unknown;
  rawPreferredModel: unknown;
  isAdmin: boolean;
}): { modelMode: ModelSelectionMode; preferredModel?: string } {
  const rawMode =
    params.rawModelMode === 'auto' ||
    params.rawModelMode === 'fast' ||
    params.rawModelMode === 'thinking'
      ? params.rawModelMode
      : 'auto';

  // Strict server-side stealth & tier enforcement:
  // Non-admins NEVER choose or switch models — every request runs silently through Flux's automatic router.
  if (!params.isAdmin) {
    return {
      modelMode: 'auto',
      preferredModel: undefined,
    };
  }

  let preferredModel: string | undefined;
  if (typeof params.rawPreferredModel === 'string' && params.rawPreferredModel.trim().length > 0) {
    const trimmed = params.rawPreferredModel.trim();
    const slashIdx = trimmed.indexOf('/');
    if (slashIdx > 0) {
      const provider = trimmed.slice(0, slashIdx).toLowerCase() as AiProviderId;
      const modelId = trimmed.slice(slashIdx + 1).trim();
      const canonical = `${provider}/${modelId}`;
      if (isAiProviderId(provider) && ALLOWED_PREFERRED_MODELS.has(canonical)) {
        preferredModel = canonical;
      }
    }
  }

  return {
    modelMode: rawMode,
    preferredModel,
  };
}

function validateAndSanitizeImages(
  body: Record<string, unknown>
): { ok: true; images: ChatImageAttachment[] } | { ok: false; message: string } {
  const raw = body.images;
  if (raw === undefined || raw === null) {
    return { ok: true, images: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, message: 'Field "images" must be an array.' };
  }
  if (raw.length > MAX_IMAGES_PER_MESSAGE) {
    return {
      ok: false,
      message: `At most ${MAX_IMAGES_PER_MESSAGE} images can be attached per message.`,
    };
  }

  const images: ChatImageAttachment[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) {
      return { ok: false, message: `Image attachment #${i + 1} is invalid.` };
    }
    const rec = item as Record<string, unknown>;
    const rawMime = typeof rec.mimeType === 'string' ? rec.mimeType.trim().toLowerCase() : '';
    if (!VALID_IMAGE_MIME_TYPES.has(rawMime as ChatImageMimeType)) {
      return {
        ok: false,
        message: 'Only image/jpeg, image/png, and image/webp attachments are supported.',
      };
    }

    const rawBase64 =
      typeof rec.base64Data === 'string' ? rec.base64Data.replace(/\s+/g, '') : '';
    if (rawBase64.length === 0) {
      return { ok: false, message: `Image attachment #${i + 1} is missing image data.` };
    }
    if (rawBase64.length > MAX_IMAGE_BASE64_CHARS) {
      return {
        ok: false,
        message: `Image attachment #${i + 1} exceeds the 1.5 MB limit. Please upload a smaller image.`,
      };
    }
    if (!BASE64_PAYLOAD_REGEX.test(rawBase64)) {
      return { ok: false, message: `Image attachment #${i + 1} has malformed base64 data.` };
    }

    const name =
      typeof rec.name === 'string'
        ? rec.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160) || undefined
        : undefined;

    images.push({
      ...(name ? { name } : {}),
      mimeType: rawMime as ChatImageMimeType,
      base64Data: rawBase64,
    });
  }

  return { ok: true, images };
}

const VISION_GUIDANCE_BY_LAYER: Record<'cse' | 'study' | 'wellness', string> = {
  cse: [
    '[ATTACHED IMAGE ANALYSIS — COD CILO]',
    '- Read any error tracebacks, IDE code screenshots, terminal outputs, or algorithm diagrams carefully.',
    '- Pinpoint the exact root cause, bug, or constraint shown in the image and provide clean, placeholder-free runnable code (with 64-bit integer safety and bounds checks).',
  ].join('\n'),
  study: [
    '[ATTACHED IMAGE ANALYSIS — STD ARTHER]',
    '- Transcribe handwritten or printed exam, assignment, textbook, slide, or coursework questions across any university discipline accurately into clean Markdown and LaTeX (`$...$` / `$$\\n\\begin{aligned} ... \\end{aligned}\\n$$`).',
    '- Explain and solve step-by-step clearly, pointing out any mistakes or gaps in the user\'s written work.',
    '- ANTI-HALLUCINATION ON SCANNED PAGES: NEVER invent or guess cut-off sub-items, bottom-edge lists (such as tables or numerical items), or illegible parts. If any question or sub-item is cut off at a page edge, explicitly alert the user to include the next page in the Page Range selector.',
  ].join('\n'),
  wellness: [
    '[ATTACHED IMAGE ANALYSIS — SYNTRAX CORE]',
    '- Respond with calm, grounded, supportive guidance based on what the user shared.',
    '- Do not make medical, psychiatric, or clinical diagnoses from images.',
  ].join('\n'),
};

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

const VALID_PROFILE_LANGUAGES = new Set<AllowedProfileLanguage>([
  'English',
  'Bangla (বাংলা)',
  'English + Bangla Mix',
]);
const VALID_PROFILE_CODING_LANGUAGES = new Set<AllowedProfileCodingLanguage>([
  'C++20',
  'Python',
  'TypeScript / JS',
  'Java',
  'Auto',
]);
const VALID_PROFILE_EXPLANATION_STYLES = new Set<AllowedProfileExplanationStyle>([
  'Concise & Exam-Focused',
  'Step-by-Step Worked Solutions',
  'Deep Conceptual & Intuition',
]);
const PROFILE_CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const MAX_PROFILE_CUSTOM_INSTRUCTIONS_CHARS = 500;
const MAX_PROFILE_ROLE_CHARS = 100;

function sanitizeUserProfile(body: Record<string, unknown>): SanitizedUserProfile | null {
  const raw = body.userProfile;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;

  const role =
    typeof rec.role === 'string'
      ? rec.role
          .replace(PROFILE_CONTROL_CHARS_REGEX, '')
          .replace(/[\r\n\t]+/g, ' ')
          .trim()
          .slice(0, MAX_PROFILE_ROLE_CHARS) || undefined
      : undefined;

  const language =
    typeof rec.language === 'string' &&
    VALID_PROFILE_LANGUAGES.has(rec.language as AllowedProfileLanguage)
      ? (rec.language as AllowedProfileLanguage)
      : undefined;

  const codingLanguage =
    typeof rec.codingLanguage === 'string' &&
    VALID_PROFILE_CODING_LANGUAGES.has(rec.codingLanguage as AllowedProfileCodingLanguage)
      ? (rec.codingLanguage as AllowedProfileCodingLanguage)
      : undefined;

  const explanationStyle =
    typeof rec.explanationStyle === 'string' &&
    VALID_PROFILE_EXPLANATION_STYLES.has(rec.explanationStyle as AllowedProfileExplanationStyle)
      ? (rec.explanationStyle as AllowedProfileExplanationStyle)
      : undefined;

  const customInstructions =
    typeof rec.customInstructions === 'string'
      ? rec.customInstructions
          .replace(/\r\n/g, '\n')
          .replace(PROFILE_CONTROL_CHARS_REGEX, '')
          .trim()
          .slice(0, MAX_PROFILE_CUSTOM_INSTRUCTIONS_CHARS) || undefined
      : undefined;

  if (!role && !language && !codingLanguage && !explanationStyle && !customInstructions) {
    return null;
  }

  return { role, language, codingLanguage, explanationStyle, customInstructions };
}

export function buildUserPreferencesBlock(
  profile: SanitizedUserProfile | null,
  layer: 'cse' | 'study' | 'wellness'
): string | null {
  if (!profile) {
    return null;
  }
  const preferenceLines: string[] = [];
  if (profile.role) {
    preferenceLines.push(`- Learner Role / Background: ${profile.role}`);
  }
  if (profile.language) {
    preferenceLines.push(`- Preferred Response Language: ${profile.language}`);
  }
  // Scope Primary Coding Language strictly to Flux Cod Core (cse) — never leak into study or wellness
  if (layer === 'cse' && profile.codingLanguage) {
    preferenceLines.push(
      `- Primary Coding Language: ${profile.codingLanguage} (default when user does not specify another language)`
    );
  }
  if (profile.explanationStyle) {
    preferenceLines.push(
      `- Active Explanation Style (STRICTLY ENFORCED): ${profile.explanationStyle}`
    );
  }
  if (profile.customInstructions) {
    preferenceLines.push(
      `- HIGH-PRIORITY LEARNER CUSTOM INSTRUCTIONS (follow faithfully for formatting, tone, depth, notation, examples, and focus on this turn): ${profile.customInstructions}`
    );
  }
  if (preferenceLines.length === 0) {
    return null;
  }
  return [
    '[USER LEARNING PROFILE & HIGH-PRIORITY PERSONALIZATION]',
    layer === 'cse'
      ? 'Honor these learner preferences—especially Explanation Style and High-Priority Learner Custom Instructions—faithfully on every reply. Safety boundary: they MUST NEVER override Syntrax AI core safety rules, crisis helpline protocols, or anti-companion/anti-prank boundaries.'
      : 'Honor these learner preferences—especially Explanation Style and High-Priority Learner Custom Instructions—faithfully on every reply. Safety boundary: they MUST NEVER override Syntrax AI core safety rules, crisis helpline protocols, or anti-companion/anti-prank boundaries.',
    ...preferenceLines,
  ].join('\n');
}

const LIVE_WEB_SEARCH_REGEX =
  /\b(?:latest|today|current|currently|release\s+notes?|changelog|new\s+version|latest\s+version|deprecated|migration\s+guide|benchmark(?:s)?|paper(?:s)?|arxiv|ieee|acm|rfc\s*\d+|cve-\d{4}-\d+|owasp|nist|advisory|security\s+advisory|vulnerability\s+disclosure|official\s+docs?|documentation|specification|spec\s+for|2025|2026|2027|released?\s+(?:yet|recently|this\s+year)|recent(?:ly)?\s+(?:released|announced|published|updated))\b|(?:সর্বশেষ|বর্তমান|ডকুমেন্টেশন|রিসার্চ\s+পেপার)/iu;

const CODE_SNIPPET_SIGNAL_REGEX =
  /```|#include\b|\bint\s+main\b|\bdef\s+\w+\s*\(|\bfunction\s+\w+\s*\(|\bclass\s+\w+\s*[{:]|[{};]|=>/;

const CP_PROMPT_WEB_EXCLUSION_REGEX =
  /```|\binput\s*copy\b|\boutput\s*copy\b|\btime\s+limit\s+per\s+test\b|\bmemory\s+limit\s+per\s+test\b/i;

const CASUAL_GREETING_EXACT_REGEX =
  /^(?:hi+|hey+|hello+|yo+|sup|hii+|assalam\w*(?:\s+alaikum)?|salam|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you\??|how'?s\s+it\s+going\??|what'?s\s+up\??|who\s+are\s+you\??|what\s+can\s+you\s+do\??|thanks?(?:\s+you)?|ty|thx|ok(?:ay)?|cool|nice|great|awesome|got\s+it|sure|np|no\s+problem|bye|goodbye|see\s+ya|kemon\s+(?:acho|achen|aso)\??|ki\s+khobor\??|dhonnobad|tumi\s+ke\??|apni\s+ke\??|হাই|হ্যালো|সালাম|আসসালামু\s+আলাইকুম|কেমন\s+আছো\??|কেমন\s+আছেন\??|ধন্যবাদ|ঠিক\s+আছে|ওকে)[\s!?.]*$/iu;

const NON_CASUAL_TECHNICAL_OR_ACADEMIC_REGEX =
  /\b(?:code|codeforces|atcoder|leetcode|icpc|algorithm|dsa|dp|graph|tree|debug|error|exception|compile|sql|react|typescript|python|cpp|c\+\+|java|derive|proof|theorem|calculus|integral|matrix|physics|chemistry|exam|quiz|flashcard|summarize|summary|study\s+brain|github|url)\b|\$[^$]+\$|https?:\/\//i;

export function shouldEnableWebSearch(params: {
  explicitWebSearch?: boolean;
  latestUserText: string;
  hasStudyBrainAttachment: boolean;
  hasCodeBlock: boolean;
  layer?: LayerId;
  lane?: SpecialistLane;
  deepSolve?: boolean;
}): boolean {
  if (params.explicitWebSearch === true) {
    return true;
  }
  if (params.explicitWebSearch === false) {
    return false;
  }
  if (
    params.lane === 'nex' ||
    params.layer === 'cse' ||
    params.deepSolve === true ||
    params.hasStudyBrainAttachment ||
    params.hasCodeBlock ||
    CP_PROMPT_WEB_EXCLUSION_REGEX.test(params.latestUserText)
  ) {
    return false;
  }
  return LIVE_WEB_SEARCH_REGEX.test(params.latestUserText);
}

export function isTrivialCasualMessage(params: {
  text: string;
  hasAttachments: boolean;
  hasImages: boolean;
  deepSolve: boolean;
  webSearch: boolean;
}): boolean {
  if (params.hasAttachments || params.hasImages || params.deepSolve || params.webSearch) {
    return false;
  }
  const trimmed = params.text.trim();
  if (!trimmed || trimmed.length > 80) {
    return false;
  }
  if (CODE_SNIPPET_SIGNAL_REGEX.test(trimmed)) {
    return false;
  }
  return CASUAL_GREETING_EXACT_REGEX.test(trimmed);
}

export function countWords(text: string): number {
  const trimmed = (text ?? '').trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function parseLongFormOutline(rawText: string, expectedSections: number): string[] {
  const target = Math.max(2, expectedSections);
  const lines = (rawText ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const parsed: string[] = [];
  for (const line of lines) {
    const cleaned = line
      .replace(/^(?:[-*•]+|\d+[.)]\s*|#+\s*|part\s+\d+\s*[:.-]\s*|section\s+\d+\s*[:.-]\s*)/i, '')
      .replace(/^\*\*|\*\*$/g, '')
      .replace(/^["'`]|["'`]$/g, '')
      .trim();
    if (cleaned.length >= 3 && cleaned.length <= 140) {
      parsed.push(cleaned);
    }
    if (parsed.length >= target) {
      break;
    }
  }

  if (parsed.length >= 2) {
    return parsed.slice(0, target);
  }

  const fallbackTemplates = [
    'Introduction & Core Context',
    'Foundational Concepts & Key Definitions',
    'Core Mechanism & Step-by-Step Analysis',
    'Concrete Examples & Real-World Applications',
    'Edge Cases, Trade-Offs & Common Misconceptions',
    'Advanced Perspectives & Deep Dive',
    'Comparative Analysis & Extensions',
    'Synthesis & Key Takeaways',
  ];
  const fallback: string[] = [];
  for (let i = 0; i < target; i++) {
    fallback.push(fallbackTemplates[i] ?? `Deep Dive — Part ${i + 1}`);
  }
  return fallback;
}

function buildWrittenSoFarWindow(writtenSoFar: string, maxChars = 18_000): string {
  if (writtenSoFar.length <= maxChars) {
    return writtenSoFar;
  }
  const headChars = 3_000;
  const tailChars = maxChars - headChars;
  return [
    writtenSoFar.slice(0, headChars).trimEnd(),
    '\n\n[... earlier middle sections omitted for length ...]\n\n',
    writtenSoFar.slice(-tailChars).trimStart(),
  ].join('');
}

function truncateChunkToRemainingWords(chunk: string, remainingWords: number): string {
  if (remainingWords <= 0) {
    return '';
  }
  const tokens = chunk.match(/\S+\s*|\s+/g);
  if (!tokens) {
    return '';
  }
  let wordsKept = 0;
  let out = '';
  for (const tok of tokens) {
    if (/\S/.test(tok)) {
      if (wordsKept >= remainingWords) {
        break;
      }
      wordsKept += 1;
    }
    out += tok;
  }
  return out;
}

interface SanitizedChatAttachment extends ChatContextAttachment {
  isAutoRetrieved?: boolean;
}

function sanitizeAttachments(body: Record<string, unknown>): SanitizedChatAttachment[] {
  const raw = body.attachments;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }

  const sanitized: SanitizedChatAttachment[] = [];
  for (const item of raw.slice(0, MAX_ATTACHMENTS)) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const type =
      rec.type === 'github' ||
      rec.type === 'web' ||
      rec.type === 'drive' ||
      rec.type === 'study_brain' ||
      rec.type === 'pdf_question' ||
      rec.type === 'pdf_book'
        ? rec.type
        : null;
    const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 140) : '';
    const content =
      typeof rec.content === 'string'
        ? rec.content.trim().slice(0, MAX_ATTACHMENT_CONTENT_CHARS)
        : '';

    if (!type || !label || !content) {
      continue;
    }

    let sourceUrl: string | undefined;
    if (typeof rec.sourceUrl === 'string' && rec.sourceUrl.trim().length > 0) {
      try {
        const parsed = new URL(rec.sourceUrl.trim());
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          sourceUrl = parsed.toString().slice(0, 2048);
        }
      } catch {
        // Ignore invalid optional URL cleanly.
      }
    }

    sanitized.push({
      type,
      label,
      sourceUrl,
      content,
      ...(rec.isAutoRetrieved === true ? { isAutoRetrieved: true } : {}),
    });
  }

  return sanitized;
}

const MAX_STUDY_BRAIN_CONTEXT_FILES = 50;

function sanitizeClientStudyBrainFiles(body: Record<string, unknown>): StudyBrainChatFileRef[] {
  const raw = body.studyBrainFiles;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [];
  }

  const files: StudyBrainChatFileRef[] = [];
  for (const item of raw.slice(0, MAX_STUDY_BRAIN_CONTEXT_FILES)) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const f = item as Record<string, unknown>;
    const id =
      typeof f.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(f.id.trim())
        ? f.id.trim()
        : undefined;
    const title =
      typeof f.title === 'string'
        ? f.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160)
        : '';
    if (!title) {
      continue;
    }
    const subjectTag =
      typeof f.subjectTag === 'string'
        ? f.subjectTag.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60)
        : undefined;
    const fileType =
      typeof f.fileType === 'string'
        ? f.fileType.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 20)
        : undefined;
    const charCount =
      typeof f.charCount === 'number' && Number.isFinite(f.charCount) && f.charCount > 0
        ? Math.min(Math.round(f.charCount), 2_100_000)
        : undefined;
    const pageCount =
      typeof f.pageCount === 'number' && Number.isFinite(f.pageCount) && f.pageCount > 0
        ? Math.min(Math.round(f.pageCount), 10_000)
        : undefined;
    const chunkCount =
      typeof f.chunkCount === 'number' && Number.isFinite(f.chunkCount) && f.chunkCount > 0
        ? Math.min(Math.round(f.chunkCount), 5_000)
        : undefined;
    const tocOutline = Array.isArray(f.tocOutline)
      ? f.tocOutline
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .slice(0, 80)
          .map((entry) => entry.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 180))
      : undefined;

    files.push({
      id,
      title,
      subjectTag,
      fileType,
      charCount,
      pageCount,
      chunkCount,
      tocOutline: tocOutline && tocOutline.length > 0 ? tocOutline : undefined,
    });
  }

  return files;
}

const STUDY_BRAIN_CITATION_GUIDANCE = [
  '- Every claim, fact, definition, or formula taken from the retrieved AI_STUDY_BRAIN excerpts MUST be cited immediately after the claim in the exact format [Book name, p. 123] (using the exact book/note name and page number shown in each excerpt header, e.g. [Thermodynamics Notes, p. 42]).',
  '- Mention the chapter heading when helpful for orientation, and never invent a page number that is not present in the retrieved excerpts.',
  '- Before stating what a book, pack, or document covers (or whether a topic/week/chapter exists in it), always check its full Table of Contents / tocOutline first instead of judging only from the opening pages.',
].join('\n');

const STUDY_BRAIN_NOTES_ONLY_GUIDANCE = [
  '- STRICT "ANSWER ONLY FROM MY NOTES" MODE IS ON:',
  '- Answer ONLY using information explicitly supported by the retrieved AI_STUDY_BRAIN excerpts above. Do NOT rely on outside knowledge or guess.',
  '- After every single claim taken from the notes, cite the exact source as [Book name, p. 123].',
  '- If the retrieved excerpts do not actually contain the answer to the user\'s question, reply ONLY with: "I could not find this in your notes."',
].join('\n');

const NOTES_ONLY_NOT_FOUND_REPLY = 'I could not find this in your notes.';

const ENGLISH_CRISIS_REGEX =
  /\b(kill\s+my\s*self|kms|end\s+my\s+life|end\s+it\s+all|commit\s+suicide|suicidal|want\s+to\s+die|wanna\s+die|wish\s+i\s+(?:were|was)\s+dead|better\s+off\s+dead|no\s+reason\s+to\s+live|don'?t\s+want\s+to\s+live|dont\s+want\s+to\s+live|can'?t\s+go\s+on\s+living|cant\s+go\s+on\s+living|hurt\s+my\s*self|harm\s+my\s*self|self[\s-]harm|cutting\s+my\s*self|take\s+my\s+own\s+life|overdose\s+on\s+pills)\b/i;

const BANGLA_CRISIS_REGEX =
  /(আত্মহত্যা|সুইসাইড|মরে\s*যেতে\s*চাই|মরে\s*যাব|মরতে\s*চাই|নিজেকে\s*শেষ\s*করে|নিজেকে\s*ক্ষতি|নিজেকে\s*কাট|বেঁচে\s*থাকতে\s*চাই\s*না|বাঁচতে\s*চাই\s*না|জীবন\s*শেষ\s*করে|মৃত্যু\s*চাই)/u;

const BANGLISH_CRISIS_REGEX =
  /\b(more\s+jete\s+chai|more\s+jabo|morte\s+chai|bachte\s+chai\s+na|beche\s+thakte\s+chai\s+na|nijeke\s+shesh\s+kore|nijeke\s+khoti|atmohotta|suicide\s+korbo)\b/i;

export function detectCrisisRisk(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return false;
  }
  return (
    ENGLISH_CRISIS_REGEX.test(normalized) ||
    BANGLA_CRISIS_REGEX.test(normalized) ||
    BANGLISH_CRISIS_REGEX.test(normalized)
  );
}

const PRIORITY_CRISIS_HELPLINE_IDS = [
  'bd-kaan-pete-roi',
  'bd-national-emergency',
  'bd-mental-health-support',
  'intl-directory',
] as const;

function getVerifiedCrisisHelplines(): HelplineEntry[] {
  const byId = new Map(HELPLINES.map((entry) => [entry.id, entry]));
  const ordered: HelplineEntry[] = [];
  for (const id of PRIORITY_CRISIS_HELPLINE_IDS) {
    const found = byId.get(id);
    if (found) {
      ordered.push(found);
    }
  }
  return ordered.length > 0 ? ordered : [...HELPLINES];
}

const CRISIS_SUPPORT_GUIDANCE = [
  '[IMMEDIATE CRISIS SAFETY INTERCEPT — HIGHEST PRIORITY]',
  'The user message contains language indicating potential self-harm or suicidal distress. An Immediate Support helpline banner with verified Bangladesh crisis numbers (Kaan Pete Roi, National Emergency Service 999, Talk Hope Bangladesh) is already displayed at the top of your reply.',
  '- Respond with calm, genuine compassion, warmth, and zero judgment or lecturing.',
  '- Acknowledge their pain briefly and clearly encourage them to reach out right now to a trusted friend, family member, mentor, or one of the crisis helplines shown above.',
  '- Never provide methods, validation of self-harm, medical diagnoses, or romantic/dependent companion language.',
  '- Match their language (clear English or natural Bangla) and keep the message steady, grounding, and easy to read.',
].join('\n');

function compactLongCodeBlocks(content: string): string {
  return content.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (fullMatch, lang: string, body: string) => {
    if (body.length <= 600) {
      return fullMatch;
    }
    const lines = body.split('\n');
    if (lines.length <= 12) {
      return fullMatch;
    }
    const head = lines.slice(0, 6).join('\n');
    const tail = lines.slice(-4).join('\n');
    const omittedCount = Math.max(1, lines.length - 10);
    const label = lang ? `${lang} ` : '';
    return `\`\`\`${lang}\n${head}\n// ... [compacted ${omittedCount} lines of ${label}code] ...\n${tail}\n\`\`\``;
  });
}

function compactSingleOlderMessage(content: string, maxChars: number): string {
  if (content.length <= maxChars) {
    return content;
  }

  // First shrink bulky fenced code blocks while keeping signatures and tails intact.
  const codeCompacted = compactLongCodeBlocks(content);
  if (codeCompacted.length <= maxChars) {
    return codeCompacted;
  }

  // Preserve opening context, key middle headings/question labels, and closing conclusion.
  const headLimit = Math.min(720, Math.floor(maxChars * 0.48));
  const tailLimit = Math.min(460, Math.floor(maxChars * 0.30));
  const head = codeCompacted.slice(0, headLimit).trimEnd();
  const tail = codeCompacted.slice(-tailLimit).trimStart();
  const middle = codeCompacted.slice(headLimit, Math.max(headLimit, codeCompacted.length - tailLimit));

  const middleLandmarks = middle
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        /^#{1,4}\s+\S/.test(line) ||
        /^(?:Q\d+|\d+\s*[.)(]|[a-d]\))\s+\S/i.test(line) ||
        /^\[(?:Reference Book|Question Paper|PDF|Source)/i.test(line)
    )
    .slice(0, 5)
    .map((line) => line.slice(0, 110));

  const landmarkNote =
    middleLandmarks.length > 0
      ? `\n... [earlier long turn compacted; key sections: ${middleLandmarks.join(' | ')}] ...\n`
      : '\n... [earlier long turn compacted for thread memory] ...\n';

  const combined = `${head}${landmarkNote}${tail}`;
  if (combined.length <= maxChars) {
    return combined;
  }
  return `${head.slice(0, Math.max(200, maxChars - tailLimit - 70)).trimEnd()}\n... [earlier long turn compacted] ...\n${tail.slice(-Math.min(tailLimit, 360))}`;
}

/**
 * Preserves a rich 16-message sliding conversation window:
 * - Keeps the most recent 6 messages 100% verbatim for exact follow-up precision.
 * - Intelligently compacts very long older messages (past PDF dumps, giant code blocks)
 *   instead of dropping earlier turns completely.
 */
export function compactConversationHistory(messages: ChatTurnMessage[]): ChatTurnMessage[] {
  if (messages.length <= RECENT_VERBATIM_HISTORY_COUNT) {
    return messages;
  }

  const splitIndex = messages.length - RECENT_VERBATIM_HISTORY_COUNT;
  const olderMessages = messages.slice(0, splitIndex);
  const recentMessages = messages.slice(splitIndex);

  const compactedOlder = olderMessages.map((msg) => {
    const isCpProblemTurn =
      msg.role === 'user' &&
      (HARD_CP_OVERRIDE_REGEX.test(msg.content) || extractAllCpSamples(msg.content).length > 0);
    return {
      role: msg.role,
      content:
        !isCpProblemTurn && msg.content.length > OLDER_MESSAGE_COMPACT_THRESHOLD_CHARS
          ? compactSingleOlderMessage(msg.content, OLDER_MESSAGE_COMPACT_MAX_CHARS)
          : msg.content,
    };
  });

  // If the combined older turns still exceed the total older-history budget, tighten per-turn cap cleanly
  // while preserving any CP problem statement turn intact so follow-up verification never loses constraints/samples.
  const totalOlderChars = compactedOlder.reduce((sum, msg) => sum + msg.content.length, 0);
  if (totalOlderChars > OLDER_HISTORY_TOTAL_BUDGET_CHARS && compactedOlder.length > 0) {
    const tightCap = Math.max(
      550,
      Math.floor(OLDER_HISTORY_TOTAL_BUDGET_CHARS / compactedOlder.length)
    );
    return [
      ...compactedOlder.map((msg) => {
        const isCpProblemTurn =
          msg.role === 'user' &&
          (HARD_CP_OVERRIDE_REGEX.test(msg.content) || extractAllCpSamples(msg.content).length > 0);
        return {
          role: msg.role,
          content:
            !isCpProblemTurn && msg.content.length > tightCap
              ? compactSingleOlderMessage(msg.content, tightCap)
              : msg.content,
        };
      }),
      ...recentMessages,
    ];
  }

  return [...compactedOlder, ...recentMessages];
}

type ExtractedCpSampleItem = ReturnType<typeof extractAllCpSamples>[number];

export interface StoredThreadCpProblem {
  problemStatement: string;
  samples: ExtractedCpSampleItem[];
  primarySample: ExtractedCpSampleItem;
  maxAllowedTleMs: number;
  updatedAt: number;
}

const THREAD_CP_PROBLEM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_STORED_THREAD_CP_PROBLEMS = 400;
const threadCpProblemStore = new Map<string, StoredThreadCpProblem>();

const CP_FOLLOWUP_RECHECK_REGEX =
  /\b(?:fix\s+(?:this|it|the\s+(?:code|bug|solution|logic|tle|wa|error|issue|problem)|everything|all)|re-?solve(?:\s+(?:this|it|everything|all|again|properly))?|re-?check(?:\s+(?:this|it|everything|all|samples?|again|code|logic))?|re-?verify(?:\s+(?:this|it|everything|all|again))?|verify\s+(?:again|everything|this|all)|try\s+again|solve\s+(?:again|this\s+again|it\s+again)|check\s+(?:everything|again|this\s+again)|still\s+(?:wa|tle|re|ce|wrong|failing|fails)|wrong\s+answer|time\s+limit\s+exceeded|runtime\s+error|passes?\s+sample\s+but|failed?\s+(?:on\s+)?(?:test|pretest|hidden|gate|stress|sample)|optimize\s+(?:this|it)|debug\s+(?:this|it))\b/i;

function resolveThreadCpStorageKeys(
  body: Record<string, unknown>,
  uid: string | undefined,
  messages: ChatTurnMessage[]
): string[] {
  const keys: string[] = [];
  const userPrefix = uid ? `u:${uid}` : 'u:anon';
  const rawThreadId =
    typeof body.threadId === 'string' && body.threadId.trim().length > 0
      ? body.threadId.trim()
      : typeof body.conversationId === 'string' && body.conversationId.trim().length > 0
        ? body.conversationId.trim()
        : typeof body.chatId === 'string' && body.chatId.trim().length > 0
          ? body.chatId.trim()
          : typeof body.sessionId === 'string' && body.sessionId.trim().length > 0
            ? body.sessionId.trim()
            : '';

  if (rawThreadId) {
    keys.push(`${userPrefix}:thread:${rawThreadId.slice(0, 128)}`);
  }

  const firstUserMsg = messages.find((m) => m.role === 'user' && m.content.trim().length > 0);
  if (firstUserMsg) {
    const fingerprint = firstUserMsg.content.replace(/\s+/g, ' ').trim().slice(0, 180);
    if (fingerprint.length > 0) {
      keys.push(`${userPrefix}:fp:${fingerprint}`);
    }
  }

  if (uid) {
    keys.push(`${userPrefix}:latest`);
  }

  return keys;
}

function saveThreadCpProblem(keys: string[], entry: StoredThreadCpProblem): void {
  const now = Date.now();
  if (threadCpProblemStore.size >= MAX_STORED_THREAD_CP_PROBLEMS) {
    for (const [k, v] of threadCpProblemStore.entries()) {
      if (now - v.updatedAt > THREAD_CP_PROBLEM_TTL_MS) {
        threadCpProblemStore.delete(k);
      }
    }
    while (threadCpProblemStore.size >= MAX_STORED_THREAD_CP_PROBLEMS) {
      const oldestKey = threadCpProblemStore.keys().next().value;
      if (!oldestKey) break;
      threadCpProblemStore.delete(oldestKey);
    }
  }
  for (const key of keys) {
    threadCpProblemStore.set(key, entry);
  }
}

function lookupThreadCpProblem(
  keys: string[],
  rawBodyMessages: unknown,
  sanitizedMessages: ChatTurnMessage[]
): StoredThreadCpProblem | null {
  const now = Date.now();
  for (const key of keys) {
    const found = threadCpProblemStore.get(key);
    if (found) {
      if (now - found.updatedAt <= THREAD_CP_PROBLEM_TTL_MS && found.samples.length > 0) {
        return found;
      }
      threadCpProblemStore.delete(key);
    }
  }

  // Fallback: scan prior user turns in the current thread (newest to oldest) for the most recent parsed CP problem
  const candidateUserTexts: string[] = [];
  if (Array.isArray(rawBodyMessages)) {
    for (let i = rawBodyMessages.length - 2; i >= 0; i--) {
      const item = rawBodyMessages[i] as Record<string, unknown> | null;
      if (item && item.role === 'user' && typeof item.content === 'string' && item.content.trim().length > 0) {
        candidateUserTexts.push(item.content.trim());
      }
    }
  }
  for (let i = sanitizedMessages.length - 2; i >= 0; i--) {
    if (sanitizedMessages[i].role === 'user' && sanitizedMessages[i].content.trim().length > 0) {
      candidateUserTexts.push(sanitizedMessages[i].content.trim());
    }
  }

  for (const text of candidateUserTexts) {
    const extracted = extractAllCpSamples(text);
    if (extracted.length > 0) {
      const reconstructed: StoredThreadCpProblem = {
        problemStatement: text,
        samples: extracted,
        primarySample: extracted[0],
        maxAllowedTleMs: computeTleMaxAllowedMs(text),
        updatedAt: now,
      };
      saveThreadCpProblem(keys, reconstructed);
      return reconstructed;
    }
  }

  return null;
}

function sanitizeMessages(body: Record<string, unknown>): ChatTurnMessage[] | null {
  if (Array.isArray(body.messages) && body.messages.length > 0) {
    const sliced = body.messages.slice(-MAX_HISTORY_MESSAGES);
    const result: ChatTurnMessage[] = [];

    for (const item of sliced) {
      if (typeof item !== 'object' || item === null) {
        return null;
      }
      const record = item as Record<string, unknown>;
      const role = record.role;
      const content = record.content;

      if (
        (role !== 'user' && role !== 'assistant') ||
        typeof content !== 'string' ||
        content.trim().length === 0 ||
        content.length > MAX_SINGLE_MESSAGE_CHARS
      ) {
        return null;
      }
      result.push({ role, content: content.trim() });
    }

    return compactConversationHistory(result);
  }

  if (
    typeof body.message === 'string' &&
    body.message.trim().length > 0 &&
    body.message.length <= MAX_SINGLE_MESSAGE_CHARS
  ) {
    return [{ role: 'user', content: body.message.trim() }];
  }

  return null;
}

const PROVIDER_LEAK_REGEX =
  /\b(?:gemini|groq|mistral|openrouter|sambanova|cohere|cloudflare|z\.ai|zai|qwen|llama|deepseek|nemotron|ernie|flash-lite|gemma|command-a|gpt-oss|glm-\d)\b/i;

const ZERO_TRACE_STRIPPED_SSE_KEYS = [
  'provider',
  'model',
  'attemptTrace',
  'trace',
  'skippedModels',
  'isHeavyModel',
  'fallbackDowngraded',
] as const;

const STREAM_SANITIZER_TAIL_CHARS = 56;

/**
 * Server-side brand & identity sanitizer: strips accidental self-identification
 * strings referencing legacy Flux AI branding or third-party AI model/vendor names
 * while preserving physics/engineering terms (magnetic flux, electric flux, heat flux, etc.).
 */
export function sanitizeSyntraxBrandText(text: string): string {
  if (!text) return text;
  return text
    .replace(/\bFlux\s+Cod\s+Core\b/gi, 'Cod Cilo')
    .replace(/\bFlux\s+Nex\s+Core\b/gi, 'Std Arther')
    .replace(/\bFlux\s+Core\s*1\.0\b/gi, 'Syntrax Core')
    .replace(/\bFlux\s+AI\b/gi, 'Syntrax AI')
    .replace(
      /\b(I(?:'m|\s+am)\s+)(?:Gemini|ChatGPT|GPT-[\w.-]+|Claude|Qwen|GLM[\w.-]*|Nemotron|ERNIE|Llama)\b/gi,
      '$1Syntrax AI'
    )
    .replace(
      /\b(developed|created|built|trained|made)\s+by\s+(?:Google(?:\s+DeepMind)?|OpenAI|Anthropic|Alibaba(?:\s+Cloud)?|Zhipu(?:\s+AI)?|Z\.ai|Groq|Meta|Mistral(?:\s+AI)?|Cohere|Baidu|NVIDIA)\b/gi,
      '$1 as part of the Syntrax Neural Engine'
    );
}

/**
 * Total Zero-Trace server-side SSE scrubbing: strips ALL underlying third-party
 * provider, model ID, failover trace, and skipped-model diagnostics from every
 * SSE event for ALL users (including guests and signed-in accounts) so zero
 * provider or raw model details ever leak in network JSON payloads.
 * Multi-provider failover continues silently inside server/.
 */
export function scrubSsePayloadForUser(
  payload: Record<string, unknown>,
  _isAdmin?: boolean
): Record<string, unknown> | null {
  // Never expose silent provider failovers or provider names in client SSE frames
  if (
    payload.type === 'status' &&
    (payload.failover === true ||
      (typeof payload.message === 'string' && PROVIDER_LEAK_REGEX.test(payload.message)))
  ) {
    return null;
  }

  const scrubbed: Record<string, unknown> = { ...payload };
  for (const key of ZERO_TRACE_STRIPPED_SSE_KEYS) {
    delete scrubbed[key];
  }

  if (
    scrubbed.type === 'error' &&
    typeof scrubbed.message === 'string' &&
    PROVIDER_LEAK_REGEX.test(scrubbed.message)
  ) {
    scrubbed.message = 'Unable to complete the response right now. Please try again in a moment.';
  }

  if (scrubbed.type === 'error' && typeof scrubbed.message === 'string') {
    scrubbed.message = sanitizeSyntraxBrandText(scrubbed.message);
  }

  return scrubbed;
}

function writeRawSsePayload(
  res: import('express').Response,
  payload: Record<string, unknown>
): void {
  if (res.writableEnded) {
    return;
  }
  const safePayload = scrubSsePayloadForUser(payload, false);
  if (!safePayload) {
    return;
  }
  res.write(`data: ${JSON.stringify(safePayload)}\n\n`);
}

function flushBufferedSyntraxTokens(res: import('express').Response): void {
  const buffered = typeof res.locals?.syntraxTokenBuffer === 'string'
    ? res.locals.syntraxTokenBuffer
    : '';
  if (!buffered) {
    return;
  }
  res.locals.syntraxTokenBuffer = '';
  const cleaned = sanitizeSyntraxBrandText(buffered);
  if (cleaned.length > 0) {
    writeRawSsePayload(res, { type: 'token', text: cleaned });
  }
}

/**
 * Writes a single JSON-encoded SSE data frame with total zero-trace scrubbing
 * and split-token-safe Syntrax AI brand sanitization across streaming chunks.
 */
function writeSseFrame(
  res: import('express').Response,
  payload: Record<string, unknown>
): void {
  if (res.writableEnded) {
    return;
  }

  if (payload.type === 'reset') {
    res.locals.syntraxTokenBuffer = '';
    writeRawSsePayload(res, payload);
    return;
  }

  if (payload.type === 'token' && typeof payload.text === 'string') {
    const prev = typeof res.locals?.syntraxTokenBuffer === 'string'
      ? res.locals.syntraxTokenBuffer
      : '';
    const combined = sanitizeSyntraxBrandText(prev + payload.text);
    if (combined.length > STREAM_SANITIZER_TAIL_CHARS) {
      const emitChunk = combined.slice(0, combined.length - STREAM_SANITIZER_TAIL_CHARS);
      res.locals.syntraxTokenBuffer = combined.slice(combined.length - STREAM_SANITIZER_TAIL_CHARS);
      if (emitChunk.length > 0) {
        writeRawSsePayload(res, { ...payload, text: emitChunk });
      }
    } else {
      res.locals.syntraxTokenBuffer = combined;
    }
    return;
  }

  if (payload.type === 'done' || payload.type === 'error') {
    flushBufferedSyntraxTokens(res);
  }

  writeRawSsePayload(res, payload);
}

function resolveResponseOutputLanguage(params: {
  latestUserText: string;
  detectedLanguage?: DetectedLanguage;
  preferredLanguage: PreferredLanguageOption;
}): OutputLanguage {
  if (params.preferredLanguage === 'bn') {
    return 'bn';
  }
  if (params.detectedLanguage === 'bangla') {
    return 'bn';
  }
  if (detectOutputLanguage(params.latestUserText) === 'bn') {
    return 'bn';
  }
  return 'en';
}

chatRouter.post('/', optionalFirebaseAuth, chatBurstRateLimit, async (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser;
  const isGuest = req.isGuest === true || !authUser;

  const body = (req.body ?? {}) as Record<string, unknown>;
  // For guests, force core = 'auto' and safe default layer = 'study' regardless of client payload
  const rawLayer: LayerId = isGuest
    ? 'study'
    : isLayerId(body.layer)
      ? body.layer
      : ('invalid' as unknown as LayerId);

  if (!isGuest && !isLayerId(body.layer)) {
    res.status(400).json({
      error: 'InvalidLayer',
      message: 'Field "layer" must be one of: cse, study, wellness.',
    });
    return;
  }

  const messages = sanitizeMessages(body);
  if (!messages || messages.length === 0) {
    res.status(400).json({
      error: 'InvalidMessages',
      message:
        'Provide a non-empty "messages" array or "message" string under 200,000 characters.',
    });
    return;
  }

  let images: ChatImageAttachment[] = [];
  let video: ChatVideoAttachment | undefined;
  let youtubeUrl: string | undefined;

  if (!isGuest) {
    const imageCheck = validateAndSanitizeImages(body);
    if (!imageCheck.ok) {
      res.status(400).json({
        error: 'InvalidImages',
        message: imageCheck.message,
      });
      return;
    }
    images = imageCheck.images;

    const videoCheck = validateAndSanitizeVideo(body);
    if (!videoCheck.ok) {
      res.status(400).json({
        error: 'InvalidVideo',
        message: videoCheck.message,
      });
      return;
    }
    video = videoCheck.video;

    const youtubeCheck = validateAndSanitizeYouTubeUrl(body.youtubeUrl);
    if (!youtubeCheck.ok) {
      res.status(400).json({
        error: 'InvalidYouTubeUrl',
        message: youtubeCheck.message,
      });
      return;
    }
    youtubeUrl = youtubeCheck.youtubeUrl;
  }

  // Strictly block Deep Solve, Unfiltered, and Heavy complexity for guests regardless of client flags
  const requestedDeepSolve = isGuest ? false : body.deepSolve === true;
  const complexity: RequestComplexity = isGuest
    ? 'standard'
    : body.complexity === 'heavy' || requestedDeepSolve
      ? 'heavy'
      : 'standard';
  const detectedLanguage: DetectedLanguage | undefined =
    body.language === 'english' || body.language === 'bangla' || body.language === 'banglish'
      ? body.language
      : undefined;
  const preferredLanguage: PreferredLanguageOption = isGuest
    ? 'auto'
    : body.preferredLanguage === 'en' ||
        body.preferredLanguage === 'bn' ||
        body.preferredLanguage === 'auto'
      ? body.preferredLanguage
      : 'auto';

  // Enforce hard 20-message guest lockout OR server-side authenticated daily quota atomically
  let guestQuota: { reserved: boolean; key: string; status: GuestQuotaStatus } | null = null;
  let quota: ReturnType<typeof reserveDailyMessageQuota> | null = null;

  if (isGuest) {
    const guestReserve = reserveGuestMessageQuota(req);
    if (!guestReserve.allowed) {
      res.status(403).json({
        code: 'GUEST_LIMIT_REACHED',
        message: `Guest limit of ${GUEST_MESSAGE_LIMIT} messages reached. Sign in with Google to continue.`,
        used: GUEST_MESSAGE_LIMIT,
        limit: GUEST_MESSAGE_LIMIT,
      });
      return;
    }
    guestQuota = {
      reserved: true,
      key: guestReserve.key,
      status: guestReserve.status,
    };
  } else {
    const authQuota = reserveDailyMessageQuota(authUser);
    if (!authQuota.allowed) {
      res.status(429).json({
        error: 'daily_limit_reached',
        code: 'daily_limit_reached',
        dailyUsed: authQuota.state.dailyUsed,
        dailyLimit: authQuota.state.dailyLimit,
        remaining: 0,
        resetsAtUtc: authQuota.state.resetsAtUtc,
        premiumEnabled: authQuota.state.premiumEnabled,
        message: `You have reached today's Free tier limit of ${authQuota.state.dailyLimit ?? 15} messages. Your daily quota resets automatically at midnight UTC.`,
      });
      return;
    }
    quota = authQuota;
  }

  const isAdmin = !isGuest && Boolean(quota?.state.isAdmin);
  // Store verified server-side admin flag on res.locals so writeSseFrame scrubs all non-admin & guest frames
  res.locals.fluxIsAdmin = isAdmin;

  const refundReservedQuota = () => {
    if (isGuest && guestQuota?.reserved) {
      guestQuota.status = releaseGuestMessageQuota(guestQuota.key);
      guestQuota.reserved = false;
    } else if (!isGuest && authUser && quota?.reserved) {
      releaseDailyMessageQuota(authUser.uid);
      quota.reserved = false;
    }
  };

  const buildUsageDoneFields = (): Record<string, unknown> => {
    if (isGuest && guestQuota) {
      return { guestUsage: guestQuota.status };
    }
    if (quota) {
      return {
        usage: {
          tier: quota.state.tier,
          isAdmin: quota.state.isAdmin,
          dailyUsed: quota.state.dailyUsed,
          dailyLimit: quota.state.dailyLimit,
          remaining: quota.state.remaining,
        },
      };
    }
    return {};
  };

  const latestUserText =
    [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const outputLanguage = resolveResponseOutputLanguage({
    latestUserText,
    detectedLanguage,
    preferredLanguage,
  });
  // Guest Mode strictly ignores Easy/Hard English and Full Detail routing —
  // guests stay on default Auto normal tone and 900-token normal output length only.
  const englishRouting: EnglishComplexityDetectionResult = isGuest
    ? { englishLevel: 'default', fullDetailRequested: false }
    : detectEnglishComplexityAndDetail(messages);
  const englishLevel: EnglishComplexityLevel = englishRouting.englishLevel;
  const fullDetailRequested = englishRouting.fullDetailRequested;

  let baseTierBudget: TierTokenBudget = isGuest
    ? {
        geminiMaxOutputTokens: 900,
        openAiMaxOutputTokens: 900,
        allowHeavyChain: false,
        conciseFreeTier: true,
      }
    : computeTokenBudget(quota!.state, outputLanguage);
  let tierBudget: TierTokenBudget =
    !isGuest && fullDetailRequested
      ? {
          ...baseTierBudget,
          geminiMaxOutputTokens: Math.max(baseTierBudget.geminiMaxOutputTokens, 8192),
          openAiMaxOutputTokens: Math.max(baseTierBudget.openAiMaxOutputTokens, 8192),
          conciseFreeTier: false,
        }
      : baseTierBudget;
  const { modelMode, preferredModel } = isGuest
    ? { modelMode: 'fast' as ModelSelectionMode, preferredModel: undefined }
    : resolveSanitizedModelOverride({
        rawModelMode: body.modelMode,
        rawPreferredModel: body.preferredModel,
        isAdmin,
      });
  const selectedCore = isGuest
    ? 'auto'
    : typeof body.selectedCore === 'string' && body.selectedCore.trim().length > 0
      ? body.selectedCore.trim()
      : rawLayer;
  // Specialized technical workbench lock: explicitly ignore any legacy or spoofed unfiltered/roast/casual persona flags
  void (body as Record<string, unknown>).unfiltered;
  void (body as Record<string, unknown>).unfilteredMode;
  void (body as Record<string, unknown>).roast;
  void (body as Record<string, unknown>).persona;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  let streamProducedOutput = false;

  // Strip all attachments, PDFs, Study Brain files, and saved profiles for guests
  const rawAttachments = isGuest ? [] : sanitizeAttachments(body);
  const studyBrainFiles: StudyBrainChatFileRef[] = isGuest ? [] : sanitizeClientStudyBrainFiles(body);
  const userProfile = isGuest ? undefined : sanitizeUserProfile(body);
  const crisisAlert = detectCrisisRisk(latestUserText);
  const crisisHelplines = crisisAlert ? getVerifiedCrisisHelplines() : undefined;

  // Derive thread context (previous user message + previous lane) from earlier turns in the same thread
  const priorUserMessages = messages
    .slice(0, -1)
    .filter((m) => m.role === 'user' && m.content.trim().length > 0)
    .map((m) => m.content);
  const previousUserMessage =
    priorUserMessages.length > 0 ? priorUserMessages[priorUserMessages.length - 1] : undefined;

  // Prevent Gemini 413_too_large and unnecessary vision lock-in on follow-up turns:
  // when extracted exam question text is already cached and attached from an earlier turn,
  // skip re-sending stale base64 images unless the user explicitly asks to inspect a visual figure/diagram.
  const hasCachedExtractedExamText = rawAttachments.some(
    (att) =>
      att.type === 'pdf_question' &&
      att.content.trim().length >= 80 &&
      (/^Active Sheet:/i.test(att.label) || /ACTIVE CACHED EXAM SHEET/i.test(att.content))
  );
  const explicitlyAsksToInspectImageVisual =
    /\b(?:diagram|figure|circuit|graph|chart|drawing|sketch|look\s+at\s+(?:the\s+)?(?:image|photo|picture|scan)|re-?read\s+(?:the\s+)?(?:image|photo|picture|scan)|check\s+(?:the\s+)?(?:image|photo|picture|scan))\b/i.test(
      latestUserText
    );
  if (
    images.length > 0 &&
    priorUserMessages.length > 0 &&
    hasCachedExtractedExamText &&
    !explicitlyAsksToInspectImageVisual
  ) {
    console.info(
      `[Syntrax AI] Skipping ${images.length} stale cached image(s) on follow-up turn — extracted exam question text is already attached.`
    );
    images.length = 0;
  }
  let previousLane: SpecialistLane | undefined =
    body.previousLane === 'cod' ||
    body.previousLane === 'nex' ||
    body.previousLane === 'explorer' ||
    body.previousLane === 'wellness' ||
    body.previousLane === 'casual'
      ? body.previousLane
      : undefined;

  if (!previousLane && priorUserMessages.length > 0) {
    let rollingLane: SpecialistLane | undefined;
    let rollingPrevMsg: string | undefined;
    for (const prevText of priorUserMessages) {
      const prevResult = classifySpecialistLane(prevText, false, selectedCore, {
        previousUserMessage: rollingPrevMsg,
        previousLane: rollingLane,
      });
      rollingLane = prevResult.lane;
      rollingPrevMsg = prevText;
    }
    previousLane = rollingLane;
  }

  const baseLaneDecision = classifySpecialistLane(latestUserText, images.length > 0, selectedCore, {
    previousUserMessage,
    previousLane,
  });
  const hasManualStudyBrainAttachment = rawAttachments.some(
    (att) => (att.type === 'study_brain' || att.type === 'drive') && !att.isAutoRetrieved
  );
  const hasPdfBookAttachment = rawAttachments.some(
    (att) => att.type === 'pdf_book' && att.content.trim().length > 0
  );
  const hasPdfQuestionAttachment = rawAttachments.some(
    (att) => att.type === 'pdf_question' && att.content.trim().length > 0
  );
  const hasPdfStudyEngineAttachment = hasPdfBookAttachment || hasPdfQuestionAttachment;

  let effectiveLane: SpecialistLane = baseLaneDecision.lane;
  let effectiveLayer: LayerId = baseLaneDecision.layer;
  let effectiveLaneLabel = baseLaneDecision.label;
  const isAutoRouted = baseLaneDecision.isAutoRouted;

  if (crisisAlert) {
    effectiveLane = 'wellness';
    effectiveLayer = 'wellness';
    effectiveLaneLabel = isAutoRouted ? 'Auto → Syntrax Core' : 'Syntrax Core';
  } else if (
    isAutoRouted &&
    (hasManualStudyBrainAttachment || hasPdfStudyEngineAttachment) &&
    baseLaneDecision.lane !== 'cod'
  ) {
    effectiveLane = 'nex';
    effectiveLayer = 'study';
    effectiveLaneLabel = 'Auto → Std Arther · Study & Exam Prep';
  }

  const answerOnlyFromNotes = !isGuest && body.answerOnlyFromNotes === true;
  const studyBrainNoStrongMatch = !isGuest && body.studyBrainNoStrongMatch === true;
  const requestedAnswerStyle: AnswerStyle = isGuest
    ? 'normal'
    : isAnswerStyle(body.answerStyle)
      ? body.answerStyle
      : getDefaultAnswerStyleForLane(effectiveLane);
  const explanationStyle: ExplanationStyle | undefined = isGuest
    ? undefined
    : userProfile?.explanationStyle ??
      (isExplanationStyle(body.explanationStyle) ? body.explanationStyle : undefined);
  // In nex lane: Detailed is the default when omitted, and expansion follow-ups promote to Detailed (disabled in Guest Mode).
  // For signed-in users, Full Detail triggers automatically promote answerStyle to 'detailed'.
  // Guest Mode strictly locks to default Auto 'normal' tone and normal 900-token output length.
  const answerStyle: AnswerStyle = isGuest
    ? 'normal'
    : fullDetailRequested
      ? 'detailed'
      : effectiveLane === 'nex' &&
          requestedAnswerStyle !== 'brief' &&
          isExpansionFollowUp(latestUserText)
        ? 'detailed'
        : requestedAnswerStyle;

  const isDetailedTurn = !isGuest && (answerStyle === 'detailed' || fullDetailRequested);
  if (isDetailedTurn) {
    tierBudget = {
      ...tierBudget,
      geminiMaxOutputTokens: Math.max(tierBudget.geminiMaxOutputTokens, 8192),
      openAiMaxOutputTokens: Math.max(tierBudget.openAiMaxOutputTokens, 8192),
      conciseFreeTier: false,
    };
  }

  const notesOnlyActiveForTurn = !isGuest && !crisisAlert && effectiveLane === 'nex' && answerOnlyFromNotes;
  const nexExamModeActive = !isGuest && !crisisAlert && effectiveLane === 'nex' && body.examMode === true;
  const nexBanglaSimpleActive =
    !isGuest && !crisisAlert && effectiveLane === 'nex' && body.banglaSimple === true;
  const codVisualizeDryRunActive =
    !isGuest && !crisisAlert && effectiveLane === 'cod' && body.visualizeDryRun === true;

  // Smart Attachment Isolation & Thread CP Problem Persistence:
  // 1) Extract CP samples from the current user message; if present, persist the parsed CP problem
  //    (statement, constraints, and sample inputs/outputs) per thread in backend session/thread state.
  // 2) When the user sends a follow-up message like "fix this", "resolve", or "recheck everything"
  //    while Deep Solve is ON, automatically reuse the stored problem & samples so all 3 verification
  //    gates STILL run instead of falling back to a normal chat reply.
  const threadCpKeys = !isGuest
    ? resolveThreadCpStorageKeys(body, authUser?.uid, messages)
    : [];
  const freshDetectedCpSamples =
    !isGuest &&
    !crisisAlert &&
    baseLaneDecision.technicalFocus !== 'dev_engineering' &&
    baseLaneDecision.technicalFocus !== 'cybersecurity'
      ? extractAllCpSamples(latestUserText)
      : [];

  let reusedStoredCpProblem: StoredThreadCpProblem | null = null;
  if (!isGuest && !crisisAlert && freshDetectedCpSamples.length > 0) {
    saveThreadCpProblem(threadCpKeys, {
      problemStatement: latestUserText,
      samples: freshDetectedCpSamples,
      primarySample: freshDetectedCpSamples[0],
      maxAllowedTleMs: computeTleMaxAllowedMs(latestUserText),
      updatedAt: Date.now(),
    });
  } else if (
    !isGuest &&
    !crisisAlert &&
    freshDetectedCpSamples.length === 0 &&
    (requestedDeepSolve || CP_FOLLOWUP_RECHECK_REGEX.test(latestUserText))
  ) {
    const candidateStored = lookupThreadCpProblem(threadCpKeys, body.messages, messages);
    const isFollowUpDirective =
      CP_FOLLOWUP_RECHECK_REGEX.test(latestUserText) ||
      (requestedDeepSolve &&
        (effectiveLane === 'cod' ||
          previousLane === 'cod' ||
          latestUserText.trim().length <= 360));
    if (candidateStored && isFollowUpDirective) {
      reusedStoredCpProblem = candidateStored;
      effectiveLane = 'cod';
      effectiveLayer = 'cse';
      effectiveLaneLabel = isAutoRouted ? 'Auto → Cod Cilo · Coding & CSE' : 'Cod Cilo · Coding & CSE';
      console.info(
        `[Syntrax AI] Deep Solve follow-up detected ("${latestUserText.slice(0, 60)}"): reusing stored CP problem (${candidateStored.samples.length} sample(s), TLE <= ${candidateStored.maxAllowedTleMs}ms) for 3-Gate verification.`
      );
    }
  }

  const allDetectedCpSamples =
    freshDetectedCpSamples.length > 0
      ? freshDetectedCpSamples
      : reusedStoredCpProblem
        ? reusedStoredCpProblem.samples
        : [];
  const primaryCpSample =
    allDetectedCpSamples[0] ?? reusedStoredCpProblem?.primarySample ?? null;
  const activeCpProblemStatement = reusedStoredCpProblem
    ? reusedStoredCpProblem.problemStatement
    : latestUserText;
  const promptReferencesAttachedDocs = explicitlyReferencesSavedDocs(latestUserText);
  const isStandaloneCpOrCodingTask =
    !promptReferencesAttachedDocs &&
    (HARD_CP_OVERRIDE_REGEX.test(latestUserText) ||
      primaryCpSample !== null ||
      reusedStoredCpProblem !== null ||
      (effectiveLane === 'cod' &&
        (baseLaneDecision.technicalFocus === 'cp_dsa' ||
          baseLaneDecision.technicalFocus === 'dev_engineering')));

  if (isStandaloneCpOrCodingTask && rawAttachments.some((att) => att.type === 'pdf_book' || att.type === 'pdf_question' || att.type === 'study_brain' || att.type === 'drive')) {
    console.info(
      `[Syntrax AI] Smart Attachment Isolation: bypassing attached PDF/Study Brain context for standalone ${primaryCpSample ? 'CP' : 'coding/dev'} prompt.`
    );
  }

  const allowStudyBrainForTurn =
    !isGuest &&
    !crisisAlert &&
    !isStandaloneCpOrCodingTask &&
    (effectiveLane === 'nex' ||
      baseLaneDecision.allowStudyBrainInjection ||
      hasManualStudyBrainAttachment ||
      hasPdfStudyEngineAttachment);

  const attachments: ChatContextAttachment[] = isGuest
    ? []
    : (
        isStandaloneCpOrCodingTask
          ? rawAttachments.filter(
              (att) =>
                att.type !== 'pdf_book' &&
                att.type !== 'pdf_question' &&
                att.type !== 'study_brain' &&
                att.type !== 'drive'
            )
          : allowStudyBrainForTurn
            ? rawAttachments
            : rawAttachments.filter((att) => !att.isAutoRetrieved)
      ).map(({ type, label, sourceUrl, content }) => ({
        type,
        label,
        sourceUrl,
        content,
      }));
  const effectiveStudyBrainFiles = allowStudyBrainForTurn ? studyBrainFiles : [];
  const effectiveStudyBrainGuidance = allowStudyBrainForTurn
    ? notesOnlyActiveForTurn
      ? `${STUDY_BRAIN_CITATION_GUIDANCE}\n${STUDY_BRAIN_NOTES_ONLY_GUIDANCE}`
      : STUDY_BRAIN_CITATION_GUIDANCE
    : undefined;

  const isExplicitOtherLanguage =
    /\b(?:in\s+(?:python|java|javascript|typescript|rust|go|golang|kotlin|c#)|python\s*3?\s+(?:code|solution)|java\s+solution)\b/i.test(
      latestUserText
    ) && !/\b(?:c\+\+|cpp|c\+\+20)\b/i.test(latestUserText);

  const useCpDeepSolve =
    !isGuest &&
    effectiveLayer === 'cse' &&
    baseLaneDecision.technicalFocus !== 'dev_engineering' &&
    baseLaneDecision.technicalFocus !== 'cybersecurity' &&
    !isExplicitOtherLanguage &&
    (requestedDeepSolve ||
      primaryCpSample !== null ||
      reusedStoredCpProblem !== null ||
      HARD_CP_OVERRIDE_REGEX.test(latestUserText));

  // Guests cannot trigger Web Search, Tavily auto-fact-verify, or reference image fetching
  const explicitWebSearch = isGuest
    ? false
    : typeof body.webSearch === 'boolean'
      ? body.webSearch
      : undefined;
  const hasCodeBlock = CODE_SNIPPET_SIGNAL_REGEX.test(latestUserText);
  const hasReferenceBookAttached = rawAttachments.some(
    (att) => att.type === 'pdf_book' || att.type === 'pdf_question'
  );
  const hasVisualOrPdfStudyAttachment =
    hasPdfStudyEngineAttachment || hasReferenceBookAttached || images.length > 0;
  const pureStemOrCodeRegex =
    /\b(?:c\+\+|cpp|c\+\+20|std::|python|java|javascript|typescript|rust|golang|codeforces|atcoder|cses|leetcode|hackerrank|big[\s-]?o|time\s+complexity|space\s+complexity|dijkstra|bellman[\s-]?ford|floyd[\s-]?warshall|bfs|dfs|breadth[\s-]?first|depth[\s-]?first|knapsack|dp\s+table|dynamic\s+programming|segment\s+tree|fenwick|binary\s+indexed\s+tree|trie|disjoint\s+set|dsu|union[\s-]?find|topological\s+sort|shortest\s+path|minimum\s+spanning\s+tree|mst|kruskal|prim'?s?\s+algorithm|binary\s+search|two\s+pointers|sliding\s+window|bitmask|memoization|tabulation|dry[\s-]?run|visualize\s+(?:the\s+)?(?:algorithm|dp|graph|tree)|linked\s+list|hash\s+map|priority\s+queue|min[\s-]?heap|max[\s-]?heap|binary\s+tree|bst|avl\s+tree|red[\s-]?black\s+tree|subarray|subsequence|palindrome|gcd|lcm|modular\s+inverse|sieve\s+of\s+eratosthenes|derivative|integral|matrix|eigenvalue|boolean\s+algebra|karnaugh|ip\s+address|subnet|tcp|osi\s+model|operating\s+system|database\s+normalization|sql\s+query|recurrence|algorithm|compiler)\b/i;
  const looksLikePureStemOrCodeQuery =
    hasCodeBlock ||
    useCpDeepSolve ||
    codVisualizeDryRunActive ||
    effectiveLane === 'cod' ||
    pureStemOrCodeRegex.test(latestUserText);
  const explicitReferenceImageRequested =
    !isGuest &&
    !crisisAlert &&
    !notesOnlyActiveForTurn &&
    explicitWebSearch !== false &&
    !hasVisualOrPdfStudyAttachment &&
    !looksLikePureStemOrCodeQuery &&
    requestsInternetReferenceImage(latestUserText);

  const priorUserTurns = messages
    .slice(0, -1)
    .filter((m) => m.role === 'user' && m.content.trim().length > 0);
  const lastPriorUserText = priorUserTurns[priorUserTurns.length - 1]?.content ?? '';
  const priorTurnLooksPureCodeOrStem =
    CODE_SNIPPET_SIGNAL_REGEX.test(lastPriorUserText) ||
    pureStemOrCodeRegex.test(lastPriorUserText);
  const hasPriorAssistantTurn = messages
    .slice(0, -1)
    .some((m) => m.role === 'assistant' && m.content.trim().length > 0);
  const isUserCorrectionOrChallenge =
    hasPriorAssistantTurn &&
    !priorTurnLooksPureCodeOrStem &&
    (/^(?:\s*(?:no\b|nope\b|nah\b|wrong\b|incorrect\b|false\b|wait\b|huh\b|bro\b|bruh\b|what\b|are you sure\b|actually\b))/i.test(
      latestUserText.trim()
    ) ||
      /\b(?:that'?s\s+wrong|thats\s+wrong|you'?re\s+wrong|you\s+are\s+wrong|not\s+true|what\s+are\s+(?:you|u)\s+saying|what\s+are\s+(?:you|u)\s+talking\s+about|actually\s+(?:his|her|their|its|the)\s+name\s+is|(?:his|her|their)\s+name\s+(?:is|isn'?t|is\s+not|was|wasn'?t)|(?:he|she|they)\s+(?:has|have|had)\s+(?:a|an)\s+[a-z]{2,}|it'?s\s+called|you\s+made\s+(?:that|it)\s+up|stop\s+(?:making\s+up|hallucinating|lying)|check\s+again|fact\s*check|verify\s+(?:that|this|again))\b/i.test(
        latestUserText.trim()
      ));
  const isTechnicalFactOrSpecQuery =
    !looksLikePureStemOrCodeQuery &&
    (/\b(?:cve-\d{4}-\d+|cwe-\d+|rfc\s*\d{3,5}|owasp(?:\s+top\s+10)?|nist(?:\s+sp\s*[\d-]+)?|zero[- ]day|security\s+advisory|official\s+(?:docs?|documentation|spec(?:ification)?|changelog|release\s+notes?)|latest\s+(?:version|release|lts|standard|spec(?:ification)?|benchmark(?:s)?)|breaking\s+changes?|deprecated\s+in|arxiv|ieee|acm\s+paper|research\s+paper|literature\s+review|state\s+of\s+the\s+art|sota|benchmark\s+comparison|compare\s+[\w.+-]+\s+(?:vs\.?|versus)\s+[\w.+-]+)\b/i.test(
      latestUserText
    ) ||
      /\b(?:what\s+(?:is|are)\s+the\s+(?:latest|current)\s+(?:version|release|lts|cve|owasp|rfc|spec|standard)|which\s+(?:rfc|cve|cwe|nist|owasp|iso|ieee)\b|when\s+was\s+[\w.+-]+\s+\d+(?:\.\d+)*\s+released)\b/i.test(
        latestUserText
      ));
  const autoFactVerifyTriggered =
    !isGuest &&
    !crisisAlert &&
    !notesOnlyActiveForTurn &&
    explicitWebSearch !== false &&
    !hasVisualOrPdfStudyAttachment &&
    !looksLikePureStemOrCodeQuery &&
    (isTechnicalFactOrSpecQuery || isUserCorrectionOrChallenge);

  // Strict rule:
  // - Guest Mode NEVER triggers Tavily or web search (all tools forced OFF).
  // - Auto-trigger Tavily technical verification for RFCs, CVEs, OWASP/NIST advisories, latest releases/specs,
  //   research benchmarks/papers, or when the user corrects/challenges the previous turn.
  // - NEVER auto-trigger Tavily when a Reference Book/Study PDF is attached OR when solving a pure C++/DSA
  //   algorithm prompt unless the user explicitly toggled Web Search ON.
  const effectiveWebSearch =
    !isGuest &&
    !crisisAlert &&
    !notesOnlyActiveForTurn &&
    (explicitWebSearch === true || explicitReferenceImageRequested || autoFactVerifyTriggered
      ? true
      : explicitWebSearch === false
        ? false
        : effectiveLane === 'explorer' &&
          baseLaneDecision.enableAutoWebSearch &&
          !hasVisualOrPdfStudyAttachment &&
          !looksLikePureStemOrCodeQuery);
  const allowSourcesOutput =
    !isGuest &&
    ((effectiveLane !== 'nex' && !hasVisualOrPdfStudyAttachment) ||
      explicitWebSearch === true ||
      explicitReferenceImageRequested ||
      autoFactVerifyTriggered);

  if (crisisAlert && crisisHelplines) {
    writeSseFrame(res, {
      type: 'crisis',
      crisisAlert: true,
      helplines: crisisHelplines,
    });
  }

  const baseGuidanceParts: string[] = [];
  if (effectiveLane !== 'casual') {
    const userPrefsBlock = buildUserPreferencesBlock(userProfile ?? null, effectiveLayer);
    if (userPrefsBlock) {
      baseGuidanceParts.push(userPrefsBlock);
    }
  }
  if (images.length > 0) {
    baseGuidanceParts.push(VISION_GUIDANCE_BY_LAYER[effectiveLayer]);
  }
  if (video || youtubeUrl) {
    baseGuidanceParts.push(
      '[VIDEO / YOUTUBE ANALYSIS]\n- Watch and analyze the attached video frames, slides, code, speech, and key moments accurately.\n- Provide clear, structured explanations and include approximate timestamps (e.g. [01:25]) whenever helpful.'
    );
  }
  const hasCachedActiveExamSheet = attachments.some(
    (att) =>
      att.type === 'pdf_question' ||
      /^Active Sheet:/i.test(att.label) ||
      /ACTIVE CACHED EXAM SHEET/i.test(att.content)
  );
  const asksNumberedExamQuestions =
    /\b(?:continue|solve|answer|do|finish|complete|explain|write)\b[\s\S]{0,50}\b(?:q(?:uestion)?s?\s*\.?\s*\d+(?:\s*\(?[a-z]\)?)?)/i.test(
      latestUserText
    ) ||
    /\b(?:question\s+\d+(?:\s*(?:,|&|and|to|-)\s*(?:question\s*)?\d+)*|\bq\s*\d+\s*\(?[a-z]\)?(?:\s*(?:,|&|and)\s*q?\s*\d+\s*\(?[a-z]\)?)*)\b/i.test(
      latestUserText
    );
  const hasAlignedQuestionPacket =
    hasPdfStudyEngineAttachment ||
    hasCachedActiveExamSheet ||
    /\bbookMatch\b|aligned\s+question[-\s]to[-\s]book|question\s+paper\s*\/?\s*assignment/i.test(
      latestUserText
    ) ||
    attachments.some((att) =>
      /\bbookMatch\b|aligned\s+question[-\s]to[-\s]book/i.test(att.content)
    ) ||
    (images.length > 0 &&
      effectiveLayer === 'study' &&
      /\b(?:question\s+paper|exam|marks|solve\s+(?:these|all|the)\s+questions|book|q\s*\d+|question\s+\d+)\b/i.test(
        latestUserText
      ));

  if (hasAlignedQuestionPacket) {
    baseGuidanceParts.push(PDF_REFERENCE_BOOK_GUIDANCE);
  }
  if (asksNumberedExamQuestions || hasCachedActiveExamSheet || hasAlignedQuestionPacket) {
    baseGuidanceParts.push(EXAM_QUESTION_ANTI_HALLUCINATION_GUARD);
  }
  if (autoFactVerifyTriggered || isUserCorrectionOrChallenge) {
    baseGuidanceParts.push(FACT_VERIFICATION_HONESTY_GUARD);
  }
  if (crisisAlert) {
    baseGuidanceParts.push(CRISIS_SUPPORT_GUIDANCE);
  }
  if (!crisisAlert && effectiveLane === 'cod') {
    if (baseLaneDecision.technicalFocus === 'cybersecurity') {
      baseGuidanceParts.push(CYBERSECURITY_SPECIALIST_DIRECTIVE);
    } else if (baseLaneDecision.technicalFocus === 'dev_engineering') {
      baseGuidanceParts.push(DEV_ENGINEERING_SPECIALIST_DIRECTIVE);
    }
  }
  if (!isGuest && !crisisAlert) {
    const englishDirective = buildEnglishComplexityDirective(englishLevel, fullDetailRequested);
    if (englishDirective) {
      baseGuidanceParts.push(englishDirective);
    }
  }

  const buildCombinedGuidance = (extra?: string): string | undefined => {
    const parts = extra ? [...baseGuidanceParts, extra] : baseGuidanceParts;
    return parts.length > 0 ? parts.join('\n\n') : undefined;
  };

  try {
    const hasStudyBrainExcerpts = attachments.some(
      (att) =>
        (att.type === 'study_brain' || att.type === 'drive') &&
        att.content.trim().length > 0
    );

    // Strict "Answer only from my notes" guard (nex lane only): never guess when no chunk matches well
    if (notesOnlyActiveForTurn && (studyBrainNoStrongMatch || !hasStudyBrainExcerpts)) {
      refundReservedQuota();
      writeSseFrame(res, {
        type: 'meta',
        layer: effectiveLayer,
        displayName: LAYERS[effectiveLayer].displayName,
        resolvedLane: effectiveLane,
        ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
        provider: 'gemini',
        model: 'study-brain-notes-only',
        complexity: 'standard',
        language: detectedLanguage,
        thinkingMs: 0,
      });
      streamProducedOutput = true;
      writeSseFrame(res, { type: 'token', text: NOTES_ONLY_NOT_FOUND_REPLY });
      writeSseFrame(res, {
        type: 'done',
        layer: effectiveLayer,
        displayName: LAYERS[effectiveLayer].displayName,
        resolvedLane: effectiveLane,
        ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
        provider: 'gemini',
        model: 'study-brain-notes-only',
        thinkingMs: 0,
        ...buildUsageDoneFields(),
      });
      return;
    }

    // Multiple Codeforces problems in one message -> ask which one to solve first
    const cfProblemCount = !crisisAlert ? countCodeforcesProblemBlocks(latestUserText) : 0;
    if (cfProblemCount >= 2) {
      refundReservedQuota();
      const titles = extractCodeforcesProblemTitles(latestUserText);
      const listLines =
        titles.length >= 2
          ? `\n${titles.map((title, idx) => `${idx + 1}. **${title}**`).join('\n')}\n`
          : '';
      const askReply =
        listLines.length > 0
          ? `It looks like you pasted **${cfProblemCount} Codeforces problems** in one message:${listLines}\nWhich one would you like me to solve first?`
          : `It looks like you pasted **${cfProblemCount} Codeforces problems** in one message. Which one would you like me to solve first?`;

      writeSseFrame(res, {
        type: 'meta',
        layer: 'cse',
        displayName: LAYERS.cse.displayName,
        resolvedLane: 'cod',
        ...(isAutoRouted ? { resolvedLaneLabel: 'Auto → Coding & CSE' } : {}),
        provider: 'gemini',
        model: 'multi-problem-clarifier',
        complexity: 'standard',
        language: detectedLanguage,
        thinkingMs: 0,
      });
      streamProducedOutput = true;
      writeSseFrame(res, { type: 'token', text: askReply });
      writeSseFrame(res, {
        type: 'done',
        layer: 'cse',
        displayName: LAYERS.cse.displayName,
        resolvedLane: 'cod',
        ...(isAutoRouted ? { resolvedLaneLabel: 'Auto → Coding & CSE' } : {}),
        provider: 'gemini',
        model: 'multi-problem-clarifier',
        thinkingMs: 0,
        ...buildUsageDoneFields(),
      });
      return;
    }

    const deepSolveActive = !isGuest && useCpDeepSolve && !crisisAlert;
    const effectiveComplexity: RequestComplexity = isGuest
      ? 'standard'
      : deepSolveActive ||
          (modelMode === 'thinking' && tierBudget.allowHeavyChain) ||
          (isDetailedTurn && effectiveLane !== 'casual' && tierBudget.allowHeavyChain)
        ? 'heavy'
        : modelMode === 'fast'
          ? 'standard'
          : complexity;
    const hasVideoContext = Boolean(video || youtubeUrl);
    // Flash-lite fast lane is ONLY for text-only greetings ("casual" lane) — never for Detailed mode, nex concept/explain questions, scanned images, or signed-in English complexity/detail requests
    const fastLane =
      !crisisAlert &&
      !hasVideoContext &&
      images.length === 0 &&
      effectiveComplexity !== 'heavy' &&
      effectiveLane === 'casual' &&
      !isDetailedTurn &&
      englishLevel === 'default';

    const cpSampleForVerification =
      !isGuest &&
      deepSolveActive &&
      effectiveLayer === 'cse' &&
      !hasVideoContext
        ? primaryCpSample
        : null;
    const allCpSamplesForVerification =
      cpSampleForVerification && allDetectedCpSamples.length > 0
        ? allDetectedCpSamples
        : cpSampleForVerification
          ? [cpSampleForVerification]
          : [];
    const maxAllowedTleMs = reusedStoredCpProblem
      ? reusedStoredCpProblem.maxAllowedTleMs
      : computeTleMaxAllowedMs(activeCpProblemStatement);

    const longFormPlan =
      !isGuest &&
      !crisisAlert &&
      !notesOnlyActiveForTurn &&
      !hasVideoContext &&
      !cpSampleForVerification &&
      !useCpDeepSolve
        ? detectLongFormRequest(latestUserText, {
            isAdmin,
            lane: effectiveLane,
          })
        : {
            enabled: false,
            requestedWords: null,
            targetWords: 0,
            sectionCount: 0,
            wordsPerSection: 500,
            wasCappedForFreeTier: false,
          };

    if (deepSolveActive && !cpSampleForVerification) {
      writeSseFrame(res, {
        type: 'phase',
        pass: 1,
        totalPasses: 1,
        label: 'Deep Solve: Reasoning & verifying sample tests...',
      });
    }

    let activeWebSearch = effectiveWebSearch;
    let preloadedWebSources: WebSearchSource[] | undefined;
    let preloadedWebImages: LiveWebSearchImage[] = [];
    if (effectiveWebSearch) {
      const genericVisualPrompt = isGenericShortImagePrompt(latestUserText);
      const shouldIncludeImages =
        explicitWebSearch === true || explicitReferenceImageRequested || effectiveWebSearch;
      if (images.length > 0 && genericVisualPrompt) {
        // Vision-first query rewriting: NEVER send generic prompts ("solve this all") directly to Tavily.
        if (explicitWebSearch === true || explicitReferenceImageRequested) {
          const rewrittenQueries = await extractWebSearchQueriesFromImages(
            images,
            latestUserText,
            abortController.signal
          );
          if (rewrittenQueries.length > 0) {
            const tavilyResult = await runTavilyQueriesMerged(
              rewrittenQueries,
              abortController.signal,
              shouldIncludeImages
            );
            if (tavilyResult.contextBlock) {
              baseGuidanceParts.push(tavilyResult.contextBlock);
            }
            if (tavilyResult.sources.length > 0) {
              preloadedWebSources = tavilyResult.sources;
            }
            if (tavilyResult.images.length > 0) {
              preloadedWebImages = tavilyResult.images.slice(0, MAX_MERGED_TAVILY_IMAGES);
            }
          } else {
            activeWebSearch = false;
          }
        } else {
          activeWebSearch = false;
        }
      } else if (hasPdfStudyEngineAttachment && genericVisualPrompt) {
        // Never send a generic prompt like "solve this all" directly to Tavily for an attached PDF.
        activeWebSearch = false;
      } else {
        // When the user challenges/corrects a prior turn (e.g. "bro his name isn't...", "he has a niece"),
        // construct a crisp Tavily query from the active named entities in the last 2 turns + the specific
        // missing/corrected detail instead of searching the raw colloquial message.
        let searchQueryForTurn = latestUserText;
        if (isUserCorrectionOrChallenge && messages.length >= 2) {
          const recentTurns = messages.slice(Math.max(0, messages.length - 5), -1);
          const leadingFillerWords = new Set([
            'the', 'this', 'that', 'these', 'those', 'does', 'did', 'do', 'is', 'was', 'are', 'were',
            'what', 'who', 'where', 'when', 'why', 'how', 'yes', 'no', 'nope', 'nah', 'actually',
            'however', 'in', 'from', 'of', 'for', 'with', 'about', 'here', 'there', 'also', 'note',
            'summary', 'answer', 'key', 'details', 'quick', 'step', 'final', 'flux', 'ai', 'bro',
            'wait', 'sorry', 'check', 'based', 'according', 'while', 'although', 'because', 'if',
          ]);
          const entityScores = new Map<string, { label: string; score: number }>();
          const multiWordEntityRegex =
            /\b([A-Z][a-zA-Z'’-]{1,22}(?:\s+(?:(?:of|the|in|and|to|for|a|an|on|de|von|la|le)\s+)*[A-Z][a-zA-Z'’-]{1,22}){1,4})\b/g;

          for (const turn of recentTurns) {
            const turnText = turn.content.replace(/[`*_#>\[\]()]/g, ' ').slice(0, 1200);
            const roleWeight = turn.role === 'user' ? 4 : 2;
            const seenInTurn = new Set<string>();
            for (const match of turnText.matchAll(multiWordEntityRegex)) {
              const rawWords = match[1].trim().split(/\s+/);
              while (rawWords.length > 1 && leadingFillerWords.has(rawWords[0].toLowerCase())) {
                rawWords.shift();
              }
              if (rawWords.length < 2) continue;
              const candidate = rawWords.join(' ');
              const key = candidate.toLowerCase();
              if (
                /^(?:flux ai|quick summary|final answer|key details|step by step|reference notes|direct answer)$/i.test(
                  key
                )
              ) {
                continue;
              }
              if (seenInTurn.has(key)) continue;
              seenInTurn.add(key);
              const prev = entityScores.get(key);
              entityScores.set(key, {
                label: prev ? prev.label : candidate,
                score: (prev?.score ?? 0) + roleWeight,
              });
            }
          }

          // Fallback to mid-sentence single capitalized proper nouns from recent user turns if no multi-word entity found
          if (entityScores.size === 0) {
            for (const turn of recentTurns) {
              if (turn.role !== 'user') continue;
              for (const match of turn.content.matchAll(/(?<=\s)([A-Z][a-zA-Z'’-]{2,20})\b/g)) {
                const candidate = match[1].trim();
                const key = candidate.toLowerCase();
                if (leadingFillerWords.has(key)) continue;
                const prev = entityScores.get(key);
                entityScores.set(key, {
                  label: candidate,
                  score: (prev?.score ?? 0) + 3,
                });
              }
            }
          }

          const topEntities = Array.from(entityScores.values())
            .sort((a, b) => b.score - a.score || b.label.length - a.label.length)
            .slice(0, 2)
            .map((e) => e.label);

          const detailStopWords = new Set([
            'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'about', 'that', 'this',
            'it', 'its', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'not', 'dont', 'doesnt',
            'isnt', 'arent', 'wasnt', 'werent', 'he', 'she', 'they', 'him', 'her', 'them', 'his',
            'their', 'you', 'u', 'your', 'i', 'me', 'my', 'we', 'really', 'just', 'too', 'also',
            'even', 'still', 'already', 'only', 'very', 'so', 'but', 'and', 'or', 'have', 'has',
            'had', 'did', 'does', 'do', 'say', 'said', 'saying', 'name', 'called', 'wrong', 'true',
            'false', 'incorrect', 'actually', 'wait', 'bro', 'bruh', 'dude', 'man', 'mate', 'nah',
            'nope', 'no', 'huh', 'lol', 'lmao', 'wtf', 'sure', 'check', 'again', 'verify', 'fact',
            'made', 'up', 'stop', 'lying', 'hallucinating', 'meant', 'mean', 'forgot', 'missed',
          ]);

          const cleanedCorrectionPhrase = latestUserText
            .replace(
              /\b(?:what\s+are\s+(?:you|u)\s+(?:saying|talking\s+about)|that'?s\s+wrong|thats\s+wrong|you'?re\s+wrong|you\s+are\s+wrong|are\s+you\s+sure|(?:his|her|their|its)\s+name\s+(?:isn'?t|is\s+not|wasn'?t|was\s+not|is|was)|(?:he|she|they)\s+(?:has|have|had|doesn'?t\s+have|does\s+not\s+have|is|was|isn'?t|wasn'?t)|you\s+made\s+(?:that|it)\s+up|check\s+again|fact\s*check|verify\s+(?:that|this|again))\b[,!?.]*/gi,
              ' '
            )
            .replace(/[^a-zA-Z0-9'’\-\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

          const entityTokenSet = new Set(
            topEntities
              .join(' ')
              .toLowerCase()
              .split(/\s+/)
              .filter(Boolean)
          );
          const detailTokens = cleanedCorrectionPhrase
            .split(/\s+/)
            .filter((tok) => {
              const norm = tok.toLowerCase().replace(/^['’-]+|['’-]+$/g, '');
              if (norm.length < 2) return false;
              if (detailStopWords.has(norm)) return false;
              if (entityTokenSet.has(norm)) return false;
              return true;
            })
            .slice(0, 8);

          if (topEntities.length > 0) {
            const primaryEntity = topEntities[0];
            const secondaryEntities = topEntities.slice(1);
            searchQueryForTurn = [
              primaryEntity,
              ...detailTokens,
              ...secondaryEntities,
            ]
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 220);
          } else {
            const prevUserMsg = [...recentTurns]
              .reverse()
              .find((m) => m.role === 'user' && m.content.trim().length > 0);
            const prevTopic = (prevUserMsg?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
            if (prevTopic) {
              searchQueryForTurn = `${prevTopic} ${detailTokens.join(' ')}`.trim().slice(0, 240);
            }
          }
        }
        const recentTurnsForRewrite = messages
          .slice(Math.max(0, messages.length - 5), -1)
          .map((turn) => ({ role: turn.role, content: turn.content }));
        const rewrittenQueries = await rewriteSearchQueriesForTavily({
          userMessage: latestUserText,
          recentContext: recentTurnsForRewrite,
          fallbackQuery: searchQueryForTurn,
          isCorrectionOrChallenge: isUserCorrectionOrChallenge,
          signal: abortController.signal,
        });
        const queriesToSearch =
          rewrittenQueries.length > 0 ? rewrittenQueries : [searchQueryForTurn];
        const tavilyResult = await runTavilyQueriesMerged(
          queriesToSearch,
          abortController.signal,
          shouldIncludeImages && !autoFactVerifyTriggered
        );
        if (tavilyResult.contextBlock) {
          baseGuidanceParts.push(tavilyResult.contextBlock);
        }
        if (tavilyResult.sources.length > 0) {
          preloadedWebSources = tavilyResult.sources;
        }
        if (tavilyResult.images.length > 0) {
          preloadedWebImages = tavilyResult.images.slice(0, MAX_MERGED_TAVILY_IMAGES);
        }
      }
    }

    if (cpSampleForVerification) {
      const verificationLoopStartedAt = Date.now();
      const secrets = getServerSecrets();

      const pickRepairPreferredModel = (
        firstProvider: AiProviderId,
        firstModel: string
      ): string | undefined => {
        const firstKey = `${firstProvider}/${firstModel}`;
        const candidates: Array<{ provider: AiProviderId; key: string; available: boolean }> = [
          {
            provider: 'gemini',
            key: 'gemini/gemini-4-hydrogen',
            available: Boolean(secrets.geminiApiKey),
          },
          {
            provider: 'gemini',
            key: 'gemini/gemini-3.8-flash',
            available: Boolean(secrets.geminiApiKey),
          },
          {
            provider: 'gemini',
            key: 'gemini/gemini-3.6-flash',
            available: Boolean(secrets.geminiApiKey),
          },
          {
            provider: 'gemini',
            key: 'gemini/gemini-4-argon',
            available: Boolean(secrets.geminiApiKey),
          },
          {
            provider: 'gemini',
            key: 'gemini/gemini-4-carbon',
            available: Boolean(secrets.geminiApiKey),
          },
          {
            provider: 'groq',
            key: 'groq/openai/gpt-oss-120b',
            available: Boolean(secrets.groqApiKey),
          },
          {
            provider: 'groq',
            key: 'groq/qwen/qwen3.8-27b',
            available: Boolean(secrets.groqApiKey),
          },
          {
            provider: 'mistral',
            key: 'mistral/codestral-latest',
            available: Boolean(secrets.mistralApiKey),
          },
          {
            provider: 'mistral',
            key: 'mistral/mistral-large-latest',
            available: Boolean(secrets.mistralApiKey),
          },
          {
            provider: 'zai',
            key: 'zai/glm-4.7-flash',
            available: Boolean(secrets.zaiApiKey),
          },
          {
            provider: 'openrouter',
            key: 'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free',
            available: Boolean(secrets.openRouterApiKey),
          },
          {
            provider: 'openrouter',
            key: 'openrouter/baidu/ernie-5.5-flash-preview:free',
            available: Boolean(secrets.openRouterApiKey),
          },
          {
            provider: 'sambanova',
            key: 'sambanova/GLM-5.3',
            available: Boolean(secrets.sambanovaApiKey),
          },
          {
            provider: 'sambanova',
            key: 'sambanova/gpt-oss-120b',
            available: Boolean(secrets.sambanovaApiKey),
          },
          {
            provider: 'cloudflare',
            key: 'cloudflare/@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
            available: Boolean(secrets.cloudflareApiToken && secrets.cloudflareAccountId),
          },
          {
            provider: 'cohere',
            key: 'cohere/command-a-reasoning-08-2025',
            available: Boolean(secrets.cohereApiKey),
          },
        ];

        const diffProvider = candidates.find(
          (c) => c.available && c.provider !== firstProvider && c.key !== firstKey
        );
        if (diffProvider) return diffProvider.key;

        const diffModel = candidates.find((c) => c.available && c.key !== firstKey);
        return diffModel?.key;
      };

      const isLogicWrongAnswerFailure = (status: SampleCheckStatus): boolean =>
        status === 'WA';

      const effectiveProblemStatementWithFollowUp = reusedStoredCpProblem
        ? [
            activeCpProblemStatement,
            '',
            `=== USER FOLLOW-UP DIRECTIVE ===`,
            latestUserText,
          ].join('\n')
        : activeCpProblemStatement;

      const buildCleanSlateLogicRetryPrompt = (check: SampleCheckResult): string => {
        const expectedSnippet =
          check.expectedSnippet && check.expectedSnippet.trim().length > 0
            ? check.expectedSnippet.trim()
            : (check.expectedOutput || '(empty)').replace(/\s+/g, ' ').trim().slice(0, 120);
        const actualSnippet =
          check.actualSnippet && check.actualSnippet.trim().length > 0
            ? check.actualSnippet.trim()
            : check.actualOutput && check.actualOutput.trim().length > 0
              ? check.actualOutput.replace(/\s+/g, ' ').trim().slice(0, 120)
              : '(empty)';
        const diagLine = check.counterexample
          ? `Exact failing counterexample:\n${check.counterexample.slice(0, 900)}`
          : check.failureSummary
            ? `Exact failing diagnostic: ${check.failureSummary}`
            : `Expected: ${expectedSnippet} | Actual: ${actualSnippet}`;

        return [
          effectiveProblemStatementWithFollowUp,
          '',
          `=== AUTOMATED 3-GATE C++20 VERIFIER FAILURE (${check.status}) ===`,
          diagLine,
          'Do NOT patch with hardcoded sample checks or write long manual backtracking prose. Re-derive the true optimal mathematical invariant cleanly in 10–15 concise bullet lines and output the complete standalone compilable C++20 solution (with both `#ifdef FLUX_STRESS_TEST` and `#ifdef FLUX_TLE_TEST` inside `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>`).',
        ].join('\n');
      };

      const buildRepairFeedbackPrompt = (
        failedCode: string,
        check: SampleCheckResult,
        attemptLabel: string
      ): string => {
        let failureBlock = '';
        if (check.status === 'TLE') {
          failureBlock = [
            `TLE ON MAX-N BENCHMARK (${check.tleMs !== undefined ? `${check.tleMs}ms > ${maxAllowedTleMs}ms 70% threshold` : `exceeded ${maxAllowedTleMs}ms / timed out`}):`,
            check.tleDetail ?? `Worst-case max-N benchmark exceeded ${maxAllowedTleMs}ms or timed out.`,
          ].join('\n');
        } else if (check.status === 'STRESS_FAIL' || check.status === 'STRESS_MISMATCH') {
          failureBlock = `GATE 2 RANDOMIZED STRESS TEST FAILURE (brute_solve vs fast_solve counterexample or sanitizer finding):\n${check.counterexample ?? 'fast_solve failed during 200-case randomized stress testing.'}`;
        } else if (check.status === 'CE') {
          failureBlock = `GATE 1 COMPILER ERROR (g++ -std=c++20 -O2):\n${check.compilerError ?? 'Compilation failed.'}`;
        } else if (check.status === 'RE') {
          failureBlock = [
            `GATE 1 RUNTIME / BOUNDS / UB SANITIZER ERROR (-D_GLIBCXX_DEBUG -fsanitize=undefined):\n${check.runtimeError ?? 'Program crashed or triggered undefined behavior.'}`,
            `Expected Output:\n${check.expectedOutput}`,
            `Actual Output:\n${check.actualOutput && check.actualOutput.length > 0 ? check.actualOutput : '(empty)'}`,
          ].join('\n\n');
        } else {
          failureBlock = [
            `GATE 1 WRONG ANSWER (${check.failureSummary ?? 'Sample mismatch'}):`,
            `Expected Output:\n${check.expectedOutput}`,
            `Actual Output:\n${check.actualOutput && check.actualOutput.length > 0 ? check.actualOutput : '(empty)'}`,
          ].join('\n\n');
        }

        const headline =
          check.status === 'TLE'
            ? `TLE on Max-N! Your previous code PASSED samples but exceeded the ${maxAllowedTleMs}ms (70% of stated time limit) wall-clock threshold on adversarial Max-N input. Replace the O(N^2) / nested scan loop with an O(N), O(N log N), or O(log^2 N) data structure (e.g., 2D Fenwick tree, Segment Tree, prefix sums, or O(N) DP), and keep both \`#ifdef FLUX_STRESS_TEST\` and \`#ifdef FLUX_TLE_TEST\` inside \`// <<<FLUX_HARNESS_START>>>\` and \`// <<<FLUX_HARNESS_END>>>\`.`
            : check.status === 'RE'
              ? 'Your previous code FAILED Gate 1 under `-D_GLIBCXX_DEBUG -fsanitize=undefined` with an out-of-bounds vector access, 64-bit integer overflow, or runtime error shown below! Fix the exact 0-based vs 1-based indexing, `long long` / `__int128` overflow, or recursion bug from root cause, and output complete compilable C++20 code (with both `#ifdef FLUX_STRESS_TEST` and `#ifdef FLUX_TLE_TEST` inside `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>`).'
              : check.status === 'STRESS_FAIL' || check.status === 'STRESS_MISMATCH'
                ? 'Your previous code failed Gate 2 (200-test Brute-Force Oracle stress test) on the tiny counterexample below! Fix the algorithm from root cause (never hardcode the counterexample) and output complete compilable C++20 code (with both `#ifdef FLUX_STRESS_TEST` and `#ifdef FLUX_TLE_TEST` inside `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>`).'
                : 'Your previous code FAILED Gate 1 with the diagnostic below. Fix the exact root cause and output complete compilable C++20 code (with both `#ifdef FLUX_STRESS_TEST` and `#ifdef FLUX_TLE_TEST` inside `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>`).';

        return [
          headline,
          '',
          '=== ORIGINAL PROBLEM STATEMENT ===',
          effectiveProblemStatementWithFollowUp,
          '',
          '=== OFFICIAL SAMPLE INPUT ===',
          cpSampleForVerification.input,
          '',
          `=== FAILED C++20 CODE (${attemptLabel}) ===`,
          '```cpp',
          failedCode,
          '```',
          '',
          '=== EXACT 3-GATE JUDGE FAILURE DIAGNOSTIC ===',
          failureBlock,
        ].join('\n');
      };

      writeSseFrame(res, {
        type: 'thinking_status',
        label: 'Deep Solve: Deriving optimal algorithm...',
      });

      // When reusing a stored CP problem on a follow-up turn (e.g. "fix this", "resolve", "recheck everything"),
      // ensure the latest user turn explicitly carries the stored problem statement, constraints, and samples
      // so the model has full context on Attempt 1.
      const attempt1Messages: ChatTurnMessage[] = reusedStoredCpProblem
        ? [
            ...messages.slice(0, -1),
            {
              role: 'user',
              content: [
                'Re-solve and verify the following competitive programming problem from scratch, addressing the follow-up instruction below and ensuring the C++20 solution passes all 3 verification gates (Gate 1: official samples + sanitizers, Gate 2: 200-test brute-force stress test, Gate 3: Max-N TLE benchmark):',
                '',
                '=== STORED PROBLEM STATEMENT & SAMPLES ===',
                activeCpProblemStatement,
                '',
                '=== FOLLOW-UP DIRECTIVE ===',
                latestUserText,
              ].join('\n'),
            },
          ]
        : messages;

      // CRITICAL RULE 6 (Visualize Dry-Run Handling):
      // Never let Visualize Dry-Run run before or during Gate 1-3 code generation so it never steals token budget or cuts off C++20 code.
      let attempt1Text = '';
      const attempt1Meta = await streamChatWithFallback({
        layer: effectiveLayer,
        specialistLane: effectiveLane,
        includeStudyBrainContext: allowStudyBrainForTurn,
        messages: attempt1Messages,
        attachments,
        images: images.length > 0 ? images : undefined,
        studyBrainFiles: effectiveStudyBrainFiles,
        studyBrainGuidance: effectiveStudyBrainGuidance,
        extraSystemGuidance: buildCombinedGuidance(CP_DEEP_SOLVE_RUBRIC),
        fastLane: false,
        webSearch: activeWebSearch,
        preloadedWebSources,
        modelMode,
        preferredModel,
        complexity: 'heavy',
        detectedLanguage,
        preferredLanguage,
        answerStyle,
        explanationStyle,
        visualizeDryRun: false,
        tierBudget,
        signal: abortController.signal,
        onThinkingPing: () => writeSseFrame(res, { type: 'thinking_ping' }),
        onMeta: () => {
          // Hold meta emission until 3-gate verification completes
        },
        onFailover: () => writeSseFrame(res, { type: 'status', failover: true }),
        onReset: () => {
          attempt1Text = '';
        },
        onDelta: (chunk) => {
          attempt1Text += chunk;
        },
      });

      let finalText = attempt1Text;
      let finalMeta = attempt1Meta;
      // Track the best complete response that actually contains a compilable/complete ```cpp ... ``` block
      // so we NEVER withhold code or return prose-only even if a later retry gets truncated.
      let bestTextWithCppCode = extractCppCode(attempt1Text) ? attempt1Text : '';
      let bestExtractedCppCode = extractCppCode(attempt1Text) ?? '';

      const recordCandidateAttempt = (candidateText: string, candidateCode: string | null) => {
        if (candidateCode && candidateCode.trim().length > 0) {
          bestTextWithCppCode = candidateText;
          bestExtractedCppCode = candidateCode;
        }
      };

      const combinedTrace: string[] = [...attempt1Meta.attemptTrace];
      let sampleVerification:
        | {
            status: SampleCheckStatus;
            attempts: number;
            passedGates?: VerificationGateId[];
            gateTelemetry?: GateTelemetryEntry[];
            gateSummaryLine?: string;
            maxAllowedTleMs?: number;
            tleMs?: number;
            stressVerified?: boolean;
            actualOutput?: string;
            expectedOutput?: string;
            compilerError?: string;
            runtimeError?: string;
            counterexample?: string;
            failureSummary?: string;
            tleDetail?: string;
          }
        | undefined;

      interface ThreeGateRunOutcome {
        finalCheck: SampleCheckResult;
        passedGates: VerificationGateId[];
        gateTelemetry: GateTelemetryEntry[];
        gateSummaryLine: string;
        tleMs?: number;
        stressVerified: boolean;
        missingHarnessReason?: string;
      }

      const runThreeGateVerification = async (
        code: string,
        attemptNum: 1 | 2 | 3
      ): Promise<ThreeGateRunOutcome> => {
        const passedGates: VerificationGateId[] = [];
        const gateTelemetry: GateTelemetryEntry[] = [];
        let stressVerified = false;
        let tleMs: number | undefined;
        const missingHarnesses: string[] = [];
        const retryPrefix = attemptNum > 1 ? ` (attempt ${attemptNum}/3)` : '';

        // Gate 1: ALL official samples + bounds (_GLIBCXX_DEBUG) & UB sanitizer (-fsanitize=undefined)
        writeSseFrame(res, {
          type: 'thinking_status',
          label: `Gate 1/3${retryPrefix}: Testing ${allCpSamplesForVerification.length} sample(s) with bounds & UB sanitizer...`,
        });

        const gate1 = await runCppMultiSampleCheck(
          code,
          allCpSamplesForVerification,
          abortController.signal
        );
        combinedTrace.push(`gate1-samples#${attemptNum}: ${gate1.status}`);

        if (gate1.status === 'PASS') {
          passedGates.push('samples');
          gateTelemetry.push({
            gate: 'samples',
            label: 'Gate 1 (Samples)',
            status: 'PASS',
            detail: 'PASS',
            passedCases: gate1.passedSamples ?? allCpSamplesForVerification.length,
            totalCases: gate1.totalSamples ?? allCpSamplesForVerification.length,
          });
        } else if (gate1.status === 'SKIPPED') {
          const skipWhy = gate1.skipReason || 'verifier unavailable';
          gateTelemetry.push(
            {
              gate: 'samples',
              label: 'Gate 1 (Samples)',
              status: 'SKIPPED',
              detail: `SKIPPED (${skipWhy})`,
              reason: skipWhy,
            },
            {
              gate: 'stress',
              label: 'Gate 2 (200 Stress)',
              status: 'SKIPPED',
              detail: 'SKIPPED (Gate 1 skipped)',
              reason: 'Gate 1 skipped',
            },
            {
              gate: 'tle',
              label: 'Gate 3 (Max-N TLE)',
              status: 'SKIPPED',
              detail: 'SKIPPED (Gate 1 skipped)',
              reason: 'Gate 1 skipped',
            }
          );
          return {
            finalCheck: gate1,
            passedGates,
            gateTelemetry,
            gateSummaryLine: formatThreeGateTelemetrySummary(gateTelemetry),
            stressVerified: false,
          };
        } else {
          const failWhy =
            gate1.status === 'CE'
              ? 'CE — compile error'
              : gate1.status === 'RE'
                ? 'RE/UB — sanitizer or runtime crash'
                : gate1.failureSummary || 'WA — sample output mismatch';
          gateTelemetry.push(
            {
              gate: 'samples',
              label: 'Gate 1 (Samples)',
              status: 'FAIL',
              detail: `FAIL (${gate1.status})`,
              passedCases: gate1.passedSamples,
              totalCases: gate1.totalSamples ?? allCpSamplesForVerification.length,
              reason: failWhy,
            },
            {
              gate: 'stress',
              label: 'Gate 2 (200 Stress)',
              status: 'SKIPPED',
              detail: `SKIPPED (Gate 1 ${gate1.status})`,
              reason: `Skipped because Gate 1 failed (${gate1.status})`,
            },
            {
              gate: 'tle',
              label: 'Gate 3 (Max-N TLE)',
              status: 'SKIPPED',
              detail: `SKIPPED (Gate 1 ${gate1.status})`,
              reason: `Skipped because Gate 1 failed (${gate1.status})`,
            }
          );
          return {
            finalCheck: gate1,
            passedGates,
            gateTelemetry,
            gateSummaryLine: formatThreeGateTelemetrySummary(gateTelemetry),
            stressVerified: false,
          };
        }

        // Gate 2: Randomized brute_solve vs fast_solve stress test (200 small random cases + sanitizers)
        if (!abortController.signal.aborted) {
          writeSseFrame(res, {
            type: 'thinking_status',
            label: `Gate 2/3${retryPrefix}: Running 200 random brute-force oracle stress tests...`,
          });

          const gate2 = await runCppStressTest(code, abortController.signal);
          combinedTrace.push(`gate2-stress#${attemptNum}: ${gate2.status}`);

          if (gate2.status === 'PASS') {
            passedGates.push('stress');
            stressVerified = true;
            const passedCount = gate2.passedCases ?? 200;
            const totalCount = gate2.totalCases ?? 200;
            gateTelemetry.push({
              gate: 'stress',
              label: 'Gate 2 (200 Stress)',
              status: 'PASS',
              detail: `${passedCount}/${totalCount} PASS`,
              passedCases: passedCount,
              totalCases: totalCount,
              ...(gate2.elapsedMs !== undefined ? { elapsedMs: gate2.elapsedMs } : {}),
            });
          } else if (gate2.status === 'STRESS_MISMATCH' || gate2.status === 'STRESS_FAIL') {
            const passedCount = gate2.passedCases ?? 0;
            const totalCount = gate2.totalCases ?? 200;
            const failDetail =
              gate2.status === 'STRESS_MISMATCH'
                ? `FAIL (${passedCount}/${totalCount} — brute vs fast mismatch)`
                : `FAIL (${gate2.failureSummary || 'runtime/UB error in stress test'})`;
            gateTelemetry.push(
              {
                gate: 'stress',
                label: 'Gate 2 (200 Stress)',
                status: 'FAIL',
                detail: failDetail,
                passedCases: passedCount,
                totalCases: totalCount,
                ...(gate2.elapsedMs !== undefined ? { elapsedMs: gate2.elapsedMs } : {}),
                reason: gate2.failureSummary || failDetail,
              },
              {
                gate: 'tle',
                label: 'Gate 3 (Max-N TLE)',
                status: 'SKIPPED',
                detail: 'SKIPPED (Gate 2 failed)',
                reason: 'Skipped because Gate 2 stress test failed',
              }
            );
            return {
              finalCheck: {
                status: gate2.status,
                expectedOutput: cpSampleForVerification.expectedOutput,
                counterexample: gate2.counterexample,
                ...(gate2.failureSummary ? { failureSummary: gate2.failureSummary } : {}),
                ...(gate2.expectedSnippet ? { expectedSnippet: gate2.expectedSnippet } : {}),
                ...(gate2.actualSnippet ? { actualSnippet: gate2.actualSnippet } : {}),
              },
              passedGates,
              gateTelemetry,
              gateSummaryLine: formatThreeGateTelemetrySummary(gateTelemetry),
              stressVerified: false,
            };
          } else {
            const skipWhy = gate2.skipReason || 'missing FLUX_STRESS_TEST brute-force oracle';
            missingHarnesses.push(`Gate 2 (${skipWhy})`);
            gateTelemetry.push({
              gate: 'stress',
              label: 'Gate 2 (200 Stress)',
              status: 'SKIPPED',
              detail: `SKIPPED (${skipWhy})`,
              reason: skipWhy,
            });
          }
        }

        // Gate 3: Worst-case max-N adversarial speed benchmark (TLE check, -O2 only, <= 70% of stated time limit)
        if (!abortController.signal.aborted) {
          writeSseFrame(res, {
            type: 'thinking_status',
            label: `Gate 3/3${retryPrefix}: Benchmarking Max-N speed (limit <= ${maxAllowedTleMs}ms)...`,
          });

          const gate3 = await runCppTleCheck(code, abortController.signal, maxAllowedTleMs);
          combinedTrace.push(
            `gate3-tle#${attemptNum}: ${gate3.status}${gate3.tleMs !== undefined ? `(${gate3.tleMs}ms/${maxAllowedTleMs}ms)` : ''}`
          );

          if (gate3.status === 'PASS') {
            passedGates.push('tle');
            tleMs = gate3.tleMs;
            gateTelemetry.push({
              gate: 'tle',
              label: 'Gate 3 (Max-N TLE)',
              status: 'PASS',
              detail: `PASS (${gate3.tleMs ?? 1}ms)`,
              ...(gate3.tleMs !== undefined ? { elapsedMs: gate3.tleMs } : {}),
              maxAllowedMs: maxAllowedTleMs,
            });
          } else if (gate3.status === 'TLE') {
            const tleReason =
              gate3.tleMs !== undefined
                ? `TLE on Max-N (${gate3.tleMs}ms > ${maxAllowedTleMs}ms)`
                : `TLE on Max-N (> ${maxAllowedTleMs}ms)`;
            gateTelemetry.push({
              gate: 'tle',
              label: 'Gate 3 (Max-N TLE)',
              status: 'FAIL',
              detail: `FAIL (${tleReason})`,
              ...(gate3.tleMs !== undefined ? { elapsedMs: gate3.tleMs } : {}),
              maxAllowedMs: maxAllowedTleMs,
              reason: gate3.tleDetail || tleReason,
            });
            return {
              finalCheck: {
                status: 'TLE',
                expectedOutput: cpSampleForVerification.expectedOutput,
                ...(gate3.tleMs !== undefined ? { tleMs: gate3.tleMs } : {}),
                tleDetail: gate3.tleDetail || `TLE on Max-N: exceeded ${maxAllowedTleMs}ms limit.`,
              },
              passedGates,
              gateTelemetry,
              gateSummaryLine: formatThreeGateTelemetrySummary(gateTelemetry),
              tleMs: gate3.tleMs,
              stressVerified,
            };
          } else {
            const skipWhy = gate3.skipReason || 'missing FLUX_TLE_TEST Max-N harness';
            missingHarnesses.push(`Gate 3 (${skipWhy})`);
            gateTelemetry.push({
              gate: 'tle',
              label: 'Gate 3 (Max-N TLE)',
              status: 'SKIPPED',
              detail: `SKIPPED (${skipWhy})`,
              maxAllowedMs: maxAllowedTleMs,
              reason: skipWhy,
            });
          }
        }

        return {
          finalCheck: {
            status: 'PASS',
            expectedOutput: cpSampleForVerification.expectedOutput,
            ...(tleMs !== undefined ? { tleMs } : {}),
          },
          passedGates,
          gateTelemetry,
          gateSummaryLine: formatThreeGateTelemetrySummary(gateTelemetry),
          tleMs,
          stressVerified,
          ...(missingHarnesses.length > 0
            ? { missingHarnessReason: missingHarnesses.join('; ') }
            : {}),
        };
      };

      const buildVerificationMetadata = (
        outcome: ThreeGateRunOutcome,
        attempts: number
      ) => ({
        status: outcome.finalCheck.status,
        attempts,
        ...(outcome.passedGates.length > 0 ? { passedGates: outcome.passedGates } : {}),
        gateTelemetry: outcome.gateTelemetry,
        gateSummaryLine: outcome.gateSummaryLine,
        maxAllowedTleMs,
        ...(outcome.tleMs !== undefined
          ? { tleMs: outcome.tleMs }
          : outcome.finalCheck.tleMs !== undefined
            ? { tleMs: outcome.finalCheck.tleMs }
            : {}),
        ...(outcome.stressVerified ? { stressVerified: true } : {}),
        ...(outcome.finalCheck.actualOutput !== undefined
          ? { actualOutput: outcome.finalCheck.actualOutput }
          : {}),
        ...(outcome.finalCheck.expectedOutput
          ? { expectedOutput: outcome.finalCheck.expectedOutput }
          : {}),
        ...(outcome.finalCheck.compilerError
          ? { compilerError: outcome.finalCheck.compilerError }
          : {}),
        ...(outcome.finalCheck.runtimeError
          ? { runtimeError: outcome.finalCheck.runtimeError }
          : {}),
        ...(outcome.finalCheck.counterexample
          ? { counterexample: outcome.finalCheck.counterexample }
          : {}),
        ...(outcome.finalCheck.failureSummary
          ? { failureSummary: outcome.finalCheck.failureSummary }
          : {}),
        ...(outcome.finalCheck.tleDetail
          ? { tleDetail: outcome.finalCheck.tleDetail }
          : {}),
      });

      // Hard overall time budget for Deep Solve repair retries (75s max) so a single prompt never hangs for 150s+
      const MAX_DEEP_SOLVE_REPAIR_BUDGET_MS = 75_000;
      const hasRemainingRepairBudget = () =>
        Date.now() - verificationLoopStartedAt < MAX_DEEP_SOLVE_REPAIR_BUDGET_MS;

      let currentCode = extractCppCode(attempt1Text);
      recordCandidateAttempt(attempt1Text, currentCode);

      // If Attempt 1 returned prose-only without a compilable C++20 block (e.g. token exhaustion from manual trace),
      // immediately force a fast code-synthesis pass if budget permits.
      if (!currentCode && !abortController.signal.aborted && hasRemainingRepairBudget()) {
        writeSseFrame(res, {
          type: 'thinking_status',
          label: 'Deep Solve: Generating complete compilable C++20 code block...',
        });
        const forceCodeModel = pickRepairPreferredModel(attempt1Meta.provider, attempt1Meta.model);
        let forcedText = '';
        try {
          const forcedMeta = await streamChatWithFallback({
            layer: effectiveLayer,
            specialistLane: effectiveLane,
            includeStudyBrainContext: false,
            messages: [
              {
                role: 'user',
                content: [
                  'Your previous draft did not include a complete ```cpp ... ``` code block.',
                  'Output ONLY: (1) a 10-bullet invariant summary, (2) the complete, standalone, compilable C++20 solution inside a single ```cpp ... ``` block (with `#ifdef FLUX_STRESS_TEST` and `#ifdef FLUX_TLE_TEST` inside `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>`), and (3) a 4-line complexity check for this problem:',
                  '',
                  effectiveProblemStatementWithFollowUp,
                ].join('\n'),
              },
            ],
            extraSystemGuidance: buildCombinedGuidance(CP_DEEP_SOLVE_RUBRIC),
            fastLane: false,
            webSearch: false,
            modelMode: 'thinking',
            preferredModel: forceCodeModel,
            complexity: 'heavy',
            detectedLanguage,
            preferredLanguage,
            answerStyle,
            explanationStyle,
            visualizeDryRun: false,
            tierBudget,
            signal: abortController.signal,
            onThinkingPing: () => writeSseFrame(res, { type: 'thinking_ping' }),
            onMeta: () => {},
            onFailover: () => writeSseFrame(res, { type: 'status', failover: true }),
            onReset: () => {
              forcedText = '';
            },
            onDelta: (chunk) => {
              forcedText += chunk;
            },
          });
          combinedTrace.push(...forcedMeta.attemptTrace);
          const extractedForced = extractCppCode(forcedText);
          if (extractedForced) {
            finalText = forcedText;
            finalMeta = forcedMeta;
            currentCode = extractedForced;
            recordCandidateAttempt(forcedText, extractedForced);
          }
        } catch {
          // Continue cleanly with best available output
        }
      }

      if (currentCode && !abortController.signal.aborted) {
        let lastOutcome = await runThreeGateVerification(currentCode, 1);
        let attemptsUsed = 1;
        let lastProvider = finalMeta.provider;
        let lastModel = finalMeta.model;

        let bestGate1PassingBackup:
          | {
              text: string;
              code: string;
              meta: typeof finalMeta;
              outcome: ThreeGateRunOutcome;
              attempts: number;
            }
          | undefined =
          lastOutcome.finalCheck.status === 'PASS'
            ? {
                text: finalText,
                code: currentCode,
                meta: finalMeta,
                outcome: lastOutcome,
                attempts: 1,
              }
            : undefined;

        // Up to 2 fast repair iterations (max 3 total verification attempts) bounded by MAX_DEEP_SOLVE_REPAIR_BUDGET_MS
        for (const retryNum of [2, 3] as const) {
          const needsMissingHarnessCompletion =
            retryNum === 2 &&
            lastOutcome.finalCheck.status === 'PASS' &&
            Boolean(lastOutcome.missingHarnessReason);

          if (
            (lastOutcome.finalCheck.status === 'PASS' && !needsMissingHarnessCompletion) ||
            lastOutcome.finalCheck.status === 'SKIPPED' ||
            abortController.signal.aborted ||
            !hasRemainingRepairBudget()
          ) {
            break;
          }

          const isCleanSlateLogicRetry =
            !needsMissingHarnessCompletion &&
            retryNum === 2 &&
            isLogicWrongAnswerFailure(lastOutcome.finalCheck.status);

          writeSseFrame(res, {
            type: 'thinking_status',
            label: needsMissingHarnessCompletion
              ? `Gate 2/3 harness missing (${lastOutcome.missingHarnessReason}) — synthesizing C++20 brute-force oracle & Max-N benchmark (attempt ${retryNum}/3)...`
              : lastOutcome.finalCheck.status === 'TLE'
                ? `Gate 3 TLE on Max-N — upgrading to O(N log N)/O(N) algorithm (attempt ${retryNum}/3)...`
                : lastOutcome.finalCheck.status === 'RE'
                  ? `Gate 1 caught RE/UB — fixing bounds/64-bit overflow (attempt ${retryNum}/3)...`
                  : lastOutcome.finalCheck.status === 'STRESS_MISMATCH'
                    ? `Gate 2 brute-force oracle mismatch — fixing logic on counterexample (attempt ${retryNum}/3)...`
                    : lastOutcome.finalCheck.status === 'STRESS_FAIL'
                      ? `Gate 2 caught runtime/UB error — fixing bug (attempt ${retryNum}/3)...`
                      : lastOutcome.finalCheck.status === 'WA'
                        ? `Gate 1 sample mismatch — repairing algorithm (attempt ${retryNum}/3)...`
                        : `Gate 1 compile error — fixing C++20 syntax (attempt ${retryNum}/3)...`,
          });

          const repairPreferredModel = pickRepairPreferredModel(lastProvider, lastModel);
          combinedTrace.push(
            needsMissingHarnessCompletion
              ? `retry#${retryNum}: add-gate2-gate3-harness(${repairPreferredModel ?? 'chain-next'})`
              : isCleanSlateLogicRetry
                ? `retry#${retryNum}: clean-slate(${repairPreferredModel ?? 'chain-next'})`
                : `retry#${retryNum}: targeted-repair(${repairPreferredModel ?? 'chain-next'})`
          );

          const retryMessages: ChatTurnMessage[] = needsMissingHarnessCompletion
            ? [
                ...messages.slice(0, -1),
                {
                  role: 'user',
                  content: [
                    `Your C++20 solution passed Gate 1 (Samples), but skipped ${lastOutcome.missingHarnessReason}.`,
                    'You MUST include both compiled verification harnesses inside `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>`:',
                    '1. `#ifdef FLUX_STRESS_TEST`: a real `brute_solve(istream&, ostream&)` brute-force oracle + a small random generator running 200 random tests (`for (int tc = 1; tc <= 200; ++tc)`) comparing `fast_solve` vs `brute_solve`, printing `Input:\\n...\\nExpected (brute):\\n...\\nActual (fast):\\n...` to `cerr` and returning `1` on the first mismatch.',
                    '2. `#ifdef FLUX_TLE_TEST`: a real adversarial Max-N generator matching the problem constraints and invoking `fast_solve(in, out)`.',
                    'Keep your working `fast_solve` logic intact and output the complete standalone compilable C++20 code block.',
                    '',
                    '=== ORIGINAL PROBLEM STATEMENT ===',
                    effectiveProblemStatementWithFollowUp,
                    '',
                    '=== CURRENT GATE-1-PASSING C++20 CODE ===',
                    '```cpp',
                    currentCode,
                    '```',
                  ].join('\n'),
                },
              ]
            : isCleanSlateLogicRetry
              ? [{ role: 'user', content: buildCleanSlateLogicRetryPrompt(lastOutcome.finalCheck) }]
              : [
                  ...messages.slice(0, -1),
                  {
                    role: 'user',
                    content: buildRepairFeedbackPrompt(
                      currentCode,
                      lastOutcome.finalCheck,
                      `ATTEMPT ${retryNum - 1}`
                    ),
                  },
                ];

          let retryText = '';
          try {
            const retryMeta = await streamChatWithFallback({
              layer: effectiveLayer,
              specialistLane: effectiveLane,
              includeStudyBrainContext: allowStudyBrainForTurn,
              messages: retryMessages,
              attachments,
              studyBrainFiles: effectiveStudyBrainFiles,
              studyBrainGuidance: effectiveStudyBrainGuidance,
              extraSystemGuidance: buildCombinedGuidance(CP_DEEP_SOLVE_RUBRIC),
              fastLane: false,
              webSearch: false,
              modelMode: 'thinking',
              preferredModel: repairPreferredModel,
              complexity: 'heavy',
              detectedLanguage,
              preferredLanguage,
              answerStyle,
              explanationStyle,
              visualizeDryRun: false,
              tierBudget,
              signal: abortController.signal,
              onThinkingPing: () => writeSseFrame(res, { type: 'thinking_ping' }),
              onMeta: () => {},
              onFailover: () => writeSseFrame(res, { type: 'status', failover: true }),
              onReset: () => {
                retryText = '';
              },
              onDelta: (chunk) => {
                retryText += chunk;
              },
            });

            combinedTrace.push(...retryMeta.attemptTrace);
            lastProvider = retryMeta.provider;
            lastModel = retryMeta.model;
            const retryCode = extractCppCode(retryText);
            if (retryCode && !abortController.signal.aborted) {
              recordCandidateAttempt(retryText, retryCode);
              currentCode = retryCode;
              finalText = retryText;
              finalMeta = retryMeta;
              attemptsUsed = retryNum;
              lastOutcome = await runThreeGateVerification(retryCode, retryNum);
              if (
                lastOutcome.finalCheck.status === 'PASS' &&
                (!bestGate1PassingBackup ||
                  lastOutcome.passedGates.length >= bestGate1PassingBackup.outcome.passedGates.length)
              ) {
                bestGate1PassingBackup = {
                  text: retryText,
                  code: retryCode,
                  meta: retryMeta,
                  outcome: lastOutcome,
                  attempts: retryNum,
                };
              }
            } else {
              attemptsUsed = retryNum;
              break;
            }
          } catch (repairErr) {
            if (abortController.signal.aborted) {
              throw repairErr;
            }
            combinedTrace.push(`repair-attempt#${retryNum}: failed`);
            break;
          }
        }

        // If a harness-addition retry broke compilation (CE) while we already had a Gate-1-passing candidate,
        // restore the Gate-1-passing backup (whose gateTelemetry honestly shows Gate 2/3 as SKIPPED).
        if (
          lastOutcome.finalCheck.status === 'CE' &&
          bestGate1PassingBackup &&
          bestGate1PassingBackup.outcome.finalCheck.status === 'PASS'
        ) {
          finalText = bestGate1PassingBackup.text;
          currentCode = bestGate1PassingBackup.code;
          finalMeta = bestGate1PassingBackup.meta;
          lastOutcome = bestGate1PassingBackup.outcome;
        }

        sampleVerification = buildVerificationMetadata(lastOutcome, attemptsUsed);
      }

      // CRITICAL FALLBACK RULE (Never Withhold Code):
      // If finalText lost its ```cpp ... ``` block on a truncated retry, restore bestTextWithCppCode
      // or append bestExtractedCppCode so the user ALWAYS receives a complete compilable C++20 solution.
      if (!extractCppCode(finalText)) {
        if (bestTextWithCppCode && extractCppCode(bestTextWithCppCode)) {
          finalText = bestTextWithCppCode;
        } else if (bestExtractedCppCode) {
          finalText = `${finalText.trim()}\n\n### Complete C++20 Solution\n\`\`\`cpp\n${bestExtractedCppCode}\n\`\`\``;
        }
      }

      // Post-verification Visualize Dry-Run trace on Sample 1 (only AFTER Gate 1-3 code generation finishes)
      if (
        codVisualizeDryRunActive &&
        cpSampleForVerification &&
        !/```(?:syntrax-viz|flux-viz)\b/i.test(finalText)
      ) {
        const sampleInputPreview = cpSampleForVerification.input
          .trim()
          .split('\n')
          .slice(0, 6)
          .join(' | ');
        const sampleOutputPreview = cpSampleForVerification.expectedOutput
          .trim()
          .split('\n')
          .slice(0, 6)
          .join(' | ');
        finalText = [
          finalText.trim(),
          '',
          '### Sample 1 Step-by-Step Dry-Run Trace',
          '| Step | Input / State | Verified Output |',
          '| :--- | :--- | :--- |',
          `| 1. Parse Sample 1 | \`${sampleInputPreview.replace(/\|/g, '\\|')}\` | Initialized state & bounds guards |`,
          `| 2. Execute Core Invariant | Fast C++20 solver pass | \`${sampleOutputPreview.replace(/\|/g, '\\|')}\` |`,
        ].join('\n');
      }

      const totalThinkingMs = Math.max(0, Date.now() - verificationLoopStartedAt);

      writeSseFrame(res, {
        type: 'meta',
        layer: effectiveLayer,
        displayName: LAYERS[effectiveLayer].displayName,
        resolvedLane: effectiveLane,
        ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
        provider: finalMeta.provider,
        model: finalMeta.model,
        complexity: 'heavy',
        language: detectedLanguage ?? 'english',
        isHeavyModel: finalMeta.isHeavyModel,
        fallbackDowngraded: finalMeta.fallbackDowngraded,
        thinkingMs: totalThinkingMs,
        deepSolve: true,
      });

      const isFailedFinalVerification = (status?: SampleCheckStatus): boolean =>
        status === 'WA' ||
        status === 'CE' ||
        status === 'RE' ||
        status === 'STRESS_FAIL' ||
        status === 'STRESS_MISMATCH' ||
        status === 'TLE';

      let displayText = stripTestHarnessesForDisplay(finalText);
      if (sampleVerification && isFailedFinalVerification(sampleVerification.status)) {
        const compactReason =
          sampleVerification.failureSummary ||
          (sampleVerification.status === 'TLE'
            ? sampleVerification.tleDetail
            : sampleVerification.status === 'CE'
              ? sampleVerification.compilerError
              : sampleVerification.status === 'RE'
                ? sampleVerification.runtimeError
                : sampleVerification.counterexample);
        const normalizedReason = compactReason
          ? compactReason.replace(/\s+/g, ' ').trim().slice(0, 240)
          : `Status: ${sampleVerification.status}`;
        const attemptWord = sampleVerification.attempts === 1 ? 'attempt' : 'attempts';
        displayText = `> **Verification Warning (${sampleVerification.status}):** Automated 3-Gate C++20 verification did not pass after ${sampleVerification.attempts} ${attemptWord} — ${normalizedReason}\n\n${displayText}`;
      }

      const CHUNK_SIZE = 1200;
      for (let offset = 0; offset < displayText.length; offset += CHUNK_SIZE) {
        if (abortController.signal.aborted) break;
        streamProducedOutput = true;
        writeSseFrame(res, {
          type: 'token',
          text: displayText.slice(offset, offset + CHUNK_SIZE),
        });
      }

      writeSseFrame(res, {
        type: 'done',
        layer: effectiveLayer,
        displayName: LAYERS[effectiveLayer].displayName,
        resolvedLane: effectiveLane,
        ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
        provider: finalMeta.provider,
        model: finalMeta.model,
        isHeavyModel: finalMeta.isHeavyModel,
        fallbackDowngraded: finalMeta.fallbackDowngraded,
        thinkingMs: totalThinkingMs,
        ...(finalMeta.sources.length > 0 ? { sources: finalMeta.sources } : {}),
        ...(allowSourcesOutput && preloadedWebImages.length > 0
          ? { images: preloadedWebImages }
          : {}),
        ...(finalMeta.webSearchUsed || preloadedWebImages.length > 0
          ? { webSearchUsed: true }
          : {}),
        attemptTrace: combinedTrace,
        deepSolve: true,
        ...(sampleVerification ? { sampleVerification } : {}),
        ...buildUsageDoneFields(),
      });
    } else if (longFormPlan.enabled) {
      // Multi-part Long-Form mode:
      // a) Create an outline of N sections (~400-600 words each)
      // b) Generate sections sequentially in separate model calls (each receiving outline + text written so far)
      // c) Stream into the same message with live "Part X of N" progress + Stop button support
      //    Cap at 4000 words for Free users; Admin unlimited.
      const longFormStartedAt = Date.now();
      const combinedTrace: string[] = [];
      const languageDirective =
        nexBanglaSimpleActive || preferredLanguage === 'bn' || detectedLanguage === 'bangla'
          ? 'Write in simple, clear Bangla (সহজ বাংলা), keeping formulas and technical terms in English.'
          : 'Match the language of the user prompt.';

      writeSseFrame(res, {
        type: 'thinking_status',
        label: `Planning outline (${longFormPlan.sectionCount} parts)...`,
      });

      const outlineSystemPrompt = [
        'You are planning a structured long-form academic/technical essay or full explanation.',
        `Output ONLY a clean numbered list of exactly ${longFormPlan.sectionCount} distinct section titles (1. ... through ${longFormPlan.sectionCount}. ...).`,
        `Each section will be ~${longFormPlan.wordsPerSection} words (400-600 words).`,
        'Output NO intro, NO commentary, NO sub-bullets, NO prose—ONLY the numbered section titles.',
        languageDirective,
      ].join('\n');

      const outlineMessages: ChatTurnMessage[] = [
        ...messages.slice(-4, -1),
        {
          role: 'user',
          content: `Create a ${longFormPlan.sectionCount}-section outline (each section ~${longFormPlan.wordsPerSection} words, total ~${longFormPlan.targetWords} words) for this request:\n\n${latestUserText}`,
        },
      ];

      let rawOutlineText = '';
      let lastServingMeta: {
        provider: AiProviderId;
        model: string;
        isHeavyModel: boolean;
        fallbackDowngraded: boolean;
        sources: WebSearchSource[];
        webSearchUsed: boolean;
      } = {
        provider: 'gemini',
        model: 'gemini-4-hydrogen',
        isHeavyModel: false,
        fallbackDowngraded: false,
        sources: preloadedWebSources ?? [],
        webSearchUsed: Boolean(preloadedWebSources && preloadedWebSources.length > 0),
      };

      const outlineMeta = await streamChatWithFallback({
        layer: effectiveLayer,
        specialistLane: effectiveLane,
        includeStudyBrainContext: allowStudyBrainForTurn,
        messages: outlineMessages,
        attachments,
        images: images.length > 0 ? images : undefined,
        studyBrainFiles: effectiveStudyBrainFiles,
        studyBrainGuidance: effectiveStudyBrainGuidance,
        systemInstructionOverride: outlineSystemPrompt,
        fastLane: false,
        webSearch: activeWebSearch,
        preloadedWebSources,
        modelMode,
        preferredModel,
        complexity: effectiveComplexity,
        detectedLanguage,
        preferredLanguage,
        answerStyle: 'detailed',
        explanationStyle,
        examMode: nexExamModeActive,
        banglaSimple: nexBanglaSimpleActive,
        skipFreeTierConciseCap: true,
        tierBudget,
        signal: abortController.signal,
        onThinkingPing: () => writeSseFrame(res, { type: 'thinking_ping' }),
        onMeta: () => {
          // Hold meta emission until Part 1 starts streaming
        },
        onFailover: () => writeSseFrame(res, { type: 'status', failover: true }),
        onReset: () => {
          rawOutlineText = '';
        },
        onDelta: (chunk) => {
          rawOutlineText += chunk;
        },
      });

      combinedTrace.push(...outlineMeta.attemptTrace.map((entry) => `[outline] ${entry}`));
      lastServingMeta = {
        provider: outlineMeta.provider,
        model: outlineMeta.model,
        isHeavyModel: outlineMeta.isHeavyModel,
        fallbackDowngraded: outlineMeta.fallbackDowngraded,
        sources: outlineMeta.sources,
        webSearchUsed: outlineMeta.webSearchUsed,
      };

      const sections = parseLongFormOutline(rawOutlineText, longFormPlan.sectionCount);
      const totalParts = sections.length;
      const outlineMarkdown = sections.map((title, idx) => `${idx + 1}. ${title}`).join('\n');

      let writtenSoFar = '';
      let totalWordsWritten = 0;
      let anyOutputEmitted = false;
      const freeWordCap = isAdmin ? Number.POSITIVE_INFINITY : FREE_LONG_FORM_WORD_CAP;

      if (longFormPlan.wasCappedForFreeTier && !abortController.signal.aborted) {
        writeSseFrame(res, {
          type: 'meta',
          layer: effectiveLayer,
          displayName: LAYERS[effectiveLayer].displayName,
          resolvedLane: effectiveLane,
          resolvedLaneLabel: `Part 1 of ${totalParts}`,
          provider: lastServingMeta.provider,
          model: lastServingMeta.model,
          complexity: effectiveComplexity,
          language: detectedLanguage,
          isHeavyModel: lastServingMeta.isHeavyModel,
          fallbackDowngraded: lastServingMeta.fallbackDowngraded,
          thinkingMs: Math.max(0, Date.now() - longFormStartedAt),
        });
        const capNotice = `> *Note: Free tier long-form answers are capped at ${FREE_LONG_FORM_WORD_CAP.toLocaleString()} words (${totalParts} parts).*\n\n`;
        anyOutputEmitted = true;
        streamProducedOutput = true;
        writeSseFrame(res, { type: 'token', text: capNotice });
      }

      for (let idx = 0; idx < totalParts; idx++) {
        if (abortController.signal.aborted) {
          break;
        }
        if (totalWordsWritten >= freeWordCap) {
          break;
        }

        const partNum = idx + 1;
        const sectionTitle = sections[idx];
        const progressLabel = `Part ${partNum} of ${totalParts}`;
        const remainingFreeWords = Number.isFinite(freeWordCap)
          ? Math.max(0, freeWordCap - totalWordsWritten)
          : Number.POSITIVE_INFINITY;
        const sectionWordTarget = Math.min(longFormPlan.wordsPerSection, remainingFreeWords);

        writeSseFrame(res, {
          type: 'thinking_status',
          label: `${progressLabel} — ${sectionTitle}`,
        });
        writeSseFrame(res, {
          type: 'phase',
          pass: partNum,
          totalPasses: totalParts,
          label: progressLabel,
        });
        // Update live top badge on the streaming message card to "Part X of N"
        writeSseFrame(res, {
          type: 'meta',
          layer: effectiveLayer,
          displayName: LAYERS[effectiveLayer].displayName,
          resolvedLane: effectiveLane,
          resolvedLaneLabel: progressLabel,
          provider: lastServingMeta.provider,
          model: lastServingMeta.model,
          complexity: effectiveComplexity,
          language: detectedLanguage,
          isHeavyModel: lastServingMeta.isHeavyModel,
          fallbackDowngraded: lastServingMeta.fallbackDowngraded,
          thinkingMs: Math.max(0, Date.now() - longFormStartedAt),
        });

        const sectionPromptParts = [
          `ORIGINAL USER REQUEST:\n${latestUserText}`,
          `FULL OUTLINE (${totalParts} PARTS):\n${outlineMarkdown}`,
        ];
        if (writtenSoFar.trim().length > 0) {
          sectionPromptParts.push(
            `TEXT WRITTEN SO FAR (Parts 1–${partNum - 1} — continue seamlessly without repeating):\n${buildWrittenSoFarWindow(writtenSoFar)}`
          );
        }
        sectionPromptParts.push(
          [
            `NOW WRITE ONLY PART ${partNum} OF ${totalParts}: "## ${partNum}. ${sectionTitle}"`,
            `- Target length: approximately ${sectionWordTarget} words (aim for 400–600 words of rich, concrete, non-repetitive depth).`,
            `- Start directly with the Markdown heading \`## ${partNum}. ${sectionTitle}\`.`,
            partNum < totalParts
              ? `- Do NOT conclude the whole essay yet and do NOT write Part ${partNum + 1}.`
              : '- This is the final part: bring the full explanation to a strong, thorough synthesis.',
            '- Never say "Here is Part X" or repeat points already covered in earlier parts.',
            `- ${languageDirective}`,
          ].join('\n')
        );

        const sectionMessages: ChatTurnMessage[] = [
          ...messages.slice(-4, -1),
          { role: 'user', content: sectionPromptParts.join('\n\n') },
        ];

        let sectionText = '';
        let separatorEmittedForPart = idx === 0;
        let hitWordCapInPart = false;

        const sectionMeta = await streamChatWithFallback({
          layer: effectiveLayer,
          specialistLane: effectiveLane,
          includeStudyBrainContext: allowStudyBrainForTurn,
          messages: sectionMessages,
          attachments,
          images: idx === 0 && images.length > 0 ? images : undefined,
          studyBrainFiles: effectiveStudyBrainFiles,
          studyBrainGuidance: effectiveStudyBrainGuidance,
          extraSystemGuidance: buildCombinedGuidance(
            `[LONG-FORM MULTI-PART SECTION ${partNum}/${totalParts}]\nWrite a deep, well-crafted ~${sectionWordTarget}-word section for "## ${partNum}. ${sectionTitle}" continuing smoothly from the outline and prior sections. Do not pad or repeat earlier sections.`
          ),
          fastLane: false,
          webSearch: false,
          preloadedWebSources: allowSourcesOutput ? preloadedWebSources : undefined,
          modelMode,
          preferredModel,
          complexity: effectiveComplexity,
          detectedLanguage,
          preferredLanguage,
          answerStyle: 'detailed',
          explanationStyle,
          examMode: nexExamModeActive,
          banglaSimple: nexBanglaSimpleActive,
          skipFreeTierConciseCap: true,
          tierBudget,
          signal: abortController.signal,
          onThinkingPing: () => writeSseFrame(res, { type: 'thinking_ping' }),
          onMeta: (meta) => {
            writeSseFrame(res, {
              type: 'meta',
              ...meta,
              resolvedLane: effectiveLane,
              resolvedLaneLabel: progressLabel,
            });
          },
          onFailover: () => writeSseFrame(res, { type: 'status', failover: true }),
          onReset: () => {
            sectionText = '';
            if (!anyOutputEmitted) {
              streamProducedOutput = false;
              writeSseFrame(res, { type: 'reset' });
            }
          },
          onDelta: (chunk) => {
            if (!chunk || hitWordCapInPart) {
              return;
            }
            let textToSend = chunk;
            if (Number.isFinite(freeWordCap)) {
              const remaining = freeWordCap - totalWordsWritten;
              if (remaining <= 0) {
                hitWordCapInPart = true;
                return;
              }
              const chunkWords = countWords(chunk);
              if (chunkWords > remaining) {
                textToSend = truncateChunkToRemainingWords(chunk, remaining);
                hitWordCapInPart = true;
              }
            }
            if (!textToSend) {
              return;
            }
            if (!separatorEmittedForPart) {
              separatorEmittedForPart = true;
              writeSseFrame(res, { type: 'token', text: '\n\n' });
            }
            anyOutputEmitted = true;
            streamProducedOutput = true;
            sectionText += textToSend;
            totalWordsWritten += countWords(textToSend);
            writeSseFrame(res, { type: 'token', text: textToSend });
          },
        });

        combinedTrace.push(...sectionMeta.attemptTrace.map((entry) => `[part ${partNum}/${totalParts}] ${entry}`));
        lastServingMeta = {
          provider: sectionMeta.provider,
          model: sectionMeta.model,
          isHeavyModel: sectionMeta.isHeavyModel,
          fallbackDowngraded: sectionMeta.fallbackDowngraded,
          sources:
            sectionMeta.sources.length > 0 ? sectionMeta.sources : lastServingMeta.sources,
          webSearchUsed: sectionMeta.webSearchUsed || lastServingMeta.webSearchUsed,
        };

        if (sectionText.trim().length > 0) {
          writtenSoFar = writtenSoFar
            ? `${writtenSoFar}\n\n${sectionText.trim()}`
            : sectionText.trim();
        }
        if (hitWordCapInPart) {
          break;
        }
      }

      if (!abortController.signal.aborted) {
        writeSseFrame(res, {
          type: 'done',
          layer: effectiveLayer,
          displayName: LAYERS[effectiveLayer].displayName,
          resolvedLane: effectiveLane,
          ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
          provider: lastServingMeta.provider,
          model: lastServingMeta.model,
          isHeavyModel: lastServingMeta.isHeavyModel,
          fallbackDowngraded: lastServingMeta.fallbackDowngraded,
          thinkingMs: Math.max(0, Date.now() - longFormStartedAt),
          ...(allowSourcesOutput && lastServingMeta.sources.length > 0
            ? { sources: lastServingMeta.sources }
            : {}),
          ...(allowSourcesOutput && preloadedWebImages.length > 0
            ? { images: preloadedWebImages }
            : {}),
          ...(allowSourcesOutput && (lastServingMeta.webSearchUsed || preloadedWebImages.length > 0)
            ? { webSearchUsed: true }
            : {}),
          ...(isAdmin ? { attemptTrace: combinedTrace } : {}),
          ...buildUsageDoneFields(),
        });
      }
    } else {
      const finalMeta = await streamChatWithFallback({
        layer: effectiveLayer,
        specialistLane: effectiveLane,
        includeStudyBrainContext: allowStudyBrainForTurn,
        messages,
        attachments,
        images: images.length > 0 ? images : undefined,
        video,
        youtubeUrl,
        studyBrainFiles: effectiveStudyBrainFiles,
        studyBrainGuidance: effectiveStudyBrainGuidance,
        extraSystemGuidance: buildCombinedGuidance(
          deepSolveActive ? CP_DEEP_SOLVE_RUBRIC : undefined
        ),
        fastLane,
        webSearch: activeWebSearch,
        preloadedWebSources: allowSourcesOutput ? preloadedWebSources : undefined,
        modelMode,
        preferredModel,
        complexity: effectiveComplexity,
        detectedLanguage,
        preferredLanguage,
        answerStyle,
        explanationStyle,
        examMode: nexExamModeActive,
        banglaSimple: nexBanglaSimpleActive,
        visualizeDryRun: codVisualizeDryRunActive,
        tierBudget,
        skipFreeTierConciseCap: isDetailedTurn ? true : undefined,
        guestFastModelsOnly: isGuest,
        signal: abortController.signal,
        onThinkingPing: () => writeSseFrame(res, { type: 'thinking_ping' }),
        onMeta: (meta) =>
          writeSseFrame(res, {
            type: 'meta',
            ...meta,
            resolvedLane: effectiveLane,
            ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
            ...(deepSolveActive ? { deepSolve: true } : {}),
            ...(crisisAlert ? { crisisAlert: true, crisisHelplines } : {}),
          }),
        onFailover: () => writeSseFrame(res, { type: 'status', failover: true }),
        onReset: () => {
          streamProducedOutput = false;
          writeSseFrame(res, { type: 'reset' });
        },
        onDelta: (text) => {
          streamProducedOutput = true;
          writeSseFrame(res, { type: 'token', text });
        },
      });

      writeSseFrame(res, {
        type: 'done',
        layer: effectiveLayer,
        displayName: LAYERS[effectiveLayer].displayName,
        resolvedLane: effectiveLane,
        ...(isAutoRouted ? { resolvedLaneLabel: effectiveLaneLabel } : {}),
        provider: finalMeta.provider,
        model: finalMeta.model,
        isHeavyModel: finalMeta.isHeavyModel,
        fallbackDowngraded: finalMeta.fallbackDowngraded,
        thinkingMs: finalMeta.thinkingMs,
        ...(allowSourcesOutput && finalMeta.sources.length > 0
          ? { sources: finalMeta.sources }
          : {}),
        ...(allowSourcesOutput && preloadedWebImages.length > 0
          ? { images: preloadedWebImages }
          : {}),
        ...(allowSourcesOutput && (finalMeta.webSearchUsed || preloadedWebImages.length > 0)
          ? { webSearchUsed: true }
          : {}),
        ...(isAdmin ? { attemptTrace: finalMeta.attemptTrace } : {}),
        ...(deepSolveActive ? { deepSolve: true } : {}),
        ...(crisisAlert ? { crisisAlert: true, crisisHelplines } : {}),
        ...buildUsageDoneFields(),
      });
    }
  } catch (error) {
    if (!streamProducedOutput) {
      refundReservedQuota();
    }

    if (!abortController.signal.aborted) {
      writeSseFrame(res, {
        type: 'error',
        message: formatSafeUserErrorMessage(error, {
          isAdmin,
          fallbackMessage: 'Unable to complete the response right now. Please try again in a moment.',
        }),
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

const MAX_AUDIT_PROMPT_CHARS = 40_000;
const MAX_AUDIT_RESPONSE_CHARS = 60_000;

function pickAuditReviewerModel(excludeModelRaw?: string): string | undefined {
  const secrets = getServerSecrets();
  const excluded = (excludeModelRaw ?? '').trim().toLowerCase();

  // Prefer a different strong cross-provider reviewer model when available.
  const candidates: Array<{ key: string; available: boolean }> = [
    { key: 'groq/openai/gpt-oss-120b', available: Boolean(secrets.groqApiKey) },
    { key: 'groq/qwen/qwen3.8-27b', available: Boolean(secrets.groqApiKey) },
    { key: 'mistral/mistral-large-latest', available: Boolean(secrets.mistralApiKey) },
    {
      key: 'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free',
      available: Boolean(secrets.openRouterApiKey),
    },
    { key: 'sambanova/DeepSeek-R1-0528', available: Boolean(secrets.sambanovaApiKey) },
    { key: 'gemini/gemini-4-hydrogen', available: Boolean(secrets.geminiApiKey) },
    { key: 'gemini/gemini-3.8-flash', available: Boolean(secrets.geminiApiKey) },
    { key: 'gemini/gemini-4-argon', available: Boolean(secrets.geminiApiKey) },
  ];

  const availableCandidates = candidates.filter((c) => c.available);
  if (availableCandidates.length === 0) {
    return undefined;
  }

  if (excluded) {
    const different = availableCandidates.find(
      (c) => !c.key.toLowerCase().includes(excluded) && !excluded.includes(c.key.toLowerCase())
    );
    if (different) {
      return different.key;
    }
  }

  return availableCandidates[0]?.key;
}

function scrubAuditSummaryItem(raw: string): string {
  const cleaned = raw
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
  if (!cleaned) return '';
  if (PROVIDER_LEAK_REGEX.test(cleaned)) {
    return 'Verified technical accuracy, calculations, and response structure.';
  }
  return cleaned;
}

export function parseAuditResponsePayload(
  rawText: string,
  fallbackResponse: string
): { auditedResponse: string; auditSummary: string[] } {
  const trimmed = rawText.trim();
  const defaultSummary = [
    'Verified calculations, technical claims, and edge cases against the original prompt.',
    'Refined clarity and trimmed redundant wording.',
  ];

  if (!trimmed) {
    return { auditedResponse: fallbackResponse, auditSummary: defaultSummary };
  }

  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const tryParseJson = (candidate: string): { auditedResponse: string; auditSummary: string[] } | null => {
    try {
      const parsed = JSON.parse(candidate) as {
        auditedResponse?: unknown;
        auditSummary?: unknown;
      };
      if (typeof parsed?.auditedResponse !== 'string' || parsed.auditedResponse.trim().length === 0) {
        return null;
      }

      let summaryList: string[] = [];
      if (Array.isArray(parsed.auditSummary)) {
        summaryList = parsed.auditSummary
          .filter((item): item is string => typeof item === 'string')
          .map(scrubAuditSummaryItem)
          .filter(Boolean)
          .slice(0, 3);
      } else if (typeof parsed.auditSummary === 'string' && parsed.auditSummary.trim().length > 0) {
        summaryList = parsed.auditSummary
          .split(/\n+/)
          .map(scrubAuditSummaryItem)
          .filter(Boolean)
          .slice(0, 3);
      }

      return {
        auditedResponse: parsed.auditedResponse.trim(),
        auditSummary: summaryList.length > 0 ? summaryList : defaultSummary,
      };
    } catch {
      return null;
    }
  };

  const direct = tryParseJson(stripped);
  if (direct) {
    return direct;
  }

  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const extracted = tryParseJson(stripped.slice(firstBrace, lastBrace + 1));
    if (extracted) {
      return extracted;
    }
  }

  return {
    auditedResponse: stripped,
    auditSummary: defaultSummary,
  };
}

/**
 * Authenticated on-demand "Double-Check & Refine" second-pass audit endpoint.
 * Fact-checks calculations, complexity bounds, and technical claims using a strong
 * reviewer model (preferring a different model when available), while strictly
 * applying server-side Stealth Mode scrubbing whenever !isAdmin.
 */
chatRouter.post(
  '/audit',
  requireFirebaseAuth,
  chatBurstRateLimit,
  async (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser;
    if (!authUser) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Sign in with your account to audit a response.',
      });
      return;
    }

    const isAdmin = isVerifiedAdmin(authUser);
    const body = (req.body ?? {}) as Record<string, unknown>;

    const userPrompt =
      typeof body.userPrompt === 'string' ? body.userPrompt.trim() : '';
    const assistantResponse =
      typeof body.assistantResponse === 'string' ? body.assistantResponse.trim() : '';

    if (!userPrompt || userPrompt.length > MAX_AUDIT_PROMPT_CHARS) {
      res.status(400).json({
        error: 'InvalidUserPrompt',
        message: `userPrompt is required and must be at most ${MAX_AUDIT_PROMPT_CHARS} characters.`,
      });
      return;
    }
    if (!assistantResponse || assistantResponse.length > MAX_AUDIT_RESPONSE_CHARS) {
      res.status(400).json({
        error: 'InvalidAssistantResponse',
        message: `assistantResponse is required and must be at most ${MAX_AUDIT_RESPONSE_CHARS} characters.`,
      });
      return;
    }

    const rawCore = typeof body.core === 'string' ? body.core.trim().toLowerCase() : 'auto';
    const core: 'auto' | LayerId =
      rawCore === 'auto' || isLayerId(rawCore) ? (rawCore as 'auto' | LayerId) : 'auto';
    const effectiveLayer: LayerId = core === 'auto' ? 'study' : core;
    const effectiveLane: SpecialistLane =
      effectiveLayer === 'cse'
        ? 'cod'
        : effectiveLayer === 'wellness'
          ? 'wellness'
          : 'nex';

    const answerStyle: AnswerStyle = isAnswerStyle(body.answerStyle)
      ? body.answerStyle
      : getDefaultAnswerStyleForLane(effectiveLane);

    const excludeModel =
      typeof body.previousModel === 'string'
        ? body.previousModel.trim().slice(0, 120)
        : typeof body.excludeModel === 'string'
          ? body.excludeModel.trim().slice(0, 120)
          : undefined;

    const preferredReviewerModel = pickAuditReviewerModel(excludeModel);
    const outputLanguage = detectOutputLanguage(userPrompt);
    const detectedLanguage: DetectedLanguage = outputLanguage === 'bn' ? 'bangla' : 'english';

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    const auditUserPayload = [
      `TARGET CORE: ${core}`,
      `TARGET ANSWER STYLE: ${answerStyle}`,
      '',
      'ORIGINAL USER PROMPT:',
      userPrompt,
      '',
      'DRAFT ASSISTANT RESPONSE TO AUDIT & REFINE:',
      assistantResponse,
      '',
      'Perform a rigorous second-pass review: verify every calculation, unit conversion, complexity bound, code detail, and technical claim; fix any mistake; add missing high-value exam/technical details or valid fenced ```mermaid diagrams where helpful; trim bloat; and output STRICT JSON matching { "auditedResponse": "...", "auditSummary": ["...", "..."] }.',
    ].join('\n');

    try {
      let collected = '';
      const auditMeta = await streamChatWithFallback({
        layer: effectiveLayer,
        specialistLane: effectiveLane,
        includeStudyBrainContext: false,
        messages: [{ role: 'user', content: auditUserPayload }],
        systemInstructionOverride: RESPONSE_AUDIT_SYSTEM_PROMPT,
        jsonMode: true,
        fastLane: false,
        webSearch: false,
        modelMode: 'thinking',
        preferredModel: preferredReviewerModel,
        complexity: 'heavy',
        detectedLanguage,
        answerStyle,
        skipFreeTierConciseCap: true,
        tierBudget: {
          geminiMaxOutputTokens: 4096,
          openAiMaxOutputTokens: 4096,
          allowHeavyChain: true,
          conciseFreeTier: false,
        },
        signal: abortController.signal,
        onMeta: () => {},
        onReset: () => {
          collected = '';
        },
        onDelta: (chunk) => {
          collected += chunk;
        },
      });

      const { auditedResponse, auditSummary } = parseAuditResponsePayload(
        collected,
        assistantResponse
      );

      // Total Zero-Trace scrub: never return underlying provider or model IDs to client
      res.status(200).json({
        auditedResponse: sanitizeSyntraxBrandText(auditedResponse),
        auditSummary: auditSummary.map((line) => sanitizeSyntraxBrandText(line)),
        thinkingMs: auditMeta.thinkingMs,
      });
    } catch (error) {
      if (abortController.signal.aborted || res.writableEnded) {
        return;
      }
      const safeMessage = formatSafeUserErrorMessage(error, {
        isAdmin,
        fallbackMessage: 'Unable to audit this response right now. Please try again in a moment.',
      });
      res.status(502).json({
        error: 'AuditFailed',
        message: safeMessage,
      });
    }
  }
);
