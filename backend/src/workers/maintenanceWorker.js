import { Worker } from "bullmq";
import { createBullMQConnection, BULLMQ_PREFIX } from "../config/bullmqRedis.js";
import { QUEUE_NAMES } from "../queues/queueManager.js";
import { prisma } from "../lib/prisma.js";
import { dispatchOutboxEvents } from "../outbox/outboxDispatcher.js";
import { findDueScheduledDowngrades, applyScheduledDowngrade } from "../services/commercialService.js";
import { relayAllPendingAuditEvents } from "../services/auditRelayService.js";
import { claimExpiredPresenceDeadlines, getUserPresence } from "../services/presenceService.js";
import { expireAndAuditSession } from "../services/sessionService.js";
import { purgeExpiredAuditLogs } from "../services/controlCenterService.js";
import { AUDIT_ACTIONS, recordWorkspaceActivitySafe, triggerAuditRelayAsync } from "../services/activityAuditService.js";
import { logger } from "../utils/logger.js";

/**
 * Processor for MAINTENANCE_QUEUE jobs.
 * Cleans expired temporary data, periodically dispatches outbox events,
 * and processes due scheduled commercial plan downgrades.
 */
export async function processMaintenanceJob(job) {
  const startTime = Date.now();
  const now = new Date();

  // 0. Traitement des rétrogradations échues (Billing Worker Phase D.1)
  if (job.name === "billing:process_scheduled_downgrades") {
    logger.info(`[Worker:Maintenance] Exécution planifiée du traitement des rétrogradations (Job ${job.id})`);
    const dueDowngrades = await findDueScheduledDowngrades();
    let appliedCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    for (const item of dueDowngrades) {
      try {
        const result = await applyScheduledDowngrade(item.workspaceId);
        if (result.applied) {
          appliedCount++;
        } else {
          skippedCount++;
        }
      } catch (err) {
        errorCount++;
        logger.error(`[Worker:Maintenance] Échec d'application pour workspace ${item.workspaceId}: ${err.message}`, err);
      }
    }

    return {
      success: true,
      type: "billing_downgrade_processing",
      processedCount: dueDowngrades.length,
      appliedCount,
      skippedCount,
      errorCount,
      durationMs: Date.now() - startTime,
    };
  }

  // 0.1 Traitement du dispatcher Transactional Outbox
  if (job.name === "outbox:dispatch_pending" || job.name === "maintenance:outbox_dispatch") {
    logger.info(`[Worker:Maintenance] Exécution planifiée du dispatcher Outbox (Job ${job.id})`);
    const outboxResult = await dispatchOutboxEvents({ batchSize: 50, lockTimeoutMinutes: 5 });
    return {
      success: true,
      type: "outbox_dispatch",
      ...outboxResult,
      durationMs: Date.now() - startTime,
    };
  }

  // 0.2 Relais durable PostgreSQL -> Redis des événements d'audit (commitSeq / PENDING)
  if (job.name === "audit:relay_pending") {
    const relayResult = await relayAllPendingAuditEvents({ maxWorkspaces: 50 });
    return {
      success: true,
      type: "audit_relay_pending",
      ...relayResult,
      durationMs: Date.now() - startTime,
    };
  }

  // 0.3 Détection atomique (Lua ZSET) des expirations de présence agent sans heartbeat
  if (job.name === "presence:process_expirations") {
    const claimed = await claimExpiredPresenceDeadlines(Date.now(), 100);
    let auditedTimeouts = 0;

    for (const item of claimed) {
      try {
        const currentPresence = await getUserPresence({
          workspaceId: item.workspaceId,
          userId: item.userId,
        });
        if (currentPresence && currentPresence.state !== "OFFLINE") {
          continue;
        }

        const membership = await prisma.membership.findUnique({
          where: {
            userId_workspaceId: {
              userId: item.userId,
              workspaceId: item.workspaceId,
            },
          },
          select: { status: true },
        });
        if (!membership || membership.status !== "ACTIVE") {
          continue;
        }

        const lastPresenceEvent = await prisma.auditLog.findFirst({
          where: {
            workspaceId: item.workspaceId,
            userId: item.userId,
            action: {
              in: [
                AUDIT_ACTIONS.PRESENCE_ONLINE,
                AUDIT_ACTIONS.PRESENCE_AWAY,
                AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT,
                AUDIT_ACTIONS.PRESENCE_OFFLINE_TIMEOUT,
              ],
            },
          },
          orderBy: { createdAt: "desc" },
          select: { action: true },
        });

        if (
          lastPresenceEvent &&
          (lastPresenceEvent.action === AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT ||
            lastPresenceEvent.action === AUDIT_ACTIONS.PRESENCE_OFFLINE_TIMEOUT)
        ) {
          continue;
        }

        await recordWorkspaceActivitySafe(prisma, {
          workspaceId: item.workspaceId,
          userId: item.userId,
          actorType: "SYSTEM",
          category: "PRESENCE",
          action: AUDIT_ACTIONS.PRESENCE_OFFLINE_TIMEOUT,
          entityType: "AGENT_PRESENCE",
          entityId: item.userId,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "PRESENCE_EXPIRATION_WORKER",
          details: {
            expiredAt: new Date(Number(item.expiredScore) || Date.now()).toISOString(),
          },
          idempotencyKey: `presence-timeout:${item.workspaceId}:${item.userId}:${item.expiredScore}`,
        });
        auditedTimeouts++;
      } catch (err) {
        logger.warn(`[Worker:Presence] Erreur expiration présence ${item.workspaceId}:${item.userId}: ${err.message}`);
      }
    }

    return {
      success: true,
      type: "presence_process_expirations",
      claimedCount: claimed.length,
      auditedTimeouts,
      durationMs: Date.now() - startTime,
    };
  }

  logger.info(`[Worker:Maintenance] Début de maintenance/nettoyage (Job ${job.id})`);

  let deletedPendingRegs = 0;
  let deletedOtpTokens = 0;
  let deletedTicketShares = 0;
  let deletedConversationShares = 0;
  let deletedSessions = 0;
  let purgedAuditLogs = 0;

  try {
    // 1. Expired pending registrations
    const pendingResult = await prisma.pendingRegistration.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    deletedPendingRegs = pendingResult.count;

    // 2. Expired OTP tokens
    const otpResult = await prisma.otpToken.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    deletedOtpTokens = otpResult.count;

    // 3. Expired temporary ticket & conversation shares (avec audit atomique avant suppression)
    const relayWorkspaceIds = new Set();

    const expiredTicketShares = await prisma.ticketShare.findMany({
      where: { expiresAt: { not: null, lt: now } },
      take: 200,
      select: {
        id: true,
        ticketId: true,
        agentId: true,
        expiresAt: true,
        ticket: { select: { workspaceId: true } },
      },
    });

    if (expiredTicketShares.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (const share of expiredTicketShares) {
          const del = await tx.ticketShare.deleteMany({ where: { id: share.id } });
          if (del.count > 0) {
            deletedTicketShares += del.count;
            if (share.ticket?.workspaceId) {
              await recordWorkspaceActivitySafe(tx, {
                workspaceId: share.ticket.workspaceId,
                userId: null,
                actorType: "SYSTEM",
                category: "TICKET",
                action: AUDIT_ACTIONS.TICKET_SHARE_EXPIRED,
                entityType: "TICKET",
                entityId: share.ticketId,
                severity: "INFO",
                retentionClass: "OPERATIONAL",
                source: "MAINTENANCE_WORKER",
                details: {
                  shareId: share.id,
                  targetAgentId: share.agentId,
                  expiredAt: share.expiresAt?.toISOString?.() || null,
                },
                idempotencyKey: `ticket-share-exp:${share.id}`,
                triggerRelay: false,
              });
              relayWorkspaceIds.add(share.ticket.workspaceId);
            }
          }
        }
      });
    }

    const expiredConvShares = await prisma.conversationShare.findMany({
      where: { expiresAt: { not: null, lt: now } },
      take: 200,
      select: {
        id: true,
        conversationId: true,
        agentId: true,
        expiresAt: true,
        conversation: { select: { workspaceId: true } },
      },
    });

    if (expiredConvShares.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (const share of expiredConvShares) {
          const del = await tx.conversationShare.deleteMany({ where: { id: share.id } });
          if (del.count > 0) {
            deletedConversationShares += del.count;
            if (share.conversation?.workspaceId) {
              await recordWorkspaceActivitySafe(tx, {
                workspaceId: share.conversation.workspaceId,
                userId: null,
                actorType: "SYSTEM",
                category: "CONVERSATION",
                action: AUDIT_ACTIONS.CONVERSATION_SHARE_EXPIRED,
                entityType: "CONVERSATION",
                entityId: share.conversationId,
                severity: "INFO",
                retentionClass: "OPERATIONAL",
                source: "MAINTENANCE_WORKER",
                details: {
                  shareId: share.id,
                  targetAgentId: share.agentId,
                  expiredAt: share.expiresAt?.toISOString?.() || null,
                },
                idempotencyKey: `conv-share-exp:${share.id}`,
                triggerRelay: false,
              });
              relayWorkspaceIds.add(share.conversation.workspaceId);
            }
          }
        }
      });
    }

    for (const wsId of relayWorkspaceIds) {
      triggerAuditRelayAsync(wsId);
    }

    // 4. Expired user sessions (strictly lt: now, active sessions are never touched)
    const expiredSessions = await prisma.session.findMany({
      where: { expiresAt: { lt: now } },
      take: 200,
      select: {
        id: true,
        userId: true,
        sessionToken: true,
        expiresAt: true,
      },
    });
    for (const sess of expiredSessions) {
      const expRes = await expireAndAuditSession(sess);
      if (expRes?.deleted) {
        deletedSessions += 1;
      }
    }

    // 5. Purge bornée des journaux d'audit expirés (protège fallback commercial & invitations actives)
    const purgeResult = await purgeExpiredAuditLogs({ batchSize: 1000, maxBatches: 10 });
    purgedAuditLogs = purgeResult?.deletedCount || 0;
  } catch (err) {
    logger.error(`[Worker:Maintenance] Erreur lors du nettoyage: ${err.message}`, err);
    throw err;
  }

  const durationMs = Date.now() - startTime;
  logger.info(`[Worker:Maintenance] Nettoyage terminé en ${durationMs}ms`, {
    deletedPendingRegs,
    deletedOtpTokens,
    deletedTicketShares,
    deletedConversationShares,
    deletedSessions,
    purgedAuditLogs,
  });

  return {
    success: true,
    deletedPendingRegs,
    deletedOtpTokens,
    deletedTicketShares,
    deletedConversationShares,
    deletedSessions,
    purgedAuditLogs,
    durationMs,
  };
}

/**
 * Creates and initializes the Maintenance Worker.
 * @returns {Worker}
 */
export function createMaintenanceWorker(connectionOverrides = {}) {
  const connection = createBullMQConnection("worker-maintenance");

  const worker = new Worker(
    QUEUE_NAMES.MAINTENANCE,
    processMaintenanceJob,
    {
      connection,
      prefix: BULLMQ_PREFIX,
      concurrency: 1, // Single concurrency to prevent concurrent lock contention
    }
  );

  worker.on("completed", (job, result) => {
    logger.info(`[Worker:Maintenance] Job complété avec succès`, { jobId: job.id, result });
  });

  worker.on("failed", (job, err) => {
    logger.error(`[Worker:Maintenance] Job échoué (tentative ${job?.attemptsMade}/${job?.opts?.attempts}): ${err.message}`, err);
  });

  return worker;
}

