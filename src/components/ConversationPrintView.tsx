import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { LAYERS, getModeDisplayName, type WorkspaceModeId } from '../../config/settings';
import type { ChatMessageItem } from './ChatThread';
import { splitMarkdownWithFencedCodeBlocks } from './ChatThread';
import { AlgoVisualizer } from './AlgoVisualizer';
import { MarkdownRenderer } from './MarkdownRenderer';
import { MermaidDiagramCard } from './MermaidDiagramCard';

interface ConversationPrintViewProps {
  title: string;
  activeMode: WorkspaceModeId;
  messages: readonly ChatMessageItem[];
  onReadyToPrint?: () => void;
}

const PrintableMessageBody = memo(function PrintableMessageBody({
  content,
  onMermaidSettled,
}: {
  content: string;
  onMermaidSettled: () => void;
}) {
  const segments = useMemo(() => splitMarkdownWithFencedCodeBlocks(content), [content]);

  if (segments.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3">
      {segments.map((seg, idx) => {
        if (seg.kind === 'code') {
          const lang = seg.language.trim().toLowerCase();
          if (lang === 'mermaid') {
            return (
              <MermaidDiagramCard
                key={`print-mmd-${idx}`}
                code={seg.code}
                forceLight
                printMode
                onRenderSettled={onMermaidSettled}
              />
            );
          }
          if (lang === 'syntrax-viz' || lang === 'flux-viz') {
            return <AlgoVisualizer key={`print-viz-${idx}`} code={seg.code} printMode />;
          }
          return (
            <div
              key={`print-code-${idx}`}
              className="flux-print-code my-3 rounded-lg border border-slate-300 bg-slate-50 overflow-hidden"
            >
              <div className="px-3 py-1 border-b border-slate-200 bg-slate-100 text-[10px] font-mono font-semibold uppercase tracking-wider text-slate-600">
                {seg.language || 'text'}
              </div>
              <pre className="p-3 m-0 text-[11.5px] leading-relaxed font-mono text-slate-900 whitespace-pre-wrap break-words">
                <code>{seg.code}</code>
              </pre>
            </div>
          );
        }

        return <MarkdownRenderer key={`print-md-${idx}`} content={seg.text} />;
      })}
    </div>
  );
});

/**
 * Dedicated white-paper vector print sheet for native Save-as-PDF export.
 * Renders real selectable text, KaTeX vector formulas, crisp light-mode Mermaid SVGs,
 * and wrapped code blocks so both humans and AI PDF parsers read it with 100% accuracy.
 */
export const ConversationPrintView = memo(function ConversationPrintView({
  title,
  activeMode,
  messages,
  onReadyToPrint,
}: ConversationPrintViewProps) {
  const printableMessages = useMemo(
    () => messages.filter((m) => !m.error && !m.dailyLimit && m.content.trim().length > 0),
    [messages]
  );

  const expectedMermaidCount = useMemo(() => {
    let count = 0;
    for (const msg of printableMessages) {
      if (msg.role !== 'assistant') continue;
      const segs = splitMarkdownWithFencedCodeBlocks(msg.content);
      for (const seg of segs) {
        if (seg.kind === 'code' && seg.language.trim().toLowerCase() === 'mermaid') {
          count += 1;
        }
      }
    }
    return count;
  }, [printableMessages]);

  const settledCountRef = useRef(0);
  const firedReadyRef = useRef(false);

  const fireReadyOnce = useCallback(() => {
    if (firedReadyRef.current) return;
    firedReadyRef.current = true;
    onReadyToPrint?.();
  }, [onReadyToPrint]);

  const handleMermaidSettled = useCallback(() => {
    settledCountRef.current += 1;
    if (settledCountRef.current >= expectedMermaidCount) {
      window.setTimeout(fireReadyOnce, 120);
    }
  }, [expectedMermaidCount, fireReadyOnce]);

  useEffect(() => {
    settledCountRef.current = 0;
    firedReadyRef.current = false;

    if (expectedMermaidCount === 0) {
      const timer = window.setTimeout(fireReadyOnce, 140);
      return () => window.clearTimeout(timer);
    }

    // Fallback safety timer so print dialog always opens promptly even if a diagram is slow
    const fallbackTimer = window.setTimeout(fireReadyOnce, 1400);
    return () => window.clearTimeout(fallbackTimer);
  }, [expectedMermaidCount, fireReadyOnce]);

  const exportedAt = useMemo(
    () =>
      new Date().toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }),
    []
  );

  return (
    <div
      className="flux-print-sheet bg-white text-slate-900"
      aria-hidden="true"
    >
      <header className="pb-4 mb-6 border-b-2 border-slate-200">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-[11px] font-mono font-semibold uppercase tracking-widest text-cyan-800">
            Syntrax AI · Conversation Transcript
          </span>
          <span className="text-xs text-slate-500">{exportedAt}</span>
        </div>
        <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-950">
          {title}
        </h1>
        <p className="mt-1 text-xs text-slate-600">
          Engine: {getModeDisplayName(activeMode === 'wellness' ? 'auto' : activeMode)} ·{' '}
          {printableMessages.length} message
          {printableMessages.length === 1 ? '' : 's'}
        </p>
      </header>

      <div className="space-y-6">
        {printableMessages.map((msg, index) => {
          const isUser = msg.role === 'user';
          const roleLabel = isUser
            ? 'You'
            : msg.layer === 'cse' || msg.layer === 'study'
              ? `Syntrax AI (${LAYERS[msg.layer].displayName})`
              : 'Syntrax AI';

          return (
            <section
              key={`print-msg-${msg.id}-${index}`}
              className={`flux-print-turn pb-5 border-b border-slate-200/90 last:border-b-0 ${
                isUser ? 'bg-slate-50/80 rounded-xl p-4 border border-slate-200' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <span
                  className={`text-xs font-bold uppercase tracking-wider ${
                    isUser ? 'text-indigo-700' : 'text-cyan-800'
                  }`}
                >
                  {roleLabel}
                </span>
                {msg.createdAt && (
                  <span className="text-[11px] text-slate-400 font-mono">
                    {(() => {
                      try {
                        return new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        });
                      } catch {
                        return '';
                      }
                    })()}
                  </span>
                )}
              </div>

              {isUser ? (
                <div className="text-[13.5px] leading-relaxed text-slate-900 whitespace-pre-wrap break-words">
                  {msg.content}
                </div>
              ) : (
                <div className="flux-print-markdown text-[13.5px] leading-relaxed text-slate-900">
                  <PrintableMessageBody
                    content={msg.content}
                    onMermaidSettled={handleMermaidSettled}
                  />

                  {Array.isArray(msg.sources) && msg.sources.length > 0 && (
                    <div className="mt-3 pt-2 border-t border-slate-200 text-[11px] text-slate-600">
                      <span className="font-semibold text-slate-700">Sources: </span>
                      {msg.sources.map((src, sIdx) => (
                        <span key={`${src.url}-${sIdx}`}>
                          {sIdx > 0 ? ' · ' : ''}
                          {src.title} ({src.url})
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
});
