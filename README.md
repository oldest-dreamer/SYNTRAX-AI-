# Flux AI

A focused, serious AI workspace organized around strictly **3 specialist cores** and an **automatic intent router**:

| Internal ID | Display Name | Domain | Route |
| :--- | :--- | :--- | :--- |
| `cse` | **Flux Cod Core** | Coding & Development | `/cse` |
| `study` | **Flux Nex Core** | Study & Research | `/study` |
| `wellness` | **Flux Core 1.0** | Psychology & Wellness | `/wellness` |

Flux AI is intentionally text-first and focused. It does **not** include prank modes, romantic or companion personas, roasting bots, or voice/microphone/TTS features.

---

## Project Structure

- `config/settings.ts` — Single source of truth for all model IDs, layer display names, and tier limits.
- `config/prompts.ts` — Empty system prompt placeholders (`router`, `cse`, `study`, `wellness`).
- `config/helplines.ts` — Verified crisis helpline placeholders (`[FILL_VERIFIED_*]`); replace only with officially verified numbers before enabling live wellness escalation.
- `server/` — Express API routes (`/api/health`, `/api/chat`, `/api/route-intent`, `/api/tools/*`, `/api/tier`), startup Gemini model availability checker (`server/modelCheck.ts`), environment secret loader (`server/env.ts`), and Firebase Admin ID token verification middleware (`server/middleware/auth.ts`).
- `server.ts` — Full-stack entry point serving `/api/*` alongside Vite (dev) or built static assets (`dist/`) on port `3000`.
- `core/` — Domain scaffolding (`safety.ts`, `stressCheck.ts`, `banglaText.ts`, `chunker.ts`).
- `tools/` — Tool adapters (`codeforces.ts`, `github.ts`, `webReader.ts` with SSRF URL validation).
- `src/` — React + TypeScript + Tailwind CSS + Motion frontend (`design-tokens.ts`, `lib/firebase.ts`, `components/`, `pages/`).
- `firestore.rules` & `firebase-blueprint.json` — Hardened owner-scoped Firestore rules and data schema blueprint.

---

## What Is Built Here (Inside AI Studio)

1. **Central Model & Limits Configuration**: All Gemini, Groq, and OpenRouter model IDs, layer display names, and Free/Premium token & message limits in `config/settings.ts`.
2. **Startup Gemini Model Check**: On boot, `server/modelCheck.ts` calls the Gemini models list API (`ai.models.list()`), logs which configured IDs are available to the active `GEMINI_API_KEY`, automatically skips unavailable IDs without crashing, and exposes the result on `GET /api/health`.
3. **Firebase Auth & Verified Server Middleware**:
   - Client supports **Sign in with Google** (`signInWithPopup`) and **Continue as guest** (`signInAnonymously`).
   - Protected `/api/*` endpoints verify `Authorization: Bearer <token>` using `firebase-admin/auth` (`verifyIdToken`) and never trust raw UIDs from `req.body`.
4. **Hardened Firestore Schema & Security Rules**:
   - Collections: `users/{uid}`, `usage/{uid_YYYY-MM-DD}`, `chats/{chatId}` (+ `messages/{messageId}`), `decks/{deckId}`, `planner/{itemId}`, `feedback/{feedbackId}`.
   - Users can read and write only their own `chats`, `decks`, `planner`, and `feedback`.
   - Clients can **never** write `users/{uid}.tier` or `usage/*`; those fields are reserved strictly for the server Admin SDK.
5. **Secrets Handling**: `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, and `DEMO_MODE` are read exclusively from server environment secrets (`process.env`). Missing optional keys never crash the server.

---

## What Is Built Later (Outside AI Studio)

1. **Local VS Code MCP Bridge**: A local developer daemon/extension connecting a user's workstation filesystem, git diff, and terminal diagnostics to **Flux Cod Core** over Model Context Protocol (MCP) cannot run inside a cloud browser sandbox and will be packaged separately as a local CLI/VS Code extension.
2. **Live Payment Webhooks (bKash, Nagad, SSLCommerz, Paddle)**:
   - Production webhook signature verification, idempotent transaction ledgers, and automatic subscription upgrades (`users/{uid}.tier = 'premium'`) require public webhook endpoints, merchant credentials, and production secret managers outside AI Studio preview.
3. **Server-Side Admin SDK Firestore Writes (Tier & Daily Usage Counters)**:
   - Token verification (`verifyIdToken`) works immediately on any Firebase project with no IAM setup.
   - Writing `users/{uid}.tier` and incrementing `usage/{uid_YYYY-MM-DD}` via the Firebase Admin SDK requires an upgraded, user-owned Google Cloud project with `roles/datastore.user` granted to the server runtime service account.
4. **Verified Crisis Helplines**: Populate `config/helplines.ts` with officially verified regional phone numbers and operating hours before launching **Flux Core 1.0** to real users.

---

## Firebase Console Setup Notes

- **Google Sign-In** is enabled automatically during Firebase provisioning.
- **Anonymous Sign-In (Continue as guest)**: Enable it in the Firebase Console under **Authentication → Sign-in method → Anonymous → Enable**.
- **Security Rules Review**: Always review and test `firestore.rules` with the Firebase Emulator (`firestore.rules.test.ts`) before sharing the application broadly.
