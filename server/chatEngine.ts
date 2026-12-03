import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildCoreSystemPrompt,
  buildIsolatedLaneSystemPrompt,
  PDF_VISION_QUESTION_EXTRACTOR_PROMPT,
  PROMPTS,
  type AnswerStyle,
  type ExplanationStyle,
  type SpecialistLaneId,
} from '../config/prompts.ts';
import {
  LAYERS,
  MODEL_CHAINS,
  isAiProviderId,
  isLayerId,
  type AiProviderId,
  type LayerId,
  type PreferredLanguageOption,
} from '../config/settings.ts';
import { detectOutputLanguage } from '../core/banglaText.ts';
import { getServerSecrets, type ServerSecrets } from './env.ts';
import { getModelCheckReport } from './modelCheck.ts';
import type { TierTokenBudget } from './tierService.ts';

export type DetectedLanguage = 'english' | 'bangla' | 'banglish';
export type RequestComplexity = 'standard' | 'heavy';

export interface RouteIntentResult {
  layer: LayerId;
  language: DetectedLanguage;
  complexity: RequestComplexity;
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatContextAttachment {
  type: 'github' | 'web' | 'drive' | 'study_brain' | 'pdf_question' | 'pdf_book';
  label: string;
  sourceUrl?: string;
  content: string;
}

export type ChatImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type ChatVideoMimeType = 'video/mp4' | 'video/webm' | 'video/quicktime';
export type ModelSelectionMode = 'auto' | 'fast' | 'thinking';

export interface ChatImageAttachment {
  name?: string;
  mimeType: ChatImageMimeType;
  base64Data: string;
}

export interface ChatVideoAttachment {
  name?: string;
  mimeType: ChatVideoMimeType;
  base64Data: string;
}

export interface StudyBrainChatFileRef {
  id?: string;
  title: string;
  subjectTag?: string;
  fileType?: string;
  charCount?: number;
  pageCount?: number;
  chunkCount?: number;
  tocOutline?: string[];
}

export interface WebSearchSource {
  title: string;
  url: string;
}

export interface StreamChatParams {
  layer: LayerId;
  messages: ChatTurnMessage[];
  attachments?: ChatContextAttachment[];
  images?: ChatImageAttachment[];
  video?: ChatVideoAttachment;
  youtubeUrl?: string;
  studyBrainFiles?: StudyBrainChatFileRef[];
  studyBrainGuidance?: string;
  extraSystemGuidance?: string;
  systemInstructionOverride?: string;
  specialistLane?: SpecialistLaneId;
  includeStudyBrainContext?: boolean;
  jsonMode?: boolean;
  fastLane?: boolean;
  webSearch?: boolean;
  preloadedWebSources?: WebSearchSource[];
  modelMode?: ModelSelectionMode;
  preferredModel?: string;
  complexity: RequestComplexity;
  detectedLanguage?: DetectedLanguage;
  preferredLanguage?: PreferredLanguageOption;
  answerStyle?: AnswerStyle;
  explanationStyle?: ExplanationStyle;
  examMode?: boolean;
  banglaSimple?: boolean;
  visualizeDryRun?: boolean;
  skipFreeTierConciseCap?: boolean;
  tierBudget?: TierTokenBudget;
  guestFastModelsOnly?: boolean;
  signal?: AbortSignal;
  onMeta: (meta: {
    layer: LayerId;
    displayName: string;
    provider: AiProviderId;
    model: string;
    complexity: RequestComplexity;
    language: DetectedLanguage;
    isHeavyModel: boolean;
    fallbackDowngraded: boolean;
    thinkingMs: number;
  }) => void;
  onThinkingPing?: () => void;
  onFailover?: () => void;
  onReset?: () => void;
  onDelta: (text: string) => void;
}

interface ProviderAttempt {
  provider: AiProviderId;
  model: string;
  isHeavy: boolean;
  isHeavyModel: boolean;
  heavyTimeoutEligible: boolean;
}

type FailoverReasonCode =
  | '503_unavailable'
  | '500_server_error'
  | '502_bad_gateway'
  | '504_gateway_timeout'
  | '429_rate_limit'
  | '413_too_large'
  | '402_payment_required'
  | '404_model_unavailable'
  | '400_bad_request'
  | '401_invalid_key'
  | '403_auth_rejected'
  | '422_unprocessable'
  | 'network_error'
  | `http_${number}`
  | 'first_token_timeout_5s'
  | 'first_token_timeout_10s'
  | 'first_token_timeout_15s'
  | 'first_token_timeout_20s'
  | 'first_token_timeout_22s'
  | 'first_token_timeout_25s'
  | 'first_token_timeout_35s'
  | 'first_token_timeout_45s'
  | 'first_token_timeout_60s'
  | 'thinking_cap_timeout_20s'
  | 'thinking_cap_timeout_35s'
  | 'thinking_cap_timeout_65s'
  | 'thinking_cap_timeout_75s'
  | 'thinking_cap_timeout_120s'
  | 'mid_stream_stall_15s'
  | 'router_timeout_7s'
  | 'empty_length_cap'
  | 'empty_response'
  | 'model_refusal'
  | 'request_aborted';

const MODEL_REFUSAL_PATTERNS: readonly RegExp[] = [
  /\bi['’]?m\s+sorry,?\s+but\s+i\s+(?:can(?:'|’)?t|cannot|am\s+(?:not\s+able|unable))\b/i,
  /\bi\s+apologize,?\s+but\s+i\s+(?:can(?:'|’)?t|cannot|am\s+(?:not\s+able|unable))\b/i,
  /\b(?:not\s+able|unable)\s+to\s+(?:provide|give|generate|write|solve|complete)\s+(?:a\s+|the\s+)?(?:solution|code|answer|problem)\b/i,
  /\bi\s+am\s+not\s+equipped\b|\bi['’]?m\s+not\s+equipped\b/i,
  /\bi\s+(?:can(?:'|’)?t|cannot)\s+(?:provide|assist\s+with|help\s+with|solve|fulfill|complete)\s+(?:this|that)\s+(?:request|problem|solution|task)\b/i,
  /\bas\s+an\s+ai(?:\s+language\s+model)?,?\s+i\s+(?:can(?:'|’)?t|cannot|am\s+(?:unable|not\s+able))\b/i,
  /\bi\s+(?:can(?:'|’)?t|cannot)\s+(?:write|solve|answer)\s+(?:this|that)\s+(?:for\s+you|right\s+now)\b/i,
];

const REFUSAL_PREFIX_BUFFER_CHARS = 280;

/**
 * Detects unhelpful model refusals in technical lanes (cod / nex) so we never show
 * a bad refusal to the user and instead rotate to the next healthy model.
 */
export function isModelRefusal(text: string): boolean {
  const trimmed = (text ?? '').trim();
  if (!trimmed) {
    return false;
  }
  const hasSubstantialCodeBlock = /```[\s\S]{40,}```/.test(trimmed);
  const opening = trimmed.slice(0, 350);
  const openingRefuses = MODEL_REFUSAL_PATTERNS.some((rx) => rx.test(opening));
  if (openingRefuses && !hasSubstantialCodeBlock) {
    return true;
  }
  if (trimmed.length <= 900 && !hasSubstantialCodeBlock) {
    return MODEL_REFUSAL_PATTERNS.some((rx) => rx.test(trimmed));
  }
  return false;
}

/**
 * Formats a failover reason into a concise human-readable label (without colons
 * so Trace pill `model: reason` splitting with lastIndexOf(':') always stays exact).
 */
export function formatFailoverReasonForTrace(reasonCode: FailoverReasonCode): string {
  switch (reasonCode) {
    case '429_rate_limit':
      return '429 quota';
    case '402_payment_required':
      return '402 billing quota';
    case '401_invalid_key':
      return '401 invalid key';
    case '403_auth_rejected':
      return '403 auth rejected';
    case '404_model_unavailable':
      return '404 model unavailable';
    case '413_too_large':
      return '413 payload too large';
    case '400_bad_request':
      return '400 bad request';
    case '422_unprocessable':
      return '422 unprocessable';
    case '503_unavailable':
      return '503 overloaded';
    case '500_server_error':
      return '500 server error';
    case '502_bad_gateway':
      return '502 bad gateway';
    case '504_gateway_timeout':
      return '504 timeout';
    case 'first_token_timeout_5s':
      return 'timeout (5s)';
    case 'first_token_timeout_10s':
      return 'timeout (10s)';
    case 'first_token_timeout_15s':
      return 'timeout (15s)';
    case 'first_token_timeout_20s':
      return 'timeout (20s)';
    case 'first_token_timeout_22s':
      return 'timeout (22s)';
    case 'first_token_timeout_25s':
      return 'timeout (25s)';
    case 'first_token_timeout_35s':
      return 'timeout (35s)';
    case 'first_token_timeout_45s':
      return 'timeout (45s)';
    case 'first_token_timeout_60s':
      return 'timeout (60s)';
    case 'thinking_cap_timeout_20s':
      return 'timeout (20s thinking cap)';
    case 'thinking_cap_timeout_35s':
      return 'timeout (35s thinking cap)';
    case 'thinking_cap_timeout_65s':
      return 'timeout (65s thinking cap)';
    case 'thinking_cap_timeout_75s':
      return 'timeout (75s thinking cap)';
    case 'thinking_cap_timeout_120s':
      return 'timeout (120s thinking cap)';
    case 'mid_stream_stall_15s':
      return 'timeout (15s stall)';
    case 'router_timeout_7s':
      return 'timeout (7s router)';
    case 'model_refusal':
      return 'refusal (rotated)';
    case 'empty_response':
      return 'empty response';
    case 'empty_length_cap':
      return 'length cap (empty)';
    case 'network_error':
      return 'network error';
    case 'request_aborted':
      return 'aborted';
    default:
      return reasonCode.replace(/_/g, ' ');
  }
}

class StreamFailoverError extends Error {
  readonly reasonCode: FailoverReasonCode;
  readonly cooldownEligible: boolean;
  readonly detail?: string;

  constructor(reasonCode: FailoverReasonCode, cooldownEligible = true, detail?: string) {
    super(reasonCode);
    this.name = 'StreamFailoverError';
    this.reasonCode = reasonCode;
    this.cooldownEligible = cooldownEligible;
    this.detail = detail;
  }
}

const STANDARD_GEMINI_FIRST_TOKEN_TIMEOUT_MS = 15_000;
const HEAVY_PROMPT_GEMINI_FIRST_TOKEN_TIMEOUT_MS = 25_000;
const EXTERNAL_FALLBACK_MAX_TIMEOUT_MS = 20_000;
const ZAI_FIRST_TOKEN_TIMEOUT_MS = 20_000;
const STANDARD_FALLBACK_FIRST_TOKEN_TIMEOUT_MS = 15_000;
const HEAVY_REASONING_FIRST_TOKEN_TIMEOUT_MS = 35_000;
const SHORT_HEAVY_THINKING_CAP_MS = 35_000;
const HEAVY_THINKING_TOTAL_CAP_MS = 65_000;
const STANDARD_THINKING_TOTAL_CAP_MS = 35_000;
const THINKING_PING_THROTTLE_MS = 2_000;
const MID_STREAM_STALL_TIMEOUT_MS = 15_000;
const ROUTER_TIMEOUT_MS = 7_000;
const SINGLE_TIMEOUT_COOLDOWN_MS = 300_000;
const TIMEOUT_MODEL_COOLDOWN_MS = 300_000;
const TRANSIENT_MODEL_COOLDOWN_MS = 45_000;
const RATE_LIMIT_429_COOLDOWN_MS = 45_000;
const MODEL_404_SESSION_BLACKLIST_MS = 12 * 60 * 60_000;
const MAX_CONSECUTIVE_GEMINI_FAILURES_PER_REQUEST = 2;
const MAX_COD_DEEP_SOLVE_MODEL_ATTEMPTS = 5;
const CONSECUTIVE_TIMEOUT_WINDOW_MS = 600_000;
const AUTH_OR_PAYMENT_COOLDOWN_MS = 1_800_000;
const MODEL_COOLDOWN_SECONDS = Math.round(TRANSIENT_MODEL_COOLDOWN_MS / 1000);
const MAX_SLIDING_WINDOW_MESSAGES = 12;
const OPENAI_MAX_PROMPT_CHARS = 56_000;
const GEMINI_MAX_ATTACHMENTS_CHARS = 90_000;
const OPENAI_MAX_ATTACHMENTS_CHARS = 36_000;
const GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS = 4_500;
const GROQ_ON_DEMAND_COMPACT_TARGET_TOKENS = 4_200;
const GROQ_ON_DEMAND_COMPACT_MAX_CHARS = Math.floor(GROQ_ON_DEMAND_COMPACT_TARGET_TOKENS * 3.2);
const COD_FALLBACK_TARGET_TOKENS = 8_500;
const COD_FALLBACK_TARGET_MAX_CHARS = Math.floor(COD_FALLBACK_TARGET_TOKENS * 3.5);
const MAX_GEMINI_SINGLE_IMAGE_BASE64_CHARS = 1_200_000;
const MAX_GEMINI_TOTAL_IMAGES_BASE64_CHARS = 2_400_000;
const DEFAULT_GEMINI_MAX_TOKENS = 8192;
const BRIEF_GEMINI_MAX_TOKENS = 2048;
const NORMAL_GEMINI_MAX_TOKENS = 6144;
const DETAILED_GEMINI_MAX_TOKENS = 8192;
const HEAVY_GEMINI_MAX_OUTPUT_TOKENS = 16_384;
const STANDARD_OPENAI_MAX_TOKENS = 8192;
const BRIEF_OPENAI_MAX_TOKENS = 1536;
const NORMAL_OPENAI_MAX_TOKENS = 4096;
const DETAILED_OPENAI_MAX_TOKENS = 8192;
const CLOUDFLARE_DETAILED_MAX_TOKENS = 6144;
const CASUAL_FAST_LANE_MAX_TOKENS = 4096;
const HEAVY_OPENAI_MAX_TOKENS = 16_384;
const HEAVY_GROQ_MAX_COMPLETION_TOKENS = 16_384;
const STANDARD_GROQ_MAX_COMPLETION_TOKENS = 4_096;
const HEAVY_OPENROUTER_FLAGSHIP_MAX_TOKENS = 32_000;
const HEAVY_OPENROUTER_MAX_TOKENS = 16_000;
const HEAVY_ZAI_MAX_TOKENS = 16_384;
const HEAVY_COHERE_REASONING_MAX_TOKENS = 32_000;
const COHERE_COMMAND_A_03_MAX_TOKENS = 7_500;
const MAX_WEB_SEARCH_SOURCES = 6;
const FAST_LANE_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
] as const;
const RELIABLE_GEMINI_FLASH_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
] as const;

const GROQ_HEAVY_REASONING_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
] as const;

const GROQ_QWEN_REASONING_MODEL = 'qwen/qwen3.8-27b';

const GROQ_GPT_OSS_MODELS = new Set<string>([
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
]);

const GROQ_FREE_ON_DEMAND_MODELS = new Set<string>([
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
]);

const HIGH_CONTEXT_PROVIDERS = new Set<AiProviderId>([
  'gemini',
  'openrouter',
  'zai',
  'mistral',
  'cohere',
  'sambanova',
]);

const SHORT_THINKING_CAP_HEAVY_MODELS = new Set<string>([
  'openrouter/openrouter/free',
  'openrouter/baidu/ernie-5.5-flash-preview:free',
  'cohere/command-a-plus-05-2026',
]);

const COHERE_HEAVY_MODELS = [
  'command-a-reasoning-08-2025',
  'command-a-plus-05-2026',
] as const;

const HEAVY_MODEL_SET = new Set<string>(MODEL_CHAINS.geminiHeavyReasoning);

/**
 * Heavy-reasoning models eligible for extended reasoning and counted as non-downgraded
 * heavy-reasoning completions.
 */
const TRUE_HEAVY_EXTERNAL_MODELS = new Set<string>([
  'groq/openai/gpt-oss-120b',
  'groq/qwen/qwen3.8-27b',
  'mistral/codestral-latest',
  'mistral/mistral-large-latest',
  'zai/glm-4.7-flash',
  'openrouter/nvidia/nemotron-3-ultra-550b-a55b:free',
  'openrouter/baidu/ernie-5.5-flash-preview:free',
  'openrouter/nvidia/nemotron-3.5-super-vl:free',
  'cohere/command-a-reasoning-08-2025',
  'cloudflare/@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
  'cloudflare/@cf/openai/gpt-oss-120b',
  'sambanova/GLM-5.3',
]);

function isTrueHeavyReasoningModel(provider: AiProviderId, model: string): boolean {
  if (provider === 'gemini') {
    return HEAVY_MODEL_SET.has(model);
  }
  return TRUE_HEAVY_EXTERNAL_MODELS.has(`${provider}/${model}`);
}

/**
 * Vision-capable external OpenAI-compatible models that accept
 * `content: [{ type: "text" }, { type: "image_url" }]` payloads cleanly.
 * Text-only external models are skipped automatically when images are attached.
 */
const VISION_CAPABLE_EXTERNAL_ATTEMPTS: readonly {
  provider: Exclude<AiProviderId, 'gemini'>;
  model: string;
}[] = [
  { provider: 'mistral', model: 'mistral-large-latest' },
  { provider: 'mistral', model: 'mistral-small-latest' },
  { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' },
  { provider: 'openrouter', model: 'google/gemma-4-31b-it:free' },
  { provider: 'sambanova', model: 'gemma-4-31B-it' },
] as const;

const VISION_CAPABLE_EXTERNAL_MODELS = new Set<string>(
  VISION_CAPABLE_EXTERNAL_ATTEMPTS.map((entry) => `${entry.provider}/${entry.model}`)
);

function isVisionCapableAttempt(attempt: ProviderAttempt): boolean {
  if (attempt.provider === 'gemini') {
    return true;
  }
  return VISION_CAPABLE_EXTERNAL_MODELS.has(`${attempt.provider}/${attempt.model}`);
}

/**
 * Deterministic detector for competitive programming problems, hard DSA tasks,
 * and multi-file architecture prompts so heavy-reasoning Gemini 4 routing never misses them.
 */
const HEAVY_CP_DSA_REGEX =
  /\b(codeforces|atcoder|leetcode\s+hard|icpc|segment\s*tree|fenwick|binary\s+indexed\s+tree|lazy\s+propagation|heavy[\s-]light|hld|centroid\s+decomposition|dsu\s+on\s+tree|euler\s+tour|lca|lowest\s+common\s+ancestor|tarjan|kosaraju|dijkstra|bellman[\s-]ford|floyd[\s-]warshall|max[\s-]?flow|min[\s-]?cut|dinic|bipartite\s+matching|suffix\s+automaton|suffix\s+array|aho[\s-]corasick|kmp|z[\s-]algorithm|manacher|dynamic\s+programming|bitmask\s+dp|digit\s+dp|tree\s+dp|sos\s+dp|convex\s+hull\s+trick|cht|li\s+chao|mo'?s\s+algorithm|offline\s+quer(?:y|ies)|sqrt\s+decomposition|combinatorics|inclusion[\s-]exclusion|modular\s+inverse|ntt|fft|number\s+theory|chinese\s+remainder|game\s+theory|grundy|nim\s+game|treap|splay\s+tree|persistent\s+segment|time\s+limit\s+per\s+test|memory\s+limit\s+per\s+test|10\^5|10\^6|10\^9|2\s*\*\s*10\^5|modulo\s+10\^9|998244353|multi[\s-]file\s+architecture|system\s+architecture|full[\s-]stack\s+architecture|prove\s+that|mathematical\s+proof)\b/i;

export function isHeuristicHeavyPrompt(text: string): boolean {
  if (HEAVY_CP_DSA_REGEX.test(text)) {
    return true;
  }
  // Very large coding / problem-statement pastes (> 2200 chars with constraints or code blocks)
  if (
    text.length >= 2200 &&
    (/#include|int\s+main|vector<|def\s+\w+\(|function\s+\w+|input[\s\S]{0,120}output/i.test(text) ||
      /constraints|test\s+cases|subtask/i.test(text))
  ) {
    return true;
  }
  return false;
}

/**
 * In-memory circuit breakers:
 * - Per-model 60s cooldown for 429 rate limit, 503 unavailable, timeouts, and transient errors.
 * - Provider-wide 1800s (30 min) cooldown whenever ANY model on a provider returns
 *   401_invalid_key, 402_payment_required, or 403_auth_rejected so remaining models
 *   from that provider are skipped in 0ms without duplicate failures.
 */
interface CooldownEntry {
  until: number;
  reason: FailoverReasonCode;
}

interface ModelCooldownEntry extends CooldownEntry {
  provider: AiProviderId;
  model: string;
}

interface TelemetryBucket {
  successCount: number;
  failureCount: number;
  totalLatencyMs: number;
  lastUsedAt: string | null;
  lastErrorReason: FailoverReasonCode | null;
}

export type ProviderHealthStatus = 'ready' | 'cooling_down' | 'auth_blocked' | 'not_configured';

export interface ActiveCooldownSnapshotItem {
  key: string;
  provider: AiProviderId;
  model: string | null;
  scope: 'provider' | 'model';
  remainingSec: number;
  reason: string;
}

export interface ModelHealthSnapshotItem {
  model: string;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number | null;
  lastUsedAt: string | null;
  lastErrorReason: string | null;
  cooldownRemainingSec: number;
  cooldownReason: string | null;
}

export interface ProviderHealthSnapshotItem {
  provider: AiProviderId;
  label: string;
  configured: boolean;
  status: ProviderHealthStatus;
  cooldownRemainingSec: number;
  cooldownReason: string | null;
  activeCooldownCount: number;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number | null;
  lastUsedAt: string | null;
  lastErrorReason: string | null;
  models: ModelHealthSnapshotItem[];
}

export interface ProviderHealthSnapshot {
  uptimeSec: number;
  providers: ProviderHealthSnapshotItem[];
  activeCooldowns: ActiveCooldownSnapshotItem[];
  totals: {
    requests: number;
    successes: number;
    failovers: number;
  };
}

const SERVER_BOOT_TIMESTAMP_MS = Date.now();

const HEALTH_PROVIDER_META: readonly { id: AiProviderId; label: string }[] = [
  { id: 'gemini', label: 'Gemini' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'sambanova', label: 'SambaNova' },
  { id: 'mistral', label: 'Mistral' },
  { id: 'cohere', label: 'Cohere' },
  { id: 'groq', label: 'Groq' },
  { id: 'cloudflare', label: 'Cloudflare' },
  { id: 'zai', label: 'Z.ai' },
] as const;

const modelCooldownEntries = new Map<string, ModelCooldownEntry>();
const providerCooldownEntries = new Map<AiProviderId, CooldownEntry>();
const consecutiveTimeoutStrikes = new Map<string, { count: number; lastAt: number }>();
const providerTelemetry = new Map<AiProviderId, TelemetryBucket>();
const modelTelemetry = new Map<string, { provider: AiProviderId; model: string; bucket: TelemetryBucket }>();

let totalChatRequests = 0;
let totalChatSuccesses = 0;
let totalChatFailovers = 0;

function createEmptyTelemetryBucket(): TelemetryBucket {
  return {
    successCount: 0,
    failureCount: 0,
    totalLatencyMs: 0,
    lastUsedAt: null,
    lastErrorReason: null,
  };
}

function getOrCreateProviderBucket(provider: AiProviderId): TelemetryBucket {
  let bucket = providerTelemetry.get(provider);
  if (!bucket) {
    bucket = createEmptyTelemetryBucket();
    providerTelemetry.set(provider, bucket);
  }
  return bucket;
}

function getOrCreateModelBucket(provider: AiProviderId, model: string): TelemetryBucket {
  const key = getCooldownKey(provider, model);
  let entry = modelTelemetry.get(key);
  if (!entry) {
    entry = {
      provider,
      model,
      bucket: createEmptyTelemetryBucket(),
    };
    modelTelemetry.set(key, entry);
  }
  return entry.bucket;
}

function recordAttemptSuccess(provider: AiProviderId, model: string, latencyMs: number): void {
  const safeLatency = Math.max(0, Math.round(latencyMs));
  const nowIso = new Date().toISOString();
  consecutiveTimeoutStrikes.delete(getCooldownKey(provider, model));

  const pBucket = getOrCreateProviderBucket(provider);
  pBucket.successCount += 1;
  pBucket.totalLatencyMs += safeLatency;
  pBucket.lastUsedAt = nowIso;

  const mBucket = getOrCreateModelBucket(provider, model);
  mBucket.successCount += 1;
  mBucket.totalLatencyMs += safeLatency;
  mBucket.lastUsedAt = nowIso;
}

function recordAttemptFailure(
  provider: AiProviderId,
  model: string,
  reasonCode: FailoverReasonCode
): void {
  const nowIso = new Date().toISOString();

  const pBucket = getOrCreateProviderBucket(provider);
  pBucket.failureCount += 1;
  pBucket.lastUsedAt = nowIso;
  pBucket.lastErrorReason = reasonCode;

  const mBucket = getOrCreateModelBucket(provider, model);
  mBucket.failureCount += 1;
  mBucket.lastUsedAt = nowIso;
  mBucket.lastErrorReason = reasonCode;
}

function isProviderConfigured(provider: AiProviderId, secrets: ServerSecrets): boolean {
  switch (provider) {
    case 'gemini':
      return Boolean(secrets.geminiApiKey);
    case 'openrouter':
      return Boolean(secrets.openRouterApiKey);
    case 'sambanova':
      return Boolean(secrets.sambanovaApiKey);
    case 'mistral':
      return Boolean(secrets.mistralApiKey);
    case 'cohere':
      return Boolean(secrets.cohereApiKey);
    case 'groq':
      return Boolean(secrets.groqApiKey);
    case 'cloudflare':
      return Boolean(secrets.cloudflareAccountId && secrets.cloudflareApiToken);
    case 'zai':
      return Boolean(secrets.zaiApiKey);
    default:
      return false;
  }
}

function pruneExpiredCooldowns(now = Date.now()): void {
  for (const [provider, entry] of providerCooldownEntries.entries()) {
    if (now >= entry.until) {
      providerCooldownEntries.delete(provider);
    }
  }
  for (const [key, entry] of modelCooldownEntries.entries()) {
    if (now >= entry.until) {
      modelCooldownEntries.delete(key);
    }
  }
}

function hasOtherWorkingGeminiModels(failedModel: string): boolean {
  const report = getModelCheckReport();
  const candidates = new Set<string>([
    ...(report.checked
      ? [
          ...report.chains.geminiHeavyReasoning.available,
          ...report.chains.geminiStandard.available,
          ...report.chains.router.available,
        ]
      : [
          ...MODEL_CHAINS.geminiHeavyReasoning,
          ...MODEL_CHAINS.geminiStandard,
          ...RELIABLE_GEMINI_FLASH_MODELS,
        ]),
  ]);
  const now = Date.now();
  for (const model of candidates) {
    if (model === failedModel) {
      continue;
    }
    const entry = modelCooldownEntries.get(getCooldownKey('gemini', model));
    if (!entry || now >= entry.until) {
      return true;
    }
  }
  return false;
}

function isProviderWideAuthOrBillingReason(
  reasonCode: FailoverReasonCode,
  provider?: AiProviderId,
  failedModel?: string
): boolean {
  if (reasonCode === '402_payment_required') {
    // For the "gemini" provider, treat 402_payment_required as a per-model session blacklist
    // (not a 1800s provider-wide cooldown) so paid-only models like gemini-4-carbon are skipped
    // while free-tier models (gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash) still run normally.
    if (provider === 'gemini') {
      return false;
    }
    return true;
  }
  if (reasonCode === '401_invalid_key' || reasonCode === '403_auth_rejected') {
    // Per-Model 401/403 Handling for Gemini:
    // Never trigger a 1800s provider-wide Gemini ban when a single model (e.g. gemini-4-neon)
    // returns 401 while other working Gemini models (gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash)
    // are available. Blacklist ONLY that failing model and continue to working Gemini models.
    if (provider === 'gemini' && hasOtherWorkingGeminiModels(failedModel ?? '')) {
      return false;
    }
    return true;
  }
  return false;
}

function getCooldownKey(provider: AiProviderId, modelId: string): string {
  return `${provider}/${modelId}`;
}

function isProviderInCooldown(provider: AiProviderId): boolean {
  const entry = providerCooldownEntries.get(provider);
  if (!entry) {
    return false;
  }
  if (Date.now() >= entry.until) {
    providerCooldownEntries.delete(provider);
    return false;
  }
  return true;
}

function getProviderCooldownRemainingSeconds(provider: AiProviderId): number {
  const entry = providerCooldownEntries.get(provider);
  if (!entry) {
    return 0;
  }
  if (Date.now() >= entry.until) {
    providerCooldownEntries.delete(provider);
    return 0;
  }
  return Math.max(0, Math.ceil((entry.until - Date.now()) / 1000));
}

function tripProviderCooldown(provider: AiProviderId, reasonCode: FailoverReasonCode): void {
  const durationSeconds = Math.round(AUTH_OR_PAYMENT_COOLDOWN_MS / 1000);
  providerCooldownEntries.set(provider, {
    until: Date.now() + AUTH_OR_PAYMENT_COOLDOWN_MS,
    reason: reasonCode,
  });
  for (const [key, entry] of modelCooldownEntries.entries()) {
    if (entry.provider === provider) {
      modelCooldownEntries.delete(key);
    }
  }
  console.info(
    `[Syntrax AI] Provider-wide cooldown ${durationSeconds}s for "${provider}" (reason=${reasonCode}); skipping remaining "${provider}" models.`
  );
}

function isModelInCooldown(provider: AiProviderId, modelId: string): boolean {
  if (isProviderInCooldown(provider)) {
    return true;
  }
  const key = getCooldownKey(provider, modelId);
  const entry = modelCooldownEntries.get(key);
  if (!entry) {
    return false;
  }
  if (Date.now() >= entry.until) {
    modelCooldownEntries.delete(key);
    return false;
  }
  return true;
}

function getCooldownRemainingSeconds(provider: AiProviderId, modelId: string): number {
  const providerRem = getProviderCooldownRemainingSeconds(provider);
  const key = getCooldownKey(provider, modelId);
  const entry = modelCooldownEntries.get(key);
  if (!entry) {
    return providerRem;
  }
  if (Date.now() >= entry.until) {
    modelCooldownEntries.delete(key);
    return providerRem;
  }
  const modelRem = Math.max(0, Math.ceil((entry.until - Date.now()) / 1000));
  return Math.max(providerRem, modelRem);
}

function isTimeoutReasonCode(reasonCode: FailoverReasonCode): boolean {
  return (
    reasonCode.startsWith('first_token_timeout_') ||
    reasonCode.startsWith('thinking_cap_timeout_') ||
    reasonCode === 'mid_stream_stall_15s' ||
    reasonCode === 'router_timeout_7s' ||
    reasonCode === '504_gateway_timeout'
  );
}

function tripModelCooldown(
  provider: AiProviderId,
  modelId: string,
  reasonCode: FailoverReasonCode,
  detail?: string
): void {
  const key = getCooldownKey(provider, modelId);
  const now = Date.now();
  const isProviderWide = isProviderWideAuthOrBillingReason(reasonCode, provider, modelId);
  const isRateLimit = reasonCode === '429_rate_limit';
  const isPerModelSessionBlacklist =
    reasonCode === '404_model_unavailable' ||
    (provider === 'gemini' &&
      !isProviderWide &&
      (reasonCode === '401_invalid_key' ||
        reasonCode === '402_payment_required' ||
        reasonCode === '403_auth_rejected'));
  const isTimeout = isTimeoutReasonCode(reasonCode);

  let durationMs = TRANSIENT_MODEL_COOLDOWN_MS;
  let timeoutStrikeNote = '';

  if (isProviderWide) {
    durationMs = AUTH_OR_PAYMENT_COOLDOWN_MS;
  } else if (isPerModelSessionBlacklist) {
    // Session-blacklist any 404 model or single-model Gemini 401/402/403 (such as gemini-4-carbon or gemini-4-neon)
    // for the rest of the session (12h) while keeping working free-tier Gemini models active.
    durationMs = MODEL_404_SESSION_BLACKLIST_MS;
    consecutiveTimeoutStrikes.delete(key);
  } else if (isRateLimit) {
    // 45s cooldown for any 429 rate-limited model so heavy coding/reasoning models recover quickly
    // instead of staying locked out for 5 minutes.
    durationMs = RATE_LIMIT_429_COOLDOWN_MS;
    consecutiveTimeoutStrikes.delete(key);
  } else if (isTimeout) {
    const prev = consecutiveTimeoutStrikes.get(key);
    const nextCount =
      prev && now - prev.lastAt <= CONSECUTIVE_TIMEOUT_WINDOW_MS ? prev.count + 1 : 1;
    consecutiveTimeoutStrikes.set(key, { count: nextCount, lastAt: now });
    // Put timed-out models on a 300s cooldown instead of 45s so slow/hanging endpoints never stall requests.
    durationMs = TIMEOUT_MODEL_COOLDOWN_MS;
    timeoutStrikeNote = nextCount >= 2 ? ' (2+ consecutive timeouts, 300s cooldown)' : ' (timeout 300s cooldown)';
  } else {
    consecutiveTimeoutStrikes.delete(key);
    durationMs = TRANSIENT_MODEL_COOLDOWN_MS;
  }

  const durationSeconds = Math.round(durationMs / 1000);

  if (isProviderWide) {
    providerCooldownEntries.set(provider, {
      until: now + AUTH_OR_PAYMENT_COOLDOWN_MS,
      reason: reasonCode,
    });
    for (const [existingKey, existingEntry] of modelCooldownEntries.entries()) {
      if (existingEntry.provider === provider) {
        modelCooldownEntries.delete(existingKey);
      }
    }
    for (const existingKey of consecutiveTimeoutStrikes.keys()) {
      if (existingKey.startsWith(`${provider}/`)) {
        consecutiveTimeoutStrikes.delete(existingKey);
      }
    }
    console.info(
      `[Syntrax AI] Provider-wide cooldown ${durationSeconds}s for "${provider}" triggered by "${key}" (reason=${reasonCode}); skipping remaining "${provider}" models.`
    );
    return;
  }

  modelCooldownEntries.set(key, {
    until: now + durationMs,
    reason: reasonCode,
    provider,
    model: modelId,
  });

  const cleanDetailSuffix =
    detail && !/^\s*\{/.test(detail) && !/\berror\b/i.test(detail)
      ? `, note="${detail}"`
      : '';
  console.info(
    `[Syntrax AI] ${isPerModelSessionBlacklist ? 'Session blacklist' : 'Cooldown'} ${durationSeconds}s for "${key}" (reason=${reasonCode}${timeoutStrikeNote}${cleanDetailSuffix}); using next model.`
  );
}

/**
 * Permanently blacklists a 404 / unavailable model ID for the active server session
 * (called by startup model checks and runtime 404 detection).
 */
export function blacklistModelForSession(
  provider: AiProviderId,
  modelId: string,
  detail = 'startup_404_unavailable'
): void {
  const key = getCooldownKey(provider, modelId);
  modelCooldownEntries.set(key, {
    until: Date.now() + MODEL_404_SESSION_BLACKLIST_MS,
    reason: '404_model_unavailable',
    provider,
    model: modelId,
  });
  consecutiveTimeoutStrikes.delete(key);
  if (detail !== 'startup_404_unavailable') {
    console.info(`[Syntrax AI] Session-blacklisted 404 model "${key}" (${detail}).`);
  }
}

/**
 * Returns a non-secret live telemetry snapshot of all configured AI providers,
 * active cooldowns, and request/failover totals since server boot.
 */
export function getProviderHealthSnapshot(): ProviderHealthSnapshot {
  const now = Date.now();
  pruneExpiredCooldowns(now);
  const secrets = getServerSecrets();

  const activeCooldowns: ActiveCooldownSnapshotItem[] = [];

  for (const [provider, entry] of providerCooldownEntries.entries()) {
    const remainingSec = Math.max(0, Math.ceil((entry.until - now) / 1000));
    if (remainingSec > 0) {
      activeCooldowns.push({
        key: `${provider}/*`,
        provider,
        model: null,
        scope: 'provider',
        remainingSec,
        reason: entry.reason,
      });
    }
  }

  for (const [key, entry] of modelCooldownEntries.entries()) {
    const remainingSec = Math.max(0, Math.ceil((entry.until - now) / 1000));
    if (remainingSec > 0) {
      activeCooldowns.push({
        key,
        provider: entry.provider,
        model: entry.model,
        scope: 'model',
        remainingSec,
        reason: entry.reason,
      });
    }
  }

  activeCooldowns.sort((a, b) => b.remainingSec - a.remainingSec || a.key.localeCompare(b.key));

  const providers: ProviderHealthSnapshotItem[] = HEALTH_PROVIDER_META.map(({ id, label }) => {
    const configured = isProviderConfigured(id, secrets);
    const bucket = providerTelemetry.get(id);
    const providerCd = providerCooldownEntries.get(id);
    const providerCooldownSec = providerCd
      ? Math.max(0, Math.ceil((providerCd.until - now) / 1000))
      : 0;

    const providerActiveCooldowns = activeCooldowns.filter((cd) => cd.provider === id);
    const maxModelCooldown = providerActiveCooldowns.reduce<ActiveCooldownSnapshotItem | null>(
      (best, cd) => (!best || cd.remainingSec > best.remainingSec ? cd : best),
      null
    );

    let status: ProviderHealthStatus = 'ready';
    if (!configured) {
      status = 'not_configured';
    } else if (providerCooldownSec > 0) {
      status = 'auth_blocked';
    } else if (providerActiveCooldowns.length > 0) {
      status = 'cooling_down';
    }

    const cooldownRemainingSec =
      providerCooldownSec > 0 ? providerCooldownSec : maxModelCooldown?.remainingSec ?? 0;
    const cooldownReason =
      providerCooldownSec > 0
        ? providerCd?.reason ?? null
        : maxModelCooldown?.reason ?? null;

    const models: ModelHealthSnapshotItem[] = [];
    for (const entry of modelTelemetry.values()) {
      if (entry.provider !== id) continue;
      const mCdKey = getCooldownKey(id, entry.model);
      const mCd = modelCooldownEntries.get(mCdKey);
      const mCdSec = mCd ? Math.max(0, Math.ceil((mCd.until - now) / 1000)) : 0;
      const effectiveCdSec = Math.max(providerCooldownSec, mCdSec);
      const effectiveCdReason =
        providerCooldownSec > 0
          ? providerCd?.reason ?? null
          : mCdSec > 0
            ? mCd?.reason ?? null
            : null;

      models.push({
        model: entry.model,
        successCount: entry.bucket.successCount,
        failureCount: entry.bucket.failureCount,
        avgLatencyMs:
          entry.bucket.successCount > 0
            ? Math.round(entry.bucket.totalLatencyMs / entry.bucket.successCount)
            : null,
        lastUsedAt: entry.bucket.lastUsedAt,
        lastErrorReason: entry.bucket.lastErrorReason,
        cooldownRemainingSec: effectiveCdSec,
        cooldownReason: effectiveCdReason,
      });
    }

    models.sort(
      (a, b) =>
        b.successCount + b.failureCount - (a.successCount + a.failureCount) ||
        a.model.localeCompare(b.model)
    );

    const successCount = bucket?.successCount ?? 0;
    const failureCount = bucket?.failureCount ?? 0;
    const avgLatencyMs =
      bucket && bucket.successCount > 0
        ? Math.round(bucket.totalLatencyMs / bucket.successCount)
        : null;

    return {
      provider: id,
      label,
      configured,
      status,
      cooldownRemainingSec,
      cooldownReason,
      activeCooldownCount: providerActiveCooldowns.length,
      successCount,
      failureCount,
      avgLatencyMs,
      lastUsedAt: bucket?.lastUsedAt ?? null,
      lastErrorReason: bucket?.lastErrorReason ?? null,
      models,
    };
  });

  return {
    uptimeSec: Math.max(0, Math.floor((now - SERVER_BOOT_TIMESTAMP_MS) / 1000)),
    providers,
    activeCooldowns,
    totals: {
      requests: totalChatRequests,
      successes: totalChatSuccesses,
      failovers: totalChatFailovers,
    },
  };
}

/**
 * Clears either a specific provider's cooldowns (both provider-wide and per-model)
 * or ALL active cooldowns when providerKey is omitted, returning the refreshed snapshot.
 */
export function clearProviderCooldowns(providerKey?: string): ProviderHealthSnapshot {
  if (typeof providerKey === 'string' && providerKey.trim().length > 0) {
    const normalized = providerKey.trim().toLowerCase();
    if (isAiProviderId(normalized)) {
      providerCooldownEntries.delete(normalized);
      for (const [key, entry] of modelCooldownEntries.entries()) {
        if (entry.provider === normalized) {
          modelCooldownEntries.delete(key);
        }
      }
      for (const key of consecutiveTimeoutStrikes.keys()) {
        if (key.startsWith(`${normalized}/`)) {
          consecutiveTimeoutStrikes.delete(key);
        }
      }
      console.info(`[Syntrax AI] Admin cleared active cooldowns for provider "${normalized}".`);
    }
  } else {
    providerCooldownEntries.clear();
    modelCooldownEntries.clear();
    consecutiveTimeoutStrikes.clear();
    console.info('[Syntrax AI] Admin cleared ALL active provider and model cooldowns.');
  }
  return getProviderHealthSnapshot();
}

const BANGLISH_HINT_REGEX =
  /\b(ami|amar|tumi|tomar|apni|kemon|keno|kivabe|kibhabe|korbo|korte|kortese|hobe|hocche|parbo|parchi|bujhte|bujhbo|bhalo|valo|onek|ekta|ektu|jodi|kintu|tahole|khub|shomoy|porashona|chinta|lagche|lagse|mon|kharap)\b/i;

function getGeminiClient(): GoogleGenAI | null {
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

export function heuristicLanguage(text: string): DetectedLanguage {
  if (detectOutputLanguage(text) === 'bn') {
    return 'bangla';
  }
  if (BANGLISH_HINT_REGEX.test(text)) {
    return 'banglish';
  }
  return 'english';
}

function supportsThinkingLevel(model: string): boolean {
  return model.startsWith('gemini-3') || model.startsWith('gemini-4');
}

function isThinkingConfigError(err: unknown): boolean {
  const errObj = (err ?? {}) as { status?: number; code?: number | string; message?: string };
  const status = typeof errObj.status === 'number' ? errObj.status : Number(errObj.code);
  const msg = String(errObj.message ?? '').toLowerCase();
  return (
    status === 400 ||
    msg.includes('400') ||
    msg.includes('thinking') ||
    msg.includes('budget')
  );
}

function isGoogleSearchConfigError(err: unknown): boolean {
  const errObj = (err ?? {}) as { status?: number; code?: number | string; message?: string };
  const status = typeof errObj.status === 'number' ? errObj.status : Number(errObj.code);
  const msg = String(errObj.message ?? '').toLowerCase();
  return (
    status === 400 ||
    msg.includes('400') ||
    msg.includes('google_search') ||
    msg.includes('googlesearch') ||
    msg.includes('search grounding') ||
    msg.includes('tool')
  );
}

function sanitizeShortErrorDetail(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const compact = raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:gsk_|sk-|AIza)[A-Za-z0-9._-]{8,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact) return undefined;
  return compact.length > 140 ? `${compact.slice(0, 137)}...` : compact;
}

/**
 * Classifies any upstream exception into a compact, exact HTTP or network reason code
 * so both console logs and the Admin Trace pill show the real cause (never vague "upstream_unavailable").
 */
function classifyFailoverReason(
  err: unknown,
  options?: {
    isHeavy?: boolean;
    isExternalHeavy?: boolean;
    isExtendedTimeout?: boolean;
    isRouter?: boolean;
    firstTokenReasonCode?: FailoverReasonCode;
  }
): { reasonCode: FailoverReasonCode; cooldownEligible: boolean; detail?: string } {
  if (err instanceof StreamFailoverError) {
    return {
      reasonCode: err.reasonCode,
      cooldownEligible: err.cooldownEligible,
      detail: err.detail,
    };
  }

  const errObj = (err ?? {}) as {
    status?: number;
    code?: number | string;
    message?: string;
    detail?: string;
    name?: string;
    cause?: { code?: string; message?: string };
  };
  const numericStatus =
    typeof errObj.status === 'number' && Number.isFinite(errObj.status)
      ? errObj.status
      : typeof errObj.code === 'number' && Number.isFinite(errObj.code)
        ? errObj.code
        : Number.isFinite(Number(errObj.code)) && Number(errObj.code) >= 400
          ? Number(errObj.code)
          : NaN;
  const msg = String(errObj.message ?? '').toLowerCase();
  const detail = sanitizeShortErrorDetail(errObj.detail);

  if (
    numericStatus === 401 ||
    msg.includes('401') ||
    msg.includes('invalid api key') ||
    msg.includes('invalid_api_key') ||
    msg.includes('invalid token') ||
    msg.includes('authentication error') ||
    msg.includes('unauthorized')
  ) {
    return { reasonCode: '401_invalid_key', cooldownEligible: true, detail };
  }

  if (numericStatus === 402 || msg.includes('402') || msg.includes('payment required') || msg.includes('insufficient_quota')) {
    return { reasonCode: '402_payment_required', cooldownEligible: true, detail };
  }

  if (numericStatus === 403 || msg.includes('403') || msg.includes('permission_denied') || msg.includes('forbidden')) {
    return { reasonCode: '403_auth_rejected', cooldownEligible: true, detail };
  }

  if (
    numericStatus === 413 ||
    msg.includes('413') ||
    msg.includes('payload too large') ||
    msg.includes('request too large') ||
    msg.includes('request entity too large')
  ) {
    return { reasonCode: '413_too_large', cooldownEligible: false, detail };
  }

  if (
    numericStatus === 429 ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('quota')
  ) {
    return { reasonCode: '429_rate_limit', cooldownEligible: true, detail };
  }

  if (numericStatus === 404 || msg.includes('404') || msg.includes('not found')) {
    return { reasonCode: '404_model_unavailable', cooldownEligible: true, detail };
  }

  if (numericStatus === 400) {
    return { reasonCode: '400_bad_request', cooldownEligible: false, detail };
  }

  if (numericStatus === 422) {
    return { reasonCode: '422_unprocessable', cooldownEligible: false, detail };
  }

  if (
    numericStatus === 503 ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('high demand')
  ) {
    return { reasonCode: '503_unavailable', cooldownEligible: true, detail };
  }

  if (numericStatus === 500) {
    return { reasonCode: '500_server_error', cooldownEligible: true, detail };
  }

  if (numericStatus === 502) {
    return { reasonCode: '502_bad_gateway', cooldownEligible: true, detail };
  }

  if (numericStatus === 504) {
    return { reasonCode: '504_gateway_timeout', cooldownEligible: true, detail };
  }

  if (
    numericStatus === 408 ||
    msg.includes('timeout') ||
    msg.includes('timed out')
  ) {
    const code: FailoverReasonCode = options?.isRouter
      ? 'router_timeout_7s'
      : options?.firstTokenReasonCode
        ? options.firstTokenReasonCode
        : options?.isHeavy
          ? 'first_token_timeout_35s'
          : options?.isExtendedTimeout
            ? 'first_token_timeout_25s'
            : 'first_token_timeout_15s';
    return { reasonCode: code, cooldownEligible: true, detail };
  }

  if (Number.isFinite(numericStatus) && numericStatus >= 400 && numericStatus < 600) {
    return {
      reasonCode: `http_${Math.trunc(numericStatus)}`,
      cooldownEligible: numericStatus >= 500,
      detail,
    };
  }

  if (errObj.name === 'AbortError') {
    return { reasonCode: 'request_aborted', cooldownEligible: true, detail };
  }

  const causeCode = String(errObj.cause?.code ?? '');
  const causeMsg = String(errObj.cause?.message ?? '').toLowerCase();
  if (
    errObj.name === 'TypeError' ||
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('socket') ||
    msg.includes('econn') ||
    msg.includes('enotfound') ||
    causeCode.startsWith('UND_ERR') ||
    causeCode.startsWith('ECONN') ||
    causeCode === 'ENOTFOUND' ||
    causeCode === 'EAI_AGAIN' ||
    causeMsg.includes('connect')
  ) {
    return {
      reasonCode: 'network_error',
      cooldownEligible: true,
      detail: detail ?? sanitizeShortErrorDetail(causeCode || errObj.cause?.message || errObj.message),
    };
  }

  return {
    reasonCode: 'network_error',
    cooldownEligible: true,
    detail: detail ?? sanitizeShortErrorDetail(errObj.message),
  };
}

function getAvailableGeminiChain(
  chainKey: 'router' | 'geminiStandard' | 'geminiHeavyReasoning'
): string[] {
  const report = getModelCheckReport();
  if (report.checked) {
    return [...report.chains[chainKey].available];
  }
  return [...MODEL_CHAINS[chainKey]];
}

function raceWithWatchdog<T>(
  operation: Promise<T>,
  watchdogPromise: Promise<never>
): Promise<T> {
  return Promise.race([operation, watchdogPromise]);
}

function buildRouterSnippet(message: string): string {
  if (message.length <= 6000) {
    return message;
  }
  return `${message.slice(0, 4500)}\n\n...[truncated for intent routing]...\n\n${message.slice(-1500)}`;
}

/**
 * Classifies intent via the configured Gemini router chain, returning strict JSON.
 * Manual layer overrides always win; heavy CP/DSA/architecture tasks are promoted
 * reliably to complexity: "heavy".
 */
export async function routeIntentWithFallback(params: {
  message: string;
  manualLayer?: LayerId | 'auto' | null;
}): Promise<RouteIntentResult> {
  const manualOverride = isLayerId(params.manualLayer) ? params.manualLayer : null;
  const heuristicHeavy = isHeuristicHeavyPrompt(params.message);
  const fallbackResult: RouteIntentResult = {
    layer: manualOverride ?? 'cse',
    language: heuristicLanguage(params.message),
    complexity: heuristicHeavy ? 'heavy' : 'standard',
  };

  const ai = getGeminiClient();
  const configuredRouterModels = getAvailableGeminiChain('router');

  if (!ai || configuredRouterModels.length === 0) {
    return fallbackResult;
  }

  const healthyRouterModels = configuredRouterModels.filter((m) => !isModelInCooldown('gemini', m));
  const routerModels =
    healthyRouterModels.length > 0 ? healthyRouterModels : configuredRouterModels;
  const routerPrompt = buildRouterSnippet(params.message);

  for (const model of routerModels) {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new StreamFailoverError('router_timeout_7s', true));
      }, ROUTER_TIMEOUT_MS);
    });
    timeoutPromise.catch(() => {});

    try {
      const response = await raceWithWatchdog(
        ai.models.generateContent({
          model,
          contents: routerPrompt,
          config: {
            abortSignal: controller.signal,
            systemInstruction: PROMPTS.router,
            ...(supportsThinkingLevel(model)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                layer: {
                  type: Type.STRING,
                  enum: ['cse', 'study', 'wellness'],
                },
                language: {
                  type: Type.STRING,
                  enum: ['english', 'bangla', 'banglish'],
                },
                complexity: {
                  type: Type.STRING,
                  enum: ['standard', 'heavy'],
                },
              },
              required: ['layer', 'language', 'complexity'],
            },
          },
        }),
        timeoutPromise
      );

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new StreamFailoverError('empty_response', true);
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const parsedLayer: LayerId = isLayerId(parsed.layer) ? parsed.layer : 'cse';
      const resolvedLayer = manualOverride ?? parsedLayer;
      const parsedLanguage: DetectedLanguage =
        parsed.language === 'english' ||
        parsed.language === 'bangla' ||
        parsed.language === 'banglish'
          ? parsed.language
          : fallbackResult.language;
      const parsedComplexity: RequestComplexity =
        parsed.complexity === 'heavy' || (resolvedLayer === 'cse' && heuristicHeavy)
          ? 'heavy'
          : 'standard';

      return {
        layer: resolvedLayer,
        language: parsedLanguage,
        complexity: parsedComplexity,
      };
    } catch (err) {
      const { reasonCode, cooldownEligible } = classifyFailoverReason(err, { isRouter: true });
      if (cooldownEligible) {
        tripModelCooldown('gemini', model, reasonCode);
      } else {
        console.info(
          `[Syntrax AI] Router failover from "gemini/${model}" (reason=${reasonCode}); using next model.`
        );
      }
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  }

  return fallbackResult;
}

interface OpenAICompatibleConfig {
  endpointUrl: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
}

function resolveOpenAICompatibleProvider(
  provider: Exclude<AiProviderId, 'gemini'>,
  secrets: ServerSecrets
): OpenAICompatibleConfig | null {
  switch (provider) {
    case 'sambanova':
      return secrets.sambanovaApiKey
        ? {
            endpointUrl: 'https://api.sambanova.ai/v1/chat/completions',
            apiKey: secrets.sambanovaApiKey,
          }
        : null;
    case 'openrouter':
      return secrets.openRouterApiKey
        ? {
            endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
            apiKey: secrets.openRouterApiKey,
            extraHeaders: { 'X-Title': 'Syntrax AI' },
          }
        : null;
    case 'mistral':
      return secrets.mistralApiKey
        ? {
            endpointUrl: 'https://api.mistral.ai/v1/chat/completions',
            apiKey: secrets.mistralApiKey,
          }
        : null;
    case 'cohere':
      return secrets.cohereApiKey
        ? {
            endpointUrl: 'https://api.cohere.ai/compatibility/v1/chat/completions',
            apiKey: secrets.cohereApiKey,
          }
        : null;
    case 'groq':
      return secrets.groqApiKey
        ? {
            endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
            apiKey: secrets.groqApiKey,
          }
        : null;
    case 'cloudflare':
      return secrets.cloudflareApiToken && secrets.cloudflareAccountId
        ? {
            endpointUrl: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
              secrets.cloudflareAccountId
            )}/ai/v1/chat/completions`,
            apiKey: secrets.cloudflareApiToken,
          }
        : null;
    case 'zai':
      return secrets.zaiApiKey
        ? {
            endpointUrl: 'https://api.z.ai/api/paas/v4/chat/completions',
            apiKey: secrets.zaiApiKey,
          }
        : null;
  }
}

interface SkippedCooldownAttempt {
  attempt: ProviderAttempt;
  traceEntry: string;
}

export function isFlashLiteModel(model: string): boolean {
  return /\bflash-lite\b/i.test(model);
}

const GUEST_FAST_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
] as const;

export function buildProviderAttempts(
  _layer: LayerId,
  complexity: RequestComplexity,
  allowHeavyChain: boolean,
  fastLane = false,
  specialistLane?: SpecialistLaneId,
  requireVision = false,
  guestFastModelsOnly = false
): { attempts: ProviderAttempt[]; skippedCooldown: SkippedCooldownAttempt[] } {
  const geminiPrimary: ProviderAttempt[] = [];
  const geminiLiteFallback: ProviderAttempt[] = [];
  const externalAll: ProviderAttempt[] = [];
  const secrets = getServerSecrets();
  const isCodLane = !guestFastModelsOnly && specialistLane === 'cod' && allowHeavyChain && !fastLane;
  const isNexLane = !guestFastModelsOnly && specialistLane === 'nex';
  const allowFlashLite = guestFastModelsOnly || specialistLane === 'casual';
  const useHeavy = !guestFastModelsOnly && ((allowHeavyChain && complexity === 'heavy') || isCodLane);
  const useFastLane = !guestFastModelsOnly && fastLane && !useHeavy && allowFlashLite && !requireVision;

  // 1. Gemini (skipping models flagged unavailable at startup; Free tier & Guests blocked from heavy chain)
  //    Rule: prioritize reliable high-availability Flash models (gemini-3.8-flash, gemini-3.6-flash,
  //    gemini-3.5-flash-lite) cleanly whenever heavy-tier models are cooling down.
  if (secrets.geminiApiKey) {
    const allAvailableGeminiPool = new Set<string>([
      ...getAvailableGeminiChain('geminiHeavyReasoning'),
      ...getAvailableGeminiChain('geminiStandard'),
      ...getAvailableGeminiChain('router'),
    ]);

    if (guestFastModelsOnly) {
      // Strictly normal/fast models ONLY for Ephemeral Guest Mode — NEVER allow High/Heavy models
      const guestGeminiPool = GUEST_FAST_GEMINI_MODELS.filter((model) =>
        allAvailableGeminiPool.has(model)
      );
      const chosenGuestGemini =
        guestGeminiPool.length > 0 ? guestGeminiPool : [...GUEST_FAST_GEMINI_MODELS];
      for (const model of chosenGuestGemini) {
        geminiPrimary.push({
          provider: 'gemini',
          model,
          isHeavy: false,
          isHeavyModel: false,
          heavyTimeoutEligible: false,
        });
      }
    } else if (useHeavy) {
      const heavyModels = getAvailableGeminiChain('geminiHeavyReasoning').filter(
        (model) => allowFlashLite || !isFlashLiteModel(model)
      );
      const standardModels = getAvailableGeminiChain('geminiStandard');
      const seen = new Set<string>();

      for (const model of heavyModels) {
        if (!seen.has(model)) {
          seen.add(model);
          const isReliableFlash = (RELIABLE_GEMINI_FLASH_MODELS as readonly string[]).includes(
            model
          );
          geminiPrimary.push({
            provider: 'gemini',
            model,
            isHeavy: !isReliableFlash,
            isHeavyModel: isTrueHeavyReasoningModel('gemini', model),
            heavyTimeoutEligible: !isReliableFlash,
          });
        }
      }

      // Register reliable high-availability Flash models (gemini-3.8-flash, gemini-3.6-flash, gemini-3.5-flash-lite)
      // plus any remaining standard models as clean Gemini fallbacks when heavy-tier models are cooling down.
      for (const model of [...RELIABLE_GEMINI_FLASH_MODELS, ...standardModels]) {
        if (!allAvailableGeminiPool.has(model) || seen.has(model)) {
          continue;
        }
        seen.add(model);
        geminiLiteFallback.push({
          provider: 'gemini',
          model,
          isHeavy: false,
          isHeavyModel: false,
          heavyTimeoutEligible: false,
        });
      }
    } else if (useFastLane) {
      // Instant greeting/small-talk fast lane ("casual" lane ONLY):
      // prioritize ultra-fast flash-lite models without burning flagship RPM on greetings.
      const fastModels = FAST_LANE_GEMINI_MODELS.filter((model) =>
        allAvailableGeminiPool.has(model)
      );
      const chosenFastModels =
        fastModels.length > 0 ? fastModels : getAvailableGeminiChain('geminiStandard');
      const seen = new Set<string>();
      for (const model of chosenFastModels) {
        if (!seen.has(model)) {
          seen.add(model);
          geminiPrimary.push({
            provider: 'gemini',
            model,
            isHeavy: false,
            isHeavyModel: isTrueHeavyReasoningModel('gemini', model),
            heavyTimeoutEligible: false,
          });
        }
      }
    } else {
      const standardModels = getAvailableGeminiChain('geminiStandard');
      const seen = new Set<string>();
      for (const model of standardModels) {
        if (seen.has(model)) continue;
        if (!allowFlashLite && isFlashLiteModel(model)) {
          continue;
        }
        seen.add(model);
        geminiPrimary.push({
          provider: 'gemini',
          model,
          isHeavy: false,
          isHeavyModel: isTrueHeavyReasoningModel('gemini', model),
          heavyTimeoutEligible: false,
        });
      }
      // Keep gemini-3.5-flash-lite ready as a clean high-availability Gemini fallback
      // whenever higher-tier Gemini models are cooling down.
      for (const model of RELIABLE_GEMINI_FLASH_MODELS) {
        if (!allAvailableGeminiPool.has(model) || seen.has(model)) continue;
        seen.add(model);
        geminiLiteFallback.push({
          provider: 'gemini',
          model,
          isHeavy: false,
          isHeavyModel: false,
          heavyTimeoutEligible: false,
        });
      }
    }
  }

  const seenExternal = new Set<string>();
  const pushExternalProvider = (
    provider: Exclude<AiProviderId, 'gemini'>,
    models: readonly string[],
    useHeavyOrder: boolean
  ) => {
    if (!resolveOpenAICompatibleProvider(provider, secrets)) {
      return;
    }
    for (const model of models) {
      const dedupeKey = `${provider}/${model}`;
      if (seenExternal.has(dedupeKey)) {
        continue;
      }
      seenExternal.add(dedupeKey);
      const heavyModel = isTrueHeavyReasoningModel(provider, model);
      externalAll.push({
        provider,
        model,
        isHeavy: useHeavyOrder && heavyModel,
        isHeavyModel: heavyModel,
        heavyTimeoutEligible: useHeavyOrder && heavyModel,
      });
    }
  };

  if (guestFastModelsOnly) {
    // Lightweight free fallback models ONLY for Ephemeral Guest Mode — blocks all 120B/550B/Heavy models
    pushExternalProvider('groq', ['openai/gpt-oss-20b'], false);
    pushExternalProvider('mistral', ['mistral-small-latest'], false);
    pushExternalProvider('openrouter', ['google/gemma-4-31b-it:free'], false);
    pushExternalProvider('cloudflare', ['@cf/meta/llama-3.3-70b-instruct-fp8-fast'], false);
    pushExternalProvider('zai', ['glm-4.5-flash'], false);
  } else if (isCodLane) {
    // Cod Cilo — Fast Coding & Deep Solve priority chain:
    // Put fast, reliable coding models FIRST in Cod Cilo failover:
    // 1. Working Gemini models (geminiPrimary + geminiLiteFallback: gemini-4-hydrogen -> gemini-3.8-flash -> gemini-3.6-flash)
    // 2. Groq fast coding/reasoning (openai/gpt-oss-120b & qwen/qwen3.8-27b)
    // 3. Mistral coding/large models (codestral-latest, mistral-large-latest, mistral-small-latest)
    // 4. Z.ai (glm-4.7-flash, glm-4.5-flash)
    // 5. OpenRouter (openrouterHeavy -> openrouterStandard, without dead 404 models)
    // 6. SambaNova -> Cloudflare -> Cohere Reasoning (NEVER command-a-03-2025 for Deep Solve CP coding)
    pushExternalProvider('groq', ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'], true);
    pushExternalProvider(
      'mistral',
      ['codestral-latest', 'mistral-large-latest', 'mistral-small-latest'],
      true
    );
    pushExternalProvider('zai', MODEL_CHAINS.zaiFree, true);
    pushExternalProvider('openrouter', MODEL_CHAINS.openrouterHeavy, true);
    pushExternalProvider('openrouter', MODEL_CHAINS.openrouterStandard, false);
    pushExternalProvider('sambanova', MODEL_CHAINS.sambanovaHeavy, true);
    pushExternalProvider('cloudflare', MODEL_CHAINS.cloudflareModels, true);
    pushExternalProvider('cohere', COHERE_HEAVY_MODELS, true);
    pushExternalProvider('groq', MODEL_CHAINS.groq, true);
  } else if (isNexLane) {
    // Study / long-context isolated lane priority:
    // Gemini Primary -> Gemini Flash/Lite -> Groq GPT-OSS 120B / Qwen 3.8 27B
    // -> OpenRouter Standard (ERNIE 5.5 / Gemma 4 / Nemotron) -> Cohere Command A
    // -> Mistral -> SambaNova -> Cloudflare -> remaining Groq -> Z.ai (emergency last resort only)
    pushExternalProvider('groq', ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'], useHeavy);
    pushExternalProvider('openrouter', MODEL_CHAINS.openrouterStandard, useHeavy);
    pushExternalProvider(
      'cohere',
      ['command-a-03-2025', 'command-a-plus-05-2026', 'command-a-reasoning-08-2025'],
      useHeavy
    );
    pushExternalProvider('mistral', MODEL_CHAINS.mistralStandard, useHeavy);
    pushExternalProvider('sambanova', MODEL_CHAINS.sambanovaStandard, useHeavy);
    pushExternalProvider('cloudflare', MODEL_CHAINS.cloudflareModels, useHeavy);
    pushExternalProvider('groq', MODEL_CHAINS.groq, useHeavy);
    pushExternalProvider('zai', MODEL_CHAINS.zaiFree, false);
  } else if (useHeavy) {
    // Heavy failover priority:
    // 1. geminiHeavyReasoning (already in geminiPrimary)
    // 2. reliable Gemini Flash / Flash-Lite (already in geminiLiteFallback)
    // 3. Groq Heavy Reasoning (openai/gpt-oss-120b, qwen/qwen3.8-27b)
    // 4. Mistral Heavy (codestral-latest, mistral-large-latest) -> Z.ai -> OpenRouter Heavy -> SambaNova -> Cohere -> Cloudflare
    pushExternalProvider('groq', ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'], true);
    pushExternalProvider('mistral', MODEL_CHAINS.mistralHeavy, true);
    pushExternalProvider('zai', MODEL_CHAINS.zaiFree, true);
    pushExternalProvider('openrouter', MODEL_CHAINS.openrouterHeavy, true);
    pushExternalProvider('sambanova', MODEL_CHAINS.sambanovaHeavy, true);
    pushExternalProvider('cohere', COHERE_HEAVY_MODELS, true);
    pushExternalProvider('cloudflare', MODEL_CHAINS.cloudflareModels, true);
    pushExternalProvider('groq', MODEL_CHAINS.groq, true);
  } else {
    // Standard / Auto / General chat failover order:
    // Gemini standard -> Gemini Flash/Lite -> Groq (gpt-oss-120b / qwen3.8-27b)
    // -> OpenRouter standard (ernie-5.5 / gemma-4-31b / nemotron) -> Mistral -> SambaNova
    // -> Cohere -> Cloudflare -> Z.ai (emergency last resort only)
    pushExternalProvider('groq', MODEL_CHAINS.groq, false);
    pushExternalProvider('openrouter', MODEL_CHAINS.openrouterStandard, false);
    pushExternalProvider('mistral', MODEL_CHAINS.mistralStandard, false);
    pushExternalProvider('sambanova', MODEL_CHAINS.sambanovaStandard, false);
    pushExternalProvider('cohere', MODEL_CHAINS.cohereModels, false);
    pushExternalProvider('cloudflare', MODEL_CHAINS.cloudflareModels, false);
    pushExternalProvider('zai', MODEL_CHAINS.zaiFree, false);
  }

  // When scanned page images or photo attachments are present, guarantee ALL configured
  // vision-capable external models are registered and filter out text-only models BEFORE
  // evaluating healthy vs cooldown fallback so a healthy text-only model never blocks vision failover.
  if (requireVision) {
    for (const visionFallback of VISION_CAPABLE_EXTERNAL_ATTEMPTS) {
      pushExternalProvider(visionFallback.provider, [visionFallback.model], useHeavy);
    }
  }

  const visionFilteredGeminiPrimary = requireVision
    ? geminiPrimary.filter(isVisionCapableAttempt)
    : geminiPrimary;
  const visionFilteredExternalAll = requireVision
    ? externalAll.filter(isVisionCapableAttempt)
    : externalAll;
  const visionFilteredGeminiLite = requireVision
    ? geminiLiteFallback.filter(isVisionCapableAttempt)
    : geminiLiteFallback;

  const loggedSkippedProviders = new Set<AiProviderId>();
  const skippedCooldown: SkippedCooldownAttempt[] = [];
  const filterHealthy = (list: ProviderAttempt[]) =>
    list.filter((attempt) => {
      if (isProviderInCooldown(attempt.provider)) {
        const providerEntry = providerCooldownEntries.get(attempt.provider);
        const remainingSeconds =
          getProviderCooldownRemainingSeconds(attempt.provider) ||
          Math.round(AUTH_OR_PAYMENT_COOLDOWN_MS / 1000);
        const reasonLabel = providerEntry
          ? formatFailoverReasonForTrace(providerEntry.reason)
          : 'auth/billing';
        if (!loggedSkippedProviders.has(attempt.provider)) {
          loggedSkippedProviders.add(attempt.provider);
          console.info(
            `[Syntrax AI] Skipping provider "${attempt.provider}" (${remainingSeconds}s auth/billing cooldown active).`
          );
          skippedCooldown.push({
            attempt,
            traceEntry: `${attempt.provider}/${attempt.model}: cooldown ${remainingSeconds}s (${reasonLabel})`,
          });
        }
        return false;
      }
      if (isModelInCooldown(attempt.provider, attempt.model)) {
        const modelEntry = modelCooldownEntries.get(getCooldownKey(attempt.provider, attempt.model));
        const remainingSeconds =
          getCooldownRemainingSeconds(attempt.provider, attempt.model) || MODEL_COOLDOWN_SECONDS;
        const reasonLabel = modelEntry
          ? formatFailoverReasonForTrace(modelEntry.reason)
          : 'recent failure';
        console.info(
          `[Syntrax AI] Skipping "${attempt.provider}/${attempt.model}" (${remainingSeconds}s cooldown active).`
        );
        skippedCooldown.push({
          attempt,
          traceEntry: `${attempt.provider}/${attempt.model}: cooldown ${remainingSeconds}s (${reasonLabel})`,
        });
        return false;
      }
      return true;
    });

  const healthyGeminiPrimary = filterHealthy(visionFilteredGeminiPrimary);
  const healthyExternal = filterHealthy(visionFilteredExternalAll);
  const healthyGeminiLiteFallback = filterHealthy(visionFilteredGeminiLite);

  if (useHeavy) {
    // When heavy-tier Gemini models are all cooling down, prioritize reliable high-availability
    // Gemini Flash fallbacks (gemini-3.8-flash -> gemini-3.6-flash -> gemini-3.5-flash-lite)
    // right ahead of external providers so requests recover cleanly without wasted hops.
    const selectedHealthy =
      healthyGeminiPrimary.length > 0
        ? [...healthyGeminiPrimary, ...healthyGeminiLiteFallback, ...healthyExternal]
        : [...healthyGeminiLiteFallback, ...healthyExternal];
    if (selectedHealthy.length > 0) {
      return { attempts: selectedHealthy, skippedCooldown };
    }
    return {
      attempts: [
        ...visionFilteredGeminiPrimary,
        ...visionFilteredGeminiLite,
        ...visionFilteredExternalAll,
      ],
      skippedCooldown: [],
    };
  }

  // Standard requests try ALL healthy startup-verified Gemini standard models in order
  // (gemini-4-hydrogen -> gemini-3.8-flash -> gemini-3.6-flash -> gemini-3.5-flash-lite)
  // before failing over to external providers.
  const selectedHealthy = [
    ...healthyGeminiPrimary,
    ...healthyGeminiLiteFallback,
    ...healthyExternal,
  ];
  if (selectedHealthy.length > 0) {
    return { attempts: selectedHealthy, skippedCooldown };
  }

  // Last-resort fallback if every healthy model is in transient cooldown: skip providers with active auth/billing lockouts
  const nonAuthLockedFallback = [
    ...visionFilteredGeminiPrimary,
    ...visionFilteredGeminiLite,
    ...visionFilteredExternalAll,
  ].filter((attempt) => !isProviderInCooldown(attempt.provider));
  return {
    attempts:
      nonAuthLockedFallback.length > 0
        ? nonAuthLockedFallback
        : [...visionFilteredGeminiPrimary, ...visionFilteredGeminiLite, ...visionFilteredExternalAll],
    skippedCooldown: [],
  };
}

/**
 * Injects attached GitHub/Web context cleanly before the latest user message,
 * enforcing a provider-aware character budget so external failovers (Groq/OpenRouter)
 * never overflow their context limits while always keeping the user's question intact.
 */
function injectAttachmentsIntoLatestUserTurn(
  messages: ChatTurnMessage[],
  attachments: ChatContextAttachment[] | undefined,
  maxAttachmentTotalChars: number
): ChatTurnMessage[] {
  if (!attachments || attachments.length === 0 || messages.length === 0) {
    return messages;
  }

  let latestUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      latestUserIdx = i;
      break;
    }
  }
  if (latestUserIdx === -1) {
    return messages;
  }

  const perItemBudget = Math.max(
    1_500,
    Math.floor(maxAttachmentTotalChars / attachments.length)
  );

  const blocks = attachments.map((att, index) => {
    const kindLabel =
      att.type === 'github'
        ? 'GitHub'
        : att.type === 'pdf_question'
          ? 'Question Paper / Assignment PDF'
          : att.type === 'pdf_book'
            ? 'Reference Book / Notes PDF'
            : att.type === 'study_brain' || att.type === 'drive'
              ? 'AI_STUDY_BRAIN'
              : 'Web';
    const safeText =
      att.content.length > perItemBudget
        ? `${att.content.slice(0, perItemBudget)}\n... [Attachment excerpt trimmed to fit model context budget]`
        : att.content;
    const sourceLine = att.sourceUrl ? `Source: ${att.sourceUrl}\n` : '';
    return [
      `--- Attached Context ${index + 1} [${kindLabel}: ${att.label}] ---`,
      `${sourceLine}${safeText}`,
      `--- End Attached Context ${index + 1} ---`,
    ].join('\n');
  });

  const combinedContent = `${blocks.join('\n\n')}\n\nUser Question:\n${messages[latestUserIdx].content}`;
  return messages.map((msg, idx) =>
    idx === latestUserIdx ? { ...msg, content: combinedContent } : msg
  );
}

/**
 * Builds a concise read-only system context block describing the user's saved
 * AI_STUDY_BRAIN Study Vault files (titles & subject tags).
 */
function buildStudyBrainContextInstruction(
  studyBrainFiles?: StudyBrainChatFileRef[],
  extraGuidance?: string
): string {
  const files = (studyBrainFiles ?? []).slice(0, 50);

  if (files.length > 0) {
    const fileLines = files
      .map((file, idx) => {
        const subjectPart = file.subjectTag ? ` [Subject: ${file.subjectTag}]` : '';
        const typePart = file.fileType ? ` (${file.fileType.toUpperCase()})` : '';
        const pagePart =
          typeof file.pageCount === 'number' && file.pageCount > 1
            ? ` · ${file.pageCount} pages`
            : '';
        const outlinePreview =
          Array.isArray(file.tocOutline) && file.tocOutline.length > 0
            ? `\n   Outline (${file.tocOutline.length}): ${file.tocOutline.slice(0, 12).join(' | ')}${
                file.tocOutline.length > 12 ? ` | … (+${file.tocOutline.length - 12} more)` : ''
              }`
            : '';
        return `${idx + 1}. ${file.title}${subjectPart}${typePart}${pagePart}${outlinePreview}`;
      })
      .join('\n');

    return [
      `[READ-ONLY AI_STUDY_BRAIN STUDY VAULT — ${files.length} SAVED FILE(S)]`,
      `The user's built-in AI_STUDY_BRAIN Study Vault currently contains:`,
      fileLines,
      `Rules for Study Brain / Drive questions:`,
      `- When the user asks "what files are in my Study Brain / Drive?" or references any saved study note above by name, accurately list their saved AI_STUDY_BRAIN files with subject tags and page counts.`,
      `- You only have the retrieved excerpts of a file when it is explicitly attached to the message as an [AI_STUDY_BRAIN: ...] context block (either manually attached or via Auto-search Study Brain). If it is not attached yet, remind the user they can open the Tools drawer -> Study Brain tab and click "Attach to chat" (or enable "Auto-search Study Brain") to search across all pages.`,
      `- If a file IS attached to the message, read and cite its retrieved chunks directly using explicit [Book name, p. 123] citations immediately after each claim taken from the notes, and always check the provided Table of Contents / tocOutline before stating what the document covers.`,
      ...(extraGuidance ? [extraGuidance] : []),
      `- Never fabricate or guess contents of unattached files.`,
    ].join('\n');
  }

  return [
    `[READ-ONLY AI_STUDY_BRAIN STUDY VAULT — CURRENTLY EMPTY]`,
    `- The user has no saved study files in their built-in AI_STUDY_BRAIN Study Vault yet.`,
    `- If the user asks about their Study Brain or Drive files, tell them their AI_STUDY_BRAIN vault is currently empty and guide them to open the Tools drawer -> Study Brain tab to upload a .pdf, .txt, or .md file or save a Quick Note (no Google Drive OAuth setup needed), then click "Attach to chat" to study with it.`,
  ].join('\n');
}

/**
 * Trims older history turns first for Groq/OpenRouter failovers when a conversation
 * has very large code/problem pastes, while ALWAYS keeping the full current user message intact.
 */
function trimMessagesForExternalProvider(
  messages: ChatTurnMessage[],
  maxTotalChars = OPENAI_MAX_PROMPT_CHARS
): ChatTurnMessage[] {
  if (messages.length <= 1) {
    return messages;
  }
  const latest = messages[messages.length - 1];
  const kept: ChatTurnMessage[] = [latest];
  let totalChars = latest.content.length;

  for (let i = messages.length - 2; i >= 0; i--) {
    const candidate = messages[i];
    if (totalChars + candidate.content.length > maxTotalChars) {
      break;
    }
    kept.unshift(candidate);
    totalChars += candidate.content.length;
  }

  return kept;
}

function estimatePromptTokens(systemInstruction: string, messages: ChatTurnMessage[]): number {
  let totalChars = systemInstruction.length;
  for (const msg of messages) {
    totalChars += msg.content.length;
  }
  // Use 3.2 chars/token so code/LaTeX/symbols never underestimate real BPE token counts on Groq.
  return Math.ceil(totalChars / 3.2);
}

/**
 * Builds a compact yet complete system instruction for Groq on_demand models (or 413 retry)
 * when the full system prompt + history exceeds the token budget.
 * Preserves Syntrax AI identity, zero-placeholder C++20 rules, and 3-Gate Deep Solve harness tags
 * while stripping verbose repetitive boilerplate so 100% of the user's pasted problem statement fits.
 */
function compactSystemInstructionPreservingCodingRules(
  systemInstruction: string,
  maxChars: number
): string {
  let cleaned = systemInstruction.replace(
    /\[READ-ONLY AI_STUDY_BRAIN STUDY VAULT[^\]]*\][\s\S]*?(?=\n\n\[|$)/,
    ''
  );
  if (cleaned.length <= maxChars) {
    return cleaned.trim();
  }
  const hasFluxHarnessRule =
    cleaned.includes('FLUX_HARNESS_START') || cleaned.includes('FLUX_STRESS_TEST');
  const harnessDirective = hasFluxHarnessRule
    ? [
        '',
        '[3-GATE C++20 DEEP SOLVE HARNESS REQUIREMENT]',
        'Inside your single ```cpp code block, use `#include <bits/stdc++.h>`, `long long` for 64-bit values, fast I/O, and include the verification harness between `// <<<FLUX_HARNESS_START>>>` and `// <<<FLUX_HARNESS_END>>>` containing both `#ifdef FLUX_STRESS_TEST` (brute-force oracle + small random generator) and `#ifdef FLUX_TLE_TEST` (adversarial Max-N generator), while normal `main()` solves standard competitive programming stdin/stdout.',
      ].join('\n')
    : '';
  const headBudget = Math.max(800, maxChars - harnessDirective.length - 80);
  return `${cleaned.slice(0, headBudget).trimEnd()}${harnessDirective}`;
}

/**
 * Compacts any prompt payload for a 1-time automatic retry when an upstream provider
 * returns HTTP 413_too_large: preserves 100% of the user's pasted problem statement
 * while trimming older history and verbose system prompt padding.
 */
function buildTightCompactedPromptFor413Retry(params: {
  systemInstruction: string;
  messages: ChatTurnMessage[];
  rawSlidingMessages?: ChatTurnMessage[];
  maxTargetTokens?: number;
}): {
  systemInstruction: string;
  messages: ChatTurnMessage[];
} {
  const targetTokens = params.maxTargetTokens ?? 3_800;
  const maxTotalChars = Math.floor(targetTokens * 3.0);
  const rawLatestUser =
    [...(params.rawSlidingMessages ?? params.messages)]
      .reverse()
      .find((m) => m.role === 'user')?.content ??
    params.messages[params.messages.length - 1]?.content ??
    '';

  // Always preserve 100% of the user's pasted problem statement
  const systemBudgetChars = Math.min(
    2_200,
    Math.max(1_100, maxTotalChars - rawLatestUser.length - 400)
  );
  const compactSystem = compactSystemInstructionPreservingCodingRules(
    params.systemInstruction,
    systemBudgetChars
  );

  return {
    systemInstruction: compactSystem,
    messages: [{ role: 'user', content: rawLatestUser }],
  };
}

/**
 * Keeps inline base64 image payloads safely within Gemini inline payload limits
 * so large or multi-image requests never trigger HTTP 413_too_large.
 */
function capImagesForGeminiPayload<T extends ChatImageAttachment>(
  images: T[] | undefined
): T[] | undefined {
  if (!images || images.length === 0) {
    return undefined;
  }
  const kept: T[] = [];
  let totalBase64Chars = 0;

  for (const img of images) {
    const len = img.base64Data.length;
    if (len > MAX_GEMINI_SINGLE_IMAGE_BASE64_CHARS) {
      console.info(
        `[Syntrax AI] Skipping oversized image "${img.name ?? 'attachment'}" (${len} base64 chars > ${MAX_GEMINI_SINGLE_IMAGE_BASE64_CHARS} cap) to prevent 413_too_large.`
      );
      continue;
    }
    if (kept.length > 0 && totalBase64Chars + len > MAX_GEMINI_TOTAL_IMAGES_BASE64_CHARS) {
      console.info(
        `[Syntrax AI] Capping inline Gemini image payload at ${kept.length} image(s) (${totalBase64Chars} base64 chars) to prevent 413_too_large.`
      );
      break;
    }
    kept.push(img);
    totalBase64Chars += len;
  }

  // If a single user-uploaded image was slightly above 1.2M (within the 1.5M route cap) and no other image survived,
  // keep the single smallest image rather than silently stripping all vision input.
  if (kept.length === 0 && images.length > 0) {
    const smallest = [...images].sort((a, b) => a.base64Data.length - b.base64Data.length)[0];
    if (smallest.base64Data.length <= MAX_GEMINI_TOTAL_IMAGES_BASE64_CHARS) {
      return [smallest];
    }
    return undefined;
  }

  return kept;
}

/**
 * Provider-aware token budget guard for Groq free `on_demand` models:
 * - Large-window providers keep >= 8,500 tokens (`COD_FALLBACK_TARGET_TOKENS = 8_500`),
 *   Wait: Groq `on_demand` requests are strictly capped to <= 4,500 tokens
 *   (`GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS = 4_500`) across all lanes (including Cod Cilo)
 *   while ALWAYS preserving 100% of the user's pasted problem statement and trimming only
 *   older conversation history and verbose system prompt padding so `groq/openai/gpt-oss-120b`
 *   and `groq/qwen/qwen3.8-27b` NEVER fail with `413_too_large`.
 */
function preparePromptForGroqOnDemand(params: {
  systemInstruction: string;
  slidingMessages: ChatTurnMessage[];
  externalMessages: ChatTurnMessage[];
  attachments?: ChatContextAttachment[];
  hasRemainingHighContextProvider: boolean;
  isCodLane?: boolean;
}):
  | {
      action: 'send';
      systemInstruction: string;
      messages: ChatTurnMessage[];
      estimatedTokens: number;
      compacted: boolean;
    }
  | {
      action: 'skip';
      estimatedTokens: number;
      reason: string;
    } {
  const baselineTrimmed = trimMessagesForExternalProvider(params.externalMessages);
  const initialTokens = estimatePromptTokens(params.systemInstruction, baselineTrimmed);
  const maxAllowedTokens = GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS;

  if (initialTokens <= maxAllowedTokens) {
    return {
      action: 'send',
      systemInstruction: params.systemInstruction,
      messages: baselineTrimmed,
      estimatedTokens: initialTokens,
      compacted: false,
    };
  }

  const latestRawUser =
    [...params.slidingMessages].reverse().find((m) => m.role === 'user')?.content ??
    baselineTrimmed[baselineTrimmed.length - 1]?.content ??
    '';

  if (params.isCodLane) {
    // Coding / Deep Solve lane ("Cod Cilo") on Groq on_demand:
    // Cap total Groq prompt to <= 4,500 tokens while ALWAYS preserving 100% of the user's
    // pasted problem statement (`latestRawUser`) and trimming only verbose system/history padding.
    const userProblemChars = latestRawUser.length;
    const remainingForSystemAndHistory = Math.max(
      1_600,
      GROQ_ON_DEMAND_COMPACT_MAX_CHARS - userProblemChars
    );
    const systemBudgetChars = Math.min(
      3_600,
      Math.max(1_500, Math.floor(remainingForSystemAndHistory * 0.7))
    );
    const compactSystem = compactSystemInstructionPreservingCodingRules(
      params.systemInstruction,
      systemBudgetChars
    );
    const historyBudgetChars = Math.max(
      userProblemChars,
      GROQ_ON_DEMAND_COMPACT_MAX_CHARS - compactSystem.length
    );

    // Keep 100% of the latest user problem statement plus any recent turns that fit in historyBudgetChars
    const candidateMessages =
      params.slidingMessages.length > 0
        ? trimMessagesForExternalProvider(params.slidingMessages, historyBudgetChars)
        : [{ role: 'user' as const, content: latestRawUser }];
    const guaranteedMessages: ChatTurnMessage[] =
      candidateMessages.length > 0
        ? candidateMessages.map((m, idx) =>
            idx === candidateMessages.length - 1 ? { ...m, content: latestRawUser } : m
          )
        : [{ role: 'user', content: latestRawUser }];

    let codTokens = estimatePromptTokens(compactSystem, guaranteedMessages);
    if (codTokens > GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS && guaranteedMessages.length > 1) {
      // Drop older history turns so 100% of the user's pasted problem statement stays intact
      const singleTurnMessages: ChatTurnMessage[] = [{ role: 'user', content: latestRawUser }];
      codTokens = estimatePromptTokens(compactSystem, singleTurnMessages);
      return {
        action: 'send',
        systemInstruction: compactSystem,
        messages: singleTurnMessages,
        estimatedTokens: codTokens,
        compacted: true,
      };
    }

    return {
      action: 'send',
      systemInstruction: compactSystem,
      messages: guaranteedMessages,
      estimatedTokens: codTokens,
      compacted: true,
    };
  }

  const totalAttachmentChars = (params.attachments ?? []).reduce(
    (sum, att) => sum + att.content.length,
    0
  );
  const hasLargeBookContext =
    totalAttachmentChars >= 12_000 &&
    (params.attachments ?? []).some(
      (att) => att.type === 'pdf_book' || att.type === 'pdf_question' || att.type === 'study_brain'
    );

  // When a large Book/PDF context is attached and a high-context provider (Gemini / OpenRouter / Z.ai / etc.)
  // is available later in the failover chain, skip Groq cleanly instead of throwing 413 or truncating the book.
  if (hasLargeBookContext && params.hasRemainingHighContextProvider) {
    return {
      action: 'skip',
      estimatedTokens: initialTokens,
      reason: `~${initialTokens} tok > ${GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS}; routing large PDF context to high-context provider`,
    };
  }

  // Compact system prompt Study Vault outline & verbose padding first while preserving 100% of user's prompt
  const compactedSystem = compactSystemInstructionPreservingCodingRules(
    params.systemInstruction,
    Math.min(4_200, Math.max(1_600, GROQ_ON_DEMAND_COMPACT_MAX_CHARS - latestRawUser.length - 400))
  );

  const maxMessageChars = Math.max(
    latestRawUser.length,
    GROQ_ON_DEMAND_COMPACT_MAX_CHARS - compactedSystem.length - 200
  );
  const attachmentBudget = Math.max(0, maxMessageChars - latestRawUser.length - 600);

  const rebuiltWithTrimmedAttachments =
    params.attachments && params.attachments.length > 0 && attachmentBudget >= 1_200
      ? injectAttachmentsIntoLatestUserTurn(
          params.slidingMessages,
          params.attachments,
          attachmentBudget
        )
      : params.slidingMessages;

  let compactedMessages = trimMessagesForExternalProvider(
    rebuiltWithTrimmedAttachments,
    maxMessageChars
  );

  if (
    estimatePromptTokens(compactedSystem, compactedMessages) > GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS &&
    compactedMessages.length > 1
  ) {
    compactedMessages = [compactedMessages[compactedMessages.length - 1]];
  }

  const compactedTokens = estimatePromptTokens(compactedSystem, compactedMessages);
  if (compactedTokens > GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS && params.hasRemainingHighContextProvider) {
    return {
      action: 'skip',
      estimatedTokens: compactedTokens,
      reason: `~${compactedTokens} tok exceeds ${GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS} Groq cap`,
    };
  }

  return {
    action: 'send',
    systemInstruction: compactedSystem,
    messages: compactedMessages,
    estimatedTokens: compactedTokens,
    compacted: true,
  };
}

function resolveThinkingCapMs(
  provider: AiProviderId,
  model: string,
  isHeavyTimeoutEligible: boolean
): number {
  // Cap per-model timeout for ALL external fallback providers to 20s (instead of 65s)
  // so hanging :free queues never waste minutes.
  if (provider !== 'gemini') {
    return EXTERNAL_FALLBACK_MAX_TIMEOUT_MS;
  }
  if (!isHeavyTimeoutEligible) {
    return STANDARD_THINKING_TOTAL_CAP_MS;
  }
  const key = `${provider}/${model}`;
  if (
    SHORT_THINKING_CAP_HEAVY_MODELS.has(key) ||
    model.includes('ernie-5.5') ||
    model.includes('command-a-plus')
  ) {
    return SHORT_HEAVY_THINKING_CAP_MS;
  }
  return HEAVY_THINKING_TOTAL_CAP_MS;
}

/**
 * Manages the initial first-token timeout, thinking-chunk & keep-alive resets bounded by
 * per-model total thinking ceilings (20s external fallback cap / 35s-65s Gemini),
 * and the 15s mid-stream stall watchdog.
 */
function createStreamWatchdog(params: {
  controller: AbortController;
  firstTokenTimeoutMs: number;
  firstTokenReasonCode: FailoverReasonCode;
  midStreamStallMs: number;
  maxThinkingCapMs?: number;
}) {
  const startedAt = Date.now();
  const maxThinkingCapMs = params.maxThinkingCapMs ?? STANDARD_THINKING_TOTAL_CAP_MS;
  const thinkingCapReasonCode: FailoverReasonCode =
    maxThinkingCapMs <= EXTERNAL_FALLBACK_MAX_TIMEOUT_MS
      ? 'thinking_cap_timeout_20s'
      : maxThinkingCapMs <= SHORT_HEAVY_THINKING_CAP_MS
        ? 'thinking_cap_timeout_35s'
        : maxThinkingCapMs <= HEAVY_THINKING_TOTAL_CAP_MS
          ? 'thinking_cap_timeout_65s'
          : 'thinking_cap_timeout_75s';
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let thinkingCapTimerId: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let visibleStarted = false;
  let rejectWatchdog!: (reason: StreamFailoverError) => void;

  const watchdogPromise = new Promise<never>((_resolve, reject) => {
    rejectWatchdog = reject;
  });
  watchdogPromise.catch(() => {});

  const clearInactivity = () => {
    if (timerId !== undefined) {
      clearTimeout(timerId);
      timerId = undefined;
    }
  };

  const clearThinkingCap = () => {
    if (thinkingCapTimerId !== undefined) {
      clearTimeout(thinkingCapTimerId);
      thinkingCapTimerId = undefined;
    }
  };

  const trigger = (reasonCode: FailoverReasonCode) => {
    if (settled) {
      return;
    }
    settled = true;
    clearInactivity();
    clearThinkingCap();
    params.controller.abort();
    rejectWatchdog(new StreamFailoverError(reasonCode, true));
  };

  timerId = setTimeout(() => {
    trigger(params.firstTokenReasonCode);
  }, params.firstTokenTimeoutMs);

  const resetThinkingWatchdog = () => {
    if (settled || visibleStarted) {
      return;
    }
    if (thinkingCapTimerId === undefined) {
      const remainingCapMs = Math.max(1_000, maxThinkingCapMs - (Date.now() - startedAt));
      thinkingCapTimerId = setTimeout(() => {
        trigger(thinkingCapReasonCode);
      }, remainingCapMs);
    }
    clearInactivity();
    timerId = setTimeout(() => {
      trigger(params.firstTokenReasonCode);
    }, params.firstTokenTimeoutMs);
  };

  const armMidStreamStallTimer = () => {
    if (settled) {
      return;
    }
    visibleStarted = true;
    clearThinkingCap();
    clearInactivity();
    timerId = setTimeout(() => {
      trigger('mid_stream_stall_15s');
    }, params.midStreamStallMs);
  };

  const dispose = () => {
    settled = true;
    clearInactivity();
    clearThinkingCap();
  };

  return {
    watchdogPromise,
    resetThinkingWatchdog,
    armMidStreamStallTimer,
    dispose,
    isTriggered: () => settled,
  };
}

interface GeminiStreamPart {
  text?: string;
  thought?: boolean;
}

interface GeminiGroundingChunk {
  web?: {
    uri?: string;
    title?: string;
  };
}

interface GeminiStreamChunk {
  text?: string;
  candidates?: Array<{
    content?: {
      parts?: GeminiStreamPart[];
    };
    groundingMetadata?: {
      groundingChunks?: GeminiGroundingChunk[];
    };
  }>;
}

function collectGeminiGroundingSources(
  chunk: GeminiStreamChunk | undefined,
  collector: Map<string, WebSearchSource>
): void {
  if (collector.size >= MAX_WEB_SEARCH_SOURCES) {
    return;
  }
  const groundingChunks = chunk?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(groundingChunks) || groundingChunks.length === 0) {
    return;
  }
  for (const item of groundingChunks) {
    if (collector.size >= MAX_WEB_SEARCH_SOURCES) {
      break;
    }
    const rawUri = typeof item?.web?.uri === 'string' ? item.web.uri.trim() : '';
    if (!rawUri) {
      continue;
    }
    try {
      const parsed = new URL(rawUri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        continue;
      }
      const normalizedUrl = parsed.toString().slice(0, 2048);
      if (collector.has(normalizedUrl)) {
        continue;
      }
      const rawTitle =
        typeof item?.web?.title === 'string'
          ? item.web.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 140)
          : '';
      const fallbackHost = parsed.hostname.replace(/^www\./i, '');
      collector.set(normalizedUrl, {
        title: rawTitle || fallbackHost || 'Web Source',
        url: normalizedUrl,
      });
    } catch {
      // Ignore malformed grounding URIs cleanly.
    }
  }
}

function extractGeminiChunkParts(chunk: GeminiStreamChunk | undefined): {
  visibleText: string;
  hasThought: boolean;
} {
  const parts = chunk?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts) && parts.length > 0) {
    let visibleText = '';
    let hasThought = false;
    for (const part of parts) {
      if (part?.thought === true) {
        hasThought = true;
      } else if (typeof part?.text === 'string' && part.text.length > 0) {
        visibleText += part.text;
      }
    }
    return { visibleText, hasThought };
  }

  return {
    visibleText: typeof chunk?.text === 'string' ? chunk.text : '',
    hasThought: false,
  };
}

function extractOpenAiContentParts(rawContent: unknown): {
  visibleText: string;
  hasThinking: boolean;
} {
  if (typeof rawContent === 'string') {
    return { visibleText: rawContent, hasThinking: false };
  }
  if (Array.isArray(rawContent)) {
    let visibleText = '';
    let hasThinking = false;
    for (const part of rawContent) {
      if (typeof part === 'string') {
        visibleText += part;
      } else if (typeof part === 'object' && part !== null) {
        const rec = part as {
          type?: unknown;
          text?: unknown;
          content?: unknown;
        };
        const partType = typeof rec.type === 'string' ? rec.type.toLowerCase() : '';
        if (partType === 'thinking' || partType === 'reasoning') {
          hasThinking = true;
          continue;
        }
        if (partType === 'text' || partType === '') {
          if (typeof rec.text === 'string') {
            visibleText += rec.text;
          } else if (typeof rec.content === 'string') {
            visibleText += rec.content;
          }
        }
      }
    }
    return { visibleText, hasThinking };
  }
  return { visibleText: '', hasThinking: false };
}

function countOpenAiReasoningChars(obj?: {
  reasoning?: unknown;
  reasoning_content?: unknown;
  thinking?: unknown;
}): number {
  if (!obj) {
    return 0;
  }
  const measureField = (val: unknown): number => {
    if (typeof val === 'string') {
      return val.length;
    }
    if (Array.isArray(val)) {
      let total = 0;
      for (const item of val) {
        if (typeof item === 'string') {
          total += item.length;
        } else if (typeof item === 'object' && item !== null) {
          const rec = item as { text?: unknown; content?: unknown };
          if (typeof rec.text === 'string') total += rec.text.length;
          else if (typeof rec.content === 'string') total += rec.content.length;
        }
      }
      return total;
    }
    return 0;
  };
  return (
    measureField(obj.reasoning) +
    measureField(obj.reasoning_content) +
    measureField(obj.thinking)
  );
}

function hasOpenAiReasoningField(obj?: {
  reasoning?: unknown;
  reasoning_content?: unknown;
  thinking?: unknown;
}): boolean {
  return countOpenAiReasoningChars(obj) > 0;
}

async function streamFromGemini(params: {
  ai: GoogleGenAI;
  model: string;
  systemInstruction: string;
  messages: ChatTurnMessage[];
  images?: ChatImageAttachment[];
  video?: ChatVideoAttachment;
  youtubeUrl?: string;
  isHeavy: boolean;
  jsonMode?: boolean;
  webSearch?: boolean;
  maxOutputTokens: number;
  firstTokenTimeoutMs: number;
  firstTokenReasonCode: FailoverReasonCode;
  signal?: AbortSignal;
  onThinkingPing?: () => void;
  onFirstChunk: () => void;
  onDelta: (text: string) => void;
}): Promise<{ produced: boolean; sources: WebSearchSource[]; webSearchUsed: boolean }> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  params.signal?.addEventListener('abort', forwardAbort, { once: true });

  const watchdog = createStreamWatchdog({
    controller,
    firstTokenTimeoutMs: params.firstTokenTimeoutMs,
    firstTokenReasonCode: params.firstTokenReasonCode,
    midStreamStallMs: MID_STREAM_STALL_TIMEOUT_MS,
    maxThinkingCapMs: params.isHeavy
      ? HEAVY_THINKING_TOTAL_CAP_MS
      : STANDARD_THINKING_TOTAL_CAP_MS,
  });

  try {
    let latestUserIdx = -1;
    for (let idx = params.messages.length - 1; idx >= 0; idx--) {
      if (params.messages[idx].role === 'user') {
        latestUserIdx = idx;
        break;
      }
    }

    const safeGeminiImages = capImagesForGeminiPayload(params.images);

    const contents = params.messages.map((msg, idx) => {
      const parts: Array<
        | { text: string }
        | { inlineData: { mimeType: ChatImageMimeType | ChatVideoMimeType; data: string } }
        | { fileData: { fileUri: string } }
      > = [{ text: msg.content }];

      if (idx === latestUserIdx) {
        if (safeGeminiImages && safeGeminiImages.length > 0) {
          for (const img of safeGeminiImages) {
            parts.push({
              inlineData: {
                mimeType: img.mimeType,
                data: img.base64Data,
              },
            });
          }
        }
        if (params.video) {
          parts.push({
            inlineData: {
              mimeType: params.video.mimeType,
              data: params.video.base64Data,
            },
          });
        }
        if (params.youtubeUrl) {
          parts.push({
            fileData: {
              fileUri: params.youtubeUrl,
            },
          });
        }
      }

      return {
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts,
      };
    });

    const effectiveMaxOutputTokens = params.isHeavy
      ? Math.max(params.maxOutputTokens, HEAVY_GEMINI_MAX_OUTPUT_TOKENS)
      : params.maxOutputTokens;

    let lastPingAt = 0;
    const emitThrottledPing = () => {
      const now = Date.now();
      if (now - lastPingAt >= THINKING_PING_THROTTLE_MS) {
        lastPingAt = now;
        params.onThinkingPing?.();
      }
    };

    const runGeminiStream = async (
      allowThinkingConfig: boolean,
      allowWebSearch: boolean
    ): Promise<{ produced: boolean; sources: WebSearchSource[]; webSearchUsed: boolean }> => {
      let iterator: AsyncIterator<unknown> | null = null;
      let emittedAny = false;
      let sawAnyChunk = false;
      const groundingSources = new Map<string, WebSearchSource>();

      const isGemini4 = params.model.startsWith('gemini-4');
      const thinkingConfig = allowThinkingConfig
        ? params.isHeavy
          ? isGemini4
            ? { thinkingLevel: ThinkingLevel.HIGH, includeThoughts: true }
            : { thinkingBudget: 4096, includeThoughts: true }
          : supportsThinkingLevel(params.model)
            ? { thinkingLevel: ThinkingLevel.LOW }
            : undefined
        : undefined;
      const useGoogleSearchTool = allowWebSearch && !params.jsonMode;

      try {
        const stream = await raceWithWatchdog(
          params.ai.models.generateContentStream({
            model: params.model,
            contents,
            config: {
              abortSignal: controller.signal,
              systemInstruction: params.systemInstruction,
              maxOutputTokens: effectiveMaxOutputTokens,
              ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
              ...(thinkingConfig ? { thinkingConfig } : {}),
              ...(useGoogleSearchTool ? { tools: [{ googleSearch: {} }] } : {}),
            },
          }),
          watchdog.watchdogPromise
        );

        iterator = stream[Symbol.asyncIterator]();

        while (true) {
          if (params.signal?.aborted) {
            break;
          }

          const step = (await raceWithWatchdog(
            iterator.next(),
            watchdog.watchdogPromise
          )) as IteratorResult<GeminiStreamChunk>;

          if (step.done) {
            break;
          }

          if (params.signal?.aborted || watchdog.isTriggered()) {
            break;
          }

          sawAnyChunk = true;
          if (useGoogleSearchTool) {
            collectGeminiGroundingSources(step.value, groundingSources);
          }
          const { visibleText, hasThought } = extractGeminiChunkParts(step.value);

          if (hasThought && visibleText.length === 0) {
            if (!emittedAny) {
              watchdog.resetThinkingWatchdog();
            } else {
              watchdog.armMidStreamStallTimer();
            }
            emitThrottledPing();
          }

          if (visibleText.length > 0) {
            if (!emittedAny) {
              emittedAny = true;
              params.onFirstChunk();
            }
            watchdog.armMidStreamStallTimer();
            params.onDelta(visibleText);
          }
        }

        return {
          produced: emittedAny,
          sources: Array.from(groundingSources.values()).slice(0, MAX_WEB_SEARCH_SOURCES),
          webSearchUsed: useGoogleSearchTool,
        };
      } catch (err) {
        const canRetryBeforeOutput =
          !emittedAny &&
          !sawAnyChunk &&
          !params.signal?.aborted &&
          !watchdog.isTriggered();

        if (
          canRetryBeforeOutput &&
          allowThinkingConfig &&
          thinkingConfig !== undefined &&
          isThinkingConfigError(err)
        ) {
          console.info(
            `[Syntrax AI] "${params.model}" rejected thinkingConfig; retrying same model once without thinkingConfig.`
          );
          return runGeminiStream(false, allowWebSearch);
        }

        if (
          canRetryBeforeOutput &&
          useGoogleSearchTool &&
          isGoogleSearchConfigError(err)
        ) {
          console.info(
            `[Syntrax AI] "${params.model}" rejected googleSearch tool; retrying same model once without googleSearch.`
          );
          return runGeminiStream(false, false);
        }

        throw err;
      } finally {
        if (iterator && typeof iterator.return === 'function') {
          iterator.return().catch(() => {});
        }
      }
    };

    return await runGeminiStream(true, Boolean(params.webSearch));
  } finally {
    watchdog.dispose();
    params.signal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Streaming filter that cleanly strips `<think>...</think>` reasoning blocks
 * even when tag boundaries split across SSE chunks, while reporting suppressed
 * thinking activity so watchdogs stay alive.
 */
function createThinkTagStreamFilter() {
  const OPEN_TAG = '<think>';
  const CLOSE_TAG = '</think>';
  let inThink = false;
  let pending = '';

  const partialTagSuffixLength = (lower: string, tag: string): number => {
    const maxLen = Math.min(lower.length, tag.length - 1);
    for (let len = maxLen; len >= 1; len--) {
      if (lower.endsWith(tag.slice(0, len))) {
        return len;
      }
    }
    return 0;
  };

  const push = (chunk: string): { visible: string; hadThinking: boolean; thinkingChars: number } => {
    if (!chunk) {
      return { visible: '', hadThinking: false, thinkingChars: 0 };
    }
    pending += chunk;
    let visible = '';
    let hadThinking = false;
    let thinkingChars = 0;

    while (pending.length > 0) {
      const lower = pending.toLowerCase();
      if (!inThink) {
        const openIdx = lower.indexOf(OPEN_TAG);
        if (openIdx !== -1) {
          if (openIdx > 0) {
            visible += pending.slice(0, openIdx);
          }
          pending = pending.slice(openIdx + OPEN_TAG.length);
          inThink = true;
          hadThinking = true;
          continue;
        }
        const holdLen = partialTagSuffixLength(lower, OPEN_TAG);
        if (pending.length > holdLen) {
          visible += pending.slice(0, pending.length - holdLen);
          pending = pending.slice(pending.length - holdLen);
        }
        break;
      } else {
        hadThinking = true;
        const closeIdx = lower.indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          thinkingChars += closeIdx;
          pending = pending.slice(closeIdx + CLOSE_TAG.length);
          inThink = false;
          continue;
        }
        const holdLen = partialTagSuffixLength(lower, CLOSE_TAG);
        thinkingChars += Math.max(0, pending.length - holdLen);
        pending = holdLen > 0 ? pending.slice(pending.length - holdLen) : '';
        break;
      }
    }

    return { visible, hadThinking, thinkingChars };
  };

  const flush = (): string => {
    if (!inThink && pending.length > 0) {
      const tail = pending;
      pending = '';
      return tail;
    }
    pending = '';
    return '';
  };

  return { push, flush };
}

/**
 * Resolves safe per-provider, per-model max output token budgets so Groq, OpenRouter,
 * and Cohere models never fail with 400 cap violations while giving heavy solves full room.
 */
function resolveExternalTokenLimit(
  provider: Exclude<AiProviderId, 'gemini'>,
  model: string,
  isHeavyRequest: boolean,
  baseMaxOutputTokens: number
): number {
  if (provider === 'groq') {
    const isGroqReasoningModel =
      GROQ_GPT_OSS_MODELS.has(model) ||
      model === GROQ_QWEN_REASONING_MODEL ||
      model.startsWith('qwen/');
    if (isGroqReasoningModel || isHeavyRequest) {
      return Math.max(baseMaxOutputTokens, HEAVY_GROQ_MAX_COMPLETION_TOKENS);
    }
    return Math.min(baseMaxOutputTokens, STANDARD_GROQ_MAX_COMPLETION_TOKENS);
  }
  if (provider === 'openrouter') {
    if (
      isHeavyRequest &&
      (model === 'baidu/ernie-5.5-flash-preview:free' ||
        model === 'nvidia/nemotron-3-ultra-550b-a55b:free')
    ) {
      return HEAVY_OPENROUTER_FLAGSHIP_MAX_TOKENS;
    }
    return isHeavyRequest
      ? HEAVY_OPENROUTER_MAX_TOKENS
      : Math.min(baseMaxOutputTokens, STANDARD_OPENAI_MAX_TOKENS);
  }
  if (provider === 'zai') {
    return isHeavyRequest
      ? HEAVY_ZAI_MAX_TOKENS
      : Math.min(baseMaxOutputTokens, STANDARD_OPENAI_MAX_TOKENS);
  }
  if (provider === 'cohere') {
    if (model === 'command-a-03-2025') {
      return isHeavyRequest
        ? COHERE_COMMAND_A_03_MAX_TOKENS
        : Math.min(baseMaxOutputTokens, COHERE_COMMAND_A_03_MAX_TOKENS);
    }
    if (model === 'command-a-reasoning-08-2025' || model === 'command-a-plus-05-2026') {
      return isHeavyRequest
        ? HEAVY_COHERE_REASONING_MAX_TOKENS
        : Math.min(baseMaxOutputTokens, STANDARD_OPENAI_MAX_TOKENS);
    }
    return Math.min(baseMaxOutputTokens, COHERE_COMMAND_A_03_MAX_TOKENS);
  }
  if (provider === 'cloudflare') {
    return Math.min(
      baseMaxOutputTokens,
      isHeavyRequest ? STANDARD_OPENAI_MAX_TOKENS : CLOUDFLARE_DETAILED_MAX_TOKENS
    );
  }
  return baseMaxOutputTokens;
}

async function streamFromOpenAICompatible(params: {
  provider: Exclude<AiProviderId, 'gemini'>;
  endpointUrl: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  messages: ChatTurnMessage[];
  images?: ChatImageAttachment[];
  isHeavyRequest: boolean;
  maxOutputTokens: number;
  firstTokenTimeoutMs: number;
  firstTokenReasonCode: FailoverReasonCode;
  maxThinkingCapMs: number;
  extraHeaders?: Record<string, string>;
  signal?: AbortSignal;
  onThinkingPing?: () => void;
  onFirstChunk: () => void;
  onDelta: (text: string) => void;
}): Promise<boolean> {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  params.signal?.addEventListener('abort', forwardAbort, { once: true });

  const watchdog = createStreamWatchdog({
    controller,
    firstTokenTimeoutMs: params.firstTokenTimeoutMs,
    firstTokenReasonCode: params.firstTokenReasonCode,
    midStreamStallMs: MID_STREAM_STALL_TIMEOUT_MS,
    maxThinkingCapMs: params.maxThinkingCapMs,
  });

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    // Hard defense-in-depth vision guard: NEVER send image/base64 payloads to text-only external models
    if (
      params.images &&
      params.images.length > 0 &&
      !VISION_CAPABLE_EXTERNAL_MODELS.has(`${params.provider}/${params.model}`)
    ) {
      throw new StreamFailoverError(
        '400_bad_request',
        false,
        `text-only model ${params.provider}/${params.model} skipped for vision`
      );
    }

    const trimmedMessages = trimMessagesForExternalProvider(params.messages);
    let latestUserIdx = -1;
    for (let idx = trimmedMessages.length - 1; idx >= 0; idx--) {
      if (trimmedMessages[idx].role === 'user') {
        latestUserIdx = idx;
        break;
      }
    }

    const formattedMessages = trimmedMessages.map((m, idx) => {
      const safeText = m.content.trim().length > 0 ? m.content : ' ';
      if (
        idx === latestUserIdx &&
        params.images &&
        params.images.length > 0 &&
        params.provider !== 'groq'
      ) {
        return {
          role: m.role,
          content: [
            { type: 'text', text: safeText },
            ...params.images.map((img) => ({
              type: 'image_url',
              image_url: {
                url: `data:${img.mimeType};base64,${img.base64Data}`,
              },
            })),
          ],
        };
      }
      return { role: m.role, content: safeText };
    });

    const effectiveMaxTokens = resolveExternalTokenLimit(
      params.provider,
      params.model,
      params.isHeavyRequest,
      params.maxOutputTokens
    );

    const isGroqQwen =
      params.provider === 'groq' &&
      (params.model === GROQ_QWEN_REASONING_MODEL || params.model.startsWith('qwen/'));
    const isGroqGptOss =
      params.provider === 'groq' && GROQ_GPT_OSS_MODELS.has(params.model);

    const sanitizedSystemText =
      params.systemInstruction.trim().length > 0 ? params.systemInstruction : 'You are a helpful assistant.';

    const basePayload: Record<string, unknown> = {
      model: params.model,
      messages: [
        { role: 'system', content: sanitizedSystemText },
        ...formattedMessages,
      ],
      temperature: isGroqQwen && params.isHeavyRequest ? 0.6 : 0.7,
      stream: true,
    };

    if (params.provider === 'groq') {
      basePayload.max_completion_tokens = effectiveMaxTokens;
    } else {
      basePayload.max_tokens = effectiveMaxTokens;
    }

    let initialPayload: Record<string, unknown> = basePayload;
    if (params.provider === 'groq') {
      // Strictly strip unsupported OpenAI extension parameters for Groq models (especially Qwen)
      // to eliminate 400_bad_request failures. Groq Qwen's <think> blocks are already stripped by
      // createThinkTagStreamFilter(), so never send reasoning_format / reasoning_effort / top_p to Qwen.
      const groqMinimal: Record<string, unknown> = {
        model: params.model,
        messages: [
          { role: 'system', content: sanitizedSystemText },
          ...formattedMessages.map((msg) => ({
            role: msg.role,
            content: typeof msg.content === 'string' ? msg.content : String(msg.content ?? ' '),
          })),
        ],
        temperature: isGroqQwen && params.isHeavyRequest ? 0.6 : 0.7,
        max_completion_tokens: effectiveMaxTokens,
        stream: true,
      };
      if (isGroqGptOss) {
        // NEVER send reasoning_format to openai/gpt-oss-* models on Groq.
        // Always set reasoning_effort: "medium" with max_completion_tokens >= 16384 so gpt-oss-120b
        // never exhausts its token cap during hidden reasoning and returns empty_length_cap.
        groqMinimal.reasoning_effort = 'medium';
      }
      initialPayload = groqMinimal;
    }

    const hasOptionalGroqFields =
      params.provider === 'groq' &&
      ('reasoning_effort' in initialPayload ||
        'reasoning_format' in initialPayload ||
        'top_p' in initialPayload);

    const sendRequest = (bodyPayload: Record<string, unknown>) =>
      raceWithWatchdog(
        fetch(params.endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${params.apiKey}`,
            ...(params.extraHeaders ?? {}),
          },
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        }),
        watchdog.watchdogPromise
      );

    let response = await sendRequest(initialPayload);

    // Defensive retry: if ANY Groq model returns HTTP 400 when optional fields are present,
    // retry that same model once with strictly minimal Groq-compatible parameters before failing over.
    if (!response.ok && response.status === 400 && hasOptionalGroqFields) {
      try {
        await response.text();
      } catch {
        // Ignore unreadable body before retry
      }
      console.info(
        `[Syntrax AI] Retrying "groq/${params.model}" with strictly minimal parameters after HTTP 400.`
      );
      const {
        reasoning_effort: _omitEffort,
        reasoning_format: _omitFormat,
        top_p: _omitTopP,
        ...strippedPayload
      } = initialPayload;
      response = await sendRequest(strippedPayload);
    }

    // Automatic 1-time 413_too_large retry with tighter compaction:
    // If ANY provider returns HTTP 413 (or HTTP 400/429 with "request too large" / "tokens per minute" / "context_length_exceeded" on payload size),
    // compact system/history padding while preserving 100% of the user's pasted problem statement and retry once before skipping it.
    if (!response.ok && response.status === 413) {
      try {
        await response.text();
      } catch {
        // Ignore unreadable body before retry
      }
      const tightCompacted = buildTightCompactedPromptFor413Retry({
        systemInstruction: sanitizedSystemText,
        messages: trimmedMessages,
        maxTargetTokens: params.provider === 'groq' ? 3_400 : 4_200,
      });
      console.info(
        `[Syntrax AI] Retrying "${params.provider}/${params.model}" once with tighter compaction (~${estimatePromptTokens(
          tightCompacted.systemInstruction,
          tightCompacted.messages
        )} tokens) after HTTP 413.`
      );
      const retryPayload: Record<string, unknown> = {
        ...initialPayload,
        messages: [
          { role: 'system', content: tightCompacted.systemInstruction },
          ...tightCompacted.messages.map((m) => ({
            role: m.role,
            content: m.content.trim().length > 0 ? m.content : ' ',
          })),
        ],
      };
      if (params.provider === 'groq') {
        retryPayload.max_completion_tokens =
          isGroqGptOss || isGroqQwen
            ? Math.max(effectiveMaxTokens, HEAVY_GROQ_MAX_COMPLETION_TOKENS)
            : Math.min(effectiveMaxTokens, 3_072);
      } else {
        retryPayload.max_tokens = Math.min(effectiveMaxTokens, 4_096);
      }
      response = await sendRequest(retryPayload);
    }

    if (!response.ok) {
      let detail: string | undefined;
      try {
        const fullErrText = (await response.text()).trim();
        if (fullErrText) {
          try {
            const errJson = JSON.parse(fullErrText) as {
              error?:
                | {
                    message?: unknown;
                    code?: unknown;
                    type?: unknown;
                    metadata?: { raw?: unknown };
                  }
                | string;
              message?: unknown;
            };
            const extracted =
              typeof errJson.error === 'string'
                ? errJson.error
                : typeof errJson.error?.metadata?.raw === 'string'
                  ? errJson.error.metadata.raw
                  : typeof errJson.error?.message === 'string'
                    ? errJson.error.message
                    : typeof errJson.message === 'string'
                      ? errJson.message
                      : undefined;
            detail = sanitizeShortErrorDetail(extracted);
          } catch {
            detail = sanitizeShortErrorDetail(fullErrText.slice(0, 240));
          }
        }
      } catch {
        // Ignore unreadable error stream
      }
      const statusErr = new Error(`HTTP_${response.status}`) as Error & {
        status?: number;
        detail?: string;
      };
      statusErr.status = response.status;
      statusErr.detail = detail;
      throw statusErr;
    }

    if (!response.body) {
      throw new StreamFailoverError('empty_response', true);
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const thinkFilter = createThinkTagStreamFilter();
    let lineBuffer = '';
    let emittedAny = false;
    let sawThinkingBeforeVisible = false;
    let lastPingAt = 0;
    let lastFinishReason: string | null = null;
    let reasoningChars = 0;
    let rawChunks = 0;

    const emitThrottledPing = () => {
      const now = Date.now();
      if (now - lastPingAt >= THINKING_PING_THROTTLE_MS) {
        lastPingAt = now;
        params.onThinkingPing?.();
      }
    };

    const bumpWatchdogAlive = () => {
      if (!emittedAny) {
        watchdog.resetThinkingWatchdog();
      } else {
        watchdog.armMidStreamStallTimer();
      }
    };

    const emitVisibleChunk = (text: string) => {
      let out = text;
      if (!emittedAny && sawThinkingBeforeVisible) {
        out = out.replace(/^\s+/, '');
      }
      if (!out) {
        return;
      }
      if (!emittedAny) {
        emittedAny = true;
        params.onFirstChunk();
      }
      watchdog.armMidStreamStallTimer();
      params.onDelta(out);
    };

    const handleEmptyStreamDiagnostics = () => {
      if (emittedAny || params.signal?.aborted || watchdog.isTriggered()) {
        return;
      }
      console.info(
        `[Syntrax AI] Empty stream debug for "${params.provider}/${params.model}": finishReason=${lastFinishReason ?? 'none'}, reasoningChars=${reasoningChars}, rawChunks=${rawChunks}`
      );
      if (lastFinishReason === 'length') {
        throw new StreamFailoverError('empty_length_cap', true);
      }
    };

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.replace(/\r$/, '').trim();
      if (!line) {
        return false;
      }
      // SSE comment keep-alives (e.g. OpenRouter's `: OPENROUTER PROCESSING`) reset watchdog immediately.
      if (line.startsWith(':')) {
        bumpWatchdogAlive();
        emitThrottledPing();
        return false;
      }
      if (!line.startsWith('data:')) {
        return false;
      }
      const dataStr = line.slice('data:'.length).trim();
      if (dataStr === '[DONE]') {
        const trailing = thinkFilter.flush();
        if (trailing) {
          emitVisibleChunk(trailing);
        }
        return true;
      }
      try {
        const parsed = JSON.parse(dataStr) as {
          choices?: Array<{
            finish_reason?: unknown;
            delta?: {
              content?: unknown;
              reasoning?: unknown;
              reasoning_content?: unknown;
              thinking?: unknown;
            };
            message?: {
              content?: unknown;
              reasoning?: unknown;
              reasoning_content?: unknown;
              thinking?: unknown;
            };
          }>;
        };
        const choice = parsed.choices?.[0];
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason.length > 0) {
          lastFinishReason = choice.finish_reason;
        }
        const delta = choice?.delta;
        const message = choice?.message;

        const fromDelta = extractOpenAiContentParts(delta?.content);
        const fromMessage =
          fromDelta.visibleText.length === 0 && message?.content !== undefined
            ? extractOpenAiContentParts(message.content)
            : { visibleText: '', hasThinking: false };

        const rawVisibleText = fromDelta.visibleText || fromMessage.visibleText;
        const filtered = thinkFilter.push(rawVisibleText);
        const visibleText = filtered.visible;
        const deltaReasoningChars =
          countOpenAiReasoningChars(delta) +
          countOpenAiReasoningChars(message) +
          filtered.thinkingChars;
        if (deltaReasoningChars > 0) {
          reasoningChars += deltaReasoningChars;
        }
        const hasThinking =
          filtered.hadThinking ||
          fromDelta.hasThinking ||
          fromMessage.hasThinking ||
          deltaReasoningChars > 0;

        if (hasThinking && !emittedAny) {
          sawThinkingBeforeVisible = true;
        }

        if (hasThinking && visibleText.length === 0) {
          bumpWatchdogAlive();
          emitThrottledPing();
        }

        if (visibleText.length > 0) {
          emitVisibleChunk(visibleText);
        } else if (!hasThinking && !emittedAny) {
          // Valid SSE data frame with empty delta (provider warming up / metadata chunk)
          bumpWatchdogAlive();
          emitThrottledPing();
        }
      } catch (err) {
        if (err instanceof StreamFailoverError) {
          throw err;
        }
        // Ignore malformed keepalive chunks, but keep watchdog alive since data arrived.
        bumpWatchdogAlive();
        emitThrottledPing();
      }
      return false;
    };

    while (true) {
      if (params.signal?.aborted) {
        break;
      }

      const { value, done } = await raceWithWatchdog(reader.read(), watchdog.watchdogPromise);

      if (done) {
        lineBuffer += decoder.decode();
        if (lineBuffer.trim().length > 0) {
          processLine(lineBuffer);
        }
        const trailing = thinkFilter.flush();
        if (trailing) {
          emitVisibleChunk(trailing);
        }
        break;
      }

      if (params.signal?.aborted || watchdog.isTriggered()) {
        break;
      }

      // Reset watchdog immediately whenever ANY raw bytes arrive from the upstream stream.
      if (value && value.byteLength > 0) {
        rawChunks += 1;
        bumpWatchdogAlive();
        if (!emittedAny) {
          emitThrottledPing();
        }
      }

      lineBuffer += decoder.decode(value, { stream: true });
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const finished = processLine(rawLine);
        if (finished) {
          handleEmptyStreamDiagnostics();
          return emittedAny;
        }
      }
    }

    handleEmptyStreamDiagnostics();
    return emittedAny;
  } finally {
    watchdog.dispose();
    params.signal?.removeEventListener('abort', forwardAbort);
    if (reader) {
      reader.cancel().catch(() => {});
    }
  }
}

/**
 * Executes a zero-downtime multi-provider streaming chat completion across all configured providers:
 * - Heavy: geminiHeavyReasoning -> sambanovaHeavy -> openrouterHeavy -> mistralHeavy -> cohereModels -> groq -> cloudflare
 * - Standard: Gemini standard -> Groq -> Mistral standard -> SambaNova standard -> OpenRouter standard -> Cohere -> Cloudflare
 * - Fast Lane (trivial casual chat): gemini-3.5-flash-lite -> gemini-3.1-flash-lite -> gemini-3.8-flash -> standard fallbacks
 *
 * - Heavy reasoning models (all geminiHeavyReasoning + OpenRouter/SambaNova/Cohere heavy) first-token timeout: 45000ms (45s),
 *   with thinking-chunk watchdog resets up to a 75000ms total thinking cap and throttled `thinking_ping` heartbeats.
 * - Standard Gemini first-token timeout: 5000ms (5s).
 * - Standard fallback / JSON / vision / live web search first-token timeout: 20000ms (20s).
 * - Mid-stream inter-token watchdog: 15000ms max silence between chunks.
 * - Tracks `isHeavyModel`, `fallbackDowngraded`, `thinkingMs`, `sources`, `webSearchUsed`, and compact `attemptTrace`.
 */
export async function streamChatWithFallback(
  params: StreamChatParams
): Promise<{
  provider: AiProviderId;
  model: string;
  isHeavyModel: boolean;
  fallbackDowngraded: boolean;
  thinkingMs: number;
  attemptTrace: string[];
  sources: WebSearchSource[];
  webSearchUsed: boolean;
}> {
  const requestStartedAt = Date.now();
  totalChatRequests += 1;
  const attemptTrace: string[] = [];
  const guestFastOnly = Boolean(params.guestFastModelsOnly);
  const allowHeavyChain = guestFastOnly ? false : (params.tierBudget?.allowHeavyChain ?? true);
  const effectiveAnswerStyle: AnswerStyle = guestFastOnly
    ? 'normal'
    : (params.answerStyle ?? (params.specialistLane === 'nex' ? 'detailed' : 'normal'));
  const conciseFreeTier = guestFastOnly
    ? true
    : (params.tierBudget?.conciseFreeTier ?? false) &&
      !params.skipFreeTierConciseCap &&
      params.specialistLane !== 'nex' &&
      effectiveAnswerStyle !== 'detailed';
  const effectiveModelMode: ModelSelectionMode = guestFastOnly
    ? 'fast'
    : params.modelMode === 'thinking'
      ? allowHeavyChain
        ? 'thinking'
        : 'auto'
      : params.modelMode === 'fast'
        ? 'fast'
        : 'auto';
  const requestedHeavyPipeline =
    !guestFastOnly &&
    allowHeavyChain &&
    (effectiveModelMode === 'thinking' ||
      (effectiveModelMode !== 'fast' && params.complexity === 'heavy'));
  const hasImages = Boolean(params.images && params.images.length > 0);
  const hasVideoOrYouTube = Boolean(params.video || params.youtubeUrl);
  // Flash-lite fast lane is strictly reserved for casual greetings — never for nex concept/explain answers or image inputs
  const useFastLane =
    params.specialistLane === 'casual' &&
    (effectiveModelMode === 'fast' || Boolean(params.fastLane)) &&
    !requestedHeavyPipeline &&
    !params.webSearch &&
    !hasVideoOrYouTube &&
    !hasImages;

  const geminiMaxOutputTokens = requestedHeavyPipeline
    ? effectiveAnswerStyle === 'brief'
      ? Math.max(BRIEF_GEMINI_MAX_TOKENS, 3072)
      : HEAVY_GEMINI_MAX_OUTPUT_TOKENS
    : effectiveAnswerStyle === 'detailed'
      ? Math.max(
          params.tierBudget?.geminiMaxOutputTokens ?? DETAILED_GEMINI_MAX_TOKENS,
          DETAILED_GEMINI_MAX_TOKENS
        )
      : effectiveAnswerStyle === 'brief'
        ? conciseFreeTier
          ? Math.min(
              params.tierBudget?.geminiMaxOutputTokens ?? BRIEF_GEMINI_MAX_TOKENS,
              BRIEF_GEMINI_MAX_TOKENS
            )
          : BRIEF_GEMINI_MAX_TOKENS
        : conciseFreeTier
          ? params.tierBudget?.geminiMaxOutputTokens ?? NORMAL_GEMINI_MAX_TOKENS
          : useFastLane
            ? Math.min(
                params.tierBudget?.geminiMaxOutputTokens ?? NORMAL_GEMINI_MAX_TOKENS,
                CASUAL_FAST_LANE_MAX_TOKENS
              )
            : NORMAL_GEMINI_MAX_TOKENS;

  const openAiMaxOutputTokens = requestedHeavyPipeline
    ? effectiveAnswerStyle === 'brief'
      ? BRIEF_OPENAI_MAX_TOKENS
      : HEAVY_OPENAI_MAX_TOKENS
    : effectiveAnswerStyle === 'detailed'
      ? DETAILED_OPENAI_MAX_TOKENS
      : effectiveAnswerStyle === 'brief'
        ? conciseFreeTier
          ? Math.min(
              params.tierBudget?.openAiMaxOutputTokens ?? BRIEF_OPENAI_MAX_TOKENS,
              BRIEF_OPENAI_MAX_TOKENS
            )
          : BRIEF_OPENAI_MAX_TOKENS
        : conciseFreeTier
          ? Math.min(
              params.tierBudget?.openAiMaxOutputTokens ?? NORMAL_OPENAI_MAX_TOKENS,
              NORMAL_OPENAI_MAX_TOKENS
            )
          : useFastLane
            ? Math.min(CASUAL_FAST_LANE_MAX_TOKENS, NORMAL_OPENAI_MAX_TOKENS)
            : NORMAL_OPENAI_MAX_TOKENS;

  const slidingMessages = params.messages.slice(-MAX_SLIDING_WINDOW_MESSAGES);
  const geminiMessages = injectAttachmentsIntoLatestUserTurn(
    slidingMessages,
    params.attachments,
    GEMINI_MAX_ATTACHMENTS_CHARS
  );
  const externalMessages = injectAttachmentsIntoLatestUserTurn(
    slidingMessages,
    params.attachments,
    OPENAI_MAX_ATTACHMENTS_CHARS
  );
  const secrets = getServerSecrets();

  const { attempts: rawAttempts, skippedCooldown } = buildProviderAttempts(
    params.layer,
    requestedHeavyPipeline ? 'heavy' : 'standard',
    allowHeavyChain,
    useFastLane,
    params.specialistLane,
    hasImages,
    guestFastOnly
  );

  // Admin pinned preferredModel override: try exact provider/model FIRST if healthy & verified, then seamlessly fall back
  let orderedAttempts = rawAttempts;
  if (!guestFastOnly && allowHeavyChain && typeof params.preferredModel === 'string' && params.preferredModel.includes('/')) {
    const slashIdx = params.preferredModel.indexOf('/');
    const prefProviderRaw = params.preferredModel.slice(0, slashIdx).trim().toLowerCase();
    const prefModel = params.preferredModel.slice(slashIdx + 1).trim();
    if (
      isAiProviderId(prefProviderRaw) &&
      prefModel.length > 0 &&
      !isModelInCooldown(prefProviderRaw, prefModel)
    ) {
      const report = getModelCheckReport();
      const geminiVerifiedOrUnchecked =
        prefProviderRaw !== 'gemini' ||
        !report.checked ||
        report.chains.geminiHeavyReasoning.available.includes(prefModel) ||
        report.chains.geminiStandard.available.includes(prefModel) ||
        report.chains.router.available.includes(prefModel);
      const providerAvailable =
        prefProviderRaw === 'gemini'
          ? Boolean(secrets.geminiApiKey) && geminiVerifiedOrUnchecked
          : Boolean(resolveOpenAICompatibleProvider(prefProviderRaw, secrets));
      if (providerAvailable) {
        const heavyModel = isTrueHeavyReasoningModel(prefProviderRaw, prefModel);
        const pinnedAttempt: ProviderAttempt = {
          provider: prefProviderRaw,
          model: prefModel,
          isHeavy: requestedHeavyPipeline || heavyModel,
          isHeavyModel: heavyModel,
          heavyTimeoutEligible: requestedHeavyPipeline || heavyModel,
        };
        orderedAttempts = [
          pinnedAttempt,
          ...rawAttempts.filter(
            (a) => !(a.provider === pinnedAttempt.provider && a.model === pinnedAttempt.model)
          ),
        ];
      }
    }
  }

  let attempts = orderedAttempts;
  let relevantSkippedCooldown = skippedCooldown;
  if (hasVideoOrYouTube) {
    // Gemini natively supports inline video and public YouTube URLs; never route raw video to text-only providers
    attempts = attempts.filter((attempt) => attempt.provider === 'gemini');
    relevantSkippedCooldown = relevantSkippedCooldown.filter(
      (item) => item.attempt.provider === 'gemini'
    );
  } else if (hasImages) {
    attempts = attempts.filter(isVisionCapableAttempt);
    relevantSkippedCooldown = relevantSkippedCooldown.filter((item) =>
      isVisionCapableAttempt(item.attempt)
    );
  }

  // Record models skipped due to active cooldown so the Trace pill shows the real reason
  for (const skipped of relevantSkippedCooldown) {
    attemptTrace.push(skipped.traceEntry);
  }

  if (attempts.length === 0) {
    throw new Error(
      hasVideoOrYouTube
        ? 'Video and YouTube analysis requires a configured Gemini provider, which is not currently available.'
        : hasImages
          ? 'No vision-capable AI models are available right now. Please retry shortly.'
          : 'No AI providers are configured on the server.'
    );
  }

  const ai = getGeminiClient();
  const lastUserMessage =
    [...slidingMessages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const detectedLanguage = params.detectedLanguage ?? heuristicLanguage(lastUserMessage);
  let systemInstruction: string;
  if (params.systemInstructionOverride) {
    systemInstruction = params.systemInstructionOverride;
  } else {
    const baseSystemInstruction = params.specialistLane
      ? buildIsolatedLaneSystemPrompt(params.specialistLane, {
          preferredLanguage: params.preferredLanguage,
          detectedLanguage,
          conciseFreeTier,
          answerStyle: effectiveAnswerStyle,
          explanationStyle: params.explanationStyle,
          examMode: params.examMode,
          banglaSimple: params.banglaSimple,
          visualizeDryRun: params.visualizeDryRun,
        })
      : buildCoreSystemPrompt(params.layer, {
          preferredLanguage: params.preferredLanguage,
          detectedLanguage,
          conciseFreeTier,
          answerStyle: effectiveAnswerStyle,
          explanationStyle: params.explanationStyle,
        });
    const shouldIncludeStudyBrain = params.includeStudyBrainContext !== false;
    const parts: string[] = [baseSystemInstruction];
    if (shouldIncludeStudyBrain) {
      parts.push(
        buildStudyBrainContextInstruction(params.studyBrainFiles, params.studyBrainGuidance)
      );
    }
    if (params.extraSystemGuidance) {
      parts.push(params.extraSystemGuidance);
    }
    systemInstruction = parts.join('\n\n');
  }

  const displayName = LAYERS[params.layer].displayName;
  const isJsonGeneration = Boolean(params.jsonMode);
  const preloadedWebSources = params.preloadedWebSources ?? [];
  const hasPreloadedWebSources = preloadedWebSources.length > 0;
  // When universal Tavily web search already returned live results, inject them into EVERY provider
  // and skip duplicate Gemini googleSearch calls; otherwise keep native Gemini googleSearch fallback.
  const enableGeminiWebSearch =
    Boolean(params.webSearch) && !isJsonGeneration && !hasPreloadedWebSources;

  const hasPdfOrBookContext = (params.attachments ?? []).some(
    (att) => att.type === 'pdf_book' || att.type === 'pdf_question' || att.type === 'study_brain'
  );
  const isHeavyPromptForTimeout =
    effectiveAnswerStyle === 'detailed' ||
    hasPdfOrBookContext ||
    requestedHeavyPipeline ||
    hasImages ||
    hasVideoOrYouTube ||
    isJsonGeneration ||
    enableGeminiWebSearch;

  const enableRefusalGuard =
    !isJsonGeneration && (params.specialistLane === 'cod' || params.specialistLane === 'nex');
  const isCodOrCseLane =
    params.specialistLane === 'cod' || params.layer === 'cse';
  const trippedProvidersThisRequest = new Map<AiProviderId, FailoverReasonCode>();
  let consecutiveGeminiFailuresThisRequest = 0;
  let failoversThisRequest = 0;
  let dispatchedAttemptsThisRequest = 0;

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    if (params.signal?.aborted) {
      throw new Error('Client aborted request.');
    }

    // Cap total fallback attempts per Deep Solve / Cod Cilo request to a maximum of 5 models
    // so slow/hanging free endpoints never waste minutes.
    if (
      isCodOrCseLane &&
      dispatchedAttemptsThisRequest >= MAX_COD_DEEP_SOLVE_MODEL_ATTEMPTS
    ) {
      console.info(
        `[Syntrax AI] Reached max ${MAX_COD_DEEP_SOLVE_MODEL_ATTEMPTS} model attempts for Cod Cilo Deep Solve request; stopping further fallback hops.`
      );
      break;
    }

    // Skip slow/hanging OpenRouter :free, Z.ai, and Cohere models during Cod Cilo Deep Solve
    // if they already timed out once.
    if (
      isCodOrCseLane &&
      ((attempt.provider === 'openrouter' && attempt.model.includes(':free')) ||
        attempt.provider === 'zai' ||
        attempt.provider === 'cohere')
    ) {
      const strikeKey = getCooldownKey(attempt.provider, attempt.model);
      const strike = consecutiveTimeoutStrikes.get(strikeKey);
      const cdEntry = modelCooldownEntries.get(strikeKey);
      const hasTimedOutOnce =
        Boolean(strike && strike.count >= 1) ||
        Boolean(cdEntry && isTimeoutReasonCode(cdEntry.reason));
      if (hasTimedOutOnce) {
        attemptTrace.push(
          `${attempt.provider}/${attempt.model}: skipped (previous timeout 300s cooldown)`
        );
        continue;
      }
    }

    // Fast Cross-Provider Failover:
    // Never burn through 6+ Gemini models sequentially on a single request when Gemini is rate-limited (429),
    // overloaded (503), or unavailable. After MAX 2 consecutive Gemini failures on a request, immediately
    // jump to the healthiest ready non-Gemini provider (unless the request is video/YouTube which requires Gemini).
    if (
      attempt.provider === 'gemini' &&
      !hasVideoOrYouTube &&
      consecutiveGeminiFailuresThisRequest >= MAX_CONSECUTIVE_GEMINI_FAILURES_PER_REQUEST &&
      attempts.slice(i + 1).some((candidate) => candidate.provider !== 'gemini')
    ) {
      attemptTrace.push(
        `${attempt.provider}/${attempt.model}: skipped (fast cross-provider failover after ${consecutiveGeminiFailuresThisRequest} Gemini failures)`
      );
      continue;
    }

    // Skip all remaining models from a provider whose auth/billing circuit breaker just tripped (0ms)
    const trippedReason = trippedProvidersThisRequest.get(attempt.provider);
    if (trippedReason) {
      attemptTrace.push(
        `${attempt.provider}/${attempt.model}: cooldown (${formatFailoverReasonForTrace(trippedReason)})`
      );
      continue;
    }

    // Strict defense-in-depth vision filter: NEVER route image/base64 payloads to text-only models
    if (hasImages && !isVisionCapableAttempt(attempt)) {
      attemptTrace.push(`${attempt.provider}/${attempt.model}: skipped (text-only)`);
      continue;
    }

    // Provider-aware token budget guard for Groq free on_demand models
    let attemptSystemInstruction = systemInstruction;
    let attemptExternalMessages = externalMessages;
    if (attempt.provider === 'groq' && GROQ_FREE_ON_DEMAND_MODELS.has(attempt.model)) {
      const hasRemainingHighContextProvider = attempts
        .slice(i + 1)
        .some(
          (candidate) =>
            HIGH_CONTEXT_PROVIDERS.has(candidate.provider) &&
            !trippedProvidersThisRequest.has(candidate.provider) &&
            !isProviderInCooldown(candidate.provider)
        );
      const groqPrep = preparePromptForGroqOnDemand({
        systemInstruction,
        slidingMessages,
        externalMessages,
        attachments: params.attachments,
        hasRemainingHighContextProvider,
        isCodLane: isCodOrCseLane,
      });
      if (groqPrep.action === 'skip') {
        console.info(
          `[Syntrax AI] Skipping "groq/${attempt.model}" before dispatch (${groqPrep.reason}).`
        );
        attemptTrace.push(
          `${attempt.provider}/${attempt.model}: skipped (token budget ~${groqPrep.estimatedTokens})`
        );
        continue;
      }
      if (groqPrep.compacted) {
        console.info(
          `[Syntrax AI] Prepared prompt for "groq/${attempt.model}" at ~${groqPrep.estimatedTokens} tokens (target <= ${GROQ_ON_DEMAND_MAX_ESTIMATED_TOKENS}).`
        );
      }
      attemptSystemInstruction = groqPrep.systemInstruction;
      attemptExternalMessages = groqPrep.messages;
    } else if (attempt.provider !== 'gemini' && isCodOrCseLane) {
      // Keep >= 8,500 tokens (`COD_FALLBACK_TARGET_TOKENS = 8_500`) for large-window fallback providers
      // (Mistral, Z.ai, OpenRouter, SambaNova, Cohere, Cloudflare) while trimming only excessive history turns.
      const largeWindowBudgetChars = Math.max(
        22_000,
        COD_FALLBACK_TARGET_MAX_CHARS - attemptSystemInstruction.length
      );
      attemptExternalMessages = trimMessagesForExternalProvider(
        externalMessages,
        largeWindowBudgetChars
      );
    }

    let emittedAny = false;
    let metaEmitted = false;
    let thinkingMs = 0;
    let attemptFullText = '';
    let bufferedPrefix = '';
    let prefixReleased = !enableRefusalGuard;
    const isHeavyTimeoutEligible =
      hasVideoOrYouTube || (requestedHeavyPipeline && attempt.heavyTimeoutEligible);
    const isFallbackDowngraded = requestedHeavyPipeline && !attempt.isHeavyModel;

    let firstTokenTimeoutMs: number;
    let firstTokenReasonCode: FailoverReasonCode;
    if (attempt.provider !== 'gemini') {
      // Cap per-model timeout for external fallback providers to 20s (instead of 65s)
      // so hanging :free queues never waste minutes.
      firstTokenTimeoutMs = isHeavyTimeoutEligible || isHeavyPromptForTimeout || attempt.provider === 'zai'
        ? EXTERNAL_FALLBACK_MAX_TIMEOUT_MS
        : STANDARD_FALLBACK_FIRST_TOKEN_TIMEOUT_MS;
      firstTokenReasonCode =
        firstTokenTimeoutMs >= EXTERNAL_FALLBACK_MAX_TIMEOUT_MS
          ? 'first_token_timeout_20s'
          : 'first_token_timeout_15s';
    } else if (isHeavyTimeoutEligible) {
      firstTokenTimeoutMs = HEAVY_REASONING_FIRST_TOKEN_TIMEOUT_MS;
      firstTokenReasonCode = 'first_token_timeout_35s';
    } else if (isHeavyPromptForTimeout) {
      firstTokenTimeoutMs = HEAVY_PROMPT_GEMINI_FIRST_TOKEN_TIMEOUT_MS;
      firstTokenReasonCode = 'first_token_timeout_25s';
    } else {
      firstTokenTimeoutMs = STANDARD_GEMINI_FIRST_TOKEN_TIMEOUT_MS;
      firstTokenReasonCode = 'first_token_timeout_15s';
    }

    const maxThinkingCapMs = resolveThinkingCapMs(
      attempt.provider,
      attempt.model,
      isHeavyTimeoutEligible
    );

    const emitMetaOnce = () => {
      if (metaEmitted) {
        return;
      }
      metaEmitted = true;
      thinkingMs = Math.max(0, Date.now() - requestStartedAt);
      params.onMeta({
        layer: params.layer,
        displayName,
        provider: attempt.provider,
        model: attempt.model,
        complexity: params.complexity,
        language: detectedLanguage,
        isHeavyModel: attempt.isHeavyModel,
        fallbackDowngraded: isFallbackDowngraded,
        thinkingMs,
      });
    };

    const onFirstChunk = () => {
      if (!enableRefusalGuard) {
        emittedAny = true;
        emitMetaOnce();
      }
    };

    const handleAttemptDelta = (delta: string) => {
      if (!delta) {
        return;
      }
      attemptFullText += delta;
      if (!enableRefusalGuard) {
        params.onDelta(delta);
        return;
      }
      if (!prefixReleased) {
        bufferedPrefix += delta;
        if (isModelRefusal(bufferedPrefix)) {
          throw new StreamFailoverError('model_refusal', true, 'model refused request');
        }
        if (bufferedPrefix.length >= REFUSAL_PREFIX_BUFFER_CHARS) {
          prefixReleased = true;
          emittedAny = true;
          emitMetaOnce();
          params.onDelta(bufferedPrefix);
          bufferedPrefix = '';
        }
        return;
      }
      params.onDelta(delta);
    };

    const attemptStartedAt = Date.now();
    dispatchedAttemptsThisRequest += 1;

    try {
      let produced = false;
      let sources: WebSearchSource[] = [];
      let webSearchUsed = false;

      if (attempt.provider === 'gemini') {
        if (!ai) {
          throw new StreamFailoverError('403_auth_rejected', false);
        }
        try {
          const geminiResult = await streamFromGemini({
            ai,
            model: attempt.model,
            systemInstruction,
            messages: geminiMessages,
            images: params.images,
            video: params.video,
            youtubeUrl: params.youtubeUrl,
            isHeavy: attempt.isHeavy,
            jsonMode: params.jsonMode,
            webSearch: enableGeminiWebSearch,
            maxOutputTokens: geminiMaxOutputTokens,
            firstTokenTimeoutMs,
            firstTokenReasonCode,
            signal: params.signal,
            onThinkingPing: params.onThinkingPing,
            onFirstChunk,
            onDelta: handleAttemptDelta,
          });
          produced = geminiResult.produced;
          sources = geminiResult.sources;
          webSearchUsed = geminiResult.webSearchUsed;
        } catch (geminiErr) {
          const classified = classifyFailoverReason(geminiErr, {
            isHeavy: isHeavyTimeoutEligible,
            isExtendedTimeout: isHeavyPromptForTimeout,
            firstTokenReasonCode,
          });
          if (classified.reasonCode === '413_too_large' && !emittedAny) {
            const tight = buildTightCompactedPromptFor413Retry({
              systemInstruction,
              messages: geminiMessages,
              rawSlidingMessages: slidingMessages,
              maxTargetTokens: 4_200,
            });
            console.info(
              `[Syntrax AI] Retrying "gemini/${attempt.model}" once with tighter compaction after 413_too_large.`
            );
            const retryResult = await streamFromGemini({
              ai,
              model: attempt.model,
              systemInstruction: tight.systemInstruction,
              messages: tight.messages,
              images: params.images,
              video: params.video,
              youtubeUrl: params.youtubeUrl,
              isHeavy: attempt.isHeavy,
              jsonMode: params.jsonMode,
              webSearch: enableGeminiWebSearch,
              maxOutputTokens: Math.min(geminiMaxOutputTokens, 4096),
              firstTokenTimeoutMs,
              firstTokenReasonCode,
              signal: params.signal,
              onThinkingPing: params.onThinkingPing,
              onFirstChunk,
              onDelta: handleAttemptDelta,
            });
            produced = retryResult.produced;
            sources = retryResult.sources;
            webSearchUsed = retryResult.webSearchUsed;
          } else {
            throw geminiErr;
          }
        }
      } else {
        // Non-Gemini OpenAI-compatible providers never receive googleSearch tools.
        const providerCfg = resolveOpenAICompatibleProvider(attempt.provider, secrets);
        if (!providerCfg) {
          throw new StreamFailoverError('403_auth_rejected', false);
        }
        try {
          produced = await streamFromOpenAICompatible({
            provider: attempt.provider,
            endpointUrl: providerCfg.endpointUrl,
            apiKey: providerCfg.apiKey,
            model: attempt.model,
            systemInstruction: attemptSystemInstruction,
            messages: attemptExternalMessages,
            images: params.images,
            isHeavyRequest: requestedHeavyPipeline,
            maxOutputTokens: openAiMaxOutputTokens,
            firstTokenTimeoutMs,
            firstTokenReasonCode,
            maxThinkingCapMs,
            extraHeaders: providerCfg.extraHeaders,
            signal: params.signal,
            onThinkingPing: params.onThinkingPing,
            onFirstChunk,
            onDelta: handleAttemptDelta,
          });
        } catch (extErr) {
          const classified = classifyFailoverReason(extErr, {
            isHeavy: isHeavyTimeoutEligible,
            isExtendedTimeout: isHeavyPromptForTimeout,
            firstTokenReasonCode,
          });
          if (classified.reasonCode === '413_too_large' && !emittedAny) {
            const tight = buildTightCompactedPromptFor413Retry({
              systemInstruction: attemptSystemInstruction,
              messages: attemptExternalMessages,
              rawSlidingMessages: slidingMessages,
              maxTargetTokens: attempt.provider === 'groq' ? 3_400 : 4_000,
            });
            console.info(
              `[Syntrax AI] Retrying "${attempt.provider}/${attempt.model}" once with tighter compaction (~${estimatePromptTokens(
                tight.systemInstruction,
                tight.messages
              )} tokens) after 413_too_large.`
            );
            produced = await streamFromOpenAICompatible({
              provider: attempt.provider,
              endpointUrl: providerCfg.endpointUrl,
              apiKey: providerCfg.apiKey,
              model: attempt.model,
              systemInstruction: tight.systemInstruction,
              messages: tight.messages,
              images: params.images,
              isHeavyRequest: requestedHeavyPipeline,
              maxOutputTokens:
                attempt.provider === 'groq'
                  ? Math.max(openAiMaxOutputTokens, HEAVY_GROQ_MAX_COMPLETION_TOKENS)
                  : Math.min(openAiMaxOutputTokens, 3072),
              firstTokenTimeoutMs,
              firstTokenReasonCode,
              maxThinkingCapMs,
              extraHeaders: providerCfg.extraHeaders,
              signal: params.signal,
              onThinkingPing: params.onThinkingPing,
              onFirstChunk,
              onDelta: handleAttemptDelta,
            });
          } else {
            throw extErr;
          }
        }
      }

      if (produced) {
        if (enableRefusalGuard && isModelRefusal(attemptFullText)) {
          throw new StreamFailoverError('model_refusal', true, 'model refused request');
        }
        if (enableRefusalGuard && !prefixReleased && bufferedPrefix.length > 0) {
          prefixReleased = true;
          emittedAny = true;
          emitMetaOnce();
          params.onDelta(bufferedPrefix);
          bufferedPrefix = '';
        }
        totalChatSuccesses += 1;
        const attemptLatencyMs = Date.now() - attemptStartedAt;
        recordAttemptSuccess(attempt.provider, attempt.model, attemptLatencyMs);
        attemptTrace.push(`${attempt.provider}/${attempt.model}: ok`);
        console.info(
          `[Syntrax AI] Routed lane=${params.specialistLane ?? params.layer} complexity=${params.complexity} servedBy=${attempt.provider}/${attempt.model} latency=${Date.now() - requestStartedAt}ms failovers=${failoversThisRequest}`
        );
        const finalSources = sources.length > 0 ? sources : preloadedWebSources;
        const finalWebSearchUsed = webSearchUsed || hasPreloadedWebSources;
        return {
          provider: attempt.provider,
          model: attempt.model,
          isHeavyModel: attempt.isHeavyModel,
          fallbackDowngraded: isFallbackDowngraded,
          thinkingMs,
          attemptTrace,
          sources: finalSources,
          webSearchUsed: finalWebSearchUsed,
        };
      }

      throw new StreamFailoverError('empty_response', true);
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }

      const { reasonCode, cooldownEligible, detail } = classifyFailoverReason(err, {
        isHeavy: isHeavyTimeoutEligible,
        isExtendedTimeout: isHeavyPromptForTimeout,
        firstTokenReasonCode,
      });

      recordAttemptFailure(attempt.provider, attempt.model, reasonCode);
      attemptTrace.push(
        `${attempt.provider}/${attempt.model}: ${formatFailoverReasonForTrace(reasonCode)}`
      );

      const isSingleModelGeminiRejection =
        attempt.provider === 'gemini' &&
        (reasonCode === '402_payment_required' ||
          ((reasonCode === '401_invalid_key' ||
            reasonCode === '403_auth_rejected' ||
            reasonCode === '404_model_unavailable') &&
            hasOtherWorkingGeminiModels(attempt.model)));

      if (attempt.provider === 'gemini' && !isSingleModelGeminiRejection) {
        consecutiveGeminiFailuresThisRequest += 1;
        if (
          consecutiveGeminiFailuresThisRequest === MAX_CONSECUTIVE_GEMINI_FAILURES_PER_REQUEST &&
          !hasVideoOrYouTube &&
          attempts.slice(i + 1).some((candidate) => candidate.provider !== 'gemini')
        ) {
          console.info(
            `[Syntrax AI] Gemini hit ${consecutiveGeminiFailuresThisRequest} consecutive failures on this request (last=${reasonCode}); failing over immediately to external providers.`
          );
        }
      }

      if (isProviderWideAuthOrBillingReason(reasonCode, attempt.provider, attempt.model)) {
        trippedProvidersThisRequest.set(attempt.provider, reasonCode);
      }

      if (cooldownEligible || reasonCode === '404_model_unavailable') {
        tripModelCooldown(attempt.provider, attempt.model, reasonCode, detail);
      } else {
        const cleanDetailSuffix =
          detail && !/^\s*\{/.test(detail) && !/\berror\b/i.test(detail)
            ? `, note="${detail}"`
            : '';
        console.info(
          `[Syntrax AI] Failover from "${attempt.provider}/${attempt.model}" (reason=${reasonCode}${cleanDetailSuffix}); using next model.`
        );
      }

      const hasNextAttempt = attempts
        .slice(i + 1)
        .some((candidate) => !trippedProvidersThisRequest.has(candidate.provider));
      if (hasNextAttempt) {
        totalChatFailovers += 1;
        failoversThisRequest += 1;
        if (emittedAny) {
          params.onReset?.();
        }
        params.onFailover?.();
        continue;
      }

      // Never return a refused response as a valid final answer
      if (reasonCode === 'model_refusal') {
        if (emittedAny) {
          params.onReset?.();
        }
        continue;
      }

      if (emittedAny) {
        totalChatSuccesses += 1;
        return {
          provider: attempt.provider,
          model: attempt.model,
          isHeavyModel: attempt.isHeavyModel,
          fallbackDowngraded: isFallbackDowngraded,
          thinkingMs,
          attemptTrace,
          sources: preloadedWebSources,
          webSearchUsed: hasPreloadedWebSources,
        };
      }
    }
  }

  throw new Error(
    hasVideoOrYouTube
      ? 'All Gemini video models are temporarily busy or rate-limited right now. Please wait a moment and retry your video or YouTube request.'
      : 'All models failed on this problem. Try again later or simplify.'
  );
}

export interface ExtractedExamQuestion {
  id: string;
  text: string;
  marks: string;
  keywords: string[];
}

export interface ExtractQuestionsResult {
  questions: ExtractedExamQuestion[];
  truncatedWarning: string;
  provider: AiProviderId;
  model: string;
  attemptTrace: string[];
  latencyMs: number;
}

const VISION_EXTRACT_TIMEOUT_MS = 35_000;
const VISION_EXTRACT_MAX_TOKENS = 6144;

function parseExtractedQuestionsJson(rawText: string): {
  questions: ExtractedExamQuestion[];
  truncatedWarning: string;
} {
  let cleaned = (rawText ?? '').trim();
  if (!cleaned) {
    throw new StreamFailoverError('empty_response', true);
  }
  // Strip accidental Markdown JSON code fences if a fallback vision model emitted them
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new StreamFailoverError('422_unprocessable', false, 'malformed JSON output');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StreamFailoverError('422_unprocessable', false, 'non-object JSON output');
  }

  const rec = parsed as Record<string, unknown>;
  const rawQuestions = Array.isArray(rec.questions) ? rec.questions : [];
  const questions: ExtractedExamQuestion[] = [];

  for (let i = 0; i < rawQuestions.length && questions.length < 60; i++) {
    const item = rawQuestions[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const q = item as Record<string, unknown>;
    const text = typeof q.text === 'string' ? q.text.trim().slice(0, 4000) : '';
    if (!text) {
      continue;
    }
    const id =
      typeof q.id === 'string' && q.id.trim().length > 0
        ? q.id.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32)
        : String(questions.length + 1);
    const marks =
      typeof q.marks === 'string'
        ? q.marks.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 24)
        : typeof q.marks === 'number' && Number.isFinite(q.marks)
          ? String(q.marks)
          : '';
    const keywords = Array.isArray(q.keywords)
      ? Array.from(
          new Set(
            q.keywords
              .filter((kw): kw is string => typeof kw === 'string')
              .map((kw) => kw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80))
              .filter((kw) => kw.length > 0)
          )
        ).slice(0, 8)
      : [];

    questions.push({ id, text, marks, keywords });
  }

  const truncatedWarning =
    typeof rec.truncatedWarning === 'string'
      ? rec.truncatedWarning.replace(/\s+/g, ' ').trim().slice(0, 600)
      : '';

  return { questions, truncatedWarning };
}

/**
 * Lightweight vision-only extractor for POST /api/pdf/extract-questions.
 * Prioritizes Gemini vision models and falls back strictly to vision-capable models
 * (NEVER routes scanned page images to text-only models).
 */
export async function extractQuestionsFromScannedImages(params: {
  images: Array<ChatImageAttachment & { pageNumber?: number }>;
  fileName?: string;
  pageRange?: string;
  signal?: AbortSignal;
}): Promise<ExtractQuestionsResult> {
  const startedAt = Date.now();
  const attemptTrace: string[] = [];
  const secrets = getServerSecrets();
  const ai = getGeminiClient();

  interface VisionCandidate {
    provider: AiProviderId;
    model: string;
  }

  const geminiCandidates: VisionCandidate[] = [];
  if (secrets.geminiApiKey) {
    const seenGemini = new Set<string>();
    const standardGemini = getAvailableGeminiChain('geminiStandard');
    const heavyGemini = getAvailableGeminiChain('geminiHeavyReasoning');
    // Prioritize fast, accurate Gemini vision models (gemini-4-hydrogen -> gemini-3.8-flash -> ...)
    for (const model of [...standardGemini, ...heavyGemini]) {
      if (!seenGemini.has(model)) {
        seenGemini.add(model);
        geminiCandidates.push({ provider: 'gemini', model });
      }
    }
  }

  const externalVisionCandidates: VisionCandidate[] = [];
  for (const entry of VISION_CAPABLE_EXTERNAL_ATTEMPTS) {
    if (resolveOpenAICompatibleProvider(entry.provider, secrets)) {
      externalVisionCandidates.push(entry);
    }
  }

  const allCandidates = [...geminiCandidates, ...externalVisionCandidates];
  if (allCandidates.length === 0) {
    throw new Error('No vision-capable models are available on the server right now.');
  }

  const healthyCandidates: VisionCandidate[] = [];
  for (const candidate of allCandidates) {
    if (isProviderInCooldown(candidate.provider)) {
      const rem = getProviderCooldownRemainingSeconds(candidate.provider);
      attemptTrace.push(`${candidate.provider}/${candidate.model}: cooldown ${rem}s`);
      continue;
    }
    if (isModelInCooldown(candidate.provider, candidate.model)) {
      const rem = getCooldownRemainingSeconds(candidate.provider, candidate.model);
      attemptTrace.push(`${candidate.provider}/${candidate.model}: cooldown ${rem}s`);
      continue;
    }
    healthyCandidates.push(candidate);
  }

  const nonAuthLockedFallback = allCandidates.filter((c) => !isProviderInCooldown(c.provider));
  const orderedCandidates =
    healthyCandidates.length > 0
      ? healthyCandidates
      : nonAuthLockedFallback.length > 0
        ? nonAuthLockedFallback
        : allCandidates;

  const pageSummary = params.images
    .map((img, idx) =>
      typeof img.pageNumber === 'number'
        ? `Image ${idx + 1} = Page ${img.pageNumber}`
        : `Image ${idx + 1} = Scanned Page ${idx + 1}`
    )
    .join(', ');
  const contextMeta = [
    params.fileName ? `File: ${params.fileName}` : null,
    params.pageRange ? `Requested Page Range: ${params.pageRange}` : null,
    `Attached Pages (${params.images.length}): ${pageSummary}`,
  ]
    .filter(Boolean)
    .join('\n');

  const userPrompt = [
    contextMeta,
    'Extract ALL exact visible questions and every sub-part across the ENTIRE attached exam sheet image(s) from top to bottom (for example, Questions 1 through the very last visible question such as Q7) into the required JSON format, even if only a subset will be solved first. Never stop early or omit lower questions. Never invent or guess any cut-off sub-items; record any cut-off question or missing edge list in "truncatedWarning".',
  ].join('\n\n');

  const trippedProviders = new Map<AiProviderId, FailoverReasonCode>();

  for (const candidate of orderedCandidates) {
    if (params.signal?.aborted) {
      throw new Error('Client aborted request.');
    }
    const tripped = trippedProviders.get(candidate.provider);
    if (tripped) {
      attemptTrace.push(
        `${candidate.provider}/${candidate.model}: cooldown (${formatFailoverReasonForTrace(tripped)})`
      );
      continue;
    }

    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    params.signal?.addEventListener('abort', forwardAbort, { once: true });
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new StreamFailoverError('first_token_timeout_35s', true));
      }, VISION_EXTRACT_TIMEOUT_MS);
    });
    timeoutPromise.catch(() => {});

    const attemptStartedAt = Date.now();

    try {
      let rawText = '';

      if (candidate.provider === 'gemini') {
        if (!ai) {
          throw new StreamFailoverError('403_auth_rejected', false);
        }
        const safeVisionImages = capImagesForGeminiPayload(params.images) ?? params.images.slice(0, 1);
        const imageParts = safeVisionImages.map((img) => ({
          inlineData: {
            mimeType: img.mimeType,
            data: img.base64Data,
          },
        }));

        const callGemini = async (allowThinking: boolean) =>
          raceWithWatchdog(
            ai.models.generateContent({
              model: candidate.model,
              contents: {
                parts: [...imageParts, { text: userPrompt }],
              },
              config: {
                abortSignal: controller.signal,
                systemInstruction: PDF_VISION_QUESTION_EXTRACTOR_PROMPT,
                maxOutputTokens: VISION_EXTRACT_MAX_TOKENS,
                ...(allowThinking && supportsThinkingLevel(candidate.model)
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    questions: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          text: { type: Type.STRING },
                          marks: { type: Type.STRING },
                          keywords: {
                            type: Type.ARRAY,
                            items: { type: Type.STRING },
                          },
                        },
                        required: ['id', 'text', 'marks', 'keywords'],
                      },
                    },
                    truncatedWarning: { type: Type.STRING },
                  },
                  required: ['questions', 'truncatedWarning'],
                },
              },
            }),
            timeoutPromise
          );

        let response;
        try {
          response = await callGemini(true);
        } catch (err) {
          if (supportsThinkingLevel(candidate.model) && isThinkingConfigError(err)) {
            response = await callGemini(false);
          } else {
            throw err;
          }
        }
        rawText = (response.text ?? '').trim();
      } else {
        const providerCfg = resolveOpenAICompatibleProvider(candidate.provider, secrets);
        if (!providerCfg) {
          throw new StreamFailoverError('403_auth_rejected', false);
        }

        const baseBody: Record<string, unknown> = {
          model: candidate.model,
          messages: [
            { role: 'system', content: PDF_VISION_QUESTION_EXTRACTOR_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: userPrompt },
                ...params.images.map((img) => ({
                  type: 'image_url',
                  image_url: {
                    url: `data:${img.mimeType};base64,${img.base64Data}`,
                  },
                })),
              ],
            },
          ],
          temperature: 0.1,
          max_tokens: VISION_EXTRACT_MAX_TOKENS,
          stream: false,
          response_format: { type: 'json_object' },
        };

        const sendVisionReq = (payload: Record<string, unknown>) =>
          raceWithWatchdog(
            fetch(providerCfg.endpointUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${providerCfg.apiKey}`,
                ...(providerCfg.extraHeaders ?? {}),
              },
              body: JSON.stringify(payload),
              signal: controller.signal,
            }),
            timeoutPromise
          );

        let resp = await sendVisionReq(baseBody);
        if (!resp.ok && resp.status === 400) {
          const { response_format: _omitFormat, ...fallbackBody } = baseBody;
          resp = await sendVisionReq(fallbackBody);
        }
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          const statusErr = new Error(`HTTP_${resp.status}`) as Error & {
            status?: number;
            detail?: string;
          };
          statusErr.status = resp.status;
          statusErr.detail = sanitizeShortErrorDetail(errText.slice(0, 200));
          throw statusErr;
        }
        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: unknown } }>;
        };
        const extracted = extractOpenAiContentParts(json.choices?.[0]?.message?.content);
        rawText = extracted.visibleText.trim();
      }

      const normalized = parseExtractedQuestionsJson(rawText);
      recordAttemptSuccess(candidate.provider, candidate.model, Date.now() - attemptStartedAt);
      attemptTrace.push(`${candidate.provider}/${candidate.model}: ok`);

      return {
        questions: normalized.questions,
        truncatedWarning: normalized.truncatedWarning,
        provider: candidate.provider,
        model: candidate.model,
        attemptTrace,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      const { reasonCode, cooldownEligible, detail } = classifyFailoverReason(err, {
        isExtendedTimeout: true,
      });
      recordAttemptFailure(candidate.provider, candidate.model, reasonCode);
      attemptTrace.push(
        `${candidate.provider}/${candidate.model}: ${formatFailoverReasonForTrace(reasonCode)}`
      );
      if (isProviderWideAuthOrBillingReason(reasonCode)) {
        trippedProviders.set(candidate.provider, reasonCode);
      }
      if (cooldownEligible) {
        tripModelCooldown(candidate.provider, candidate.model, reasonCode, detail);
      }
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      params.signal?.removeEventListener('abort', forwardAbort);
    }
  }

  throw new Error('Unable to extract questions from the scanned pages right now. Please try again shortly.');
}
