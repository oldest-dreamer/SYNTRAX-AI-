import { Lock, UserRound, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { APP_CONFIG } from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import { useAuth } from './AuthContext';
import { FluxLogo } from './FluxLogo';

interface SignInModalProps {
  open: boolean;
  onClose: () => void;
}

function GoogleMark() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29a7.21 7.21 0 0 1 0-4.58V6.61H1.29a12 12 0 0 0 0 10.78l4-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76z"
      />
    </svg>
  );
}

export function SignInModal({ open, onClose }: SignInModalProps) {
  const {
    authActionPending,
    authError,
    clearAuthError,
    handleGoogleSignIn,
    enterGuestMode,
    guestUsage,
  } = useAuth();

  async function onGoogle() {
    await handleGoogleSignIn();
  }

  function onGuest() {
    if (guestUsage.locked) {
      return;
    }
    enterGuestMode();
    onClose();
  }

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="flux-signin-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="absolute inset-0 bg-slate-950/75"
            onClick={onClose}
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative z-10 w-full max-w-md rounded-2xl border border-[var(--flux-border-strong)] bg-white dark:bg-[#0b1020] p-6 sm:p-7 shadow-2xl space-y-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <FluxLogo size="sm" />
                <h2
                  id="flux-signin-title"
                  className="text-xl font-semibold tracking-tight text-[var(--flux-ink-primary)]"
                >
                  Sign in to {APP_CONFIG.name}
                </h2>
                <p className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]">
                  Sign in with Google to unlock High Models, Detailed answers, Saved Cloud History,
                  PDF Books, and all Study Tools.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close sign-in dialog"
                className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {authError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950 border border-red-500/40 text-xs leading-relaxed text-red-700 dark:text-red-200 flex items-start justify-between gap-3"
              >
                <span>{authError}</span>
                <button
                  type="button"
                  onClick={clearAuthError}
                  className="underline font-medium shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            <div className="space-y-3">
              <button
                type="button"
                onClick={() => void onGoogle()}
                disabled={authActionPending !== null}
                className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-60"
              >
                <GoogleMark />
                <span>
                  {authActionPending === 'google'
                    ? 'Connecting with Google…'
                    : 'Sign in with Google'}
                </span>
              </button>

              <button
                type="button"
                onClick={onGuest}
                disabled={authActionPending !== null || guestUsage.locked}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium rounded-xl bg-slate-100 dark:bg-[#131d34] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-border-strong)] transition-colors flux-focus-ring cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
              >
                {guestUsage.locked ? (
                  <Lock className="w-4 h-4 text-rose-500" aria-hidden="true" />
                ) : (
                  <UserRound className="w-4 h-4 text-[var(--flux-ink-secondary)]" aria-hidden="true" />
                )}
                <span>
                  {guestUsage.locked
                    ? 'Guest limit reached (0 / 20 left) — Sign in with Google'
                    : guestUsage.used > 0
                      ? `Continue as Guest (${guestUsage.remaining} / ${guestUsage.limit} free messages left)`
                      : 'Continue as Guest (20 free messages)'}
                </span>
              </button>

              <p className="text-[11px] text-center text-[var(--flux-ink-muted)] leading-relaxed">
                Guest Mode uses fast standard replies only and saves zero chat history.
              </p>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
