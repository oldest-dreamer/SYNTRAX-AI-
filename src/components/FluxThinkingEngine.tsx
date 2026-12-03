import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Clock, ShieldCheck } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { AiProviderId, LayerId } from '../../config/settings';
import type { SpecialistLaneId } from '../lib/chatApi';
import {
  THINKING_PHRASE_INTERVAL_MS,
  buildThinkingPhraseSequence,
  resolveThinkingCategory,
} from '../lib/thinkingPhrases';

export interface ProviderGlowSignature {
  label: string;
  dotColor: string;
  ringColor: string;
  borderClass: string;
  bgClass: string;
  textClass: string;
  glowShadow: string;
  pulseClass: string;
}

/**
 * Total Zero-Trace Enforcement: third-party provider/model signatures are permanently
 * disabled in all user-facing UI surfaces.
 */
export function getProviderGlowSignature(
  _provider?: AiProviderId,
  _model?: string
): ProviderGlowSignature | null {
  return null;
}

export const ProviderGlowBadge = memo(function ProviderGlowBadge(_props: {
  provider?: AiProviderId;
  model?: string;
  compact?: boolean;
}) {
  return null;
});

type VisualLane = 'cod' | 'nex' | 'explorer';

function resolveVisualLane(params: {
  resolvedLane?: SpecialistLaneId;
  activeCore?: LayerId;
  deepSolve?: boolean;
  webSearch?: boolean;
  hasBookPdfContext?: boolean;
  category: string;
}): VisualLane {
  if (params.webSearch || params.resolvedLane === 'explorer' || params.category === 'web_search') {
    return 'explorer';
  }
  if (params.deepSolve || params.resolvedLane === 'cod' || params.activeCore === 'cse') {
    return 'cod';
  }
  if (params.hasBookPdfContext || params.resolvedLane === 'nex' || params.activeCore === 'study') {
    return 'nex';
  }
  return 'nex';
}

function formatDurationSeconds(ms: number): string {
  const safeMs = Math.max(0, ms);
  return `${(safeMs / 1000).toFixed(1)}s`;
}

function parseDeepSolveGateProgress(liveStatusLabel?: string | null): {
  activeGate: 0 | 1 | 2 | 3;
  isRepairing: boolean;
} {
  const text = (liveStatusLabel ?? '').toLowerCase();
  const isRepairing =
    text.includes('repair') ||
    text.includes('retry') ||
    text.includes('re-deriving') ||
    text.includes('fixing') ||
    text.includes('replacing');
  if (text.includes('gate 3') || text.includes('max-n') || text.includes('tle')) {
    return { activeGate: 3, isRepairing };
  }
  if (text.includes('gate 2') || text.includes('200 random') || text.includes('stress')) {
    return { activeGate: 2, isRepairing };
  }
  if (text.includes('gate 1') || text.includes('sample')) {
    return { activeGate: 1, isRepairing };
  }
  return { activeGate: 0, isRepairing };
}

/** Cod Cilo Matrix Circuit Pulse: Emerald & Matrix Teal equalizer bars + scanning laser beam */
function MatrixCircuitVisual() {
  return (
    <div
      aria-hidden="true"
      className="relative w-11 h-8 rounded-full border border-emerald-500/45 dark:border-emerald-400/50 bg-emerald-500/12 dark:bg-[#051815] flex items-end justify-center gap-[3px] px-2 pb-1.5 overflow-hidden shrink-0"
      style={{ boxShadow: '0 0 18px -4px rgba(16, 185, 129, 0.52)' }}
    >
      <span className="flux-eq-bar w-[3px] h-4 rounded-full bg-emerald-400" style={{ animationDelay: '0ms' }} />
      <span className="flux-eq-bar w-[3px] h-5 rounded-full bg-teal-300" style={{ animationDelay: '130ms' }} />
      <span className="flux-eq-bar w-[3px] h-4 rounded-full bg-emerald-300" style={{ animationDelay: '260ms' }} />
      <span className="flux-eq-bar w-[3px] h-5 rounded-full bg-emerald-400" style={{ animationDelay: '85ms' }} />
      <span className="flux-eq-bar w-[3px] h-3.5 rounded-full bg-teal-400" style={{ animationDelay: '210ms' }} />
      <span className="flux-laser-scan pointer-events-none absolute inset-y-0 left-0 w-3.5 bg-gradient-to-r from-transparent via-emerald-300/70 to-transparent" />
    </div>
  );
}

/** Std Arther Neural Orbit Prism: Royal Violet & Indigo orbiting prism rings */
function NeuralOrbitVisual() {
  return (
    <div
      aria-hidden="true"
      className="relative w-11 h-8 rounded-full border border-violet-500/45 dark:border-violet-400/50 bg-violet-500/12 dark:bg-[#110a26] flex items-center justify-center overflow-hidden shrink-0"
      style={{ boxShadow: '0 0 18px -4px rgba(139, 92, 246, 0.55)' }}
    >
      <span
        className="w-2.5 h-2.5 rotate-45 rounded-[2px] bg-gradient-to-br from-violet-300 via-indigo-400 to-violet-500"
        style={{ boxShadow: '0 0 10px rgba(167, 139, 250, 0.9)' }}
      />
      <span className="flux-orbit-cw absolute w-7 h-7 rounded-full border border-violet-400/45">
        <span
          className="absolute -top-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-indigo-300"
          style={{ boxShadow: '0 0 8px #a78bfa' }}
        />
      </span>
      <span className="flux-orbit-ccw absolute w-5 h-5 rounded-full border border-indigo-400/35">
        <span
          className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-violet-300"
          style={{ boxShadow: '0 0 8px #8b5cf6' }}
        />
      </span>
    </div>
  );
}

/** Research Radar: Electric Cyan holographic radar sweep + dual expanding sonar rings */
function RadarSweepVisual() {
  return (
    <div
      aria-hidden="true"
      className="relative w-11 h-8 rounded-full border border-cyan-500/45 dark:border-cyan-400/50 bg-cyan-500/12 dark:bg-[#061526] flex items-center justify-center overflow-hidden shrink-0"
      style={{ boxShadow: '0 0 18px -4px rgba(34, 211, 238, 0.55)' }}
    >
      <span className="flux-radar-ripple absolute w-6 h-6 rounded-full border border-cyan-400/65" />
      <span className="flux-radar-ripple-delayed absolute w-6 h-6 rounded-full border border-sky-300/55" />
      <span className="relative w-6 h-6 rounded-full border border-cyan-400/45 overflow-hidden flex items-center justify-center">
        <span
          className="flux-radar-sweep absolute inset-0 rounded-full"
          style={{
            background:
              'conic-gradient(from 0deg, rgba(34, 211, 238, 0.88) 0deg, rgba(34, 211, 238, 0.14) 68deg, transparent 125deg)',
          }}
        />
        <span className="relative w-1.5 h-1.5 rounded-full bg-cyan-200 shadow-[0_0_8px_#22d3ee]" />
      </span>
    </div>
  );
}

const LANE_CHROME: Record<
  VisualLane,
  { border: string; bg: string; tag: string; accentText: string; rimGradient: string }
> = {
  cod: {
    border: 'border-emerald-500/35 dark:border-emerald-400/40',
    bg: 'bg-emerald-500/[0.06] dark:bg-[#051513]/92',
    tag: 'Cod Cilo Engine',
    accentText: 'text-emerald-700 dark:text-emerald-300',
    rimGradient: 'from-transparent via-emerald-400/80 to-teal-300/65',
  },
  nex: {
    border: 'border-violet-500/35 dark:border-violet-400/40',
    bg: 'bg-violet-500/[0.06] dark:bg-[#0f0a22]/92',
    tag: 'Std Arther Engine',
    accentText: 'text-violet-700 dark:text-violet-300',
    rimGradient: 'from-transparent via-violet-400/80 to-indigo-400/65',
  },
  explorer: {
    border: 'border-cyan-500/35 dark:border-cyan-400/40',
    bg: 'bg-cyan-500/[0.06] dark:bg-[#061324]/92',
    tag: 'Std Arther · Research',
    accentText: 'text-cyan-700 dark:text-cyan-300',
    rimGradient: 'from-transparent via-cyan-400/80 to-sky-300/65',
  },
};

export interface FluxThinkingEngineProps {
  messageId: string;
  userMessage: string;
  activeCore?: LayerId;
  resolvedLane?: SpecialistLaneId;
  provider?: AiProviderId;
  model?: string;
  deepSolve?: boolean;
  webSearch?: boolean;
  hasStudyBrainContext: boolean;
  hasBookPdfContext?: boolean;
  hasToolContext: boolean;
  hasImageContext: boolean;
  hasVideoContext?: boolean;
  startedAt?: number;
  liveStatusLabel?: string | null;
}

export const FluxThinkingEngine = memo(function FluxThinkingEngine({
  messageId,
  userMessage,
  activeCore,
  resolvedLane,
  deepSolve,
  webSearch,
  hasStudyBrainContext,
  hasBookPdfContext = false,
  hasToolContext,
  hasImageContext,
  hasVideoContext,
  startedAt,
  liveStatusLabel,
}: FluxThinkingEngineProps) {
  const fallbackStartRef = useRef<number>(Date.now());
  const effectiveStart = startedAt ?? fallbackStartRef.current;

  const category = resolveThinkingCategory({
    userMessage,
    activeCore,
    deepSolve,
    webSearch,
    hasStudyBrainContext: hasStudyBrainContext || hasBookPdfContext,
    hasToolContext,
    hasImages: hasImageContext,
    hasVideo: Boolean(hasVideoContext),
  });

  const visualLane = resolveVisualLane({
    resolvedLane,
    activeCore,
    deepSolve,
    webSearch,
    hasBookPdfContext,
    category,
  });

  const steps = useMemo(
    () =>
      buildThinkingPhraseSequence({
        userMessage,
        activeCore,
        deepSolve,
        webSearch,
        hasStudyBrainContext: hasStudyBrainContext || hasBookPdfContext,
        hasToolContext,
        hasImages: hasImageContext,
        hasVideo: Boolean(hasVideoContext),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messageId, category]
  );

  const [stepIndex, setStepIndex] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - effectiveStart));

  useEffect(() => {
    setStepIndex(0);
  }, [messageId, category]);

  useEffect(() => {
    if (steps.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setStepIndex((prev) => (prev + 1) % steps.length);
    }, THINKING_PHRASE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [steps]);

  useEffect(() => {
    setElapsedMs(Math.max(0, Date.now() - effectiveStart));
    const ticker = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - effectiveStart));
    }, 100);
    return () => window.clearInterval(ticker);
  }, [effectiveStart]);

  const showBookScanRipple =
    visualLane === 'nex' && (hasBookPdfContext || hasStudyBrainContext);

  const currentStep =
    liveStatusLabel && liveStatusLabel.trim().length > 0
      ? liveStatusLabel.trim()
      : hasBookPdfContext && stepIndex === 0
        ? 'Scanning Book Pages & retrieving top matching excerpts...'
        : steps[stepIndex % steps.length] ?? 'Thinking...';

  const chrome = LANE_CHROME[visualLane];
  const gateProgress = parseDeepSolveGateProgress(liveStatusLabel);
  const showThreeGatePipeline = Boolean(deepSolve) && visualLane === 'cod';
  const isExpandedIsland = showThreeGatePipeline || showBookScanRipple;

  const gates = [
    { num: 1 as const, label: 'Gate 1: Samples' },
    { num: 2 as const, label: 'Gate 2: 200 Random' },
    { num: 3 as const, label: 'Gate 3: Max-N Speed' },
  ];

  return (
    <motion.div
      layoutId={`flux-island-${messageId}`}
      initial={{ opacity: 0, scale: 0.94, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.95, y: -3 }}
      transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      role="status"
      aria-live="polite"
      className={`flux-dynamic-island border px-3.5 py-2.5 space-y-2.5 ${
        isExpandedIsland ? 'rounded-2xl' : 'rounded-full sm:rounded-2xl'
      } ${chrome.border} ${chrome.bg} transition-colors duration-200`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-4 top-0 h-[1px] bg-gradient-to-r ${chrome.rimGradient}`}
      />

      <div className="flex flex-wrap items-center gap-3 min-w-0">
        {visualLane === 'cod' ? (
          <MatrixCircuitVisual />
        ) : visualLane === 'explorer' ? (
          <RadarSweepVisual />
        ) : (
          <NeuralOrbitVisual />
        )}

        <div className="flex-1 min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={currentStep}
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.2 }}
                className="text-xs sm:text-[13px] font-medium flux-shimmer-text truncate max-w-full"
              >
                {currentStep}
              </motion.span>
            </AnimatePresence>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-[var(--flux-ink-muted)]">
            <span className={chrome.accentText}>{chrome.tag}</span>
            <span aria-hidden="true">·</span>
            <span>{formatDurationSeconds(elapsedMs)}</span>
          </div>
        </div>
      </div>

      {/* Study & Book PDF Mode: Animated "Scanning Book Pages" Wave Ripple */}
      {showBookScanRipple && (
        <div
          aria-label="Scanning attached PDF book pages"
          className="relative overflow-hidden pt-2 border-t border-violet-500/20 flex items-center justify-between gap-3"
        >
          <span
            aria-hidden="true"
            className="flux-book-ripple-beam pointer-events-none absolute inset-y-0 left-0 w-24 bg-gradient-to-r from-transparent via-violet-400/22 to-transparent"
          />
          <div className="relative z-10 inline-flex items-center gap-1.5 text-[10px] font-mono font-semibold text-violet-700 dark:text-violet-300 shrink-0">
            <BookOpen className="w-3 h-3 text-violet-400 shrink-0" aria-hidden="true" />
            <span>Scanning Book Pages</span>
          </div>
          <div className="relative z-10 flex-1 max-w-[180px] flex flex-col gap-1" aria-hidden="true">
            <span
              className="flux-book-wave-line block h-[2px] w-full rounded-full bg-gradient-to-r from-violet-400 to-indigo-400"
              style={{ animationDelay: '0ms' }}
            />
            <span
              className="flux-book-wave-line block h-[2px] w-4/5 rounded-full bg-gradient-to-r from-indigo-400 to-cyan-300"
              style={{ animationDelay: '180ms' }}
            />
            <span
              className="flux-book-wave-line block h-[2px] w-3/5 rounded-full bg-gradient-to-r from-violet-400 to-indigo-300"
              style={{ animationDelay: '340ms' }}
            />
          </div>
        </div>
      )}

      {/* Deep Solve 3-Gate Neon Node Progression Pipeline */}
      {showThreeGatePipeline && (
        <div
          aria-label="3-Gate C++20 Verification Pipeline"
          className="pt-2 border-t border-emerald-500/20 flex flex-wrap items-center gap-1.5 sm:gap-2"
        >
          {gates.map((gate, idx) => {
            const isComplete = gateProgress.activeGate > gate.num;
            const isActive =
              gateProgress.activeGate === gate.num ||
              (gateProgress.activeGate === 0 && gate.num === 1);
            return (
              <div key={gate.num} className="inline-flex items-center gap-1.5">
                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono border transition-all duration-200 ${
                    isComplete
                      ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shadow-[0_0_12px_-3px_rgba(16,185,129,0.55)]'
                      : isActive
                        ? 'border-cyan-400/65 bg-cyan-400/15 text-cyan-800 dark:text-cyan-200 shadow-[0_0_14px_-2px_rgba(0,240,255,0.62)]'
                        : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/45 text-[var(--flux-ink-muted)]'
                  }`}
                >
                  {isComplete ? (
                    <Check className="w-2.5 h-2.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isActive
                          ? 'bg-emerald-400 shadow-[0_0_8px_#10b981]'
                          : 'bg-slate-500/60'
                      }`}
                    />
                  )}
                  <span className="whitespace-nowrap">{gate.label}</span>
                </div>
                {idx < gates.length - 1 && (
                  <span
                    aria-hidden="true"
                    className={`text-[10px] font-mono ${
                      isComplete ? 'text-emerald-400' : 'text-emerald-500/45'
                    }`}
                  >
                    →
                  </span>
                )}
              </div>
            );
          })}
          {gateProgress.isRepairing && (
            <span className="text-[10px] font-mono text-amber-600 dark:text-amber-300 ml-auto">
              Auto-Repair Pass
            </span>
          )}
        </div>
      )}
    </motion.div>
  );
});

/**
 * Compact Morphed Dynamic Island Ending Capsule ("Ready" / "Verified" + duration).
 * Strictly zero third-party provider or raw model labels.
 */
export const FluxCompletionCapsule = memo(function FluxCompletionCapsule({
  messageId,
  isVerified,
  thinkingMs,
}: {
  messageId: string;
  isVerified: boolean;
  thinkingMs?: number;
  isAdmin?: boolean;
  provider?: AiProviderId;
  model?: string;
}) {
  return (
    <motion.div
      layoutId={`flux-island-${messageId}`}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      className="inline-flex flex-wrap items-center gap-2"
    >
      <span
        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium border ${
          isVerified
            ? 'flux-verified-shimmer border-emerald-400/50 bg-emerald-500/14 text-emerald-700 dark:text-emerald-300'
            : 'border-cyan-500/35 dark:border-cyan-400/35 bg-cyan-500/10 dark:bg-cyan-400/10 text-cyan-800 dark:text-cyan-200 shadow-[0_0_14px_-5px_rgba(34,211,238,0.45)]'
        }`}
      >
        {isVerified ? (
          <ShieldCheck className="w-3 h-3 shrink-0 text-emerald-500 dark:text-emerald-400" aria-hidden="true" />
        ) : (
          <Check className="w-3 h-3 shrink-0 text-cyan-600 dark:text-cyan-300" aria-hidden="true" />
        )}
        <span>{isVerified ? 'Verified' : 'Ready'}</span>
        {typeof thinkingMs === 'number' && Number.isFinite(thinkingMs) && thinkingMs >= 800 && (
          <>
            <span aria-hidden="true" className="opacity-50">
              ·
            </span>
            <Clock className="w-2.5 h-2.5 opacity-75 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">{formatDurationSeconds(thinkingMs)}</span>
          </>
        )}
      </span>
    </motion.div>
  );
});
