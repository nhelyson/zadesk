import { queueManager, QUEUE_NAMES } from "../queues/queueManager.js";
import { logger } from "../utils/logger.js";

export const NOTIFICATION_JOB_TYPES = {
  INVITATION_EMAIL: "notification:invitation_email",
  AGENT_ALERT: "notification:agent_alert",
  CUSTOMER_REPLY_ALERT: "notification:customer_reply_alert",
  AGENT_MESSAGE_ALERT: "notification:agent_message_alert",
  CONVERSATION_COLLABORATION_ALERT: "notification:conversation_collaboration_alert",
  TICKET_CUSTOMER_EMAIL: "notification:ticket_customer_email",
};

/**
 * Dispatch an asynchronous workspace invitation email job.
 * Strictly preserves workspace tenant context and avoids blocking the HTTP API.
 */
export async function dispatchInvitationEmailJob({
  workspaceId,
  invitationId,
  email,
  role,
  invitedById,
}) {
  if (!workspaceId || !invitationId || !email) {
    logger.warn("[NotificationJob:Producer] Rejet : paramètres d'invitation incomplets");
    return { success: false, error: "Contexte d'invitation incomplet." };
  }

  // Idempotency: Exactly one invitation email job per invitation ID (no colons)
  const idempotencyKey = `invite-email-${invitationId}`;

  return queueManager.addJob(
    QUEUE_NAMES.NOTIFICATIONS,
    NOTIFICATION_JOB_TYPES.INVITATION_EMAIL,
    {
      workspaceId,
      invitationId,
      email: email.toLowerCase().trim(),
      role,
      invitedById,
      enqueuedAt: new Date().toISOString(),
    },
    {
      jobId: idempotencyKey,
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
    }
  );
}

/**
 * Notify a portal customer (Web Push + Email fallback) when an agent replies.
 */
export async function dispatchCustomerReplyAlertJob({
  workspaceId,
  conversationId,
  messageId,
  senderName,
  contentPreview,
}) {
  if (!workspaceId || !conversationId || !messageId) return { success: false };

  return queueManager.addJob(
    QUEUE_NAMES.NOTIFICATIONS,
    NOTIFICATION_JOB_TYPES.CUSTOMER_REPLY_ALERT,
    {
      workspaceId,
      conversationId,
      messageId,
      senderName: senderName || "Conseiller SAV",
      contentPreview: (contentPreview || "").slice(0, 140),
      enqueuedAt: new Date().toISOString(),
    },
    {
      jobId: `cust-reply-${messageId}`,
      attempts: 2,
      backoff: { type: "exponential", delay: 1500 },
    }
  );
}

/**
 * Notify assigned/available agents (Web Push + Email fallback) when a client sends a message.
 */
export async function dispatchAgentMessageAlertJob({
  workspaceId,
  conversationId,
  messageId,
  customerName,
  assignedAgentId = null,
  contentPreview = "",
  isNewConversation = false,
}) {
  if (!workspaceId || !conversationId || !messageId) return { success: false };

  return queueManager.addJob(
    QUEUE_NAMES.NOTIFICATIONS,
    NOTIFICATION_JOB_TYPES.AGENT_MESSAGE_ALERT,
    {
      workspaceId,
      conversationId,
      messageId,
      customerName: customerName || "Client",
      assignedAgentId,
      contentPreview: (contentPreview || "").slice(0, 140),
      isNewConversation: Boolean(isNewConversation),
      enqueuedAt: new Date().toISOString(),
    },
    {
      jobId: `agent-msg-${messageId}`,
      attempts: 2,
      backoff: { type: "exponential", delay: 1500 },
    }
  );
}

/**
 * Notify targeted collaborators for assignment, reassignment, sharing, help request, or unassigned queue alerts.
 */
export async function dispatchConversationCollaborationAlertJob({
  workspaceId,
  conversationId,
  eventType,
  targetUserIds = [],
  actorName = "Système Zalisk",
  customerName = "Client",
  reason = "",
}) {
  if (!workspaceId || !conversationId || !eventType || !Array.isArray(targetUserIds) || targetUserIds.length === 0) {
    return { success: false };
  }

  const cleanTargets = [...new Set(targetUserIds.filter(Boolean))];
  if (cleanTargets.length === 0) return { success: false };

  return queueManager.addJob(
    QUEUE_NAMES.NOTIFICATIONS,
    NOTIFICATION_JOB_TYPES.CONVERSATION_COLLABORATION_ALERT,
    {
      workspaceId,
      conversationId,
      eventType,
      targetUserIds: cleanTargets,
      actorName,
      customerName,
      reason: String(reason || "").slice(0, 200),
      enqueuedAt: new Date().toISOString(),
    },
    {
      jobId: `conv-collab-${conversationId}-${String(eventType).toLowerCase().replace(/[^a-z0-9]/g, "")}-${Date.now()}`,
      attempts: 2,
      backoff: { type: "exponential", delay: 1500 },
    }
  );
}

/**
 * Notify a ticket customer by email via Resend on key ticket lifecycle milestones.
 * NEVER stores the secret tracking token in Redis/BullMQ — the worker resolves the token
 * directly from PostgreSQL just before invoking Resend.
 */
export async function dispatchTicketCustomerEmailJob({
  workspaceId,
  ticketId,
  eventType,
  messagePreview = null,
  resolutionSummary = null,
  autoCloseAt = null,
  dedupeSuffix = null,
}) {
  if (!workspaceId || !ticketId || !eventType) {
    return { success: false };
  }

  const cleanType = String(eventType).toLowerCase().replace(/[^a-z0-9]/g, "");
  const suffix = dedupeSuffix ? String(dedupeSuffix).replace(/[^a-z0-9_-]/gi, "").slice(0, 48) : String(Date.now());

  return queueManager.addJob(
    QUEUE_NAMES.NOTIFICATIONS,
    NOTIFICATION_JOB_TYPES.TICKET_CUSTOMER_EMAIL,
    {
      workspaceId,
      ticketId,
      eventType,
      messagePreview: messagePreview ? String(messagePreview).slice(0, 320) : null,
      resolutionSummary: resolutionSummary ? String(resolutionSummary).slice(0, 400) : null,
      autoCloseAt: autoCloseAt ? new Date(autoCloseAt).toISOString() : null,
      enqueuedAt: new Date().toISOString(),
    },
    {
      jobId: `tkt-cust-email-${ticketId}-${cleanType}-${suffix}`,
      attempts: 2,
      backoff: { type: "exponential", delay: 2000 },
    }
  );
}

