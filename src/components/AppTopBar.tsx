import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Download,
  FileCode2,
  FileText,
  Loader2,
  Lock,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Search,
  Sun,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AUTO_MODE,
  LAYERS,
  getModeDisplayName,
  type LayerId,
  type WorkspaceModeId,
} from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import type { GuestUsageState } from '../lib/guestSession';
import { useTheme } from './ThemeContext';

interface AppTopBarProps {
  activeMode: WorkspaceModeId;
  autoPreviewLayer: LayerId;
  onOpenMobileDrawer: () => void;
  sidebarOpen?: boolean;
  mobileDrawerOpen?: boolean;
  onToggleSidebar?: () => void;
  toolsOpen: boolean;
  onToggleTools: () => void;
  canExportConversation?: boolean;
  isExportingPdf?: boolean;
  onExportPdf?: () => void;
  onExportMarkdown?: () => void;
  onOpenCommandPalette?: () => void;
  isGuest?: boolean;
  guestUsage?: GuestUsageState;
  onRequestGuestUnlock?: (featureLabel?: string) => void;
}

export function AppTopBar({
  activeMode,
  autoPreviewLayer,
  onOpenMobileDrawer,
  sidebarOpen = true,
  mobileDrawerOpen = false,
  onToggleSidebar,
  toolsOpen,
  onToggleTools,
  canExportConversation = false,
  isExportingPdf = false,
  onExportPdf,
  onExportMarkdown,
  onOpenCommandPalette,
  isGuest = false,
  guestUsage,
  onRequestGuestUnlock,
}: AppTopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const safeActiveMode = activeMode === 'wellness' ? 'auto' : activeMode;
  const safeAutoPreviewLayer = autoPreviewLayer === 'wellness' ? 'study' : autoPreviewLayer;
  const activeLabel = getModeDisplayName(safeActiveMode);
  const targetLayerLabel = LAYERS[safeAutoPreviewLayer].displayName;

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen]);

  return (
    <header
      data-tour-id="tour-topbar"
      className="shrink-0 z-30 h-14 sm:h-16 px-4 sm:px-6 lg:px-10 flux-glass border-x-0 border-t-0 flex items-center justify-between gap-2 sm:gap-3"
    >
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar ?? onOpenMobileDrawer}
          aria-label={sidebarOpen || mobileDrawerOpen ? 'Collapse Recent Threads sidebar' : 'Open Recent Threads sidebar'}
          aria-expanded={sidebarOpen || mobileDrawerOpen}
          title={sidebarOpen ? 'Hide Recent Threads sidebar' : 'Show Recent Threads sidebar'}
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent hover:border-[var(--flux-border)] transition-colors flux-focus-ring cursor-pointer shrink-0"
        >
          <Menu className="w-5 h-5 md:hidden" />
          {sidebarOpen ? (
            <PanelLeftClose className="hidden md:block w-5 h-5" />
          ) : (
            <PanelLeftOpen className="hidden md:block w-5 h-5" />
          )}
        </button>

        {/* Animated Active Layer Pill */}
        <motion.div
          layout
          transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
          className="inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-full border text-xs sm:text-sm font-medium min-w-0 max-w-full"
          style={{
            backgroundColor: 'var(--flux-accent-tint)',
            borderColor: 'var(--flux-accent-border)',
            color: 'var(--flux-accent-ink)',
            boxShadow: '0 4px 18px -6px var(--flux-accent-glow)',
          }}
        >
          <AnimatePresence mode="wait" initial={false}>
            {safeActiveMode === 'auto' ? (
              <motion.span
                key={`auto-${safeAutoPreviewLayer}`}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                className="inline-flex items-center gap-1.5 whitespace-nowrap truncate"
              >
                <span className="font-semibold">{AUTO_MODE.displayName}</span>
                <ArrowRight className="w-3.5 h-3.5 opacity-80 shrink-0" aria-hidden="true" />
                <span className="truncate">{targetLayerLabel}</span>
              </motion.span>
            ) : (
              <motion.span
                key={safeActiveMode}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                className="inline-flex items-center gap-2 whitespace-nowrap truncate"
              >
                <span className="font-semibold truncate">{activeLabel}</span>
                <span className="hidden sm:inline opacity-75 font-normal truncate">
                  · {LAYERS[safeActiveMode].domain}
                </span>
              </motion.span>
            )}
          </AnimatePresence>
        </motion.div>
      </div>

      {/* Right Controls: Guest Counter + Command Palette + Export Dropdown (PDF / Markdown) + Tools Drawer Toggle + Theme Toggle */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {isGuest && guestUsage && (
          <button
            type="button"
            onClick={() => onRequestGuestUnlock?.('Sign In for Unlimited Access')}
            title="Guest Mode message allowance — Sign in with Google to unlock full access"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] sm:text-xs font-semibold border tabular-nums whitespace-nowrap shrink-0 transition-colors cursor-pointer flux-focus-ring ${
              guestUsage.remaining <= 0
                ? 'border-rose-500/60 bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-200'
                : guestUsage.remaining <= 5
                  ? 'border-amber-500/60 bg-amber-50 dark:bg-amber-950 text-amber-800 dark:text-amber-200'
                  : 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)]'
            }`}
          >
            <span>
              Guest · {guestUsage.remaining} / {guestUsage.limit} left
            </span>
          </button>
        )}

        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={() => {
              if (isGuest) {
                onRequestGuestUnlock?.('Command Palette & Search');
                return;
              }
              onOpenCommandPalette();
            }}
            aria-label={
              isGuest
                ? 'Search locked in Guest Mode — Sign in to unlock'
                : 'Open command palette (Ctrl+K or Cmd+K)'
            }
            title={
              isGuest
                ? 'Sign in with Google to search threads & tools'
                : 'Search commands, tools, threads & Study Brain (Ctrl+K / ⌘K)'
            }
            className={`flux-interactive inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium border bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] border-[var(--flux-border)] hover:border-[var(--flux-border-strong)] flux-focus-ring cursor-pointer whitespace-nowrap shrink-0 ${
              isGuest ? 'opacity-75' : ''
            }`}
          >
            {isGuest ? (
              <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden lg:inline">Search</span>
            {!isGuest && (
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-[var(--flux-surface)] border border-[var(--flux-border)] text-[var(--flux-ink-muted)] leading-none">
                ⌘K
              </kbd>
            )}
          </button>
        )}

        {canExportConversation && (onExportPdf || onExportMarkdown) && (
          <div ref={exportMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isGuest) {
                  onRequestGuestUnlock?.('Export Conversation');
                  return;
                }
                setExportMenuOpen((prev) => !prev);
              }}
              disabled={isExportingPdf}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              aria-label={isGuest ? 'Export locked in Guest Mode' : 'Export active conversation'}
              title={
                isGuest
                  ? 'Sign in with Google to export conversations'
                  : 'Export conversation (Vector PDF or Clean Markdown)'
              }
              className={`flux-interactive inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium border flux-focus-ring cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
                exportMenuOpen
                  ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-accent-ink)]'
                  : 'bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border-[var(--flux-border)] hover:border-[var(--flux-border-strong)]'
              } ${isGuest ? 'opacity-75' : ''}`}
            >
              {isGuest ? (
                <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : isExportingPdf ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {isExportingPdf ? 'Preparing...' : 'Export'}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                  exportMenuOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            <AnimatePresence>
              {exportMenuOpen && (
                <motion.div
                  role="menu"
                  aria-label="Export conversation options"
                  initial={{ opacity: 0, y: 6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ duration: 0.14, ease: DESIGN_TOKENS.motion.easeOutExpo }}
                  className="flux-popover-solid absolute right-0 mt-2 w-72 rounded-2xl p-1.5 z-50 bg-white dark:bg-[#0b1020] space-y-1"
                >
                  {onExportPdf && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setExportMenuOpen(false);
                        onExportPdf();
                      }}
                      className="w-full text-left flex items-start gap-2.5 px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-[#131c34] transition-colors flux-focus-ring cursor-pointer"
                    >
                      <span className="mt-0.5 p-1.5 rounded-lg bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border border-cyan-500/25 shrink-0">
                        <FileText className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Export PDF (AI + Human Readable)
                        </span>
                        <span className="block text-[11px] leading-snug text-slate-500 dark:text-slate-400 mt-0.5">
                          Selectable vector text, KaTeX math &amp; Mermaid SVGs
                        </span>
                      </span>
                    </button>
                  )}

                  {onExportMarkdown && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setExportMenuOpen(false);
                        onExportMarkdown();
                      }}
                      className="w-full text-left flex items-start gap-2.5 px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-[#131c34] transition-colors flux-focus-ring cursor-pointer"
                    >
                      <span className="mt-0.5 p-1.5 rounded-lg bg-violet-500/12 text-violet-700 dark:text-violet-300 border border-violet-500/25 shrink-0">
                        <FileCode2 className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Download Clean Markdown (.md)
                        </span>
                        <span className="block text-[11px] leading-snug text-slate-500 dark:text-slate-400 mt-0.5">
                          Zero-loss file for Study Brain or any AI tool
                        </span>
                      </span>
                    </button>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            if (isGuest) {
              onRequestGuestUnlock?.('Tools & Study Suite');
              return;
            }
            onToggleTools();
          }}
          aria-label={
            isGuest
              ? 'Tools locked in Guest Mode — Sign in to unlock'
              : toolsOpen
                ? 'Close Tools drawer'
                : 'Open Tools drawer'
          }
          aria-pressed={!isGuest && toolsOpen}
          title={
            isGuest
              ? 'Sign in with Google to unlock Tools, Study Brain, PDF Books & Mock Exams'
              : toolsOpen
                ? 'Close Tools drawer'
                : 'Open Tools drawer'
          }
          className={`flux-interactive inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium border flux-focus-ring cursor-pointer whitespace-nowrap shrink-0 ${
            !isGuest && toolsOpen
              ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-accent-ink)]'
              : 'bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border-[var(--flux-border)] hover:border-[var(--flux-border-strong)]'
          } ${isGuest ? 'opacity-75' : ''}`}
        >
          {isGuest ? (
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
          ) : toolsOpen ? (
            <PanelRightClose className="w-4 h-4" aria-hidden="true" />
          ) : (
            <PanelRightOpen className="w-4 h-4" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">Tools</span>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-pressed={theme === 'dark'}
          className="flux-interactive inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-border-strong)] flux-focus-ring cursor-pointer whitespace-nowrap shrink-0"
        >
          <AnimatePresence mode="wait" initial={false}>
            {theme === 'dark' ? (
              <motion.span
                key="dark-icon"
                initial={{ opacity: 0, rotate: -25 }}
                animate={{ opacity: 1, rotate: 0 }}
                exit={{ opacity: 0, rotate: 25 }}
                transition={{ duration: 0.16 }}
                className="inline-flex items-center gap-2"
              >
                <Sun className="w-4 h-4 text-amber-400" aria-hidden="true" />
                <span className="hidden sm:inline">Light</span>
              </motion.span>
            ) : (
              <motion.span
                key="light-icon"
                initial={{ opacity: 0, rotate: -25 }}
                animate={{ opacity: 1, rotate: 0 }}
                exit={{ opacity: 0, rotate: 25 }}
                transition={{ duration: 0.16 }}
                className="inline-flex items-center gap-2"
              >
                <Moon className="w-4 h-4 text-indigo-600" aria-hidden="true" />
                <span className="hidden sm:inline">Dark</span>
              </motion.span>
            )}
          </AnimatePresence>
        </button>
      </div>
    </header>
  );
}
