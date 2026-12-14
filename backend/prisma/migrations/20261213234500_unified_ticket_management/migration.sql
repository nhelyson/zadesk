-- Additive, backward-compatible migration for Zalisk Unified Ticket Management
-- Covers: handling modes (REMOTE / IN_AGENCY / HYBRID), agency selection & reception arrival,
-- secure passwordless customer tracking, resolution confirmation/contestation, configurable auto-close,
-- public vs internal ticket activities, and transfer handoff summaries.

ALTER TABLE "workspaces"
  ADD COLUMN IF NOT EXISTS "ticketConfig" JSONB;

ALTER TABLE "tickets"
  ADD COLUMN IF NOT EXISTS "handlingMode" TEXT NOT NULL DEFAULT 'REMOTE',
  ADD COLUMN IF NOT EXISTS "sourceOrigin" TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS "publicTokenHash" TEXT,
  ADD COLUMN IF NOT EXISTS "recommendedEstablishmentId" TEXT,
  ADD COLUMN IF NOT EXISTS "selectedEstablishmentId" TEXT,
  ADD COLUMN IF NOT EXISTS "agencyArrivedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "agencyArrivedById" TEXT,
  ADD COLUMN IF NOT EXISTS "agencyEstablishmentId" TEXT,
  ADD COLUMN IF NOT EXISTS "resolutionSummary" TEXT,
  ADD COLUMN IF NOT EXISTS "resolutionConfirmedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "autoCloseAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "autoCloseNotifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reopenCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "ticket_assignments"
  ADD COLUMN IF NOT EXISTS "handoffSummary" TEXT;

ALTER TABLE "ticket_activities"
  ADD COLUMN IF NOT EXISTS "isPublic" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "attachments" JSONB;

-- Foreign keys (nullable, safe ON DELETE SET NULL)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_agencyArrivedById_fkey') THEN
    ALTER TABLE "tickets"
      ADD CONSTRAINT "tickets_agencyArrivedById_fkey"
      FOREIGN KEY ("agencyArrivedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_recommendedEstablishmentId_fkey') THEN
    ALTER TABLE "tickets"
      ADD CONSTRAINT "tickets_recommendedEstablishmentId_fkey"
      FOREIGN KEY ("recommendedEstablishmentId") REFERENCES "establishments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_selectedEstablishmentId_fkey') THEN
    ALTER TABLE "tickets"
      ADD CONSTRAINT "tickets_selectedEstablishmentId_fkey"
      FOREIGN KEY ("selectedEstablishmentId") REFERENCES "establishments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_agencyEstablishmentId_fkey') THEN
    ALTER TABLE "tickets"
      ADD CONSTRAINT "tickets_agencyEstablishmentId_fkey"
      FOREIGN KEY ("agencyEstablishmentId") REFERENCES "establishments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Indexes
CREATE INDEX IF NOT EXISTS "tickets_workspaceId_handlingMode_idx" ON "tickets"("workspaceId", "handlingMode");
CREATE INDEX IF NOT EXISTS "tickets_publicTokenHash_idx" ON "tickets"("publicTokenHash");
CREATE INDEX IF NOT EXISTS "tickets_status_autoCloseAt_idx" ON "tickets"("status", "autoCloseAt");
CREATE INDEX IF NOT EXISTS "ticket_activities_ticketId_isPublic_idx" ON "ticket_activities"("ticketId", "isPublic");
