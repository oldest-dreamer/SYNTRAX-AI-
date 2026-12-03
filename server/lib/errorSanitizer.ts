/**
 * Production-safe error message sanitizer for public/non-admin API responses.
 * Ensures zero provider names, model IDs, failover traces, or raw stack traces
 * ever reach non-admin users or guests, while giving clean human-readable
 * messages for temporary traffic limits and unsupported uploads.
 */

const TEMPORARY_LIMIT_REGEX =
  /\b(?:429|503|rate[\s_-]?limit(?:ed)?|too\s+many\s+requests|resource_exhausted|quota(?:\s+exceeded)?|temporarily\s+(?:busy|unavailable|overloaded)|overloaded|service\s+unavailable|timed?\s*out|timeout|cooling\s+down|all\s+(?:ai\s+)?providers?\s+(?:failed|unavailable|busy))\b/i;

const SENSITIVE_OR_TECHNICAL_LEAK_REGEX =
  /(?:\b(?:gemini|groq|mistral|openrouter|sambanova|cohere|cloudflare|z\.ai|zai|tavily|openai|anthropic|vertex|googleapis|qwen|llama|deepseek|nemotron|ernie|flash-lite|gemma|command-a|gpt-oss|glm-\d|firebase|firestore|econnrefused|econnreset|enotfound|etimedout|epipe|fetch\s+failed|socket\s+hang\s+up|typeerror|referenceerror|syntaxerror|rangeerror|aborterror|api[\s_-]?key|bearer\s+|authorization|stack\s*trace|http\s+[45]\d{2}|status(?:\s+code)?\s+[45]\d{2})\b|\bat\s+[A-Za-z0-9_$.<>]+\s*\(|\.(?:ts|js|mjs|cjs):\d+:\d+|\/app\/|node_modules)/i;

export interface SafeErrorFormatOptions {
  isAdmin: boolean;
  fallbackMessage: string;
  busyMessage?: string;
}

export function isTemporaryLimitError(rawMessage: string): boolean {
  return TEMPORARY_LIMIT_REGEX.test(rawMessage);
}

export function containsSensitiveOrTechnicalLeak(rawMessage: string): boolean {
  return SENSITIVE_OR_TECHNICAL_LEAK_REGEX.test(rawMessage);
}

export function formatSafeUserErrorMessage(
  error: unknown,
  options: SafeErrorFormatOptions
): string {
  const raw =
    error instanceof Error && typeof error.message === 'string'
      ? error.message.trim()
      : typeof error === 'string'
        ? error.trim()
        : '';

  if (!raw) {
    return options.fallbackMessage;
  }

  if (isTemporaryLimitError(raw)) {
    return (
      options.busyMessage ??
      'Syntrax AI is temporarily busy due to high demand. Please wait a few seconds and try again.'
    );
  }

  if (raw.includes('\n') || raw.length > 260 || containsSensitiveOrTechnicalLeak(raw)) {
    return options.fallbackMessage;
  }

  return raw.replace(/\bFlux\s+AI\b/gi, 'Syntrax AI');
}
