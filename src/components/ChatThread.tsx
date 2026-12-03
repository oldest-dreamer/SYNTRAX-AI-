import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  BookmarkPlus,
  Brain,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  FileDown,
  Eye,
  EyeOff,
  Film,
  Globe,
  HeartHandshake,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Lock,
  Pencil,
  Phone,
  RefreshCw,
  Send,
  ShieldCheck,
  Shuffle,
  Sparkles,
  UserRound,
  X,
  Youtube,
  ZoomIn,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Highlight, themes } from 'prism-react-renderer';
import { HELPLINES } from '../../config/helplines';
import {
  AUTO_MODE,
  LAYERS,
  getModeDisplayName,
  type AiProviderId,
  type LayerId,
  type WorkspaceModeId,
} from '../../config/settings';
import { DESIGN_TOKENS } from '../design-tokens';
import type {
  AuditAssistantResponseResult,
  ChatContextAttachment,
  ChatImageAttachment,
  ChatImageMetadata,
  ChatReferenceImage,
  ChatWebSource,
  CrisisHelplineItem,
  DailyLimitPayload,
  SampleVerificationInfo,
  SpecialistLaneId,
} from '../lib/chatApi';
import type { QuickQuizData } from '../lib/studySuiteClient';
import type { GuestUsageState } from '../lib/guestSession';
import {
  buildThinkingPhraseSequence,
} from '../lib/thinkingPhrases';
import { FluxLogo } from './FluxLogo';
import {
  FluxCompletionCapsule,
  FluxThinkingEngine,
} from './FluxThinkingEngine';
import { AlgoVisualizer } from './AlgoVisualizer';
import { MarkdownRenderer } from './MarkdownRenderer';
import { MermaidDiagramCard } from './MermaidDiagramCard';
import type { StarterPromptCard } from './starterPrompts';
import { useTheme } from './ThemeContext';

export type MessageFenceSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'code'; language: string; code: string; isClosed: boolean };

function normalizeFenceLanguage(rawInfo: string): { display: string; prism: string } {
  const firstToken = (rawInfo ?? '')
    .trim()
    .replace(/^\{|\}$/g, '')
    .split(/[\s{]/)[0]
    ?.toLowerCase()
    .trim() ?? '';

  if (!firstToken) {
    return { display: 'text', prism: 'text' };
  }
  if (firstToken === 'c++' || firstToken === 'cxx' || firstToken === 'cc' || firstToken === 'hpp') {
    return { display: firstToken === 'c++' ? 'c++' : 'cpp', prism: 'cpp' };
  }
  if (firstToken === 'c#' || firstToken === 'cs') {
    return { display: 'csharp', prism: 'csharp' };
  }
  if (firstToken === 'js') {
    return { display: 'javascript', prism: 'javascript' };
  }
  if (firstToken === 'ts') {
    return { display: 'typescript', prism: 'typescript' };
  }
  if (firstToken === 'py') {
    return { display: 'python', prism: 'python' };
  }
  if (firstToken === 'sh' || firstToken === 'shell' || firstToken === 'zsh') {
    return { display: 'bash', prism: 'bash' };
  }
  if (firstToken === 'yml') {
    return { display: 'yaml', prism: 'yaml' };
  }
  return { display: firstToken, prism: firstToken };
}

function dedentFencedLines(codeLines: string[], openingIndentLen: number): string {
  if (openingIndentLen <= 0 || codeLines.length === 0) {
    return codeLines.join('\n');
  }
  const canStrip = codeLines.every((line) => {
    if (line.trim().length === 0) {
      return true;
    }
    let spaces = 0;
    while (spaces < openingIndentLen && spaces < line.length && line[spaces] === ' ') {
      spaces++;
    }
    return spaces === openingIndentLen;
  });
  if (!canStrip) {
    return codeLines.join('\n');
  }
  return codeLines
    .map((line) => (line.trim().length === 0 ? '' : line.slice(openingIndentLen)))
    .join('\n');
}

/**
 * Splits a Markdown string into prose segments and atomic fenced code blocks.
 * Guarantees every fenced code block (``` or ~~~) stays ONE unbroken block even when
 * it contains blank lines, list indentation, or generic angle brackets like template<typename T>.
 */
export function splitMarkdownWithFencedCodeBlocks(raw: string): MessageFenceSegment[] {
  if (!raw) {
    return [];
  }

  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const segments: MessageFenceSegment[] = [];

  let markdownLines: string[] = [];
  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;
  let activeIndentLen = 0;
  let activeLang = 'text';
  let codeLines: string[] = [];

  const flushMarkdown = () => {
    if (markdownLines.length === 0) {
      return;
    }
    const text = markdownLines.join('\n');
    markdownLines = [];
    if (text.trim().length > 0) {
      segments.push({ kind: 'markdown', text });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (!activeFenceChar) {
      // Standard or indented opening fence line: optional spaces + 3+ backticks/tildes + info string (not containing same fence char)
      const openMatch = /^([ \t]*)(`{3,}|~{3,})([^\n]*)$/.exec(line);
      if (openMatch) {
        const fenceChar = openMatch[2][0] as '`' | '~';
        const info = openMatch[3] ?? '';
        // If backtick fence info string contains backticks (e.g., inline ```code``` on one line), keep as markdown
        if (fenceChar === '`' && info.includes('`')) {
          markdownLines.push(line);
          continue;
        }
        flushMarkdown();
        activeFenceChar = fenceChar;
        activeFenceLen = openMatch[2].length;
        activeIndentLen = openMatch[1].replace(/\t/g, '  ').length;
        activeLang = info.trim();
        codeLines = [];
        continue;
      }

      // Edge case: prose immediately followed by an opening fence on the same line (e.g. "Example: ```cpp")
      const inlineOpenMatch = /^(.+?)[ \t]+(`{3,})([\w#+-]*)[ \t]*$/.exec(line);
      if (inlineOpenMatch && !inlineOpenMatch[1].includes('`')) {
        markdownLines.push(inlineOpenMatch[1]);
        flushMarkdown();
        activeFenceChar = '`';
        activeFenceLen = inlineOpenMatch[2].length;
        activeIndentLen = 0;
        activeLang = inlineOpenMatch[3] ?? '';
        codeLines = [];
        continue;
      }

      markdownLines.push(line);
    } else {
      const closeRegex = new RegExp(`^[ \\t]*${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
      if (closeRegex.test(line)) {
        segments.push({
          kind: 'code',
          language: activeLang,
          code: dedentFencedLines(codeLines, activeIndentLen),
          isClosed: true,
        });
        activeFenceChar = null;
        activeFenceLen = 0;
        activeIndentLen = 0;
        activeLang = 'text';
        codeLines = [];
      } else {
        codeLines.push(line);
      }
    }
  }

  if (activeFenceChar) {
    segments.push({
      kind: 'code',
      language: activeLang,
      code: dedentFencedLines(codeLines, activeIndentLen),
      isClosed: false,
    });
  } else {
    flushMarkdown();
  }

  return segments;
}

const FencedCodeBlock = memo(function FencedCodeBlock({
  language,
  code,
  lightweight,
}: {
  language: string;
  code: string;
  lightweight?: boolean;
}) {
  const { theme } = useTheme();
  const [copied, setCopied] = useState(false);
  const { display: displayLang, prism: prismLang } = normalizeFenceLanguage(language);
  const prismTheme = theme === 'dark' ? themes.nightOwl : themes.github;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission denials cleanly.
    }
  }

  return (
    <div className="flux-code-block my-3.5 max-w-full min-w-0 rounded-2xl overflow-hidden border border-[var(--flux-border)] dark:border-cyan-400/20 bg-[var(--flux-surface-solid)] dark:bg-[#070c18] shadow-sm">
      <div className="relative flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/75 dark:bg-[#0b1326]">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-cyan-400/50 to-violet-500/45"
        />
        <div className="inline-flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-cyan-500 dark:bg-cyan-400 shadow-[0_0_8px_rgba(0,240,255,0.75)] shrink-0"
          />
          <span className="text-[11px] font-mono font-semibold text-[var(--flux-accent-ink)] uppercase tracking-wider truncate">
            {displayLang}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border flux-focus-ring cursor-pointer ${
            copied
              ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shadow-[0_0_16px_-3px_rgba(16,185,129,0.7)]'
              : 'border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] hover:border-[var(--flux-border)]'
          }`}
        >
          {copied ? (
            <>
              <span className="flux-check-burst" aria-hidden="true">
                <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
              </span>
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {lightweight ? (
        <pre className="p-3.5 sm:p-4 max-w-full overflow-x-auto text-[13px] leading-relaxed font-mono m-0 text-[var(--flux-ink-primary)] whitespace-pre">
          <code>{code}</code>
        </pre>
      ) : (
        <Highlight theme={prismTheme} code={code} language={prismLang}>
          {({ className, style, tokens, getLineProps, getTokenProps }) => (
            <pre
              className={`${className} p-3.5 sm:p-4 max-w-full overflow-x-auto text-[13px] leading-relaxed font-mono m-0`}
              style={{
                ...style,
                backgroundColor: 'transparent',
              }}
            >
              {tokens.map((line, i) => (
                <div key={i} {...getLineProps({ line })}>
                  {line.length === 1 && line[0].empty ? (
                    <span>{'\n'}</span>
                  ) : (
                    line.map((token, key) => <span key={key} {...getTokenProps({ token })} />)
                  )}
                </div>
              ))}
            </pre>
          )}
        </Highlight>
      )}
   </div>
  );
});

function sanitizeMermaidForStrictRender(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/"([^"]*)"/g, (_match, inner: string) => {
      const cleaned = inner
        .replace(/\\n/g, ' · ')
        .replace(/<br\s*\/?>/gi, ' · ')
        .replace(/<\/?(?:b|i|strong|em|span|sub|sup)[^>]*>/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      return `"${cleaned}"`;
    })
    .replace(
      /(\b[A-Za-z0-9_][A-Za-z0-9_-]*)\[(?!\s*(?:["\[/\\]|\([^\n\]]*\)\s*\]))([^\]"\n]*[()][^\]"\n]*)\]/g,
      (_match, nodeId: string, label: string) => {
        const cleanedLabel = label
          .replace(/\\n/g, ' · ')
          .replace(/<br\s*\/?>/gi, ' · ')
          .replace(/<\/?(?:b|i|strong|em|span|sub|sup)[^>]*>/gi, '')
          .replace(/"/g, "'")
          .replace(/\s+/g, ' ')
          .trim();
        return `${nodeId}["${cleanedLabel}"]`;
      }
    );
}
const MessageContentWithFences = memo(function MessageContentWithFences({
  content,
  isStreaming = false,
}: {
  content: string;
  isStreaming?: boolean;
}) {
  const segments = useMemo(() => splitMarkdownWithFencedCodeBlocks(content), [content]);

  if (segments.length === 0) {
    return null;
  }

  if (segments.length === 1 && segments[0].kind === 'markdown') {
    return <MarkdownRenderer content={segments[0].text} isStreaming={isStreaming} />;
  }

  return (
    <div className="space-y-3 min-w-0 max-w-full">
      {segments.map((seg, idx) =>
        seg.kind === 'code' ? (
          seg.language.trim().toLowerCase() === 'mermaid' ? (
            <MermaidDiagramCard
              key={`mermaid-${idx}`}
              code={sanitizeMermaidForStrictRender(seg.code)}
              isStreamingIncomplete={isStreaming && !seg.isClosed}
            />
          ) : seg.language.trim().toLowerCase() === 'syntrax-viz' ||
            seg.language.trim().toLowerCase() === 'flux-viz' ? (
            <AlgoVisualizer
              key={`viz-${idx}`}
              code={seg.code}
              isStreamingIncomplete={isStreaming && !seg.isClosed}
            />
          ) : (
            <FencedCodeBlock
              key={`code-${idx}`}
              language={seg.language}
              code={seg.code}
              lightweight={isStreaming && !seg.isClosed}
            />
          )
        ) : (
          <MarkdownRenderer
            key={`md-${idx}`}
            content={seg.text}
            isStreaming={isStreaming && idx === segments.length - 1}
          />
        )
      )}
    </div>
  );
});

export interface ThinkingContextInfo {
  userMessage: string;
  hasStudyBrainContext: boolean;
  hasBookPdfContext?: boolean;
  hasToolContext: boolean;
  hasImageContext?: boolean;
  hasVideoContext?: boolean;
  deepSolve?: boolean;
  webSearch?: boolean;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatContextAttachment[];
  images?: ChatImageAttachment[];
  imageAttachments?: ChatImageMetadata[];
  layer?: LayerId;
  resolvedLane?: SpecialistLaneId;
  resolvedLaneLabel?: string;
  provider?: AiProviderId;
  model?: string;
  isStreaming?: boolean;
  isRouting?: boolean;
  error?: string | null;
  dailyLimit?: DailyLimitPayload | null;
  crisisAlert?: boolean;
  crisisHelplines?: CrisisHelplineItem[];
  deepSolve?: boolean;
  deepSolvePhase?: string | null;
  sampleVerification?: SampleVerificationInfo;
  isHeavyModel?: boolean;
  fallbackDowngraded?: boolean;
  thinkingStartedAt?: number;
  thinkingMs?: number;
  attemptTrace?: string[];
  sources?: ChatWebSource[];
  referenceImages?: ChatReferenceImage[];
  webSearchUsed?: boolean;
  thinkingContext?: ThinkingContextInfo;
  createdAt?: string;
}

export interface ChatWelcomeStateProps {
  activeMode: WorkspaceModeId;
  greetingName?: string;
  starterCards: readonly StarterPromptCard[];
  onSelectStarter: (card: StarterPromptCard) => void;
  onHoverStarter?: (card: StarterPromptCard) => void;
  unauthenticatedCta?: {
    onSignInWithGoogle: () => void;
    onContinueAsGuest: () => void;
    guestUsage: GuestUsageState;
    authActionPending: 'google' | 'guest' | 'signout' | null;
  };
}

interface ChatThreadProps {
  messages: readonly ChatMessageItem[];
  onRegenerate: (assistantMessageId: string) => void;
  onEditMessage?: (userMessageId: string, editedContent: string) => void;
  onSaveToStudyBrain?: (message: ChatMessageItem, userPrompt: string) => Promise<void>;
  onQuizMe?: (message: ChatMessageItem, userPrompt: string) => Promise<QuickQuizData>;
  onDoubleCheck?: (message: ChatMessageItem, userPrompt: string) => Promise<AuditAssistantResponseResult>;
  onApplyAuditedContent?: (messageId: string, nextContent: string) => void;
  isBusy: boolean;
  isAdmin?: boolean;
  isGuest?: boolean;
  guestLocked?: boolean;
  onRequestGuestUnlock?: (featureLabel?: string) => void;
  welcomeState?: ChatWelcomeStateProps;
}

const BANGLA_REGEX = /[\u0980-\u09FF]/;

export function getThinkingSteps(
  userMessage: string,
  activeCore?: LayerId,
  hasStudyBrainContext = false,
  hasToolContext = false,
  hasImageContext = false,
  deepSolve = false,
  webSearch?: boolean
): readonly string[] {
  return buildThinkingPhraseSequence({
    userMessage,
    activeCore,
    deepSolve,
    webSearch,
    hasStudyBrainContext,
    hasToolContext,
    hasImages: hasImageContext,
  });
}

const CORE_ICONS: Record<'cse' | 'study', typeof Code2> = {
  cse: Code2,
  study: BookOpen,
};

function DetectedCoreChip({ layer }: { layer: LayerId }) {
  const { theme } = useTheme();
  if (layer !== 'cse' && layer !== 'study') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-cyan-500/40 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200 shadow-[0_0_14px_-5px_rgba(34,211,238,0.45)] whitespace-nowrap">
        Auto
      </span>
    );
  }
  const Icon = CORE_ICONS[layer];
  const accent = DESIGN_TOKENS.color.modeAccents[theme][layer];
  const displayName = LAYERS[layer].displayName;

  return (
    <motion.div
      initial={{ opacity: 0, y: -4, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap"
      style={{
        backgroundColor: accent.surfaceTint,
        borderColor: accent.borderAccent,
        color: accent.ink,
        boxShadow: `0 0 14px -5px ${accent.glow}`,
      }}
    >
      <Icon className="w-3 h-3 shrink-0" style={{ color: accent.primary }} aria-hidden="true" />
      <span>{displayName}</span>
    </motion.div>
  );
}

function DailyLimitCard({ limit }: { limit: DailyLimitPayload }) {
  const formattedReset = (() => {
    try {
      return new Date(limit.resetsAtUtc).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
      });
    } catch {
      return 'midnight UTC';
    }
  })();

  return (
    <div
      role="status"
      className="rounded-xl p-4 border border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--flux-ink-primary)]">
          <Clock className="w-4 h-4 shrink-0" style={{ color: 'var(--flux-accent)' }} aria-hidden="true" />
          <span>Daily Free Tier Limit Reached</span>
        </div>
        <span className="text-xs font-mono tabular-nums px-2 py-0.5 rounded-md bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-[var(--flux-ink-secondary)]">
          {limit.dailyUsed} / {limit.dailyLimit} today
        </span>
      </div>

      <p className="text-sm leading-relaxed text-[var(--flux-ink-secondary)]">
        {limit.message} Your next window opens around <span className="font-medium text-[var(--flux-ink-primary)]">{formattedReset}</span>.
      </p>

      {!limit.premiumEnabled && (
        <p className="text-xs text-[var(--flux-ink-muted)]">
          Unlimited Premium plans with extended output budgets and deep reasoning are coming soon.
        </p>
      )}
    </div>
  );
}

function extractDialableNumbers(rawPhone: string): Array<{ label: string; href: string }> {
  const matches = rawPhone.match(/(?:\+?\d[\d\s-]{2,}\d|\b\d{3,5}\b)/g) ?? [];
  const seen = new Set<string>();
  const results: Array<{ label: string; href: string }> = [];

  for (const raw of matches) {
    const label = raw.trim();
    const cleaned = label.replace(/[^\d+]/g, '');
    if (cleaned.length < 3 || seen.has(cleaned)) {
      continue;
    }
    seen.add(cleaned);
    results.push({ label, href: `tel:${cleaned}` });
  }

  return results;
}

function CrisisSupportCard({ helplines }: { helplines?: CrisisHelplineItem[] }) {
  const items: readonly CrisisHelplineItem[] =
    helplines && helplines.length > 0 ? helplines : HELPLINES.slice(0, 4);

  return (
    <section
      role="region"
      aria-label="Immediate Support Helplines"
      className="rounded-xl p-4 border border-teal-600/35 dark:border-teal-400/30 bg-teal-50/90 dark:bg-teal-950/35 space-y-3"
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-sm font-semibold text-teal-950 dark:text-teal-100">
          <HeartHandshake
            className="w-4 h-4 shrink-0 text-teal-700 dark:text-teal-300"
            aria-hidden="true"
          />
          <span>Immediate Support</span>
        </div>
        <p className="text-xs sm:text-[13px] leading-relaxed text-teal-900/90 dark:text-teal-100/85">
          If you are feeling overwhelmed, unsafe, or thinking about hurting yourself, you do not have
          to carry this alone. Free, confidential support is available right now—please reach out to
          a trusted person or call one of these verified helplines.
        </p>
      </div>

      <ul className="divide-y divide-teal-600/15 dark:divide-teal-400/15 border-t border-teal-600/15 dark:border-teal-400/15">
        {items.map((entry) => {
          const dialable = extractDialableNumbers(entry.phonePlaceholder);
          return (
            <li
              key={entry.id}
              className="py-2.5 first:pt-2.5 last:pb-0 flex flex-col gap-1.5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="text-xs sm:text-[13px] font-semibold text-teal-950 dark:text-teal-50">
                  {entry.organization}
                </span>
                <span className="text-[11px] text-teal-800/80 dark:text-teal-200/75">
                  {entry.region} · {entry.hours}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {dialable.map((num) => (
                  <a
                    key={num.href}
                    href={num.href}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono tabular-nums font-medium bg-teal-700 hover:bg-teal-800 dark:bg-teal-500/20 dark:hover:bg-teal-500/30 text-white dark:text-teal-100 border border-teal-700 dark:border-teal-400/35 transition-colors flux-focus-ring"
                  >
                    <Phone className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>{num.label}</span>
                  </a>
                ))}

                {entry.websitePlaceholder && (
                  <a
                    href={entry.websitePlaceholder}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-teal-800 dark:text-teal-200 hover:underline underline-offset-2 flux-focus-ring rounded"
                  >
                    <span>
                      {dialable.length === 0 ? entry.phonePlaceholder : 'Website'}
                    </span>
                    <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function formatAdminModelLabel(
  provider?: AiProviderId,
  model?: string
): string | null {
  if (!model) {
    return null;
  }
  if (!provider || provider === 'gemini') {
    return model;
  }
  return model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
}

function isFailedVerificationStatus(status: SampleVerificationInfo['status']): boolean {
  return (
    status === 'WA' ||
    status === 'CE' ||
    status === 'RE' ||
    status === 'STRESS_FAIL' ||
    status === 'STRESS_MISMATCH' ||
    status === 'TLE' ||
    status === 'SKIPPED'
  );
}

function buildStructuredThreeGateSummary(sv: SampleVerificationInfo): string {
  if (sv.gateSummaryLine && sv.gateSummaryLine.trim().length > 0) {
    return sv.gateSummaryLine.trim();
  }
  if (sv.gateTelemetry && sv.gateTelemetry.length > 0) {
    return sv.gateTelemetry.map((g) => `${g.label}: ${g.detail}`).join(' | ');
  }

  const gates = sv.passedGates ?? [];
  const hasSamples = gates.includes('samples') || sv.status === 'PASS';
  const hasStress = gates.includes('stress') || Boolean(sv.stressVerified);
  const hasTle = gates.includes('tle');
  const maxAllowed = sv.maxAllowedTleMs ?? 1400;

  const gate1Text = hasSamples
    ? 'Gate 1 (Samples): PASS'
    : sv.status === 'SKIPPED'
      ? 'Gate 1 (Samples): SKIPPED'
      : `Gate 1 (Samples): FAIL (${sv.status})`;

  const gate2Text = hasStress
    ? 'Gate 2 (200 Stress): 200/200 PASS'
    : sv.status === 'STRESS_MISMATCH'
      ? 'Gate 2 (200 Stress): FAIL (brute vs fast mismatch)'
      : sv.status === 'STRESS_FAIL'
        ? 'Gate 2 (200 Stress): FAIL (stress error)'
        : !hasSamples
          ? `Gate 2 (200 Stress): SKIPPED (Gate 1 ${sv.status})`
          : 'Gate 2 (200 Stress): SKIPPED (no brute oracle)';

  const gate3Text = hasTle
    ? `Gate 3 (Max-N TLE): PASS (${typeof sv.tleMs === 'number' ? `${sv.tleMs}ms` : `<=${maxAllowed}ms`})`
    : sv.status === 'TLE'
      ? `Gate 3 (Max-N TLE): FAIL (TLE ${typeof sv.tleMs === 'number' ? `${sv.tleMs}ms > ${maxAllowed}ms` : `>${maxAllowed}ms`})`
      : !hasSamples
        ? `Gate 3 (Max-N TLE): SKIPPED (Gate 1 ${sv.status})`
        : sv.status === 'STRESS_MISMATCH' || sv.status === 'STRESS_FAIL'
          ? 'Gate 3 (Max-N TLE): SKIPPED (Gate 2 failed)'
          : 'Gate 3 (Max-N TLE): SKIPPED (no Max-N harness)';

  return `${gate1Text} | ${gate2Text} | ${gate3Text}`;
}

function formatPassVerificationBadge(sv: SampleVerificationInfo): {
  label: string;
  title: string;
} {
  const retrySuffix = sv.attempts >= 2 ? ' (fixed on retry)' : '';
  const summaryLine = buildStructuredThreeGateSummary(sv);

  return {
    label: `${summaryLine}${retrySuffix}`,
    title: `Compiled with g++ C++20 (-std=c++20) — ${summaryLine}${sv.attempts >= 2 ? ` across ${sv.attempts} attempts` : ''}`,
  };
}

function formatFailedVerificationLabel(sv: SampleVerificationInfo): string {
  return buildStructuredThreeGateSummary(sv);
}

function extractSourceDomain(url: string, fallbackTitle: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    if (host) {
      return host;
    }
  } catch {
    // Fall back to sanitized title
  }
  return fallbackTitle || 'source';
}

function WebSourcesRow({ sources }: { sources: readonly ChatWebSource[] }) {
  if (sources.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="Web search sources"
      className="pt-2.5 border-t border-[var(--flux-border)]/70 flex flex-wrap items-center gap-1.5"
    >
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--flux-ink-muted)] mr-1">
        <Globe className="w-3 h-3 shrink-0" style={{ color: 'var(--flux-accent)' }} aria-hidden="true" />
        <span>Sources</span>
      </span>
      {sources.map((src, idx) => {
        const domain = extractSourceDomain(src.url, src.title);
        const label =
          src.title &&
          src.title.toLowerCase() !== domain.toLowerCase() &&
          !src.title.startsWith('http')
            ? src.title.length > 36
              ? `${src.title.slice(0, 34).trimEnd()}…`
              : src.title
            : domain;
        return (
          <a
            key={`${src.url}-${idx}`}
            href={src.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`${src.title} — ${src.url}`}
            className="inline-flex items-center gap-1 max-w-[220px] px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--flux-surface-muted)]/85 hover:bg-[var(--flux-accent-tint)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-accent-ink)] border border-[var(--flux-border)] hover:border-[var(--flux-accent-border)] transition-colors flux-focus-ring"
          >
            <span className="truncate">{label}</span>
            <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" aria-hidden="true" />
          </a>
        );
      })}
    </div>
  );
}

function WebReferenceImagesStrip({
  images,
  onZoomImage,
}: {
  images: readonly ChatReferenceImage[];
  onZoomImage: (payload: { src: string; name: string; externalUrl?: string }) => void;
}) {
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});

  const visibleImages = useMemo(
    () =>
      images
        .filter((img) => img && typeof img.url === 'string' && !failedUrls[img.url])
        .slice(0, 4),
    [images, failedUrls]
  );

  if (visibleImages.length === 0) {
    return null;
  }

  return (
    <div className="pt-2 border-t border-[var(--flux-border)]/70 space-y-2">
      <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--flux-ink-muted)]">
        <ImageIcon className="w-3.5 h-3.5 text-cyan-500 dark:text-cyan-400" aria-hidden="true" />
        <span>Visual references</span>
      </div>
      <div className="flex gap-2.5 overflow-x-auto pb-1">
        {visibleImages.map((img, idx) => {
          const caption = img.description?.trim() || `Reference image ${idx + 1}`;
          return (
            <button
              key={`${img.url}-${idx}`}
              type="button"
              onClick={() =>
                onZoomImage({
                  src: img.url,
                  name: caption,
                  externalUrl: img.url,
                })
              }
              title={`Inspect reference: ${caption}`}
              className="group relative shrink-0 w-44 sm:w-48 rounded-xl overflow-hidden border border-[var(--flux-border)] hover:border-cyan-500/50 bg-[var(--flux-surface-solid)]/80 text-left transition-all cursor-pointer flux-focus-ring"
            >
              <div className="relative h-24 sm:h-28 w-full bg-[var(--flux-surface-muted)] overflow-hidden">
                <img
                  src={img.url}
                  alt={caption}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => {
                    setFailedUrls((prev) => (prev[img.url] ? prev : { ...prev, [img.url]: true }));
                  }}
                  className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-200"
                />
                <span
                  aria-hidden="true"
                  className="absolute inset-0 bg-slate-950/0 group-hover:bg-slate-950/35 transition-colors flex items-center justify-center"
                >
                  <ZoomIn className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" />
                </span>
              </div>
              <div className="px-2.5 py-1.5">
                <p className="text-[11px] leading-snug text-[var(--flux-ink-secondary)] line-clamp-2">
                  {caption}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
function escapeHtmlForPrint(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function exportMessageElementToPdf(containerEl: HTMLElement | null, promptTitle: string): void {
  if (!containerEl || typeof window === 'undefined') {
    return;
  }

  const clone = containerEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('button').forEach((btn) => btn.remove());

  const cleanTitle =
    promptTitle.replace(/\s+/g, ' ').trim().slice(0, 90) || 'Syntrax AI Study Guide';

  const htmlDoc = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtmlForPrint(cleanTitle)} — Syntrax AI</title>
  <style>
    @page { margin: 16mm; size: A4; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body {
      margin: 0;
      padding: 20px;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      font-size: 11.5pt;
      line-height: 1.6;
    }
    .pdf-header {
      border-bottom: 2px solid #0891b2;
      padding-bottom: 10px;
      margin-bottom: 18px;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 12px;
    }
    .pdf-brand { font-size: 10pt; font-weight: 700; color: #0891b2; letter-spacing: 0.04em; text-transform: uppercase; }
    .pdf-title { font-size: 14pt; font-weight: 700; color: #0f172a; margin: 4px 0 0; }
    .pdf-date { font-size: 9pt; color: #64748b; white-space: nowrap; }
    h1, h2, h3, h4 { color: #0f172a; break-after: avoid; page-break-after: avoid; margin-top: 1.2em; }
    p, li { color: #1e293b; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0; break-inside: avoid; font-size: 10pt; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; color: #0f172a; background: #ffffff; }
    th { background: #f1f5f9; font-weight: 700; }
    pre, .flux-code-block {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 10px 12px;
      color: #0f172a;
      white-space: pre-wrap;
      word-break: break-word;
      overflow: visible;
      break-inside: avoid;
    }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 9.5pt; }
    svg { max-width: 100%; height: auto; break-inside: avoid; }
    blockquote { border-left: 3px solid #0891b2; padding-left: 12px; margin: 12px 0; color: #334155; }
  </style>
</head>
<body>
  <header class="pdf-header">
    <div>
      <div class="pdf-brand">Syntrax AI · Technical Study Guide</div>
      <div class="pdf-title">${escapeHtmlForPrint(cleanTitle)}</div>
    </div>
    <div class="pdf-date">${escapeHtmlForPrint(new Date().toLocaleDateString())}</div>
  </header>
  <main>${clone.innerHTML}</main>
</body>
</html>`;

  const printWin = window.open('', '_blank', 'width=900,height=700');
  if (printWin && printWin.document) {
    printWin.document.open();
    printWin.document.write(htmlDoc);
    printWin.document.close();
    window.setTimeout(() => {
      try {
        printWin.focus();
        printWin.print();
      } catch {
        window.print();
      }
    }, 300);
    return;
  }

  window.print();
}
const AssistantMessageCard = memo(function AssistantMessageCard({
  message,
  fallbackThinkingContext,
  precedingUserPrompt,
  onRegenerate,
  onSaveToStudyBrain,
  onQuizMe,
  onDoubleCheck,
  onApplyAuditedContent,
  onZoomImage,
  isBusy,
  isAdmin: _isAdmin,
  isGuest = false,
  guestLocked = false,
  onRequestGuestUnlock,
}: {
  message: ChatMessageItem;
  fallbackThinkingContext: ThinkingContextInfo;
  precedingUserPrompt: string;
  onRegenerate: (id: string) => void;
  onSaveToStudyBrain?: (message: ChatMessageItem, userPrompt: string) => Promise<void>;
  onQuizMe?: (message: ChatMessageItem, userPrompt: string) => Promise<QuickQuizData>;
  onDoubleCheck?: (message: ChatMessageItem, userPrompt: string) => Promise<AuditAssistantResponseResult>;
  onApplyAuditedContent?: (messageId: string, nextContent: string) => void;
  onZoomImage: (payload: { src: string; name: string; externalUrl?: string }) => void;
  isBusy: boolean;
  isAdmin: boolean;
  isGuest?: boolean;
  guestLocked?: boolean;
  onRequestGuestUnlock?: (featureLabel?: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [quizState, setQuizState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [quizData, setQuizData] = useState<QuickQuizData | null>(null);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [quizOpen, setQuizOpen] = useState(true);
  const [revealedAnswers, setRevealedAnswers] = useState<Record<string, boolean>>({});
  const [auditState, setAuditState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [originalContent, setOriginalContent] = useState<string | null>(null);
  const [auditedContent, setAuditedContent] = useState<string | null>(null);
  const [auditSummary, setAuditSummary] = useState<string[]>([]);
  const [auditViewMode, setAuditViewMode] = useState<'audited' | 'original'>('audited');
  const [auditNotesOpen, setAuditNotesOpen] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [sampleDiffOpen, setSampleDiffOpen] = useState(false);
  const [completionSweep, setCompletionSweep] = useState(false);
  const wasActiveStreamRef = useRef<boolean>(Boolean(message.isStreaming || message.isRouting));
  const saveResetTimerRef = useRef<number | null>(null);
  const messageBodyRef = useRef<HTMLDivElement | null>(null);
  const thinkingContext = message.thinkingContext ?? fallbackThinkingContext;
  const isWaitingForFirstToken =
    message.content.length === 0 && Boolean(message.isStreaming || message.isRouting);
  const isReplyComplete =
    !message.isStreaming &&
    !message.isRouting &&
    !message.dailyLimit &&
    !message.error &&
    message.content.length > 0;
  const showMorphedCompletionCapsule =
    !isWaitingForFirstToken &&
    !message.dailyLimit &&
    !message.error &&
    (isReplyComplete ||
      (typeof message.thinkingMs === 'number' &&
        Number.isFinite(message.thinkingMs) &&
        (message.thinkingMs >= 800 || Boolean(message.deepSolve))));

  useEffect(() => {
    const isCurrentlyActive = Boolean(message.isStreaming || message.isRouting);
    let sweepTimer: number | null = null;
    if (wasActiveStreamRef.current && !isCurrentlyActive && !message.error && !message.dailyLimit && message.content.length > 0) {
      setCompletionSweep(true);
      sweepTimer = window.setTimeout(() => {
        setCompletionSweep(false);
      }, 760);
    }
    wasActiveStreamRef.current = isCurrentlyActive;
    return () => {
      if (sweepTimer !== null) {
        window.clearTimeout(sweepTimer);
      }
    };
  }, [message.isStreaming, message.isRouting, message.error, message.dailyLimit, message.content.length]);

  useEffect(() => {
    return () => {
      if (saveResetTimerRef.current !== null) {
        window.clearTimeout(saveResetTimerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    const rawMarkdown = message.content;
    if (!rawMarkdown) {
      return;
    }
    try {
      await navigator.clipboard.writeText(rawMarkdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Safe raw-text fallback (never reads rendered KaTeX DOM innerText, preventing duplicate math text)
      try {
        const ta = document.createElement('textarea');
        ta.value = rawMarkdown;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      } catch {
        // Ignore clipboard permission denials cleanly.
      }
    }
  }

  async function handleSaveToStudyBrain() {
    if (!onSaveToStudyBrain || !message.content || saveState === 'saving') {
      return;
    }
    if (saveResetTimerRef.current !== null) {
      window.clearTimeout(saveResetTimerRef.current);
      saveResetTimerRef.current = null;
    }
    setSaveState('saving');
    try {
      await onSaveToStudyBrain(message, precedingUserPrompt);
      setSaveState('saved');
      saveResetTimerRef.current = window.setTimeout(() => {
        setSaveState('idle');
      }, 2600);
    } catch {
      setSaveState('error');
      saveResetTimerRef.current = window.setTimeout(() => {
        setSaveState('idle');
      }, 2600);
    }
  }

  async function handleQuizMe(forceRefresh = false) {
    if (!onQuizMe || !message.content || quizState === 'loading') {
      return;
    }
    if (!forceRefresh && quizState === 'ready' && quizData) {
      setQuizOpen((prev) => !prev);
      return;
    }
    setQuizState('loading');
    setQuizError(null);
    setQuizOpen(true);
    setRevealedAnswers({});
    try {
      const result = await onQuizMe(message, precedingUserPrompt);
      setQuizData(result);
      setQuizState('ready');
    } catch (err) {
      setQuizError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Could not generate quiz questions right now. Please try again.'
      );
      setQuizState('error');
    }
  }

  function toggleRevealAnswer(questionId: string) {
    setRevealedAnswers((prev) => ({ ...prev, [questionId]: !prev[questionId] }));
  }

  useEffect(() => {
    if (message.isStreaming || message.isRouting) {
      setAuditState('idle');
      setOriginalContent(null);
      setAuditedContent(null);
      setAuditSummary([]);
      setAuditViewMode('audited');
      setAuditError(null);
    }
  }, [message.isStreaming, message.isRouting]);

  async function handleDoubleCheck(forceRefresh = false) {
    if (!onDoubleCheck || !message.content || auditState === 'loading') {
      return;
    }
    if (!forceRefresh && auditState === 'ready' && auditedContent) {
      setAuditNotesOpen((prev) => !prev);
      return;
    }
    const baseContent = originalContent ?? message.content;
    setAuditState('loading');
    setAuditError(null);
    try {
      const result = await onDoubleCheck(
        { ...message, content: baseContent },
        precedingUserPrompt
      );
      setOriginalContent(baseContent);
      setAuditedContent(result.auditedResponse);
      setAuditSummary(result.auditSummary);
      setAuditViewMode('audited');
      setAuditNotesOpen(true);
      setAuditState('ready');
      onApplyAuditedContent?.(message.id, result.auditedResponse);
    } catch (err) {
      setAuditError(
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Could not double-check this answer right now. Please try again.'
      );
      setAuditState('error');
    }
  }

  function handleSwitchAuditView(mode: 'audited' | 'original') {
    if (mode === auditViewMode) {
      return;
    }
    const targetContent = mode === 'audited' ? auditedContent : originalContent;
    if (!targetContent) {
      return;
    }
    setAuditViewMode(mode);
    onApplyAuditedContent?.(message.id, targetContent);
  }

  return (
    <motion.article
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: DESIGN_TOKENS.motion.easeOutExpo }}
      className={`flux-glass flux-msg-arrival rounded-2xl border border-[var(--flux-border)]/90 dark:border-slate-700/60 p-4 sm:p-5.5 space-y-4 min-w-0 max-w-full ${
        completionSweep ? 'flux-completion-sweep overflow-hidden' : 'overflow-visible'
      }`}
    >
      {/* Top Row: Clean Syntrax AI Branding + Color-Coded Active Engine Pill + Verification / Response Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--flux-border)]/55">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 pr-1">
            <FluxLogo size="xs" showWordmark={false} />
            <span className="text-xs font-semibold tracking-tight text-[var(--flux-ink-primary)] whitespace-nowrap">
              Syntrax AI
            </span>
          </div>

          {message.layer ? (
            <DetectedCoreChip layer={message.layer} />
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-cyan-500/40 bg-cyan-500/12 text-cyan-800 dark:text-cyan-200 shadow-[0_0_14px_-5px_rgba(34,211,238,0.45)] whitespace-nowrap">
              Auto
            </span>
          )}

          {message.resolvedLaneLabel && (
            <span
              title={`Active engine routing: ${message.resolvedLaneLabel}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/70 text-[var(--flux-ink-secondary)] whitespace-nowrap"
            >
              <Shuffle className="w-2.5 h-2.5 shrink-0 opacity-75" aria-hidden="true" />
              <span>{message.resolvedLaneLabel}</span>
            </span>
          )}

          {message.deepSolve && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
              <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Deep Solve</span>
            </span>
          )}

          {message.sampleVerification?.status === 'PASS' && (() => {
            const badge = formatPassVerificationBadge(message.sampleVerification);
            return (
              <span
                title={badge.title}
                className="flux-verified-shimmer inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium border border-emerald-500/45 bg-emerald-500/14 text-emerald-700 dark:text-emerald-300 max-w-full overflow-x-auto whitespace-nowrap"
              >
                <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{badge.label}</span>
              </span>
            );
          })()}

          {message.sampleVerification &&
            isFailedVerificationStatus(message.sampleVerification.status) && (
              <button
                type="button"
                onClick={() => setSampleDiffOpen((prev) => !prev)}
                aria-expanded={sampleDiffOpen}
                title="Click to inspect 3-gate telemetry details (counterexample, sanitizer error, or Max-N TLE benchmark)"
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-medium border border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 transition-colors flux-focus-ring cursor-pointer max-w-full overflow-x-auto whitespace-nowrap"
              >
                <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{formatFailedVerificationLabel(message.sampleVerification)}</span>
                <ChevronDown
                  className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
                    sampleDiffOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>
            )}
        </div>

        {/* Clean Response Status & Elapsed Time (Zero Provider / Model / Trace Leaks) */}
        {showMorphedCompletionCapsule && (
          <FluxCompletionCapsule
            messageId={message.id}
            isVerified={message.sampleVerification?.status === 'PASS'}
            thinkingMs={message.thinkingMs}
          />
        )}
      </div>

      {/* Expandable 3-Gate Verification Failure Details (TLE / RE-UB / Counterexample / Expected vs Actual / CE) */}
      <AnimatePresence initial={false}>
        {sampleDiffOpen &&
          message.sampleVerification &&
          isFailedVerificationStatus(message.sampleVerification.status) && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="overflow-hidden"
            >
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/8 p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 text-amber-900 dark:text-amber-200">
                  <span className="font-semibold">
                    {message.sampleVerification.status === 'TLE'
                      ? 'Gate 3 Failed: Max-N Worst-Case TLE Risk Detected'
                      : message.sampleVerification.status === 'STRESS_FAIL' ||
                          message.sampleVerification.status === 'STRESS_MISMATCH'
                        ? 'Gate 2 Failed: 200-Test Brute-Force Oracle Stress Failure'
                        : message.sampleVerification.status === 'CE'
                          ? 'Gate 1 Failed: C++20 Compile Error (CE)'
                          : message.sampleVerification.status === 'RE'
                            ? 'Gate 1 Failed: Bounds / UB / Runtime Error Caught (RE)'
                            : message.sampleVerification.status === 'SKIPPED'
                              ? '3-Gate Verification Skipped'
                              : 'Gate 1 Failed: Wrong Answer on Sample Test (WA)'}
                  </span>
                  <span className="font-mono text-[11px] opacity-80">
                    Checked across {message.sampleVerification.attempts} attempt
                    {message.sampleVerification.attempts === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="font-mono text-[11px] px-2.5 py-1.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)]">
                  {buildStructuredThreeGateSummary(message.sampleVerification)}
                </div>

                {message.sampleVerification.status === 'TLE' && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      Max-N Benchmark Result
                      {typeof message.sampleVerification.tleMs === 'number'
                        ? ` (${message.sampleVerification.tleMs}ms > ${message.sampleVerification.maxAllowedTleMs ?? 1400}ms limit)`
                        : ''}
                    </div>
                    <pre className="p-2.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[11px] leading-relaxed text-[var(--flux-ink-primary)] overflow-x-auto max-h-40 whitespace-pre-wrap break-words">
                      {message.sampleVerification.tleDetail ||
                        `TLE on Max-N: worst-case benchmark exceeded ${message.sampleVerification.maxAllowedTleMs ?? 1400}ms or timed out.`}
                    </pre>
                  </div>
                )}

                {message.sampleVerification.counterexample && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      Failing Counterexample / Stress Diagnostic (brute vs solve)
                    </div>
                    <pre className="p-2.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[11px] leading-relaxed text-[var(--flux-ink-primary)] overflow-x-auto max-h-48 whitespace-pre-wrap break-words">
                      {message.sampleVerification.counterexample}
                    </pre>
                  </div>
                )}

                {message.sampleVerification.compilerError && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      Compiler Error
                    </div>
                    <pre className="p-2.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[11px] leading-relaxed text-[var(--flux-ink-primary)] overflow-x-auto max-h-44 whitespace-pre-wrap break-words">
                      {message.sampleVerification.compilerError}
                    </pre>
                  </div>
                )}

                {message.sampleVerification.runtimeError && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      Sanitizer / Runtime Error (_GLIBCXX_DEBUG / UBSan)
                    </div>
                    <pre className="p-2.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[11px] leading-relaxed text-[var(--flux-ink-primary)] overflow-x-auto max-h-44 whitespace-pre-wrap break-words">
                      {message.sampleVerification.runtimeError}
                    </pre>
                  </div>
                )}

                {message.sampleVerification.status !== 'STRESS_FAIL' &&
                  message.sampleVerification.status !== 'STRESS_MISMATCH' &&
                  message.sampleVerification.status !== 'TLE' &&
                  (message.sampleVerification.expectedOutput ||
                    message.sampleVerification.actualOutput !== undefined) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1 min-w-0">
                        <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                          Expected Output
                        </div>
                        <pre className="p-2.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[11px] leading-relaxed text-[var(--flux-ink-primary)] overflow-x-auto max-h-40 whitespace-pre-wrap break-words">
                          {message.sampleVerification.expectedOutput || '(empty)'}
                        </pre>
                      </div>
                      <div className="space-y-1 min-w-0">
                        <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                          Actual Output
                        </div>
                        <pre className="p-2.5 rounded-lg bg-[var(--flux-surface)] border border-[var(--flux-border)] font-mono text-[11px] leading-relaxed text-[var(--flux-ink-primary)] overflow-x-auto max-h-40 whitespace-pre-wrap break-words">
                          {message.sampleVerification.actualOutput &&
                          message.sampleVerification.actualOutput.length > 0
                            ? message.sampleVerification.actualOutput
                            : '(empty)'}
                        </pre>
                      </div>
                    </div>
                  )}
              </div>
            </motion.div>
          )}
      </AnimatePresence>

      {/* Immediate Crisis Support Helpline Banner (calm, high-visibility, clickable tel: links) */}
      {message.crisisAlert && <CrisisSupportCard helplines={message.crisisHelplines} />}

      {/* Message Body / Limit Card / Dynamic Island Morphing Engine Capsule */}
      {message.dailyLimit ? (
        <DailyLimitCard limit={message.dailyLimit} />
      ) : message.error ? (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-sm text-red-700 dark:text-red-300"
        >
          {message.error}
        </div>
      ) : isWaitingForFirstToken ? (
        <FluxThinkingEngine
          messageId={message.id}
          userMessage={thinkingContext.userMessage}
          activeCore={message.layer}
          resolvedLane={message.resolvedLane}
          deepSolve={Boolean(message.deepSolve || thinkingContext.deepSolve)}
          webSearch={thinkingContext.webSearch}
          hasStudyBrainContext={thinkingContext.hasStudyBrainContext}
          hasBookPdfContext={Boolean(thinkingContext.hasBookPdfContext)}
          hasToolContext={thinkingContext.hasToolContext}
          hasImageContext={Boolean(thinkingContext.hasImageContext)}
          hasVideoContext={Boolean(thinkingContext.hasVideoContext)}
          startedAt={message.thinkingStartedAt}
          liveStatusLabel={message.deepSolvePhase}
        />
      ) : (
        <div ref={messageBodyRef} className="relative">
          <MessageContentWithFences
            content={message.content}
            isStreaming={Boolean(message.isStreaming)}
          />
          {message.isStreaming && <span aria-hidden="true" className="flux-cursor-beam" />}
        </div>
      )}

      {/* Internet Reference Image Strip (auto-hides broken links, click-to-zoom) */}
      {!message.isStreaming &&
        !message.dailyLimit &&
        !message.error &&
        Array.isArray(message.referenceImages) &&
        message.referenceImages.length > 0 && (
          <WebReferenceImagesStrip
            images={message.referenceImages}
            onZoomImage={onZoomImage}
          />
        )}

      {/* Grounded Web Search Sources Row (clickable domain pills) */}
      {!message.isStreaming &&
        !message.dailyLimit &&
        !message.error &&
        Array.isArray(message.sources) &&
        message.sources.length > 0 && <WebSourcesRow sources={message.sources} />}

      {/* 1-Click Double-Check Pulsing Progress Badge */}
      <AnimatePresence initial={false}>
        {auditState === 'loading' && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-xs font-medium text-cyan-800 dark:text-cyan-200 w-fit"
          >
            <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-cyan-500" />
            </span>
            <span>Double-checking accuracy, depth &amp; bloat...</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Collapsible Audit Notes Strip + Audited / Original Toggle */}
      <AnimatePresence initial={false}>
        {auditState === 'ready' && auditedContent && originalContent && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.2, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] overflow-hidden"
          >
            <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setAuditNotesOpen((prev) => !prev)}
                aria-expanded={auditNotesOpen}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 cursor-pointer flux-focus-ring rounded-md"
              >
                <CheckCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Audit Notes</span>
                {auditSummary.length > 0 && (
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/25">
                    {auditSummary.length}
                  </span>
                )}
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-150 ${
                    auditNotesOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              <div
                role="group"
                aria-label="Compare audited and original versions"
                className="inline-flex items-center rounded-lg p-0.5 border border-[var(--flux-border)] bg-[var(--flux-surface-solid)]"
              >
                <button
                  type="button"
                  onClick={() => handleSwitchAuditView('audited')}
                  aria-pressed={auditViewMode === 'audited'}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    auditViewMode === 'audited'
                      ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] border border-transparent'
                  }`}
                >
                  Audited
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchAuditView('original')}
                  aria-pressed={auditViewMode === 'original'}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    auditViewMode === 'original'
                      ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border border-[var(--flux-accent-border)]'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] border border-transparent'
                  }`}
                >
                  Original
                </button>
              </div>
            </div>

            {auditNotesOpen && (
              <div className="px-3 pb-2.5 pt-1 border-t border-emerald-500/20">
                <ul className="space-y-1 text-xs text-[var(--flux-ink-secondary)]">
                  {(auditSummary.length > 0
                    ? auditSummary
                    : ['Verified technical accuracy, completeness, and structure.']
                  ).map((note, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span
                        className="mt-1.5 w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{note}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </motion.div>
        )}

        {auditState === 'error' && auditError && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200"
          >
            <span>{auditError}</span>
            <button
              type="button"
              onClick={() => void handleDoubleCheck(true)}
              className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 font-medium cursor-pointer"
            >
              Retry
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Message Actions (Copy, Regenerate, Double-Check, Quiz me, Save to Study Brain) */}
      {!message.isStreaming && !message.isRouting && !message.dailyLimit && (
        <div className="pt-2 border-t border-[var(--flux-border)] flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!message.content}
            className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium flux-focus-ring cursor-pointer disabled:opacity-40 ${
              copied
                ? 'text-emerald-600 dark:text-emerald-300 bg-emerald-500/12 border border-emerald-400/40'
                : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent'
            }`}
          >
            {copied ? (
              <>
                <span className="flux-check-burst" aria-hidden="true">
                  <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                </span>
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onRegenerate(message.id)}
            disabled={isBusy || guestLocked}
            className="flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent flux-focus-ring cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Regenerate</span>
          </button>

          {onDoubleCheck && message.content && !message.error && !message.crisisAlert && (
            <button
              type="button"
              onClick={() => {
                if (isGuest) {
                  onRequestGuestUnlock?.('Double-Check Audit');
                  return;
                }
                void handleDoubleCheck(false);
              }}
              disabled={!isGuest && (auditState === 'loading' || isBusy)}
              aria-expanded={!isGuest && auditState === 'ready' ? auditNotesOpen : undefined}
              title={
                isGuest
                  ? 'Sign in with Google to run an independent Double-Check audit'
                  : 'Run an independent accuracy, depth & bloat audit on this reply'
              }
              className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium flux-focus-ring cursor-pointer disabled:opacity-55 ${
                isGuest
                  ? 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent opacity-75'
                  : auditState === 'ready'
                    ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border border-emerald-400/40'
                    : auditState === 'loading'
                      ? 'text-cyan-700 dark:text-cyan-300 bg-cyan-500/12 border border-cyan-400/40'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent'
              }`}
            >
              {isGuest ? (
                <>
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  <span>Double-Check</span>
                </>
              ) : auditState === 'loading' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Auditing...</span>
                </>
              ) : auditState === 'ready' ? (
                <>
                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{auditNotesOpen ? 'Double-Checked' : 'Audit Notes'}</span>
                </>
              ) : (
                <>
                  <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Double-Check</span>
                </>
              )}
            </button>
          )}

          {message.content && !message.error && (
            <button
              type="button"
              onClick={() => {
                if (isGuest) {
                  onRequestGuestUnlock?.('Download PDF');
                  return;
                }
                exportMessageElementToPdf(messageBodyRef.current, precedingUserPrompt);
              }}
              title={
                isGuest
                  ? 'Sign in with Google to export responses as PDF'
                  : 'Export this response as a clean formatted PDF'
              }
              className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-transparent flux-focus-ring cursor-pointer ${
                isGuest
                  ? 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] opacity-75'
                  : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)]'
              }`}
            >
              {isGuest ? (
                <>
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  <span>Download PDF</span>
                </>
              ) : (
                <>
                  <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Download PDF</span>
                </>
              )}
            </button>
          )}

          {onQuizMe && message.content && !message.error && !message.crisisAlert && (
            <button
              type="button"
              onClick={() => {
                if (isGuest) {
                  onRequestGuestUnlock?.('Quick Quiz Generator');
                  return;
                }
                void handleQuizMe(false);
              }}
              disabled={!isGuest && quizState === 'loading'}
              aria-expanded={!isGuest && quizState === 'ready' ? quizOpen : undefined}
              title={isGuest ? 'Sign in with Google to generate active-recall quizzes' : undefined}
              className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium flux-focus-ring cursor-pointer disabled:opacity-60 ${
                isGuest
                  ? 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent opacity-75'
                  : quizState === 'ready' && quizOpen
                    ? 'text-[var(--flux-accent-ink)] bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)]'
                    : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border border-transparent'
              }`}
            >
              {isGuest ? (
                <>
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  <span>Quiz me</span>
                </>
              ) : quizState === 'loading' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Building 3 questions...</span>
                </>
              ) : (
                <>
                  <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{quizState === 'ready' ? (quizOpen ? 'Hide quiz' : 'Quiz me (3)') : 'Quiz me'}</span>
                </>
              )}
            </button>
          )}

          {onSaveToStudyBrain && message.content && !message.error && (
            <button
              type="button"
              onClick={() => {
                if (isGuest) {
                  onRequestGuestUnlock?.('Save to Study Brain');
                  return;
                }
                void handleSaveToStudyBrain();
              }}
              disabled={!isGuest && saveState === 'saving'}
              title={isGuest ? 'Sign in with Google to save notes to Study Brain' : undefined}
              className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border flux-focus-ring cursor-pointer disabled:opacity-60 ${
                isGuest
                  ? 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border-transparent opacity-75'
                  : saveState === 'saved'
                    ? 'text-emerald-600 dark:text-emerald-300 bg-emerald-500/12 border-emerald-400/40 shadow-[0_0_16px_-4px_rgba(16,185,129,0.55)]'
                    : saveState === 'error'
                      ? 'text-red-600 dark:text-red-400 bg-red-500/10 border-red-400/35'
                      : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] border-transparent'
              }`}
            >
              {isGuest ? (
                <>
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  <span>Save to Study Brain</span>
                </>
              ) : saveState === 'saving' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Saving...</span>
                </>
              ) : saveState === 'saved' ? (
                <>
                  <span className="flux-check-burst" aria-hidden="true">
                    <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                  </span>
                  <span>Saved to Study Brain</span>
                </>
              ) : saveState === 'error' ? (
                <>
                  <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Could not save</span>
                </>
              ) : (
                <>
                  <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Save to Study Brain</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Inline "Quiz me" 3-Question Active Recall Panel (answers hidden until "Show answer") */}
      <AnimatePresence initial={false}>
        {quizOpen && (quizState === 'ready' || quizState === 'error') && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: DESIGN_TOKENS.motion.easeOutExpo }}
            className="overflow-hidden"
          >
            {quizState === 'error' && quizError ? (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                <span>{quizError}</span>
                <button
                  type="button"
                  onClick={() => void handleQuizMe(true)}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 font-medium cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : quizData && quizData.questions.length > 0 ? (
              <div className="rounded-xl border border-[var(--flux-accent-border)] bg-[var(--flux-surface-solid)]/90 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--flux-accent-ink)]">
                    <HelpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{quizData.title || 'Quiz me · 3 Short Questions'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleQuizMe(true)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" />
                      <span>New 3</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setQuizOpen(false)}
                      aria-label="Collapse quiz"
                      className="p-1 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <ol className="space-y-2.5">
                  {quizData.questions.map((item, idx) => {
                    const isRevealed = Boolean(revealedAnswers[item.id]);
                    return (
                      <li
                        key={item.id}
                        className="rounded-xl border border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/45 p-3 space-y-2"
                      >
                        <div className="flex items-start gap-2 text-xs sm:text-sm text-[var(--flux-ink-primary)]">
                          <span className="inline-flex items-center justify-center min-w-[2rem] h-6 px-2 whitespace-nowrap tabular-nums rounded-full text-[11px] font-semibold shrink-0 mt-0.5 bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] border border-[var(--flux-accent-border)]">
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <MessageContentWithFences content={item.question} />
                          </div>
                        </div>

                        <div className="pl-10 space-y-2">
                          <button
                            type="button"
                            onClick={() => toggleRevealAnswer(item.id)}
                            aria-expanded={isRevealed}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer flux-focus-ring ${
                              isRevealed
                                ? 'border-[var(--flux-border)] bg-[var(--flux-surface-solid)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)]'
                                : 'border-[var(--flux-accent-border)] bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] hover:opacity-90'
                            }`}
                          >
                            {isRevealed ? (
                              <>
                                <EyeOff className="w-3 h-3" aria-hidden="true" />
                                <span>Hide answer</span>
                              </>
                            ) : (
                              <>
                                <Eye className="w-3 h-3" aria-hidden="true" />
                                <span>Show answer</span>
                              </>
                            )}
                          </button>

                          {isRevealed && (
                            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs text-[var(--flux-ink-primary)]">
                              <MessageContentWithFences content={item.answer} />
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  );
});

const WELCOME_CORE_ICONS: Record<'auto' | 'cse' | 'study', typeof Shuffle> = {
  auto: Shuffle,
  cse: Code2,
  study: BookOpen,
};

export const ChatThread = memo(function ChatThread({
  messages,
  onRegenerate,
  onEditMessage,
  onSaveToStudyBrain,
  onQuizMe,
  onDoubleCheck,
  onApplyAuditedContent,
  isBusy,
  isAdmin = false,
  isGuest = false,
  guestLocked = false,
  onRequestGuestUnlock,
  welcomeState,
}: ChatThreadProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [zoomedImage, setZoomedImage] = useState<{
    src: string;
    name: string;
    externalUrl?: string;
  } | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [messages.length]);

  useEffect(() => {
    if (!zoomedImage) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setZoomedImage(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomedImage]);

  function startEditing(msg: ChatMessageItem) {
    if (isBusy || guestLocked) return;
    setEditingMessageId(msg.id);
    setEditDraft(msg.content);
  }

  function cancelEditing() {
    setEditingMessageId(null);
    setEditDraft('');
  }

  function submitEdit(messageId: string) {
    const trimmed = editDraft.trim();
    if (!trimmed || !onEditMessage || isBusy || guestLocked) {
      return;
    }
    setEditingMessageId(null);
    setEditDraft('');
    onEditMessage(messageId, trimmed);
  }

  if (messages.length === 0 && welcomeState) {
    const {
      activeMode,
      greetingName,
      starterCards,
      onSelectStarter,
      onHoverStarter,
      unauthenticatedCta,
    } = welcomeState;
    const safeMode = activeMode === 'wellness' ? 'auto' : activeMode;
    const ModeIcon = WELCOME_CORE_ICONS[safeMode];
    const modeTitle = getModeDisplayName(safeMode);
    const modeSubtitle = safeMode === 'auto' ? AUTO_MODE.summary : LAYERS[safeMode].summary;

    return (
      <section className="w-full max-w-6xl mx-auto min-h-full flex flex-col justify-center py-4 sm:py-6 space-y-5 sm:space-y-7 min-w-0">
        <div className="space-y-2.5 max-w-3xl">
          <div
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border w-fit"
            style={{
              backgroundColor: 'var(--flux-accent-tint)',
              borderColor: 'var(--flux-accent-border)',
              color: 'var(--flux-accent-ink)',
            }}
          >
            <ModeIcon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--flux-accent)' }} aria-hidden="true" />
            <span>{isGuest ? 'Guest Mode · Auto' : modeTitle}</span>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3">
            <FluxLogo size="sm" showWordmark={false} />
            <h1 className="text-xl sm:text-3xl font-semibold tracking-tight text-[var(--flux-ink-primary)]">
              {greetingName ? `Ready to work, ${greetingName}` : 'What would you like to solve?'}
            </h1>
          </div>

          <p className="text-xs sm:text-sm leading-relaxed text-[var(--flux-ink-secondary)]">
            {isGuest
              ? 'Fast standard answers in Guest Mode. Chat history is not saved — sign in with Google anytime to unlock High Models, Detailed answers, PDF Books & all Tools.'
              : modeSubtitle}
          </p>

          {unauthenticatedCta && (
            <div className="pt-2 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={unauthenticatedCta.onSignInWithGoogle}
                disabled={unauthenticatedCta.authActionPending !== null}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity shadow-sm flux-focus-ring cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  {unauthenticatedCta.authActionPending === 'google'
                    ? 'Connecting with Google…'
                    : 'Sign in with Google'}
                </span>
              </button>
              <button
                type="button"
                onClick={unauthenticatedCta.onContinueAsGuest}
                disabled={
                  unauthenticatedCta.authActionPending !== null ||
                  unauthenticatedCta.guestUsage.locked
                }
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium bg-white dark:bg-[#0f172a] text-[var(--flux-ink-primary)] border border-[var(--flux-border-strong)] hover:border-[var(--flux-accent-border)] transition-colors flux-focus-ring cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
              >
                <UserRound className="w-4 h-4 text-[var(--flux-ink-secondary)] shrink-0" aria-hidden="true" />
                <span>
                  {unauthenticatedCta.guestUsage.used > 0
                    ? `Continue as Guest (${unauthenticatedCta.guestUsage.remaining} / ${unauthenticatedCta.guestUsage.limit} free messages left)`
                    : 'Continue as Guest (20 free messages)'}
                </span>
              </button>
            </div>
          )}
        </div>

        <div
          data-tour-id="tour-starters"
          className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3.5"
        >
          {starterCards.map((card) => {
            const isBangla = card.language === 'bn';
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onSelectStarter(card)}
                onMouseEnter={() => onHoverStarter?.(card)}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  e.currentTarget.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
                  e.currentTarget.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
                }}
                className="flux-spotlight-card group text-left flux-glass rounded-2xl p-3.5 sm:p-4 hover:border-[var(--flux-accent-border)] flux-focus-ring cursor-pointer flex flex-col justify-between gap-2.5 min-w-0"
              >
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      {card.category && (
                        <p className="text-[11px] font-medium text-[var(--flux-accent-ink)]">
                          {card.category}
                        </p>
                      )}
                      <h2
                        lang={isBangla ? 'bn' : undefined}
                        className={`text-sm font-semibold text-[var(--flux-ink-primary)] leading-snug ${
                          isBangla ? 'font-bangla' : ''
                        }`}
                      >
                        {card.title}
                      </h2>
                    </div>
                    <ArrowUpRight
                      className="w-4 h-4 shrink-0 text-[var(--flux-ink-muted)] group-hover:text-[var(--flux-accent)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 mt-0.5"
                      aria-hidden="true"
                    />
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--flux-ink-secondary)] line-clamp-2">
                    {card.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <div className="w-full max-w-6xl mx-auto space-y-5 pb-8 min-w-0">
      {messages.map((msg, index) => {
        if (msg.role === 'user') {
          const isBangla = BANGLA_REGEX.test(msg.content);
          const msgAttachments = msg.attachments ?? [];
          const msgImages = msg.images ?? [];
          const msgImageMeta = msg.imageAttachments ?? [];
          const isEditingThis = editingMessageId === msg.id;

          if (isEditingThis) {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="w-full max-w-[90%] sm:max-w-[82%] rounded-2xl p-3.5 border border-[var(--flux-accent-border)] bg-[var(--flux-surface-solid)] shadow-md space-y-2.5">
                  <label htmlFor={`edit-msg-${msg.id}`} className="sr-only">
                    Edit your message
                  </label>
                  <textarea
                    id={`edit-msg-${msg.id}`}
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEditing();
                      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        submitEdit(msg.id);
                      }
                    }}
                    rows={Math.min(8, Math.max(2, editDraft.split('\n').length))}
                    autoFocus
                    className={`w-full resize-y rounded-xl p-2.5 text-sm bg-[var(--flux-surface-muted)]/70 border border-[var(--flux-border)] text-[var(--flux-ink-primary)] focus:outline-none focus:border-[var(--flux-accent-border)] ${
                      isBangla ? 'font-bangla leading-[1.75]' : 'leading-relaxed'
                    }`}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--flux-ink-muted)]">
                      Replies after this turn will be regenerated.
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={cancelEditing}
                        className="px-3 py-1.5 rounded-xl text-xs font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => submitEdit(msg.id)}
                        disabled={!editDraft.trim() || isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45"
                      >
                        <Send className="w-3 h-3" aria-hidden="true" />
                        <span>Save &amp; Resend</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          }

          return (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="group flex flex-col items-end gap-1"
            >
              <div className="flex items-start justify-end gap-1.5 w-full">
                {onEditMessage && !isBusy && (
                  <button
                    type="button"
                    onClick={() => startEditing(msg)}
                    aria-label="Edit and resend message"
                    title="Edit & resend"
                    className="mt-2 p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity flux-focus-ring cursor-pointer shrink-0"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}

                <div
                  lang={isBangla ? 'bn' : undefined}
                  className={`flux-msg-arrival max-w-[90%] sm:max-w-[78%] min-w-0 rounded-2xl px-3.5 sm:px-4 py-2.5 sm:py-3 text-sm sm:text-[15px] whitespace-pre-wrap break-words [overflow-wrap:anywhere] border ${
                    isBangla ? 'font-bangla leading-[1.75]' : 'leading-relaxed'
                  }`}
                  style={{
                    backgroundColor: 'var(--flux-accent-tint)',
                    borderColor: 'var(--flux-accent-border)',
                    color: 'var(--flux-ink-primary)',
                  }}
                >
                  {/* Attached Image Previews (live session thumbnails with click-to-zoom) */}
                  {msgImages.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 mb-2.5">
                      {msgImages.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          onClick={() => setZoomedImage({ src: img.previewUrl, name: img.name })}
                          aria-label={`Preview image ${img.name}`}
                          title={`Click to zoom: ${img.name}`}
                          className="group/img relative rounded-xl overflow-hidden border border-[var(--flux-border)] bg-white/90 hover:border-[var(--flux-accent)] transition-colors flux-focus-ring cursor-pointer"
                        >
                          <img
                            src={img.previewUrl}
                            alt={img.name}
                            className="w-28 h-24 sm:w-36 sm:h-28 object-cover block"
                          />
                          <span className="absolute inset-0 bg-slate-950/0 group-hover/img:bg-slate-950/25 transition-colors flex items-center justify-center">
                            <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover/img:opacity-100 transition-opacity drop-shadow" />
                          </span>
                          <span className="absolute bottom-0 inset-x-0 px-1.5 py-0.5 bg-slate-950/60 text-[10px] text-white truncate text-left">
                            {img.name}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Lightweight Media Metadata Badges (video / YouTube always shown; images shown when restored from cloud without raw base64) */}
                  {(() => {
                    const visibleMeta = msgImageMeta.filter(
                      (meta) =>
                        meta.kind === 'video' ||
                        meta.kind === 'youtube' ||
                        msgImages.length === 0
                    );
                    if (visibleMeta.length === 0) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-1.5 mb-2">
                        {visibleMeta.map((meta, idx) => {
                          const isYouTube = meta.kind === 'youtube';
                          const isVideo = meta.kind === 'video';
                          const BadgeIcon = isYouTube
                            ? Youtube
                            : isVideo
                              ? Film
                              : ImageIcon;
                          const labelPrefix = isYouTube
                            ? ''
                            : isVideo
                              ? 'Video: '
                              : 'Image: ';
                          return isYouTube && meta.url ? (
                            <a
                              key={`${meta.name}-${idx}`}
                              href={meta.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={meta.url}
                              className="inline-flex items-center gap-1 max-w-[260px] px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--flux-surface-solid)]/85 border border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:border-[var(--flux-accent-border)] hover:text-[var(--flux-ink-primary)] transition-colors"
                            >
                              <BadgeIcon
                                className="w-3 h-3 shrink-0 text-rose-500"
                                aria-hidden="true"
                              />
                              <span className="truncate">{meta.name}</span>
                              <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" aria-hidden="true" />
                            </a>
                          ) : (
                            <span
                              key={`${meta.name}-${idx}`}
                              title={`${meta.name} (${meta.mimeType})`}
                              className="inline-flex items-center gap-1 max-w-[240px] px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--flux-surface-solid)]/80 border border-[var(--flux-border)] text-[var(--flux-ink-secondary)]"
                            >
                              <BadgeIcon
                                className="w-3 h-3 shrink-0"
                                style={{ color: 'var(--flux-accent)' }}
                                aria-hidden="true"
                              />
                              <span className="truncate">
                                {labelPrefix}
                                {meta.name}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {msgAttachments.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      {msgAttachments.map((att) => {
                        const isStudyBrain = att.type === 'study_brain' || att.type === 'drive';
                        const Icon =
                          att.type === 'github'
                            ? Code2
                            : isStudyBrain
                              ? Brain
                              : Globe;
                        const prefix =
                          att.type === 'github'
                            ? 'GitHub'
                            : isStudyBrain
                              ? 'Study Brain'
                              : 'Web';
                        return (
                          <span
                            key={att.id}
                            title={`${prefix}: ${att.label}`}
                            className="inline-flex items-center gap-1 max-w-[230px] px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--flux-surface-solid)]/80 border border-[var(--flux-border)] text-[var(--flux-ink-secondary)]"
                          >
                            <Icon
                              className="w-3 h-3 shrink-0"
                              style={{ color: 'var(--flux-accent)' }}
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              {prefix}: {att.label}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  {msg.content}
                </div>
              </div>
            </motion.div>
          );
        }

        let precedingUser: ChatMessageItem | undefined;
        for (let prevIdx = index - 1; prevIdx >= 0; prevIdx--) {
          if (messages[prevIdx].role === 'user') {
            precedingUser = messages[prevIdx];
            break;
          }
        }
        const prevAttachments = precedingUser?.attachments ?? [];
        const fallbackThinkingContext: ThinkingContextInfo = {
          userMessage: precedingUser?.content ?? '',
          hasStudyBrainContext: prevAttachments.some(
            (att) => att.type === 'study_brain' || att.type === 'drive'
          ),
          hasBookPdfContext: prevAttachments.some(
            (att) => att.type === 'pdf_book' || att.type === 'pdf_question'
          ),
          hasToolContext: prevAttachments.some(
            (att) => att.type === 'github' || att.type === 'web'
          ),
          hasImageContext:
            (precedingUser?.images?.length ?? 0) > 0 ||
            (precedingUser?.imageAttachments?.length ?? 0) > 0,
        };

        return (
          <AssistantMessageCard
            key={msg.id}
            message={msg}
            fallbackThinkingContext={fallbackThinkingContext}
            precedingUserPrompt={precedingUser?.content ?? ''}
            onRegenerate={onRegenerate}
            onSaveToStudyBrain={onSaveToStudyBrain}
            onQuizMe={onQuizMe}
            onDoubleCheck={onDoubleCheck}
            onApplyAuditedContent={onApplyAuditedContent}
            onZoomImage={setZoomedImage}
            isBusy={isBusy}
            isAdmin={isAdmin}
            isGuest={isGuest}
            guestLocked={guestLocked}
            onRequestGuestUnlock={onRequestGuestUnlock}
          />
        );
      })}
      <div ref={bottomRef} className="h-4" />

      {/* Click-to-Zoom Image Preview Modal */}
      <AnimatePresence>
        {zoomedImage && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Image preview: ${zoomedImage.name}`}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setZoomedImage(null)}
              className="absolute inset-0 bg-slate-950/80 backdrop-blur-xs"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.18, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="relative z-10 max-w-4xl max-h-[88vh] flex flex-col rounded-2xl overflow-hidden flux-popover-solid border border-[var(--flux-border-strong)] shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[var(--flux-border)] bg-[var(--flux-surface-solid)]">
                <span className="text-xs font-medium text-[var(--flux-ink-primary)] truncate">
                  {zoomedImage.name}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {zoomedImage.externalUrl && (
                    <a
                      href={zoomedImage.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring"
                    >
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      <span>Open</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setZoomedImage(null)}
                    aria-label="Close image preview"
                    className="p-1.5 rounded-lg text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors flux-focus-ring cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="p-3 bg-slate-950/40 flex items-center justify-center overflow-auto">
                <img
                  src={zoomedImage.src}
                  alt={zoomedImage.name}
                  className="max-w-full max-h-[76vh] object-contain rounded-lg bg-white"
                />
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
});
