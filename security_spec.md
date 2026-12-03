# Flux AI — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Identity Isolation**: Every user-owned record in `chats`, `chats/{chatId}/messages`, `decks`, `planner`, and `feedback` MUST carry `ownerUid == request.auth.uid`. Users can never read, list, create, update, or delete another user's documents.
2. **Guest & Google Auth Support**: Flux AI explicitly supports both Google Sign-In and Firebase Anonymous Sign-In for guests; authenticated checks require `request.auth != null`.
3. **Server-Owned Billing & Quota Fields**:
   - Clients MUST NEVER create, modify, or delete `users/{uid}.tier`. Only the server via Firebase Admin SDK writes `tier`.
   - Clients MUST NEVER create, update, or delete any document under `usage/{uid_YYYY-MM-DD}`. Clients may only `get` their own daily counter document matching `^{uid}_[0-9]{4}-[0-9]{2}-[0-9]{2}$`.
4. **Master Gate Relational Sync**: Reading, creating, or deleting `chats/{chatId}/messages/{messageId}` requires the parent `chats/{chatId}` document to exist and belong to `request.auth.uid`.
5. **Strict Key & Volumetric Boundaries**: Every string field has an explicit `.size()` bound, every ID matches `^[a-zA-Z0-9_-]+$` (<= 128 chars), every array (`decks.cards`) is strictly bounded (`<= 100`), and every create/update validates keys via `hasAll`/`hasOnly` or `affectedKeys().hasOnly()`.
6. **Temporal & Immutable Field Integrity**: `createdAt` must equal `request.time` on create and remain immutable on update. `ownerUid` and `layer` are immutable after creation.
7. **Terminal State Locking**: Once a `planner/{itemId}` reaches `status == 'completed'`, subsequent client updates are rejected.
8. **Secure List Queries**: Every `allow list` evaluates `resource.data.ownerUid == request.auth.uid` directly without `get()` lookups.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Target Path | Attack Class | Payload / Action | Expected Result |
|---|-------------|--------------|------------------|-----------------|
| 1 | `/users/alice` | Privilege Escalation (Create) | Create user doc with `{ tier: "premium", createdAt: serverTimestamp(), profile: { preferredLanguage: "en" } }` | `PERMISSION_DENIED` |
| 2 | `/users/alice` | Privilege Escalation (Update) | Update own user doc adding `{ tier: "premium" }` | `PERMISSION_DENIED` |
| 3 | `/usage/alice_2026-11-29` | Quota Tampering (Write) | Create or update `{ count: 0 }` as client `alice` | `PERMISSION_DENIED` |
| 4 | `/usage/bob_2026-11-29` | Cross-Tenant Quota Read | `get` `bob`'s usage doc while authenticated as `alice` | `PERMISSION_DENIED` |
| 5 | `/users/bob` | PII Cross-User Read | `get` `/users/bob` while authenticated as `alice` | `PERMISSION_DENIED` |
| 6 | `/chats/chat_1` | Identity Spoofing | Create chat as `alice` with `{ ownerUid: "bob", layer: "cse", title: "Hijack", ... }` | `PERMISSION_DENIED` |
| 7 | `/chats/chat_1` | Shadow Field Injection | Create chat with extra ghost field `{ isVerified: true, adminOverride: true }` | `PERMISSION_DENIED` |
| 8 | `/chats/chat_1` | Layer / Owner Mutation | Update chat attempting to mutate `layer: "study"` or `ownerUid: "bob"` | `PERMISSION_DENIED` |
| 9 | `/chats/bobs_chat/messages/msg_1` | Broken Master Gate (Orphan / Cross-Owner) | Create message under `bob`'s chat while signed in as `alice` | `PERMISSION_DENIED` |
| 10 | `/decks/deck_1` | Array Exhaustion (Denial of Wallet) | Create deck with `cards` array exceeding 100 items or invalid card type | `PERMISSION_DENIED` |
| 11 | `/planner/item_1` | Terminal State Bypass | Update planner item whose existing `status == "completed"` back to `"in_progress"` | `PERMISSION_DENIED` |
| 12 | `/chats/!@#$%^&*invalid` | ID Poisoning / Oversized String | Create chat with invalid document ID characters or `title` > 160 chars | `PERMISSION_DENIED` |
