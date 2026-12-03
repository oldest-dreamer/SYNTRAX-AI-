import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Code2,
  Languages,
  Layers,
  Shuffle,
} from 'lucide-react';
import { AnimatePresence, motion, type PanInfo } from 'motion/react';
import {
  APP_CONFIG,
  AUTO_MODE,
  LAYERS,
  type PreferredLanguageOption,
} from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import { FluxLogo } from './FluxLogo';

export type OnboardingStage = 'closed' | 'modal' | 'tour';

interface OnboardingFlowProps {
  stage: OnboardingStage;
  initialDisplayName: string;
  initialLanguage: PreferredLanguageOption;
  onCompleteOnboarding: (prefs: {
    displayName: string;
    preferredLanguage: PreferredLanguageOption;
  }) => Promise<void>;
  onSkip: () => Promise<void>;
  onStartTour: (prefs: {
    displayName: string;
    preferredLanguage: PreferredLanguageOption;
  }) => Promise<void>;
  onFinishTour: () => void;
}

interface TourStep {
  targetId: string;
  title: string;
  body: string;
}

const TOUR_STEPS: readonly TourStep[] = [
  {
    targetId: 'tour-modes',
    title: 'Switch engines effortlessly',
    body: `Choose ${AUTO_MODE.displayName} for automatic routing, or pick ${LAYERS.cse.displayName} or ${LAYERS.study.displayName} directly. The accent theme adapts smoothly to each engine.`,
  },
  {
    targetId: 'tour-topbar',
    title: 'Active layer & theme toggle',
    body: 'Track your active core in the animated top pill and switch between Dark and Light themes at any time.',
  },
  {
    targetId: 'tour-starters',
    title: 'Core-tailored starter prompts',
    body: 'Each core provides four focused starter cards—click any card to populate the composer immediately.',
  },
  {
    targetId: 'tour-account',
    title: 'Account, tier & Settings',
    body: 'Sign in with Google or continue as a guest, check your tier badge, or open Settings anytime to replay this tour.',
  },
];

const LANGUAGE_CHOICES: { value: PreferredLanguageOption; label: string; sub: string }[] = [
  { value: 'en', label: 'English', sub: 'Default English' },
  { value: 'bn', label: 'বাংলা', sub: 'Bangla (Noto Sans)' },
  { value: 'auto', label: 'Auto', sub: 'Match prompt' },
];

export function OnboardingFlow({
  stage,
  initialDisplayName,
  initialLanguage,
  onSkip,
  onStartTour,
  onFinishTour,
}: OnboardingFlowProps) {
  // Modal sub-steps: 0 = Logo Welcome, 1 = 3 Swipeable Cards, 2 = Display Name & Language
  const [modalStep, setModalStep] = useState<0 | 1 | 2>(0);
  const [cardIndex, setCardIndex] = useState<0 | 1 | 2>(0);
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [preferredLanguage, setPreferredLanguage] =
    useState<PreferredLanguageOption>(initialLanguage);
  const [tourIndex, setTourIndex] = useState(0);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (stage === 'modal') {
      setModalStep(0);
      setCardIndex(0);
      setDisplayName(initialDisplayName);
      setPreferredLanguage(initialLanguage);
    } else if (stage === 'tour') {
      setTourIndex(0);
    }
  }, [stage, initialDisplayName, initialLanguage]);

  // Keyboard Left/Right navigation for the 3 swipeable onboarding cards
  useEffect(() => {
    if (stage !== 'modal' || modalStep !== 1) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        setCardIndex((prev) => (prev < 2 ? ((prev + 1) as 0 | 1 | 2) : prev));
      } else if (e.key === 'ArrowLeft') {
        setCardIndex((prev) => (prev > 0 ? ((prev - 1) as 0 | 1 | 2) : prev));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stage, modalStep]);

  // Measure target anchor element for the 4-tooltip interactive tour
  useEffect(() => {
    if (stage !== 'tour') {
      setAnchorRect(null);
      return;
    }

    const step = TOUR_STEPS[tourIndex];
    const measure = () => {
      const candidates = document.querySelectorAll(`[data-tour-id="${step.targetId}"]`);
      for (const node of candidates) {
        if (node instanceof HTMLElement) {
          const rect = node.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            setAnchorRect(node.getBoundingClientRect());
            return;
          }
        }
      }
      setAnchorRect(null);
    };

    measure();
    const timer = window.setTimeout(measure, 120);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [stage, tourIndex]);

  function handleSwipeEnd(_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) {
    if (info.offset.x < -45 && cardIndex < 2) {
      setCardIndex((prev) => (prev + 1) as 0 | 1 | 2);
    } else if (info.offset.x > 45 && cardIndex > 0) {
      setCardIndex((prev) => (prev - 1) as 0 | 1 | 2);
    }
  }

  if (stage === 'closed') {
    return null;
  }

  // Phase 2: 4-Tooltip Interactive Tour
  if (stage === 'tour') {
    const step = TOUR_STEPS[tourIndex];
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const tooltipW = Math.min(340, viewportW - 32);

    let top = Math.max(24, viewportH / 2 - 110);
    let left = Math.max(16, viewportW / 2 - tooltipW / 2);

    if (anchorRect) {
      const spaceRight = viewportW - anchorRect.right;
      const spaceBelow = viewportH - anchorRect.bottom;

      if (spaceRight >= tooltipW + 24 && anchorRect.width < 420) {
        left = Math.min(viewportW - tooltipW - 16, anchorRect.right + 16);
        top = Math.min(Math.max(16, anchorRect.top), viewportH - 230);
      } else if (spaceBelow >= 210) {
        top = anchorRect.bottom + 14;
        left = Math.min(
          Math.max(16, anchorRect.left + anchorRect.width / 2 - tooltipW / 2),
          viewportW - tooltipW - 16
        );
      } else {
        top = Math.max(16, anchorRect.top - 210);
        left = Math.min(
          Math.max(16, anchorRect.left + anchorRect.width / 2 - tooltipW / 2),
          viewportW - tooltipW - 16
        );
      }
    }

    return (
      <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Workspace tour">
        {/* Scrim */}
        <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-[2px]" />

        {/* Spotlight highlight around anchored element */}
        {anchorRect && (
          <motion.div
            layout
            initial={false}
            animate={{
              top: anchorRect.top - 6,
              left: anchorRect.left - 6,
              width: anchorRect.width + 12,
              height: anchorRect.height + 12,
            }}
            transition={{ duration: 0.24, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="fixed rounded-2xl pointer-events-none border-2"
            style={{
              borderColor: 'var(--flux-accent)',
              boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.45), 0 0 32px var(--flux-accent-glow)',
            }}
          />
        )}

        {/* Tooltip Card */}
        <motion.div
          key={step.targetId}
          initial={{ opacity: 0, y: 8, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
          style={{ top, left, width: tooltipW }}
          className="fixed flux-glass-elevated rounded-2xl p-5 shadow-2xl space-y-4"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-mono tabular-nums text-[var(--flux-accent-ink)]">
              Step {tourIndex + 1} of {TOUR_STEPS.length}
            </span>
            <button
              type="button"
              onClick={onFinishTour}
              className="text-xs font-medium text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] transition-colors flux-focus-ring rounded px-1.5 py-0.5 cursor-pointer"
            >
              Skip
            </button>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-[var(--flux-ink-primary)]">
              {step.title}
            </h3>
            <p className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]">{step.body}</p>
          </div>

          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-1.5" aria-hidden="true">
              {TOUR_STEPS.map((item, idx) => (
                <span
                  key={item.targetId}
                  className="h-1.5 rounded-full transition-all"
                  style={{
                    width: idx === tourIndex ? 18 : 6,
                    backgroundColor:
                      idx === tourIndex ? 'var(--flux-accent)' : 'var(--flux-border-strong)',
                  }}
                />
              ))}
            </div>

            <div className="flex items-center gap-2">
              {tourIndex > 0 && (
                <button
                  type="button"
                  onClick={() => setTourIndex((i) => i - 1)}
                  className="px-3 py-1.5 text-xs font-medium rounded-xl text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                >
                  Back
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (tourIndex < TOUR_STEPS.length - 1) {
                    setTourIndex((i) => i + 1);
                  } else {
                    onFinishTour();
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
              >
                <span>{tourIndex < TOUR_STEPS.length - 1 ? 'Next' : 'Finish'}</span>
                {tourIndex < TOUR_STEPS.length - 1 ? (
                  <ArrowRight className="w-3.5 h-3.5" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    );
  }

  // Phase 1: Welcome + 3 Swipeable Cards + Profile Setup Modal
  const swipeCards = [
    {
      id: 'auto-routing',
      icon: Shuffle,
      kicker: '01 · Automatic Intent Router',
      title: 'Start typing—Auto routes for you',
      body: `Stay in ${AUTO_MODE.displayName} mode and let Syntrax AI classify each request to the right specialist engine with zero manual switching.`,
      detail: `${AUTO_MODE.displayName} → ${LAYERS.cse.displayName} / ${LAYERS.study.displayName}`,
    },
    {
      id: 'three-cores',
      icon: Layers,
      kicker: '02 · Three Dedicated Engines',
      title: 'Built strictly for technical work',
      body: 'No novelty personas or distractions. Every engine carries a clear scope, tailored theme accent, and dedicated technical workflow.',
      cores: [
        { id: 'auto' as const, displayName: AUTO_MODE.displayName, domain: AUTO_MODE.domain },
        { id: 'cse' as const, displayName: LAYERS.cse.displayName, domain: LAYERS.cse.domain },
        { id: 'study' as const, displayName: LAYERS.study.displayName, domain: LAYERS.study.domain },
      ],
    },
    {
      id: 'bilingual',
      icon: Languages,
      kicker: '03 · Bilingual Bangla & English',
      title: 'Natural English & বাংলা support',
      body: 'Write in English, Bangla, or mix both. Syntrax AI renders Bangla with Noto Sans Bengali at relaxed 1.78× line-height and applies language-aware output token budgets.',
      banglaSample: 'কোডিং, গবেষণা এবং মানসিক স্বচ্ছতার জন্য একটি সুশৃঙ্খল ওয়ার্কস্পেস।',
    },
  ] as const;

  const currentCard = swipeCards[cardIndex];
  const CardIcon = currentCard.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Syntrax AI"
    >
      <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-md" />

      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.24, ease: DESIGN_TOKENS.motion.easeOutExpo }}
        className="relative w-full max-w-xl flux-glass-elevated rounded-2xl p-6 sm:p-8 shadow-2xl space-y-6 overflow-hidden"
      >
        {/* Always-Visible Skip Bar */}
        <div className="flex items-center justify-between gap-4">
          <span className="text-xs font-mono tabular-nums text-[var(--flux-ink-muted)]">
            {modalStep === 0
              ? 'Welcome'
              : modalStep === 1
                ? `Overview · ${cardIndex + 1} / 3`
                : 'Personalize'}
          </span>
          <button
            type="button"
            onClick={() => void onSkip()}
            className="px-3 py-1.5 text-xs font-medium rounded-xl text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
          >
            Skip
          </button>
        </div>

        <AnimatePresence mode="wait">
          {/* Step 0: Animated Syntrax AI Logo Welcome */}
          {modalStep === 0 && (
            <motion.div
              key="step-welcome"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="py-4 text-center space-y-6"
            >
              <div className="flex justify-center">
                <FluxLogo size="lg" animated showWordmark={false} />
              </div>

              <div className="space-y-2.5 max-w-md mx-auto">
                <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--flux-ink-primary)]">
                  Welcome to {APP_CONFIG.name}
                </h1>
                <p className="text-sm sm:text-base leading-relaxed text-[var(--flux-ink-secondary)]">
                  A calm, focused workbench uniting {AUTO_MODE.displayName},{' '}
                  {LAYERS.cse.displayName}, and {LAYERS.study.displayName} for coding, study, and
                  research.
                </p>
              </div>

              <div className="pt-2 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setModalStep(1)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
                >
                  <span>Explore workspace</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </motion.div>
          )}

          {/* Step 1: 3 Swipeable Cards */}
          {modalStep === 1 && (
            <motion.div
              key="step-cards"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="space-y-5"
            >
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentCard.id}
                  drag="x"
                  dragConstraints={{ left: 0, right: 0 }}
                  dragElastic={0.18}
                  onDragEnd={handleSwipeEnd}
                  initial={{ opacity: 0, x: 24 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -24 }}
                  transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                  className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 p-6 space-y-4 cursor-grab active:cursor-grabbing select-none"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium text-[var(--flux-accent-ink)]">
                      {currentCard.kicker}
                    </span>
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center border"
                      style={{
                        backgroundColor: 'var(--flux-accent-tint)',
                        borderColor: 'var(--flux-accent-border)',
                        color: 'var(--flux-accent)',
                      }}
                    >
                      <CardIcon className="w-4 h-4" />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-xl font-semibold tracking-tight text-[var(--flux-ink-primary)]">
                      {currentCard.title}
                    </h2>
                    <p className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]">
                      {currentCard.body}
                    </p>
                  </div>

                  {'detail' in currentCard && (
                    <div className="p-3 rounded-xl bg-[var(--flux-surface)] border border-[var(--flux-border)] text-xs font-mono text-[var(--flux-ink-primary)]">
                      {currentCard.detail}
                    </div>
                  )}

                  {'cores' in currentCard && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                      {currentCard.cores.map((core) => {
                        const CoreIcon =
                          core.id === 'cse'
                            ? Code2
                            : core.id === 'study'
                              ? BookOpen
                              : Shuffle;
                        return (
                          <div
                            key={core.id}
                            className="p-3 rounded-xl bg-[var(--flux-surface)] border border-[var(--flux-border)] space-y-1"
                          >
                            <CoreIcon
                              className="w-4 h-4 text-[var(--flux-accent)]"
                              aria-hidden="true"
                            />
                            <div className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                              {core.displayName}
                            </div>
                            <div className="text-[11px] text-[var(--flux-ink-muted)]">
                              {core.domain}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {'banglaSample' in currentCard && (
                    <div
                      lang="bn"
                      className="p-3.5 rounded-xl bg-[var(--flux-surface)] border border-[var(--flux-border)] text-sm font-bangla text-[var(--flux-ink-primary)]"
                    >
                      {currentCard.banglaSample}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>

              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  {[0, 1, 2].map((idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setCardIndex(idx as 0 | 1 | 2)}
                      aria-label={`View card ${idx + 1} of 3`}
                      className="h-2 rounded-full transition-all flux-focus-ring cursor-pointer"
                      style={{
                        width: cardIndex === idx ? 24 : 8,
                        backgroundColor:
                          cardIndex === idx ? 'var(--flux-accent)' : 'var(--flux-border-strong)',
                      }}
                    />
                  ))}
                  <span className="ml-2 text-[11px] text-[var(--flux-ink-muted)] hidden sm:inline">
                    Swipe or click arrows
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      cardIndex > 0
                        ? setCardIndex((prev) => (prev - 1) as 0 | 1 | 2)
                        : setModalStep(0)
                    }
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-xl text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      cardIndex < 2
                        ? setCardIndex((prev) => (prev + 1) as 0 | 1 | 2)
                        : setModalStep(2)
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
                  >
                    <span>{cardIndex < 2 ? 'Next' : 'Personalize'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {/* Step 2: Display Name & Preferred Language */}
          {modalStep === 2 && (
            <motion.div
              key="step-profile"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="space-y-5"
            >
              <div className="space-y-1.5">
                <h2 className="text-xl font-semibold tracking-tight text-[var(--flux-ink-primary)]">
                  Set your workspace preferences
                </h2>
                <p className="text-sm text-[var(--flux-ink-secondary)]">
                  You can update these or replay the tour anytime from Settings.
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="onboarding-display-name"
                  className="block text-sm font-medium text-[var(--flux-ink-primary)]"
                >
                  Display name
                </label>
                <input
                  id="onboarding-display-name"
                  type="text"
                  maxLength={100}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Optional (e.g. Arefin)"
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] border border-[var(--flux-border)] flux-focus-ring"
                />
              </div>

              <div className="space-y-2">
                <span className="block text-sm font-medium text-[var(--flux-ink-primary)]">
                  Preferred language
                </span>
                <div className="grid grid-cols-3 gap-2.5">
                  {LANGUAGE_CHOICES.map((opt) => {
                    const selected = preferredLanguage === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setPreferredLanguage(opt.value)}
                        className={`p-3 rounded-xl text-left border transition-colors flux-focus-ring cursor-pointer ${
                          selected
                            ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-ink-primary)]'
                            : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:border-[var(--flux-border-strong)]'
                        }`}
                      >
                        <div
                          className={`text-sm font-medium ${opt.value === 'bn' ? 'font-bangla' : ''}`}
                        >
                          {opt.label}
                        </div>
                        <div className="text-[11px] text-[var(--flux-ink-muted)] mt-0.5">
                          {opt.sub}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setModalStep(1)}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-xl text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void onStartTour({
                      displayName: displayName.trim().slice(0, 100),
                      preferredLanguage,
                    })
                  }
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
                >
                  <span>Start 4-step tour</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}
