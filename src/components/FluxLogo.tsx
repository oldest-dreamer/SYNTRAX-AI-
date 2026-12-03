import { useId } from 'react';
import { motion } from 'motion/react';
import { DESIGN_TOKENS } from '../design-tokens';

interface FluxLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  animated?: boolean;
  showWordmark?: boolean;
}

const SIZE_MAP = {
  xs: { box: 22, text: 'text-xs' },
  sm: { box: 28, text: 'text-base' },
  md: { box: 34, text: 'text-lg' },
  lg: { box: 56, text: 'text-2xl' },
} as const;

/**
 * Custom geometric Syntrax AI emblem:
 * Sharp cyber-prisma / circuit S-glyph with chamfered hexagonal frame and terminal nodes.
 */
export function SyntraxMarkSvg({
  size = 22,
  animated = false,
}: {
  size?: number;
  animated?: boolean;
}) {
  const uid = useId().replace(/:/g, '');
  const gradId = `syntrax-prism-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="3" x2="28" y2="29" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#22d3ee" />
          <stop offset="50%" stopColor="#10b981" />
          <stop offset="100%" stopColor="#8b5cf6" />
        </linearGradient>
      </defs>
      {/* Chamfered outer prism frame */}
      <path
        d="M9.5 2.5H22.5L29.5 9.5V22.5L22.5 29.5H9.5L2.5 22.5V9.5L9.5 2.5Z"
        stroke={`url(#${gradId})`}
        strokeOpacity="0.6"
        strokeWidth="1.4"
      />
      {/* Sharp geometric circuit S-glyph */}
      <motion.path
        d="M22.5 9.5H13.2L9.5 12.6V14.8L13.2 16.5H18.8L22.5 18.2V20.4L18.8 22.5H9.5"
        stroke={`url(#${gradId})`}
        strokeWidth="2.55"
        strokeLinecap="square"
        strokeLinejoin="miter"
        initial={animated ? { pathLength: 0, opacity: 0.35 } : false}
        animate={animated ? { pathLength: 1, opacity: 1 } : undefined}
        transition={{ duration: 0.68, ease: DESIGN_TOKENS.motion.easeOutExpo }}
      />
      {/* Top-right & bottom-left circuit terminal nodes */}
      <motion.circle
        cx="23.2"
        cy="9.5"
        r="1.9"
        fill="#22d3ee"
        initial={animated ? { scale: 0, opacity: 0 } : false}
        animate={animated ? { scale: 1, opacity: 1 } : undefined}
        transition={{ delay: 0.25, duration: 0.32, ease: DESIGN_TOKENS.motion.easeOutExpo }}
      />
      <motion.circle
        cx="8.8"
        cy="22.5"
        r="1.9"
        fill="#a78bfa"
        initial={animated ? { scale: 0, opacity: 0 } : false}
        animate={animated ? { scale: 1, opacity: 1 } : undefined}
        transition={{ delay: 0.32, duration: 0.32, ease: DESIGN_TOKENS.motion.easeOutExpo }}
      />
    </svg>
  );
}

export function FluxLogo({
  size = 'md',
  animated = false,
  showWordmark = true,
}: FluxLogoProps) {
  const { box, text } = SIZE_MAP[size];

  return (
    <div className="inline-flex items-center gap-2.5 select-none shrink-0">
      <motion.div
        initial={animated ? { opacity: 0, scale: 0.86 } : false}
        animate={animated ? { opacity: 1, scale: 1 } : undefined}
        transition={{ duration: 0.45, ease: DESIGN_TOKENS.motion.easeOutExpo }}
        className="relative flex items-center justify-center rounded-xl shrink-0 bg-[#070c18] dark:bg-[#070c18] border border-cyan-400/35"
        style={{
          width: box,
          height: box,
          boxShadow: '0 6px 20px -6px var(--flux-accent-glow)',
        }}
        aria-hidden="true"
      >
        <SyntraxMarkSvg size={Math.round(box * 0.78)} animated={animated} />
      </motion.div>

      {showWordmark && (
        <span
          className={`font-semibold tracking-tight text-[var(--flux-ink-primary)] whitespace-nowrap ${text}`}
        >
          Syntrax AI
        </span>
      )}
    </div>
  );
}

export const SyntraxLogo = FluxLogo;
