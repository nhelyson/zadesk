-- AlterTable: add lastAssignedAt on agent_profiles for fair tie-breaking
ALTER TABLE "agent_profiles" ADD COLUMN IF NOT EXISTS "lastAssignedAt" TIMESTAMP(3);

-- AlterTable: add optional expiresAt on conversation_shares (aligned with ticket_shares)
ALTER TABLE "conversation_shares" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);

-- CreateTable: durable responsibility history for conversations
CREATE TABLE IF NOT EXISTS "conversation_assignments" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "previousAgentId" TEXT,
    "newAgentId" TEXT,
    "assignedById" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "conversation_assignments_conversationId_idx" ON "conversation_assignments"("conversationId");
CREATE INDEX IF NOT EXISTS "conversation_assignments_conversationId_createdAt_idx" ON "conversation_assignments"("conversationId", "createdAt");
CREATE INDEX IF NOT EXISTS "conversations_workspaceId_status_assignedAgentId_idx" ON "conversations"("workspaceId", "status", "assignedAgentId");

-- AddForeignKey (idempotent guards)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_assignments_conversationId_fkey') THEN
        ALTER TABLE "conversation_assignments"
            ADD CONSTRAINT "conversation_assignments_conversationId_fkey"
            FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_assignments_previousAgentId_fkey') THEN
        ALTER TABLE "conversation_assignments"
            ADD CONSTRAINT "conversation_assignments_previousAgentId_fkey"
            FOREIGN KEY ("previousAgentId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_assignments_newAgentId_fkey') THEN
        ALTER TABLE "conversation_assignments"
            ADD CONSTRAINT "conversation_assignments_newAgentId_fkey"
            FOREIGN KEY ("newAgentId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversation_assignments_assignedById_fkey') THEN
        ALTER TABLE "conversation_assignments"
            ADD CONSTRAINT "conversation_assignments_assignedById_fkey"
            FOREIGN KEY ("assignedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- Prudent Backfill 1: OWNER, ADMIN and MANAGER default to opt-out from automatic assignment
UPDATE "agent_profiles" ap
SET "autoAssignmentEnabled" = false,
    "availability" = CASE WHEN ap."availability" = 'OFFLINE' THEN 'AVAILABLE' ELSE ap."availability" END
FROM "memberships" m
WHERE m."workspaceId" = ap."workspaceId"
  AND m."userId" = ap."userId"
  AND m."role" IN ('OWNER', 'ADMIN', 'MANAGER');

-- Prudent Backfill 2: seed baseline conversation_assignments history for existing assigned conversations
INSERT INTO "conversation_assignments" ("id", "conversationId", "previousAgentId", "newAgentId", "assignedById", "reason", "createdAt")
SELECT
    'ca_init_' || md5(c."id" || ':' || c."assignedAgentId"),
    c."id",
    NULL,
    c."assignedAgentId",
    NULL,
    'BACKFILL_INITIAL_RESPONSIBLE',
    c."createdAt"
FROM "conversations" c
WHERE c."assignedAgentId" IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM "conversation_assignments" ca WHERE ca."conversationId" = c."id"
  );

-- Prudent Backfill 3: initialize lastAssignedAt on agent_profiles from latest assigned conversation
UPDATE "agent_profiles" ap
SET "lastAssignedAt" = sub.max_assigned_at
FROM (
    SELECT "workspaceId", "assignedAgentId", MAX("createdAt") AS max_assigned_at
    FROM "conversations"
    WHERE "assignedAgentId" IS NOT NULL
    GROUP BY "workspaceId", "assignedAgentId"
) sub
WHERE ap."workspaceId" = sub."workspaceId"
  AND ap."userId" = sub."assignedAgentId"
  AND ap."lastAssignedAt" IS NULL;
