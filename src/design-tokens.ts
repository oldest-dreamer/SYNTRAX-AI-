import type { LayerId, WorkspaceModeId } from '../config/settings';

export type ThemeMode = 'dark' | 'light';

export interface ModeAccentTokens {
  primary: string;
  secondary: string;
  ink: string;
  surfaceTint: string;
  borderAccent: string;
  glow: string;
}

/**
 * Syntrax AI — Design System Tokens
 *
 * Dual-theme (dark default + light) with distinct color-coded engine accents:
 * - Auto       -> Electric Cyan glow
 * - Cod Cilo   -> Emerald / Matrix Teal glow
 * - Std Arther -> Royal Violet / Indigo glow
 */
export const DESIGN_TOKENS = {
  color: {
    canvas: '#FAFAFB',
    surface: '#FFFFFF',
    surfaceMuted: '#F4F4F5',
    border: '#E4E4E7',
    borderStrong: '#D4D4D8',
    inkPrimary: '#09090B',
    inkSecondary: '#52525B',
    inkMuted: '#71717A',
    accentPrimary: '#09090B',
    accentPrimaryHover: '#27272A',
    semantic: {
      nominal: '#10B981',
      warning: '#F59E0B',
      error: '#EF4444',
    },
    cores: {
      cse: {
        accent: '#10B981',
        subtleBg: 'rgba(16, 185, 129, 0.12)',
        label: 'Coding, Dev & Cybersecurity',
      },
      study: {
        accent: '#8B5CF6',
        subtleBg: 'rgba(139, 92, 246, 0.12)',
        label: 'Study, CSE & Research',
      },
      wellness: {
        accent: '#22D3EE',
        subtleBg: 'rgba(34, 211, 238, 0.12)',
        label: 'Auto Routing',
      },
    } satisfies Record<LayerId, { accent: string; subtleBg: string; label: string }>,
    modeAccents: {
      dark: {
        auto: {
          primary: '#22D3EE',
          secondary: '#06B6D4',
          ink: '#A5F3FC',
          surfaceTint: 'rgba(6, 182, 212, 0.13)',
          borderAccent: 'rgba(34, 211, 238, 0.42)',
          glow: 'rgba(34, 211, 238, 0.28)',
        },
        cse: {
          primary: '#10B981',
          secondary: '#2DD4BF',
          ink: '#6EE7B7',
          surfaceTint: 'rgba(16, 185, 129, 0.14)',
          borderAccent: 'rgba(52, 211, 153, 0.44)',
          glow: 'rgba(16, 185, 129, 0.28)',
        },
        study: {
          primary: '#8B5CF6',
          secondary: '#6366F1',
          ink: '#DDD6FE',
          surfaceTint: 'rgba(139, 92, 246, 0.15)',
          borderAccent: 'rgba(167, 139, 250, 0.44)',
          glow: 'rgba(139, 92, 246, 0.28)',
        },
        wellness: {
          primary: '#2DD4BF',
          secondary: '#818CF8',
          ink: '#99F6E4',
          surfaceTint: 'rgba(45, 212, 191, 0.13)',
          borderAccent: 'rgba(45, 212, 191, 0.40)',
          glow: 'rgba(45, 212, 191, 0.24)',
        },
      },
      light: {
        auto: {
          primary: '#0891B2',
          secondary: '#0284C7',
          ink: '#155E75',
          surfaceTint: 'rgba(8, 145, 178, 0.09)',
          borderAccent: 'rgba(8, 145, 178, 0.34)',
          glow: 'rgba(6, 182, 212, 0.16)',
        },
        cse: {
          primary: '#059669',
          secondary: '#0D9488',
          ink: '#065F46',
          surfaceTint: 'rgba(5, 150, 105, 0.09)',
          borderAccent: 'rgba(5, 150, 105, 0.36)',
          glow: 'rgba(16, 185, 129, 0.16)',
        },
        study: {
          primary: '#7C3AED',
          secondary: '#4F46E5',
          ink: '#5B21B6',
          surfaceTint: 'rgba(124, 58, 237, 0.09)',
          borderAccent: 'rgba(124, 58, 237, 0.36)',
          glow: 'rgba(139, 92, 246, 0.16)',
        },
        wellness: {
          primary: '#0D9488',
          secondary: '#4F46E5',
          ink: '#115E59',
          surfaceTint: 'rgba(13, 148, 136, 0.09)',
          borderAccent: 'rgba(13, 148, 136, 0.34)',
          glow: 'rgba(20, 184, 166, 0.14)',
        },
      },
    } satisfies Record<ThemeMode, Record<WorkspaceModeId, ModeAccentTokens>>,
  },
  typography: {
    ui: "'Inter', 'Noto Sans Bengali', system-ui, -apple-system, sans-serif",
    display: "'Inter', 'Noto Sans Bengali', system-ui, -apple-system, sans-serif",
    body: "'Inter', 'Noto Sans Bengali', system-ui, -apple-system, sans-serif",
    mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",
    bangla: "'Noto Sans Bengali', 'Inter', system-ui, sans-serif",
  },
  radius: {
    sm: '8px',
    md: '12px',
    lg: '16px',
    xl: '20px',
  },
  spacing: {
    sidebarWidth: '276px',
    topBarHeight: '64px',
    containerMax: '1160px',
  },
  motion: {
    easeOutExpo: [0.16, 1, 0.3, 1] as const,
    fastMs: 150,
    normalMs: 220,
  },
} as const;
