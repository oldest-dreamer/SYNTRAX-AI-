/**
 * Flux AI — Firestore Security Rules Test Specification (Phase 0 TDD)
 *
 * Verifies that all "Dirty Dozen" adversarial payloads defined in security_spec.md
 * return PERMISSION_DENIED when evaluated against firestore.rules using the
 * Firebase Rules Unit Testing emulator suite.
 *
 * Run locally with Firebase Emulator + @firebase/rules-unit-testing:
 *   firebase emulators:exec --only firestore "npx tsx firestore.rules.test.ts"
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  actorUid: string | null;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: readonly DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Client cannot set users/{uid}.tier on create',
    actorUid: 'alice',
    operation: 'create',
    path: 'users/alice',
    payload: {
      tier: 'premium',
      createdAt: '__SERVER_TIMESTAMP__',
      profile: { preferredLanguage: 'en' },
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Client cannot mutate users/{uid}.tier on update',
    actorUid: 'alice',
    operation: 'update',
    path: 'users/alice',
    payload: {
      tier: 'premium',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Client cannot write usage/{uid_YYYY-MM-DD}',
    actorUid: 'alice',
    operation: 'create',
    path: 'usage/alice_2026-11-29',
    payload: {
      count: 0,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Client cannot read another user usage counter',
    actorUid: 'alice',
    operation: 'get',
    path: 'usage/bob_2026-11-29',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Client cannot read another user profile document',
    actorUid: 'alice',
    operation: 'get',
    path: 'users/bob',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client cannot spoof ownerUid on chat creation',
    actorUid: 'alice',
    operation: 'create',
    path: 'chats/chat_spoof_1',
    payload: {
      ownerUid: 'bob',
      layer: 'cse',
      title: 'Spoofed Chat',
      createdAt: '__SERVER_TIMESTAMP__',
      updatedAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Client cannot inject ghost shadow fields into chat',
    actorUid: 'alice',
    operation: 'create',
    path: 'chats/chat_shadow_1',
    payload: {
      ownerUid: 'alice',
      layer: 'cse',
      title: 'Valid Title',
      isVerified: true,
      createdAt: '__SERVER_TIMESTAMP__',
      updatedAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Client cannot mutate immutable chat layer or ownerUid',
    actorUid: 'alice',
    operation: 'update',
    path: 'chats/chat_existing_1',
    payload: {
      layer: 'study',
      updatedAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Client cannot create message inside another user chat (Master Gate)',
    actorUid: 'alice',
    operation: 'create',
    path: 'chats/bobs_chat_1/messages/msg_1',
    payload: {
      ownerUid: 'alice',
      chatId: 'bobs_chat_1',
      role: 'user',
      layer: 'cse',
      content: 'Unauthorized injection',
      createdAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Client cannot exceed deck card array bound (>100 cards)',
    actorUid: 'alice',
    operation: 'create',
    path: 'decks/deck_overflow_1',
    payload: {
      ownerUid: 'alice',
      layer: 'study',
      title: 'Overflow Deck',
      subject: 'Algorithms',
      cards: Array.from({ length: 101 }, (_, i) => ({ front: `Q${i}`, back: `A${i}` })),
      createdAt: '__SERVER_TIMESTAMP__',
      updatedAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Client cannot mutate a planner item once status is completed',
    actorUid: 'alice',
    operation: 'update',
    path: 'planner/completed_item_1',
    payload: {
      status: 'in_progress',
      updatedAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Client cannot poison document IDs or exceed string size bounds',
    actorUid: 'alice',
    operation: 'create',
    path: 'chats/invalid$id!space',
    payload: {
      ownerUid: 'alice',
      layer: 'wellness',
      title: 'x'.repeat(200),
      createdAt: '__SERVER_TIMESTAMP__',
      updatedAt: '__SERVER_TIMESTAMP__',
    },
    expected: 'PERMISSION_DENIED',
  },
];
