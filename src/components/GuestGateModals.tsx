import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  Cloud,
  Code2,
  Globe,
  Loader2,
  Lock,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { DESIGN_TOKENS } from '../design-tokens';
import { useAuth } from './AuthContext';
import { FluxLogo } from './FluxLogo';

interface GuestUnlockModalProps {
  open: boolean;
  featureLabel?: string | null;
  onClose: () => void;
}

const UNLOCK_HIGHLIGHTS = [
  { icon: Sparkles, label: 'High-Depth Reasoning & Detailed Answers' },
  { icon: Code2, label: 'Cod Cilo & Deep Solve Verifier' },
  { icon: Globe, label: 'Live Web Search & Media Tools' },
  { icon: BookOpen, label: 'Std Arther PDF Books, Slides & Mock Exams' },
  { icon: Cloud, label: 'Saved Cloud Chat History' },
] as const;

/**
 * Dismissible solid/opaque modal shown when a Guest clicks any locked feature
 * (Detailed mode, Core selector, Web Search, Deep Solve, PDF/File uploads, Tools, etc.).
 */
export function GuestUnlockModal({ open, featureLabel, onClose }: GuestUnlockModalProps) {
  const { handleGoogleSignIn, authActionPending, authError, clearAuthError } = useAuth();
  const signingIn = authActionPending === 'google';

  useEffect(() => {
    if (!open) return;
    clearAuthError();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !signingIn) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, signingIn, onClose, clearAuthError]);

  async function onGoogleClick() {
    await handleGoogleSignIn();
  }

  return (
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="guest-unlock-title"
          className="fixed inset-0 z-[70] flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => !signingIn && onClose()}
            className="absolute inset-0 bg-slate-950/75"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative z-10 w-full max-w-md rounded-2xl border border-[var(--flux-accent-border)] bg-white dark:bg-[#0b1020] shadow-2xl p-6 space-y-5"
          >
            <button
              type="button"
              onClick={onClose}
              disabled={signingIn}
              aria-label="Close modal"
              className="absolute top-4 right-4 p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="space-y-2.5 pr-7">
              <FluxLogo size="sm" />
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]">
                <Lock className="w-3 h-3" aria-hidden="true" />
                <span>{featureLabel ? `${featureLabel} · Sign-In Required` : 'Guest Mode Restriction'}</span>
              </div>
              <h2
                id="guest-unlock-title"
                className="text-lg font-semibold tracking-tight text-[var(--flux-ink-primary)]"
              >
                Sign in to unlock all Syntrax AI features
              </h2>
              <p className="text-xs leading-relaxed text-[var(--flux-ink-secondary)]">
                Guest Mode is limited to fast standard replies with no saved history. Sign in with
                Google for instant access to the full workspace:
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--flux-border)] bg-slate-50 dark:bg-[#10182b] p-3.5">
              {UNLOCK_HIGHLIGHTS.map(({ icon: Icon, label }) => (
                <div
                  key={label}
                  className="flex items-center gap-2.5 text-xs font-medium text-[var(--flux-ink-primary)]"
                >
                  <span className="w-6 h-6 rounded-lg bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] flex items-center justify-center shrink-0">
                    <Icon className="w-3.5 h-3.5 text-[var(--flux-accent)]" aria-hidden="true" />
                  </span>
                  <span>{label}</span>
                </div>
              ))}
            </div>

            {authError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-50 dark:bg-rose-950/80 px-3 py-2.5 text-xs text-rose-700 dark:text-rose-200"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{authError}</span>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void onGoogleClick()}
                disabled={signingIn}
                className="w-full py-2.5 px-4 rounded-xl bg-[var(--flux-accent)] text-white text-sm font-semibold hover:opacity-95 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2 shadow-sm flux-focus-ring cursor-pointer"
              >
                {signingIn ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{signingIn ? 'Signing in with Google...' : 'Sign In with Google'}</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                disabled={signingIn}
                className="w-full py-2 px-4 rounded-xl border border-[var(--flux-border)] bg-slate-50 dark:bg-[#11192e] text-xs font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors cursor-pointer disabled:opacity-50"
              >
                Stay in Guest Mode
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

interface GuestLockoutOverlayProps {
  open: boolean;
  used: number;
  limit: number;
}

/**
 * Full-screen NON-DISMISSIBLE solid/opaque Cyber Neon lockout gate shown automatically
 * when a Guest reaches 20 / 20 messages (or reloads while locked).
 * Cannot be closed with Escape or backdrop clicks — unlocks immediately upon Google Sign-In.
 */
export function GuestLockoutOverlay({ open, used, limit }: GuestLockoutOverlayProps) {
  const { handleGoogleSignIn, authActionPending, authError } = useAuth();
  const signingIn = authActionPending === 'google';

  useEffect(() => {
    if (!open) return;
    const blockEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', blockEscape, true);
    return () => window.removeEventListener('keydown', blockEscape, true);
  }, [open]);

  async function onGoogleClick() {
    await handleGoogleSignIn();
  }

  return (
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="guest-lockout-title"
          aria-describedby="guest-lockout-desc"
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-950/92"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative w-full max-w-md rounded-2xl border-2 border-cyan-500/60 dark:border-cyan-400/60 bg-white dark:bg-[#070c18] shadow-[0_0_50px_rgba(34,211,238,0.22)] p-6 sm:p-7 space-y-5"
          >
            <div className="flex items-center justify-between gap-3">
              <FluxLogo size="sm" />
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border border-rose-500/50 bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-200 tabular-nums">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {used} / {limit} Used
                </span>
              </span>
            </div>

            <div className="space-y-2.5">
              <h2
                id="guest-lockout-title"
                className="text-xl font-bold tracking-tight text-[var(--flux-ink-primary)]"
              >
                Session Locked — Sign In to Continue
              </h2>
              <p
                id="guest-lockout-desc"
                className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]"
              >
                You&apos;ve used all {limit} free Guest messages. Sign in with Google to reactivate
                Syntrax AI and unlock Deep Reasoning, Detailed answers, Saved History &amp; all Tools.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--flux-border)] bg-slate-50 dark:bg-[#0d1528] p-3.5">
              {UNLOCK_HIGHLIGHTS.map(({ icon: Icon, label }) => (
                <div
                  key={label}
                  className="flex items-center gap-2.5 text-xs font-medium text-[var(--flux-ink-primary)]"
                >
                  <span className="w-6 h-6 rounded-lg bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] flex items-center justify-center shrink-0">
                    <Icon className="w-3.5 h-3.5 text-[var(--flux-accent)]" aria-hidden="true" />
                  </span>
                  <span>{label}</span>
                </div>
              ))}
            </div>

            {authError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-50 dark:bg-rose-950 px-3 py-2.5 text-xs text-rose-700 dark:text-rose-200"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => void onGoogleClick()}
              disabled={signingIn}
              className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-cyan-500 via-sky-500 to-indigo-500 text-white text-sm font-semibold hover:opacity-95 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2 shadow-[0_0_24px_rgba(6,182,212,0.35)] flux-focus-ring cursor-pointer"
            >
              {signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{signingIn ? 'Reactivating Syntrax AI...' : 'Sign In with Google'}</span>
            </button>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
