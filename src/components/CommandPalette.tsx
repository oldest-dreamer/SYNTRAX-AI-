import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  BookOpen,
  Brain,
  Code2,
  CornerDownLeft,
  Download,
  FileText,
  Globe,
  GraduationCap,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Trophy,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { AUTO_MODE, LAYERS, type WorkspaceModeId } from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import type { StudyBrainChatFileRef } from '../lib/chatApi';
import type { SavedThreadRecord } from '../lib/threadClient';
import { useTheme } from './ThemeContext';
import type { ToolTabId } from './ToolsDrawer';

type CommandGroupId = 'cores' | 'tools' | 'actions' | 'saved';

interface CommandItem {
  id: string;
  group: CommandGroupId;
  label: string;
  subtitle?: string;
  keywords: string;
  icon: typeof Sparkles;
  badge?: string;
  accentDot?: string;
  run: () => void;
}

const GROUP_LABELS: Record<CommandGroupId, string> = {
  cores: 'Switch Core',
  tools: 'Open Workspace Tools',
  actions: 'Quick Actions',
  saved: 'Your Saved Data',
};

const GROUP_ORDER: readonly CommandGroupId[] = ['cores', 'tools', 'actions', 'saved'];

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  activeMode: WorkspaceModeId;
  onSelectMode: (mode: WorkspaceModeId) => void;
  onOpenTool: (tab: ToolTabId) => void;
  onOpenSettings: () => void;
  onNewChat: () => void;
  canExportConversation: boolean;
  onExportMarkdown: () => void;
  threads: readonly SavedThreadRecord[];
  onSelectThread: (thread: SavedThreadRecord) => void;
  studyBrainFiles: readonly StudyBrainChatFileRef[];
  onAttachStudyBrainFile: (file: StudyBrainChatFileRef) => void;
  isAdmin?: boolean;
  onOpenAdminHealth?: () => void;
}

/**
 * Lightweight fuzzy scorer:
 * - Exact prefix match: highest score
 * - Contiguous substring match: strong score
 * - Ordered subsequence match: positive score favoring tighter spans
 * - Returns -1 if no match
 */
function fuzzyMatchScore(query: string, target: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const text = target.toLowerCase();
  const idx = text.indexOf(q);
  if (idx === 0) return 120;
  if (idx > 0) {
    const wordStart = text[idx - 1] === ' ' || text[idx - 1] === '/' || text[idx - 1] === '-';
    return wordStart ? 95 - Math.min(idx, 40) : 75 - Math.min(idx, 40);
  }

  let qi = 0;
  let score = 0;
  let lastMatch = -1;
  for (let ti = 0; ti < text.length && qi < q.length; ti++) {
    if (text[ti] === q[qi]) {
      score += lastMatch === ti - 1 ? 8 : 3;
      lastMatch = ti;
      qi += 1;
    }
  }
  return qi === q.length ? Math.max(1, score) : -1;
}

function getCoreDotColor(core: SavedThreadRecord['core']): string {
  switch (core) {
    case 'cod':
      return '#10b981';
    case 'nex':
      return '#8b5cf6';
    case 'core1':
    case 'auto':
    default:
      return '#22d3ee';
  }
}

export function CommandPalette({
  open,
  onClose,
  activeMode,
  onSelectMode,
  onOpenTool,
  onOpenSettings,
  onNewChat,
  canExportConversation,
  onExportMarkdown,
  threads,
  onSelectThread,
  studyBrainFiles,
  onAttachStudyBrainFile,
  isAdmin = false,
  onOpenAdminHealth,
}: CommandPaletteProps) {
  const { theme, toggleTheme } = useTheme();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      // 1. Switch Core
      {
        id: 'core-auto',
        group: 'cores',
        label: AUTO_MODE.displayName,
        subtitle: AUTO_MODE.domain,
        keywords: 'switch core auto smart router',
        icon: Sparkles,
        badge: activeMode === 'auto' ? 'Active' : undefined,
        run: () => onSelectMode('auto'),
      },
      {
        id: 'core-cse',
        group: 'cores',
        label: LAYERS.cse.displayName,
        subtitle: LAYERS.cse.domain,
        keywords: 'switch core engine syntrax cod cilo cse coding algorithms competitive programming',
        icon: Code2,
        badge: activeMode === 'cse' ? 'Active' : undefined,
        run: () => onSelectMode('cse'),
      },
      {
        id: 'core-study',
        group: 'cores',
        label: LAYERS.study.displayName,
        subtitle: LAYERS.study.domain,
        keywords: 'switch core engine syntrax std arther study math physics exam academic research',
        icon: BookOpen,
        badge: activeMode === 'study' ? 'Active' : undefined,
        run: () => onSelectMode('study'),
      },

      // 2. Open Workspace Tools
      {
        id: 'tool-codeforces',
        group: 'tools',
        label: 'Codeforces Coach',
        subtitle: 'Analyze handle ratings, weak tags & contest roadmap',
        keywords: 'tool codeforces coach cf competitive programming analyzer',
        icon: Trophy,
        run: () => onOpenTool('codeforces'),
      },
      {
        id: 'tool-github',
        group: 'tools',
        label: 'GitHub Reader',
        subtitle: 'Inspect public repository files and attach to chat',
        keywords: 'tool github reader repo code source',
        icon: Code2,
        run: () => onOpenTool('github'),
      },
      {
        id: 'tool-web',
        group: 'tools',
        label: 'Web Reader',
        subtitle: 'Extract clean article or docs text from any URL',
        keywords: 'tool web website reader url article docs',
        icon: Globe,
        run: () => onOpenTool('web'),
      },
      {
        id: 'tool-lab',
        group: 'tools',
        label: 'Code Lab',
        subtitle: 'Safe JS sandbox and algorithm dry-run workspace',
        keywords: 'tool code lab sandbox run javascript dry run',
        icon: Terminal,
        run: () => onOpenTool('lab'),
      },
      {
        id: 'tool-study-brain',
        group: 'tools',
        label: 'Study Brain (AI_STUDY_BRAIN)',
        subtitle: 'Upload PDFs, books & notes with full-book search',
        keywords: 'tool study brain vault pdf notes upload textbook',
        icon: Brain,
        run: () => onOpenTool('study_brain'),
      },
      {
        id: 'tool-study-suite',
        group: 'tools',
        label: 'Study Suite',
        subtitle: 'Generate Flashcards, Practice Quizzes & Exam Plans',
        keywords: 'tool study suite flashcards quiz exam planner',
        icon: GraduationCap,
        run: () => onOpenTool('study_suite'),
      },
      {
        id: 'tool-settings',
        group: 'tools',
        label: 'Settings & Learning Profile',
        subtitle: 'Custom instructions, language, coding style & plan usage',
        keywords: 'settings preferences learning profile custom instructions account',
        icon: Settings,
        run: () => onOpenSettings(),
      },

      // 3. Quick Actions
      {
        id: 'action-new-chat',
        group: 'actions',
        label: 'New Chat',
        subtitle: 'Start a fresh conversation thread',
        keywords: 'action new chat reset clear conversation',
        icon: Plus,
        run: () => onNewChat(),
      },
      ...(canExportConversation
        ? [
            {
              id: 'action-export-md',
              group: 'actions' as const,
              label: 'Export Current Thread (.md)',
              subtitle: 'Download this conversation as clean Markdown',
              keywords: 'action export download markdown md conversation thread',
              icon: Download,
              run: () => onExportMarkdown(),
            },
          ]
        : []),
      {
        id: 'action-toggle-theme',
        group: 'actions',
        label: theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        subtitle: `Currently using ${theme === 'dark' ? 'Dark' : 'Light'} mode`,
        keywords: 'action toggle theme dark light mode appearance',
        icon: theme === 'dark' ? Sun : Moon,
        run: () => toggleTheme(),
      },
    ];

    // 4. Your Saved Data: Recent Threads + AI_STUDY_BRAIN files
    for (const thread of threads.slice(0, 20)) {
      items.push({
        id: `thread-${thread.id}`,
        group: 'saved',
        label: thread.title,
        subtitle: thread.lastPreview
          ? `Thread · ${thread.lastPreview.slice(0, 80)}`
          : `Thread · ${thread.messageCount} message${thread.messageCount === 1 ? '' : 's'}`,
        keywords: `thread chat history saved ${thread.title} ${thread.lastPreview}`,
        icon: MessageSquare,
        badge: thread.pinned ? 'Pinned' : 'Thread',
        accentDot: getCoreDotColor(thread.core),
        run: () => onSelectThread(thread),
      });
    }

    for (const file of studyBrainFiles.slice(0, 25)) {
      const pageHint =
        file.pageCount && file.pageCount > 0 ? `${file.pageCount} pages` : file.fileType?.toUpperCase() || 'Note';
      const subtitleParts = ['Attach to chat', file.subjectTag, pageHint].filter(Boolean);
      items.push({
        id: `sb-${file.id ?? file.title}`,
        group: 'saved',
        label: file.title,
        subtitle: subtitleParts.join(' · '),
        keywords: `study brain file pdf note book attach ${file.title} ${file.subjectTag ?? ''}`,
        icon: FileText,
        badge: 'Study Brain',
        run: () => onAttachStudyBrainFile(file),
      });
    }

    return items;
  }, [
    activeMode,
    canExportConversation,
    isAdmin,
    onAttachStudyBrainFile,
    onExportMarkdown,
    onNewChat,
    onOpenAdminHealth,
    onOpenSettings,
    onOpenTool,
    onSelectMode,
    onSelectThread,
    studyBrainFiles,
    theme,
    threads,
    toggleTheme,
  ]);

  const { grouped, flatList } = useMemo(() => {
    const trimmed = query.trim();
    const byGroup = new Map<CommandGroupId, CommandItem[]>();
    for (const g of GROUP_ORDER) {
      byGroup.set(g, []);
    }

    if (!trimmed) {
      for (const item of allItems) {
        const bucket = byGroup.get(item.group)!;
        // Keep initial unfiltered list crisp: cap saved items at 10 until user searches
        if (item.group === 'saved' && bucket.length >= 10) {
          continue;
        }
        bucket.push(item);
      }
    } else {
      const scored: Array<{ item: CommandItem; score: number }> = [];
      for (const item of allItems) {
        const labelScore = fuzzyMatchScore(trimmed, item.label);
        const kwScore = fuzzyMatchScore(trimmed, `${item.label} ${item.subtitle ?? ''} ${item.keywords}`);
        const best = Math.max(labelScore > 0 ? labelScore + 25 : -1, kwScore);
        if (best > 0) {
          scored.push({ item, score: best });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      for (const { item } of scored) {
        byGroup.get(item.group)!.push(item);
      }
    }

    const sections = GROUP_ORDER.map((groupId) => ({
      groupId,
      label: GROUP_LABELS[groupId],
      items: byGroup.get(groupId) ?? [],
    })).filter((s) => s.items.length > 0);

    const flat: CommandItem[] = [];
    for (const section of sections) {
      flat.push(...section.items);
    }

    return { grouped: sections, flatList: flat };
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || flatList.length === 0) return;
    const clamped = Math.min(activeIndex, flatList.length - 1);
    if (clamped !== activeIndex) {
      setActiveIndex(clamped);
    }
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-index="${clamped}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, flatList.length, open]);

  function executeItem(item: CommandItem) {
    onClose();
    item.run();
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatList.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatList.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatList.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatList.length) % flatList.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = flatList[activeIndex];
      if (chosen) {
        executeItem(chosen);
      }
    }
  }

  let runningIndex = -1;

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] sm:pt-[12vh] px-4 pb-6"
          role="dialog"
          aria-modal="true"
          aria-label="Syntrax AI Command Palette"
        >
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/65 backdrop-blur-sm"
          />

          {/* Palette Surface */}
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -8 }}
            transition={{ duration: 0.16, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative w-full max-w-xl flux-glass-elevated rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[72vh]"
          >
            {/* Search Header */}
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--flux-border)] shrink-0">
              <Search
                className="w-4 h-4 text-[var(--flux-ink-muted)] shrink-0"
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Search cores, tools, actions, threads, or Study Brain..."
                aria-label="Search commands"
                className="flex-1 min-w-0 bg-transparent text-sm text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                className="px-2 py-0.5 rounded-md text-[11px] font-mono text-[var(--flux-ink-muted)] bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] hover:text-[var(--flux-ink-primary)] transition-colors cursor-pointer shrink-0"
              >
                ESC
              </button>
            </div>

            {/* Results List */}
            <div
              ref={listRef}
              role="listbox"
              aria-label="Command palette results"
              className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3"
            >
              {grouped.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-1">
                  <p className="text-sm font-medium text-[var(--flux-ink-primary)]">
                    No matching commands or saved items
                  </p>
                  <p className="text-xs text-[var(--flux-ink-muted)]">
                    Try searching for a core, tool name, thread title, or Study Brain file.
                  </p>
                </div>
              ) : (
                grouped.map((section) => (
                  <div key={section.groupId} className="space-y-1">
                    <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                      {section.label}
                    </div>
                    {section.items.map((item) => {
                      runningIndex += 1;
                      const itemIdx = runningIndex;
                      const isActive = itemIdx === activeIndex;
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          data-cmd-index={itemIdx}
                          onMouseEnter={() => setActiveIndex(itemIdx)}
                          onClick={() => executeItem(item)}
                          className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-ink-primary)] border border-[var(--flux-accent-border)]'
                              : 'border border-transparent text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)]'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                                isActive
                                  ? 'bg-[var(--flux-accent)]/15 text-[var(--flux-accent-ink)]'
                                  : 'bg-[var(--flux-surface-muted)] text-[var(--flux-ink-muted)]'
                              }`}
                            >
                              <Icon className="w-4 h-4" aria-hidden="true" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 min-w-0">
                                {item.accentDot && (
                                  <span
                                    className="w-2 h-2 rounded-full shrink-0"
                                    style={{ backgroundColor: item.accentDot }}
                                    aria-hidden="true"
                                  />
                                )}
                                <span className="text-sm font-medium text-[var(--flux-ink-primary)] truncate">
                                  {item.label}
                                </span>
                              </div>
                              {item.subtitle && (
                                <p className="text-xs text-[var(--flux-ink-muted)] truncate mt-0.5">
                                  {item.subtitle}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {item.badge && (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-muted)]">
                                {item.badge}
                              </span>
                            )}
                            {isActive && (
                              <CornerDownLeft
                                className="w-3.5 h-3.5 text-[var(--flux-accent-ink)]"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {/* Footer Keyboard Hints */}
            <div className="px-4 py-2.5 border-t border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/40 flex items-center justify-between gap-3 text-[11px] text-[var(--flux-ink-muted)] shrink-0">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 rounded bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[10px]">
                    ↑↓
                  </kbd>
                  <span>Navigate</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 rounded bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[10px]">
                    Enter
                  </kbd>
                  <span>Select</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 rounded bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[10px]">
                    Esc
                  </kbd>
                  <span>Close</span>
                </span>
              </div>
              <span className="hidden sm:inline font-mono text-[10px] opacity-80">
                Syntrax AI Quick Jump
              </span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
