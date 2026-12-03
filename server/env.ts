import 'dotenv/config';

export interface ServerSecrets {
  geminiApiKey: string | null;
  groqApiKey: string | null;
  openRouterApiKey: string | null;
  sambanovaApiKey: string | null;
  mistralApiKey: string | null;
  cohereApiKey: string | null;
  cloudflareApiToken: string | null;
  cloudflareAccountId: string | null;
  zaiApiKey: string | null;
  tavilyApiKey: string | null;
  adminEmails: string[];
  premiumEnabled: boolean;
  demoMode: boolean;
  port: number;
  nodeEnv: string;
}

function readOptionalSecret(name: string): string | null {
  const raw = process.env[name];
  if (!raw || raw.trim().length === 0) {
    return null;
  }
  return raw.trim();
}

function parseEmailListSecret(name: string): string[] {
  const raw = process.env[name];
  if (!raw || raw.trim().length === 0) {
    return [];
  }

  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/^["'`]+|["'`]+$/g, '').trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry.includes('@'));
}

function parseBooleanSecret(name: string): boolean {
  const raw = (process.env[name] ?? '').trim().replace(/^["'`]+|["'`]+$/g, '').trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

/**
 * Reads runtime secrets strictly from process.env (server Secrets panel).
 * Missing optional keys return null/defaults and never crash the server.
 */
export function getServerSecrets(): ServerSecrets {
  const parsedPort = Number(process.env.PORT ?? 3000);
  const nodeEnv = (process.env.NODE_ENV ?? 'development').trim() || 'development';
  const isProduction = nodeEnv.toLowerCase() === 'production';
  const adminEmailSet = new Set<string>([
    ...parseEmailListSecret('ADMIN_EMAIL'),
    ...parseEmailListSecret('ADMIN_EMAILS'),
  ]);

  return {
    geminiApiKey: readOptionalSecret('GEMINI_API_KEY'),
    groqApiKey: readOptionalSecret('GROQ_API_KEY'),
    openRouterApiKey: readOptionalSecret('OPENROUTER_API_KEY'),
    sambanovaApiKey: readOptionalSecret('SAMBANOVA_API_KEY'),
    mistralApiKey: readOptionalSecret('MISTRAL_API_KEY'),
    cohereApiKey: readOptionalSecret('COHERE_API_KEY'),
    cloudflareApiToken: readOptionalSecret('CLOUDFLARE_API_TOKEN'),
    cloudflareAccountId: readOptionalSecret('CLOUDFLARE_ACCOUNT_ID'),
    zaiApiKey: readOptionalSecret('ZAI_API_KEY'),
    tavilyApiKey: readOptionalSecret('TAVILY_API_KEY'),
    adminEmails: Array.from(adminEmailSet),
    premiumEnabled: parseBooleanSecret('PREMIUM_ENABLED'),
    demoMode: isProduction ? false : parseBooleanSecret('DEMO_MODE'),
    port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000,
    nodeEnv,
  };
}

/**
 * Logs one concise startup summary line showing which AI providers are active vs skipped.
 * Never logs or exposes any key values.
 */
export function logProviderStartupSummary(): void {
  const secrets = getServerSecrets();
  const checks: Array<{ name: string; active: boolean }> = [
    { name: 'Gemini', active: Boolean(secrets.geminiApiKey) },
    { name: 'OpenRouter', active: Boolean(secrets.openRouterApiKey) },
    { name: 'SambaNova', active: Boolean(secrets.sambanovaApiKey) },
    { name: 'Mistral', active: Boolean(secrets.mistralApiKey) },
    { name: 'Cohere', active: Boolean(secrets.cohereApiKey) },
    { name: 'Groq', active: Boolean(secrets.groqApiKey) },
    {
      name: 'Cloudflare',
      active: Boolean(secrets.cloudflareApiToken && secrets.cloudflareAccountId),
    },
    { name: 'Z.ai', active: Boolean(secrets.zaiApiKey) },
  ];

  const active = checks.filter((c) => c.active).map((c) => c.name);
  const skipped = checks.filter((c) => !c.active).map((c) => c.name);

  console.info(
    `[Syntrax AI] AI Providers — active: [${active.length > 0 ? active.join(', ') : 'none'}] | skipped: [${skipped.length > 0 ? skipped.join(', ') : 'none'}] | Tavily Web Search: ${secrets.tavilyApiKey ? 'active' : 'skipped'}`
  );
}
