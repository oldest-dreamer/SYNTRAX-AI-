import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  LAYERS,
  getModeDisplayName,
  isAiProviderId,
  type AiProviderId,
  type LayerId,
  type WorkspaceModeId,
} from '../../config/settings';
import { db, handleFirestoreError, OperationType } from './firebase';

export type ThreadCoreId = 'auto' | 'cod' | 'nex' | 'core1';
export type ThreadCoreUsed = 'cod' | 'nex' | 'core1';

export type StoredAttachmentKind = 'image' | 'video' | 'youtube';

export interface StoredImageAttachmentMeta {
  name: string;
  mimeType: string;
  kind?: StoredAttachmentKind;
  url?: string;
}

export interface StoredWebSource {
  title: string;
  url: string;
}

export interface StoredThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  coreUsed?: ThreadCoreUsed;
  provider?: AiProviderId;
  model?: string;
  crisisAlert?: boolean;
  thinkingMs?: number;
  deepSolve?: boolean;
  webSearchUsed?: boolean;
  sources?: StoredWebSource[];
  attachments?: StoredImageAttachmentMeta[];
  createdAt: string;
}

export interface SavedThreadRecord {
  id: string;
  title: string;
  core: ThreadCoreId;
  pinned: boolean;
  messageCount: number;
  lastPreview: string;
  createdAt: string;
  updatedAt: string;
  messages: StoredThreadMessage[];
}

export interface SaveThreadInput {
  id: string;
  title: string;
  core: ThreadCoreId;
  pinned: boolean;
  messages: StoredThreadMessage[];
  isNew: boolean;
}

export const MAX_THREAD_MESSAGES = 100;
const MAX_SINGLE_STORED_MESSAGE_CHARS = 20_000;
const MAX_TOTAL_THREAD_UTF8_BYTES = 720_000; // Keep well below Firestore's 1 MiB document ceiling

export function workspaceModeToThreadCore(mode: WorkspaceModeId): ThreadCoreId {
  switch (mode) {
    case 'cse':
      return 'cod';
    case 'study':
      return 'nex';
    case 'wellness':
      return 'core1';
    default:
      return 'auto';
  }
}

export function threadCoreToWorkspaceMode(core: ThreadCoreId): WorkspaceModeId {
  switch (core) {
    case 'cod':
      return 'cse';
    case 'nex':
      return 'study';
    case 'core1':
    default:
      return 'auto';
  }
}

export function layerIdToThreadCoreUsed(layer?: LayerId): ThreadCoreUsed | undefined {
  if (layer === 'cse') return 'cod';
  if (layer === 'study') return 'nex';
  return undefined;
}

export function threadCoreUsedToLayerId(coreUsed?: ThreadCoreUsed): LayerId | undefined {
  if (coreUsed === 'cod') return 'cse';
  if (coreUsed === 'nex') return 'study';
  return undefined;
}

export function createThreadId(): string {
  const randomBytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < randomBytes.length; i++) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(randomBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `thr_${Date.now().toString(36)}_${hex}`;
}

/**
 * Generates a clean, readable ~48-char title from the first user prompt,
 * stripping markdown syntax, code fences, and newlines.
 */
export function generateSmartThreadTitle(firstUserMessage: string): string {
  const cleaned = firstUserMessage
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>]+/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return 'New Conversation';
  }

  if (cleaned.length <= 48) {
    return cleaned;
  }

  const slice = cleaned.slice(0, 48);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace >= 24 ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.replace(/[,:;.\-–—\s]+$/, '')}…`;
}

function buildLastPreview(messages: readonly StoredThreadMessage[]): string {
  const latest = messages[messages.length - 1];
  if (!latest) {
    return '';
  }
  const flat = latest.content
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/[#*_`>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 180) {
    return flat;
  }
  return `${flat.slice(0, 179).trimEnd()}…`;
}

function timestampToIso(value: unknown, fallbackIso: string): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallbackIso;
    }
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  return fallbackIso;
}

function isTransientOfflineError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (code.includes('permission-denied') || msg.includes('missing or insufficient permissions')) {
    return false;
  }
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('client is offline') ||
    msg.includes('offline') ||
    msg.includes('network')
  );
}

function normalizeCoreId(raw: unknown): ThreadCoreId {
  if (raw === 'auto' || raw === 'cod' || raw === 'nex' || raw === 'core1') {
    return raw;
  }
  return 'auto';
}

function normalizeCoreUsed(raw: unknown): ThreadCoreUsed | undefined {
  if (raw === 'cod' || raw === 'nex' || raw === 'core1') {
    return raw;
  }
  return undefined;
}

/**
 * Sanitizes and bounds the persisted message array to the latest 100 messages
 * and safely beneath Firestore's 1 MiB document size ceiling.
 */
function sanitizeMessagesForFirestore(messages: readonly StoredThreadMessage[]): StoredThreadMessage[] {
  const encoder = new TextEncoder();
  const capped = messages.slice(-MAX_THREAD_MESSAGES);
  const sanitized: StoredThreadMessage[] = [];

  for (const msg of capped) {
    const cleanContent = msg.content.trim();
    if (!cleanContent) {
      continue;
    }
    const boundedContent =
      cleanContent.length > MAX_SINGLE_STORED_MESSAGE_CHARS
        ? `${cleanContent.slice(0, MAX_SINGLE_STORED_MESSAGE_CHARS - 20).trimEnd()}\n… [trimmed]`
        : cleanContent;

    const item: StoredThreadMessage = {
      id: (msg.id || `msg_${sanitized.length}`).slice(0, 128),
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: boundedContent,
      createdAt: msg.createdAt || new Date().toISOString(),
    };

    if (msg.coreUsed) {
      item.coreUsed = msg.coreUsed;
    }
    if (msg.provider && isAiProviderId(msg.provider)) {
      item.provider = msg.provider;
    }
    if (msg.model && typeof msg.model === 'string') {
      item.model = msg.model.slice(0, 120);
    }
    if (msg.crisisAlert === true) {
      item.crisisAlert = true;
    }
    if (
      typeof msg.thinkingMs === 'number' &&
      Number.isFinite(msg.thinkingMs) &&
      msg.thinkingMs >= 0 &&
      msg.thinkingMs <= 600_000
    ) {
      item.thinkingMs = Math.round(msg.thinkingMs);
    }
    if (msg.deepSolve === true) {
      item.deepSolve = true;
    }
    if (msg.webSearchUsed === true) {
      item.webSearchUsed = true;
    }
    if (Array.isArray(msg.sources) && msg.sources.length > 0) {
      const cleanSources: StoredWebSource[] = [];
      const seenUrls = new Set<string>();
      for (const src of msg.sources.slice(0, 6)) {
        if (!src || typeof src !== 'object') continue;
        const rawUrl = typeof src.url === 'string' ? src.url.trim() : '';
        if (!rawUrl) continue;
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
          const normalized = parsed.toString().slice(0, 2048);
          if (seenUrls.has(normalized)) continue;
          seenUrls.add(normalized);
          const title =
            typeof src.title === 'string'
              ? src.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 140)
              : '';
          cleanSources.push({
            title: title || parsed.hostname.replace(/^www\./i, '') || 'Web Source',
            url: normalized,
          });
        } catch {
          // Skip malformed URLs cleanly.
        }
      }
      if (cleanSources.length > 0) {
        item.sources = cleanSources;
      }
    }
    // Firestore protection: NEVER persist raw base64 image/video blobs or data URLs;
    // keep only lightweight { name, mimeType, kind, url? } metadata.
    if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
      const cleanAtts: StoredImageAttachmentMeta[] = [];
      for (const att of msg.attachments.slice(0, 4)) {
        if (!att || typeof att !== 'object') continue;
        const name =
          typeof att.name === 'string'
            ? att.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
            : '';
        const mimeType =
          typeof att.mimeType === 'string'
            ? att.mimeType.trim().toLowerCase().slice(0, 40)
            : '';
        const kind: StoredAttachmentKind =
          att.kind === 'video' || att.kind === 'youtube' || att.kind === 'image'
            ? att.kind
            : mimeType.startsWith('video/')
              ? 'video'
              : 'image';
        let safeUrl: string | undefined;
        if (typeof att.url === 'string' && att.url.trim().length > 0) {
          try {
            const parsed = new URL(att.url.trim());
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
              safeUrl = parsed.toString().slice(0, 512);
            }
          } catch {
            // Skip malformed URLs
          }
        }
        if (name || mimeType || safeUrl) {
          cleanAtts.push({
            name:
              name ||
              (kind === 'youtube'
                ? 'YouTube Lecture'
                : kind === 'video'
                  ? 'video.mp4'
                  : 'image.jpg'),
            mimeType:
              mimeType ||
              (kind === 'youtube'
                ? 'text/uri-list'
                : kind === 'video'
                  ? 'video/mp4'
                  : 'image/jpeg'),
            kind,
            ...(safeUrl ? { url: safeUrl } : {}),
          });
        }
      }
      if (cleanAtts.length > 0) {
        item.attachments = cleanAtts;
      }
    }

    sanitized.push(item);
  }

  // Enforce total UTF-8 byte ceiling by dropping oldest messages first if needed
  let totalBytes = 0;
  const keptFromNewest: StoredThreadMessage[] = [];
  for (let i = sanitized.length - 1; i >= 0; i--) {
    const item = sanitized[i];
    const itemBytes = encoder.encode(item.content).byteLength + 240;
    if (keptFromNewest.length > 0 && totalBytes + itemBytes > MAX_TOTAL_THREAD_UTF8_BYTES) {
      break;
    }
    keptFromNewest.unshift(item);
    totalBytes += itemBytes;
  }

  return keptFromNewest;
}

function decodeStoredMessages(raw: unknown): StoredThreadMessage[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const nowIso = new Date().toISOString();
  const out: StoredThreadMessage[] = [];

  for (const item of raw.slice(-MAX_THREAD_MESSAGES)) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const role = rec.role === 'assistant' ? 'assistant' : rec.role === 'user' ? 'user' : null;
    const content = typeof rec.content === 'string' ? rec.content : '';
    if (!role || !content) {
      continue;
    }
    const coreUsed = normalizeCoreUsed(rec.coreUsed);
    const provider = isAiProviderId(rec.provider) ? rec.provider : undefined;
    const model = typeof rec.model === 'string' ? rec.model : undefined;
    const crisisAlert = rec.crisisAlert === true ? true : undefined;
    const thinkingMs =
      typeof rec.thinkingMs === 'number' &&
      Number.isFinite(rec.thinkingMs) &&
      rec.thinkingMs >= 0 &&
      rec.thinkingMs <= 600_000
        ? Math.round(rec.thinkingMs)
        : undefined;
    const deepSolve = rec.deepSolve === true ? true : undefined;
    const webSearchUsed = rec.webSearchUsed === true ? true : undefined;
    const sources: StoredWebSource[] | undefined = Array.isArray(rec.sources)
      ? rec.sources
          .slice(0, 6)
          .filter(
            (src): src is Record<string, unknown> => typeof src === 'object' && src !== null
          )
          .flatMap((src) => {
            const rawUrl = typeof src.url === 'string' ? src.url.trim() : '';
            if (!rawUrl) return [];
            try {
              const parsed = new URL(rawUrl);
              if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return [];
              const title =
                typeof src.title === 'string' && src.title.trim().length > 0
                  ? src.title.trim().slice(0, 140)
                  : parsed.hostname.replace(/^www\./i, '') || 'Web Source';
              return [{ title, url: parsed.toString().slice(0, 2048) }];
            } catch {
              return [];
            }
          })
      : undefined;
    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id
        : `msg_${out.length}`;
    const createdAt = timestampToIso(rec.createdAt, nowIso);
    const attachments: StoredImageAttachmentMeta[] | undefined = Array.isArray(rec.attachments)
      ? rec.attachments
          .slice(0, 4)
          .filter(
            (att): att is Record<string, unknown> =>
              typeof att === 'object' && att !== null
          )
          .map((att) => {
            const mimeType =
              typeof att.mimeType === 'string' && att.mimeType.trim().length > 0
                ? att.mimeType.trim().slice(0, 40)
                : 'image/jpeg';
            const kind: StoredAttachmentKind =
              att.kind === 'video' || att.kind === 'youtube' || att.kind === 'image'
                ? att.kind
                : mimeType.startsWith('video/')
                  ? 'video'
                  : 'image';
            let url: string | undefined;
            if (typeof att.url === 'string' && att.url.trim().length > 0) {
              try {
                const parsed = new URL(att.url.trim());
                if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                  url = parsed.toString().slice(0, 512);
                }
              } catch {
                // Ignore invalid URL
              }
            }
            return {
              name:
                typeof att.name === 'string' && att.name.trim().length > 0
                  ? att.name.trim().slice(0, 120)
                  : kind === 'youtube'
                    ? 'YouTube Lecture'
                    : kind === 'video'
                      ? 'video.mp4'
                      : 'image.jpg',
              mimeType,
              kind,
              ...(url ? { url } : {}),
            };
          })
      : undefined;

    out.push({
      id,
      role,
      content,
      ...(coreUsed ? { coreUsed } : {}),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(crisisAlert ? { crisisAlert } : {}),
      ...(thinkingMs !== undefined ? { thinkingMs } : {}),
      ...(deepSolve ? { deepSolve } : {}),
      ...(webSearchUsed ? { webSearchUsed } : {}),
      ...(sources && sources.length > 0 ? { sources } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      createdAt,
    });
  }

  return out;
}

function decodeThreadDocument(
  docId: string,
  data: Record<string, unknown>
): SavedThreadRecord {
  const nowIso = new Date().toISOString();
  const messages = decodeStoredMessages(data.messages);
  const title =
    typeof data.title === 'string' && data.title.trim().length > 0
      ? data.title.trim().slice(0, 160)
      : 'New Conversation';
  const core = normalizeCoreId(data.core);
  const pinned = Boolean(data.pinned);
  const rawCount = Number(data.messageCount ?? messages.length);
  const messageCount =
    Number.isFinite(rawCount) && rawCount >= 0 ? Math.round(rawCount) : messages.length;
  const lastPreview =
    typeof data.lastPreview === 'string' && data.lastPreview.length > 0
      ? data.lastPreview.slice(0, 300)
      : buildLastPreview(messages);
  const createdAt = timestampToIso(data.createdAt, nowIso);
  const updatedAt = timestampToIso(data.updatedAt, createdAt);

  return {
    id: typeof data.id === 'string' && data.id.trim().length > 0 ? data.id : docId,
    title,
    core,
    pinned,
    messageCount,
    lastPreview,
    createdAt,
    updatedAt,
    messages,
  };
}

export function sortThreads(threads: readonly SavedThreadRecord[]): SavedThreadRecord[] {
  return [...threads].sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

/**
 * Lists all saved conversations for the signed-in user directly via the
 * client-side Firebase Web SDK (`threads/{uid}/conversations`).
 */
export async function listUserThreads(uid: string): Promise<SavedThreadRecord[]> {
  const colPath = `threads/${uid}/conversations`;
  const colRef = collection(db, 'threads', uid, 'conversations');

  try {
    const snap = await getDocs(colRef);
    const results: SavedThreadRecord[] = [];
    snap.forEach((docSnap) => {
      results.push(
        decodeThreadDocument(docSnap.id, docSnap.data() as Record<string, unknown>)
      );
    });
    return sortThreads(results);
  } catch (error) {
    if (isTransientOfflineError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while listing chat threads.');
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

/**
 * Fetches a single saved conversation from Firestore (`threads/{uid}/conversations/{threadId}`).
 */
export async function getUserThread(
  uid: string,
  threadId: string
): Promise<SavedThreadRecord | null> {
  const docPath = `threads/${uid}/conversations/${threadId}`;
  const docRef = doc(db, 'threads', uid, 'conversations', threadId);

  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      return null;
    }
    return decodeThreadDocument(snap.id, snap.data() as Record<string, unknown>);
  } catch (error) {
    if (isTransientOfflineError(error)) {
      console.warn('[Syntrax AI] Firestore temporarily offline while loading thread.');
      return null;
    }
    handleFirestoreError(error, OperationType.GET, docPath);
  }
}

/**
 * Creates or updates a user's conversation thread in Firestore using the client Web SDK.
 */
export async function saveUserThread(
  uid: string,
  input: SaveThreadInput
): Promise<SavedThreadRecord> {
  const docPath = `threads/${uid}/conversations/${input.id}`;
  const docRef = doc(db, 'threads', uid, 'conversations', input.id);

  const cleanTitle =
    input.title.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160) || 'New Conversation';
  const cleanMessages = sanitizeMessagesForFirestore(input.messages);
  const lastPreview = buildLastPreview(cleanMessages);
  const nowIso = new Date().toISOString();

  const updateFields = {
    title: cleanTitle,
    core: input.core,
    pinned: Boolean(input.pinned),
    messageCount: cleanMessages.length,
    lastPreview,
    messages: cleanMessages,
    updatedAt: serverTimestamp(),
  };

  if (input.isNew) {
    try {
      await setDoc(docRef, {
        id: input.id,
        ...updateFields,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      if (isTransientOfflineError(error)) {
        console.warn('[Syntrax AI] Firestore temporarily offline while creating thread.');
      } else {
        handleFirestoreError(error, OperationType.CREATE, docPath);
      }
    }
  } else {
    try {
      await updateDoc(docRef, updateFields);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code === 'not-found') {
        try {
          await setDoc(docRef, {
            id: input.id,
            ...updateFields,
            createdAt: serverTimestamp(),
          });
        } catch (createErr) {
          if (isTransientOfflineError(createErr)) {
            console.warn('[Syntrax AI] Firestore temporarily offline while saving thread.');
          } else {
            handleFirestoreError(createErr, OperationType.CREATE, docPath);
          }
        }
      } else if (isTransientOfflineError(error)) {
        console.warn('[Syntrax AI] Firestore temporarily offline while updating thread.');
      } else {
        handleFirestoreError(error, OperationType.UPDATE, docPath);
      }
    }
  }

  return {
    id: input.id,
    title: cleanTitle,
    core: input.core,
    pinned: Boolean(input.pinned),
    messageCount: cleanMessages.length,
    lastPreview,
    createdAt: nowIso,
    updatedAt: nowIso,
    messages: cleanMessages,
  };
}

export async function renameUserThread(
  uid: string,
  threadId: string,
  newTitle: string
): Promise<string> {
  const cleanTitle = newTitle.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160);
  if (!cleanTitle) {
    throw new Error('Thread title cannot be empty.');
  }
  const docPath = `threads/${uid}/conversations/${threadId}`;
  const docRef = doc(db, 'threads', uid, 'conversations', threadId);

  try {
    await updateDoc(docRef, {
      title: cleanTitle,
      updatedAt: serverTimestamp(),
    });
    return cleanTitle;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function togglePinUserThread(
  uid: string,
  threadId: string,
  pinned: boolean
): Promise<void> {
  const docPath = `threads/${uid}/conversations/${threadId}`;
  const docRef = doc(db, 'threads', uid, 'conversations', threadId);

  try {
    await updateDoc(docRef, {
      pinned: Boolean(pinned),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteUserThread(uid: string, threadId: string): Promise<void> {
  const docPath = `threads/${uid}/conversations/${threadId}`;
  const docRef = doc(db, 'threads', uid, 'conversations', threadId);

  try {
    await deleteDoc(docRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export interface ExportableMessage {
  role: 'user' | 'assistant';
  content: string;
  layer?: LayerId;
  createdAt?: string;
}

/**
 * Formats an entire conversation into a clean, portable Markdown file (`syntrax-ai-chat-<slug>.md`)
 * with engine labels and timestamps.
 */
export function buildConversationMarkdownExport(params: {
  title: string;
  activeMode: WorkspaceModeId;
  messages: readonly ExportableMessage[];
  exportedAt?: Date;
}): { filename: string; markdown: string } {
  const now = params.exportedAt ?? new Date();
  const title = params.title.trim() || 'Syntrax AI Conversation';
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 48)
      .replace(/-+$/g, '') || 'conversation';

  const filename = `syntrax-ai-chat-${slug}.md`;
  const lines: string[] = [
    `# ${title}`,
    '',
    `- **Engine:** ${getModeDisplayName(params.activeMode)}`,
    `- **Exported:** ${now.toLocaleString()}`,
    `- **Messages:** ${params.messages.length}`,
    '',
    '---',
    '',
  ];

  for (const msg of params.messages) {
    const timestampLabel = (() => {
      if (!msg.createdAt) return '';
      const d = new Date(msg.createdAt);
      if (Number.isNaN(d.getTime())) return '';
      return ` · ${d.toLocaleString()}`;
    })();

    const speaker =
      msg.role === 'user'
        ? 'You'
        : msg.layer === 'cse' || msg.layer === 'study'
          ? `Syntrax AI (${LAYERS[msg.layer].displayName})`
          : 'Syntrax AI';

    lines.push(`## ${speaker}${timestampLabel}`);
    lines.push('');
    lines.push(msg.content.trim());
    lines.push('');
    lines.push('---');
    lines.push('');
  }

  return { filename, markdown: lines.join('\n') };
}
