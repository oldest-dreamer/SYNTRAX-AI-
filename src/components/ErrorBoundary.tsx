import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { FluxLogo } from './FluxLogo';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected application error occurred.',
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Syntrax AI] Unhandled UI error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    this.setState({ hasError: false, errorMessage: null });
    window.location.reload();
  };

  private handleResetView = (): void => {
    this.setState({ hasError: false, errorMessage: null });
  };

  public render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh bg-[var(--flux-canvas)] text-[var(--flux-ink-primary)] flex items-center justify-center p-5 sm:p-6">
          <div
            role="alert"
            className="w-full max-w-md flux-glass-elevated border border-[var(--flux-border)] rounded-2xl p-6 sm:p-8 shadow-2xl space-y-5"
          >
            <div className="space-y-3">
              <FluxLogo size="sm" />
              <div className="space-y-1.5">
                <h1 className="text-xl font-semibold tracking-tight text-[var(--flux-ink-primary)]">
                  Something went wrong — reload workspace
                </h1>
                <p className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]">
                  An unexpected issue interrupted this view. Your saved chats and study data remain
                  safe—reload to restore a clean workspace.
                </p>
              </div>
            </div>

            {this.state.errorMessage && (
              <details className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)] px-3.5 py-2.5 text-xs text-[var(--flux-ink-secondary)]">
                <summary className="cursor-pointer font-medium select-none text-[var(--flux-ink-muted)]">
                  Technical details
                </summary>
                <p className="mt-2 font-mono break-words text-[var(--flux-ink-primary)]">
                  {this.state.errorMessage}
                </p>
              </details>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Reload workspace</span>
              </button>
              <button
                type="button"
                onClick={this.handleResetView}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium rounded-xl bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-border-strong)] transition-colors flux-focus-ring cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Try again</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
