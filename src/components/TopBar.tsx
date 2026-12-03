import { APP_CONFIG } from '../../config/settings';
import { useAuth } from './AuthContext';

interface TopBarProps {
  onNavigateHome?: () => void;
}

export function TopBar({ onNavigateHome }: TopBarProps) {
  const { user, authActionPending, handleGoogleSignIn, handleSignOut } = useAuth();

  return (
    <header className="sticky top-0 z-30 bg-[#FAFAFB]/90 backdrop-blur-md border-b border-zinc-200/80">
      <div className="max-w-[1160px] mx-auto px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            if (onNavigateHome) {
              e.preventDefault();
              onNavigateHome();
            }
          }}
          className="font-display text-lg font-semibold tracking-tight text-zinc-950 whitespace-nowrap shrink-0"
        >
          {APP_CONFIG.name}
        </a>

        {/* Zone 2: 4 concise single-line text nav links */}
        <nav
          aria-label="Primary"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-zinc-600"
        >
          <a
            href="#cores"
            className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
          >
            Specialist Cores
          </a>
          <a
            href="#router"
            className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
          >
            Intent Router
          </a>
          <a
            href="#limits"
            className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
          >
            Tier Limits
          </a>
          <a
            href="#architecture"
            className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
          >
            Architecture
          </a>
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="flex items-center shrink-0">
          {user ? (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              disabled={authActionPending === 'signout'}
              className="px-4 py-2 text-sm font-medium text-zinc-900 bg-white border border-zinc-300 rounded-lg hover:bg-zinc-100 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {authActionPending === 'signout' ? 'Signing out…' : 'Sign out'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              disabled={authActionPending !== null}
              className="px-4 py-2 text-sm font-medium text-white bg-zinc-950 rounded-lg hover:bg-zinc-800 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {authActionPending === 'google' ? 'Connecting…' : 'Sign in with Google'}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
