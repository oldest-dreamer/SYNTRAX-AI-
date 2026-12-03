/**
 * Syntrax AI — Central Configuration Registry
 *
 * Single source of truth for ALL model IDs, layer display names,
 * routing identifiers, and subscription tier limits.
 * No secrets live in this file; it is safe for both server and client imports.
 */

export type LayerId = 'cse' | 'study' | 'wellness';
export type UserTier = 'free' | 'premium';
export type OutputLanguage = 'en' | 'bn';

export interface LayerDefinition {
  id: LayerId;
  displayName: string;
  domain: string;
  route: `/${LayerId}`;
  summary: string;
  capabilities: readonly string[];
  modelChain: 'geminiHeavyReasoning' | 'geminiStandard';
}

export const APP_CONFIG = {
  name: 'Syntrax AI',
  tagline: 'University Study, Exam Prep & Software/Competitive Programming Assistant.',
} as const;

export const LAYER_IDS: readonly LayerId[] = ['cse', 'study', 'wellness'] as const;

export const LAYERS: Record<LayerId, LayerDefinition> = {
  cse: {
    id: 'cse',
    displayName: 'Cod Cilo',
    domain: 'Coding, CP & Software Dev',
    route: '/cse',
    summary:
      'Competitive programming & algorithms, data structures, root-cause debugging, full-stack software development across any language or framework, and defensive cybersecurity.',
    capabilities: [
      'C++20 CP/DSA proofs, 3-Gate Verifier & dry-run visualizers',
      'Full-stack software & web engineering in any language or framework',
      'Targeted bug fixes with root-cause analysis & bounds/overflow safety',
    ],
    modelChain: 'geminiHeavyReasoning',
  },
  study: {
    id: 'study',
    displayName: 'Std Arther',
    domain: 'Study, Exam Prep & Research',
    route: '/study',
    summary:
      'Universal support across any university subject, semester course, lecture slides, textbooks, PDFs, assignments, note summaries, timed mock exams, and academic research.',
    capabilities: [
      'Book & Slides PDF hybrid citations across any university discipline',
      'Step-by-step explanations, note summaries, flashcards & timed mock exams',
      'Assignment guidance, exam preparation & structured research synthesis',
    ],
    modelChain: 'geminiStandard',
  },
  wellness: {
    id: 'wellness',
    displayName: 'Syntrax Core',
    domain: 'Focus & Wellness',
    route: '/wellness',
    summary:
      'Evidence-informed reflection, stress-load check-ins, focus hygiene, and verified safety escalation.',
    capabilities: [
      'Structured stress & workload check-ins',
      'Evidence-based coping frameworks',
      'Built-in safety screening & helpline routing',
    ],
    modelChain: 'geminiStandard',
  },
} as const;

export const AI_PROVIDER_IDS = [
  'gemini',
  'sambanova',
  'openrouter',
  'mistral',
  'cohere',
  'groq',
  'cloudflare',
  'zai',
] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

export const MODEL_CHAINS = {
  router: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'],
  geminiStandard: [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3-flash-preview',
  ],
  geminiHeavyReasoning: [
    'gemini-4-carbon',
    'gemini-4-neon',
    'gemini-4-argon',
    'gemini-4-hydrogen',
    'gemini-3.1-pro-preview',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
  ],
  groq: [
    'openai/gpt-oss-120b',
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-20b',
  ],
  openRouter: [
    'baidu/ernie-5.5-flash-preview:free',
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'openrouter/free',
  ],
  openrouterHeavy: [
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'baidu/ernie-5.5-flash-preview:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'google/gemma-4-31b-it:free',
  ],
  openrouterStandard: [
    'baidu/ernie-5.5-flash-preview:free',
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'openrouter/free',
  ],
  zaiFree: [
    'glm-4.7-flash',
    'glm-4.5-flash',
  ],
  sambanovaHeavy: [
    'GLM-5.3',
    'MiniMax-M3.1-Flash',
    'gemma-4-31B-it',
    'gpt-oss-120b',
  ],
  sambanovaStandard: [
    'MiniMax-M3.1-Flash',
    'gemma-4-31B-it',
    'gpt-oss-120b',
  ],
  mistralHeavy: [
    'mistral-large-latest',
    'codestral-latest',
    'mistral-small-latest',
  ],
  mistralStandard: [
    'mistral-small-latest',
    'codestral-latest',
    'mistral-large-latest',
  ],
  cohereModels: [
    'command-a-plus-05-2026',
    'command-a-reasoning-08-2025',
    'command-a-03-2025',
  ],
  cloudflareModels: [
    '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    '@cf/openai/gpt-oss-120b',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  ],
} as const;

export type ModelChainKey = keyof typeof MODEL_CHAINS;

export interface TierLimitConfig {
  tier: UserTier;
  label: string;
  audience: string;
  maxOutputTokens: Record<OutputLanguage, number>;
  dailyMessageLimit: number | null; // null indicates unlimited
}

export const TIER_LIMITS: Record<UserTier, TierLimitConfig> = {
  free: {
    tier: 'free',
    label: 'Free',
    audience: 'For individual exploration & daily focus',
    maxOutputTokens: {
      en: 250,
      bn: 650,
    },
    dailyMessageLimit: 15,
  },
  premium: {
    tier: 'premium',
    label: 'Premium',
    audience: 'For intensive engineering, research & study',
    maxOutputTokens: {
      en: 4096,
      bn: 4096,
    },
    dailyMessageLimit: null,
  },
} as const;

export function isLayerId(value: unknown): value is LayerId {
  return typeof value === 'string' && (LAYER_IDS as readonly string[]).includes(value);
}

export type WorkspaceModeId = 'auto' | LayerId;
export type PreferredLanguageOption = OutputLanguage | 'auto';

export interface AutoModeDefinition {
  id: 'auto';
  displayName: 'Auto';
  domain: string;
  summary: string;
}

export const AUTO_MODE: AutoModeDefinition = {
  id: 'auto',
  displayName: 'Auto',
  domain: 'Study & Coding Intent Router',
  summary:
    'Automatically routes every prompt across Universal University Study, Research Mode, Coding/CP, Software Dev, and Cybersecurity.',
} as const;

export const WORKSPACE_MODE_IDS: readonly WorkspaceModeId[] = [
  'auto',
  'cse',
  'study',
  'wellness',
] as const;

export function getModeDisplayName(mode: WorkspaceModeId): string {
  return mode === 'auto' ? AUTO_MODE.displayName : LAYERS[mode].displayName;
}

export function getModeDomain(mode: WorkspaceModeId): string {
  return mode === 'auto' ? AUTO_MODE.domain : LAYERS[mode].domain;
}

