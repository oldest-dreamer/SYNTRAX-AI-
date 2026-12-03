import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Code2,
  Infinity as InfinityIcon,
  Lock,
  LogIn,
  LogOut,
  MessageSquareDashed,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Shuffle,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  TIER_LIMITS,
  getModeDisplayName,
  type UserTier,
  type WorkspaceModeId,
} from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import type { GuestUsageState } from '../lib/guestSession';
import type { SavedThreadRecord, ThreadCoreId } from '../lib/threadClient';
import { useAuth } from './AuthContext';
import { FluxLogo } from './FluxLogo';

interface AppSidebarProps {
  activeMode: WorkspaceModeId;
  onSelectMode: (mode: WorkspaceModeId) => void;
  mobileDrawerOpen: boolean;
  onCloseMobileDrawer: () => void;
  desktopSidebarOpen?: boolean;
  onToggleDesktopSidebar?: () => void;
  displayName: string;
  tier: UserTier;
  isAdmin: boolean;
  previewOverride?: UserTier | null;
  dailyUsed?: number;
  dailyLimit?: number | null;
  onOpenSettings: () => void;
  onOpenSignIn: () => void;
  onOpenAdminHealth?: () => void;
  threads: readonly SavedThreadRecord[];
  threadsLoading?: boolean;
  activeThreadId: string | null;
  onSelectThread: (thread: SavedThreadRecord) => void;
  onNewChat: () => void;
  onTogglePinThread: (threadId: string, nextPinned: boolean) => Promise<void>;
  onRenameThread: (threadId: string, nextTitle: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
  isGuest?: boolean;
  guestUsage?: GuestUsageState;
  guestLocked?: boolean;
  onRequestGuestUnlock?: (featureLabel?: string) => void;
}

const MOBILE_ENGINE_IDS = ['auto', 'cse', 'study'] as const;

const MODE_ICONS: Record<(typeof MOBILE_ENGINE_IDS)[number], typeof Shuffle> = {
  auto: Shuffle,
  cse: Code2,
  study: BookOpen,
};

const CORE_DOT_STYLES: Record<ThreadCoreId, { color: string; label: string }> = {
  auto: { color: '#22D3EE', label: 'Auto' },
  cod: { color: '#10B981', label: 'Cod Cilo' },
  nex: { color: '#8B5CF6', label: 'Std Arther' },
  core1: { color: '#22D3EE', label: 'Auto' },
};

function formatRelativeTime(isoDate: string): string {
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) {
    return '';
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function SidebarContent({
  displayName,
  tier,
  isAdmin,
  previewOverride,
  dailyUsed,
  dailyLimit,
  onOpenSettings,
  onOpenSignIn,
  onOpenAdminHealth,
  onCloseDrawer,
  onCollapseDesktop,
  threads,
  threadsLoading,
  activeThreadId,
  onSelectThread,
  onNewChat,
  onTogglePinThread,
  onRenameThread,
  onDeleteThread,
  isGuest = false,
  guestUsage,
  guestLocked = false,
  onRequestGuestUnlock,
}: {
  displayName: string;
  tier: UserTier;
  isAdmin: boolean;
  previewOverride?: UserTier | null;
  dailyUsed?: number;
  dailyLimit?: number | null;
  onOpenSettings: () => void;
  onOpenSignIn: () => void;
  onOpenAdminHealth?: () => void;
  onCloseDrawer?: () => void;
  onCollapseDesktop?: () => void;
  threads: readonly SavedThreadRecord[];
  threadsLoading?: boolean;
  activeThreadId: string | null;
  onSelectThread: (thread: SavedThreadRecord) => void;
  onNewChat: () => void;
  onTogglePinThread: (threadId: string, nextPinned: boolean) => Promise<void>;
  onRenameThread: (threadId: string, nextTitle: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
  isGuest?: boolean;
  guestUsage?: GuestUsageState;
  guestLocked?: boolean;
  onRequestGuestUnlock?: (featureLabel?: string) => void;
}) {
  const { user, authActionPending, handleSignOut } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [mutatingThreadId, setMutatingThreadId] = useState<string | null>(null);

  const tierConfig = TIER_LIMITS[tier];
  const resolvedName =
    displayName.trim() ||
    (user?.isAnonymous ? 'Guest Session' : user?.displayName || 'Workspace Member');

  const initials = resolvedName
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  const { pinnedThreads, recentThreads } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? threads.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.lastPreview.toLowerCase().includes(q)
        )
      : threads;

    const pinned: SavedThreadRecord[] = [];
    const recent: SavedThreadRecord[] = [];
    for (const thread of filtered) {
      if (thread.pinned) {
        pinned.push(thread);
      } else {
        recent.push(thread);
      }
    }
    return { pinnedThreads: pinned, recentThreads: recent };
  }, [searchQuery, threads]);

  async function commitRename(threadId: string) {
    const clean = editingTitle.trim();
    if (!clean) {
      setEditingThreadId(null);
      return;
    }
    setMutatingThreadId(threadId);
    try {
      await onRenameThread(threadId, clean);
    } finally {
      setMutatingThreadId(null);
      setEditingThreadId(null);
    }
  }

  async function handlePinClick(thread: SavedThreadRecord) {
    setMutatingThreadId(thread.id);
    try {
      await onTogglePinThread(thread.id, !thread.pinned);
    } finally {
      setMutatingThreadId(null);
    }
  }

  async function handleConfirmDelete(threadId: string) {
    setMutatingThreadId(threadId);
    try {
      await onDeleteThread(threadId);
    } finally {
      setMutatingThreadId(null);
      setConfirmDeleteId(null);
    }
  }

  function renderThreadRow(thread: SavedThreadRecord) {
    const isActive = thread.id === activeThreadId;
    const isEditing = editingThreadId === thread.id;
    const isConfirmingDelete = confirmDeleteId === thread.id;
    const isMutating = mutatingThreadId === thread.id;
    const dot = CORE_DOT_STYLES[thread.core] ?? CORE_DOT_STYLES.auto;
    const relTime = formatRelativeTime(thread.updatedAt);

    if (isEditing) {
      return (
        <div
          key={thread.id}
          className="flex items-center gap-1 px-2 py-1.5 rounded-xl border border-[var(--flux-accent-border)] bg-[var(--flux-surface)]"
        >
          <input
            type="text"
            value={editingTitle}
            onChange={(e) => setEditingTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commitRename(thread.id);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditingThreadId(null);
              }
            }}
            maxLength={120}
            autoFocus
            aria-label="Rename conversation"
            className="min-w-0 flex-1 bg-transparent text-xs text-[var(--flux-ink-primary)] outline-none px-1 py-0.5"
          />
          <button
            type="button"
            onClick={() => void commitRename(thread.id)}
            disabled={isMutating}
            aria-label="Save thread title"
            className="p-1 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-[var(--flux-surface-muted)] cursor-pointer disabled:opacity-40"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setEditingThreadId(null)}
            aria-label="Cancel rename"
            className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    if (isConfirmingDelete) {
      return (
        <div
          key={thread.id}
          className="flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl border border-red-500/35 bg-red-500/10"
        >
          <span className="text-[11px] font-medium text-red-700 dark:text-red-300 truncate">
            Delete thread?
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void handleConfirmDelete(thread.id)}
              disabled={isMutating}
              className="px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteId(null)}
              className="px-2 py-0.5 rounded-lg text-[11px] font-medium text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        key={thread.id}
        className={`flux-tactile group relative flex items-center gap-2 pl-3 pr-2.5 py-2 rounded-xl border ${
          isActive
            ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-ink-primary)] shadow-[0_0_20px_-8px_rgba(0,240,255,0.52)]'
            : 'border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] hover:border-[var(--flux-accent-border)]'
        }`}
      >
        {isActive && (
          <span
            aria-hidden="true"
            className="flux-sidebar-active-bar absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full"
          />
        )}
        <button
          type="button"
          onClick={() => {
            setConfirmDeleteId(null);
            setEditingThreadId(null);
            onSelectThread(thread);
            onCloseDrawer?.();
          }}
          className="flex items-center gap-2 min-w-0 flex-1 text-left flux-focus-ring rounded-lg cursor-pointer"
          title={thread.title}
        >
          <span
            aria-label={dot.label}
            title={dot.label}
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: dot.color }}
          />
          <span className="text-xs font-medium truncate flex-1">{thread.title}</span>
        </button>

        {/* Relative timestamp (hidden on hover/focus-within to make room for quick actions) */}
        {relTime && (
          <span className="text-[10px] font-mono tabular-nums text-[var(--flux-ink-muted)] shrink-0 group-hover:hidden group-focus-within:hidden">
            {relTime}
          </span>
        )}

        {/* Per-thread actions: Pin/Unpin, Rename, Delete */}
        <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handlePinClick(thread);
            }}
            disabled={isMutating}
            aria-label={thread.pinned ? 'Unpin thread' : 'Pin thread'}
            title={thread.pinned ? 'Unpin' : 'Pin'}
            className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] transition-colors cursor-pointer disabled:opacity-40"
          >
            {thread.pinned ? (
              <PinOff className="w-3 h-3" />
            ) : (
              <Pin className="w-3 h-3" />
            )}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setConfirmDeleteId(null);
              setEditingThreadId(thread.id);
              setEditingTitle(thread.title);
            }}
            disabled={isMutating}
            aria-label="Rename thread"
            title="Rename"
            className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] transition-colors cursor-pointer disabled:opacity-40"
          >
            <Pencil className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setEditingThreadId(null);
              setConfirmDeleteId(thread.id);
            }}
            disabled={isMutating}
            aria-label="Delete thread"
            title="Delete"
            className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full justify-between">
      {/* Top: Brand Header + Full-Width + New Chat + Search */}
      <div className="shrink-0 p-4 pb-3 space-y-3">
        {/* Brand Header */}
        <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
          <FluxLogo size="md" />
          <div className="flex items-center gap-1">
            {onCollapseDesktop && (
              <button
                type="button"
                onClick={onCollapseDesktop}
                aria-label="Collapse Recent Threads sidebar"
                title="Hide sidebar"
                className="hidden md:inline-flex p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
            {onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                aria-label="Close navigation menu"
                className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer md:hidden"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Prominent Full-Width + New Chat Button */}
        <button
          type="button"
          disabled={guestLocked}
          onClick={() => {
            if (guestLocked) return;
            onNewChat();
            onCloseDrawer?.();
          }}
          aria-label="Start a new chat"
          className="flux-tactile w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-sm font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 flux-focus-ring cursor-pointer whitespace-nowrap shadow-[0_6px_24px_-6px_var(--flux-accent-glow)] disabled:opacity-45 disabled:cursor-not-allowed"
        >
          <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>New Chat</span>
        </button>

        {/* Search Threads Input (authenticated users only — Guests have zero saved history) */}
        {user && !isGuest && (
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-[var(--flux-ink-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search threads..."
              aria-label="Search saved threads"
              className="w-full pl-8 pr-7 py-2 rounded-xl text-xs bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)] transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Middle (Full Remaining Height): Scrollable Recent Threads */}
      <div className="flex-1 min-h-0 flex flex-col px-4 pb-4 overflow-y-auto space-y-2.5">
        <div className="flex items-center justify-between gap-2 px-1.5 pt-1 border-t border-[var(--flux-border)]/70">
          <div className="flex items-center gap-1.5 min-w-0 pt-1.5">
            <p className="text-xs font-medium text-[var(--flux-ink-muted)] truncate">
              {isGuest ? 'Session History' : 'Recent Threads'}
            </p>
            {!isGuest && (
              <span className="text-[11px] font-mono tabular-nums text-[var(--flux-ink-muted)]">
                {threads.length}
              </span>
            )}
          </div>
        </div>

        {isGuest ? (
          <div className="rounded-2xl border border-dashed border-[var(--flux-accent-border)] bg-[var(--flux-surface-muted)]/70 p-4 text-center space-y-2.5">
            <div className="w-8 h-8 mx-auto rounded-xl bg-[var(--flux-surface)] border border-[var(--flux-border)] flex items-center justify-center text-[var(--flux-accent)]">
              <Lock className="w-4 h-4" aria-hidden="true" />
            </div>
            <p className="text-xs font-semibold text-[var(--flux-ink-primary)]">
              Guest Mode
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--flux-ink-secondary)]">
              Guest Mode: Chat history is not saved. Sign in to save chats.
            </p>
            <button
              type="button"
              onClick={() => {
                onCloseDrawer?.();
                onOpenSignIn();
              }}
              className="w-full py-1.5 px-3 rounded-xl text-[11px] font-semibold bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border border-[var(--flux-accent-border)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              Sign in with Google
            </button>
          </div>
        ) : !user ? (
          <div className="rounded-2xl border border-dashed border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-4 text-center space-y-1.5">
            <div className="w-8 h-8 mx-auto rounded-xl bg-[var(--flux-surface)] border border-[var(--flux-border)] flex items-center justify-center text-[var(--flux-ink-muted)]">
              <MessageSquareDashed className="w-4 h-4" />
            </div>
            <p className="text-xs font-medium text-[var(--flux-ink-secondary)]">
              Cloud threads ready
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
              Sign in to save, pin, search, and resume conversations across sessions.
            </p>
          </div>
        ) : threadsLoading && threads.length === 0 ? (
          <div className="space-y-1.5 px-1" aria-label="Loading saved threads">
            <div className="h-9 rounded-xl bg-[var(--flux-surface-muted)]/70 animate-pulse" />
            <div className="h-9 rounded-xl bg-[var(--flux-surface-muted)]/50 animate-pulse" />
            <div className="h-9 rounded-xl bg-[var(--flux-surface-muted)]/40 animate-pulse" />
          </div>
        ) : threads.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/50 p-4 text-center space-y-1.5">
            <div className="w-8 h-8 mx-auto rounded-xl bg-[var(--flux-surface)] border border-[var(--flux-border)] flex items-center justify-center text-[var(--flux-ink-muted)]">
              <MessageSquareDashed className="w-4 h-4" />
            </div>
            <p className="text-xs font-medium text-[var(--flux-ink-secondary)]">
              No saved threads yet
            </p>
            <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
              Your conversations auto-save here after each reply.
            </p>
          </div>
        ) : pinnedThreads.length === 0 && recentThreads.length === 0 ? (
          <p className="px-2.5 py-4 text-center text-xs text-[var(--flux-ink-muted)]">
            No matching threads for "{searchQuery.trim()}".
          </p>
        ) : (
          <div className="space-y-3.5 pb-2">
            {pinnedThreads.length > 0 && (
              <div className="space-y-1">
                <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)] flex items-center gap-1">
                  <Pin className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>Pinned</span>
                </p>
                <div className="space-y-0.5">
                  {pinnedThreads.map(renderThreadRow)}
                </div>
              </div>
            )}

            {recentThreads.length > 0 && (
              <div className="space-y-1">
                {pinnedThreads.length > 0 && (
                  <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                    Recent
                  </p>
                )}
                <div className="space-y-0.5">
                  {recentThreads.map(renderThreadRow)}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer: Settings + Account / Sign-in + Live Admin / Free Quota Counter */}
      <div
        data-tour-id="tour-account"
        className="p-4 border-t border-[var(--flux-border)] space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          {isAdmin ? (
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap"
              style={{
                backgroundColor: 'var(--flux-accent-tint)',
                borderColor: 'var(--flux-accent-border)',
                color: 'var(--flux-accent-ink)',
              }}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--flux-accent)' }} />
              <span>{previewOverride === 'free' ? 'Admin (Free Preview)' : 'Admin'}</span>
              {previewOverride !== 'free' && (
                <InfinityIcon className="w-3.5 h-3.5 opacity-85 shrink-0" aria-label="Unlimited" />
              )}
            </span>
          ) : isGuest ? (
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border whitespace-nowrap"
              style={{
                backgroundColor: 'var(--flux-accent-tint)',
                borderColor: 'var(--flux-accent-border)',
                color: 'var(--flux-accent-ink)',
              }}
            >
              <span>Guest Mode</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border whitespace-nowrap"
              style={{
                backgroundColor: 'var(--flux-accent-tint)',
                borderColor: 'var(--flux-accent-border)',
                color: 'var(--flux-accent-ink)',
              }}
            >
              <span>{tierConfig.label} Tier</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              onCloseDrawer?.();
              if (isGuest) {
                onRequestGuestUnlock?.('Workspace Settings & Profile');
                return;
              }
              onOpenSettings();
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer whitespace-nowrap shrink-0"
          >
            {isGuest ? <Lock className="w-3.5 h-3.5" /> : <Settings className="w-3.5 h-3.5" />}
            <span>Settings</span>
          </button>
        </div>

        {/* Clean Guest Quota Indicator OR Free-Tier Remaining Quota Indicator */}
        {isGuest && guestUsage ? (
          <div
            className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold tabular-nums flex items-center justify-between gap-2 ${
              guestUsage.remaining <= 0
                ? 'border-rose-500/50 bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-200'
                : guestUsage.remaining <= 5
                  ? 'border-amber-500/50 bg-amber-50 dark:bg-amber-950 text-amber-800 dark:text-amber-200'
                  : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 text-[var(--flux-ink-secondary)]'
            }`}
          >
            <span className="truncate">
              Guest · {guestUsage.remaining} / {guestUsage.limit} left
            </span>
          </div>
        ) : (
          !isAdmin &&
          user &&
          (() => {
            const effectiveLimit =
              typeof dailyLimit === 'number'
                ? dailyLimit
                : TIER_LIMITS.free.dailyMessageLimit ?? 15;
            const used = typeof dailyUsed === 'number' ? dailyUsed : 0;
            const remainingCount = Math.max(0, effectiveLimit - used);
            const isExhausted = remainingCount === 0;
            return (
              <div
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium tabular-nums flex items-center justify-between gap-2 ${
                  isExhausted
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 text-[var(--flux-ink-secondary)]'
                }`}
              >
                <span className="truncate">
                  {remainingCount} / {effectiveLimit} free messages left today
                </span>
              </div>
            );
          })()
        )}

        {user ? (
          <div className="flex items-center gap-2.5 p-2.5 rounded-2xl bg-[var(--flux-surface-muted)]/75 border border-[var(--flux-border)]">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt={resolvedName}
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-xl object-cover border border-[var(--flux-border)] shrink-0"
              />
            ) : (
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center text-xs font-semibold shrink-0 border"
                style={{
                  backgroundColor: 'var(--flux-accent-tint)',
                  borderColor: 'var(--flux-accent-border)',
                  color: 'var(--flux-accent-ink)',
                }}
              >
                {initials || <UserRound className="w-4 h-4" />}
              </div>
            )}

            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-[var(--flux-ink-primary)] truncate">
                {resolvedName}
              </p>
              <p className="text-[11px] text-[var(--flux-ink-muted)] truncate">
                {user.isAnonymous ? 'Guest session' : user.email || 'Signed in'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              disabled={authActionPending === 'signout'}
              aria-label="Sign out"
              title="Sign out"
              className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] transition-colors flux-focus-ring cursor-pointer shrink-0 disabled:opacity-50"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              onCloseDrawer?.();
              onOpenSignIn();
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer whitespace-nowrap"
          >
            <LogIn className="w-4 h-4 shrink-0" />
            <span>Sign in / Guest</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function AppSidebar({
  activeMode,
  onSelectMode,
  mobileDrawerOpen,
  onCloseMobileDrawer,
  desktopSidebarOpen = true,
  onToggleDesktopSidebar,
  displayName,
  tier,
  isAdmin,
  previewOverride,
  dailyUsed,
  dailyLimit,
  onOpenSettings,
  onOpenSignIn,
  onOpenAdminHealth,
  threads,
  threadsLoading,
  activeThreadId,
  onSelectThread,
  onNewChat,
  onTogglePinThread,
  onRenameThread,
  onDeleteThread,
  isGuest = false,
  guestUsage,
  guestLocked = false,
  onRequestGuestUnlock,
}: AppSidebarProps) {
  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseMobileDrawer();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileDrawerOpen, onCloseMobileDrawer]);

  return (
    <>
      {/* Desktop Left Sidebar (>= 768px, collapsible anytime) */}
      {desktopSidebarOpen && (
        <aside className="hidden md:flex md:flex-col md:w-[276px] md:shrink-0 md:h-[100dvh] md:sticky md:top-0 flux-glass border-y-0 border-l-0 z-20">
          <SidebarContent
            displayName={displayName}
            tier={tier}
            isAdmin={isAdmin}
            previewOverride={previewOverride}
            dailyUsed={dailyUsed}
            dailyLimit={dailyLimit}
            onOpenSettings={onOpenSettings}
            onOpenSignIn={onOpenSignIn}
            onOpenAdminHealth={onOpenAdminHealth}
            onCollapseDesktop={onToggleDesktopSidebar}
            threads={threads}
            threadsLoading={threadsLoading}
            activeThreadId={activeThreadId}
            onSelectThread={onSelectThread}
            onNewChat={onNewChat}
            onTogglePinThread={onTogglePinThread}
            onRenameThread={onRenameThread}
            onDeleteThread={onDeleteThread}
            isGuest={isGuest}
            guestUsage={guestUsage}
            guestLocked={guestLocked}
            onRequestGuestUnlock={onRequestGuestUnlock}
          />
        </aside>
      )}

      {/* Mobile Slide-In Drawer (< 768px) */}
      <AnimatePresence>
        {mobileDrawerOpen && (
          <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={onCloseMobileDrawer}
              className="absolute inset-0 bg-slate-950/65 backdrop-blur-sm"
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.24, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="relative w-[292px] max-w-[85vw] h-[100dvh] flux-glass-elevated border-y-0 border-l-0 shadow-2xl"
            >
              <SidebarContent
                displayName={displayName}
                tier={tier}
                isAdmin={isAdmin}
                previewOverride={previewOverride}
                dailyUsed={dailyUsed}
                dailyLimit={dailyLimit}
                onOpenSettings={onOpenSettings}
                onOpenSignIn={onOpenSignIn}
                onOpenAdminHealth={onOpenAdminHealth}
                onCloseDrawer={onCloseMobileDrawer}
                threads={threads}
                threadsLoading={threadsLoading}
                activeThreadId={activeThreadId}
                onSelectThread={onSelectThread}
                onNewChat={onNewChat}
                onTogglePinThread={onTogglePinThread}
                onRenameThread={onRenameThread}
                onDeleteThread={onDeleteThread}
                isGuest={isGuest}
                guestUsage={guestUsage}
                guestLocked={guestLocked}
                onRequestGuestUnlock={onRequestGuestUnlock}
              />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Mobile Bottom Navigation Bar with safe-area padding (< 768px) */}
      <nav
        data-tour-id="tour-modes"
        aria-label="Mobile core switcher"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 flux-glass-elevated border-x-0 border-b-0 flux-safe-bottom"
      >
        <div className="grid grid-cols-3 gap-1 px-2 pt-1.5">
          {MOBILE_ENGINE_IDS.map((modeId) => {
            const Icon = MODE_ICONS[modeId];
            const isLockedInGuest = isGuest && modeId !== 'auto';
            const effectiveActiveMode = activeMode === 'wellness' ? 'auto' : activeMode;
            const isSelected = effectiveActiveMode === modeId;
            const fullLabel = getModeDisplayName(modeId);
            const compactLabel = fullLabel;

            return (
              <button
                key={modeId}
                type="button"
                onClick={() => {
                  if (isLockedInGuest) {
                    onRequestGuestUnlock?.(fullLabel);
                    return;
                  }
                  onSelectMode(modeId);
                }}
                aria-label={isLockedInGuest ? `${fullLabel} (Locked in Guest Mode)` : fullLabel}
                aria-current={isSelected ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 px-1 rounded-xl min-h-[44px] transition-colors flux-focus-ring cursor-pointer ${
                  isSelected
                    ? 'text-[var(--flux-accent-ink)]'
                    : isLockedInGuest
                      ? 'text-[var(--flux-ink-muted)] opacity-65'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                }`}
                style={
                  isSelected
                    ? {
                        backgroundColor: 'var(--flux-accent-tint)',
                      }
                    : undefined
                }
              >
                <span className="relative inline-flex items-center justify-center">
                  <Icon
                    className="w-4 h-4 shrink-0"
                    style={isSelected ? { color: 'var(--flux-accent)' } : undefined}
                  />
                  {isLockedInGuest && (
                    <Lock
                      className="w-2.5 h-2.5 absolute -top-1 -right-2 text-[var(--flux-ink-muted)]"
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span className="text-[11px] font-medium truncate max-w-full">
                  {compactLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
