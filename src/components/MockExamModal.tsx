import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Flag,
  Loader2,
  MessageSquarePlus,
  RotateCcw,
  Send,
  ShieldAlert,
  Target,
  X,
  XCircle,
} from 'lucide-react';
import {
  type ActiveMockExamSession,
  type MockExamAnswerMap,
  type MockExamGradeResult,
  type MockExamPaper,
  type MockExamQuestion,
} from '../lib/mockExamClient';
import { MarkdownRenderer } from './MarkdownRenderer';

interface MockExamModalProps {
  open: boolean;
  session: ActiveMockExamSession | null;
  gradeResult: MockExamGradeResult | null;
  gradedExamPaper: MockExamPaper | null;
  grading: boolean;
  gradingError: string | null;
  isAdmin: boolean;
  servingMeta?: { provider?: string; model?: string };
  onUpdateSession: (updater: (prev: ActiveMockExamSession) => ActiveMockExamSession) => void;
  onSubmitExam: (autoSubmitted: boolean) => void;
  onMinimize: () => void;
  onCloseScorecard: () => void;
  onRetakeExam: (exam: MockExamPaper) => void;
  onDrillWeakTopics: (exam: MockExamPaper, grade: MockExamGradeResult) => void;
}

const OPTION_LETTERS = ['A', 'B', 'C', 'D'] as const;

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatDurationHuman(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function isQuestionAnswered(q: MockExamQuestion, answers: MockExamAnswerMap): boolean {
  const entry = answers[q.id];
  if (!entry) return false;
  if (q.kind === 'mcq') {
    return typeof entry.selectedOption === 'number' && entry.selectedOption >= 0 && entry.selectedOption <= 3;
  }
  return typeof entry.writtenText === 'string' && entry.writtenText.trim().length > 0;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function MockExamModal({
  open,
  session,
  gradeResult,
  gradedExamPaper,
  grading,
  gradingError,
  isAdmin,
  servingMeta,
  onUpdateSession,
  onSubmitExam,
  onMinimize,
  onCloseScorecard,
  onRetakeExam,
  onDrillWeakTopics,
}: MockExamModalProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'needs_work' | 'full_marks'>('all');
  const [expandedQuestionIds, setExpandedQuestionIds] = useState<Record<string, boolean>>({});
  const autoSubmittedExamIdRef = useRef<string | null>(null);
  const onSubmitExamRef = useRef(onSubmitExam);
  onSubmitExamRef.current = onSubmitExam;

  // Reset local review states when switching exam or opening scorecard
  useEffect(() => {
    if (gradeResult) {
      setConfirmSubmitOpen(false);
      setReviewFilter('all');
      const initialExpanded: Record<string, boolean> = {};
      for (const r of gradeResult.results) {
        if (!r.isCorrect) {
          initialExpanded[r.questionId] = true;
        }
      }
      if (Object.keys(initialExpanded).length === 0 && gradeResult.results[0]) {
        initialExpanded[gradeResult.results[0].questionId] = true;
      }
      setExpandedQuestionIds(initialExpanded);
    }
  }, [gradeResult]);

  // Live 1-second countdown ticker while exam session is active
  const isLiveRunner = Boolean(open && session && !gradeResult);
  const activeExamId = session?.exam.id ?? null;
  const endsAtMs = session?.endsAtMs ?? 0;

  useEffect(() => {
    if (!isLiveRunner || !activeExamId) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => window.clearInterval(interval);
  }, [isLiveRunner, activeExamId]);

  const remainingSeconds = useMemo(() => {
    if (!session) return 0;
    return Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
  }, [session, endsAtMs, nowMs]);

  // Auto-submit cleanly once countdown hits 0
  useEffect(() => {
    if (!isLiveRunner || !session || grading) return;
    if (remainingSeconds <= 0 && autoSubmittedExamIdRef.current !== session.exam.id) {
      autoSubmittedExamIdRef.current = session.exam.id;
      setConfirmSubmitOpen(false);
      onSubmitExamRef.current(true);
    }
  }, [isLiveRunner, session, grading, remainingSeconds]);

  // Keyboard navigation in live exam runner (Alt+ArrowLeft / Alt+ArrowRight, 1-4 for MCQ outside textarea)
  useEffect(() => {
    if (!isLiveRunner || !session || confirmSubmitOpen || grading) return;
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'INPUT' ||
        Boolean(target?.isContentEditable);

      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        onUpdateSession((prev) => ({
          ...prev,
          currentIndex: Math.min(prev.exam.questions.length - 1, prev.currentIndex + 1),
        }));
        return;
      }
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        onUpdateSession((prev) => ({
          ...prev,
          currentIndex: Math.max(0, prev.currentIndex - 1),
        }));
        return;
      }

      if (!inInput && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const currentQ = session.exam.questions[session.currentIndex];
        if (currentQ?.kind === 'mcq' && ['1', '2', '3', '4'].includes(event.key)) {
          const optIdx = Number(event.key) - 1;
          event.preventDefault();
          onUpdateSession((prev) => ({
            ...prev,
            answers: {
              ...prev.answers,
              [currentQ.id]: { ...prev.answers[currentQ.id], selectedOption: optIdx },
            },
          }));
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isLiveRunner, session, confirmSubmitOpen, grading, onUpdateSession]);

  if (!open) return null;

  // ==================== VIEW 1: SCORECARD & DIAGNOSTIC ====================
  if (gradeResult && gradedExamPaper) {
    const filteredResults = gradeResult.results.filter((r) => {
      if (reviewFilter === 'needs_work') return !r.isCorrect;
      if (reviewFilter === 'full_marks') return r.isCorrect;
      return true;
    });
    const missedOrPartialCount = gradeResult.results.filter((r) => !r.isCorrect).length;
    const fullMarksCount = gradeResult.results.length - missedOrPartialCount;

    const scoreToneClass =
      gradeResult.percentage >= 80
        ? 'text-emerald-600 dark:text-emerald-400'
        : gradeResult.percentage >= 60
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-rose-600 dark:text-rose-400';

    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Mock Exam Scorecard"
        className="fixed inset-0 z-50 bg-[#f8fbff] dark:bg-[#070b16] text-[var(--flux-ink-primary)] flex flex-col overflow-hidden"
      >
        {/* Solid Top Bar */}
        <header className="shrink-0 px-4 sm:px-6 py-3.5 bg-[#ffffff] dark:bg-[#0c1222] border-b border-[var(--flux-border)] flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Award className="w-4 h-4 text-[var(--flux-accent)] shrink-0" aria-hidden="true" />
              <h2 className="text-sm sm:text-base font-semibold tracking-tight truncate">
                {gradeResult.examTitle}
              </h2>
            </div>
            <p className="text-xs text-[var(--flux-ink-muted)] mt-0.5 truncate">
              Exam Scorecard · {gradeResult.answeredCount}/{gradeResult.totalQuestions} answered · Time used {formatDurationHuman(gradeResult.timeUsedSeconds)} / {gradeResult.durationMinutes}m
              {gradeResult.autoSubmitted ? ' · Auto-submitted at timeout' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && servingMeta?.provider && servingMeta?.model && (
              <span className="hidden sm:inline-block text-[10px] font-mono text-[var(--flux-ink-muted)] px-2 py-1 rounded-lg bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
                {servingMeta.provider}/{servingMeta.model}
              </span>
            )}
            <button
              type="button"
              onClick={() => onRetakeExam(gradedExamPaper)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border-strong)] bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retake</span>
            </button>
            <button
              type="button"
              onClick={onCloseScorecard}
              aria-label="Close scorecard"
              className="p-2 rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Scrollable Scorecard Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6">
          <div className="max-w-4xl mx-auto space-y-6">
            {/* Hero Score Summary */}
            <section className="rounded-2xl bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border-strong)] p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-[var(--flux-ink-muted)]">
                    Final Marks &amp; Grade
                  </p>
                  <div className="flex items-baseline gap-3 font-mono tabular-nums">
                    <span className={`text-3xl sm:text-4xl font-bold ${scoreToneClass}`}>
                      {gradeResult.earnedMarks} / {gradeResult.totalMarks}
                    </span>
                    <span className="text-lg sm:text-xl font-semibold text-[var(--flux-ink-primary)]">
                      {gradeResult.percentage}%
                    </span>
                    <span className="text-sm font-semibold px-2.5 py-0.5 rounded-lg bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border border-[var(--flux-accent-border)]">
                      Grade {gradeResult.gradeLetter}
                    </span>
                  </div>
                </div>

                {/* Breakdown metrics */}
                <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--flux-ink-secondary)] font-mono tabular-nums">
                  {gradeResult.mcqTotal > 0 && (
                    <div>
                      <span className="text-[var(--flux-ink-muted)] font-sans block text-[11px]">
                        MCQ Section
                      </span>
                      <strong className="text-sm text-[var(--flux-ink-primary)]">
                        {gradeResult.mcqEarned}/{gradeResult.mcqTotal}
                      </strong>
                    </div>
                  )}
                  {gradeResult.writtenTotal > 0 && (
                    <div>
                      <span className="text-[var(--flux-ink-muted)] font-sans block text-[11px]">
                        Written Section
                      </span>
                      <strong className="text-sm text-[var(--flux-ink-primary)]">
                        {gradeResult.writtenEarned}/{gradeResult.writtenTotal}
                      </strong>
                    </div>
                  )}
                  <div>
                    <span className="text-[var(--flux-ink-muted)] font-sans block text-[11px]">
                      Time Taken
                    </span>
                    <strong className="text-sm text-[var(--flux-ink-primary)]">
                      {formatDurationHuman(gradeResult.timeUsedSeconds)}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Overall Mastery Bar */}
              <div className="h-2.5 w-full rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min(100, Math.max(0, gradeResult.percentage))}%`,
                    background:
                      gradeResult.percentage >= 80
                        ? 'linear-gradient(90deg, #10b981, #06b6d4)'
                        : gradeResult.percentage >= 60
                          ? 'linear-gradient(90deg, #f59e0b, #06b6d4)'
                          : 'linear-gradient(90deg, #f43f5e, #f59e0b)',
                  }}
                />
              </div>

              <p className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]">
                {gradeResult.summaryFeedback}
              </p>
            </section>

            {/* Weak Topics Detected Bar + 1-Click Drill in Chat CTA */}
            <section className="rounded-2xl bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border-strong)] p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Target className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-[var(--flux-ink-primary)]">
                      Weak Topics Detected
                    </h3>
                  </div>
                  <p className="text-xs text-[var(--flux-ink-muted)]">
                    {gradeResult.weakTopics.length > 0
                      ? 'Topics below 80% accuracy or with missed rubric points, ordered by priority.'
                      : 'No weak topics flagged — strong performance across every topic tested.'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onDrillWeakTopics(gradedExamPaper, gradeResult)}
                  className="flux-tactile inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 shadow-[0_0_20px_-6px_var(--flux-accent-glow)] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <MessageSquarePlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Drill My Weak Topics in Chat</span>
                </button>
              </div>

              {gradeResult.weakTopics.length > 0 && (
                <div className="space-y-2.5 pt-1">
                  {gradeResult.weakTopics.map((wt) => {
                    const barColor =
                      wt.accuracyPct < 45
                        ? 'bg-rose-500'
                        : wt.accuracyPct < 70
                          ? 'bg-amber-500'
                          : 'bg-cyan-500';
                    const textTone =
                      wt.accuracyPct < 45
                        ? 'text-rose-600 dark:text-rose-400'
                        : wt.accuracyPct < 70
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-cyan-600 dark:text-cyan-400';
                    return (
                      <div key={wt.topic} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[var(--flux-ink-primary)] truncate">
                            {wt.topic}
                            <span className="text-[var(--flux-ink-muted)] font-normal ml-2">
                              Q{wt.questionNumbers.join(', Q')}
                            </span>
                          </span>
                          <span className={`font-mono tabular-nums font-semibold shrink-0 ${textTone}`}>
                            {wt.earnedMarks}/{wt.totalMarks} · {wt.accuracyPct}%
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${barColor}`}
                            style={{ width: `${Math.max(4, wt.accuracyPct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Per-Question Breakdown */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-[var(--flux-ink-primary)]">
                  Question-by-Question Review &amp; Ideal Answers
                </h3>
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border)] text-xs">
                  {(
                    [
                      { id: 'all', label: `All (${gradeResult.results.length})` },
                      { id: 'needs_work', label: `Needs Work (${missedOrPartialCount})` },
                      { id: 'full_marks', label: `Full Marks (${fullMarksCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setReviewFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        reviewFilter === tab.id
                          ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
                          : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                {filteredResults.map((item) => {
                  const isExpanded = Boolean(expandedQuestionIds[item.questionId]);
                  const statusColor = item.isCorrect
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : item.isPartiallyCorrect
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-rose-600 dark:text-rose-400';

                  return (
                    <div
                      key={item.questionId}
                      className="rounded-2xl bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border)] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedQuestionIds((prev) => ({
                            ...prev,
                            [item.questionId]: !prev[item.questionId],
                          }))
                        }
                        aria-expanded={isExpanded}
                        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--flux-surface-muted)]/40 transition-colors cursor-pointer"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          {item.isCorrect ? (
                            <CheckCircle2
                              className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : item.isPartiallyCorrect ? (
                            <AlertTriangle
                              className="w-4 h-4 text-amber-500 shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : (
                            <XCircle
                              className="w-4 h-4 text-rose-500 shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-xs text-[var(--flux-ink-muted)] flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[var(--flux-ink-primary)]">
                                Question {item.number}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{item.kind === 'mcq' ? 'MCQ' : item.kind === 'short' ? 'Short Answer' : 'Long Answer'}</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.topicTag}</span>
                              {item.pageRef && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono">{item.pageRef}</span>
                                </>
                              )}
                            </div>
                            <p className="text-xs sm:text-sm text-[var(--flux-ink-primary)] mt-1 line-clamp-2">
                              {item.question}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className={`text-xs sm:text-sm font-mono tabular-nums font-semibold ${statusColor}`}>
                            {item.earnedMarks}/{item.marks}
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-[var(--flux-ink-muted)]" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[var(--flux-ink-muted)]" />
                          )}
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="px-4 pb-4 pt-3 border-t border-[var(--flux-border)] space-y-4 text-xs sm:text-sm">
                          <div className="space-y-1">
                            <p className="text-[11px] font-semibold text-[var(--flux-ink-muted)]">
                              Question Prompt
                            </p>
                            <div className="text-[var(--flux-ink-primary)]">
                              <MarkdownRenderer content={item.question} />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div className="p-3 rounded-xl bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] space-y-1.5">
                              <p className="text-[11px] font-semibold text-[var(--flux-ink-muted)]">
                                Your Submitted Answer
                              </p>
                              {item.kind === 'mcq' ? (
                                <div className="text-xs sm:text-sm text-[var(--flux-ink-primary)] leading-relaxed">
                                  <MarkdownRenderer content={item.userAnswerDisplay} />
                                </div>
                              ) : (
                                <p className="text-xs sm:text-sm whitespace-pre-wrap text-[var(--flux-ink-primary)] leading-relaxed">
                                  {item.userAnswerDisplay}
                                </p>
                              )}
                            </div>

                            <div className="p-3 rounded-xl bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] space-y-1.5">
                              <p className="text-[11px] font-semibold text-[var(--flux-ink-muted)]">
                                Examiner Feedback &amp; What Was Missed
                              </p>
                              <p className="text-xs sm:text-sm text-[var(--flux-ink-primary)] leading-relaxed">
                                {item.feedback}
                              </p>
                              {item.missedPoints.length > 0 && (
                                <ul className="pt-1 space-y-1 text-xs text-rose-700 dark:text-rose-300 list-disc list-outside pl-6">
                                  {item.missedPoints.map((mp, idx) => (
                                    <li key={idx}>{mp}</li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          </div>

                          <div className="p-3.5 rounded-xl bg-emerald-500/8 border border-emerald-500/25 space-y-1.5">
                            <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                              Ideal Model Answer {item.pageRef ? `· ${item.pageRef}` : ''}
                            </p>
                            <div className="text-xs sm:text-sm text-[var(--flux-ink-primary)]">
                              <MarkdownRenderer content={item.idealAnswer} />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  // ==================== VIEW 2: LIVE DISTRACTION-FREE EXAM RUNNER ====================
  if (!session) return null;

  const { exam, answers, flaggedIds, currentIndex } = session;
  const currentQ = exam.questions[currentIndex] ?? exam.questions[0];
  const flaggedSet = new Set(flaggedIds);

  const answeredCount = exam.questions.filter((q) => isQuestionAnswered(q, answers)).length;
  const flaggedCount = flaggedIds.length;
  const unansweredCount = exam.questions.length - answeredCount;

  const isCriticalTimer = remainingSeconds <= 60;
  const isWarningTimer = !isCriticalTimer && remainingSeconds <= 5 * 60;

  const timerClasses = isCriticalTimer
    ? 'border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300 animate-pulse shadow-[0_0_20px_-4px_rgba(244,63,94,0.65)]'
    : isWarningTimer
      ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300 shadow-[0_0_16px_-6px_rgba(245,158,11,0.5)]'
      : 'border-cyan-500/45 bg-cyan-500/10 text-cyan-800 dark:text-cyan-200';

  const currentAnswer = answers[currentQ.id] ?? {};
  const isCurrentFlagged = flaggedSet.has(currentQ.id);

  function setQuestionIndex(nextIdx: number) {
    onUpdateSession((prev) => ({
      ...prev,
      currentIndex: Math.max(0, Math.min(prev.exam.questions.length - 1, nextIdx)),
    }));
  }

  function toggleFlag(questionId: string) {
    onUpdateSession((prev) => {
      const exists = prev.flaggedIds.includes(questionId);
      return {
        ...prev,
        flaggedIds: exists
          ? prev.flaggedIds.filter((id) => id !== questionId)
          : [...prev.flaggedIds, questionId],
      };
    });
  }

  function selectMcqOption(questionId: string, optionIdx: number) {
    onUpdateSession((prev) => ({
      ...prev,
      answers: {
        ...prev.answers,
        [questionId]: { ...prev.answers[questionId], selectedOption: optionIdx },
      },
    }));
  }

  function updateWrittenAnswer(questionId: string, text: string) {
    onUpdateSession((prev) => ({
      ...prev,
      answers: {
        ...prev.answers,
        [questionId]: { ...prev.answers[questionId], writtenText: text },
      },
    }));
  }

  function clearCurrentAnswer(questionId: string) {
    onUpdateSession((prev) => {
      const nextAnswers = { ...prev.answers };
      delete nextAnswers[questionId];
      return { ...prev, answers: nextAnswers };
    });
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Timed Mock Exam Runner"
      className="fixed inset-0 z-50 bg-[#f8fbff] dark:bg-[#070b16] text-[var(--flux-ink-primary)] flex flex-col overflow-hidden"
    >
      {/* Solid Top Exam Bar */}
      <header className="shrink-0 px-4 sm:px-6 py-3 bg-[#ffffff] dark:bg-[#0c1222] border-b border-[var(--flux-border)] flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm sm:text-base font-semibold tracking-tight truncate">
            {exam.title}
          </h2>
          <p className="text-[11px] text-[var(--flux-ink-muted)] truncate font-mono tabular-nums">
            {exam.totalMarks} Total Marks · {answeredCount}/{exam.questions.length} Answered
            {flaggedCount > 0 ? ` · ${flaggedCount} Flagged` : ''}
          </p>
        </div>

        {/* Live Countdown Timer (Cyan -> Amber <=5m -> Pulsing Red <=1m) */}
        <div
          role="timer"
          aria-live={isCriticalTimer ? 'assertive' : 'off'}
          aria-label={`Time remaining ${formatCountdown(remainingSeconds)}`}
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl border font-mono tabular-nums text-sm sm:text-base font-bold shrink-0 ${timerClasses}`}
        >
          {isCriticalTimer ? (
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
          ) : isWarningTimer ? (
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          ) : (
            <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
          )}
          <span>{formatCountdown(remainingSeconds)}</span>
          {isCriticalTimer && (
            <span className="hidden sm:inline text-[10px] font-sans font-semibold uppercase tracking-wide">
              Under 1m
            </span>
          )}
          {isWarningTimer && (
            <span className="hidden sm:inline text-[10px] font-sans font-semibold">
              5m warning
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={grading}
            onClick={onMinimize}
            title="Save progress and minimize exam (timer stays active)"
            className="px-3 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45"
          >
            Minimize
          </button>
          <button
            type="button"
            disabled={grading}
            onClick={() => setConfirmSubmitOpen(true)}
            className="flux-tactile inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 cursor-pointer whitespace-nowrap disabled:opacity-45"
          >
            {grading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{grading ? 'Grading…' : 'Submit Exam'}</span>
          </button>
        </div>
      </header>

      {/* Grading Error Banner (if previous submit attempt failed) */}
      {gradingError && (
        <div
          role="alert"
          className="shrink-0 px-4 sm:px-6 py-2.5 bg-rose-50 dark:bg-[#220a14] border-b border-rose-500/40 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" aria-hidden="true" />
            <span>{gradingError}</span>
          </div>
          <button
            type="button"
            disabled={grading}
            onClick={() => onSubmitExam(remainingSeconds <= 0)}
            className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer shrink-0"
          >
            Retry Grading
          </button>
        </div>
      )}

      {/* Main Split Body: Question Navigator + Distraction-Free Stage */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Question Navigation Rail (Top horizontal on mobile/tablet, Left rail on desktop) */}
        <aside
          aria-label="Question navigator"
          className="shrink-0 lg:w-64 xl:w-72 bg-[#ffffff] dark:bg-[#0b1020] border-b lg:border-b-0 lg:border-r border-[var(--flux-border)] p-3.5 lg:p-4 flex flex-col gap-3 lg:overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[var(--flux-ink-primary)]">
              Question Palette
            </span>
            <span className="font-mono tabular-nums text-[11px] text-[var(--flux-ink-muted)]">
              {answeredCount}/{exam.questions.length} done
            </span>
          </div>

          {/* Interactive Question Navigation Pills */}
          <div className="flex lg:grid lg:grid-cols-4 gap-1.5 overflow-x-auto lg:overflow-x-visible pb-1 lg:pb-0">
            {exam.questions.map((q, idx) => {
              const answered = isQuestionAnswered(q, answers);
              const flagged = flaggedSet.has(q.id);
              const isCurrent = idx === currentIndex;

              let pillStyle =
                'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/70 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]';
              if (flagged) {
                pillStyle =
                  'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300';
              } else if (answered) {
                pillStyle =
                  'border-emerald-500/55 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300';
              }
              if (isCurrent) {
                pillStyle +=
                  ' ring-2 ring-cyan-400 border-cyan-400 shadow-[0_0_12px_-2px_rgba(0,240,255,0.55)]';
              }

              const stateText = flagged
                ? 'Flagged'
                : answered
                  ? 'Answered'
                  : 'Unanswered';

              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setQuestionIndex(idx)}
                  title={`Question ${q.number} (${q.marks}m) · ${stateText}`}
                  aria-label={`Question ${q.number}, ${stateText}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`relative h-9 min-w-[2.5rem] px-2 whitespace-nowrap rounded-xl border font-mono tabular-nums text-xs font-semibold flex items-center justify-center gap-0.5 transition-all cursor-pointer shrink-0 ${pillStyle}`}
                >
                  <span>{q.number}</span>
                  {flagged ? (
                    <Flag className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                  ) : answered ? (
                    <Check className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Legend (clean unboxed text with icons — no cue-only colors) */}
          <div className="hidden lg:flex flex-col gap-1.5 pt-2 border-t border-[var(--flux-border)] text-[11px] text-[var(--flux-ink-muted)]">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <Check className="w-3 h-3" aria-hidden="true" />
                Answered
              </span>
              <span className="font-mono tabular-nums">{answeredCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                <Flag className="w-3 h-3" aria-hidden="true" />
                Flagged for review
              </span>
              <span className="font-mono tabular-nums">{flaggedCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                Unanswered
              </span>
              <span className="font-mono tabular-nums">{unansweredCount}</span>
            </div>
          </div>

          {/* Exam Instructions Note */}
          <div className="hidden lg:block pt-2 border-t border-[var(--flux-border)] text-[11px] text-[var(--flux-ink-muted)] leading-relaxed">
            <p className="font-medium text-[var(--flux-ink-secondary)] mb-1">
              Exam Instructions
            </p>
            <p>{exam.instructions}</p>
          </div>
        </aside>

        {/* Active Question Stage */}
        <main className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-3xl mx-auto space-y-5">
            {/* Clean Unboxed Metadata Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--flux-ink-muted)]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-[var(--flux-ink-primary)] font-mono tabular-nums">
                  Question {currentQ.number} of {exam.questions.length}
                </span>
                <span aria-hidden="true">·</span>
                <span>{currentQ.section}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums font-semibold text-[var(--flux-accent-ink)]">
                  {currentQ.marks} {currentQ.marks === 1 ? 'Mark' : 'Marks'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{currentQ.topicTag}</span>
                {currentQ.pageRef && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{currentQ.pageRef}</span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => toggleFlag(currentQ.id)}
                aria-pressed={isCurrentFlagged}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  isCurrentFlagged
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
                }`}
              >
                <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isCurrentFlagged ? 'Flagged' : 'Flag'}</span>
              </button>
            </div>

            {/* Question Card */}
            <div className="rounded-2xl bg-[#ffffff] dark:bg-[#0e1528] border border-[var(--flux-border-strong)] p-5 sm:p-6 space-y-5">
              <div className="text-sm sm:text-base leading-relaxed text-[var(--flux-ink-primary)]">
                <MarkdownRenderer content={currentQ.question} />
              </div>

              {/* MCQ Options */}
              {currentQ.kind === 'mcq' && currentQ.options && (
                <div className="space-y-2.5 pt-1" role="radiogroup" aria-label={`Options for Question ${currentQ.number}`}>
                  {currentQ.options.map((opt, optIdx) => {
                    const selected = currentAnswer.selectedOption === optIdx;
                    return (
                      <button
                        key={optIdx}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => selectMcqOption(currentQ.id, optIdx)}
                        className={`w-full p-3.5 rounded-xl border text-left flex items-start gap-3 transition-all cursor-pointer ${
                          selected
                            ? 'border-cyan-500 bg-cyan-500/12 text-[var(--flux-ink-primary)] shadow-[0_0_16px_-6px_rgba(0,240,255,0.5)]'
                            : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)] hover:bg-[var(--flux-surface-muted)]'
                        }`}
                      >
                        <span
                          className={`min-w-[2rem] h-7 px-2 whitespace-nowrap tabular-nums rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 border ${
                            selected
                              ? 'bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] border-transparent'
                              : 'bg-[var(--flux-surface)] text-[var(--flux-ink-secondary)] border-[var(--flux-border)]'
                          }`}
                        >
                          {OPTION_LETTERS[optIdx]}
                        </span>
                        <div className="text-xs sm:text-sm leading-relaxed flex-1 min-w-0">
                          <MarkdownRenderer content={opt} />
                        </div>
                      </button>
                    );
                  })}
                  <p className="text-[11px] text-[var(--flux-ink-muted)] pt-1">
                    Tip: Press keys 1–4 to pick an option quickly, or Alt + ← / → to switch questions.
                  </p>
                </div>
              )}

              {/* Written Short / Long Answer Sheet */}
              {currentQ.kind !== 'mcq' && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <label
                      htmlFor={`mock-written-${currentQ.id}`}
                      className="font-medium text-[var(--flux-ink-secondary)]"
                    >
                      Your Written Answer ({currentQ.kind === 'long' ? 'Long / Derivation' : 'Short Answer'})
                    </label>
                    <span className="font-mono tabular-nums text-[11px] text-[var(--flux-ink-muted)]">
                      {countWords(currentAnswer.writtenText ?? '')} words · Auto-saved locally
                    </span>
                  </div>
                  <textarea
                    id={`mock-written-${currentQ.id}`}
                    rows={currentQ.kind === 'long' ? 11 : 6}
                    value={currentAnswer.writtenText ?? ''}
                    onChange={(e) => updateWrittenAnswer(currentQ.id, e.target.value)}
                    placeholder={
                      currentQ.kind === 'long'
                        ? 'Write your complete step-by-step derivation, key definitions, complexity/formulas, and final conclusion...'
                        : 'Write a concise, exam-ready answer covering the core definition, formula, or reasoning...'
                    }
                    className="w-full rounded-xl p-3.5 text-sm leading-relaxed bg-[#f8fbff] dark:bg-[#080d1a] border border-[var(--flux-border-strong)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-cyan-400 resize-y font-sans"
                  />
                </div>
              )}
            </div>

            {/* Bottom Navigation Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                disabled={currentIndex === 0}
                onClick={() => setQuestionIndex(currentIndex - 1)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[#ffffff] dark:bg-[#0e1528] text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                <span>Previous</span>
              </button>

              <div className="flex items-center gap-2">
                {isQuestionAnswered(currentQ, answers) && (
                  <button
                    type="button"
                    onClick={() => clearCurrentAnswer(currentQ.id)}
                    className="px-3 py-2 rounded-xl text-xs font-medium text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                  >
                    Clear Answer
                  </button>
                )}

                {currentIndex < exam.questions.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setQuestionIndex(currentIndex + 1)}
                    className="flux-tactile inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 cursor-pointer"
                  >
                    <span>Next Question</span>
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={grading}
                    onClick={() => setConfirmSubmitOpen(true)}
                    className="flux-tactile inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 cursor-pointer disabled:opacity-45"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Review &amp; Submit</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* 100% Solid/Opaque Submit Confirmation Overlay */}
      {confirmSubmitOpen && !grading && (
        <div className="fixed inset-0 z-[60] bg-slate-950/75 flex items-center justify-center p-4">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Confirm Exam Submission"
            className="w-full max-w-md rounded-2xl flux-popover-solid border border-[var(--flux-border-strong)] p-5 shadow-2xl space-y-4"
          >
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-[var(--flux-ink-primary)]">
                Submit Mock Exam for Grading?
              </h3>
              <p className="text-xs text-[var(--flux-ink-muted)] leading-relaxed">
                MCQs are graded immediately and written answers are evaluated against each question&apos;s marks and rubric criteria.
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center font-mono tabular-nums">
              <div className="p-2.5 rounded-xl bg-emerald-500/12 border border-emerald-500/30">
                <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
                  {answeredCount}
                </div>
                <div className="text-[10px] font-sans text-[var(--flux-ink-muted)]">Answered</div>
              </div>
              <div className="p-2.5 rounded-xl bg-amber-500/12 border border-amber-500/30">
                <div className="text-lg font-bold text-amber-700 dark:text-amber-300">
                  {flaggedCount}
                </div>
                <div className="text-[10px] font-sans text-[var(--flux-ink-muted)]">Flagged</div>
              </div>
              <div className="p-2.5 rounded-xl bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
                <div className="text-lg font-bold text-[var(--flux-ink-primary)]">
                  {unansweredCount}
                </div>
                <div className="text-[10px] font-sans text-[var(--flux-ink-muted)]">Unanswered</div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] hover:opacity-90 cursor-pointer"
              >
                Keep Working
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmSubmitOpen(false);
                  onSubmitExam(false);
                }}
                className="flux-tactile inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Submit &amp; Grade Now</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 100% Solid/Opaque Grading In-Progress Overlay */}
      {grading && (
        <div className="fixed inset-0 z-[60] bg-slate-950/75 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl flux-popover-solid border border-[var(--flux-border-strong)] p-6 text-center space-y-3 shadow-2xl">
            <Loader2
              className="w-8 h-8 animate-spin mx-auto text-[var(--flux-accent)]"
              aria-hidden="true"
            />
            <h3 className="text-sm font-semibold text-[var(--flux-ink-primary)]">
              {remainingSeconds <= 0
                ? "Time's Up — Auto-Submitting & Grading…"
                : 'Grading Your Mock Exam…'}
            </h3>
            <p className="text-xs text-[var(--flux-ink-muted)] leading-relaxed">
              Checking MCQs, evaluating written steps against rubric criteria, and diagnosing weak topics.
            </p>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}
