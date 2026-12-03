import { GoogleGenAI } from '@google/genai';
import { MODEL_CHAINS } from '../config/settings.ts';
import { getServerSecrets } from './env.ts';

export interface ModelChainStatus {
  configured: readonly string[];
  available: string[];
  skipped: string[];
}

export interface GeminiModelCheckReport {
  checked: boolean;
  checkedAt: string | null;
  keyConfigured: boolean;
  error: string | null;
  totalApiModelsSeen: number;
  chains: {
    router: ModelChainStatus;
    geminiStandard: ModelChainStatus;
    geminiHeavyReasoning: ModelChainStatus;
  };
}

let cachedReport: GeminiModelCheckReport = {
  checked: false,
  checkedAt: null,
  keyConfigured: false,
  error: null,
  totalApiModelsSeen: 0,
  chains: {
    router: {
      configured: MODEL_CHAINS.router,
      available: [],
      skipped: [...MODEL_CHAINS.router],
    },
    geminiStandard: {
      configured: MODEL_CHAINS.geminiStandard,
      available: [],
      skipped: [...MODEL_CHAINS.geminiStandard],
    },
    geminiHeavyReasoning: {
      configured: MODEL_CHAINS.geminiHeavyReasoning,
      available: [],
      skipped: [...MODEL_CHAINS.geminiHeavyReasoning],
    },
  },
};

function normalizeModelId(rawName: string): string {
  return rawName.startsWith('models/') ? rawName.slice('models/'.length) : rawName;
}

function evaluateChain(
  configured: readonly string[],
  availableSet: Set<string>
): ModelChainStatus {
  const available: string[] = [];
  const skipped: string[] = [];

  for (const id of configured) {
    if (availableSet.has(id)) {
      available.push(id);
    } else {
      skipped.push(id);
    }
  }

  return { configured, available, skipped };
}

/**
 * Queries the Gemini models list API once at server startup, logs which
 * configured model IDs are available to the active GEMINI_API_KEY, and
 * automatically filters out unavailable IDs instead of crashing.
 */
export async function runStartupModelCheck(): Promise<GeminiModelCheckReport> {
  const { geminiApiKey } = getServerSecrets();
  const checkedAt = new Date().toISOString();

  if (!geminiApiKey) {
    console.warn(
      '[Syntrax AI] Startup model check skipped: GEMINI_API_KEY is not configured in server secrets.'
    );
    cachedReport = {
      checked: true,
      checkedAt,
      keyConfigured: false,
      error: 'GEMINI_API_KEY not set in server environment.',
      totalApiModelsSeen: 0,
      chains: {
        router: {
          configured: MODEL_CHAINS.router,
          available: [],
          skipped: [...MODEL_CHAINS.router],
        },
        geminiStandard: {
          configured: MODEL_CHAINS.geminiStandard,
          available: [],
          skipped: [...MODEL_CHAINS.geminiStandard],
        },
        geminiHeavyReasoning: {
          configured: MODEL_CHAINS.geminiHeavyReasoning,
          available: [],
          skipped: [...MODEL_CHAINS.geminiHeavyReasoning],
        },
      },
    };
    return cachedReport;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const availableSet = new Set<string>();
    const pager = await ai.models.list({ config: { pageSize: 100 } });

    for await (const model of pager) {
      if (model.name) {
        availableSet.add(normalizeModelId(model.name));
      }
    }

    const router = evaluateChain(MODEL_CHAINS.router, availableSet);
    const geminiStandard = evaluateChain(MODEL_CHAINS.geminiStandard, availableSet);
    const geminiHeavyReasoning = evaluateChain(MODEL_CHAINS.geminiHeavyReasoning, availableSet);

    const skippedStartupModels = new Set<string>([
      ...router.skipped,
      ...geminiStandard.skipped,
      ...geminiHeavyReasoning.skipped,
    ]);
    if (skippedStartupModels.size > 0) {
      const { blacklistModelForSession } = await import('./chatEngine.ts');
      for (const skippedId of skippedStartupModels) {
        blacklistModelForSession('gemini', skippedId, 'startup_404_unavailable');
      }
    }

    cachedReport = {
      checked: true,
      checkedAt,
      keyConfigured: true,
      error: null,
      totalApiModelsSeen: availableSet.size,
      chains: {
        router,
        geminiStandard,
        geminiHeavyReasoning,
      },
    };

    console.info(
      `[Syntrax AI] Gemini model check complete (${availableSet.size} models listed by API).`
    );
    console.info(
      `[Syntrax AI] router -> available: [${router.available.join(', ')}] | skipped: [${router.skipped.join(', ')}]`
    );
    console.info(
      `[Syntrax AI] geminiStandard -> available: [${geminiStandard.available.join(', ')}] | skipped: [${geminiStandard.skipped.join(', ')}]`
    );
    console.info(
      `[Syntrax AI] geminiHeavyReasoning -> available: [${geminiHeavyReasoning.available.join(', ')}] | skipped: [${geminiHeavyReasoning.skipped.join(', ')}]`
    );

    return cachedReport;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error listing Gemini models.';
    console.warn(`[Syntrax AI] Startup model check failed gracefully: ${message}`);

    cachedReport = {
      checked: true,
      checkedAt,
      keyConfigured: true,
      error: message,
      totalApiModelsSeen: 0,
      chains: {
        router: {
          configured: MODEL_CHAINS.router,
          available: [],
          skipped: [...MODEL_CHAINS.router],
        },
        geminiStandard: {
          configured: MODEL_CHAINS.geminiStandard,
          available: [],
          skipped: [...MODEL_CHAINS.geminiStandard],
        },
        geminiHeavyReasoning: {
          configured: MODEL_CHAINS.geminiHeavyReasoning,
          available: [],
          skipped: [...MODEL_CHAINS.geminiHeavyReasoning],
        },
      },
    };
    return cachedReport;
  }
}

export function getModelCheckReport(): GeminiModelCheckReport {
  return cachedReport;
}
