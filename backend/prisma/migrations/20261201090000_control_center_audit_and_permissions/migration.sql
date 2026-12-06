-- ============================================================================
-- Phase 1 : Control Center Unified AuditLog & Delegated Permissions (Idempotent)
-- ============================================================================

-- 1. Create Enum types safely
DO $$ BEGIN CREATE TYPE "AuditActorType" AS ENUM ('HUMAN', 'SYSTEM', 'WORKER', 'WEBHOOK'); EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN CREATE TYPE "AuditCategory" AS ENUM ('AUTH', 'PRESENCE', 'CONVERSATION', 'TICKET', 'TEAM', 'SECURITY', 'BILLING', 'SETTINGS', 'SYSTEM'); EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN CREATE TYPE "AuditSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL'); EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN CREATE TYPE "AuditRetentionClass" AS ENUM ('OPERATIONAL', 'SENSITIVE'); EXCEPTION WHEN duplicate_object THEN null; END $$;
DO $$ BEGIN CREATE TYPE "AuditBroadcastStatus" AS ENUM ('PENDING', 'PUBLISHED'); EXCEPTION WHEN duplicate_object THEN null; END $$;

-- 2. Extend workspaces, memberships, sessions
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "lastAuditSeq" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "workspaces" ADD COLUMN IF NOT EXISTS "auditRetentionConfig" JSONB;

ALTER TABLE "memberships" ADD COLUMN IF NOT EXISTS "delegatedPermissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "authMethod" TEXT;

-- 3. Extend audit_logs
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "seq" BIGSERIAL;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "commitSeq" BIGINT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "actorType" "AuditActorType" NOT NULL DEFAULT 'HUMAN';
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "category" "AuditCategory" NOT NULL DEFAULT 'SYSTEM';
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "severity" "AuditSeverity" NOT NULL DEFAULT 'INFO';
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "retentionClass" "AuditRetentionClass" NOT NULL DEFAULT 'OPERATIONAL';
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "previousValue" JSONB;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "newValue" JSONB;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "userAgent" TEXT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "broadcastStatus" "AuditBroadcastStatus" NOT NULL DEFAULT 'PENDING';
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "broadcastAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "broadcastedAt" TIMESTAMP(3);
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "lastBroadcastError" TEXT;
ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);

-- 4. Exhaustive backfill of existing audit_logs rows (zero NULL expiresAt remaining)
UPDATE "audit_logs"
SET
  "category" = CASE
    WHEN "entityType" IN ('COMMERCIAL_DOWNGRADE', 'SUBSCRIPTION_INTENT')
      OR "action" LIKE 'DOWNGRADE_%'
      OR "action" LIKE 'UPGRADE_%'
      THEN 'BILLING'::"AuditCategory"
    WHEN "entityType" IN ('MEMBERSHIP', 'WORKSPACE_INVITATION')
      OR "action" LIKE 'MEMBER_%'
      OR "action" LIKE 'INVITATION_%'
      THEN 'TEAM'::"AuditCategory"
    ELSE 'SYSTEM'::"AuditCategory"
  END,
  "actorType" = CASE
    WHEN "action" LIKE 'INVITATION_EMAIL_%'
      OR "action" IN ('DOWNGRADE_APPLIED', 'DOWNGRADE_OBSOLETE_CANCELLED', 'MEMBER_COMMERCIAL_REACTIVATED')
      THEN 'WORKER'::"AuditActorType"
    ELSE 'HUMAN'::"AuditActorType"
  END,
  "severity" = CASE
    WHEN "action" IN ('MEMBER_SUSPENDED', 'DOWNGRADE_APPLIED', 'DOWNGRADE_SCHEDULED', 'DOWNGRADE_CANCELLED', 'DOWNGRADE_BLOCKED', 'MEMBER_REACTIVATED', 'MEMBER_COMMERCIAL_REACTIVATED')
      THEN 'WARNING'::"AuditSeverity"
    ELSE 'INFO'::"AuditSeverity"
  END,
  "retentionClass" = CASE
    WHEN "entityType" IN ('COMMERCIAL_DOWNGRADE', 'SUBSCRIPTION_INTENT', 'MEMBERSHIP', 'WORKSPACE_INVITATION')
      OR "action" LIKE 'DOWNGRADE_%'
      OR "action" LIKE 'UPGRADE_%'
      OR "action" LIKE 'MEMBER_%'
      OR "action" LIKE 'INVITATION_%'
      THEN 'SENSITIVE'::"AuditRetentionClass"
    ELSE 'OPERATIONAL'::"AuditRetentionClass"
  END,
  "expiresAt" = CASE
    WHEN "entityType" IN ('COMMERCIAL_DOWNGRADE', 'SUBSCRIPTION_INTENT', 'MEMBERSHIP', 'WORKSPACE_INVITATION')
      OR "action" LIKE 'DOWNGRADE_%'
      OR "action" LIKE 'UPGRADE_%'
      OR "action" LIKE 'MEMBER_%'
      OR "action" LIKE 'INVITATION_%'
      THEN COALESCE("createdAt", NOW()) + INTERVAL '730 days'
    ELSE COALESCE("createdAt", NOW()) + INTERVAL '365 days'
  END,
  "broadcastStatus" = 'PUBLISHED'::"AuditBroadcastStatus",
  "broadcastedAt" = COALESCE("broadcastedAt", NOW())
WHERE "expiresAt" IS NULL;

-- 5. Contiguous commitSeq backfill per workspace for historical rows
WITH ranked AS (
  SELECT
    "id",
    "workspaceId",
    ROW_NUMBER() OVER (PARTITION BY "workspaceId" ORDER BY "createdAt" ASC, "seq" ASC, "id" ASC) AS rn
  FROM "audit_logs"
  WHERE "commitSeq" IS NULL
),
ws_max AS (
  SELECT "workspaceId", COALESCE(MAX("commitSeq"), 0) AS base_seq
  FROM "audit_logs"
  GROUP BY "workspaceId"
)
UPDATE "audit_logs" al
SET "commitSeq" = wm.base_seq + r.rn
FROM ranked r
JOIN ws_max wm ON wm."workspaceId" = r."workspaceId"
WHERE al."id" = r."id";

UPDATE "workspaces" w
SET "lastAuditSeq" = GREATEST(
  w."lastAuditSeq",
  COALESCE((SELECT MAX(al."commitSeq") FROM "audit_logs" al WHERE al."workspaceId" = w."id"), 0)
);

-- 6. Enforce NOT NULL and default on expiresAt
ALTER TABLE "audit_logs" ALTER COLUMN "expiresAt" SET DEFAULT (NOW() + INTERVAL '365 days');
ALTER TABLE "audit_logs" ALTER COLUMN "expiresAt" SET NOT NULL;

-- 7. Legacy safeguard trigger: ensure direct prisma.auditLog.create calls (commercial/worker/etc.)
--    automatically inherit consistent SENSITIVE retention (730 days) and metadata.
CREATE OR REPLACE FUNCTION audit_logs_legacy_defaults_fn()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."category" = 'SYSTEM'::"AuditCategory" THEN
    IF NEW."entityType" IN ('COMMERCIAL_DOWNGRADE', 'SUBSCRIPTION_INTENT')
       OR NEW."action" LIKE 'DOWNGRADE_%'
       OR NEW."action" LIKE 'UPGRADE_%' THEN
      NEW."category" := 'BILLING'::"AuditCategory";
      NEW."retentionClass" := 'SENSITIVE'::"AuditRetentionClass";
      NEW."severity" := 'WARNING'::"AuditSeverity";
      NEW."expiresAt" := COALESCE(NEW."createdAt", NOW()) + INTERVAL '730 days';
      IF NEW."action" IN ('DOWNGRADE_APPLIED', 'DOWNGRADE_OBSOLETE_CANCELLED') THEN
        NEW."actorType" := 'WORKER'::"AuditActorType";
      END IF;
    ELSIF NEW."entityType" IN ('MEMBERSHIP', 'WORKSPACE_INVITATION')
       OR NEW."action" LIKE 'MEMBER_%'
       OR NEW."action" LIKE 'INVITATION_%' THEN
      NEW."category" := 'TEAM'::"AuditCategory";
      NEW."retentionClass" := 'SENSITIVE'::"AuditRetentionClass";
      NEW."expiresAt" := COALESCE(NEW."createdAt", NOW()) + INTERVAL '730 days';
      IF NEW."action" LIKE 'INVITATION_EMAIL_%' OR NEW."action" = 'MEMBER_COMMERCIAL_REACTIVATED' THEN
        NEW."actorType" := 'WORKER'::"AuditActorType";
      END IF;
      IF NEW."action" IN ('MEMBER_SUSPENDED', 'MEMBER_REACTIVATED', 'MEMBER_COMMERCIAL_REACTIVATED') THEN
        NEW."severity" := 'WARNING'::"AuditSeverity";
      END IF;
    END IF;
  END IF;

  IF NEW."expiresAt" IS NULL THEN
    NEW."expiresAt" := COALESCE(NEW."createdAt", NOW()) + CASE
      WHEN NEW."retentionClass" = 'SENSITIVE'::"AuditRetentionClass" THEN INTERVAL '730 days'
      ELSE INTERVAL '365 days'
    END;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_audit_logs_legacy_defaults" ON "audit_logs";
CREATE TRIGGER "trg_audit_logs_legacy_defaults"
BEFORE INSERT ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION audit_logs_legacy_defaults_fn();

-- 8. Create audit_alert_acknowledgements table
CREATE TABLE IF NOT EXISTS "audit_alert_acknowledgements" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "auditLogId" TEXT NOT NULL,
  "acknowledgedById" TEXT,
  "note" TEXT,
  "acknowledgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "audit_alert_acknowledgements_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_alert_acknowledgements_workspaceId_fkey') THEN
    ALTER TABLE "audit_alert_acknowledgements"
      ADD CONSTRAINT "audit_alert_acknowledgements_workspaceId_fkey"
      FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_alert_acknowledgements_auditLogId_fkey') THEN
    ALTER TABLE "audit_alert_acknowledgements"
      ADD CONSTRAINT "audit_alert_acknowledgements_auditLogId_fkey"
      FOREIGN KEY ("auditLogId") REFERENCES "audit_logs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_alert_acknowledgements_acknowledgedById_fkey') THEN
    ALTER TABLE "audit_alert_acknowledgements"
      ADD CONSTRAINT "audit_alert_acknowledgements_acknowledgedById_fkey"
      FOREIGN KEY ("acknowledgedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "audit_alert_acknowledgements_auditLogId_key" ON "audit_alert_acknowledgements"("auditLogId");
CREATE INDEX IF NOT EXISTS "audit_alert_acknowledgements_workspaceId_acknowledgedAt_idx" ON "audit_alert_acknowledgements"("workspaceId", "acknowledgedAt" DESC);

-- 9. Create AuditLog indexes, unique constraints and partial relay index
CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_workspaceId_idempotencyKey_key" ON "audit_logs"("workspaceId", "idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_workspaceId_commitSeq_key" ON "audit_logs"("workspaceId", "commitSeq");
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_seq_idx" ON "audit_logs"("workspaceId", "seq" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_createdAt_idx" ON "audit_logs"("workspaceId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_category_createdAt_idx" ON "audit_logs"("workspaceId", "category", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_severity_createdAt_idx" ON "audit_logs"("workspaceId", "severity", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_userId_createdAt_idx" ON "audit_logs"("workspaceId", "userId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_entityType_entityId_createdAt_idx" ON "audit_logs"("workspaceId", "entityType", "entityId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "audit_logs_expiresAt_idx" ON "audit_logs"("expiresAt");

CREATE INDEX IF NOT EXISTS "audit_logs_pending_relay_idx"
ON "audit_logs" ("workspaceId", "createdAt" ASC, "seq" ASC)
WHERE "commitSeq" IS NULL OR "broadcastStatus" = 'PENDING';
