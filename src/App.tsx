import { MotionConfig } from 'motion/react';
import { AuthProvider, useAuth } from './components/AuthContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FluxIntroOverlay } from './components/FluxIntroOverlay';
import { FluxLogo } from './components/FluxLogo';
import { ThemeProvider } from './components/ThemeContext';
import { WorkspacePage } from './pages/WorkspacePage';

function AppShellRoot() {
  const { loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--flux-canvas)] text-[var(--flux-ink-primary)] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <FluxLogo size="md" animated />
          <p className="text-sm text-[var(--flux-ink-muted)]">Initializing workspace…</p>
        </div>
      </div>
    );
  }

  return <WorkspacePage />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <MotionConfig reducedMotion="user">
        <ThemeProvider>
          <FluxIntroOverlay />
          <AuthProvider>
            <AppShellRoot />
          </AuthProvider>
        </ThemeProvider>
      </MotionConfig>
    </ErrorBoundary>
  );
}
