-- Add nullable JSONB column for authoritative AI supervision & handoff proposal coordination state.
-- Preserves all existing conversations and workspace configurations without data loss.
ALTER TABLE "conversations"
ADD COLUMN IF NOT EXISTS "aiSupervisionState" JSONB;
