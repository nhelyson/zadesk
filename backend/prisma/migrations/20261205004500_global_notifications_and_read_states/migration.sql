-- CreateTable: workspace_notifications
CREATE TABLE "workspace_notifications" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'CONVERSATION',
    "severity" TEXT NOT NULL DEFAULT 'INFO',
    "title" TEXT NOT NULL,
    "body" TEXT,
    "actorUserId" TEXT,
    "actorName" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "conversationId" TEXT,
    "ticketId" TEXT,
    "auditLogId" TEXT,
    "pulseNodeId" TEXT,
    "actionUrl" TEXT,
    "requiresToast" BOOLEAN NOT NULL DEFAULT false,
    "dedupeKey" TEXT,
    "metadata" JSONB,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable: conversation_read_states
CREATE TABLE "conversation_read_states" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReadMessageId" TEXT,
    "markedUnread" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversation_read_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable: control_center_read_cursors
CREATE TABLE "control_center_read_cursors" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastSeenCommitSeq" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "control_center_read_cursors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workspace_notifications_workspaceId_userId_dedupeKey_key" ON "workspace_notifications"("workspaceId", "userId", "dedupeKey");
CREATE INDEX "workspace_notifications_workspaceId_userId_createdAt_idx" ON "workspace_notifications"("workspaceId", "userId", "createdAt" DESC);
CREATE INDEX "workspace_notifications_workspaceId_userId_isRead_createdAt_idx" ON "workspace_notifications"("workspaceId", "userId", "isRead", "createdAt" DESC);
CREATE INDEX "workspace_notifications_conversationId_idx" ON "workspace_notifications"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_read_states_userId_conversationId_key" ON "conversation_read_states"("userId", "conversationId");
CREATE INDEX "conversation_read_states_workspaceId_userId_idx" ON "conversation_read_states"("workspaceId", "userId");
CREATE INDEX "conversation_read_states_conversationId_idx" ON "conversation_read_states"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "control_center_read_cursors_workspaceId_userId_key" ON "control_center_read_cursors"("workspaceId", "userId");
CREATE INDEX "control_center_read_cursors_workspaceId_idx" ON "control_center_read_cursors"("workspaceId");

-- AddForeignKey
ALTER TABLE "workspace_notifications" ADD CONSTRAINT "workspace_notifications_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workspace_notifications" ADD CONSTRAINT "workspace_notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_read_states" ADD CONSTRAINT "conversation_read_states_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_read_states" ADD CONSTRAINT "conversation_read_states_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "conversation_read_states" ADD CONSTRAINT "conversation_read_states_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "control_center_read_cursors" ADD CONSTRAINT "control_center_read_cursors_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "control_center_read_cursors" ADD CONSTRAINT "control_center_read_cursors_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
