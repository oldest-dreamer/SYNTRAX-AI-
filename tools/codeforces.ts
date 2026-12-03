export interface CodeforcesLookupRequest {
  handle?: string;
  contestId?: number;
  problemIndex?: string;
}

export interface ToolPlaceholderResponse<TRequest> {
  tool: 'codeforces' | 'github' | 'webReader';
  status: 'placeholder';
  message: string;
  received: TRequest;
}

export interface CodeforcesProfileStats {
  handle: string;
  rating: number | null;
  maxRating: number | null;
  rank: string;
  maxRank: string;
  avatar: string | null;
  contribution: number;
}

export interface CodeforcesVerdictCounts {
  OK: number;
  WRONG_ANSWER: number;
  TIME_LIMIT_EXCEEDED: number;
  MEMORY_LIMIT_EXCEEDED: number;
  RUNTIME_ERROR: number;
  OTHER: number;
}

export interface CodeforcesRatingPoint {
  contestId: number;
  contestName: string;
  rank: number;
  oldRating: number;
  newRating: number;
  dateIso: string;
}

export interface CodeforcesWeakTag {
  tag: string;
  solved: number;
  failed: number;
  attempts: number;
  acRate: number;
  failRate: number;
}

export interface CodeforcesRecommendedProblem {
  id: string;
  contestId: number;
  index: string;
  name: string;
  rating: number;
  tags: string[];
  matchedWeakTags: string[];
  url: string;
}

export interface CodeforcesAnalysisResult {
  profile: CodeforcesProfileStats;
  totalSubmissions: number;
  uniqueSolvedCount: number;
  attemptedCount: number;
  solveRate: number;
  verdicts: CodeforcesVerdictCounts;
  ratingHistory: CodeforcesRatingPoint[];
  weakestTags: CodeforcesWeakTag[];
  recommendedProblems: CodeforcesRecommendedProblem[];
  targetRatingRange: { min: number; max: number };
  cachedAt: string;
}

export class CodeforcesToolError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'CodeforcesToolError';
    this.status = status;
    this.code = code;
  }
}

export const CODEFORCES_HANDLE_REGEX = /^[a-zA-Z0-9_.-]{1,24}$/;

const HANDLE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PROBLEMSET_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const CF_FETCH_TIMEOUT_MS = 12_000;

interface CfApiResponse<T> {
  status: 'OK' | 'FAILED';
  comment?: string;
  result?: T;
}

interface CfRawUser {
  handle: string;
  rating?: number;
  maxRating?: number;
  rank?: string;
  maxRank?: string;
  avatar?: string;
  contribution?: number;
}

interface CfRawProblem {
  contestId?: number;
  index: string;
  name: string;
  rating?: number;
  tags?: string[];
}

interface CfRawSubmission {
  id: number;
  contestId?: number;
  problem: CfRawProblem;
  verdict?: string;
}

interface CfRawRatingChange {
  contestId: number;
  contestName: string;
  rank: number;
  ratingUpdateTimeSeconds: number;
  oldRating: number;
  newRating: number;
}

interface CfRawProblemsetResult {
  problems: CfRawProblem[];
  problemStatistics?: Array<{
    contestId?: number;
    index: string;
    solvedCount: number;
  }>;
}

const handleCache = new Map<
  string,
  { expiresAt: number; data: CodeforcesAnalysisResult }
>();

let problemsetCache: {
  expiresAt: number;
  problems: Array<{
    id: string;
    contestId: number;
    index: string;
    name: string;
    rating: number;
    tags: string[];
    solvedCount: number;
  }>;
} | null = null;

async function fetchCodeforcesJson<T>(endpointPath: string): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CF_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(`https://codeforces.com/api/${endpointPath}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'FluxAI-CodeforcesCoach/1.0',
      },
      signal: controller.signal,
    });

    if (response.status === 429 || response.status === 503) {
      throw new CodeforcesToolError(
        503,
        'CodeforcesRateLimited',
        'Codeforces API is temporarily busy or rate-limiting requests. Please retry in a few seconds.'
      );
    }

    const parsed = (await response.json().catch(() => null)) as CfApiResponse<T> | null;
    if (!parsed) {
      throw new CodeforcesToolError(
        502,
        'CodeforcesBadResponse',
        'Codeforces returned an unreadable response. Please retry shortly.'
      );
    }

    if (parsed.status !== 'OK' || parsed.result === undefined) {
      const comment = parsed.comment ?? 'Unknown Codeforces API error.';
      if (/not found/i.test(comment)) {
        throw new CodeforcesToolError(
          404,
          'HandleNotFound',
          'Codeforces handle was not found. Double-check spelling and try again.'
        );
      }
      if (/limit exceeded|call limit/i.test(comment)) {
        throw new CodeforcesToolError(
          429,
          'CodeforcesRateLimited',
          'Codeforces API call limit reached momentarily. Please wait a few seconds and retry.'
        );
      }
      throw new CodeforcesToolError(502, 'CodeforcesApiError', comment);
    }

    return parsed.result;
  } catch (err) {
    if (err instanceof CodeforcesToolError) {
      throw err;
    }
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new CodeforcesToolError(
        504,
        'CodeforcesTimeout',
        'Codeforces API took too long to respond. Please try again.'
      );
    }
    throw new CodeforcesToolError(
      502,
      'CodeforcesNetworkError',
      'Unable to reach Codeforces API right now. Please try again.'
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getCachedProblemset() {
  if (problemsetCache && Date.now() < problemsetCache.expiresAt) {
    return problemsetCache.problems;
  }

  const raw = await fetchCodeforcesJson<CfRawProblemsetResult>('problemset.problems');
  const solvedCountByKey = new Map<string, number>();
  for (const stat of raw.problemStatistics ?? []) {
    if (stat.contestId && stat.index) {
      solvedCountByKey.set(`${stat.contestId}-${stat.index}`, stat.solvedCount);
    }
  }

  const cleaned = (raw.problems ?? [])
    .filter(
      (p): p is CfRawProblem & { contestId: number; rating: number } =>
        typeof p.contestId === 'number' &&
        typeof p.rating === 'number' &&
        typeof p.index === 'string' &&
        typeof p.name === 'string'
    )
    .map((p) => {
      const id = `${p.contestId}-${p.index}`;
      return {
        id,
        contestId: p.contestId,
        index: p.index,
        name: p.name,
        rating: p.rating,
        tags: Array.isArray(p.tags) ? p.tags : [],
        solvedCount: solvedCountByKey.get(id) ?? 0,
      };
    });

  problemsetCache = {
    expiresAt: Date.now() + PROBLEMSET_CACHE_TTL_MS,
    problems: cleaned,
  };

  return cleaned;
}

export function validateCodeforcesHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!CODEFORCES_HANDLE_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Fetches and analyzes a Codeforces profile, submission history, rating trend,
 * weakest tags, and 5 targeted unsolved practice recommendations.
 */
export async function analyzeCodeforcesHandle(
  rawHandle: string
): Promise<CodeforcesAnalysisResult> {
  const handle = validateCodeforcesHandle(rawHandle);
  if (!handle) {
    throw new CodeforcesToolError(
      400,
      'InvalidHandle',
      'Handle must be 1–24 characters using letters, numbers, underscores, dots, or hyphens.'
    );
  }

  const cacheKey = handle.toLowerCase();
  const cached = handleCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  const encoded = encodeURIComponent(handle);

  // Fetch user info first to verify existence cleanly before hitting additional endpoints
  const users = await fetchCodeforcesJson<CfRawUser[]>(`user.info?handles=${encoded}`);
  const user = users[0];
  if (!user) {
    throw new CodeforcesToolError(
      404,
      'HandleNotFound',
      `Codeforces handle "${handle}" was not found.`
    );
  }

  // Fetch submissions, rating history, and cached problemset in parallel
  const [submissions, ratingChanges, problemset] = await Promise.all([
    fetchCodeforcesJson<CfRawSubmission[]>(
      `user.status?handle=${encoded}&from=1&count=1500`
    ).catch(() => [] as CfRawSubmission[]),
    fetchCodeforcesJson<CfRawRatingChange[]>(`user.rating?handle=${encoded}`).catch(
      () => [] as CfRawRatingChange[]
    ),
    getCachedProblemset().catch(() => []),
  ]);

  const verdicts: CodeforcesVerdictCounts = {
    OK: 0,
    WRONG_ANSWER: 0,
    TIME_LIMIT_EXCEEDED: 0,
    MEMORY_LIMIT_EXCEEDED: 0,
    RUNTIME_ERROR: 0,
    OTHER: 0,
  };

  const solvedProblemIds = new Set<string>();
  const attemptedProblemIds = new Set<string>();
  const problemTagsMap = new Map<string, string[]>();

  for (const sub of submissions) {
    const verdict = sub.verdict ?? 'OTHER';
    if (verdict === 'OK') verdicts.OK++;
    else if (verdict === 'WRONG_ANSWER') verdicts.WRONG_ANSWER++;
    else if (verdict === 'TIME_LIMIT_EXCEEDED') verdicts.TIME_LIMIT_EXCEEDED++;
    else if (verdict === 'MEMORY_LIMIT_EXCEEDED') verdicts.MEMORY_LIMIT_EXCEEDED++;
    else if (verdict === 'RUNTIME_ERROR') verdicts.RUNTIME_ERROR++;
    else verdicts.OTHER++;

    const cid = sub.problem?.contestId ?? sub.contestId;
    const pIndex = sub.problem?.index;
    if (cid && pIndex) {
      const pid = `${cid}-${pIndex}`;
      attemptedProblemIds.add(pid);
      if (verdict === 'OK') {
        solvedProblemIds.add(pid);
      }
      if (Array.isArray(sub.problem.tags) && sub.problem.tags.length > 0) {
        problemTagsMap.set(pid, sub.problem.tags);
      }
    }
  }

  // Compute per-tag solved vs failed problem counts + submission failure pressure
  const tagStats = new Map<
    string,
    { solvedProblems: Set<string>; attemptedProblems: Set<string>; failedSubs: number; totalSubs: number }
  >();

  for (const sub of submissions) {
    const cid = sub.problem?.contestId ?? sub.contestId;
    const pIndex = sub.problem?.index;
    if (!cid || !pIndex) continue;
    const pid = `${cid}-${pIndex}`;
    const tags = sub.problem?.tags ?? problemTagsMap.get(pid) ?? [];
    for (const tag of tags) {
      let bucket = tagStats.get(tag);
      if (!bucket) {
        bucket = {
          solvedProblems: new Set<string>(),
          attemptedProblems: new Set<string>(),
          failedSubs: 0,
          totalSubs: 0,
        };
        tagStats.set(tag, bucket);
      }
      bucket.attemptedProblems.add(pid);
      bucket.totalSubs++;
      if (sub.verdict === 'OK') {
        bucket.solvedProblems.add(pid);
      } else {
        bucket.failedSubs++;
      }
    }
  }

  const weakestTags: CodeforcesWeakTag[] = Array.from(tagStats.entries())
    .filter(([, stats]) => stats.totalSubs >= 2)
    .map(([tag, stats]) => {
      const solved = stats.solvedProblems.size;
      const attempts = stats.attemptedProblems.size;
      const failed = Math.max(0, attempts - solved);
      const acRate =
        stats.totalSubs > 0
          ? Math.round(((stats.totalSubs - stats.failedSubs) / stats.totalSubs) * 100)
          : 0;
      const failRate = 100 - acRate;
      return {
        tag,
        solved,
        failed,
        attempts,
        acRate,
        failRate,
      };
    })
    .sort((a, b) => {
      if (b.failRate !== a.failRate) return b.failRate - a.failRate;
      return b.attempts - a.attempts;
    })
    .slice(0, 6);

  // Rating window: currentRating .. currentRating + 200 (or 800..1100 for unrated users)
  const currentRating = typeof user.rating === 'number' ? user.rating : null;
  const minTargetRating = currentRating !== null ? Math.max(800, Math.floor(currentRating / 100) * 100) : 800;
  const maxTargetRating = currentRating !== null ? minTargetRating + 200 : 1100;

  const weakTagNames = weakestTags.slice(0, 4).map((t) => t.tag);
  const weakTagSet = new Set(weakTagNames);

  const inRangeCandidates = problemset
    .filter(
      (p) =>
        !solvedProblemIds.has(p.id) &&
        p.rating >= minTargetRating &&
        p.rating <= maxTargetRating
    )
    .map((p) => {
      const matchedWeakTags = p.tags.filter((t) => weakTagSet.has(t));
      return {
        ...p,
        matchedWeakTags,
      };
    });

  // Prioritize problems matching the user's weakest tags, sorted by match count & community popularity
  const targeted = inRangeCandidates
    .filter((p) => p.matchedWeakTags.length > 0)
    .sort((a, b) => {
      if (b.matchedWeakTags.length !== a.matchedWeakTags.length) {
        return b.matchedWeakTags.length - a.matchedWeakTags.length;
      }
      return b.solvedCount - a.solvedCount;
    });

  const fallbackPool = inRangeCandidates
    .filter((p) => p.matchedWeakTags.length === 0)
    .sort((a, b) => b.solvedCount - a.solvedCount);

  const recommendedProblems: CodeforcesRecommendedProblem[] = [
    ...targeted,
    ...fallbackPool,
  ]
    .slice(0, 5)
    .map((p) => ({
      id: p.id,
      contestId: p.contestId,
      index: p.index,
      name: p.name,
      rating: p.rating,
      tags: p.tags.slice(0, 4),
      matchedWeakTags: p.matchedWeakTags,
      url: `https://codeforces.com/problemset/problem/${p.contestId}/${p.index}`,
    }));

  const ratingHistory: CodeforcesRatingPoint[] = ratingChanges.slice(-25).map((r) => ({
    contestId: r.contestId,
    contestName: r.contestName,
    rank: r.rank,
    oldRating: r.oldRating,
    newRating: r.newRating,
    dateIso: new Date(r.ratingUpdateTimeSeconds * 1000).toISOString().slice(0, 10),
  }));

  const totalSubmissions = submissions.length;
  const uniqueSolvedCount = solvedProblemIds.size;
  const attemptedCount = attemptedProblemIds.size;
  const solveRate =
    totalSubmissions > 0 ? Math.round((verdicts.OK / totalSubmissions) * 100) : 0;

  const result: CodeforcesAnalysisResult = {
    profile: {
      handle: user.handle,
      rating: currentRating,
      maxRating: typeof user.maxRating === 'number' ? user.maxRating : null,
      rank: user.rank ?? 'Unrated',
      maxRank: user.maxRank ?? 'Unrated',
      avatar: typeof user.avatar === 'string' && user.avatar.startsWith('https://') ? user.avatar : null,
      contribution: typeof user.contribution === 'number' ? user.contribution : 0,
    },
    totalSubmissions,
    uniqueSolvedCount,
    attemptedCount,
    solveRate,
    verdicts,
    ratingHistory,
    weakestTags,
    recommendedProblems,
    targetRatingRange: { min: minTargetRating, max: maxTargetRating },
    cachedAt: new Date().toISOString(),
  };

  handleCache.set(cacheKey, {
    expiresAt: Date.now() + HANDLE_CACHE_TTL_MS,
    data: result,
  });

  return result;
}

/**
 * Legacy placeholder export retained for backward compatibility.
 */
export async function queryCodeforces(
  request: CodeforcesLookupRequest
): Promise<ToolPlaceholderResponse<CodeforcesLookupRequest>> {
  return {
    tool: 'codeforces',
    status: 'placeholder',
    message: 'Use GET /api/tools/codeforces?handle=<handle> for live Codeforces analysis.',
    received: request,
  };
}
