import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Compass,
  Pause,
  Play,
  RotateCcw,
  Timer,
  Wind,
} from 'lucide-react';

type WellnessToolMode = 'breathing' | 'grounding' | 'pomodoro';
type BreathingPresetId = 'box' | 'calm_478';
type PomodoroPresetId = '25_5' | '50_10';
type PomodoroPhase = 'focus' | 'break';

interface BreathingStep {
  label: 'Inhale' | 'Hold' | 'Exhale';
  guidance: string;
  seconds: number;
  scale: number;
}

const BREATHING_PRESETS: Record<
  BreathingPresetId,
  {
    name: string;
    cadence: string;
    description: string;
    steps: readonly BreathingStep[];
  }
> = {
  box: {
    name: 'Box Breathing',
    cadence: '4-4-4-4',
    description: 'Steadies heart rate and sharpens focus before exams or tough problem sets.',
    steps: [
      { label: 'Inhale', guidance: 'Breathe in gently through your nose', seconds: 4, scale: 1.0 },
      { label: 'Hold', guidance: 'Hold softly without tensing shoulders', seconds: 4, scale: 1.0 },
      { label: 'Exhale', guidance: 'Release slowly through your mouth', seconds: 4, scale: 0.62 },
      { label: 'Hold', guidance: 'Rest briefly before the next breath', seconds: 4, scale: 0.62 },
    ],
  },
  calm_478: {
    name: '4-7-8 Calm',
    cadence: '4-7-8',
    description: 'Longer exhale activates your calming response during anxiety or late-night stress.',
    steps: [
      { label: 'Inhale', guidance: 'Inhale quietly through your nose', seconds: 4, scale: 1.0 },
      { label: 'Hold', guidance: 'Keep the breath steady and relaxed', seconds: 7, scale: 1.0 },
      { label: 'Exhale', guidance: 'Exhale completely at an unhurried pace', seconds: 8, scale: 0.62 },
    ],
  },
};

interface GroundingStep {
  count: number;
  sense: string;
  prompt: string;
  examples: string;
}

const GROUNDING_STEPS: readonly GroundingStep[] = [
  {
    count: 5,
    sense: 'Things you can see',
    prompt: 'Look around slowly and name 5 neutral details in the room.',
    examples: 'A lamp edge, notebook spine, shadow on the wall, pen cap, window frame',
  },
  {
    count: 4,
    sense: 'Things you can feel',
    prompt: 'Notice 4 physical sensations anchoring you right now.',
    examples: 'Feet flat on the floor, chair against your back, desk surface, sleeve fabric',
  },
  {
    count: 3,
    sense: 'Things you can hear',
    prompt: 'Listen past your thoughts and identify 3 distinct sounds.',
    examples: 'Ceiling fan hum, distant street noise, your own steady breathing',
  },
  {
    count: 2,
    sense: 'Things you can smell',
    prompt: 'Notice 2 subtle scents in the air around you.',
    examples: 'Paper, tea or coffee, soap, cool air from a window',
  },
  {
    count: 1,
    sense: 'Thing you can taste',
    prompt: 'Notice 1 taste or take a slow sip of water.',
    examples: 'Cool water, mint, or simply resting your jaw and tongue',
  },
];

const POMODORO_PRESETS: Record<
  PomodoroPresetId,
  { label: string; focusMinutes: number; breakMinutes: number }
> = {
  '25_5': { label: '25 / 5', focusMinutes: 25, breakMinutes: 5 },
  '50_10': { label: '50 / 10', focusMinutes: 50, breakMinutes: 10 },
};

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface BreathingState {
  stepIndex: number;
  secondsLeft: number;
  cycles: number;
}

function GuidedBreathingTool() {
  const [presetId, setPresetId] = useState<BreathingPresetId>('box');
  const [running, setRunning] = useState(false);
  const [state, setState] = useState<BreathingState>({
    stepIndex: 0,
    secondsLeft: BREATHING_PRESETS.box.steps[0].seconds,
    cycles: 0,
  });

  const preset = BREATHING_PRESETS[presetId];
  const currentStep = preset.steps[state.stepIndex] ?? preset.steps[0];

  function handleSelectPreset(nextPreset: BreathingPresetId) {
    setRunning(false);
    setPresetId(nextPreset);
    setState({
      stepIndex: 0,
      secondsLeft: BREATHING_PRESETS[nextPreset].steps[0].seconds,
      cycles: 0,
    });
  }

  function handleReset() {
    setRunning(false);
    setState({
      stepIndex: 0,
      secondsLeft: preset.steps[0].seconds,
      cycles: 0,
    });
  }

  useEffect(() => {
    if (!running) {
      return;
    }

    const timer = window.setInterval(() => {
      setState((prev) => {
        if (prev.secondsLeft > 1) {
          return { ...prev, secondsLeft: prev.secondsLeft - 1 };
        }
        const nextIdx = (prev.stepIndex + 1) % preset.steps.length;
        return {
          stepIndex: nextIdx,
          secondsLeft: preset.steps[nextIdx].seconds,
          cycles: nextIdx === 0 ? prev.cycles + 1 : prev.cycles,
        };
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [running, preset]);

  const targetScale = running ? currentStep.scale : 0.74;
  const ringTransitionSeconds = running ? Math.min(currentStep.seconds, 1.1) : 0.35;

  return (
    <div className="space-y-4">
      {/* Preset Toggle */}
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
        {(Object.keys(BREATHING_PRESETS) as BreathingPresetId[]).map((id) => {
          const item = BREATHING_PRESETS[id];
          const active = presetId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleSelectPreset(id)}
              className={`px-2.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap flux-focus-ring cursor-pointer ${
                active
                  ? 'bg-teal-600 text-white shadow-xs dark:bg-teal-500/25 dark:text-teal-100 dark:border dark:border-teal-400/35'
                  : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
              }`}
            >
              {item.name} ({item.cadence})
            </button>
          );
        })}
      </div>

      <p className="text-xs leading-relaxed text-[var(--flux-ink-secondary)]">
        {preset.description}
      </p>

      {/* Breathing Visual Ring */}
      <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-solid)]/60 px-4 py-6 flex flex-col items-center gap-4">
        <div className="relative w-40 h-40 flex items-center justify-center">
          {/* Outer Reference Track */}
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full border border-teal-500/25 dark:border-teal-400/20"
          />

          {/* Smooth Expanding / Contracting Ring (compositor-only transform & opacity) */}
          <div
            aria-hidden="true"
            className="w-36 h-36 rounded-full border-2 border-teal-600/70 dark:border-teal-400/75 bg-teal-500/12 dark:bg-teal-400/12 will-change-transform motion-reduce:transition-none"
            style={{
              transform: `scale(${targetScale})`,
              transition: `transform ${ringTransitionSeconds}s cubic-bezier(0.22, 1, 0.36, 1)`,
            }}
          />

          {/* Center Phase Label + Tabular Countdown */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none select-none">
            <span className="text-sm font-semibold text-teal-800 dark:text-teal-200">
              {running ? currentStep.label : 'Ready'}
            </span>
            <span className="text-2xl font-mono font-semibold tabular-nums text-[var(--flux-ink-primary)] mt-0.5">
              {state.secondsLeft}s
            </span>
          </div>
        </div>

        <div className="text-center space-y-1">
          <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
            {running ? currentStep.guidance : 'Press Start and follow the gentle ring rhythm.'}
          </p>
          <p className="text-xs text-[var(--flux-ink-muted)] tabular-nums">
            {preset.cadence} cadence · {state.cycles}{' '}
            {state.cycles === 1 ? 'cycle' : 'cycles'} completed
          </p>
        </div>

        {/* Phase Sequence Indicator */}
        <div className="w-full grid grid-cols-4 gap-1.5 pt-1">
          {preset.steps.map((step, idx) => {
            const isActive = running && idx === state.stepIndex;
            return (
              <div
                key={`${presetId}-${idx}-${step.label}`}
                className={`text-center py-1.5 px-1 rounded-lg border text-[11px] tabular-nums transition-colors ${
                  isActive
                    ? 'border-teal-600/45 bg-teal-500/15 text-teal-800 dark:text-teal-200 font-semibold'
                    : 'border-[var(--flux-border)] text-[var(--flux-ink-muted)]'
                }`}
                style={
                  preset.steps.length === 3
                    ? { gridColumn: idx === 2 ? 'span 2 / span 2' : 'span 1 / span 1' }
                    : undefined
                }
              >
                {step.label} · {step.seconds}s
              </div>
            );
          })}
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2 pt-1 w-full">
          <button
            type="button"
            onClick={() => setRunning((prev) => !prev)}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white transition-colors flux-focus-ring cursor-pointer"
          >
            {running ? (
              <>
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Start</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/70 hover:bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors flux-focus-ring cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function GroundingCheckInTool() {
  const [checkedCounts, setCheckedCounts] = useState<number[]>([]);

  const completedCount = checkedCounts.length;
  const allComplete = completedCount === GROUNDING_STEPS.length;
  const progressPercent = Math.round((completedCount / GROUNDING_STEPS.length) * 100);

  function toggleStep(count: number) {
    setCheckedCounts((prev) =>
      prev.includes(count) ? prev.filter((item) => item !== count) : [...prev, count]
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-[var(--flux-ink-primary)]">
            5-4-3-2-1 Sensory Reset
          </h3>
          <p className="text-[11px] text-[var(--flux-ink-muted)] mt-0.5 tabular-nums">
            {completedCount} of {GROUNDING_STEPS.length} steps checked
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCheckedCounts([])}
          disabled={completedCount === 0}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors disabled:opacity-40 flux-focus-ring cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" aria-hidden="true" />
          <span>Reset</span>
        </button>
      </div>

      {/* Progress Bar */}
      <div className="h-1.5 w-full rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
        <div
          className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400 transition-transform duration-200 origin-left"
          style={{ transform: `scaleX(${progressPercent / 100})` }}
        />
      </div>

      {/* 5-Step Interactive Checklist */}
      <div className="space-y-2">
        {GROUNDING_STEPS.map((step) => {
          const done = checkedCounts.includes(step.count);
          return (
            <button
              key={step.count}
              type="button"
              onClick={() => toggleStep(step.count)}
              aria-pressed={done}
              className={`w-full text-left p-3 rounded-xl border transition-colors flux-focus-ring cursor-pointer flex items-start gap-3 ${
                done
                  ? 'border-emerald-600/40 dark:border-emerald-400/35 bg-emerald-500/10'
                  : 'border-[var(--flux-border)] bg-[var(--flux-surface-solid)]/60 hover:border-teal-500/40'
              }`}
            >
              <span
                className={`mt-0.5 min-w-[2rem] h-7 px-2 whitespace-nowrap rounded-lg shrink-0 flex items-center justify-center text-xs font-mono font-semibold tabular-nums border transition-colors ${
                  done
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'border-teal-600/35 bg-teal-500/10 text-teal-800 dark:text-teal-200'
                }`}
              >
                {done ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : step.count}
              </span>

              <div className="min-w-0 space-y-0.5">
                <div
                  className={`text-xs font-semibold ${
                    done
                      ? 'text-emerald-800 dark:text-emerald-200 line-through'
                      : 'text-[var(--flux-ink-primary)]'
                  }`}
                >
                  {step.count} · {step.sense}
                </div>
                <p className="text-xs leading-relaxed text-[var(--flux-ink-secondary)]">
                  {step.prompt}
                </p>
                <p className="text-[11px] text-[var(--flux-ink-muted)]">
                  e.g. {step.examples}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {allComplete && (
        <div
          role="status"
          className="rounded-xl p-3 border border-emerald-600/35 bg-emerald-500/10 flex items-start gap-2.5 text-xs text-emerald-900 dark:text-emerald-100"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            Grounding check-in complete. Drop your shoulders, take one steady breath, and pick one
            small next task when you feel ready.
          </p>
        </div>
      )}
    </div>
  );
}

interface PomodoroState {
  phase: PomodoroPhase;
  running: boolean;
  secondsLeft: number;
  completedSessions: number;
  visualNotice: string | null;
}

function StudyPomodoroTool() {
  const [presetId, setPresetId] = useState<PomodoroPresetId>('25_5');
  const [state, setState] = useState<PomodoroState>({
    phase: 'focus',
    running: false,
    secondsLeft: POMODORO_PRESETS['25_5'].focusMinutes * 60,
    completedSessions: 0,
    visualNotice: null,
  });

  const preset = POMODORO_PRESETS[presetId];
  const totalPhaseSeconds = useMemo(
    () => (state.phase === 'focus' ? preset.focusMinutes : preset.breakMinutes) * 60,
    [state.phase, preset]
  );

  function selectPreset(nextPreset: PomodoroPresetId) {
    setPresetId(nextPreset);
    setState((prev) => ({
      ...prev,
      phase: 'focus',
      running: false,
      secondsLeft: POMODORO_PRESETS[nextPreset].focusMinutes * 60,
      visualNotice: null,
    }));
  }

  function switchPhase(nextPhase: PomodoroPhase) {
    setState((prev) => ({
      ...prev,
      phase: nextPhase,
      running: false,
      secondsLeft: (nextPhase === 'focus' ? preset.focusMinutes : preset.breakMinutes) * 60,
      visualNotice: null,
    }));
  }

  function handleReset() {
    setState((prev) => ({
      ...prev,
      running: false,
      secondsLeft: totalPhaseSeconds,
      visualNotice: null,
    }));
  }

  useEffect(() => {
    if (!state.running) {
      return;
    }

    const timer = window.setInterval(() => {
      setState((prev) => {
        if (!prev.running) {
          return prev;
        }
        if (prev.secondsLeft > 1) {
          return { ...prev, secondsLeft: prev.secondsLeft - 1 };
        }
        // Interval finished — visual-only notification, zero audio/TTS
        if (prev.phase === 'focus') {
          return {
            phase: 'break',
            running: false,
            secondsLeft: preset.breakMinutes * 60,
            completedSessions: prev.completedSessions + 1,
            visualNotice: `Focus session finished. Take a ${preset.breakMinutes}-minute visual & stretch break.`,
          };
        }
        return {
          phase: 'focus',
          running: false,
          secondsLeft: preset.focusMinutes * 60,
          completedSessions: prev.completedSessions,
          visualNotice: `Break complete. Ready for your next ${preset.focusMinutes}-minute focus block.`,
        };
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [state.running, preset]);

  const progressRatio =
    totalPhaseSeconds > 0
      ? Math.min(1, Math.max(0, 1 - state.secondsLeft / totalPhaseSeconds))
      : 0;

  return (
    <div className="space-y-4">
      {/* Preset Selector */}
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
        {(Object.keys(POMODORO_PRESETS) as PomodoroPresetId[]).map((id) => {
          const item = POMODORO_PRESETS[id];
          const active = presetId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => selectPreset(id)}
              className={`px-2.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap tabular-nums flux-focus-ring cursor-pointer ${
                active
                  ? 'bg-teal-600 text-white shadow-xs dark:bg-teal-500/25 dark:text-teal-100 dark:border dark:border-teal-400/35'
                  : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
              }`}
            >
              {item.label} min
            </button>
          );
        })}
      </div>

      {/* Main Countdown Surface */}
      <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-solid)]/60 p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]">
            <button
              type="button"
              onClick={() => switchPhase('focus')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer flux-focus-ring ${
                state.phase === 'focus'
                  ? 'bg-teal-600 text-white dark:bg-teal-500/30 dark:text-teal-100'
                  : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
              }`}
            >
              Focus
            </button>
            <button
              type="button"
              onClick={() => switchPhase('break')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer flux-focus-ring ${
                state.phase === 'break'
                  ? 'bg-emerald-600 text-white dark:bg-emerald-500/30 dark:text-emerald-100'
                  : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
              }`}
            >
              Break
            </button>
          </div>

          <span className="text-xs text-[var(--flux-ink-muted)] tabular-nums">
            {state.completedSessions}{' '}
            {state.completedSessions === 1 ? 'session' : 'sessions'} done
          </span>
        </div>

        <div className="py-3 text-center space-y-1.5">
          <div className="text-4xl font-mono font-semibold tracking-tight tabular-nums text-[var(--flux-ink-primary)]">
            {formatClock(state.secondsLeft)}
          </div>
          <p className="text-xs text-[var(--flux-ink-muted)]">
            {state.phase === 'focus'
              ? `Single-task focus · ${preset.focusMinutes} min`
              : `Recovery break · ${preset.breakMinutes} min`}
          </p>
        </div>

        {/* Linear Progress Track */}
        <div className="h-1.5 w-full rounded-full bg-[var(--flux-surface-muted)] overflow-hidden">
          <div
            className={`h-full rounded-full transition-transform duration-200 origin-left ${
              state.phase === 'focus'
                ? 'bg-teal-600 dark:bg-teal-400'
                : 'bg-emerald-600 dark:bg-emerald-400'
            }`}
            style={{ transform: `scaleX(${progressRatio})` }}
          />
        </div>

        {/* Visual-Only Completion Banner (No Audio / TTS) */}
        {state.visualNotice && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl p-3 border border-teal-600/35 bg-teal-500/10 text-xs leading-relaxed text-teal-900 dark:text-teal-100"
          >
            {state.visualNotice}
          </div>
        )}

        {/* Controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setState((prev) => ({
                ...prev,
                running: !prev.running,
                visualNotice: null,
              }))
            }
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white transition-colors flux-focus-ring cursor-pointer"
          >
            {state.running ? (
              <>
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Start</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/70 hover:bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors flux-focus-ring cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <p className="text-[11px] text-[var(--flux-ink-muted)] leading-relaxed">
        Runs locally with visual-only alerts—quiet for libraries and late-night study sessions.
      </p>
    </div>
  );
}

export function WellnessTab() {
  const [tool, setTool] = useState<WellnessToolMode>('breathing');

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-[var(--flux-ink-primary)]">
          Wellness &amp; Focus
        </h3>
        <p className="text-xs leading-relaxed text-[var(--flux-ink-secondary)]">
          Instant local tools to lower stress, ground anxious thoughts, and pace focused study.
        </p>
      </div>

      {/* 3-Tool Segmented Control */}
      <div
        role="tablist"
        aria-label="Wellness and focus utilities"
        className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tool === 'breathing'}
          onClick={() => setTool('breathing')}
          className={`inline-flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap flux-focus-ring cursor-pointer ${
            tool === 'breathing'
              ? 'bg-teal-600 text-white shadow-xs dark:bg-teal-500/25 dark:text-teal-100 dark:border dark:border-teal-400/35'
              : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
          }`}
        >
          <Wind className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Breathing</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tool === 'grounding'}
          onClick={() => setTool('grounding')}
          className={`inline-flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap flux-focus-ring cursor-pointer ${
            tool === 'grounding'
              ? 'bg-emerald-600 text-white shadow-xs dark:bg-emerald-500/25 dark:text-emerald-100 dark:border dark:border-emerald-400/35'
              : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
          }`}
        >
          <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Grounding</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tool === 'pomodoro'}
          onClick={() => setTool('pomodoro')}
          className={`inline-flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap flux-focus-ring cursor-pointer ${
            tool === 'pomodoro'
              ? 'bg-teal-600 text-white shadow-xs dark:bg-teal-500/25 dark:text-teal-100 dark:border dark:border-teal-400/35'
              : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
          }`}
        >
          <Timer className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Pomodoro</span>
        </button>
      </div>

      {tool === 'breathing' && <GuidedBreathingTool />}
      {tool === 'grounding' && <GroundingCheckInTool />}
      {tool === 'pomodoro' && <StudyPomodoroTool />}
    </div>
  );
}
