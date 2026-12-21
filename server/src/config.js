// All runtime configuration comes from environment variables (see .env.example).
// Nothing secret is hard-coded here.

const env = process.env;
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));

const isProd = env.NODE_ENV === 'production';

export const config = {
  isProd,
  port: int(env.PORT, 8080),
  databaseUrl: env.DATABASE_URL || 'postgres://postgres@localhost:5432/krikbuzz',
  jwtSecret: env.JWT_SECRET || (isProd ? '' : 'dev-only-secret-change-me'),
  jwtTtl: env.JWT_TTL || '7d',
  corsOrigin: env.CORS_ORIGIN || '*',

  redisUrl: env.REDIS_URL || '',
  instanceId: env.INSTANCE_ID || env.RENDER_INSTANCE_ID || `inst-${process.pid}-${Math.random().toString(36).slice(2, 7)}`,

  simulator: {
    enabled: bool(env.SIMULATOR_ENABLED, true),
    intervalMs: Math.min(3000, Math.max(300, int(env.SIM_INTERVAL_MS, 2500))),
    oversPerInnings: Math.max(1, int(env.OVERS_PER_INNINGS, 10)),
  },

  llm: {
    provider: (env.LLM_PROVIDER || (env.GROQ_API_KEY ? 'groq' : env.GEMINI_API_KEY ? 'gemini' : env.OPENAI_COMPAT_API_KEY ? 'openai' : 'none')).toLowerCase(),
    geminiKey: env.GEMINI_API_KEY || '',
    geminiModel: env.GEMINI_MODEL || 'gemini-flash-lite-latest',
    // Groq (OpenAI-compatible API). List models: curl https://api.groq.com/openai/v1/models -H "Authorization: Bearer $GROQ_API_KEY"
    groqKey: env.GROQ_API_KEY || '',
    groqModel: env.GROQ_MODEL || 'llama-3.1-8b-instant',
    // Any other OpenAI-compatible provider (OpenRouter, Together, ...).
    openaiBaseUrl: env.OPENAI_COMPAT_BASE_URL || 'https://openrouter.ai/api/v1',
    openaiKey: env.OPENAI_COMPAT_API_KEY || '',
    openaiModel: env.OPENAI_COMPAT_MODEL || '',
    timeoutMs: int(env.LLM_TIMEOUT_MS, 5000),
    // One batched commentary call per flush: 6000 ms = 10 requests/min, inside Gemini's free-tier RPM.
    commentaryFlushMs: int(env.COMMENTARY_FLUSH_MS, 6000),
  },

  idlePauseMs: int(env.IDLE_PAUSE_MS, 0),

  chat: { limit: int(env.CHAT_LIMIT, 5), windowMs: int(env.CHAT_WINDOW_MS, 10_000), maxLen: 280 },

  seed: {
    adminEmail: env.ADMIN_EMAIL || '',
    adminPassword: env.ADMIN_PASSWORD || '',
    fanEmail: env.DEMO_FAN_EMAIL || '',
    fanPassword: env.DEMO_FAN_PASSWORD || '',
  },

  push: {
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  },
};

export function assertConfig() {
  if (!config.jwtSecret || config.jwtSecret.length < 32) {
    if (config.isProd) throw new Error('JWT_SECRET must be set (32+ chars) in production');
  }
}
