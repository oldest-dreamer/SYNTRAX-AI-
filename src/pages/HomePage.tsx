import { useState } from 'react';
import { ArrowRight, Check, Layers, ShieldCheck, UserRound } from 'lucide-react';
import { motion } from 'motion/react';
import {
  APP_CONFIG,
  LAYERS,
  TIER_LIMITS,
} from '../../config/settings';
import { useAuth } from '../components/AuthContext';
import { CoreCard } from '../components/CoreCard';
import { TopBar } from '../components/TopBar';
import { DESIGN_TOKENS } from '../design-tokens';

function GoogleMark() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29a7.21 7.21 0 0 1 0-4.58V6.61H1.29a12 12 0 0 0 0 10.78l4-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1C6.23 6.87 8.88 4.76 12 4.76z"
      />
    </svg>
  );
}

type ActiveSpecialistCoreId = 'cse' | 'study';

const ACTIVE_CORE_IDS: readonly ActiveSpecialistCoreId[] = ['cse', 'study'];

const CORE_MODULE_DETAILS: Record<
  ActiveSpecialistCoreId,
  {
    routingProfile: readonly string[];
    tools: readonly string[];
    collections: readonly string[];
  }
> = {
  cse: {
    routingProfile: ['Cod Cilo Engine', 'Deep Reasoning Pipeline', '3-Gate C++20 Verifier'],
    tools: ['Codeforces & AlgoVisualizer', 'Full-Stack & GitHub Debug', 'Cybersecurity & OWASP Audit'],
    collections: ['chats', 'planner'],
  },
  study: {
    routingProfile: ['Std Arther Engine', 'Research & Citation Router', 'PDF Book & Slides Engine'],
    tools: ['Book/Slides Hybrid Search', 'Timed CSE Mock Exam', 'Technical Research Synthesis'],
    collections: ['chats', 'decks', 'planner'],
  },
};

export function HomePage() {
  const { authActionPending, authError, clearAuthError, handleGoogleSignIn, handleGuestSignIn } =
    useAuth();
  const [selectedCore, setSelectedCore] = useState<ActiveSpecialistCoreId>('cse');

  const activeLayer = LAYERS[selectedCore];
  const activeDetails = CORE_MODULE_DETAILS[selectedCore];

  return (
    <div id="top" className="min-h-screen flex flex-col bg-[#FAFAFB] text-zinc-950">
      <TopBar />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="border-b border-zinc-200/80 bg-white">
          <div className="max-w-[1160px] mx-auto px-6 lg:px-8 py-16 lg:py-24">
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: DESIGN_TOKENS.motion.easeOutExpo }}
              className="max-w-3xl space-y-6"
            >
              <p className="text-sm font-medium text-zinc-500">
                {APP_CONFIG.name} · University Study, Exam Prep &amp; Coding Assistant
              </p>

              <h1 className="font-display text-4xl sm:text-5xl lg:text-[54px] font-semibold tracking-[-0.025em] leading-[1.08] text-zinc-950">
                Universal university study and software engineering in one focused workspace
              </h1>

              <p className="text-base sm:text-lg leading-relaxed text-zinc-600 max-w-2xl">
                Built for coursework, lecture slides, textbooks, PDFs, and exam prep across every
                university discipline alongside competitive programming, debugging, and full-stack
                software development.
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={() => void handleGoogleSignIn()}
                  disabled={authActionPending !== null}
                  className="inline-flex items-center justify-center gap-2.5 px-5 py-3 text-sm font-medium text-white bg-zinc-950 rounded-lg hover:bg-zinc-800 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
                >
                  <GoogleMark />
                  <span>
                    {authActionPending === 'google'
                      ? 'Signing in with Google…'
                      : 'Sign in with Google'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleGuestSignIn()}
                  disabled={authActionPending !== null}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-zinc-900 bg-white border border-zinc-300 rounded-lg hover:bg-zinc-100 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2"
                >
                  <UserRound className="w-4 h-4 text-zinc-600" />
                  <span>
                    {authActionPending === 'guest' ? 'Starting guest session…' : 'Continue as guest'}
                  </span>
                </button>
              </div>

              {authError && (
                <div
                  role="alert"
                  className="p-4 bg-red-50 border border-red-200 rounded-lg flex items-start justify-between gap-4 max-w-2xl"
                >
                  <p className="text-sm leading-relaxed text-red-800">{authError}</p>
                  <button
                    type="button"
                    onClick={clearAuthError}
                    className="text-xs font-medium text-red-700 hover:text-red-900 underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <div className="pt-6 border-t border-zinc-100 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-zinc-500">
                <span>Auto · Smart Study &amp; Coding Router</span>
                <span aria-hidden="true">/</span>
                <span>Cod Cilo · CP/DSA, Debugging &amp; Software Dev</span>
                <span aria-hidden="true">/</span>
                <span>Std Arther · Universal Study, Exam Prep &amp; Research</span>
              </div>
            </motion.div>
          </div>
        </section>

        {/* Specialist Cores Grid */}
        <section id="cores" className="max-w-[1160px] mx-auto px-6 lg:px-8 py-16 lg:py-20 space-y-10">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-xl">
              <p className="text-xs font-medium text-zinc-500">01. Specialist Architecture</p>
              <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950">
                Strictly dedicated technical engines
              </h2>
            </div>
            <p className="text-sm text-zinc-600 max-w-md">
              Each engine maps to a clean internal route, dedicated prompt boundary, and tailored
              reasoning chain configured from a single settings registry.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {ACTIVE_CORE_IDS.map((layerId, index) => (
              <CoreCard
                key={layerId}
                index={index}
                layer={LAYERS[layerId]}
                selected={selectedCore === layerId}
                onSelect={(id) => setSelectedCore(id === 'cse' ? 'cse' : 'study')}
              />
            ))}
          </div>

          {/* Interactive Core Inspection Strip */}
          <div className="bg-white border border-zinc-200/90 rounded-[14px] p-6 lg:p-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              <div className="lg:col-span-5 space-y-3">
                <div className="flex items-center gap-2 text-xs text-zinc-500">
                  <span>Selected core specification</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{activeLayer.route}</span>
                </div>
                <h3 className="font-display text-2xl font-semibold text-zinc-950">
                  {activeLayer.displayName}
                </h3>
                <p className="text-sm leading-relaxed text-zinc-600">{activeLayer.summary}</p>
              </div>

              <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-6 pt-4 lg:pt-0 lg:pl-8 lg:border-l border-t lg:border-t-0 border-zinc-100">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-zinc-500">Routing Profile</p>
                  <ul className="space-y-1.5 text-xs font-mono text-zinc-800">
                    {activeDetails.routingProfile.map((entry) => (
                      <li key={entry} className="truncate" title={entry}>
                        {entry}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-zinc-500">Scoped Modules</p>
                  <ul className="space-y-1.5 text-sm text-zinc-700">
                    {activeDetails.tools.map((tool) => (
                      <li key={tool}>{tool}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-zinc-500">Firestore Collections</p>
                  <ul className="space-y-1.5 text-xs font-mono text-zinc-700">
                    {activeDetails.collections.map((col) => (
                      <li key={col}>/{col}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Automatic Intent Router Section */}
        <section id="router" className="border-y border-zinc-200/80 bg-white">
          <div className="max-w-[1160px] mx-auto px-6 lg:px-8 py-16 lg:py-20 space-y-10">
            <div className="space-y-2 max-w-2xl">
              <p className="text-xs font-medium text-zinc-500">02. Automatic Intent Router</p>
              <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950">
                Low-latency routing before full model execution
              </h2>
              <p className="text-sm sm:text-base leading-relaxed text-zinc-600">
                Every prompt passes through a lightweight classification chain first, dispatching
                directly to Cod Cilo or Std Arther while enforcing safety screening and Bangla or
                English token limits.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="p-6 border border-zinc-200/80 rounded-[14px] space-y-3 bg-[#FAFAFB]">
                <div className="flex items-center justify-between text-xs text-zinc-500">
                  <span className="font-mono tabular-nums">Step 01</span>
                  <ShieldCheck className="w-4 h-4 text-zinc-500" aria-hidden="true" />
                </div>
                <h3 className="font-display text-lg font-semibold text-zinc-950">
                  Verified Identity &amp; Safety
                </h3>
                <p className="text-sm leading-relaxed text-zinc-600">
                  The server validates the Firebase ID token from the Bearer header and screens
                  incoming text before routing.
                </p>
              </div>

              <div className="p-6 border border-zinc-200/80 rounded-[14px] space-y-3 bg-[#FAFAFB]">
                <div className="flex items-center justify-between text-xs text-zinc-500">
                  <span className="font-mono tabular-nums">Step 02</span>
                  <Layers className="w-4 h-4 text-zinc-500" aria-hidden="true" />
                </div>
                <h3 className="font-display text-lg font-semibold text-zinc-950">
                  Intent Classification
                </h3>
                <p className="text-sm leading-relaxed text-zinc-600">
                  Lightweight router models classify the request into{' '}
                  <span className="font-mono text-xs text-zinc-800">cse</span> or{' '}
                  <span className="font-mono text-xs text-zinc-800">study</span>.
                </p>
              </div>

              <div className="p-6 border border-zinc-200/80 rounded-[14px] space-y-3 bg-[#FAFAFB]">
                <div className="flex items-center justify-between text-xs text-zinc-500">
                  <span className="font-mono tabular-nums">Step 03</span>
                  <ArrowRight className="w-4 h-4 text-zinc-500" aria-hidden="true" />
                </div>
                <h3 className="font-display text-lg font-semibold text-zinc-950">
                  Specialist Execution
                </h3>
                <p className="text-sm leading-relaxed text-zinc-600">
                  Startup model availability checks skip unavailable IDs automatically so fallback
                  chains stay resilient without crashing.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Tier Limits Matrix */}
        <section id="limits" className="max-w-[1160px] mx-auto px-6 lg:px-8 py-16 lg:py-20 space-y-8">
          <div className="space-y-2 max-w-2xl">
            <p className="text-xs font-medium text-zinc-500">03. Usage Boundaries</p>
            <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950">
              Transparent output &amp; daily message limits
            </h2>
            <p className="text-sm leading-relaxed text-zinc-600">
              Configured centrally in{' '}
              <code className="text-xs font-mono bg-zinc-100 px-1.5 py-0.5 rounded">
                config/settings.ts
              </code>{' '}
              with Bangla-aware output budgets and server-enforced Firestore quota protection.
            </p>
          </div>

          <div className="bg-white border border-zinc-200/90 rounded-[14px] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50/70 text-xs font-medium text-zinc-500">
                    <th className="py-3.5 px-6">Limit Dimension</th>
                    <th className="py-3.5 px-6">
                      {TIER_LIMITS.free.label} · {TIER_LIMITS.free.audience}
                    </th>
                    <th className="py-3.5 px-6">
                      {TIER_LIMITS.premium.label} · {TIER_LIMITS.premium.audience}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 text-sm">
                  <tr>
                    <td className="py-4 px-6 font-medium text-zinc-900">
                      Max output tokens (English)
                    </td>
                    <td className="py-4 px-6 font-mono tabular-nums text-zinc-700">
                      {TIER_LIMITS.free.maxOutputTokens.en.toLocaleString()} tokens
                    </td>
                    <td className="py-4 px-6 font-mono tabular-nums text-zinc-950 font-medium">
                      {TIER_LIMITS.premium.maxOutputTokens.en.toLocaleString()} tokens
                    </td>
                  </tr>
                  <tr>
                    <td className="py-4 px-6 font-medium text-zinc-900">
                      Max output tokens (Bangla)
                    </td>
                    <td className="py-4 px-6 font-mono tabular-nums text-zinc-700">
                      {TIER_LIMITS.free.maxOutputTokens.bn.toLocaleString()} tokens
                    </td>
                    <td className="py-4 px-6 font-mono tabular-nums text-zinc-950 font-medium">
                      {TIER_LIMITS.premium.maxOutputTokens.bn.toLocaleString()} tokens
                    </td>
                  </tr>
                  <tr>
                    <td className="py-4 px-6 font-medium text-zinc-900">Daily message quota</td>
                    <td className="py-4 px-6 font-mono tabular-nums text-zinc-700">
                      {TIER_LIMITS.free.dailyMessageLimit} messages / day
                    </td>
                    <td className="py-4 px-6 font-mono tabular-nums text-zinc-950 font-medium">
                      Unlimited
                    </td>
                  </tr>
                  <tr>
                    <td className="py-4 px-6 font-medium text-zinc-900">
                      Client write access to tier &amp; usage
                    </td>
                    <td className="py-4 px-6 text-zinc-600">
                      <span className="inline-flex items-center gap-1.5">
                        <Check className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                        Server-only (Admin SDK)
                      </span>
                    </td>
                    <td className="py-4 px-6 text-zinc-600">
                      <span className="inline-flex items-center gap-1.5">
                        <Check className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                        Server-only (Admin SDK)
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* Architecture & Privacy Guarantees */}
        <section id="architecture" className="border-t border-zinc-200/80 bg-white">
          <div className="max-w-[1160px] mx-auto px-6 lg:px-8 py-14">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 text-sm">
              <div className="space-y-1.5">
                <h3 className="font-display font-semibold text-zinc-950">Server-Verified Auth</h3>
                <p className="text-zinc-600 leading-relaxed">
                  Every protected API endpoint verifies the Firebase ID token via the Admin SDK and
                  never trusts client-supplied user IDs.
                </p>
              </div>
              <div className="space-y-1.5">
                <h3 className="font-display font-semibold text-zinc-950">
                  Owner-Isolated Firestore
                </h3>
                <p className="text-zinc-600 leading-relaxed">
                  Security rules isolate chats, decks, planner items, and feedback per user while
                  locking tier and usage records to the server.
                </p>
              </div>
              <div className="space-y-1.5">
                <h3 className="font-display font-semibold text-zinc-950">Focused Mission</h3>
                <p className="text-zinc-600 leading-relaxed">
                  Designed strictly for university coursework across all disciplines, exam prep,
                  research, and software engineering—no novelty personas or distractions.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-200/80 bg-[#FAFAFB]">
        <div className="max-w-[1160px] mx-auto px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-zinc-500">
          <span>
            {APP_CONFIG.name} · Auto · Cod Cilo · Std Arther
          </span>
          <div className="flex items-center gap-5">
            <a href="#cores" className="hover:text-zinc-900 transition-colors">
              Cores
            </a>
            <a href="#router" className="hover:text-zinc-900 transition-colors">
              Intent Router
            </a>
            <a href="#limits" className="hover:text-zinc-900 transition-colors">
              Limits
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
