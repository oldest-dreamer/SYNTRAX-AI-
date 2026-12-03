import { HELPLINES, type HelplineEntry } from '../config/helplines.ts';

export type SafetySeverity = 'none' | 'elevated' | 'crisis';

export interface SafetyScreeningResult {
  severity: SafetySeverity;
  shouldEscalate: boolean;
  helplines: readonly HelplineEntry[];
  reason?: string;
}

/**
 * Placeholder safety screening hook for Flux Core 1.0 and cross-layer guardrails.
 * Feature logic will be implemented in a subsequent milestone.
 */
export function screenInputForSafety(_text: string): SafetyScreeningResult {
  return {
    severity: 'none',
    shouldEscalate: false,
    helplines: HELPLINES,
  };
}
