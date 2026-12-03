import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { AiProviderId } from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import { useAuth } from './AuthContext';

type ProviderHealthStatus = 'ready' | 'cooling_down' | 'auth_blocked' | 'not_configured';

interface ActiveCooldownItem {
  key: string;
  provider: AiProviderId;
  model: string | null;
  scope: 'provider' | 'model';
  remainingSec: number;
  reason: string;
}

interface ModelHealthItem {
  model: string;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number | null;
  lastUsedAt: string | null;
  lastErrorReason: string | null;
  cooldownRemainingSec: number;
  cooldownReason: string | null;
}

interface ProviderHealthItem {
  provider: AiProviderId;
  label: string;
  configured: boolean;
  status: ProviderHealthStatus;
  cooldownRemainingSec: number;
  cooldownReason: string | null;
  activeCooldownCount: number;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number | null;
  lastUsedAt: string | null;
  lastErrorReason: string | null;
  models: ModelHealthItem[];
}

interface AdminHealthResponse {
  uptimeSec: number;
  providers: ProviderHealthItem[];
  activeCooldowns: ActiveCooldownItem[];
  totals: {
    requests: number;
    successes: number;
    failovers: number;
  };
  config: {
    premiumEnabled: boolean;
    freeDailyLimit: number;
    mode: string;
  };
}

export interface AdminHealthModalProps {
  open: boolean;
  onClose: () => void;
  isAdmin: boolean;
}

function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  if (safe < 60) {
    return `${safe}s`;
  }
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

function formatRelativeLastUsed(isoDate: string | null): string {
  if (!isoDate) return 'Unused';
  const ts = Date.parse(isoDate);
  if (Number.isNaN(ts)) return 'Unused';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

export function AdminHealthModal({ open, onClose, isAdmin }: AdminHealthModalProps) {
  const { getVerifiedIdToken } = useAuth();
  const [data, setData] = useState<AdminHealthResponse | null>(null);
  const [fetchedAtMs, setFetchedAtMs] = useState<number>(Date.now());
  const [tickNowMs, setTickNowMs] = useState<number>(Date.now());
  const [loading, setLoading] = useState(false);
  const [resettingTarget, setResettingTarget] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchHealthSnapshot = useCallback(
    async (silent = false) => {
      if (!isAdmin) return;
      if (!silent) {
        setLoading(true);
      }
      setErrorMsg(null);
      try {
        const token = await getVerifiedIdToken();
        if (!token) {
          throw new Error('Sign in with your verified Admin account to inspect provider health.');
        }
        const res = await fetch('/api/admin/health', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
          cache: 'no-store',
        });

        const payload = (await res.json().catch(() => ({}))) as Partial<AdminHealthResponse> & {
          error?: string;
          message?: string;
        };

        if (!res.ok) {
          throw new Error(payload.error || payload.message || `Health check failed (${res.status}).`);
        }

        if (mountedRef.current && payload.providers) {
          const now = Date.now();
          setData(payload as AdminHealthResponse);
          setFetchedAtMs(now);
          setTickNowMs(now);
        }
      } catch (err) {
        if (mountedRef.current) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load provider health.');
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [getVerifiedIdToken, isAdmin]
  );

  const handleResetCooldowns = useCallback(
    async (provider?: AiProviderId) => {
      if (!isAdmin) return;
      const targetKey = provider ?? 'all';
      setResettingTarget(targetKey);
      setErrorMsg(null);
      setStatusNotice(null);

      try {
        const token = await getVerifiedIdToken();
        if (!token) {
          throw new Error('Admin authentication token unavailable.');
        }
        const res = await fetch('/api/admin/reset-cooldowns', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(provider ? { provider } : {}),
        });

        const payload = (await res.json().catch(() => ({}))) as Partial<AdminHealthResponse> & {
          error?: string;
          message?: string;
        };

        if (!res.ok) {
          throw new Error(payload.error || payload.message || `Cooldown reset failed (${res.status}).`);
        }

        if (mountedRef.current && payload.providers) {
          const now = Date.now();
          setData(payload as AdminHealthResponse);
          setFetchedAtMs(now);
          setTickNowMs(now);
          setStatusNotice(
            provider
              ? `Cleared active cooldowns for ${provider}.`
              : 'Cleared all active provider and model cooldowns.'
          );
        }
      } catch (err) {
        if (mountedRef.current) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to reset cooldowns.');
        }
      } finally {
        if (mountedRef.current) {
          setResettingTarget(null);
        }
      }
    },
    [getVerifiedIdToken, isAdmin]
  );

  // Initial fetch + 10s auto-refresh while open
  useEffect(() => {
    if (!open || !isAdmin) return;
    setStatusNotice(null);
    void fetchHealthSnapshot(false);

    const refreshInterval = window.setInterval(() => {
      void fetchHealthSnapshot(true);
    }, 10_000);

    return () => {
      window.clearInterval(refreshInterval);
    };
  }, [fetchHealthSnapshot, isAdmin, open]);

  // Smooth 1s local ticker for uptime & active cooldown countdowns
  useEffect(() => {
    if (!open || !isAdmin) return;
    const tick = window.setInterval(() => {
      setTickNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(tick);
  }, [isAdmin, open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const elapsedSinceFetchSec = Math.max(0, Math.floor((tickNowMs - fetchedAtMs) / 1000));
  const liveUptimeSec = data ? data.uptimeSec + elapsedSinceFetchSec : 0;

  const liveActiveCooldowns = (data?.activeCooldowns ?? [])
    .map((cd) => ({
      ...cd,
      remainingSec: Math.max(0, cd.remainingSec - elapsedSinceFetchSec),
    }))
    .filter((cd) => cd.remainingSec > 0);

  const liveProviders = (data?.providers ?? []).map((p) => {
    const remainingSec = Math.max(0, p.cooldownRemainingSec - elapsedSinceFetchSec);
    const providerCds = liveActiveCooldowns.filter((cd) => cd.provider === p.provider);
    let liveStatus: ProviderHealthStatus = p.status;
    if (!p.configured) {
      liveStatus = 'not_configured';
    } else if (remainingSec === 0 && providerCds.length === 0) {
      liveStatus = 'ready';
    }
    return {
      ...p,
      status: liveStatus,
      cooldownRemainingSec: remainingSec,
      activeCooldownCount: providerCds.length,
    };
  });

  const configuredCount = liveProviders.filter((p) => p.configured).length;

  return (
    <AnimatePresence>
      {open && isAdmin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="flux-admin-health-title"
        >
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
          />

          {/* Modal Surface */}
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative w-full max-w-4xl max-h-[90vh] flux-glass-elevated rounded-3xl shadow-2xl overflow-hidden flex flex-col"
          >
            {/* Header */}
            <div className="px-5 sm:px-6 py-4 border-b border-[var(--flux-border)] flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-9 h-9 rounded-2xl flex items-center justify-center border shrink-0"
                  style={{
                    backgroundColor: 'var(--flux-accent-tint)',
                    borderColor: 'var(--flux-accent-border)',
                    color: 'var(--flux-accent-ink)',
                  }}
                >
                  <Activity className="w-4.5 h-4.5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2
                      id="flux-admin-health-title"
                      className="text-base sm:text-lg font-semibold text-[var(--flux-ink-primary)] truncate"
                    >
                      Provider Health & Diagnostics
                    </h2>
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide border shrink-0"
                      style={{
                        backgroundColor: 'var(--flux-accent-tint)',
                        borderColor: 'var(--flux-accent-border)',
                        color: 'var(--flux-accent-ink)',
                      }}
                    >
                      <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                      Admin Only
                    </span>
                  </div>
                  <p className="text-xs text-[var(--flux-ink-muted)] mt-0.5">
                    Live telemetry across all {liveProviders.length || 8} AI providers · Auto-refreshes every 10s
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void fetchHealthSnapshot(false)}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)] transition-colors flux-focus-ring cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Refresh</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleResetCooldowns()}
                  disabled={resettingTarget !== null || liveActiveCooldowns.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors flux-focus-ring cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: 'var(--flux-accent-tint)',
                    borderColor: 'var(--flux-accent-border)',
                    color: 'var(--flux-accent-ink)',
                  }}
                >
                  <RotateCcw
                    className={`w-3.5 h-3.5 ${resettingTarget === 'all' ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Reset All Cooldowns</span>
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close Provider Health Dashboard"
                  className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                >
                  <X className="w-4.5 h-4.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
              {errorMsg && (
                <div className="rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-500 dark:text-rose-300 flex items-center gap-2.5">
                  <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {statusNotice && (
                <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{statusNotice}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setStatusNotice(null)}
                    className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {/* Top Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 px-4 py-3">
                  <div className="text-[11px] font-medium text-[var(--flux-ink-muted)]">
                    Server Uptime
                  </div>
                  <div className="mt-1 text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                    {data ? formatDuration(liveUptimeSec) : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--flux-ink-muted)]">
                    {configuredCount}/{liveProviders.length || 8} providers wired
                  </div>
                </div>

                <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 px-4 py-3">
                  <div className="text-[11px] font-medium text-[var(--flux-ink-muted)]">
                    Total Requests
                  </div>
                  <div className="mt-1 text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                    {data ? data.totals.requests : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {data ? `${data.totals.successes} completed` : 'Loading...'}
                  </div>
                </div>

                <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 px-4 py-3">
                  <div className="text-[11px] font-medium text-[var(--flux-ink-muted)]">
                    Total Failovers
                  </div>
                  <div className="mt-1 text-base font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
                    {data ? data.totals.failovers : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--flux-ink-muted)] tabular-nums">
                    {liveActiveCooldowns.length} active cooldown
                    {liveActiveCooldowns.length === 1 ? '' : 's'}
                  </div>
                </div>

                <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/55 px-4 py-3">
                  <div className="text-[11px] font-medium text-[var(--flux-ink-muted)]">
                    Active Tier Config
                  </div>
                  <div className="mt-1 text-xs font-semibold leading-snug text-[var(--flux-ink-primary)]">
                    {data
                      ? `Free: ${data.config.freeDailyLimit}/day · Premium: ${
                          data.config.premiumEnabled ? 'Enabled' : 'Disabled'
                        } · Admin: Unlimited`
                      : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--flux-ink-muted)] font-mono">
                    {data ? `mode: ${data.config.mode}` : ''}
                  </div>
                </div>
              </div>

              {/* Provider Status Grid */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                    AI Providers ({liveProviders.length || 8})
                  </h3>
                  <span className="text-[11px] text-[var(--flux-ink-muted)]">
                    Metrics since server boot
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {liveProviders.map((item) => {
                    const hasCooldown =
                      item.cooldownRemainingSec > 0 || item.activeCooldownCount > 0;

                    let badgeClasses =
                      'bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/25';
                    let badgeText = 'Not Configured';
                    let BadgeIcon = Clock;

                    if (item.status === 'ready') {
                      badgeClasses =
                        'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
                      badgeText = 'Ready';
                      BadgeIcon = CheckCircle2;
                    } else if (item.status === 'cooling_down') {
                      badgeClasses =
                        'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35';
                      badgeText = `Cooling Down · ${formatDuration(item.cooldownRemainingSec)}`;
                      BadgeIcon = Clock;
                    } else if (item.status === 'auth_blocked') {
                      badgeClasses =
                        'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35';
                      badgeText = `Billing/Auth Blocked · ${formatDuration(item.cooldownRemainingSec)}`;
                      BadgeIcon = AlertTriangle;
                    }

                    return (
                      <div
                        key={item.provider}
                        className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface)]/80 p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-[var(--flux-ink-primary)] truncate">
                                {item.label}
                              </div>
                              <div className="text-[11px] font-mono text-[var(--flux-ink-muted)]">
                                {item.provider}
                              </div>
                            </div>

                            {hasCooldown && (
                              <button
                                type="button"
                                onClick={() => void handleResetCooldowns(item.provider)}
                                disabled={resettingTarget !== null}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-border-strong)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                                title={`Clear active cooldowns for ${item.label}`}
                              >
                                <RotateCcw
                                  className={`w-3 h-3 ${
                                    resettingTarget === item.provider ? 'animate-spin' : ''
                                  }`}
                                  aria-hidden="true"
                                />
                                <span>Reset</span>
                              </button>
                            )}
                          </div>

                          <div
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border tabular-nums ${badgeClasses}`}
                          >
                            <BadgeIcon className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>{badgeText}</span>
                          </div>
                        </div>

                        <div className="pt-2.5 border-t border-[var(--flux-border)]/70 space-y-1.5 text-xs">
                          <div className="flex items-center justify-between gap-2 tabular-nums">
                            <span className="text-[var(--flux-ink-muted)]">Requests (OK / Fail)</span>
                            <span className="font-mono font-medium text-[var(--flux-ink-primary)]">
                              <span className="text-emerald-600 dark:text-emerald-400">
                                {item.successCount}
                              </span>
                              <span className="opacity-50"> / </span>
                              <span
                                className={
                                  item.failureCount > 0
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-[var(--flux-ink-muted)]'
                                }
                              >
                                {item.failureCount}
                              </span>
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2 tabular-nums">
                            <span className="text-[var(--flux-ink-muted)]">Avg Latency</span>
                            <span className="font-mono text-[var(--flux-ink-primary)]">
                              {item.avgLatencyMs !== null ? `${item.avgLatencyMs} ms` : '—'}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[var(--flux-ink-muted)]">Last Used</span>
                            <span className="text-[11px] text-[var(--flux-ink-secondary)]">
                              {formatRelativeLastUsed(item.lastUsedAt)}
                            </span>
                          </div>

                          {(item.cooldownReason || item.lastErrorReason) && (
                            <div className="flex items-center justify-between gap-2 pt-1">
                              <span className="text-[var(--flux-ink-muted)] shrink-0">
                                Last Reason
                              </span>
                              <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300 truncate max-w-[165px]">
                                {item.cooldownReason ?? item.lastErrorReason}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Active Cooldowns Table */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--flux-ink-muted)]">
                    Active Cooldowns ({liveActiveCooldowns.length})
                  </h3>
                </div>

                {liveActiveCooldowns.length === 0 ? (
                  <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/40 px-4 py-5 text-center text-xs text-[var(--flux-ink-muted)]">
                    All configured providers and models are clear — no active cooldowns right now.
                  </div>
                ) : (
                  <div className="rounded-2xl border border-[var(--flux-border)] overflow-hidden bg-[var(--flux-surface)]/75">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 text-[11px] font-semibold text-[var(--flux-ink-muted)]">
                            <th className="py-2.5 px-3.5">Target</th>
                            <th className="py-2.5 px-3">Scope</th>
                            <th className="py-2.5 px-3">Reason</th>
                            <th className="py-2.5 px-3 text-right">Remaining</th>
                            <th className="py-2.5 px-3.5 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--flux-border)]/70">
                          {liveActiveCooldowns.map((cd) => (
                            <tr key={`${cd.scope}:${cd.key}`}>
                              <td className="py-2.5 px-3.5 font-mono text-[var(--flux-ink-primary)] whitespace-nowrap">
                                {cd.key}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                                    cd.scope === 'provider'
                                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                  }`}
                                >
                                  {cd.scope === 'provider' ? 'Provider-wide' : 'Model'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--flux-ink-secondary)] whitespace-nowrap">
                                {cd.reason}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[var(--flux-ink-primary)] whitespace-nowrap">
                                {formatDuration(cd.remainingSec)}
                              </td>
                              <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => void handleResetCooldowns(cd.provider)}
                                  disabled={resettingTarget !== null}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                  <span>Reset</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
