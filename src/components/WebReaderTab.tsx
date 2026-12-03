import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Paperclip,
} from 'lucide-react';
import type { ChatContextAttachment } from '../lib/chatApi';
import { useAuth } from './AuthContext';

interface WebReaderDocumentResponse {
  title: string;
  url: string;
  wordCount: number;
  preview: string;
  content: string;
  truncated: boolean;
  source: 'jina' | 'direct';
}

interface WebReaderTabProps {
  attachments: readonly ChatContextAttachment[];
  maxAttachments: number;
  onAttachContext: (attachment: Omit<ChatContextAttachment, 'id'>) => void;
  onRequireSignIn: () => void;
}

function getDisplayHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function WebReaderTab({
  attachments,
  maxAttachments,
  onAttachContext,
  onRequireSignIn,
}: WebReaderTabProps) {
  const { user, getVerifiedIdToken } = useAuth();
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<WebReaderDocumentResponse | null>(null);
  const [justAttachedUrl, setJustAttachedUrl] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const raw = urlInput.trim();
    if (!raw) {
      setError('Enter a public web page URL starting with https://.');
      return;
    }

    if (!user) {
      onRequireSignIn();
      return;
    }

    const token = await getVerifiedIdToken();
    if (!token) {
      onRequireSignIn();
      return;
    }

    const normalizedUrl = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    setError(null);
    setLoading(true);

    try {
      const response = await fetch('/api/tools/web-reader', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url: normalizedUrl }),
      });

      const json = (await response.json()) as WebReaderDocumentResponse & { message?: string };
      if (!response.ok) {
        setError(json.message ?? 'Could not read that web page.');
        return;
      }

      setDoc(json);
    } catch {
      setError('Network error while reading that web page. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  const label = doc ? doc.title.slice(0, 72) : '';
  const isAlreadyAttached = doc
    ? attachments.some((item) => item.type === 'web' && item.sourceUrl === doc.url)
    : false;
  const atLimit = attachments.length >= maxAttachments && !isAlreadyAttached;

  function handleAttach() {
    if (!doc || atLimit) return;
    onAttachContext({
      type: 'web',
      label,
      sourceUrl: doc.url,
      content: `Title: ${doc.title}\nURL: ${doc.url}\n\n${doc.content}`,
    });
    setJustAttachedUrl(doc.url);
    window.setTimeout(() => setJustAttachedUrl(null), 1600);
  }

  return (
    <div className="space-y-4">
      {/* URL Input + Read Page */}
      <form onSubmit={handleSubmit} className="space-y-2">
        <label
          htmlFor="flux-webreader-url"
          className="block text-xs font-medium text-[var(--flux-ink-secondary)]"
        >
          Public Article or Documentation URL
        </label>
        <div className="flex items-center gap-2">
          <input
            id="flux-webreader-url"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://example.com/article"
            className="flex-1 min-w-0 px-3 py-2 text-xs rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] text-[var(--flux-ink-primary)] placeholder:text-[var(--flux-ink-muted)] focus:outline-none focus:border-[var(--flux-accent-border)]"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring shrink-0 cursor-pointer disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Globe className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>Read Page</span>
          </button>
        </div>
        <p className="text-[11px] text-[var(--flux-ink-muted)]">
          Extracts clean article text from public http(s) pages up to 18,000 characters.
        </p>
      </form>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-3" aria-busy="true">
          <div className="h-24 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse" />
          <div className="h-32 rounded-xl bg-[var(--flux-surface-muted)] animate-pulse" />
        </div>
      )}

      {/* Clean Title / Word-Count Preview Card */}
      {!loading && doc && (
        <div className="space-y-3.5">
          <div className="p-3.5 rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-xs font-semibold leading-snug text-[var(--flux-ink-primary)]">
                {doc.title}
              </h3>
              {isSafeExternalUrl(doc.url) && (
                <a
                  href={doc.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open original page in new tab"
                  className="text-[var(--flux-ink-muted)] hover:text-[var(--flux-accent-ink)] shrink-0 mt-0.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--flux-ink-muted)]">
              <span className="px-2 py-0.5 rounded-md bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] truncate max-w-[160px]">
                {getDisplayHost(doc.url)}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--flux-surface-muted)] border border-[var(--flux-border)] tabular-nums">
                <FileText className="w-3 h-3" aria-hidden="true" />
                <span>{doc.wordCount.toLocaleString()} words</span>
              </span>
              {doc.truncated && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-500">
                  Capped 18k
                </span>
              )}
            </div>

            <p className="text-xs leading-relaxed text-[var(--flux-ink-secondary)] pt-1 border-t border-[var(--flux-border)]/70">
              {doc.preview}
            </p>

            <div className="pt-1 flex items-center justify-end">
              <button
                type="button"
                onClick={handleAttach}
                disabled={atLimit}
                title={
                  atLimit
                    ? `You can attach up to ${maxAttachments} context items per message.`
                    : 'Attach this web article to your next chat message'
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--flux-accent)] text-[var(--flux-accent-contrast)] hover:opacity-95 transition-opacity flux-focus-ring cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {justAttachedUrl === doc.url || isAlreadyAttached ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isAlreadyAttached ? 'Attached' : 'Added'}</span>
                  </>
                ) : (
                  <>
                    <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{atLimit ? `Max ${maxAttachments} attached` : 'Attach to chat'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Scrollable Extracted Content Snippet */}
          <div className="rounded-xl bg-[var(--flux-surface-solid)] border border-[var(--flux-border)] overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--flux-border)] flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--flux-ink-secondary)]">
                Extracted content
              </span>
              <span className="text-[10px] text-[var(--flux-ink-muted)] tabular-nums">
                {doc.content.length.toLocaleString()} chars
              </span>
            </div>
            <div className="p-3 text-xs leading-relaxed text-[var(--flux-ink-secondary)] max-h-60 overflow-y-auto whitespace-pre-wrap break-words">
              {doc.content.slice(0, 4000)}
              {doc.content.length > 4000 ? '\n…' : ''}
            </div>
          </div>
        </div>
      )}

      {/* Empty Hint */}
      {!loading && !doc && !error && (
        <div className="p-4 rounded-xl border border-dashed border-[var(--flux-border)] text-center space-y-1.5">
          <BookOpen className="w-5 h-5 mx-auto text-[var(--flux-ink-muted)]" aria-hidden="true" />
          <p className="text-xs font-medium text-[var(--flux-ink-primary)]">
            Read articles, docs, &amp; research pages
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--flux-ink-muted)]">
            Paste any public webpage URL to extract clean readable text and attach it directly to your chat with any Flux core.
          </p>
        </div>
      )}
    </div>
  );
}
