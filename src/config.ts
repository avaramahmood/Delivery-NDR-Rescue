// All configuration comes from the environment, validated once at startup.
// Silent failure guarded here: a typo'd or missing variable quietly falling back to a default in production
// (e.g. a local SQLite file on Render's wiped disk). Production refuses to boot instead.
import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');
const int = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number(v)))
    .pipe(z.number().int().nonnegative());
const str = (def = '') =>
  z
    .string()
    .optional()
    .transform((v) => (v ?? '').trim() || def);

const EnvSchema = z.object({
  NODE_ENV: str('development'),
  PORT: int(3000),
  ENABLE_EVAL_HOOKS: bool,
  PUBLIC_URL: str(),
  CORS_ORIGINS: str(),

  TMS_BASE_URL: str('https://d2fx6o52qv8n2b.cloudfront.net'),
  TMS_API_KEY: str(),
  TMS_RATE_LIMIT_PER_MIN: int(28),

  TURSO_DATABASE_URL: str(),
  TURSO_AUTH_TOKEN: str(),

  SESSION_SECRET: str(),
  CRON_SECRET: str(),
  OPS_ADMIN_PASSWORD: str(),
  OPS_AGENT_PASSWORD: str(),
  OPS_VIEWER_PASSWORD: str(),

  REMINDER_AFTER_MIN: int(15),
  HANDOFF_AFTER_MIN: int(30),
  /** the public demo is shared: a pause or approval setting ends by itself. 0 = stays until changed */
  BRAND_MODE_RESET_MIN: z.coerce.number().min(0).default(60),
  SAMPLE_FEED: z.enum(['true', 'false']).default('true'),
  RETENTION_DAYS: z.coerce.number().min(0).default(0),
  OPT_OUT_SCOPE: z.enum(['shipment', 'phone']).optional().default('shipment'),
  OPS_CONTACT: str('1800-202-0505'),
  DESK_ALERT_WEBHOOK: str(),
  POLL_ENABLED: bool,
  POLL_INTERVAL_SEC: int(60),
  AUTO_CONTACT_PER_TICK: int(3),

  LLM_PROVIDERS: str(),
  LLM_TIMEOUT_MS: int(4000),
  GROQ_API_KEY: str(),
  GROQ_MODEL: str('openai/gpt-oss-120b'),
  OPENROUTER_API_KEY: str(),
  OPENROUTER_MODEL: str(),
  USD_TO_INR: z
    .string()
    .optional()
    .transform((v) => Number(v || 88)),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = EnvSchema.parse(env);
  const production = e.NODE_ENV === 'production';
  const dbUrl = e.TURSO_DATABASE_URL || 'file:./data/ndr.db';
  const problems: string[] = [];
  if (production && !dbUrl.startsWith('libsql://')) problems.push('TURSO_DATABASE_URL must be a libsql:// URL in production');
  if (production && !e.SESSION_SECRET) problems.push('SESSION_SECRET is required in production');
  if (production && !e.CRON_SECRET) problems.push('CRON_SECRET is required in production');
  if (problems.length) throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);

  return {
    production,
    metricsCacheMs: e.NODE_ENV === 'test' ? 0 : 10_000,
    port: e.PORT,
    evalHooks: e.ENABLE_EVAL_HOOKS,
    publicUrl: e.PUBLIC_URL.replace(/\/+$/, ''),
    corsOrigins: e.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    tms: { baseUrl: e.TMS_BASE_URL, apiKey: e.TMS_API_KEY, ratePerMin: e.TMS_RATE_LIMIT_PER_MIN },
    db: { url: dbUrl, authToken: e.TURSO_AUTH_TOKEN || undefined },
    sessionSecret: e.SESSION_SECRET || 'dev-only-session-secret',
    cronSecret: e.CRON_SECRET,
    opsPasswords: { admin: e.OPS_ADMIN_PASSWORD, agent: e.OPS_AGENT_PASSWORD, viewer: e.OPS_VIEWER_PASSWORD },
    agent: {
      reminderAfterMs: e.REMINDER_AFTER_MIN * 60_000,
      handoffAfterMs: e.HANDOFF_AFTER_MIN * 60_000,
      optOutScope: e.OPT_OUT_SCOPE,
      opsContact: e.OPS_CONTACT,
      brandModeResetMs: e.BRAND_MODE_RESET_MIN * 60_000,
    },
    /** days after which finished cases lose their personal details; 0 = never */
    retentionDays: e.RETENTION_DAYS,
    sampleFeed: e.SAMPLE_FEED === 'true',
    poll: { enabled: e.POLL_ENABLED, intervalSec: e.POLL_INTERVAL_SEC, autoContactPerTick: e.AUTO_CONTACT_PER_TICK },
    llm: {
      providers: e.LLM_PROVIDERS.split(',').map((s) => s.trim()).filter(Boolean),
      timeoutMs: e.LLM_TIMEOUT_MS,
      groq: { apiKey: e.GROQ_API_KEY, model: e.GROQ_MODEL },
      openrouter: { apiKey: e.OPENROUTER_API_KEY, model: e.OPENROUTER_MODEL },
      usdToInr: e.USD_TO_INR,
    },
  };
}
