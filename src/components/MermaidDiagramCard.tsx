import { memo, useEffect, useId, useRef, useState } from 'react';
import { Check, Code2, Copy, Download, Eye, GitBranch } from 'lucide-react';
import { useTheme } from './ThemeContext';

type MermaidModule = typeof import('mermaid')['default'];

let mermaidPromise: Promise<MermaidModule> | null = null;
let renderQueue: Promise<void> = Promise.resolve();
let activeMermaidTheme: 'dark' | 'light' | null = null;

function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => mod.default);
  }
  return mermaidPromise;
}

function getMermaidConfig(mode: 'dark' | 'light') {
  if (mode === 'dark') {
    return {
      startOnLoad: false,
      securityLevel: 'strict' as const,
      suppressErrorRendering: true,
      theme: 'base' as const,
      themeVariables: {
        darkMode: true,
        background: '#070c18',
        primaryColor: '#101a33',
        primaryTextColor: '#f1f5ff',
        primaryBorderColor: '#00f0ff',
        secondaryColor: '#1a1233',
        secondaryTextColor: '#e9d5ff',
        secondaryBorderColor: '#a855f7',
        tertiaryColor: '#0d2230',
        tertiaryTextColor: '#a5f3fc',
        tertiaryBorderColor: '#38bdf8',
        lineColor: '#00f0ff',
        textColor: '#e2e8f0',
        mainBkg: '#101a33',
        nodeBorder: '#00f0ff',
        clusterBkg: '#0b1326',
        clusterBorder: '#a855f7',
        edgeLabelBackground: '#0b1020',
        actorBkg: '#101a33',
        actorBorder: '#00f0ff',
        actorTextColor: '#f1f5ff',
        actorLineColor: '#38bdf8',
        signalColor: '#00f0ff',
        signalTextColor: '#f1f5ff',
        labelBoxBkgColor: '#101a33',
        labelBoxBorderColor: '#a855f7',
        labelTextColor: '#f1f5ff',
        noteBkgColor: '#1a1233',
        noteBorderColor: '#a855f7',
        noteTextColor: '#f1f5ff',
        fontFamily: "Inter, 'Noto Sans Bengali', system-ui, sans-serif",
        fontSize: '13px',
      },
      flowchart: {
        htmlLabels: false,
        curve: 'basis' as const,
      },
      sequence: {
        useMaxWidth: true,
      },
    };
  }

  return {
    startOnLoad: false,
    securityLevel: 'strict' as const,
    suppressErrorRendering: true,
    theme: 'base' as const,
    themeVariables: {
      darkMode: false,
      background: '#ffffff',
      primaryColor: '#eef2ff',
      primaryTextColor: '#0f172a',
      primaryBorderColor: '#4f46e5',
      secondaryColor: '#ecfeff',
      secondaryTextColor: '#0f172a',
      secondaryBorderColor: '#0891b2',
      tertiaryColor: '#f5f3ff',
      tertiaryTextColor: '#1e1b4b',
      tertiaryBorderColor: '#7c3aed',
      lineColor: '#334155',
      textColor: '#0f172a',
      mainBkg: '#f8fafc',
      nodeBorder: '#4f46e5',
      clusterBkg: '#f8fafc',
      clusterBorder: '#94a3b8',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#eef2ff',
      actorBorder: '#4f46e5',
      actorTextColor: '#0f172a',
      actorLineColor: '#64748b',
      signalColor: '#0f172a',
      signalTextColor: '#0f172a',
      labelBoxBkgColor: '#f8fafc',
      labelBoxBorderColor: '#4f46e5',
      labelTextColor: '#0f172a',
      noteBkgColor: '#f5f3ff',
      noteBorderColor: '#7c3aed',
      noteTextColor: '#0f172a',
      fontFamily: "Inter, 'Noto Sans Bengali', system-ui, sans-serif",
      fontSize: '13px',
    },
    flowchart: {
      htmlLabels: false,
      curve: 'basis' as const,
    },
    sequence: {
      useMaxWidth: true,
    },
  };
}

const INLINE_HTML_TAG_REGEX =
  /<\/?(?:b|strong|i|em|u|s|del|ins|code|kbd|samp|span|small|big|sub|sup|font|mark|p|div|center|h[1-6])\b[^>]*>/gi;
const BR_TAG_REGEX = /(?:<br\s*\/?>|&lt;br\s*\/?&gt;)/gi;

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSafeSubgraphId(rawTitle: string, usedIds: Set<string>): string {
  const cleaned = rawTitle
    .replace(/["'`]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  let base = cleaned || 'Subgraph';
  if (/^\d/.test(base)) {
    base = `SG_${base}`;
  }
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Auto-fixes multi-word Mermaid subgraph declarations:
 *   `subgraph Some Multi Word Name` -> `subgraph Some_Multi_Word_Name["Some Multi Word Name"]`
 * and updates any arrow/edge lines referencing `Some Multi Word Name` (or `"Some Multi Word Name"`)
 * to reference `Some_Multi_Word_Name` so strict-mode rendering never fails.
 */
function fixMermaidSubgraphSyntax(code: string): string {
  const lines = code.split('\n');
  const titleToSafeId = new Map<string, string>();
  const usedIds = new Set<string>();

  // First pass: collect already-valid subgraph IDs and rewrite bare multi-word subgraph headers
  const rewrittenHeaderLines = lines.map((line) => {
    const validBracketMatch = /^\s*subgraph\s+([A-Za-z0-9_]+)\s*\[/i.exec(line);
    if (validBracketMatch) {
      usedIds.add(validBracketMatch[1]);
      return line;
    }

    const bareSubgraphMatch = /^(\s*subgraph\s+)(.+?)\s*$/i.exec(line);
    if (!bareSubgraphMatch) {
      return line;
    }

    const [, prefix, rawSpec] = bareSubgraphMatch;
    const trimmedSpec = rawSpec.trim();
    if (!trimmedSpec) return line;

    // Strip optional outer quotes from `subgraph "Some Multi Word Name"`
    const unquoted =
      (trimmedSpec.startsWith('"') && trimmedSpec.endsWith('"')) ||
      (trimmedSpec.startsWith("'") && trimmedSpec.endsWith("'"))
        ? trimmedSpec.slice(1, -1).trim()
        : trimmedSpec;

    // Single valid identifier like `subgraph Core` is already valid; keep it untouched
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(unquoted) && trimmedSpec === unquoted) {
      usedIds.add(unquoted);
      return line;
    }

    const safeId = buildSafeSubgraphId(unquoted, usedIds);
    const safeLabel = unquoted.replace(/"/g, "'").trim();
    titleToSafeId.set(unquoted, safeId);
    if (trimmedSpec !== unquoted) {
      titleToSafeId.set(trimmedSpec, safeId);
    }
    return `${prefix}${safeId}["${safeLabel}"]`;
  });

  if (titleToSafeId.size === 0) {
    return rewrittenHeaderLines.join('\n');
  }

  // Sort longest titles first to prevent partial replacements
  const sortedEntries = Array.from(titleToSafeId.entries()).sort(
    (a, b) => b[0].length - a[0].length
  );
  const arrowLineRegex = /(-->|---|==>|-.->|-.-|<-->|o--o|x--x|--x|--o|==>|--\s+[^\n]+?\s+-->)/;

  const finalLines = rewrittenHeaderLines.map((line) => {
    if (/^\s*subgraph\b/i.test(line) || !arrowLineRegex.test(line)) {
      return line;
    }
    let updated = line;
    for (const [rawTitle, safeId] of sortedEntries) {
      const escaped = escapeRegExpLiteral(rawTitle);
      // Replace quoted or bare title occurrences on arrow boundaries
      const quotedRegex = new RegExp(`"${escaped}"`, 'g');
      updated = updated.replace(quotedRegex, safeId);

      // Replace bare multi-word title when adjacent to start/end of line, whitespace, pipe, or arrow token
      const bareRegex = new RegExp(
        `(^|[\\s;|>\\-])(${escaped})(?=$|[\\s;\\-<ox=])`,
        'g'
      );
      updated = updated.replace(bareRegex, `$1${safeId}`);
    }
    return updated;
  });

  return finalLines.join('\n');
}

/**
 * Sanitizes LLM-generated Mermaid syntax before calling `mermaid.render` under
 * `securityLevel: 'strict'` (`htmlLabels: false`):
 * - Strips inline HTML formatting tags (`<b>`, `<i>`, `<span>`, `<code>`, etc.).
 * - Replaces `<br/>` / `<br>` inside double-quoted labels with safe `\n` line breaks.
 * - Normalizes unquoted node labels containing `<br/>` into safe double-quoted `\n` labels,
 *   and converts any remaining stray `<br/>` (e.g., edge labels or sequence arrows) to plain text.
 * - Auto-fixes bare multi-word `subgraph Some Multi Word Name` headers and matching arrow references.
 */
const EXTRA_HTML_TAG_REGEX =
  /<\/?(?:a|img|hr|table|tr|td|th|thead|tbody|ul|ol|li|pre|section|article|header|footer|nav|script|style|iframe|svg)\b[^>]*>/gi;

function sanitizeMermaidNodeLabelText(inner: string): string {
  return inner
    .replace(BR_TAG_REGEX, '\\n')
    .replace(INLINE_HTML_TAG_REGEX, '')
    .replace(EXTRA_HTML_TAG_REGEX, '')
    .replace(/</g, '&lt;')
    .trim();
}

export function sanitizeMermaidCodeForStrictMode(raw: string): string {
  let text = raw
    .replace(/\r\n?/g, '\n')
    .replace(INLINE_HTML_TAG_REGEX, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, "'")
    .replace(/(?:&apos;|&#39;)/gi, "'")
    .replace(/&amp;/gi, '&');

  // 1. Inside double-quoted strings ("..."), turn <br/> into safe Mermaid \n line breaks
  //    and escape bare `<` operators (e.g., "<1 cycle", "<= 10") into `&lt;` for strict mode.
  text = text.replace(/"([^"\n]*)"/g, (_match, inner: string) => {
    return `"${sanitizeMermaidNodeLabelText(inner)}"`;
  });

  // 2. For unquoted flowchart node labels containing <br/> or bare `<` (e.g. A[Line 1<br/>Line 2], A[<1 cycle]),
  //    safely quote the label, convert <br/> into \n, and escape bare `<` into `&lt;`.
  text = text.replace(
    /(\b[A-Za-z0-9_]+)\[([^[\]\n"]*(?:<br\s*\/?>|&lt;br\s*\/?&gt;|<(?!<))[^[\]\n"]*)\]/gi,
    (_m, id: string, body: string) => {
      if (body.trim().startsWith('<') && body.trim().endsWith('>')) {
        // Leave stereotype/shape syntax untouched if wrapped like <<interface>>
        if (/^<<.*>>$/.test(body.trim())) return `${id}[${body}]`;
      }
      const cleaned = sanitizeMermaidNodeLabelText(body).replace(/"/g, "'");
      return `${id}["${cleaned}"]`;
    }
  );
  text = text.replace(
    /(\b[A-Za-z0-9_]+)\(([^()\n"]*(?:<br\s*\/?>|&lt;br\s*\/?&gt;|<(?!<))[^()\n"]*)\)/gi,
    (_m, id: string, body: string) => {
      const cleaned = sanitizeMermaidNodeLabelText(body).replace(/"/g, "'");
      return `${id}("${cleaned}")`;
    }
  );
  text = text.replace(
    /(\b[A-Za-z0-9_]+)\{([^{}\n"]*(?:<br\s*\/?>|&lt;br\s*\/?&gt;|<(?!<))[^{}\n"]*)\}/gi,
    (_m, id: string, body: string) => {
      const cleaned = sanitizeMermaidNodeLabelText(body).replace(/"/g, "'");
      return `${id}{"${cleaned}"}`;
    }
  );

  // 3. Any remaining <br/> (e.g. inside sequence messages or unquoted edge labels |a<br/>b|) -> clean separator
  text = text.replace(BR_TAG_REGEX, ' - ');

  // 4. Auto-fix bare multi-word subgraph titles and matching arrows referencing them
  text = fixMermaidSubgraphSyntax(text);

  return text.trim();
}

/**
 * Second-pass ultra-safe sanitizer used ONLY if the first strict render still fails:
 * flattens `\n` inside quoted labels to ` - `, converts `<` / `&lt;` to plain words,
 * and removes stray semicolons/HTML tags inside quotes.
 */
function buildUltraSafeMermaidFallback(sanitized: string): string {
  return sanitized
    .replace(/"([^"\n]*)"/g, (_match, inner: string) => {
      const flat = inner
        .replace(/\\n/g, ' - ')
        .replace(INLINE_HTML_TAG_REGEX, '')
        .replace(EXTRA_HTML_TAG_REGEX, '')
        .replace(/(?:&lt;|<)=/g, 'less than or equal to ')
        .replace(/(?:&lt;|<)\s*/g, 'less than ')
        .replace(/;/g, ',')
        .replace(/\s+/g, ' ')
        .trim();
      return `"${flat}"`;
    })
    .replace(/\\n/g, ' ');
}

function enqueueMermaidRender(
  id: string,
  code: string,
  mode: 'dark' | 'light'
): Promise<string> {
  const job = renderQueue.then(async () => {
    const mermaid = await loadMermaid();
    if (activeMermaidTheme !== mode) {
      mermaid.initialize(getMermaidConfig(mode));
      activeMermaidTheme = mode;
    }
    const primaryCode = sanitizeMermaidCodeForStrictMode(code);
    try {
      const { svg } = await mermaid.render(id, primaryCode);
      return svg;
    } catch (primaryErr) {
      const strayPrimary =
        document.getElementById(`d${id}`) ?? document.getElementById(id);
      strayPrimary?.remove();

      const fallbackCode = buildUltraSafeMermaidFallback(primaryCode);
      if (fallbackCode && fallbackCode !== primaryCode) {
        const retryId = `${id}-r`;
        try {
          const { svg } = await mermaid.render(retryId, fallbackCode);
          return svg;
        } catch {
          const strayRetry =
            document.getElementById(`d${retryId}`) ?? document.getElementById(retryId);
          strayRetry?.remove();
        }
      }
      throw primaryErr;
    }
  });

  renderQueue = job.then(
    () => undefined,
    () => undefined
  );

  return job;
}

function createSafeSvgNode(rawSvg: string): SVGSVGElement | null {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
    if (doc.querySelector('parsererror')) {
      return null;
    }
    const svgEl = doc.documentElement;
    if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') {
      return null;
    }
    // Defensive scrub: remove any script tags or inline event handler attributes
    svgEl.querySelectorAll('script, foreignObject').forEach((node) => {
      if (node.tagName.toLowerCase() === 'script') {
        node.remove();
      }
    });
    const walk = [svgEl, ...Array.from(svgEl.querySelectorAll('*'))];
    for (const el of walk) {
      for (const attr of Array.from(el.attributes)) {
        const lowerName = attr.name.toLowerCase();
        if (
          lowerName.startsWith('on') ||
          ((lowerName === 'href' || lowerName === 'xlink:href') &&
            /^\s*javascript:/i.test(attr.value))
        ) {
          el.removeAttribute(attr.name);
        }
      }
    }
    svgEl.style.maxWidth = '100%';
    svgEl.style.height = 'auto';
    svgEl.style.display = 'block';
    svgEl.style.margin = '0 auto';
    return svgEl as unknown as SVGSVGElement;
  } catch {
    return null;
  }
}

export interface MermaidDiagramCardProps {
  code: string;
  isStreamingIncomplete?: boolean;
  forceLight?: boolean;
  printMode?: boolean;
  onRenderSettled?: () => void;
}

export const MermaidDiagramCard = memo(function MermaidDiagramCard({
  code,
  isStreamingIncomplete = false,
  forceLight = false,
  printMode = false,
  onRenderSettled,
}: MermaidDiagramCardProps) {
  const { theme } = useTheme();
  const effectiveMode: 'dark' | 'light' = forceLight ? 'light' : theme;
  const reactId = useId();
  const svgHostRef = useRef<HTMLDivElement | null>(null);
  const [svgMarkup, setSvgMarkup] = useState<string | null>(null);
  const [renderError, setRenderError] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed || isStreamingIncomplete) {
      return;
    }

    let cancelled = false;
    const safeDomId = `flux-mmd-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}-${Date.now().toString(36)}`;

    setRenderError(false);

    enqueueMermaidRender(safeDomId, trimmed, effectiveMode)
      .then((renderedSvg) => {
        if (cancelled) return;
        const parsed = createSafeSvgNode(renderedSvg);
        if (!parsed) {
          setSvgMarkup(null);
          setRenderError(true);
        } else {
          setSvgMarkup(renderedSvg);
          setRenderError(false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        // Remove any stray temporary mermaid container left behind on syntax errors
        const stray = document.getElementById(`d${safeDomId}`) ?? document.getElementById(safeDomId);
        stray?.remove();
        setSvgMarkup(null);
        setRenderError(true);
      })
      .finally(() => {
        if (!cancelled) {
          onRenderSettled?.();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, effectiveMode, isStreamingIncomplete, onRenderSettled, reactId]);

  useEffect(() => {
    const host = svgHostRef.current;
    if (!host) return;
    if (!svgMarkup) {
      host.replaceChildren();
      return;
    }
    const svgNode = createSafeSvgNode(svgMarkup);
    if (!svgNode) {
      host.replaceChildren();
      setRenderError(true);
      return;
    }
    host.replaceChildren(document.importNode(svgNode, true));
  }, [svgMarkup, showSource]);

  async function handleCopyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard denial cleanly
    }
  }

  function handleDownloadSvg() {
    if (!svgMarkup) return;
    try {
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `syntrax-diagram-${Date.now().toString(36)}.svg`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded(true);
      window.setTimeout(() => setDownloaded(false), 1800);
    } catch {
      // Ignore download errors cleanly
    }
  }

  if (printMode) {
    if (renderError || !svgMarkup) {
      return (
        <pre className="my-3 p-3 rounded-lg border border-slate-300 bg-slate-50 text-xs font-mono text-slate-900 whitespace-pre-wrap break-words">
          <code>{code}</code>
        </pre>
      );
    }
    return (
      <div className="flux-print-diagram my-3 p-3 rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div ref={svgHostRef} className="w-full flex items-center justify-center" />
      </div>
    );
  }

  // Graceful fallback to clean code block when Mermaid has a syntax error or is mid-stream
  if (isStreamingIncomplete || renderError) {
    return (
      <div className="flux-code-block my-3.5 max-w-full min-w-0 rounded-2xl overflow-hidden border border-[var(--flux-border)] dark:border-cyan-400/20 bg-[var(--flux-surface-solid)] dark:bg-[#070c18] shadow-sm">
        <div className="relative flex items-center justify-between gap-3 px-4 py-2 border-b border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/75 dark:bg-[#0b1326]">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-cyan-400/50 to-violet-500/45"
          />
          <div className="inline-flex items-center gap-2 min-w-0">
            <GitBranch className="w-3.5 h-3.5 text-cyan-500 dark:text-cyan-400 shrink-0" aria-hidden="true" />
            <span className="text-[11px] font-mono font-semibold text-[var(--flux-accent-ink)] uppercase tracking-wider truncate">
              {isStreamingIncomplete ? 'Mermaid · Rendering...' : 'Mermaid'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyCode()}
            className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border flux-focus-ring cursor-pointer ${
              copied
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] hover:border-[var(--flux-border)]'
            }`}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy Code</span>
              </>
            )}
          </button>
        </div>
        <pre className="p-3.5 sm:p-4 max-w-full overflow-x-auto text-[13px] leading-relaxed font-mono m-0 text-[var(--flux-ink-primary)] whitespace-pre">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="flux-code-block my-3.5 max-w-full min-w-0 rounded-2xl overflow-hidden border border-[var(--flux-border)] dark:border-cyan-400/25 bg-[var(--flux-surface-solid)]/95 dark:bg-[#070c18]/95 backdrop-blur-md shadow-sm">
      <div className="relative flex flex-wrap items-center justify-between gap-2 px-3.5 sm:px-4 py-2 border-b border-[var(--flux-border)] bg-[var(--flux-surface-muted)]/75 dark:bg-[#0b1326]">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-transparent via-cyan-400/65 to-violet-500/60"
        />
        <div className="inline-flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="w-2 h-2 rounded-full bg-gradient-to-r from-cyan-400 to-violet-500 shadow-[0_0_8px_rgba(0,240,255,0.75)] shrink-0"
          />
          <span className="text-[11px] font-mono font-semibold text-[var(--flux-accent-ink)] uppercase tracking-wider truncate">
            Diagram
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowSource((prev) => !prev)}
            title={showSource ? 'Show vector diagram' : 'View Mermaid source code'}
            className="flux-tactile inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] hover:border-[var(--flux-border)] flux-focus-ring cursor-pointer"
          >
            {showSource ? (
              <>
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Preview</span>
              </>
            ) : (
              <>
                <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Source</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyCode()}
            className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border flux-focus-ring cursor-pointer ${
              copied
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] hover:border-[var(--flux-border)]'
            }`}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy Code</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadSvg}
            disabled={!svgMarkup}
            className={`flux-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border flux-focus-ring cursor-pointer disabled:opacity-40 ${
              downloaded
                ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                : 'border-transparent text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface)] hover:border-[var(--flux-border)]'
            }`}
          >
            {downloaded ? (
              <>
                <Check className="w-3.5 h-3.5 text-cyan-500 dark:text-cyan-400" aria-hidden="true" />
                <span>Saved SVG</span>
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download SVG</span>
              </>
            )}
          </button>
        </div>
      </div>

      {showSource ? (
        <pre className="p-3.5 sm:p-4 max-w-full overflow-x-auto text-[13px] leading-relaxed font-mono m-0 text-[var(--flux-ink-primary)] whitespace-pre">
          <code>{code}</code>
        </pre>
      ) : (
        <div className="p-3.5 sm:p-5 overflow-x-auto flex items-center justify-center min-h-[110px]">
          {!svgMarkup ? (
            <div className="text-xs font-mono text-[var(--flux-ink-muted)] animate-pulse">
              Rendering diagram...
            </div>
          ) : (
            <div ref={svgHostRef} className="w-full flex items-center justify-center" />
          )}
        </div>
      )}
    </div>
  );
});
