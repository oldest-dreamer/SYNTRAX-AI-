import { TIER_LIMITS, type OutputLanguage, type UserTier } from '../config/settings.ts';

const BANGLA_UNICODE_REGEX = /[\u0980-\u09FF]/;

/**
 * Detects whether text contains Bengali/Bangla Unicode code points.
 * Used to apply the Bangla vs English output token budgets from config/settings.ts.
 */
export function detectOutputLanguage(text: string): OutputLanguage {
  return BANGLA_UNICODE_REGEX.test(text) ? 'bn' : 'en';
}

/**
 * Resolves the configured max output token budget for a given tier and language.
 */
export function resolveMaxOutputTokens(tier: UserTier, text: string): number {
  const language = detectOutputLanguage(text);
  return TIER_LIMITS[tier].maxOutputTokens[language];
}
