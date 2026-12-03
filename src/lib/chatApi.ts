import type { AnswerStyle } from '../../config/prompts';
import {
  isAiProviderId,
  type AiProviderId,
  type LayerId,
  type PreferredLanguageOption,
  type UserTier,
  type WorkspaceModeId,
} from '../../config/settings';
import type { UserProfileRequestPayload } from './profileClient';

export type { AnswerStyle };

export type DetectedLanguage = 'english' | 'bangla' | 'banglish';
export type RequestComplexity = 'standard' | 'heavy';
export type SpecialistLaneId = 'cod' | 'nex' | 'explorer' | 'wellness' | 'casual';

export interface RouteIntentResponse {
  layer: LayerId;
  language: DetectedLanguage;
  complexity: RequestComplexity;
}

export interface ChatApiMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatContextAttachment {
  id: string;
  type: 'github' | 'web' | 'drive' | 'study_brain' | 'pdf_question' | 'pdf_book';
  label: string;
  sourceUrl?: string;
  content: string;
  studyBrainFileId?: string;
  isAutoRetrieved?: boolean;
}

export type ChatImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type ChatVideoMimeType = 'video/mp4' | 'video/webm' | 'video/quicktime';
export type ModelSelectionMode = 'auto' | 'fast' | 'thinking';

export interface ChatImageAttachment {
  id: string;
  name: string;
  mimeType: ChatImageMimeType;
  base64Data: string;
  previewUrl: string;
  sizeBytes?: number;
}

export interface ChatVideoAttachment {
  id: string;
  name: string;
  mimeType: ChatVideoMimeType;
  base64Data: string;
  sizeBytes: number;
}

export interface ChatYouTubeAttachment {
  url: string;
  videoId: string;
  label: string;
}

export interface ChatImageMetadata {
  name: string;
  mimeType: string;
  kind?: 'image' | 'video' | 'youtube';
  url?: string;
}

const CLIENT_YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

/**
 * Validates and normalizes a public YouTube link (youtube.com/watch?v=, youtu.be/, /shorts/, /live/)
 * into a clean canonical https://www.youtube.com/watch?v=<id> attachment.
 */
export function parseYouTubeUrl(raw: string): ChatYouTubeAttachment | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) {
    return null;
  }
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  let videoId: string | null = null;
  if (host === 'youtu.be') {
    const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    videoId = CLIENT_YOUTUBE_ID_REGEX.test(seg) ? seg : null;
  } else if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') {
    if (parsed.pathname === '/watch') {
      const v = parsed.searchParams.get('v') ?? '';
      videoId = CLIENT_YOUTUBE_ID_REGEX.test(v) ? v : null;
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/')) {
      const seg = parsed.pathname.split('/')[2] ?? '';
      videoId = CLIENT_YOUTUBE_ID_REGEX.test(seg) ? seg : null;
    }
  }
  if (!videoId) {
    return null;
  }
  return {
    url: `https://www.youtube.com/watch?v=${videoId}`,
    videoId,
    label: `YouTube Lecture (${videoId})`,
  };
}

export interface StudyBrainChatFileRef {
  id?: string;
  title: string;
  subjectTag?: string;
  fileType?: string;
  charCount?: number;
  pageCount?: number;
  chunkCount?: number;
  shardCount?: number;
  tocOutline?: string[];
  updatedAt?: string;
  preview?: string;
}

export interface CrisisHelplineItem {
  id: string;
  region: string;
  organization: string;
  phonePlaceholder: string;
  hours: string;
  websitePlaceholder: string;
}

export interface StreamPhaseEvent {
  pass: number;
  totalPasses: number;
  label: string;
}

export interface ChatWebSource {
  title: string;
  url: string;
}

export type VerificationGateId = 'samples' | 'stress' | 'tle';

export type GateOutcomeStatus = 'PASS' | 'FAIL' | 'SKIPPED';

export interface GateTelemetryEntry {
  gate: VerificationGateId;
  label: string;
  status: GateOutcomeStatus;
  detail: string;
  passedCases?: number;
  totalCases?: number;
  elapsedMs?: number;
  maxAllowedMs?: number;
  reason?: string;
}

export interface ChatReferenceImage {
  url: string;
  description: string;
}

export type SampleVerificationStatus =
  | 'PASS'
  | 'WA'
  | 'CE'
  | 'RE'
  | 'STRESS_FAIL'
  | 'STRESS_MISMATCH'
  | 'TLE'
  | 'SKIPPED';

export interface SampleVerificationInfo {
  status: SampleVerificationStatus;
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

export interface StreamMetaEvent {
  layer: LayerId;
  displayName: string;
  resolvedLane?: SpecialistLaneId;
  resolvedLaneLabel?: string;
  provider: AiProviderId;
  model: string;
  complexity: RequestComplexity;
  language: DetectedLanguage;
  crisisAlert?: boolean;
  crisisHelplines?: CrisisHelplineItem[];
  isHeavyModel?: boolean;
  fallbackDowngraded?: boolean;
  deepSolve?: boolean;
  thinkingMs?: number;
}

const LIVE_WEB_QUERY_REGEX =
  /\b(?:latest|today|today'?s|news|breaking\s+news|headline(?:s)?|current|currently|right\s+now|live\s+score|score|who\s+won|winner\s+of|match\s+result|price\s+of|stock\s+price|exchange\s+rate|weather\s+in|forecast|2025|2026|2027|war|conflict\s+in|ceasefire|election|president\s+of|prime\s+minister\s+of|ceo\s+of|released?\s+(?:yet|recently|this\s+year)|recent(?:ly)?\s+(?:happened|announced|updates?)|what\s+happened\s+(?:in|to|with)|this\s+week|this\s+month|yesterday)\b|(?:আজকের|সর্বশেষ|খবর|বর্তমান|দাম\s+কত|কে\s+জিতেছে|যুদ্ধ)/iu;

const LIVE_WEB_CODE_EXCLUSION_REGEX =
  /```|#include\b|\bint\s+main\b|\bdef\s+\w+\s*\(|\bfunction\s+\w+\s*\(|\bclass\s+\w+\s*[{:]|[{};]|=>/;

/**
 * Mirrors server-side live-web query detection so the composer Web Search pill
 * and live thinking indicator reflect auto-enabled web grounding accurately.
 */
export function looksLikeLiveWebQuery(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || LIVE_WEB_CODE_EXCLUSION_REGEX.test(trimmed)) {
    return false;
  }
  return LIVE_WEB_QUERY_REGEX.test(trimmed);
}

/**
 * Detects whether a prompt looks like a full Codeforces / ICPC competitive programming
 * problem statement (Input + Output + Example/Sample/Time limit/Constraints sections)
 * so Deep Solve can auto-enable cleanly without false-triggering on casual questions.
 */
export function looksLikeFullCpStatement(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 180) {
    return false;
  }

  const hasInputHeading =
    /(?:^|\n)\s*input(?:\s+format|\s+description)?\b|\binput\s*:/i.test(trimmed);
  const hasOutputHeading =
    /(?:^|\n)\s*output(?:\s+format|\s+description)?\b|\boutput\s*:/i.test(trimmed);
  const hasExampleOrLimits =
    /(?:^|\n)\s*(?:examples?|sample\s+(?:input|output|test)|constraints?|note)\b|\b(?:time\s+limit|memory\s+limit|test\s+cases?)\b/i.test(
      trimmed
    );

  if (hasInputHeading && hasOutputHeading && hasExampleOrLimits) {
    return true;
  }

  const hasBothWords = /\binput\b/i.test(trimmed) && /\boutput\b/i.test(trimmed);
  const hasStrongCpHeader =
    /\btime\s+limit\s+per\s+test\b/i.test(trimmed) ||
    (/\bexamples?\b/i.test(trimmed) &&
      /\b(?:10\^[4-9]|10\^\{?[4-9]\}?|2\s*[·*×]\s*10\^5|t\s+test\s+cases)\b/i.test(trimmed));

  return hasBothWords && hasStrongCpHeader;
}

export interface StreamDoneUsage {
  tier: UserTier;
  isAdmin: boolean;
  dailyUsed: number;
  dailyLimit: number | null;
  remaining: number | null;
}

export interface DailyLimitPayload {
  dailyUsed: number;
  dailyLimit: number;
  resetsAtUtc: string;
  premiumEnabled: boolean;
  message: string;
}

export class DailyLimitReachedError extends Error {
  readonly code = 'daily_limit_reached' as const;
  readonly payload: DailyLimitPayload;

  constructor(payload: DailyLimitPayload) {
    super(payload.message);
    this.name = 'DailyLimitReachedError';
    this.payload = payload;
  }
}

export interface GuestUsagePayload {
  used: number;
  limit: number;
  remaining: number;
  locked: boolean;
}

export class GuestLimitReachedError extends Error {
  readonly code = 'GUEST_LIMIT_REACHED' as const;
  readonly used: number;
  readonly limit: number;

  constructor(payload: { used: number; limit: number; message: string }) {
    super(payload.message);
    this.name = 'GuestLimitReachedError';
    this.used = payload.used;
    this.limit = payload.limit;
  }
}

export interface BurstRateLimitPayload {
  retryAfterSec: number;
  message: string;
}

export class BurstRateLimitError extends Error {
  readonly code = 'BURST_RATE_LIMIT' as const;
  readonly retryAfterSec: number;
  readonly payload: BurstRateLimitPayload;

  constructor(payload: BurstRateLimitPayload) {
    super(payload.message);
    this.name = 'BurstRateLimitError';
    this.retryAfterSec = payload.retryAfterSec;
    this.payload = payload;
  }
}

/**
 * Calls /api/route-intent with the current Firebase ID token.
 * Manual tab selection always overrides the router; on any failure,
 * defaults cleanly to the manual tab or "cse" so chat never stalls.
 */
export async function requestRouteIntent(params: {
  token: string;
  message: string;
  manualMode: WorkspaceModeId;
  currentLayer?: LayerId;
  signal?: AbortSignal;
}): Promise<RouteIntentResponse> {
  const fallbackLayer: LayerId =
    params.manualMode === 'auto' ? (params.currentLayer ?? 'study') : params.manualMode;
  const fallbackLanguage: DetectedLanguage = /[\u0980-\u09FF]/.test(params.message)
    ? 'bangla'
    : 'english';

  try {
    const response = await fetch('/api/route-intent', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        message: params.message,
        manualLayer: params.manualMode,
        ...(params.currentLayer ? { currentLayer: params.currentLayer } : {}),
      }),
      signal: params.signal,
    });

    if (!response.ok) {
      return {
        layer: fallbackLayer,
        language: fallbackLanguage,
        complexity: 'standard',
      };
    }

    const data = (await response.json()) as Partial<RouteIntentResponse>;
    const routedLayer: LayerId =
      params.manualMode !== 'auto'
        ? params.manualMode
        : data.layer === 'cse' || data.layer === 'study' || data.layer === 'wellness'
          ? data.layer
          : 'cse';

    const language: DetectedLanguage =
      data.language === 'english' || data.language === 'bangla' || data.language === 'banglish'
        ? data.language
        : fallbackLanguage;

    const complexity: RequestComplexity = data.complexity === 'heavy' ? 'heavy' : 'standard';

    return { layer: routedLayer, language, complexity };
  } catch {
    return {
      layer: fallbackLayer,
      language: fallbackLanguage,
      complexity: 'standard',
    };
  }
}

/**
 * Streams a live chat completion from /api/chat over Server-Sent Events (SSE),
 * always sending the Firebase ID token in Authorization: Bearer <token>.
 * Uses TextDecoder('utf-8') with { stream: true } and an incomplete-line buffer
 * so multi-byte Bangla UTF-8 sequences and line endings are never split or reordered.
 */
export async function streamChatReply(params: {
  token?: string | null;
  guestId?: string;
  layer: LayerId;
  selectedCore?: WorkspaceModeId;
  messages: ChatApiMessage[];
  attachments?: ChatContextAttachment[];
  images?: ChatImageAttachment[];
  video?: ChatVideoAttachment;
  youtubeUrl?: string;
  studyBrainFiles?: StudyBrainChatFileRef[];
  complexity: RequestComplexity;
  language: DetectedLanguage;
  preferredLanguage: PreferredLanguageOption;
  userProfile?: UserProfileRequestPayload;
  deepSolve?: boolean;
  webSearch?: boolean;
  answerOnlyFromNotes?: boolean;
  studyBrainNoStrongMatch?: boolean;
  answerStyle?: AnswerStyle;
  examMode?: boolean;
  banglaSimple?: boolean;
  visualizeDryRun?: boolean;
  explanationStyle?: string;
  modelMode?: ModelSelectionMode;
  signal?: AbortSignal;
  onMeta?: (meta: StreamMetaEvent) => void;
  onPhase?: (phase: StreamPhaseEvent) => void;
  onThinkingStatus?: (label: string) => void;
  onThinkingPing?: () => void;
  onCrisis?: (payload: { crisisAlert: boolean; helplines: CrisisHelplineItem[] }) => void;
  onFailover?: () => void;
  onReset?: () => void;
  onDelta: (deltaText: string) => void;
  onDone?: (
    usage?: StreamDoneUsage,
    serving?: {
      layer?: LayerId;
      resolvedLane?: SpecialistLaneId;
      resolvedLaneLabel?: string;
      provider?: AiProviderId;
      model?: string;
      crisisAlert?: boolean;
      crisisHelplines?: CrisisHelplineItem[];
      isHeavyModel?: boolean;
      fallbackDowngraded?: boolean;
      deepSolve?: boolean;
      thinkingMs?: number;
      attemptTrace?: string[];
      sources?: ChatWebSource[];
      referenceImages?: ChatReferenceImage[];
      webSearchUsed?: boolean;
      sampleVerification?: SampleVerificationInfo;
      guestUsage?: GuestUsagePayload;
    }
  ) => void;
}): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.token) {
    headers.Authorization = `Bearer ${params.token}`;
  } else if (params.guestId) {
    headers['X-Guest-Id'] = params.guestId;
  }

  const response = await fetch('/api/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      layer: params.layer,
      ...(params.selectedCore ? { selectedCore: params.selectedCore } : {}),
      messages: params.messages,
      ...(params.attachments && params.attachments.length > 0
        ? {
            attachments: params.attachments.map(
              ({ type, label, sourceUrl, content, isAutoRetrieved }) => ({
                type,
                label,
                sourceUrl,
                content,
                ...(isAutoRetrieved ? { isAutoRetrieved: true } : {}),
              })
            ),
          }
        : {}),
      ...(params.images && params.images.length > 0
        ? {
            images: params.images.slice(0, 3).map(({ name, mimeType, base64Data }) => ({
              name,
              mimeType,
              base64Data,
            })),
          }
        : {}),
      ...(params.video
        ? {
            video: {
              name: params.video.name,
              mimeType: params.video.mimeType,
              base64Data: params.video.base64Data,
            },
          }
        : {}),
      ...(params.youtubeUrl ? { youtubeUrl: params.youtubeUrl } : {}),
      ...(params.studyBrainFiles && params.studyBrainFiles.length > 0
        ? {
            studyBrainFiles: params.studyBrainFiles.slice(0, 50).map((f) => ({
              id: f.id,
              title: f.title,
              subjectTag: f.subjectTag,
              fileType: f.fileType,
              charCount: f.charCount,
              pageCount: f.pageCount,
              chunkCount: f.chunkCount,
              tocOutline: f.tocOutline?.slice(0, 80),
            })),
          }
        : {}),
      complexity: params.complexity,
      language: params.language,
      preferredLanguage: params.preferredLanguage,
      ...(params.userProfile ? { userProfile: params.userProfile } : {}),
      ...(params.deepSolve ? { deepSolve: true } : {}),
      ...(typeof params.webSearch === 'boolean' ? { webSearch: params.webSearch } : {}),
      ...(params.answerOnlyFromNotes ? { answerOnlyFromNotes: true } : {}),
      ...(params.studyBrainNoStrongMatch ? { studyBrainNoStrongMatch: true } : {}),
      ...(params.answerStyle ? { answerStyle: params.answerStyle } : {}),
      ...(params.explanationStyle ? { explanationStyle: params.explanationStyle } : {}),
      ...(params.examMode ? { examMode: true } : {}),
      ...(params.banglaSimple ? { banglaSimple: true } : {}),
      ...(params.visualizeDryRun ? { visualizeDryRun: true } : {}),
      ...(params.modelMode ? { modelMode: params.modelMode } : {}),
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    let errorMessage = `Request failed (${response.status}).`;
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      try {
        const errJson = (await response.json()) as {
          code?: string;
          error?: string;
          message?: string;
          retryAfterSec?: number;
          dailyUsed?: number;
          dailyLimit?: number;
          resetsAtUtc?: string;
          premiumEnabled?: boolean;
          used?: number;
          limit?: number;
        };
        const normalizedCode = (errJson.code ?? errJson.error ?? '').toUpperCase();
        if (normalizedCode === 'GUEST_LIMIT_REACHED') {
          throw new GuestLimitReachedError({
            used: typeof errJson.used === 'number' ? errJson.used : 20,
            limit: typeof errJson.limit === 'number' ? errJson.limit : 20,
            message:
              errJson.message ??
              'Guest limit of 20 messages reached. Sign in with Google to continue.',
          });
        }
        if (normalizedCode === 'BURST_RATE_LIMIT') {
          const headerRetry = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
          const rawRetry =
            typeof errJson.retryAfterSec === 'number' && Number.isFinite(errJson.retryAfterSec)
              ? errJson.retryAfterSec
              : Number.isFinite(headerRetry)
                ? headerRetry
                : 10;
          const retryAfterSec = Math.max(1, Math.min(120, Math.ceil(rawRetry)));
          throw new BurstRateLimitError({
            retryAfterSec,
            message:
              errJson.message ??
              errJson.error ??
              "You're sending messages a bit too fast. Please wait a few seconds and try again.",
          });
        }
        if (normalizedCode === 'DAILY_LIMIT_REACHED') {
          throw new DailyLimitReachedError({
            dailyUsed: typeof errJson.dailyUsed === 'number' ? errJson.dailyUsed : 15,
            dailyLimit: typeof errJson.dailyLimit === 'number' ? errJson.dailyLimit : 15,
            resetsAtUtc:
              typeof errJson.resetsAtUtc === 'string'
                ? errJson.resetsAtUtc
                : new Date().toISOString(),
            premiumEnabled: Boolean(errJson.premiumEnabled),
            message:
              errJson.message ??
              "You've reached today's Free tier limit of 15 messages. Your quota resets at midnight UTC.",
          });
        }
        if (errJson.message) {
          errorMessage = errJson.message;
        } else if (errJson.error) {
          errorMessage = errJson.error;
        }
      } catch (inner) {
        if (
          inner instanceof GuestLimitReachedError ||
          inner instanceof DailyLimitReachedError ||
          inner instanceof BurstRateLimitError
        ) {
          throw inner;
        }
      }
    }
    throw new Error(errorMessage);
  }

  if (!response.body) {
    throw new Error('Streaming response body was empty.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let lineBuffer = '';
  let pendingDataLines: string[] = [];

  const flushEventPayload = () => {
    if (pendingDataLines.length === 0) {
      return;
    }
    const rawJson = pendingDataLines.join('\n').trim();
    pendingDataLines = [];

    if (!rawJson) {
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }

    const eventType = typeof parsed.type === 'string' ? parsed.type : '';

    if (eventType === 'token' && typeof parsed.text === 'string') {
      params.onDelta(parsed.text);
    } else if (eventType === 'thinking_ping') {
      params.onThinkingPing?.();
    } else if (eventType === 'thinking_status' && typeof parsed.label === 'string') {
      params.onThinkingStatus?.(parsed.label);
    } else if (eventType === 'phase' && typeof parsed.label === 'string') {
      params.onPhase?.({
        pass: typeof parsed.pass === 'number' ? parsed.pass : 1,
        totalPasses: typeof parsed.totalPasses === 'number' ? parsed.totalPasses : 2,
        label: parsed.label,
      });
    } else if (eventType === 'crisis' && parsed.crisisAlert === true) {
      const helplines = Array.isArray(parsed.helplines)
        ? (parsed.helplines as CrisisHelplineItem[])
        : [];
      params.onCrisis?.({ crisisAlert: true, helplines });
    } else if (eventType === 'meta' && params.onMeta) {
      params.onMeta(parsed as unknown as StreamMetaEvent);
    } else if (eventType === 'status') {
      params.onFailover?.();
    } else if (eventType === 'reset') {
      params.onReset?.();
    } else if (eventType === 'error' && typeof parsed.message === 'string') {
      throw new Error(parsed.message);
    } else if (eventType === 'done') {
      const usage =
        typeof parsed.usage === 'object' && parsed.usage !== null
          ? (parsed.usage as StreamDoneUsage)
          : undefined;
      const provider = isAiProviderId(parsed.provider) ? parsed.provider : undefined;
      const model = typeof parsed.model === 'string' ? parsed.model : undefined;
      const crisisAlert = parsed.crisisAlert === true ? true : undefined;
      const crisisHelplines = Array.isArray(parsed.crisisHelplines)
        ? (parsed.crisisHelplines as CrisisHelplineItem[])
        : undefined;
      const isHeavyModel =
        typeof parsed.isHeavyModel === 'boolean' ? parsed.isHeavyModel : undefined;
      const fallbackDowngraded =
        typeof parsed.fallbackDowngraded === 'boolean' ? parsed.fallbackDowngraded : undefined;
      const deepSolve = typeof parsed.deepSolve === 'boolean' ? parsed.deepSolve : undefined;
      const thinkingMs =
        typeof parsed.thinkingMs === 'number' && Number.isFinite(parsed.thinkingMs)
          ? parsed.thinkingMs
          : undefined;
      const attemptTrace = Array.isArray(parsed.attemptTrace)
        ? parsed.attemptTrace.filter((entry): entry is string => typeof entry === 'string')
        : undefined;
      const rawSources = Array.isArray(parsed.sources) ? parsed.sources : undefined;
      const sources: ChatWebSource[] | undefined = rawSources
        ? rawSources
            .slice(0, 6)
            .filter(
              (entry): entry is Record<string, unknown> =>
                typeof entry === 'object' && entry !== null
            )
            .map((entry) => {
              const url = typeof entry.url === 'string' ? entry.url.trim() : '';
              const title = typeof entry.title === 'string' ? entry.title.trim() : '';
              return { title, url };
            })
            .filter((entry) => /^https?:\/\//i.test(entry.url))
            .map((entry) => ({
              title: entry.title || entry.url,
              url: entry.url,
            }))
        : undefined;
      const rawRefImages = Array.isArray(parsed.images) ? parsed.images : undefined;
      const referenceImages: ChatReferenceImage[] | undefined = rawRefImages
        ? rawRefImages
            .slice(0, 4)
            .filter(
              (entry): entry is Record<string, unknown> =>
                typeof entry === 'object' && entry !== null
            )
            .map((entry) => {
              const url = typeof entry.url === 'string' ? entry.url.trim() : '';
              const description =
                typeof entry.description === 'string' ? entry.description.trim() : '';
              return { url, description };
            })
            .filter((entry) => /^https?:\/\//i.test(entry.url))
            .map((entry) => ({
              url: entry.url,
              description: entry.description || 'Reference image',
            }))
        : undefined;
      const webSearchUsed =
        typeof parsed.webSearchUsed === 'boolean' ? parsed.webSearchUsed : undefined;
      let sampleVerification: SampleVerificationInfo | undefined;
      if (typeof parsed.sampleVerification === 'object' && parsed.sampleVerification !== null) {
        const sv = parsed.sampleVerification as Record<string, unknown>;
        const rawStatus = typeof sv.status === 'string' ? sv.status : '';
        if (
          rawStatus === 'PASS' ||
          rawStatus === 'WA' ||
          rawStatus === 'CE' ||
          rawStatus === 'RE' ||
          rawStatus === 'STRESS_FAIL' ||
          rawStatus === 'STRESS_MISMATCH' ||
          rawStatus === 'TLE' ||
          rawStatus === 'SKIPPED'
        ) {
          const passedGates = Array.isArray(sv.passedGates)
            ? sv.passedGates.filter(
                (g): g is VerificationGateId =>
                  g === 'samples' || g === 'stress' || g === 'tle'
              )
            : undefined;
          const gateTelemetry = Array.isArray(sv.gateTelemetry)
            ? sv.gateTelemetry
                .filter(
                  (item): item is Record<string, unknown> =>
                    typeof item === 'object' && item !== null
                )
                .map((item): GateTelemetryEntry | null => {
                  const gate =
                    item.gate === 'samples' || item.gate === 'stress' || item.gate === 'tle'
                      ? item.gate
                      : null;
                  const status =
                    item.status === 'PASS' || item.status === 'FAIL' || item.status === 'SKIPPED'
                      ? item.status
                      : null;
                  const label = typeof item.label === 'string' ? item.label : '';
                  const detail = typeof item.detail === 'string' ? item.detail : '';
                  if (!gate || !status || !label || !detail) {
                    return null;
                  }
                  return {
                    gate,
                    label,
                    status,
                    detail,
                    ...(typeof item.passedCases === 'number' && Number.isFinite(item.passedCases)
                      ? { passedCases: Math.round(item.passedCases) }
                      : {}),
                    ...(typeof item.totalCases === 'number' && Number.isFinite(item.totalCases)
                      ? { totalCases: Math.round(item.totalCases) }
                      : {}),
                    ...(typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs)
                      ? { elapsedMs: Math.round(item.elapsedMs) }
                      : {}),
                    ...(typeof item.maxAllowedMs === 'number' && Number.isFinite(item.maxAllowedMs)
                      ? { maxAllowedMs: Math.round(item.maxAllowedMs) }
                      : {}),
                    ...(typeof item.reason === 'string' && item.reason.length > 0
                      ? { reason: item.reason }
                      : {}),
                  };
                })
                .filter((entry): entry is GateTelemetryEntry => entry !== null)
            : undefined;
          const gateSummaryLine =
            typeof sv.gateSummaryLine === 'string' && sv.gateSummaryLine.trim().length > 0
              ? sv.gateSummaryLine.trim()
              : undefined;
          const maxAllowedTleMs =
            typeof sv.maxAllowedTleMs === 'number' &&
            Number.isFinite(sv.maxAllowedTleMs) &&
            sv.maxAllowedTleMs > 0
              ? Math.round(sv.maxAllowedTleMs)
              : undefined;
          const tleMs =
            typeof sv.tleMs === 'number' && Number.isFinite(sv.tleMs) && sv.tleMs >= 0
              ? Math.round(sv.tleMs)
              : undefined;
          sampleVerification = {
            status: rawStatus,
            attempts:
              typeof sv.attempts === 'number' && Number.isFinite(sv.attempts) && sv.attempts >= 1
                ? Math.round(sv.attempts)
                : 1,
            ...(passedGates && passedGates.length > 0 ? { passedGates } : {}),
            ...(gateTelemetry && gateTelemetry.length > 0 ? { gateTelemetry } : {}),
            ...(gateSummaryLine ? { gateSummaryLine } : {}),
            ...(maxAllowedTleMs !== undefined ? { maxAllowedTleMs } : {}),
            ...(tleMs !== undefined ? { tleMs } : {}),
            ...(sv.stressVerified === true ? { stressVerified: true } : {}),
            ...(typeof sv.actualOutput === 'string' ? { actualOutput: sv.actualOutput } : {}),
            ...(typeof sv.expectedOutput === 'string' ? { expectedOutput: sv.expectedOutput } : {}),
            ...(typeof sv.compilerError === 'string' ? { compilerError: sv.compilerError } : {}),
            ...(typeof sv.runtimeError === 'string' ? { runtimeError: sv.runtimeError } : {}),
            ...(typeof sv.counterexample === 'string' ? { counterexample: sv.counterexample } : {}),
            ...(typeof sv.failureSummary === 'string' ? { failureSummary: sv.failureSummary } : {}),
            ...(typeof sv.tleDetail === 'string' ? { tleDetail: sv.tleDetail } : {}),
          };
        }
      }
      const layer: LayerId | undefined =
        parsed.layer === 'cse' || parsed.layer === 'study' || parsed.layer === 'wellness'
          ? parsed.layer
          : undefined;
      const resolvedLane: SpecialistLaneId | undefined =
        parsed.resolvedLane === 'cod' ||
        parsed.resolvedLane === 'nex' ||
        parsed.resolvedLane === 'explorer' ||
        parsed.resolvedLane === 'wellness' ||
        parsed.resolvedLane === 'casual'
          ? parsed.resolvedLane
          : undefined;
      const resolvedLaneLabel =
        typeof parsed.resolvedLaneLabel === 'string' && parsed.resolvedLaneLabel.trim().length > 0
          ? parsed.resolvedLaneLabel.trim()
          : undefined;
      let guestUsage: GuestUsagePayload | undefined;
      if (typeof parsed.guestUsage === 'object' && parsed.guestUsage !== null) {
        const rawGuest = parsed.guestUsage as Record<string, unknown>;
        const used = typeof rawGuest.used === 'number' && Number.isFinite(rawGuest.used) ? rawGuest.used : 0;
        const limit = typeof rawGuest.limit === 'number' && Number.isFinite(rawGuest.limit) ? rawGuest.limit : 20;
        const remaining =
          typeof rawGuest.remaining === 'number' && Number.isFinite(rawGuest.remaining)
            ? rawGuest.remaining
            : Math.max(0, limit - used);
        guestUsage = {
          used,
          limit,
          remaining,
          locked: rawGuest.locked === true || used >= limit,
        };
      }
      params.onDone?.(usage, {
        layer,
        resolvedLane,
        resolvedLaneLabel,
        provider,
        model,
        crisisAlert,
        crisisHelplines,
        isHeavyModel,
        fallbackDowngraded,
        deepSolve,
        thinkingMs,
        attemptTrace,
        sources: sources && sources.length > 0 ? sources : undefined,
        referenceImages:
          referenceImages && referenceImages.length > 0 ? referenceImages : undefined,
        webSearchUsed,
        sampleVerification,
        guestUsage,
      });
    }
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, '');
    if (line === '') {
      flushEventPayload();
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    if (line.startsWith('data:')) {
      const dataPart = line.startsWith('data: ')
        ? line.slice('data: '.length)
        : line.slice('data:'.length);
      pendingDataLines.push(dataPart);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      lineBuffer += decoder.decode();
      if (lineBuffer.length > 0) {
        const tailLines = lineBuffer.split('\n');
        for (const tailLine of tailLines) {
          processLine(tailLine);
        }
        lineBuffer = '';
      }
      flushEventPayload();
      break;
    }

    lineBuffer += decoder.decode(value, { stream: true });
    const lines = lineBuffer.split('\n');
    lineBuffer = lines.pop() ?? '';

    for (const completeLine of lines) {
      processLine(completeLine);
    }
  }
}

export interface ExtractedExamQuestion {
  id: string;
  text: string;
  marks: string;
  keywords: string[];
  pageNumber?: number;
}

export interface ExtractQuestionsResponse {
  questions: ExtractedExamQuestion[];
  truncatedWarning: string;
}

/**
 * Calls the authenticated Vision Question Extractor endpoint (POST /api/pdf/extract-questions)
 * for 1-3 full-page scanned Question Paper JPEGs.
 */
export async function extractQuestionsFromScannedPages(params: {
  token: string;
  images: Array<{
    base64Data: string;
    mimeType: string;
    pageNumber?: number;
    name?: string;
  }>;
  fileName?: string;
  pageRange?: string;
  signal?: AbortSignal;
}): Promise<ExtractQuestionsResponse> {
  const payloadImages = params.images.slice(0, 3).map((img, idx) => ({
    base64Data: img.base64Data,
    mimeType: img.mimeType || 'image/jpeg',
    pageNumber: img.pageNumber ?? idx + 1,
    name: img.name ?? `page-${img.pageNumber ?? idx + 1}.jpg`,
  }));

  if (payloadImages.length === 0) {
    return { questions: [], truncatedWarning: '' };
  }

  const response = await fetch('/api/pdf/extract-questions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      images: payloadImages,
      ...(params.fileName ? { fileName: params.fileName } : {}),
      ...(params.pageRange ? { pageRange: params.pageRange } : {}),
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    let errText = `Vision question extraction failed (${response.status}).`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      errText = json.message || json.error || errText;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(errText);
  }

  const data = (await response.json()) as {
    questions?: Array<{
      id?: unknown;
      text?: unknown;
      marks?: unknown;
      keywords?: unknown;
    }>;
    truncatedWarning?: unknown;
  };

  const questions: ExtractedExamQuestion[] = Array.isArray(data.questions)
    ? data.questions
        .map((q, idx): ExtractedExamQuestion | null => {
          const text = typeof q?.text === 'string' ? q.text.trim() : '';
          if (!text) return null;
          const id =
            typeof q?.id === 'string' && q.id.trim().length > 0
              ? q.id.trim()
              : String(idx + 1);
          const marks = typeof q?.marks === 'string' ? q.marks.trim() : '';
          const keywords = Array.isArray(q?.keywords)
            ? q.keywords
                .filter((kw): kw is string => typeof kw === 'string' && kw.trim().length > 0)
                .map((kw) => kw.trim())
            : [];
          return { id, text, marks, keywords };
        })
        .filter((item): item is ExtractedExamQuestion => item !== null)
    : [];

  const truncatedWarning =
    typeof data.truncatedWarning === 'string' ? data.truncatedWarning.trim() : '';

  return { questions, truncatedWarning };
}

export interface AuditAssistantResponseResult {
  auditedResponse: string;
  auditSummary: string[];
  provider?: AiProviderId;
  model?: string;
  thinkingMs?: number;
}

/**
 * Calls the authenticated second-pass audit endpoint (POST /api/chat/audit)
 * to double-check accuracy, depth, and bloat on an assistant reply.
 */
export async function auditAssistantResponse(params: {
  token: string;
  userPrompt: string;
  assistantResponse: string;
  core: WorkspaceModeId;
  answerStyle: AnswerStyle;
  previousModel?: string;
  signal?: AbortSignal;
}): Promise<AuditAssistantResponseResult> {
  const response = await fetch('/api/chat/audit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.token}`,
    },
    body: JSON.stringify({
      userPrompt: params.userPrompt,
      assistantResponse: params.assistantResponse,
      core: params.core,
      answerStyle: params.answerStyle,
      ...(params.previousModel ? { previousModel: params.previousModel } : {}),
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    let errText = `Audit failed (${response.status}).`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      errText = json.message || json.error || errText;
    } catch {
      // ignore non-JSON body
    }
    throw new Error(errText);
  }

  const data = (await response.json()) as {
    auditedResponse?: unknown;
    auditSummary?: unknown;
    provider?: unknown;
    model?: unknown;
    thinkingMs?: unknown;
  };

  const auditedResponse =
    typeof data.auditedResponse === 'string' && data.auditedResponse.trim().length > 0
      ? data.auditedResponse.trim()
      : params.assistantResponse;

  const auditSummary = Array.isArray(data.auditSummary)
    ? data.auditSummary
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 4)
    : ['Verified calculations, technical claims, and clarity.'];

  return {
    auditedResponse,
    auditSummary:
      auditSummary.length > 0
        ? auditSummary
        : ['Verified calculations, technical claims, and clarity.'],
    ...(isAiProviderId(data.provider) ? { provider: data.provider } : {}),
    ...(typeof data.model === 'string' ? { model: data.model } : {}),
    ...(typeof data.thinkingMs === 'number' && Number.isFinite(data.thinkingMs)
      ? { thinkingMs: data.thinkingMs }
      : {}),
  };
}

