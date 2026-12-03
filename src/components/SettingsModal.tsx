import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Infinity as InfinityIcon,
  Lock,
  Moon,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { PreferredLanguageOption, UserTier } from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import {
  MAX_CUSTOM_INSTRUCTIONS_CHARS,
  MAX_DISPLAY_NAME_CHARS,
  MAX_ROLE_CHARS,
  PROFILE_CODING_LANGUAGE_OPTIONS,
  PROFILE_EXPLANATION_STYLE_OPTIONS,
  PROFILE_LANGUAGE_OPTIONS,
  preferredLanguageToProfileLanguage,
  profileLanguageToPreferredLanguage,
  sanitizeCustomInstructions,
  sanitizeSingleLineText,
  type ProfileCodingLanguage,
  type ProfileExplanationStyle,
  type ProfileResponseLanguage,
  type UserLearningProfile,
} from '../lib/profileClient';
import { useTheme } from './ThemeContext';

export interface SettingsTierSummary {
  tier: UserTier;
  isAdmin: boolean;
  previewOverride?: UserTier | null;
  dailyUsed: number;
  dailyLimit: number | null;
  remaining: number | null;
  premiumEnabled: boolean;
  canPreviewTiers: boolean;
}

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  displayName: string;
  preferredLanguage: PreferredLanguageOption;
  learningProfile: UserLearningProfile;
  tierSummary: SettingsTierSummary | null;
  onSwitchPreviewTier?: (target: UserTier | 'reset') => Promise<void>;
  onSavePreferences: (prefs: {
    displayName: string;
    preferredLanguage: PreferredLanguageOption;
    learningProfile: UserLearningProfile;
  }) => Promise<void>;
  onReplayTour: () => void;
}

function UsageProgressRing({
  dailyUsed,
  dailyLimit,
  isAdmin,
}: {
  dailyUsed: number;
  dailyLimit: number | null;
  isAdmin: boolean;
}) {
  const radius = 24;
  const circumference = 2 * Math.PI * radius;
  const isUnlimited = dailyLimit === null;
  const ratio = isUnlimited ? 1 : Math.min(1, dailyUsed / Math.max(1, dailyLimit));
  const strokeDashoffset = circumference * (1 - ratio);

  return (
    <div className="relative w-16 h-16 shrink-0 flex items-center justify-center">
      <svg className="w-16 h-16 -rotate-90" viewBox="0 0 60 60" aria-hidden="true">
        <circle
          cx="30"
          cy="30"
          r={radius}
          fill="none"
          stroke="var(--flux-border-strong)"
          strokeWidth="4.5"
        />
        <circle
          cx="30"
          cy="30"
          r={radius}
          fill="none"
          stroke="var(--flux-accent)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        {isUnlimited ? (
          <InfinityIcon className="w-4 h-4 text-[var(--flux-accent-ink)]" aria-label="Unlimited" />
        ) : (
          <span className="text-xs font-semibold font-mono tabular-nums text-[var(--flux-ink-primary)]">
            {dailyUsed}/{dailyLimit}
          </span>
        )}
        <span className="text-[9px] uppercase tracking-wider text-[var(--flux-ink-muted)]">
          {isAdmin && isUnlimited ? 'Admin' : isUnlimited ? 'Pro' : 'Today'}
        </span>
      </div>
    </div>
  );
}

export function SettingsModal({
  open,
  onClose,
  displayName,
  preferredLanguage,
  learningProfile,
  tierSummary,
  onSwitchPreviewTier,
  onSavePreferences,
  onReplayTour,
}: SettingsModalProps) {
  const { theme, setTheme } = useTheme();
  const [draftName, setDraftName] = useState(displayName);
  const [draftRole, setDraftRole] = useState(learningProfile.role);
  const [draftProfileLang, setDraftProfileLang] = useState<ProfileResponseLanguage>(
    learningProfile.language
  );
  const [draftCodingLang, setDraftCodingLang] = useState<ProfileCodingLanguage>(
    learningProfile.codingLanguage
  );
  const [draftStyle, setDraftStyle] = useState<ProfileExplanationStyle>(
    learningProfile.explanationStyle
  );
  const [draftCustomInstructions, setDraftCustomInstructions] = useState(
    learningProfile.customInstructions
  );
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [switchingTier, setSwitchingTier] = useState(false);

  useEffect(() => {
    if (open) {
      setDraftName(displayName || learningProfile.displayName);
      setDraftRole(learningProfile.role);
      setDraftProfileLang(
        learningProfile.language || preferredLanguageToProfileLanguage(preferredLanguage)
      );
      setDraftCodingLang(learningProfile.codingLanguage);
      setDraftStyle(learningProfile.explanationStyle);
      setDraftCustomInstructions(learningProfile.customInstructions);
      setSavedNotice(false);
      setSaveError(null);
    }
  }, [open, displayName, preferredLanguage, learningProfile]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    try {
      const cleanName = sanitizeSingleLineText(draftName, MAX_DISPLAY_NAME_CHARS);
      const cleanRole = sanitizeSingleLineText(draftRole, MAX_ROLE_CHARS);
      const cleanInstructions = sanitizeCustomInstructions(draftCustomInstructions);
      const mappedPreferredLang = profileLanguageToPreferredLanguage(draftProfileLang);

      const nextLearningProfile: UserLearningProfile = {
        displayName: cleanName,
        role: cleanRole,
        language: draftProfileLang,
        codingLanguage: draftCodingLang,
        explanationStyle: draftStyle,
        customInstructions: cleanInstructions,
      };

      await onSavePreferences({
        displayName: cleanName,
        preferredLanguage: mappedPreferredLang,
        learningProfile: nextLearningProfile,
      });
      setSavedNotice(true);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Could not save settings. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handlePreviewToggle(target: UserTier | 'reset') {
    if (!onSwitchPreviewTier) return;
    setSwitchingTier(true);
    try {
      await onSwitchPreviewTier(target);
    } finally {
      setSwitchingTier(false);
    }
  }

  const effectiveTier = tierSummary?.tier ?? 'free';
  const isAdmin = Boolean(tierSummary?.isAdmin);
  const dailyUsed = tierSummary?.dailyUsed ?? 0;
  const dailyLimit = tierSummary ? tierSummary.dailyLimit : 15;
  const premiumEnabled = Boolean(tierSummary?.premiumEnabled);
  const canPreviewTiers = Boolean(tierSummary?.canPreviewTiers);
  const instructionLength = draftCustomInstructions.length;

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="flux-settings-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="absolute inset-0 bg-slate-950/65 backdrop-blur-sm"
            onClick={onClose}
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="relative w-full max-w-xl flux-glass-elevated rounded-2xl p-6 sm:p-7 shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="flux-settings-title"
                  className="text-xl font-semibold tracking-tight text-[var(--flux-ink-primary)]"
                >
                  Workspace Settings
                </h2>
                <p className="text-sm text-[var(--flux-ink-secondary)] mt-1">
                  Personalize your Learning Profile, plan usage, theme, and guided tour.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close settings"
                className="p-2 rounded-xl text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Plan & Daily Usage Ring */}
            <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/60 p-4 space-y-3.5">
              <div className="flex items-center gap-4">
                <UsageProgressRing
                  dailyUsed={dailyUsed}
                  dailyLimit={dailyLimit}
                  isAdmin={isAdmin}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-semibold text-[var(--flux-ink-primary)]">
                      {isAdmin
                        ? tierSummary?.previewOverride === 'free'
                          ? 'Admin (Previewing Free Tier)'
                          : 'Admin · Unlimited Access'
                        : effectiveTier === 'premium'
                          ? 'Premium Plan'
                          : 'Free Tier'}
                    </p>
                    {isAdmin && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border border-[var(--flux-accent-border)]">
                        <ShieldCheck className="w-3 h-3" />
                        Verified
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--flux-ink-secondary)] leading-relaxed">
                    {dailyLimit === null
                      ? 'Unlimited daily messages · 8,192 output tokens · Full Syntrax deep reasoning.'
                      : `${Math.max(0, dailyLimit - dailyUsed)} of ${dailyLimit} daily messages remaining · 250 EN / 650 BN max tokens.`}
                  </p>
                </div>
              </div>

              {/* Premium Coming Soon Card (shown for non-admins when PREMIUM_ENABLED !== true) */}
              {!isAdmin && (
                <div className="pt-3 border-t border-[var(--flux-border)] flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                      Syntrax AI Premium
                    </p>
                    <p className="text-[11px] text-[var(--flux-ink-muted)]">
                      Unlimited messages, 8,192-token deep code output, and full Syntrax neural reasoning.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!premiumEnabled}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border border-[var(--flux-border)] bg-[var(--flux-surface)] text-[var(--flux-ink-muted)] whitespace-nowrap shrink-0 disabled:opacity-65 disabled:cursor-not-allowed"
                  >
                    <Lock className="w-3 h-3" aria-hidden="true" />
                    <span>{premiumEnabled ? 'Upgrade' : 'Coming Soon'}</span>
                  </button>
                </div>
              )}

              {/* Admin-only Demo Tier Preview Toggle */}
              {canPreviewTiers && onSwitchPreviewTier && (
                <div className="pt-3 border-t border-[var(--flux-border)] flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
                      Admin Tier Preview (DEMO_MODE)
                    </p>
                    <p className="text-[11px] text-[var(--flux-ink-muted)]">
                      Temporarily test the Free tier cap &amp; concise prompt without changing accounts.
                    </p>
                  </div>
                  <div className="inline-flex rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface)] p-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={switchingTier}
                      onClick={() => void handlePreviewToggle('free')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                        tierSummary?.previewOverride === 'free'
                          ? 'bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)]'
                          : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
                      }`}
                    >
                      Free
                    </button>
                    <button
                      type="button"
                      disabled={switchingTier}
                      onClick={() => void handlePreviewToggle('reset')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                        !tierSummary?.previewOverride
                          ? 'bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)]'
                          : 'text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
                      }`}
                    >
                      Admin
                    </button>
                  </div>
                </div>
              )}
            </div>

            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Learning Profile Section */}
              <div className="rounded-2xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/35 p-4 space-y-4">
                <div className="flex items-center gap-2">
                  <Sparkles
                    className="w-4 h-4 text-[var(--flux-accent-ink)] shrink-0"
                    aria-hidden="true"
                  />
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--flux-ink-primary)]">
                      Learning Profile
                    </h3>
                    <p className="text-[11px] text-[var(--flux-ink-muted)]">
                      Saved to your account and applied automatically to Chat &amp; Study Suite.
                    </p>
                  </div>
                </div>

                {/* Display Name & Role */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="settings-display-name"
                      className="block text-xs font-medium text-[var(--flux-ink-primary)]"
                    >
                      Display name
                    </label>
                    <input
                      id="settings-display-name"
                      type="text"
                      maxLength={MAX_DISPLAY_NAME_CHARS}
                      value={draftName}
                      onChange={(e) => {
                        setDraftName(e.target.value);
                        setSavedNotice(false);
                      }}
                      placeholder="How should Syntrax AI address you?"
                      className="w-full px-3 py-2 text-sm rounded-xl bg-[var(--flux-surface)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] border border-[var(--flux-border)] flux-focus-ring"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="settings-learner-role"
                      className="block text-xs font-medium text-[var(--flux-ink-primary)]"
                    >
                      Role / Background <span className="text-[var(--flux-ink-muted)] font-normal">(optional)</span>
                    </label>
                    <input
                      id="settings-learner-role"
                      type="text"
                      maxLength={MAX_ROLE_CHARS}
                      value={draftRole}
                      onChange={(e) => {
                        setDraftRole(e.target.value);
                        setSavedNotice(false);
                      }}
                      placeholder='e.g., "CSE Undergrad" or "HSC Candidate"'
                      className="w-full px-3 py-2 text-sm rounded-xl bg-[var(--flux-surface)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] border border-[var(--flux-border)] flux-focus-ring"
                    />
                  </div>
                </div>

                {/* Preferred Response Language */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[var(--flux-ink-primary)]">
                    Preferred Response Language
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {PROFILE_LANGUAGE_OPTIONS.map((opt) => {
                      const selected = draftProfileLang === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setDraftProfileLang(opt.value);
                            setSavedNotice(false);
                          }}
                          className={`p-2.5 rounded-xl text-left border transition-colors flux-focus-ring cursor-pointer ${
                            selected
                              ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-ink-primary)]'
                              : 'bg-[var(--flux-surface)] border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:border-[var(--flux-border-strong)]'
                          }`}
                        >
                          <div
                            className={`text-xs font-semibold ${
                              opt.value === 'Bangla (বাংলা)' ? 'font-bangla' : ''
                            }`}
                          >
                            {opt.label}
                          </div>
                          <div className="text-[11px] text-[var(--flux-ink-muted)] mt-0.5 leading-snug">
                            {opt.hint}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Primary Coding Language (for Cod Cilo) */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[var(--flux-ink-primary)]">
                    Primary Coding Language{' '}
                    <span className="text-[var(--flux-ink-muted)] font-normal">(Cod Cilo)</span>
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {PROFILE_CODING_LANGUAGE_OPTIONS.map((lang) => {
                      const selected = draftCodingLang === lang;
                      return (
                        <button
                          key={lang}
                          type="button"
                          onClick={() => {
                            setDraftCodingLang(lang);
                            setSavedNotice(false);
                          }}
                          className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors flux-focus-ring cursor-pointer ${
                            selected
                              ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-accent-ink)]'
                              : 'bg-[var(--flux-surface)] border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:border-[var(--flux-border-strong)]'
                          }`}
                        >
                          {lang}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Explanation Style */}
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-[var(--flux-ink-primary)]">
                    Explanation Style
                  </span>
                  <div className="grid grid-cols-1 gap-2">
                    {PROFILE_EXPLANATION_STYLE_OPTIONS.map((opt) => {
                      const selected = draftStyle === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setDraftStyle(opt.value);
                            setSavedNotice(false);
                          }}
                          className={`px-3 py-2.5 rounded-xl text-left border transition-colors flux-focus-ring cursor-pointer flex items-center justify-between gap-3 ${
                            selected
                              ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-ink-primary)]'
                              : 'bg-[var(--flux-surface)] border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:border-[var(--flux-border-strong)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--flux-ink-primary)]">
                              {opt.label}
                            </div>
                            <div className="text-[11px] text-[var(--flux-ink-muted)] mt-0.5">
                              {opt.hint}
                            </div>
                          </div>
                          {selected && (
                            <Check
                              className="w-4 h-4 text-[var(--flux-accent-ink)] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Instructions */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="settings-custom-instructions"
                      className="block text-xs font-medium text-[var(--flux-ink-primary)]"
                    >
                      Custom Instructions{' '}
                      <span className="text-[var(--flux-ink-muted)] font-normal">(optional)</span>
                    </label>
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        instructionLength >= MAX_CUSTOM_INSTRUCTIONS_CHARS
                          ? 'text-amber-500 font-semibold'
                          : 'text-[var(--flux-ink-muted)]'
                      }`}
                    >
                      {instructionLength}/{MAX_CUSTOM_INSTRUCTIONS_CHARS}
                    </span>
                  </div>
                  <textarea
                    id="settings-custom-instructions"
                    rows={3}
                    maxLength={MAX_CUSTOM_INSTRUCTIONS_CHARS}
                    value={draftCustomInstructions}
                    onChange={(e) => {
                      setDraftCustomInstructions(
                        e.target.value.slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS)
                      );
                      setSavedNotice(false);
                    }}
                    placeholder="e.g., Always include time/space complexity in C++20 answers, highlight common exam edge cases, and keep formulas in LaTeX."
                    className="w-full px-3 py-2 text-xs sm:text-sm leading-relaxed rounded-xl bg-[var(--flux-surface)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] border border-[var(--flux-border)] flux-focus-ring resize-y min-h-[76px]"
                  />
                  <p className="text-[11px] text-[var(--flux-ink-muted)]">
                    Personalizes explanations and Study Suite output; core safety rules always take priority.
                  </p>
                </div>
              </div>

              {/* Appearance */}
              <div className="space-y-2">
                <span className="block text-sm font-medium text-[var(--flux-ink-primary)]">
                  Appearance
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setTheme('dark')}
                    className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-medium border transition-colors flux-focus-ring cursor-pointer ${
                      theme === 'dark'
                        ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-ink-primary)]'
                        : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border)] text-[var(--flux-ink-secondary)]'
                    }`}
                  >
                    <Moon className="w-4 h-4" />
                    <span>Dark</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTheme('light')}
                    className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-medium border transition-colors flux-focus-ring cursor-pointer ${
                      theme === 'light'
                        ? 'bg-[var(--flux-accent-tint)] border-[var(--flux-accent-border)] text-[var(--flux-ink-primary)]'
                        : 'bg-[var(--flux-surface-muted)] border-[var(--flux-border)] text-[var(--flux-ink-secondary)]'
                    }`}
                  >
                    <Sun className="w-4 h-4" />
                    <span>Light</span>
                  </button>
                </div>
              </div>

              {/* Replay Tour (Reserved in Settings) */}
              <div className="pt-3 border-t border-[var(--flux-border)] flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-[var(--flux-ink-primary)]">
                    Guided onboarding &amp; tour
                  </p>
                  <p className="text-xs text-[var(--flux-ink-muted)]">
                    Revisit the welcome deck and 4-tooltip workspace walkthrough.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onReplayTour();
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-[var(--flux-surface-muted)] text-[var(--flux-ink-primary)] border border-[var(--flux-border)] hover:border-[var(--flux-accent-border)] transition-colors whitespace-nowrap shrink-0 flux-focus-ring cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Replay tour</span>
                </button>
              </div>

              {saveError && (
                <p className="text-xs text-rose-500 font-medium">{saveError}</p>
              )}

              <div className="pt-2 flex items-center justify-between gap-3">
                <div className="min-h-[24px] flex items-center">
                  {savedNotice && (
                    <span
                      role="status"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
                    >
                      Saved ✓
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 text-sm font-medium rounded-xl text-[var(--flux-ink-secondary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                  >
                    {savedNotice ? 'Done' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 text-sm font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-60"
                  >
                    {saving ? 'Saving…' : 'Save changes'}
                  </button>
                </div>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

