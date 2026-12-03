import { Router } from 'express';
import {
  CodeforcesToolError,
  analyzeCodeforcesHandle,
  queryCodeforces,
  validateCodeforcesHandle,
} from '../../tools/codeforces.ts';
import { GitHubToolError, fetchGitHubContent } from '../../tools/github.ts';
import { WebReaderToolError, readWebDocument } from '../../tools/webReader.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from '../middleware/auth.ts';
import { toolsBurstRateLimit } from '../middleware/rateLimit.ts';

export const toolsRouter = Router();

toolsRouter.use(requireFirebaseAuth);
toolsRouter.use(toolsBurstRateLimit);

interface StoredCodeforcesProgress {
  defaultHandle: string;
  solvedProblemIds: string[];
  weeklyGoal: number;
  weeklySolvedIds: string[];
  weekKey: string;
  updatedAt: string;
}

const MAX_TRACKED_PROBLEMS = 200;
const PROBLEM_ID_REGEX = /^[0-9]{1,6}-[A-Z0-9]{1,4}$/i;
const WEEK_KEY_REGEX = /^[0-9]{4}-W[0-9]{2}$/;

const serverProgressByUid = new Map<string, StoredCodeforcesProgress>();

function getCurrentIsoWeekKey(now = new Date()): string {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function getDefaultProgress(): StoredCodeforcesProgress {
  return {
    defaultHandle: '',
    solvedProblemIds: [],
    weeklyGoal: 7,
    weeklySolvedIds: [],
    weekKey: getCurrentIsoWeekKey(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * GET /api/tools/codeforces?handle=<handle>
 * Authenticated server-side Codeforces profile, verdict, rating, weak-tag,
 * and practice problem analyzer.
 */
toolsRouter.get('/codeforces', async (req: AuthenticatedRequest, res) => {
  const rawHandle = typeof req.query.handle === 'string' ? req.query.handle : '';
  const validHandle = validateCodeforcesHandle(rawHandle);
  if (!validHandle) {
    res.status(400).json({
      error: 'InvalidHandle',
      message:
        'Provide a valid Codeforces handle (1–24 characters: letters, numbers, "_", ".", "-").',
    });
    return;
  }

  try {
    const analysis = await analyzeCodeforcesHandle(validHandle);
    res.json(analysis);
  } catch (err) {
    if (err instanceof CodeforcesToolError) {
      res.status(err.status).json({
        error: err.code,
        message: err.message,
      });
      return;
    }
    res.status(502).json({
      error: 'CodeforcesUnavailable',
      message: 'Could not analyze that Codeforces profile right now. Please try again.',
    });
  }
});

/**
 * GET /api/tools/codeforces/progress
 * Loads the authenticated user's Codeforces Coach progress (scoped strictly to verified uid).
 */
toolsRouter.get('/codeforces/progress', (req: AuthenticatedRequest, res) => {
  const uid = req.authUser?.uid;
  if (!uid) {
    res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
    return;
  }

  const currentWeek = getCurrentIsoWeekKey();
  const existing = serverProgressByUid.get(uid);
  if (!existing) {
    res.json(getDefaultProgress());
    return;
  }

  const normalized: StoredCodeforcesProgress =
    existing.weekKey === currentWeek
      ? existing
      : {
          ...existing,
          weekKey: currentWeek,
          weeklySolvedIds: [],
        };

  res.json(normalized);
});

/**
 * POST /api/tools/codeforces/progress
 * Saves the authenticated user's default handle, "Mark solved" checkboxes,
 * and weekly goal tracker (scoped strictly to verified uid).
 */
toolsRouter.post('/codeforces/progress', (req: AuthenticatedRequest, res) => {
  const uid = req.authUser?.uid;
  if (!uid) {
    res.status(401).json({ error: 'Unauthorized', message: 'Verified user required.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const existing = serverProgressByUid.get(uid) ?? getDefaultProgress();
  const currentWeek = getCurrentIsoWeekKey();

  let defaultHandle = existing.defaultHandle;
  if (typeof body.defaultHandle === 'string') {
    const trimmed = body.defaultHandle.trim();
    if (trimmed === '') {
      defaultHandle = '';
    } else {
      const valid = validateCodeforcesHandle(trimmed);
      if (!valid) {
        res.status(400).json({
          error: 'InvalidHandle',
          message: 'Invalid defaultHandle format.',
        });
        return;
      }
      defaultHandle = valid;
    }
  }

  let weeklyGoal = existing.weeklyGoal;
  if (typeof body.weeklyGoal === 'number' && Number.isFinite(body.weeklyGoal)) {
    weeklyGoal = Math.max(1, Math.min(100, Math.round(body.weeklyGoal)));
  }

  const sanitizeProblemIds = (rawList: unknown, fallback: string[]): string[] => {
    if (!Array.isArray(rawList)) {
      return fallback;
    }
    const clean = new Set<string>();
    for (const item of rawList) {
      if (typeof item === 'string' && PROBLEM_ID_REGEX.test(item.trim())) {
        clean.add(item.trim());
        if (clean.size >= MAX_TRACKED_PROBLEMS) {
          break;
        }
      }
    }
    return Array.from(clean);
  };

  const solvedProblemIds = sanitizeProblemIds(body.solvedProblemIds, existing.solvedProblemIds);
  const weekKey =
    typeof body.weekKey === 'string' && WEEK_KEY_REGEX.test(body.weekKey)
      ? body.weekKey
      : currentWeek;
  const weeklySolvedIds =
    weekKey === currentWeek
      ? sanitizeProblemIds(body.weeklySolvedIds, existing.weeklySolvedIds)
      : [];

  const updated: StoredCodeforcesProgress = {
    defaultHandle,
    solvedProblemIds,
    weeklyGoal,
    weeklySolvedIds,
    weekKey: currentWeek,
    updatedAt: new Date().toISOString(),
  };

  serverProgressByUid.set(uid, updated);
  res.json(updated);
});

toolsRouter.post('/codeforces', async (req: AuthenticatedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = await queryCodeforces({
    handle: typeof body.handle === 'string' ? body.handle.slice(0, 64) : undefined,
    contestId: typeof body.contestId === 'number' ? body.contestId : undefined,
    problemIndex: typeof body.problemIndex === 'string' ? body.problemIndex.slice(0, 8) : undefined,
  });

  res.status(501).json({
    ...result,
    verifiedUid: req.authUser?.uid,
  });
});

/**
 * POST /api/tools/github
 * Authenticated server-side public GitHub repository & file reader.
 * Accepts { url, filePath?, dirPath? }.
 */
toolsRouter.post('/github', async (req: AuthenticatedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
  const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : undefined;
  const dirPath = typeof body.dirPath === 'string' ? body.dirPath.trim() : undefined;

  if (!rawUrl || rawUrl.length > 2048) {
    res.status(400).json({
      error: 'InvalidGitHubUrl',
      message: 'Provide a public GitHub URL (for example, https://github.com/owner/repo).',
    });
    return;
  }

  try {
    const result = await fetchGitHubContent({
      url: rawUrl,
      filePath: filePath || undefined,
      dirPath: dirPath || undefined,
    });
    res.json(result);
  } catch (error) {
    if (error instanceof GitHubToolError) {
      res.status(error.status).json({
        error: error.code,
        message: error.message,
      });
      return;
    }
    res.status(502).json({
      error: 'GitHubUnavailable',
      message: 'Could not read that GitHub repository right now. Please try again.',
    });
  }
});

/**
 * POST /api/tools/web-reader
 * Authenticated server-side Website Reader with strict SSRF protection.
 * Accepts { url }.
 */
toolsRouter.post('/web-reader', async (req: AuthenticatedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.url !== 'string' || body.url.trim().length === 0 || body.url.length > 2048) {
    res.status(400).json({
      error: 'InvalidUrl',
      message: 'Field "url" must be a non-empty public http(s) URL under 2,048 characters.',
    });
    return;
  }

  try {
    const result = await readWebDocument({ url: body.url.trim() });
    res.json(result);
  } catch (error) {
    if (error instanceof WebReaderToolError) {
      res.status(error.status).json({
        error: error.code,
        message: error.message,
      });
      return;
    }
    res.status(502).json({
      error: 'WebReaderUnavailable',
      message: 'Could not read that web page right now. Please try again.',
    });
  }
});
