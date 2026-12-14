import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env or local .env
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

export const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  IS_PROD: process.env.NODE_ENV === "production",
  PORT: parseInt(process.env.PORT || "4000", 10),
  DATABASE_URL: process.env.DATABASE_URL || "",
  FRONTEND_URL: process.env.FRONTEND_URL || "http://localhost",
  SESSION_SECRET: process.env.SESSION_SECRET || "zadesk_dev_secret_key_session_2026",
  SESSION_MAX_AGE_DAYS: parseInt(process.env.SESSION_MAX_AGE_DAYS || "7", 10),
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || "",
  
  // Email Provider (Resend primary, Zavu fallback) & OTP Configuration
  RESEND_API_KEY: process.env.RESEND_API_KEY || "",
  EMAIL_FROM: process.env.EMAIL_FROM || "Zalisk <noreply@backup-sev.online>",
  ZAVUDEV_API_KEY: process.env.ZAVUDEV_API_KEY || "",
  ZAVU_FROM_EMAIL: process.env.ZAVU_FROM_EMAIL || process.env.EMAIL_FROM || "zadesk@backup-sev.online",
  ZAVU_SENDER_ID: process.env.ZAVU_SENDER_ID || "kd7a0za0kdsrc381rvnfp3nszd8ds0c6",
  OTP_EXPIRATION_MINUTES: parseInt(process.env.OTP_EXPIRATION_MINUTES || "15", 10),
  OTP_MAX_ATTEMPTS: parseInt(process.env.OTP_MAX_ATTEMPTS || "5", 10),
  OTP_RESEND_COOLDOWN_SECONDS: parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || "60", 10),

  // Meta & WhatsApp Cloud API Configuration
  META_APP_ID: process.env.META_APP_ID || process.env.NEXT_PUBLIC_META_APP_ID || "",
  META_APP_SECRET: process.env.META_APP_SECRET || "",
  META_CONFIG_ID: process.env.META_CONFIG_ID || process.env.NEXT_PUBLIC_META_CONFIG_ID || "",
  META_API_VERSION: process.env.META_API_VERSION || "v21.0",

  // Cloudflare Turnstile Configuration
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "",
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY || "",
  TURNSTILE_BYPASS_DEV: process.env.TURNSTILE_BYPASS_DEV === "true" || process.env.NODE_ENV !== "production",

  // SasPay Official Configuration (Phase D.2)
  SASPAY_API_KEY: process.env.SASPAY_API_KEY || "",
  SASPAY_WEBHOOK_SECRET: process.env.SASPAY_WEBHOOK_SECRET || "",
  APP_URL: process.env.APP_URL || process.env.FRONTEND_URL || "http://localhost",
  SASPAY_API_BASE_URL: process.env.SASPAY_API_BASE_URL || "https://api.saspay.me/api/v1",

  // Web Push (VAPID) Configuration
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY || "",
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY || "",
  VAPID_SUBJECT: process.env.VAPID_SUBJECT || "mailto:support@zalisk.com",

  // Agent Presence Configuration (Heartbeat / Idle / Expiration)
  PRESENCE_HEARTBEAT_INTERVAL_SEC: parseInt(process.env.PRESENCE_HEARTBEAT_INTERVAL_SEC || "30", 10),
  PRESENCE_TTL_SEC: parseInt(process.env.PRESENCE_TTL_SEC || "105", 10),
  PRESENCE_AWAY_AFTER_SEC: parseInt(process.env.PRESENCE_AWAY_AFTER_SEC || "300", 10),

  // Cloudflare Workers AI (Server-only — NEVER exposed to frontend)
  CF_AI_PROVIDER: "cloudflare-workers-ai",
  CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || "",
  CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || "",
  CF_AI_EMBEDDING_MODEL: process.env.CF_AI_EMBEDDING_MODEL || "@cf/baai/bge-m3",
  CF_AI_EMBEDDING_DIMENSIONS: parseInt(process.env.CF_AI_EMBEDDING_DIMENSIONS || "1024", 10),
  CF_AI_CHAT_MODEL: process.env.CF_AI_CHAT_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  CF_AI_VISION_MODEL: process.env.CF_AI_VISION_MODEL || "@cf/meta/llama-3.2-11b-vision-instruct",

  // RAG & Vision Infrastructure Configuration (Disabled by default; PostgreSQL remains source of truth)
  RAG_ENABLED: process.env.RAG_ENABLED === "true",
  VISION_ENABLED: process.env.VISION_ENABLED === "true",
  VISION_MAX_FILE_SIZE_MB: parseInt(process.env.VISION_MAX_FILE_SIZE_MB || "10", 10),
  VISION_MAX_PDF_PAGES: parseInt(process.env.VISION_MAX_PDF_PAGES || "10", 10),
  VISION_MAX_VISION_PAGES: parseInt(process.env.VISION_MAX_VISION_PAGES || "5", 10),
  MONGODB_RAG_URI: process.env.MONGODB_RAG_URI || "",
  MONGO_RAG_DB: process.env.MONGO_RAG_DB || "zalisk_rag",
  RAG_STORAGE_PATH: process.env.RAG_STORAGE_PATH || "/data/rag-docs",
  RAG_TMP_PATH: process.env.RAG_TMP_PATH || "/tmp/rag-work",
  RAG_WORKER_CONCURRENCY: parseInt(process.env.RAG_WORKER_CONCURRENCY || "2", 10),
  RAG_MAX_FILE_SIZE_MB: parseInt(process.env.RAG_MAX_FILE_SIZE_MB || "20", 10),
  RAG_URL_FETCH_TIMEOUT_MS: parseInt(process.env.RAG_URL_FETCH_TIMEOUT_MS || "10000", 10),
};

/**
 * Validates presence of server-side Cloudflare & RAG environment variables without ever leaking secret values.
 */
export function getRagEnvDiagnostics() {
  const missing = [];
  if (!env.CLOUDFLARE_ACCOUNT_ID) missing.push("CLOUDFLARE_ACCOUNT_ID");
  if (!env.CLOUDFLARE_API_TOKEN) missing.push("CLOUDFLARE_API_TOKEN");
  if (env.RAG_ENABLED && !env.MONGODB_RAG_URI) missing.push("MONGODB_RAG_URI");

  return {
    ragEnabled: env.RAG_ENABLED,
    visionEnabled: env.VISION_ENABLED,
    cloudflareConfigured: Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN),
    mongoConfigured: Boolean(env.MONGODB_RAG_URI),
    missing,
  };
}

/**
 * Single source of truth for validated RAG AI provider & model configuration (server-only).
 */
export const RAG_AI_MODELS = Object.freeze({
  provider: env.CF_AI_PROVIDER,
  generationModel: env.CF_AI_CHAT_MODEL,
  embeddingModel: env.CF_AI_EMBEDDING_MODEL,
  embeddingDimensions: env.CF_AI_EMBEDDING_DIMENSIONS,
  visionModel: env.CF_AI_VISION_MODEL,
  vectorSimilarity: "cosine",
});


