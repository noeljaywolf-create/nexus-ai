import { z } from "zod";
import "dotenv/config";
import { parseBaseUrls, normalizeBaseUrl } from "./outbound-urls.js";

const envSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  APP_DATABASE_URL: z
    .string()
    .min(1)
    .optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /**
   * Run background workers inside the API process (default, preserves local
   * behaviour). Set to "false" when deploying the dedicated worker process
   * (node dist/worker.js) so web and worker have independent DB pool budgets.
   */
  WORKERS_IN_API: z.enum(["true", "false"]).default("true"),
  DB_SSL_MODE: z.enum(["disable", "require", "no-verify"]).default("disable"),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(300_000).default(30_000),
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(0).max(300_000).default(30_000),
  DB_APPLICATION_NAME: z.string().min(1).max(63).default("nexus-api"),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters"),
  JWT_EXPIRES_IN: z.string().default("1h"),
  /**
   * Reverse-proxy trust. Kept as a raw string; parsed by
   * parseTrustProxy(). Defaults to "false" (never trust
   * X-Forwarded-*), see src/config/trust-proxy.ts for accepted values.
   */
  TRUST_PROXY: z.string().optional(),

  /** Encryption key for per-tenant secrets. Required in production. */
  SECRETS_ENCRYPTION_KEY: z.string().optional(),
  /** Comma-separated previous encryption keys for dual-decrypt during rotation. */
  SECRETS_ENCRYPTION_KEY_PREVIOUS: z.string().optional(),

  /** WhatsApp Cloud API (platform-level app). */
  WHATSAPP_APP_SECRET: z.string().optional(),
  WHATSAPP_APP_ID: z.string().regex(/^\d+$/).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v22.0"),
  // Meta Ads/OAuth/CAPI use their own Graph version knob so a WhatsApp-driven
  // bump (or an Ads API sunset) cannot break the other product surface.
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v22.0"),
  WHATSAPP_GRAPH_URL: z.string().default("https://graph.facebook.com"),
  WHATSAPP_SEND_MODE: z.enum(["log", "live"]).default("log"),
  /** Meta Embedded Signup / Facebook Login for Business config ID (optional). */
  META_EMBEDDED_SIGNUP_CONFIG_ID: z.string().trim().min(1).optional(),
  /** Meta Ads app (optional, separate from WhatsApp app). If set, Meta Ads Connect uses these instead of WHATSAPP_APP_ID/SECRET. */
  META_ADS_APP_ID: z.string().regex(/^\d+$/).optional(),
  META_ADS_APP_SECRET: z.string().optional(),
  /** Free-form WhatsApp messages are only allowed this long after inbound. */
  WHATSAPP_SERVICE_WINDOW_HOURS: z.coerce
    .number()
    .int()
    .positive()
    .default(24),

  /** Google OAuth (platform-level) for one-click Google connect (GA4/Ads). */
  GOOGLE_OAUTH_CLIENT_ID: z.string().trim().min(1).optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().trim().min(1).optional(),
  GOOGLE_OAUTH_REDIRECT_URI: z.string().url().optional(),
  /** Public base URL of this API, used for OAuth callbacks when redirect URI is not explicitly set. */
  API_PUBLIC_URL: z.string().url().optional(),

  /** Where inbound media is stored when WHATSAPP_SEND_MODE=live. */
  MEDIA_STORAGE_DIR: z.string().default("./storage/media"),
  MEDIA_MAX_BYTES: z.coerce.number().int().positive().max(100_000_000).default(25_000_000),
  /** Comma-separated browser origins allowed to access MCP. No Origin is OK. */
  MCP_ALLOWED_ORIGINS: z.string().default(""),
  /** Comma-separated browser origins allowed by CORS. If empty, APP_PUBLIC_URL is used in production and localhost is allowed in development. */
  CORS_ALLOWED_ORIGINS: z.string().default(""),
  LLM_OPENAI_BASE_URLS: z.string().default("https://api.openai.com"),
  LLM_ANTHROPIC_BASE_URLS: z.string().default("https://api.anthropic.com"),
  LLM_GEMINI_BASE_URLS: z.string().default("https://generativelanguage.googleapis.com"),
  LLM_OLLAMA_BASE_URLS: z.string().default(""),
  /** Optional extra approved routes for catalogue providers sharing the OpenAI wire kind. */
  LLM_GROQ_BASE_URLS: z.string().default(""),
  LLM_OPENROUTER_BASE_URLS: z.string().default(""),
  /** Additional approval for private addresses or plain HTTP on an allowed URL. */
  LLM_PRIVATE_BASE_URLS: z.string().default(""),
  /** Per-workspace monthly AI token budget. 0 = unlimited (metering still recorded). */
  AI_BUDGET_TOKENS_PER_ORG_PER_MONTH: z.coerce.number().int().min(0).default(5_000_000),
  /** Per-workspace inbound AI call cap per rolling hour (abuse isolation). 0 = off. */
  AI_INBOUND_MAX_CALLS_PER_HOUR_PER_ORG: z.coerce.number().int().min(0).default(600),
  /** Per-workspace media operations cap per month (generation/download metering). 0 = unlimited (metering still recorded). */
  AI_MEDIA_MAX_EVENTS_PER_ORG_PER_MONTH: z.coerce.number().int().min(0).default(0),

  /** Recovery mail defaults to no-network development delivery. */
  EMAIL_SEND_MODE: z.enum(["log", "smtp"]).default("log"),
  EMAIL_FROM: z.email().optional(),
  APP_PUBLIC_URL: z.url().default("http://127.0.0.1:3001"),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),

  /** Postgres-backed webhook queue worker. */
  WEBHOOK_WORKER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(2000),
  WEBHOOK_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .positive()
    .max(20)
    .default(5),

  DEV_API_KEY: z.string().optional(),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
}).superRefine((value, context) => {
  const issue = (field: string, message: string): void => {
    context.addIssue({ code: "custom", path: [field], message });
  };
  if (value.NODE_ENV === "production" && value.EMAIL_SEND_MODE !== "smtp") {
    issue("EMAIL_SEND_MODE", "Production recovery requires SMTP delivery");
  }
  if (value.EMAIL_SEND_MODE === "smtp") {
    if (!value.SMTP_HOST) issue("SMTP_HOST", "SMTP_HOST is required for email delivery");
    if (!value.EMAIL_FROM) issue("EMAIL_FROM", "EMAIL_FROM is required for email delivery");
    if (Boolean(value.SMTP_USER) !== Boolean(value.SMTP_PASSWORD)) {
      issue("SMTP_USER", "SMTP_USER and SMTP_PASSWORD must be configured together");
    }
  }
  let publicUrl: URL;
  try { publicUrl = new URL(value.APP_PUBLIC_URL); }
  catch { issue("APP_PUBLIC_URL", "Public URL must be a valid HTTP(S) URL"); return; }
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password) {
    issue("APP_PUBLIC_URL", "Public URL must be HTTP(S) without embedded credentials");
  }
  if (value.NODE_ENV === "production") {
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") issue("NODE_TLS_REJECT_UNAUTHORIZED", "TLS certificate verification cannot be disabled in production");
    if (publicUrl.protocol !== "https:") issue("APP_PUBLIC_URL", "Production reset links must use HTTPS");
    if (!value.SECRETS_ENCRYPTION_KEY) issue("SECRETS_ENCRYPTION_KEY", "Recovery mail encryption requires an explicit production key");
    if (!value.APP_DATABASE_URL) issue("APP_DATABASE_URL", "Production requires a separate restricted application connection");
    else {
      try {
        const app = new URL(value.APP_DATABASE_URL);
        const owner = new URL(value.DATABASE_URL);
        if (!["postgres:", "postgresql:"].includes(app.protocol) || !["postgres:", "postgresql:"].includes(owner.protocol)) throw new Error();
        if (!app.username || app.username === owner.username) issue("APP_DATABASE_URL", "Application and migration database roles must differ");
      } catch { issue("APP_DATABASE_URL", "Database connections must be valid PostgreSQL URLs"); }
    }
    if (value.JWT_SECRET.length < 48 || new Set(value.JWT_SECRET).size < 8 || /change[_ -]?me|your[_ -]?(jwt|secret)|example|development|test[_ -]?secret/i.test(value.JWT_SECRET)) {
      issue("JWT_SECRET", "Production requires a strong non-placeholder JWT secret (at least 48 characters)");
    }
    if (value.DEV_API_KEY) issue("DEV_API_KEY", "Development API access must be disabled in production");
    if (value.WHATSAPP_SEND_MODE === "live" && (!value.WHATSAPP_APP_SECRET || !/^[a-f0-9]{32}$/i.test(value.WHATSAPP_APP_SECRET))) {
      issue("WHATSAPP_APP_SECRET", "Live WhatsApp mode requires a valid 32-hex-character Meta app secret");
    }
  }
  if (value.SECRETS_ENCRYPTION_KEY) {
    const raw = value.SECRETS_ENCRYPTION_KEY;
    const key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (key.length !== 32) issue("SECRETS_ENCRYPTION_KEY", "Encryption key must decode to exactly 32 bytes");
    else if (value.NODE_ENV === "production" && new Set(key).size < 8) issue("SECRETS_ENCRYPTION_KEY", "Production requires a random, non-placeholder encryption key");
  }
  if (value.SECRETS_ENCRYPTION_KEY_PREVIOUS) {
    for (const part of value.SECRETS_ENCRYPTION_KEY_PREVIOUS.split(",").map((s) => s.trim()).filter(Boolean)) {
      const key = /^[a-f0-9]{64}$/i.test(part) ? Buffer.from(part, "hex") : Buffer.from(part, "base64");
      if (key.length !== 32) issue("SECRETS_ENCRYPTION_KEY_PREVIOUS", "Each previous encryption key must decode to exactly 32 bytes");
    }
  }
  try {
    if (normalizeBaseUrl(value.WHATSAPP_GRAPH_URL) !== "https://graph.facebook.com") {
      issue("WHATSAPP_GRAPH_URL", "Meta credentials may only be sent to https://graph.facebook.com");
    }
  } catch { issue("WHATSAPP_GRAPH_URL", "Invalid Meta Graph base URL"); }
  if (value.WHATSAPP_SEND_MODE === "live") {
    if (!value.WHATSAPP_APP_ID) issue("WHATSAPP_APP_ID", "Live ownership verification requires the Meta app ID");
    if (!value.WHATSAPP_APP_SECRET) issue("WHATSAPP_APP_SECRET", "Live verification requires the Meta app secret");
    if (!value.WHATSAPP_VERIFY_TOKEN) issue("WHATSAPP_VERIFY_TOKEN", "Live webhooks require a verification token");
  }
  if (Boolean(value.META_ADS_APP_ID) !== Boolean(value.META_ADS_APP_SECRET)) {
    issue("META_ADS_APP_ID", "META_ADS_APP_ID and META_ADS_APP_SECRET must be configured together");
  }
  for (const field of ["LLM_OPENAI_BASE_URLS", "LLM_ANTHROPIC_BASE_URLS", "LLM_GEMINI_BASE_URLS", "LLM_OLLAMA_BASE_URLS", "LLM_GROQ_BASE_URLS", "LLM_OPENROUTER_BASE_URLS", "LLM_PRIVATE_BASE_URLS"] as const) {
    try { parseBaseUrls(value[field]); }
    catch { issue(field, "Expected comma-separated exact HTTP(S) base URLs without credentials, queries, or fragments"); }
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;

/** Connection the API runtime should use (restricted nexus_app role). */
export const appDatabaseUrl = env.APP_DATABASE_URL ?? env.DATABASE_URL;
