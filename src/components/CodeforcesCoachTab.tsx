import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  ExternalLink,
  Search,
  Send,
  Target,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import {
  loadCodeforcesProgressFromFirestore,
  saveCodeforcesProgressToFirestore,
  type CodeforcesProgressData,
} from '../lib/firebase';
import { useAuth } from './AuthContext';

interface CodeforcesProfileStats {
  handle: string;
  rating: number | null;
  maxRating: number | null;
  rank: string;
  maxRank: string;
  avatar: string | null;
  contribution: number;
}

interface CodeforcesVerdictCounts {
  OK: number;
  WRONG_ANSWER: number;
  TIME_LIMIT_EXCEEDED: number;
  MEMORY_LIMIT_EXCEEDED: number;
  RUNTIME_ERROR: number;
  OTHER: number;
}

interface CodeforcesRatingPoint {
  contestId: number;
  contestName: string;
  rank: number;
  oldRating: number;
  newRating: number;
  dateIso: string;
}

interface CodeforcesWeakTag {
  tag: string;
  solved: number;
  failed: number;
  attempts: number;
  acRate: number;
  failRate: number;
}

interface CodeforcesRecommendedProblem {
  id: string;
  contestId: number;
  index: string;
  name: string;
  rating: number;
  tags: string[];
  matchedWeakTags: string[];
  url: string;
}

interface CodeforcesAnalysisResult {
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

interface CodeforcesCoachTabProps {
  onSendDiagnostic: (prompt: string) => void;
  onRequireSignIn: () => void;
}

const HANDLE_REGEX = /^[a-zA-Z0-9_.-]{1,24}$/;

function getCurrentIsoWeekKey(now = new Date()): string {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function RatingLineChart({ history }: { history: CodeforcesRatingPoint[] }) {
  if (history.length === 0) {
    return (
      <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-3.5 text-xs text-[var(--flux-ink-muted)] text-center">
        No rated contests recorded yet for this handle.
      </div>
    );
  }

  const ratings = history.map((h) => h.newRating);
  const minVal = Math.min(...ratings);
  const maxVal = Math.max(...ratings);
  const range = Math.max(100, maxVal - minVal);
  const width = 300;
  const height = 96;
  const padX = 10;
  const padY = 12;

  const points = history.map((point, idx) => {
    const x =
      history.length === 1
        ? width / 2
        : padX + (idx / (history.length - 1)) * (width - padX * 2);
    const y =
      height - padY - ((point.newRating - minVal) / range) * (height - padY * 2);
    return { x, y, point };
  });

  const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const latest = history[history.length - 1];
  const delta = latest.newRating - latest.oldRating;

  return (
    <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/45 p-3 space-y-2">
      <div className="flex items-center justify-between text-[11px] text-[var(--flux-ink-muted)]">
        <span className="inline-flex items-center gap-1 font-medium text-[var(--flux-ink-secondary)]">
          <TrendingUp className="w-3.5 h-3.5" style={{ color: 'var(--flux-accent)' }} />
          Rating Trend ({history.length} contests)
        </span>
        <span className="font-mono tabular-nums">
          Last:{' '}
          <strong className={delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
            {delta >= 0 ? `+${delta}` : delta}
          </strong>
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-24 overflow-visible"
        role="img"
        aria-label="Codeforces rating history line chart"
      >
        <line
          x1={padX}
          y1={padY}
          x2={width - padX}
          y2={padY}
          stroke="var(--flux-border)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <line
          x1={padX}
          y1={height - padY}
          x2={width - padX}
          y2={height - padY}
          stroke="var(--flux-border)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <polyline
          fill="none"
          stroke="var(--flux-accent)"
          strokeWidth="2.2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={polylinePoints}
        />
        {points.map((p, idx) => (
          <circle
            key={`${p.point.contestId}-${idx}`}
            cx={p.x}
            cy={p.y}
            r={idx === points.length - 1 ? 3.5 : 2}
            fill="var(--flux-accent)"
          >
            <title>
              {p.point.contestName}: {p.point.newRating} ({p.point.dateIso})
            </title>
          </circle>
        ))}
      </svg>

      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--flux-ink-muted)]">
        <span>Min {minVal}</span>
        <span>Peak {maxVal}</span>
      </div>
    </div>
  );
}

export function CodeforcesCoachTab({
  onSendDiagnostic,
  onRequireSignIn,
}: CodeforcesCoachTabProps) {
  const { user, getVerifiedIdToken } = useAuth();
  const [handleInput, setHandleInput] = useState('');
  const [analysis, setAnalysis] = useState<CodeforcesAnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const currentWeekKey = useMemo(() => getCurrentIsoWeekKey(), []);
  const [progress, setProgress] = useState<CodeforcesProgressData>({
    defaultHandle: '',
    solvedProblemIds: [],
    weeklyGoal: 7,
    weeklySolvedIds: [],
    weekKey: currentWeekKey,
  });

  // Load saved progress from Firestore (durable) + fallback server endpoint
  useEffect(() => {
    let cancelled = false;

    async function loadProgress() {
      if (!user) {
        return;
      }
      try {
        const stored = await loadCodeforcesProgressFromFirestore(user.uid);
        if (!cancelled && stored) {
          const normalizedWeek =
            stored.weekKey === currentWeekKey
              ? stored
              : { ...stored, weekKey: currentWeekKey, weeklySolvedIds: [] };
          setProgress(normalizedWeek);
          if (normalizedWeek.defaultHandle) {
            setHandleInput((prev) => prev || normalizedWeek.defaultHandle);
          }
          return;
        }
      } catch {
        // Fallback to server route below if Firestore read fails transiently
      }

      try {
        const token = await getVerifiedIdToken();
        if (!token || cancelled) return;
        const resp = await fetch('/api/tools/codeforces/progress', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok || cancelled) return;
        const serverData = (await resp.json()) as CodeforcesProgressData;
        if (!cancelled && serverData) {
          setProgress({
            defaultHandle: serverData.defaultHandle ?? '',
            solvedProblemIds: serverData.solvedProblemIds ?? [],
            weeklyGoal: serverData.weeklyGoal ?? 7,
            weeklySolvedIds: serverData.weeklySolvedIds ?? [],
            weekKey: serverData.weekKey || currentWeekKey,
          });
          if (serverData.defaultHandle) {
            setHandleInput((prev) => prev || serverData.defaultHandle);
          }
        }
      } catch {
        // Ignore silent background sync error
      }
    }

    void loadProgress();
    return () => {
      cancelled = true;
    };
  }, [currentWeekKey, getVerifiedIdToken, user]);

  const persistProgress = useCallback(
    async (next: CodeforcesProgressData) => {
      setProgress(next);
      if (!user) return;

      // Save durably to Firestore (owner-scoped) and sync server endpoint in parallel
      const writes: Promise<unknown>[] = [
        saveCodeforcesProgressToFirestore(user.uid, next).catch(() => {}),
      ];

      const token = await getVerifiedIdToken().catch(() => null);
      if (token) {
        writes.push(
          fetch('/api/tools/codeforces/progress', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(next),
          }).catch(() => {})
        );
      }

      await Promise.all(writes);
    },
    [getVerifiedIdToken, user]
  );

  async function handleAnalyze(event: FormEvent) {
    event.preventDefault();
    const cleaned = handleInput.trim();
    if (!HANDLE_REGEX.test(cleaned)) {
      setErrorMsg('Enter a valid Codeforces handle (1–24 letters, digits, "_", ".", "-").');
      return;
    }

    if (!user) {
      onRequireSignIn();
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      const token = await getVerifiedIdToken();
      if (!token) {
        onRequireSignIn();
        return;
      }

      const resp = await fetch(
        `/api/tools/codeforces?handle=${encodeURIComponent(cleaned)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      const data = (await resp.json().catch(() => null)) as
        | CodeforcesAnalysisResult
        | { message?: string }
        | null;

      if (!resp.ok) {
        setErrorMsg(
          (data && 'message' in data && data.message) ||
            'Unable to analyze that Codeforces handle right now.'
        );
        return;
      }

      const result = data as CodeforcesAnalysisResult;
      setAnalysis(result);

      if (progress.defaultHandle !== result.profile.handle) {
        void persistProgress({
          ...progress,
          defaultHandle: result.profile.handle,
          weekKey: currentWeekKey,
        });
      }
    } catch {
      setErrorMsg('Network error reaching the Codeforces analyzer. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  function handleToggleSolved(problemId: string) {
    const alreadySolved = progress.solvedProblemIds.includes(problemId);
    const nextSolved = alreadySolved
      ? progress.solvedProblemIds.filter((id) => id !== problemId)
      : [...progress.solvedProblemIds, problemId].slice(0, 200);

    const nextWeeklySolved = alreadySolved
      ? progress.weeklySolvedIds.filter((id) => id !== problemId)
      : progress.weeklySolvedIds.includes(problemId)
        ? progress.weeklySolvedIds
        : [...progress.weeklySolvedIds, problemId].slice(0, 200);

    void persistProgress({
      ...progress,
      solvedProblemIds: nextSolved,
      weeklySolvedIds: nextWeeklySolved,
      weekKey: currentWeekKey,
    });
  }

  function handleUpdateWeeklyGoal(delta: number) {
    const nextGoal = Math.max(1, Math.min(50, progress.weeklyGoal + delta));
    void persistProgress({
      ...progress,
      weeklyGoal: nextGoal,
      weekKey: currentWeekKey,
    });
  }

  function handleSendDiagnosticClick() {
    if (!analysis) return;
    const weakList =
      analysis.weakestTags.length > 0
        ? analysis.weakestTags
            .slice(0, 4)
            .map((t) => `${t.tag} (${t.failRate}% failure rate across ${t.attempts} problems)`)
            .join(', ')
        : 'not enough tagged submissions yet';

    const topRecs = analysis.recommendedProblems
      .slice(0, 3)
      .map((p) => `- ${p.id} "${p.name}" (${p.rating}) [${p.tags.join(', ')}]: ${p.url}`)
      .join('\n');

    const prompt = [
      `Codeforces Practice Diagnostic for handle "${analysis.profile.handle}":`,
      `- Current Rating: ${analysis.profile.rating ?? 'Unrated'} (${analysis.profile.rank}), Max Rating: ${analysis.profile.maxRating ?? 'N/A'}`,
      `- Solved: ${analysis.uniqueSolvedCount} unique problems | AC Submission Rate: ${analysis.solveRate}% (${analysis.totalSubmissions} analyzed submissions)`,
      `- Verdicts: OK=${analysis.verdicts.OK}, WA=${analysis.verdicts.WRONG_ANSWER}, TLE=${analysis.verdicts.TIME_LIMIT_EXCEEDED}, MLE=${analysis.verdicts.MEMORY_LIMIT_EXCEEDED}, RE=${analysis.verdicts.RUNTIME_ERROR}`,
      `- Weakest Tags: ${weakList}`,
      topRecs ? `- Targeted Practice Queue (${analysis.targetRatingRange.min}-${analysis.targetRatingRange.max}):\n${topRecs}` : '',
      '',
      'Please build a focused 7-day competitive programming improvement plan targeting my weakest tags and common verdict pitfalls, plus a reusable C++20 template/pattern for my #1 weakest topic.',
    ]
      .filter(Boolean)
      .join('\n');

    onSendDiagnostic(prompt);
  }

  const verdictRows = analysis
    ? [
        { label: 'AC', count: analysis.verdicts.OK, color: '#10B981' },
        { label: 'WA', count: analysis.verdicts.WRONG_ANSWER, color: '#F43F5E' },
        { label: 'TLE', count: analysis.verdicts.TIME_LIMIT_EXCEEDED, color: '#F59E0B' },
        { label: 'MLE', count: analysis.verdicts.MEMORY_LIMIT_EXCEEDED, color: '#A855F7' },
        { label: 'RE', count: analysis.verdicts.RUNTIME_ERROR, color: '#FB7185' },
      ]
    : [];

  const maxVerdict = Math.max(1, ...verdictRows.map((v) => v.count));
  const weeklySolvedCount = progress.weeklySolvedIds.length;
  const weeklyPct = Math.min(100, Math.round((weeklySolvedCount / Math.max(1, progress.weeklyGoal)) * 100));

  return (
    <div className="space-y-4">
      {/* Handle Search Form */}
      <form onSubmit={handleAnalyze} className="flex items-center gap-2">
        <label htmlFor="cf-handle-input" className="sr-only">
          Codeforces handle
        </label>
        <div className="relative flex-1 min-w-0">
          <Search
            className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--flux-ink-muted)] pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="cf-handle-input"
            type="text"
            value={handleInput}
            onChange={(e) => setHandleInput(e.target.value)}
            placeholder="Codeforces handle (e.g. tourist)"
            maxLength={24}
            className="w-full pl-8 pr-3 py-2 text-xs sm:text-sm rounded-xl bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] border border-[var(--flux-border)] flux-focus-ring"
          />
        </div>
        <button
          type="submit"
          disabled={loading || handleInput.trim().length === 0}
          className="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          {loading ? 'Scanning…' : 'Analyze'}
        </button>
      </form>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Weekly Goal Tracker */}
      <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/45 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--flux-ink-primary)]">
            <Target className="w-3.5 h-3.5" style={{ color: 'var(--flux-accent)' }} />
            Weekly Practice Goal
          </span>
          <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums">
            <button
              type="button"
              onClick={() => handleUpdateWeeklyGoal(-1)}
              aria-label="Decrease weekly goal"
              className="w-6 h-6 rounded-lg border border-[var(--flux-border)] bg-[var(--flux-surface)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
            >
              -
            </button>
            <span className="px-1 text-[var(--flux-ink-primary)]">
              {weeklySolvedCount}/{progress.weeklyGoal}
            </span>
            <button
              type="button"
              onClick={() => handleUpdateWeeklyGoal(1)}
              aria-label="Increase weekly goal"
              className="w-6 h-6 rounded-lg border border-[var(--flux-border)] bg-[var(--flux-surface)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
            >
              +
            </button>
          </div>
        </div>
        <div className="h-1.5 w-full rounded-full bg-[var(--flux-surface)] overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${weeklyPct}%`, backgroundColor: 'var(--flux-accent)' }}
          />
        </div>
      </div>

      {/* Skeleton Loader */}
      {loading && (
        <div className="space-y-3" aria-busy="true">
          <div className="grid grid-cols-2 gap-2.5">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-16 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse"
              />
            ))}
          </div>
          <div className="h-28 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse" />
          <div className="h-32 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse" />
        </div>
      )}

      {/* Empty Initial Hint */}
      {!loading && !analysis && !errorMsg && (
        <div className="rounded-xl border border-dashed border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/35 p-4 text-center space-y-1.5">
          <Trophy className="w-5 h-5 mx-auto text-[var(--flux-ink-muted)]" />
          <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
            Codeforces Analyzer &amp; Practice Coach
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
            Inspect verdict patterns, rating history, weakest algorithm tags, and get 5 targeted
            unsolved problems near your rating.
          </p>
        </div>
      )}

      {/* Live Analysis Results */}
      {!loading && analysis && (
        <div className="space-y-4">
          {/* Profile Banner + Compact Stat Cards */}
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[var(--flux-ink-primary)] truncate">
                {analysis.profile.handle}
              </p>
              <p className="text-[11px] capitalize text-[var(--flux-ink-muted)] truncate">
                {analysis.profile.rank}
              </p>
            </div>
            <button
              type="button"
              onClick={handleSendDiagnosticClick}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors flux-focus-ring cursor-pointer whitespace-nowrap shrink-0"
              style={{
                backgroundColor: 'var(--flux-accent-tint)',
                borderColor: 'var(--flux-accent-border)',
                color: 'var(--flux-accent-ink)',
              }}
            >
              <Send className="w-3 h-3" aria-hidden="true" />
              <span>Send diagnostic to chat</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-3">
              <p className="text-[11px] text-[var(--flux-ink-muted)]">Rating</p>
              <p className="text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                {analysis.profile.rating ?? 'Unrated'}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-3">
              <p className="text-[11px] text-[var(--flux-ink-muted)]">Max Rating</p>
              <p className="text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                {analysis.profile.maxRating ?? '—'}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-3">
              <p className="text-[11px] text-[var(--flux-ink-muted)]">Unique Solved</p>
              <p className="text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                {analysis.uniqueSolvedCount}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-3">
              <p className="text-[11px] text-[var(--flux-ink-muted)]">AC Rate</p>
              <p className="text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                {analysis.solveRate}%
              </p>
            </div>
          </div>

          {/* Verdict Breakdown Chart */}
          <div className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/45 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-[var(--flux-ink-secondary)]">
                Verdict Breakdown
              </span>
              <span className="font-mono tabular-nums text-[var(--flux-ink-muted)]">
                {analysis.totalSubmissions} subs
              </span>
            </div>
            <div className="space-y-1.5">
              {verdictRows.map((row) => (
                <div key={row.label} className="flex items-center gap-2 text-[11px]">
                  <span className="w-8 font-mono text-[var(--flux-ink-secondary)] shrink-0">
                    {row.label}
                  </span>
                  <div className="flex-1 h-2 rounded-full bg-[var(--flux-surface)] overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(row.count > 0 ? 4 : 0, Math.round((row.count / maxVerdict) * 100))}%`,
                        backgroundColor: row.color,
                      }}
                    />
                  </div>
                  <span className="w-9 text-right font-mono tabular-nums text-[var(--flux-ink-muted)]">
                    {row.count}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Rating History Line Chart */}
          <RatingLineChart history={analysis.ratingHistory} />

          {/* Weakest Tags */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-[var(--flux-ink-secondary)]">
              Weakest Tags (Highest Failure Rate)
            </p>
            {analysis.weakestTags.length === 0 ? (
              <p className="text-xs text-[var(--flux-ink-muted)]">
                Submit a few more tagged problems to surface tag-level weakness insights.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {analysis.weakestTags.map((tag) => (
                  <span
                    key={tag.tag}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/75 text-[var(--flux-ink-primary)]"
                    title={`${tag.solved} solved / ${tag.attempts} attempted (${tag.acRate}% AC)`}
                  >
                    <span>{tag.tag}</span>
                    <span className="font-mono tabular-nums text-rose-400">
                      {tag.failRate}%
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 5 Recommended Unsolved Problems */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-[var(--flux-ink-secondary)]">
                Recommended Practice
              </p>
              <span className="text-[11px] font-mono tabular-nums text-[var(--flux-ink-muted)]">
                {analysis.targetRatingRange.min}–{analysis.targetRatingRange.max}
              </span>
            </div>

            <div className="space-y-2">
              {analysis.recommendedProblems.map((prob) => {
                const isMarkedSolved = progress.solvedProblemIds.includes(prob.id);
                return (
                  <div
                    key={prob.id}
                    className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/45 p-3 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <a
                        href={prob.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-medium text-[var(--flux-ink-primary)] hover:text-[var(--flux-accent-ink)] inline-flex items-center gap-1 leading-snug"
                      >
                        <span>
                          {prob.id} · {prob.name}
                        </span>
                        <ExternalLink className="w-3 h-3 shrink-0 opacity-75" />
                      </a>
                      <span className="text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded-md bg-[var(--flux-surface)] border border-[var(--flux-border)] text-[var(--flux-ink-secondary)] shrink-0">
                        {prob.rating}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap gap-1 min-w-0">
                        {(prob.matchedWeakTags.length > 0 ? prob.matchedWeakTags : prob.tags)
                          .slice(0, 3)
                          .map((tag) => (
                            <span
                              key={tag}
                              className="text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--flux-surface)] text-[var(--flux-ink-muted)]"
                            >
                              {tag}
                            </span>
                          ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleToggleSolved(prob.id)}
                        className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-lg transition-colors cursor-pointer shrink-0 ${
                          isMarkedSolved
                            ? 'text-emerald-400 bg-emerald-500/10'
                            : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)]'
                        }`}
                      >
                        {isMarkedSolved ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <Circle className="w-3.5 h-3.5" />
                        )}
                        <span>{isMarkedSolved ? 'Solved' : 'Mark solved'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
