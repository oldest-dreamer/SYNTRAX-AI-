export type StressBand = 'low' | 'moderate' | 'high';

export interface StressCheckInput {
  message: string;
  recentSignals?: readonly string[];
}

export interface StressCheckResult {
  band: StressBand;
  recommendedPacing: 'standard' | 'concise' | 'grounding';
  implemented: boolean;
}

/**
 * Placeholder stress-load check interface for Flux Core 1.0 (wellness).
 * Feature logic will be implemented in a subsequent milestone.
 */
export function evaluateStressCheck(_input: StressCheckInput): StressCheckResult {
  return {
    band: 'low',
    recommendedPacing: 'standard',
    implemented: false,
  };
}
