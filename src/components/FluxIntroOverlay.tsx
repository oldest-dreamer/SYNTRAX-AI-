import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

const SESSION_KEY = 'flux_ignition_played_v1';
const INTRO_DURATION_MS = 1800;

const CONVERGING_BEAMS = [
  { id: 'b1', x1: 60, y1: 70, color: '#00f0ff', delay: 0.02 },
  { id: 'b2', x1: 500, y1: 18, color: '#a855f7', delay: 0.08 },
  { id: 'b3', x1: 940, y1: 80, color: '#00f0ff', delay: 0.05 },
  { id: 'b4', x1: 980, y1: 420, color: '#a855f7', delay: 0.11 },
  { id: 'b5', x1: 920, y1: 740, color: '#00f0ff', delay: 0.04 },
  { id: 'b6', x1: 500, y1: 785, color: '#a855f7', delay: 0.1 },
  { id: 'b7', x1: 80, y1: 735, color: '#00f0ff', delay: 0.07 },
  { id: 'b8', x1: 20, y1: 400, color: '#a855f7', delay: 0.13 },
] as const;

const RADIAL_STREAK_ANGLES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330] as const;
const STATUS_WORDS = ['NEURAL', 'CORE', 'INITIALIZED'] as const;

function shouldPlayIntro(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
    if (window.sessionStorage.getItem(SESSION_KEY) === '1') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function FluxIntroOverlay() {
  const [visible, setVisible] = useState<boolean>(() => shouldPlayIntro());

  const dismiss = useCallback(() => {
    try {
      window.sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Ignore storage restrictions cleanly.
    }
    setVisible(false);
  }, []);

  useEffect(() => {
    if (!visible) {
      return;
    }

    const timer = window.setTimeout(() => {
      dismiss();
    }, INTRO_DURATION_MS);

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
        dismiss();
      }
    };

    window.addEventListener('keydown', handleKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [visible, dismiss]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="flux-singularity-overlay"
          role="presentation"
          aria-label="Syntrax AI singularity intro animation. Click anywhere to skip."
          onClick={dismiss}
          initial={{ opacity: 1, scale: 1 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{
            opacity: 0,
            scale: 1.12,
            transition: { duration: 0.42, ease: [0.16, 1, 0.3, 1] },
          }}
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden select-none cursor-pointer bg-[#04060d]"
        >
          {/* Deep-space obsidian radial vignette + micro grid */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-65"
            style={{
              backgroundImage:
                'radial-gradient(circle at 50% 48%, rgba(0, 240, 255, 0.14) 0%, rgba(168, 85, 247, 0.09) 28%, rgba(4, 6, 13, 0) 64%), linear-gradient(rgba(0, 240, 255, 0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(168, 85, 247, 0.045) 1px, transparent 1px)',
              backgroundSize: '100% 100%, 44px 44px, 44px 44px',
              maskImage: 'radial-gradient(circle at center, black 18%, transparent 80%)',
              WebkitMaskImage: 'radial-gradient(circle at center, black 18%, transparent 80%)',
            }}
          />

          {/* Faint converging full-viewport SVG energy beams pulling into center singularity */}
          <svg
            aria-hidden="true"
            viewBox="0 0 1000 800"
            preserveAspectRatio="xMidYMid slice"
            className="pointer-events-none absolute inset-0 w-full h-full opacity-55"
          >
            <defs>
              <linearGradient id="singularityBeamCyan" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#00f0ff" stopOpacity="0" />
                <stop offset="55%" stopColor="#00f0ff" stopOpacity="0.48" />
                <stop offset="100%" stopColor="#00f0ff" stopOpacity="0.9" />
              </linearGradient>
              <linearGradient id="singularityBeamViolet" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#a855f7" stopOpacity="0" />
                <stop offset="55%" stopColor="#a855f7" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#c084fc" stopOpacity="0.85" />
              </linearGradient>
            </defs>
            {CONVERGING_BEAMS.map((beam) => (
              <motion.line
                key={beam.id}
                x1={beam.x1}
                y1={beam.y1}
                x2={500}
                y2={375}
                stroke={
                  beam.color === '#00f0ff'
                    ? 'url(#singularityBeamCyan)'
                    : 'url(#singularityBeamViolet)'
                }
                strokeWidth="1.25"
                strokeLinecap="round"
                initial={{ pathLength: 0.15, pathOffset: 0, opacity: 0 }}
                animate={{
                  pathLength: [0.18, 0.45, 0.04],
                  pathOffset: [0, 0.55, 1],
                  opacity: [0, 0.72, 0],
                }}
                transition={{
                  duration: 0.95,
                  delay: beam.delay,
                  ease: [0.16, 1, 0.3, 1],
                }}
              />
            ))}
          </svg>

          {/* Iris ring expansion flash on exit */}
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.55 }}
            animate={{ opacity: [0, 0.45, 0.18], scale: [0.55, 1.05, 1.25] }}
            transition={{ duration: 1.45, ease: [0.16, 1, 0.3, 1] }}
            className="pointer-events-none absolute w-[360px] h-[360px] sm:w-[460px] sm:h-[460px] rounded-full border border-cyan-400/20"
            style={{
              boxShadow:
                '0 0 90px -20px rgba(0, 240, 255, 0.32), inset 0 0 80px -24px rgba(168, 85, 247, 0.25)',
            }}
          />

          {/* Central Singularity Core */}
          <div className="relative z-10 flex flex-col items-center justify-center gap-7 px-6">
            <div className="relative w-48 h-48 sm:w-56 sm:h-56 flex items-center justify-center">
              {/* High-velocity radial flux filaments collapsing inward */}
              {RADIAL_STREAK_ANGLES.map((angle, idx) => {
                const isCyan = idx % 2 === 0;
                return (
                  <div
                    key={angle}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1/2 top-1/2 w-0 h-0"
                    style={{ transform: `rotate(${angle}deg)` }}
                  >
                    <motion.div
                      initial={{ x: 155, scaleX: 1.6, opacity: 0 }}
                      animate={{
                        x: [155, 26, 0],
                        scaleX: [1.6, 0.95, 0.15],
                        opacity: [0, 0.92, 0],
                      }}
                      transition={{
                        duration: 0.78,
                        delay: 0.03 + (idx % 6) * 0.038,
                        ease: [0.16, 1, 0.3, 1],
                      }}
                      className="h-[1.75px] w-16 -mt-[0.875px] rounded-full"
                      style={{
                        background: isCyan
                          ? 'linear-gradient(90deg, rgba(0,240,255,0) 0%, #00f0ff 100%)'
                          : 'linear-gradient(90deg, rgba(168,85,247,0) 0%, #a855f7 100%)',
                        boxShadow: isCyan
                          ? '0 0 12px rgba(0, 240, 255, 0.9)'
                          : '0 0 12px rgba(168, 85, 247, 0.9)',
                      }}
                    />
                  </div>
                );
              })}

              {/* Outer Electric Cyan Plasma Ring (clockwise) */}
              <motion.svg
                aria-hidden="true"
                viewBox="0 0 200 200"
                className="pointer-events-none absolute inset-0 w-full h-full flux-intro-spin-cw"
                initial={{ opacity: 0, scale: 0.62 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.56, ease: [0.16, 1, 0.3, 1] }}
              >
                <defs>
                  <linearGradient id="fluxSingularityCyan" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#00f0ff" stopOpacity="1" />
                    <stop offset="52%" stopColor="#00f0ff" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.98" />
                  </linearGradient>
                </defs>
                <circle
                  cx="100"
                  cy="100"
                  r="88"
                  fill="none"
                  stroke="url(#fluxSingularityCyan)"
                  strokeWidth="2.2"
                  strokeDasharray="134 38 62 42"
                  strokeLinecap="round"
                  style={{ filter: 'drop-shadow(0 0 10px rgba(0, 240, 255, 0.85))' }}
                />
              </motion.svg>

              {/* Inner Neon Violet Plasma Ring (counter-clockwise) */}
              <motion.svg
                aria-hidden="true"
                viewBox="0 0 200 200"
                className="pointer-events-none absolute inset-3.5 w-[calc(100%-1.75rem)] h-[calc(100%-1.75rem)] flux-intro-spin-ccw"
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.6, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
              >
                <defs>
                  <linearGradient id="fluxSingularityViolet" x1="100%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#a855f7" stopOpacity="1" />
                    <stop offset="50%" stopColor="#e879f9" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#00f0ff" stopOpacity="0.88" />
                  </linearGradient>
                </defs>
                <circle
                  cx="100"
                  cy="100"
                  r="82"
                  fill="none"
                  stroke="url(#fluxSingularityViolet)"
                  strokeWidth="2.4"
                  strokeDasharray="106 46 48 54"
                  strokeLinecap="round"
                  style={{ filter: 'drop-shadow(0 0 10px rgba(168, 85, 247, 0.85))' }}
                />
              </motion.svg>

              {/* Singularity Core Plasma Orb Bloom */}
              <motion.div
                aria-hidden="true"
                initial={{ opacity: 0, scale: 0.25 }}
                animate={{ opacity: [0, 0.95, 0.58], scale: [0.25, 1.45, 1.08] }}
                transition={{ duration: 0.9, delay: 0.2, ease: [0.16, 1, 0.3, 1] }}
                className="flux-core-orb pointer-events-none absolute w-32 h-32 rounded-full blur-2xl"
                style={{
                  background:
                    'radial-gradient(circle, rgba(0,240,255,0.78) 0%, rgba(168,85,247,0.5) 52%, transparent 78%)',
                }}
              />

              {/* Glowing Syntrax AI Orb with Kinetic Geometric S-Glyph */}
              <motion.div
                initial={{ opacity: 0, scale: 0.48 }}
                animate={{ opacity: 1, scale: [0.48, 1.07, 1] }}
                transition={{ duration: 0.62, delay: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className="relative z-10 w-22 h-22 sm:w-24 sm:h-24 rounded-full flex items-center justify-center border border-cyan-200/60"
                style={{
                  background:
                    'radial-gradient(circle at 32% 28%, #a5f3fc 0%, #22d3ee 30%, #10b981 66%, #8b5cf6 100%)',
                  boxShadow:
                    '0 0 38px rgba(34, 211, 238, 0.65), 0 0 72px rgba(139, 92, 246, 0.45), inset 0 0 18px rgba(255, 255, 255, 0.45)',
                }}
              >
                <svg
                  width="50"
                  height="50"
                  viewBox="0 0 32 32"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <motion.path
                    d="M22.5 9.5H13.2L9.5 12.6V14.8L13.2 16.5H18.8L22.5 18.2V20.4L18.8 22.5H9.5"
                    stroke="#04060d"
                    strokeWidth="2.8"
                    strokeLinecap="square"
                    strokeLinejoin="miter"
                    initial={{ pathLength: 0, opacity: 0.25 }}
                    animate={{ pathLength: 1, opacity: 1 }}
                    transition={{ duration: 0.56, delay: 0.32, ease: [0.16, 1, 0.3, 1] }}
                  />
                  <motion.circle
                    cx="23.2"
                    cy="9.5"
                    r="2.1"
                    fill="#04060d"
                    initial={{ scale: 0, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.32, delay: 0.56, ease: [0.16, 1, 0.3, 1] }}
                  />
                  <motion.circle
                    cx="8.8"
                    cy="22.5"
                    r="2.1"
                    fill="#04060d"
                    initial={{ scale: 0, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{ duration: 0.32, delay: 0.62, ease: [0.16, 1, 0.3, 1] }}
                  />
                </svg>
              </motion.div>
            </div>

            {/* Kinetic Blur-to-Sharp "SYNTRAX AI" Reveal + Prism Light-Sweep + Staggered Status Pulse */}
            <div className="flex flex-col items-center gap-2.5 text-center">
              <motion.div
                initial={{ opacity: 0, scale: 0.92, filter: 'blur(10px)' }}
                animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                transition={{ duration: 0.56, delay: 0.42, ease: [0.16, 1, 0.3, 1] }}
                className="relative overflow-hidden px-4 py-0.5"
              >
                <span className="text-3xl sm:text-4xl font-bold tracking-[0.26em] text-transparent bg-clip-text bg-gradient-to-r from-[#22d3ee] via-white to-[#a78bfa] drop-shadow-[0_0_22px_rgba(34,211,238,0.5)]">
                  SYNTRAX AI
                </span>
                {/* Holographic prism light-sweep */}
                <motion.span
                  aria-hidden="true"
                  initial={{ x: '-140%' }}
                  animate={{ x: '240%' }}
                  transition={{ duration: 0.78, delay: 0.68, ease: [0.16, 1, 0.3, 1] }}
                  className="pointer-events-none absolute inset-y-0 left-0 w-1/2 -skew-x-20 bg-gradient-to-r from-transparent via-cyan-100/85 to-transparent mix-blend-screen"
                />
              </motion.div>

              <div className="flex items-center gap-2 text-[11px] sm:text-xs font-mono tracking-[0.22em] text-cyan-200/90">
                <motion.span
                  aria-hidden="true"
                  initial={{ scaleX: 0, opacity: 0 }}
                  animate={{ scaleX: 1, opacity: 0.9 }}
                  transition={{ duration: 0.42, delay: 0.66, ease: [0.16, 1, 0.3, 1] }}
                  className="w-5 h-[1.5px] rounded-full bg-gradient-to-r from-transparent to-[#00f0ff] origin-right"
                />
                <span className="inline-flex items-center gap-1.5">
                  {STATUS_WORDS.map((word, idx) => (
                    <motion.span
                      key={word}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: [0, 1, 0.88], y: 0 }}
                      transition={{
                        duration: 0.38,
                        delay: 0.72 + idx * 0.11,
                        ease: [0.16, 1, 0.3, 1],
                      }}
                    >
                      {word}
                    </motion.span>
                  ))}
                </span>
                <motion.span
                  aria-hidden="true"
                  initial={{ scaleX: 0, opacity: 0 }}
                  animate={{ scaleX: 1, opacity: 0.9 }}
                  transition={{ duration: 0.42, delay: 0.66, ease: [0.16, 1, 0.3, 1] }}
                  className="w-5 h-[1.5px] rounded-full bg-gradient-to-l from-transparent to-[#a855f7] origin-left"
                />
              </div>
            </div>
          </div>

          {/* Click-to-Skip Button */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              dismiss();
            }}
            className="flux-tactile absolute bottom-6 right-6 px-3.5 py-1.5 rounded-full text-[11px] font-mono tracking-wider text-slate-300 hover:text-cyan-200 border border-cyan-400/25 hover:border-cyan-400/55 bg-[#0b1020]/90 cursor-pointer flux-focus-ring"
          >
            Skip
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
