import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Code2,
  Cpu,
  Download,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { LAYERS } from '../../config/settings';
import type { ChatMessageItem } from './ChatThread';

type LabMode = 'web' | 'dryrun';
type WebEditorTab = 'html' | 'css' | 'js';
type DryRunLanguage = 'cpp' | 'python';
type ConsoleLevel = 'log' | 'info' | 'warn' | 'error';

interface ConsoleEntry {
  id: number;
  level: ConsoleLevel;
  text: string;
}

interface ExtractedCodeBlock {
  lang: string;
  code: string;
}

interface CodeLabTabProps {
  messages: readonly ChatMessageItem[];
  onSendDryRunPrompt: (prompt: string) => void;
}

const DEFAULT_HTML = `<div class="card">
  <h2>Flux Safe Code Lab</h2>
  <p>Edit HTML, CSS, and JS, then press <strong>Run Preview</strong>.</p>
  <button id="counterBtn">Clicked 0 times</button>
</div>`;

const DEFAULT_CSS = `body {
  margin: 0;
  padding: 16px;
  font-family: system-ui, -apple-system, sans-serif;
  background: #0f172a;
  color: #e2e8f0;
}
.card {
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 12px;
  padding: 16px;
}
h2 {
  margin: 0 0 6px;
  font-size: 16px;
}
p {
  margin: 0 0 12px;
  font-size: 13px;
  color: #94a3b8;
}
button {
  background: #6366f1;
  color: #fff;
  border: none;
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
  cursor: pointer;
}`;

const DEFAULT_JS = `let count = 0;
const btn = document.getElementById('counterBtn');
console.log('Sandbox ready.');
btn?.addEventListener('click', () => {
  count += 1;
  btn.textContent = \`Clicked \${count} time\${count === 1 ? '' : 's'}\`;
  console.log('Button clicked:', count);
});`;

const DEFAULT_CPP_SNIPPET = `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n;
    if (!(cin >> n)) return 0;
    long long sum = 0;
    for (int i = 0; i < n; i++) {
        long long x;
        cin >> x;
        sum += x;
    }
    cout << sum << "\\n";
    return 0;
}`;

const DEFAULT_SAMPLE_INPUT = `5
1 2 3 4 5`;

const MAX_CONSOLE_ENTRIES = 100;
const MAX_CONSOLE_TEXT_CHARS = 2000;

function createRunToken(): string {
  return `run_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function extractFencedBlocks(markdown: string): ExtractedCodeBlock[] {
  const blocks: ExtractedCodeBlock[] = [];
  const regex = /```([a-zA-Z0-9_+#.-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const lang = (match[1] ?? '').trim().toLowerCase();
    const code = (match[2] ?? '').trim();
    if (code.length > 0) {
      blocks.push({ lang, code });
    }
  }
  return blocks;
}

function buildSandboxedSrcDoc(params: {
  html: string;
  css: string;
  js: string;
  runId: string;
}): string {
  const safeCss = params.css.replace(/<\/style/gi, '<\\/style');
  const safeJs = params.js.replace(/<\/script/gi, '<\\/script');
  const serializedRunId = JSON.stringify(params.runId);

  const bridgeScript = `
(function() {
  var RUN_ID = ${serializedRunId};
  function formatArg(val) {
    if (typeof val === 'string') return val;
    if (val instanceof Error) return val.stack || val.message || String(val);
    try { return JSON.stringify(val); } catch (e) { return String(val); }
  }
  function emit(level, args) {
    try {
      var text = Array.prototype.slice.call(args).map(formatArg).join(' ');
      window.parent.postMessage({ source: 'flux-code-lab', runId: RUN_ID, level: level, text: text.slice(0, ${MAX_CONSOLE_TEXT_CHARS}) }, '*');
    } catch (e) {}
  }
  ['log', 'info', 'warn', 'error'].forEach(function(lvl) {
    var orig = console[lvl];
    console[lvl] = function() {
      emit(lvl, arguments);
      if (typeof orig === 'function') orig.apply(console, arguments);
    };
  });
  window.addEventListener('error', function(ev) {
    var msg = ev.message || 'Runtime error';
    if (ev.lineno) msg += ' (line ' + ev.lineno + ')';
    emit('error', [msg]);
  });
  window.addEventListener('unhandledrejection', function(ev) {
    emit('error', ['Unhandled Promise rejection:', ev.reason]);
  });
})();
`;

  // If the user pasted a complete HTML document, inject the bridge + optional CSS/JS cleanly
  if (/<html[\s>]/i.test(params.html) || /<!doctype\s+html/i.test(params.html)) {
    let doc = params.html;
    const headInject = `<script>${bridgeScript}<\/script>${safeCss.trim() ? `<style>${safeCss}</style>` : ''}`;
    if (/<head[\s>]/i.test(doc)) {
      doc = doc.replace(/<head([^>]*)>/i, `<head$1>${headInject}`);
    } else {
      doc = `${headInject}\n${doc}`;
    }
    if (safeJs.trim()) {
      const jsTag = `<script>${safeJs}<\/script>`;
      if (/<\/body>/i.test(doc)) {
        doc = doc.replace(/<\/body>/i, `${jsTag}</body>`);
      } else {
        doc += `\n${jsTag}`;
      }
    }
    return doc;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <script>${bridgeScript}<\/script>
  <style>${safeCss}</style>
</head>
<body>
${params.html}
  <script>
try {
${safeJs}
} catch (err) {
  console.error(err);
}
  <\/script>
</body>
</html>`;
}

export function CodeLabTab({ messages, onSendDryRunPrompt }: CodeLabTabProps) {
  const [labMode, setLabMode] = useState<LabMode>('web');
  const [webTab, setWebTab] = useState<WebEditorTab>('html');

  // Sandboxed Web Preview state
  const [htmlCode, setHtmlCode] = useState(DEFAULT_HTML);
  const [cssCode, setCssCode] = useState(DEFAULT_CSS);
  const [jsCode, setJsCode] = useState(DEFAULT_JS);
  const [runCounter, setRunCounter] = useState(1);
  const [runId, setRunId] = useState<string>(() => createRunToken());
  const [srcDoc, setSrcDoc] = useState<string>(() =>
    buildSandboxedSrcDoc({
      html: DEFAULT_HTML,
      css: DEFAULT_CSS,
      js: DEFAULT_JS,
      runId: 'initial',
    })
  );
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);

  // C++ / Python Logic & Dry-Run state
  const [dryRunLang, setDryRunLang] = useState<DryRunLanguage>('cpp');
  const [dryRunCode, setDryRunCode] = useState(DEFAULT_CPP_SNIPPET);
  const [sampleInput, setSampleInput] = useState(DEFAULT_SAMPLE_INPUT);

  const [notice, setNotice] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeRunIdRef = useRef<string>(runId);
  const logSeqRef = useRef(0);

  // Sync initial srcDoc with initial runId once on mount
  useEffect(() => {
    activeRunIdRef.current = runId;
  }, [runId]);

  useEffect(() => {
    const initialToken = createRunToken();
    activeRunIdRef.current = initialToken;
    setRunId(initialToken);
    setSrcDoc(
      buildSandboxedSrcDoc({
        html: DEFAULT_HTML,
        css: DEFAULT_CSS,
        js: DEFAULT_JS,
        runId: initialToken,
      })
    );
  }, []);

  // Strictly scoped postMessage listener capturing console output from our sandboxed iframe only
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (
        !iframeRef.current ||
        event.source !== iframeRef.current.contentWindow ||
        typeof event.data !== 'object' ||
        event.data === null
      ) {
        return;
      }

      const payload = event.data as Record<string, unknown>;
      if (payload.source !== 'flux-code-lab' || payload.runId !== activeRunIdRef.current) {
        return;
      }

      const level: ConsoleLevel =
        payload.level === 'info' ||
        payload.level === 'warn' ||
        payload.level === 'error'
          ? payload.level
          : 'log';
      const text =
        typeof payload.text === 'string'
          ? payload.text.slice(0, MAX_CONSOLE_TEXT_CHARS)
          : '';

      logSeqRef.current += 1;
      const entry: ConsoleEntry = {
        id: logSeqRef.current,
        level,
        text,
      };
      setConsoleLogs((prev) => [...prev.slice(-(MAX_CONSOLE_ENTRIES - 1)), entry]);
    }

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  function showTransientNotice(msg: string) {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 3000);
  }

  function runPreview(nextHtml = htmlCode, nextCss = cssCode, nextJs = jsCode) {
    const nextToken = createRunToken();
    activeRunIdRef.current = nextToken;
    setRunId(nextToken);
    setConsoleLogs([]);
    setRunCounter((c) => c + 1);
    setSrcDoc(
      buildSandboxedSrcDoc({
        html: nextHtml,
        css: nextCss,
        js: nextJs,
        runId: nextToken,
      })
    );
  }

  function handleResetWeb() {
    setHtmlCode(DEFAULT_HTML);
    setCssCode(DEFAULT_CSS);
    setJsCode(DEFAULT_JS);
    setWebTab('html');
    runPreview(DEFAULT_HTML, DEFAULT_CSS, DEFAULT_JS);
    showTransientNotice('Reset preview to default starter.');
  }

  function handleLoadLastCodeFromChat() {
    // Search newest assistant messages first, then fall back to any message with fenced code
    const reversed = [...messages].reverse();
    let matchedBlocks: ExtractedCodeBlock[] = [];
    for (const msg of reversed) {
      if (msg.role === 'assistant' && msg.content.includes('```')) {
        const found = extractFencedBlocks(msg.content);
        if (found.length > 0) {
          matchedBlocks = found;
          break;
        }
      }
    }

    if (matchedBlocks.length === 0) {
      showTransientNotice('No code blocks found in the current chat yet.');
      return;
    }

    const htmlBlock = matchedBlocks.find((b) => b.lang === 'html' || b.lang === 'htm');
    const cssBlock = matchedBlocks.find((b) => b.lang === 'css');
    const jsBlock = matchedBlocks.find(
      (b) => b.lang === 'js' || b.lang === 'javascript'
    );
    const cpBlock = [...matchedBlocks]
      .reverse()
      .find((b) =>
        ['cpp', 'c++', 'cc', 'cxx', 'c', 'py', 'python', 'python3'].includes(b.lang)
      );

    // If user is in Dry-Run mode and a C++/Python block exists (or no web blocks exist), load it into Dry-Run
    if ((labMode === 'dryrun' && cpBlock) || (!htmlBlock && !cssBlock && !jsBlock && cpBlock)) {
      const detectedLang: DryRunLanguage =
        cpBlock.lang === 'py' || cpBlock.lang === 'python' || cpBlock.lang === 'python3'
          ? 'python'
          : 'cpp';
      setLabMode('dryrun');
      setDryRunLang(detectedLang);
      setDryRunCode(cpBlock.code);
      showTransientNotice(
        `Loaded last ${detectedLang === 'cpp' ? 'C++' : 'Python'} code block from chat.`
      );
      return;
    }

    if (htmlBlock || cssBlock || jsBlock) {
      const nextHtml = htmlBlock ? htmlBlock.code : '';
      const nextCss = cssBlock ? cssBlock.code : '';
      const nextJs = jsBlock ? jsBlock.code : '';
      setLabMode('web');
      setHtmlCode(nextHtml);
      setCssCode(nextCss);
      setJsCode(nextJs);
      setWebTab(htmlBlock ? 'html' : jsBlock ? 'js' : 'css');
      runPreview(nextHtml, nextCss, nextJs);
      showTransientNotice('Loaded last web code block(s) from chat and ran preview.');
      return;
    }

    // Fallback: load the very last block into whichever mode is active
    const last = matchedBlocks[matchedBlocks.length - 1];
    if (labMode === 'dryrun') {
      setDryRunCode(last.code);
      showTransientNotice('Loaded last code block into Dry-Run editor.');
    } else {
      setJsCode(last.code);
      setWebTab('js');
      runPreview(htmlCode, cssCode, last.code);
      showTransientNotice('Loaded last code block into JS tab and ran preview.');
    }
  }

  function handleDryRunInCodCore() {
    const trimmedCode = dryRunCode.trim();
    if (!trimmedCode) {
      showTransientNotice('Paste C++ or Python code first before running a logic check.');
      return;
    }

    const langTag = dryRunLang === 'cpp' ? 'cpp' : 'python';
    const langLabel = dryRunLang === 'cpp' ? 'C++20' : 'Python 3';
    const inputSection = sampleInput.trim()
      ? `\nCustom Sample Input:\n\`\`\`text\n${sampleInput.trim()}\n\`\`\``
      : '\nNo custom input provided — please invent minimal edge-case tests (including n=1, boundary values, and multi-test cases).';

    const prompt = [
      `Please check the logic and dry-run this ${langLabel} solution step by step using the sample input below.`,
      'Verify:',
      '1. Step-by-step trace & exact predicted output on the given sample input.',
      '2. Potential edge cases (n=1, 0, integer overflow, 0/1-based indexing, modulo, multi-test-case state resets, TLE/MLE risks).',
      '3. If there is any bug, pinpoint the exact line and provide the corrected complete code.',
      '',
      `\`\`\`${langTag}`,
      trimmedCode,
      '```',
      inputSection,
    ].join('\n');

    onSendDryRunPrompt(prompt);
  }

  const activeWebValue =
    webTab === 'html' ? htmlCode : webTab === 'css' ? cssCode : jsCode;
  const setActiveWebValue = (val: string) => {
    if (webTab === 'html') setHtmlCode(val);
    else if (webTab === 'css') setCssCode(val);
    else setJsCode(val);
  };

  return (
    <div className="space-y-3.5">
      {/* Sub-mode switcher + Load from chat */}
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Code Lab mode"
          className="inline-flex p-0.5 rounded-xl bg-[var(--flux-surface-muted)] border border-[var(--flux-border)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={labMode === 'web'}
            onClick={() => setLabMode('web')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
              labMode === 'web'
                ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
            }`}
          >
            <Code2 className="w-3 h-3" aria-hidden="true" />
            <span>HTML/CSS/JS</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={labMode === 'dryrun'}
            onClick={() => setLabMode('dryrun')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
              labMode === 'dryrun'
                ? 'bg-[var(--flux-surface-solid)] text-[var(--flux-ink-primary)] shadow-xs'
                : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
            }`}
          >
            <Cpu className="w-3 h-3" aria-hidden="true" />
            <span>C++ / Python</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleLoadLastCodeFromChat}
          title="Load the most recent code block from chat"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-medium bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-[var(--flux-ink-secondary)] hover:text-[var(--flux-ink-primary)] hover:border-[var(--flux-accent-border)] transition-colors flux-focus-ring cursor-pointer"
        >
          <Download className="w-3 h-3" aria-hidden="true" />
          <span>Load last code</span>
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className="px-3 py-2 rounded-xl bg-[var(--flux-accent-tint)] border border-[var(--flux-accent-border)] text-[11px] text-[var(--flux-accent-ink)]"
        >
          {notice}
        </div>
      )}

      {labMode === 'web' ? (
        <div className="space-y-3">
          {/* Sandbox indicator */}
          <div className="flex items-center justify-between text-[11px] text-[var(--flux-ink-muted)]">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
              <span>Isolated sandbox (scripts only, no parent origin)</span>
            </span>
          </div>

          {/* HTML / CSS / JS Editor Tabs */}
          <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
            <div className="px-2 py-1.5 border-b border-[var(--flux-border)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(['html', 'css', 'js'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setWebTab(tab)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-mono uppercase transition-colors cursor-pointer ${
                      webTab === tab
                        ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                        : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleResetWeb}
                  title="Reset HTML, CSS, and JS"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] hover:bg-[var(--flux-surface-muted)] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  onClick={() => runPreview()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer"
                >
                  <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                  <span>Run Preview</span>
                </button>
              </div>
            </div>

            <label htmlFor="flux-codelab-web-editor" className="sr-only">
              {webTab.toUpperCase()} editor
            </label>
            <textarea
              id="flux-codelab-web-editor"
              value={activeWebValue}
              onChange={(e) => setActiveWebValue(e.target.value)}
              spellCheck={false}
              rows={8}
              placeholder={`Write ${webTab.toUpperCase()} here...`}
              className="w-full p-3 text-xs font-mono leading-relaxed bg-transparent text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none resize-y min-h-[140px]"
            />
          </div>

          {/* Sandboxed Live Preview Iframe (strictly sandbox="allow-scripts" ONLY) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--flux-ink-secondary)]">
              <span className="font-medium">Live Preview</span>
              <span className="text-[10px] font-mono text-[var(--flux-ink-muted)]">
                sandbox=&quot;allow-scripts&quot;
              </span>
            </div>
            <iframe
              ref={iframeRef}
              key={runCounter}
              title="Flux Safe Code Lab Preview"
              sandbox="allow-scripts"
              srcDoc={srcDoc}
              className="w-full h-52 rounded-xl border border-[var(--flux-border)] bg-white"
            />
          </div>

          {/* Safe Console Log / Error Capture Box */}
          <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
            <div className="px-3 py-1.5 border-b border-[var(--flux-border)] flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                <Terminal className="w-3 h-3" aria-hidden="true" />
                <span>Console ({consoleLogs.length})</span>
              </span>
              {consoleLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConsoleLogs([])}
                  aria-label="Clear console"
                  className="inline-flex items-center gap-1 text-[10px] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              )}
            </div>
            <div className="max-h-32 overflow-y-auto p-2.5 space-y-1 font-mono text-[11px]">
              {consoleLogs.length === 0 ? (
                <p className="text-[var(--flux-ink-muted)] italic">
                  Console logs and runtime errors will appear here.
                </p>
              ) : (
                consoleLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className={`px-2 py-1 rounded-md break-words whitespace-pre-wrap ${
                      entry.level === 'error'
                        ? 'bg-red-500/10 text-red-600 dark:text-red-300'
                        : entry.level === 'warn'
                          ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          : 'text-[var(--flux-ink-secondary)]'
                    }`}
                  >
                    <span className="opacity-60 mr-1.5 uppercase text-[10px]">
                      [{entry.level}]
                    </span>
                    <span>{entry.text}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : (
        /* C++ / Python Logic & Test-Case Dry-Run Helper */
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--flux-ink-primary)]">
              <AlertCircle
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--flux-accent)' }}
                aria-hidden="true"
              />
              <span>Safe Logic &amp; Sample Test Dry-Run</span>
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
              Trace C++ or Python snippets against custom test cases directly with{' '}
              {LAYERS.cse.displayName} — no unsafe binary execution required.
            </p>
          </div>

          <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
            <div className="px-3 py-1.5 border-b border-[var(--flux-border)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(['cpp', 'python'] as const).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => setDryRunLang(lang)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-mono transition-colors cursor-pointer ${
                      dryRunLang === lang
                        ? 'bg-[var(--flux-accent-tint)] text-[var(--flux-accent-ink)] font-semibold'
                        : 'text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)]'
                    }`}
                  >
                    {lang === 'cpp' ? 'C++20' : 'Python 3'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setDryRunCode('');
                  setSampleInput('');
                }}
                className="text-[11px] text-[var(--flux-ink-muted)] hover:text-[var(--flux-ink-primary)] cursor-pointer"
              >
                Clear
              </button>
            </div>

            <label htmlFor="flux-codelab-dryrun-code" className="sr-only">
              C++ or Python code snippet
            </label>
            <textarea
              id="flux-codelab-dryrun-code"
              value={dryRunCode}
              onChange={(e) => setDryRunCode(e.target.value)}
              spellCheck={false}
              rows={9}
              placeholder="Paste your C++20 or Python solution here..."
              className="w-full p-3 text-xs font-mono leading-relaxed bg-transparent text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none resize-y min-h-[150px]"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="flux-codelab-sample-input"
              className="block text-[11px] font-medium text-[var(--flux-ink-secondary)]"
            >
              Custom Sample Input (optional)
            </label>
            <textarea
              id="flux-codelab-sample-input"
              value={sampleInput}
              onChange={(e) => setSampleInput(e.target.value)}
              spellCheck={false}
              rows={3}
              placeholder="Paste Sample Test 1 or a tricky corner case..."
              className="w-full p-2.5 text-xs font-mono rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)] resize-y"
            />
          </div>

          <button
            type="button"
            onClick={handleDryRunInCodCore}
            disabled={dryRunCode.trim().length === 0}
            className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Check logic &amp; dry-run with {LAYERS.cse.displayName}</span>
          </button>
        </div>
      )}
    </div>
  );
}
