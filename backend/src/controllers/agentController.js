import * as agentService from "../services/agentService.js";
import * as ticketLifecycleService from "../services/ticketLifecycleService.js";
import * as aiSupervisionService from "../services/aiSupervisionService.js";
import { getWorkspaceAgents } from "../services/workspaceService.js";
import { ensureWorkspaceAgentSeed } from "../services/agentSeedService.js";
import { sendSuccess, sendError } from "../utils/response.js";
import { prisma } from "../lib/prisma.js";
import { streamPulseEvents } from "../services/pulseEventService.js";
import { resolveChatAttachmentFile } from "../utils/chatAttachments.js";
import { env } from "../config/env.js";
import { getRagDb } from "../config/mongoRag.js";
import { visionRepository } from "../rag/vision/visionRepository.js";
import { enqueueConversationAttachmentsAnalysis } from "../rag/vision/visionAnalysisService.js";
import { resolveConversationAutonomyPolicy } from "../rag/copilot/autonomyPolicy.js";
import { getWorkspaceAiAutomationConfig } from "../services/aiAutomationConfigService.js";
import { copilotRepository } from "../rag/copilot/copilotRepository.js";
import {
  enqueueConversationCopilotJob,
  reformulateCopilotProposal,
  runConversationCopilotAnalysis,
  trackCopilotProposalEvent,
} from "../rag/copilot/copilotService.js";
import {
  recordHeartbeat,
  leavePresence,
  getUserPresence,
  getPresenceConfig,
} from "../services/presenceService.js";
import { ensureWorkspaceSessionStartedAudit } from "../services/sessionService.js";
import { recordWorkspaceActivitySafe, AUDIT_ACTIONS } from "../services/activityAuditService.js";
import {
  getPublicVapidKey,
  upsertPushSubscription,
  removePushSubscription,
} from "../services/pushNotificationService.js";
import {
  listUserNotifications,
  markNotificationRead as markUserNotificationRead,
  markAllNotificationsRead as markAllUserNotificationsRead,
  markConversationReadForUser,
  markConversationUnreadForUser,
  getWorkspaceBadgesSummary,
} from "../services/notificationService.js";

function getContext(req) {
  const workspaceId = req.currentWorkspaceId || req.params.workspaceId || req.headers["x-workspace-id"];
  const userId = req.user.id;
  const userRole = req.currentMembership?.role || "AGENT";
  return { workspaceId, userId, userRole };
}

export async function getDashboard(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    await ensureWorkspaceAgentSeed(workspaceId, userId);
    const stats = await agentService.getAgentDashboardStats(workspaceId, userId);
    return sendSuccess(res, stats);
  } catch (error) {
    next(error);
  }
}

export async function getMyTickets(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const result = await agentService.getMyAssignedTickets(workspaceId, userId, req.query);
    return sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
}

export async function getSharedTickets(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const result = await agentService.getMySharedTickets(workspaceId, userId, req.query);
    return sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
}

export async function getTicketHistory(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const result = await agentService.getAgentTicketHistory(workspaceId, userId, req.query);
    return sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
}

export async function getTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const result = await agentService.getTicketDetails(workspaceId, ticketId, userId, userRole);
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function createTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { title, description, customerName } = req.body;

    if (!title || !description || !customerName) {
      return sendError(res, "Le titre, la description et le nom du client sont obligatoires.", 400);
    }

    const ticket = await agentService.createTicket(workspaceId, userId, req.body, userRole);
    return sendSuccess(res, { ticket }, "Ticket créé avec succès.", 201);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function updateTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const result = await agentService.updateTicket(workspaceId, ticketId, userId, userRole, req.body);
    return sendSuccess(res, { ticket: result }, "Ticket mis à jour avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function resendTicketEmail(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const result = await agentService.resendTicketCustomerEmail(
      workspaceId,
      ticketId,
      userId,
      userRole,
      req.body || {}
    );
    return sendSuccess(res, result, "E-mail de suivi et QR code envoyés au client.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function shareTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const { targetAgentId, accessLevel, expiresAt } = req.body;

    if (!targetAgentId) {
      return sendError(res, "L'identifiant de l'agent cible est obligatoire.", 400);
    }

    const share = await agentService.shareTicket(workspaceId, ticketId, userId, userRole, {
      targetAgentId,
      accessLevel,
      expiresAt,
    });

    return sendSuccess(res, { share }, "Dossier partagé avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function reassignTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const { newAgentId, reason, handoffSummary } = req.body;

    if (!newAgentId) {
      return sendError(res, "L'identifiant du nouvel agent est obligatoire.", 400);
    }

    const updated = await agentService.reassignTicket(workspaceId, ticketId, userId, userRole, {
      newAgentId,
      reason,
      handoffSummary,
    });

    return sendSuccess(res, { ticket: updated }, "Ticket réaffecté avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function revokeTicketShare(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId, agentId } = req.params;
    const result = await agentService.revokeTicketShare(workspaceId, ticketId, userId, userRole, agentId);
    return sendSuccess(res, result, "Partage révoqué avec succès.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function lookupReceptionTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const q = req.query?.q || req.query?.ref || "";
    const ticket = await ticketLifecycleService.lookupReceptionTicket(workspaceId, userId, userRole, q);
    return sendSuccess(res, { ticket });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function checkInReceptionTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const { establishmentId, orientationNote, orientToAgentId } = req.body || {};
    const ticket = await ticketLifecycleService.checkInTicketAtAgency(
      workspaceId,
      ticketId,
      userId,
      userRole,
      { establishmentId, orientationNote, orientToAgentId }
    );
    return sendSuccess(res, { ticket }, "Arrivée en agence enregistrée avec succès.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function listReceptionVisits(req, res, next) {
  try {
    const { workspaceId } = getContext(req);
    const establishmentId = req.query?.establishmentId || null;
    const visits = await ticketLifecycleService.listReceptionVisits(workspaceId, { establishmentId });
    return sendSuccess(res, { visits });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getWorkspaceTicketConfig(req, res, next) {
  try {
    const { workspaceId } = getContext(req);
    const config = await ticketLifecycleService.getWorkspaceTicketConfig(workspaceId);
    return sendSuccess(res, { config });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function updateWorkspaceTicketConfig(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const config = await ticketLifecycleService.updateWorkspaceTicketConfig(
      workspaceId,
      userId,
      userRole,
      req.body || {}
    );
    return sendSuccess(res, { config }, "Configuration des tickets mise à jour.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function attachMessageToTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { ticketId } = req.params;
    const { messageId, isPublic = true, note = null } = req.body || {};
    const result = await ticketLifecycleService.attachConversationMessageToTicket(
      workspaceId,
      ticketId,
      userId,
      userRole,
      { messageId, isPublic, note }
    );
    return sendSuccess(
      res,
      result,
      result.alreadyAttached
        ? "Ce message est déjà rattaché au dossier."
        : "Information rattachée au dossier avec succès."
    );
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getConversations(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const result = await agentService.getMyConversations(workspaceId, userId, userRole, req.query);
    return sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
}

export async function createConversation(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const conversation = await agentService.createAgentConversation(workspaceId, userId, req.body, userRole);
    return sendSuccess(res, { conversation }, "Nouvelle conversation créée avec succès.", 201);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function rebalanceConversations(req, res, next) {
  try {
    const { workspaceId, userRole } = getContext(req);
    if (!["OWNER", "ADMIN", "MANAGER"].includes(userRole)) {
      return sendError(res, "Seul un responsable autorisé peut relancer la file d'attente.", 403);
    }
    const result = await agentService.triggerWorkspaceQueueRebalance(workspaceId);
    return sendSuccess(res, result, "File d'attente réévaluée.");
  } catch (error) {
    next(error);
  }
}

export async function updateConversationStatus(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { status } = req.body || {};
    const updated = await agentService.updateConversationStatus(workspaceId, conversationId, userId, userRole, status);
    return sendSuccess(res, { conversation: updated }, "Statut de conversation mis à jour.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function toggleConversationAiPause(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { paused } = req.body || {};
    if (typeof paused !== "boolean") {
      return sendError(res, "Le paramètre 'paused' (booléen) est obligatoire.", 400);
    }
    const updated = await agentService.toggleConversationAiPause(
      workspaceId,
      conversationId,
      userId,
      userRole,
      { paused }
    );
    return sendSuccess(
      res,
      { conversation: updated },
      paused ? "Assistant mis en pause sur cette conversation." : "Assistant réactivé sur cette conversation."
    );
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function takeOverConversation(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { reason = null } = req.body || {};
    const result = await aiSupervisionService.takeOverConversationFromAi({
      workspaceId,
      conversationId,
      userId,
      userRole,
      mode: "MANUAL_TAKEOVER",
      reason: typeof reason === "string" ? reason.trim().slice(0, 240) : null,
    });
    return sendSuccess(res, result, "Conversation prise en charge avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status, error.code || undefined);
    }
    next(error);
  }
}

export async function acceptConversationHandoff(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const result = await aiSupervisionService.takeOverConversationFromAi({
      workspaceId,
      conversationId,
      userId,
      userRole,
      mode: "ACCEPT_PROPOSAL",
    });
    return sendSuccess(res, result, "Reprise de la conversation confirmée.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status, error.code || undefined);
    }
    next(error);
  }
}

export async function declineConversationHandoff(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { reason = null } = req.body || {};
    const result = await aiSupervisionService.declineHandoffProposal({
      workspaceId,
      conversationId,
      userId,
      userRole,
      reason: typeof reason === "string" ? reason.trim().slice(0, 240) : null,
    });
    return sendSuccess(res, result, "Proposition déclinée ; recherche d'un autre conseiller lancée.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status, error.code || undefined);
    }
    next(error);
  }
}

export async function proposeConversationHandoff(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    if (!["OWNER", "ADMIN", "MANAGER"].includes(userRole)) {
      return sendError(res, "Seuls les superviseurs peuvent relancer une proposition d'affectation IA.", 403);
    }
    const { targetRole = null, reasonLabel = null } = req.body || {};
    const result = await aiSupervisionService.proposeHandoffToCandidate({
      workspaceId,
      conversationId,
      targetRole: targetRole || null,
      reasonCode: "SUPERVISOR_HANDOFF_TRIGGERED",
      reasonLabel:
        typeof reasonLabel === "string" && reasonLabel.trim()
          ? reasonLabel.trim().slice(0, 240)
          : "Relais conseiller demandé par la supervision.",
      source: "SUPERVISOR_MANUAL",
    });
    return sendSuccess(res, result, "Recherche de candidat exécutée.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status, error.code || undefined);
    }
    next(error);
  }
}

export async function linkConversationTicket(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const ticket = await agentService.linkTicketToConversation(workspaceId, conversationId, userId, userRole, req.body || {});
    return sendSuccess(res, { ticket }, "Ticket lié à la conversation avec succès.", 201);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function reassignConversation(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { newAgentId = null, reason = "" } = req.body || {};
    const conversation = await agentService.reassignConversation(workspaceId, conversationId, userId, userRole, {
      newAgentId,
      reason,
    });
    return sendSuccess(res, { conversation }, "Responsable de conversation mis à jour.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function getConversationAssignments(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const assignments = await agentService.getConversationAssignments(workspaceId, conversationId, userId, userRole);
    return sendSuccess(res, { assignments });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function listConversationShares(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const shares = await agentService.listConversationShares(workspaceId, conversationId, userId, userRole);
    return sendSuccess(res, { shares });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function shareConversation(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { targetAgentId, accessLevel = "READ_ONLY", expiresAt = null } = req.body || {};
    if (!targetAgentId) {
      return sendError(res, "L'identifiant du collaborateur cible est obligatoire.", 400);
    }
    const share = await agentService.shareConversation(workspaceId, conversationId, userId, userRole, {
      targetAgentId,
      accessLevel,
      expiresAt,
    });
    return sendSuccess(res, { share }, "Conversation partagée avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function revokeConversationShare(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId, agentId } = req.params;
    const result = await agentService.revokeConversationShare(workspaceId, conversationId, userId, userRole, agentId);
    return sendSuccess(res, result, "Partage révoqué avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function requestConversationAssistance(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { message = "" } = req.body || {};
    const result = await agentService.requestConversationAssistance(workspaceId, conversationId, userId, userRole, {
      message,
    });
    return sendSuccess(res, result, "Demande d'assistance transmise à la supervision.", 201);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function receiveCustomerMessage(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { content, customerName } = req.body;
    if (!content || !content.trim()) {
      return sendError(res, "Le contenu du message ne peut pas être vide.", 400);
    }
    const message = await agentService.createCustomerMessage(
      workspaceId,
      conversationId,
      {
        content,
        customerName,
      },
      userId,
      userRole
    );

    // Non-blocking Copilot hook (0ms no-op when RAG_ENABLED=false & VISION_ENABLED=false)
    enqueueConversationCopilotJob({
      workspaceId,
      conversationId,
      messageId: message.id,
      customerMessage: content,
      attachments: [],
    }).catch(() => {});

    return sendSuccess(res, { message }, "Message client reçu et consigné avec succès.", 201);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function getConversation(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { limit, beforeId } = req.query;
    const conversation = await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole, {
      limit,
      beforeId,
    });
    return sendSuccess(res, { conversation });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function getConversationAttachment(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId, fileName } = req.params;
    await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole);

    const fileInfo = await resolveChatAttachmentFile(conversationId, fileName);
    if (!fileInfo) {
      return sendError(res, "Pièce jointe introuvable.", 404);
    }

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Type", fileInfo.mimeType);
    res.setHeader(
      "Content-Disposition",
      `${fileInfo.isImage ? "inline" : "attachment"}; filename="${fileInfo.fileName}"`
    );
    return res.sendFile(fileInfo.fullPath);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

/**
 * Lists background Vision & OCR attachment analyses for an authorized conversation.
 * Strictly isolated to server-verified `workspaceId` and agent conversation permissions.
 */
export async function getConversationAttachmentAnalyses(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole);

    if (!env.RAG_ENABLED && !env.VISION_ENABLED) {
      return sendSuccess(res, {
        visionEnabled: env.VISION_ENABLED,
        ragEnabled: env.RAG_ENABLED,
        analyses: [],
      });
    }

    let analyses = [];
    try {
      const db = await getRagDb({ bypassFeatureFlag: env.VISION_ENABLED });
      analyses = await visionRepository.listByConversation(db, workspaceId, conversationId);
    } catch {
      analyses = [];
    }

    return sendSuccess(res, {
      visionEnabled: env.VISION_ENABLED,
      ragEnabled: env.RAG_ENABLED,
      analyses,
    });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

/**
 * Triggers asynchronous Vision & OCR analysis on an authorized conversation attachment.
 * Never publishes any customer message. Respects VISION_ENABLED feature flag.
 */
export async function triggerConversationAttachmentAnalysis(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId, fileName } = req.params;
    await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole);

    if (!env.VISION_ENABLED) {
      return sendError(res, "Le module Vision & OCR est désactivé (VISION_ENABLED=false).", 503);
    }

    const fileInfo = await resolveChatAttachmentFile(conversationId, fileName);
    if (!fileInfo) {
      return sendError(res, "Pièce jointe introuvable.", 404);
    }

    const question = typeof req.body?.question === "string" ? req.body.question.trim().slice(0, 600) : "";
    const attachmentId = fileInfo.fileName.replace(/\.[^.]+$/, "");

    const queued = await enqueueConversationAttachmentsAnalysis({
      workspaceId,
      conversationId,
      customerMessage: question,
      attachments: [
        {
          id: attachmentId,
          name: fileInfo.fileName,
          fileName: fileInfo.fileName,
          type: fileInfo.mimeType,
        },
      ],
    });

    return res.status(202).json({
      success: true,
      ...queued,
    });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

/**
 * Returns the latest Copilot IA insight & analyzed Vision attachments for an authorized conversation.
 * Strictly enforces existing conversation access rules via `agentService.getConversationDetails`.
 */
export async function getConversationCopilotState(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const convForProposal = await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole, {
      limit: 15,
    });

    const wsAiConfig = await getWorkspaceAiAutomationConfig(workspaceId).catch(() => null);
    const autonomy = resolveConversationAutonomyPolicy(wsAiConfig?.autonomyMode);
    let latestInsight = null;
    let attachmentAnalyses = [];
    let storageAvailable = true;

    if (env.RAG_ENABLED || env.VISION_ENABLED) {
      try {
        const db = await getRagDb({ bypassFeatureFlag: true });
        [latestInsight, attachmentAnalyses] = await Promise.all([
          copilotRepository.findLatestByConversation(db, workspaceId, conversationId),
          visionRepository.listByConversation(db, workspaceId, conversationId, 20),
        ]);
      } catch {
        storageAvailable = false;
      }
    }

    const publicConvMsgs = (convForProposal?.messages || []).filter((m) => !m.isInternalNote);
    const lastCustomerMsg = [...publicConvMsgs].reverse().find((m) => m.senderType === "CUSTOMER");
    const ticketProposal = await ticketLifecycleService
      .analyzeConversationForTicketProposal({
        workspaceId,
        conversationId,
        customerMessage: lastCustomerMsg?.content || "",
        latestMessageId: lastCustomerMsg?.id || null,
        recentMessages: publicConvMsgs,
      })
      .catch(() => null);

    return sendSuccess(res, {
      ragEnabled: env.RAG_ENABLED,
      visionEnabled: env.VISION_ENABLED,
      storageAvailable,
      autonomy,
      autonomyMode: autonomy.effectiveMode,
      latestInsight,
      attachmentAnalyses,
      ticketProposal,
    });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

/**
 * Triggers Copilot analysis on the latest customer message of an authorized conversation.
 * Respects READ_ONLY share limits and NEVER publishes any message to the customer.
 */
export async function triggerConversationCopilotAnalysis(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const conv = await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole, {
      limit: 30,
    });

    if (conv?.myAccessLevel === "READ_ONLY") {
      return sendError(res, "Accès en lecture seule : analyse Copilote non autorisée.", 403);
    }

    if (!env.RAG_ENABLED && !env.VISION_ENABLED) {
      return sendError(
        res,
        "Le Copilote IA est actuellement en veille sur cet environnement.",
        503
      );
    }

    const publicMessages = (conv?.messages || []).filter((m) => !m.isInternalNote);
    const customerMessages = publicMessages.filter((m) => m.senderType === "CUSTOMER");
    const latestCustomerMsg = customerMessages[customerMessages.length - 1];
    if (!latestCustomerMsg) {
      return sendError(res, "Aucun message client à analyser dans cette conversation.", 400);
    }

    const recentMessages = publicMessages.slice(-6).map((m) => ({
      senderType: m.senderType,
      content: m.content || "",
    }));

    const forceRefresh = Boolean(req.body?.forceRefresh);
    const insight = await runConversationCopilotAnalysis({
      workspaceId,
      conversationId,
      messageId: latestCustomerMsg.id,
      customerMessage: latestCustomerMsg.content || "",
      conversationCategory: conv.category || null,
      attachments: Array.isArray(latestCustomerMsg.attachments) ? latestCustomerMsg.attachments : [],
      recentMessages,
      forceRefresh,
    });

    return sendSuccess(res, { insight }, "Analyse Copilote mise à jour.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

/**
 * Reformulates an existing Copilot proposal in a grounded way (concise | empathetic | detailed).
 * Never publishes a message to the conversation.
 */
export async function reformulateConversationCopilotProposal(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId, insightId } = req.params;
    const conv = await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole, {
      limit: 1,
    });

    if (conv?.myAccessLevel === "READ_ONLY") {
      return sendError(res, "Accès en lecture seule : reformulation non autorisée.", 403);
    }

    if (!env.RAG_ENABLED) {
      return sendError(res, "La reformulation IA nécessite RAG_ENABLED=true.", 503);
    }

    const tone = typeof req.body?.tone === "string" ? req.body.tone : "concise";
    const result = await reformulateCopilotProposal({
      workspaceId,
      conversationId,
      insightId,
      tone,
      userId,
    });

    return sendSuccess(res, result, "Proposition reformulée.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

/**
 * Tracks explicit agent interaction with a Copilot proposal (EDITED | USED | SENT).
 * Separates proposal generation from human modification and actual manual send.
 */
export async function trackConversationCopilotProposal(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId, insightId } = req.params;
    const conv = await agentService.getConversationDetails(workspaceId, conversationId, userId, userRole, {
      limit: 1,
    });

    if (conv?.myAccessLevel === "READ_ONLY") {
      return sendError(res, "Accès en lecture seule.", 403);
    }

    const eventType = String(req.body?.eventType || "").toUpperCase();
    if (!["EDITED", "USED", "SENT"].includes(eventType)) {
      return sendError(res, "eventType invalide (EDITED, USED ou SENT attendu).", 400);
    }

    const result = await trackCopilotProposalEvent({
      workspaceId,
      conversationId,
      insightId,
      eventType,
      edited: Boolean(req.body?.edited),
      sentMessageId: req.body?.sentMessageId || null,
      userId,
    });

    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function sendConversationMessage(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { content, isInternalNote, attachments, replyTo } = req.body;

    const cleanContent = typeof content === "string" ? content.trim() : "";
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;

    if (!cleanContent && !hasAttachments) {
      return sendError(res, "Le contenu du message ou une pièce jointe est requis.", 400);
    }

    const message = await agentService.sendConversationMessage(
      workspaceId,
      conversationId,
      userId,
      {
        content: typeof content === "string" ? content : "",
        isInternalNote,
        attachments,
        replyTo,
      },
      userRole
    );

    return sendSuccess(res, { message }, isInternalNote ? "Note interne ajoutée." : "Message envoyé.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function postConversationTyping(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { isTyping } = req.body || {};

    const result = await agentService.emitAgentConversationTyping(
      workspaceId,
      conversationId,
      userId,
      userRole,
      { isTyping: Boolean(isTyping) }
    );

    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function streamPulse(req, res, next) {
  try {
    await streamPulseEvents(req, res);
  } catch (error) {
    next(error);
  }
}

export async function getWorkspaceBadges(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const badges = await getWorkspaceBadgesSummary(workspaceId, userId);
    return sendSuccess(res, { badges });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getNotifications(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const { unreadOnly, category, limit, beforeCreatedAt, sinceCreatedAt } = req.query || {};
    const result = await listUserNotifications(workspaceId, userId, {
      unreadOnly: unreadOnly === "true" || unreadOnly === "1",
      category: category || null,
      limit,
      beforeCreatedAt: beforeCreatedAt || null,
      sinceCreatedAt: sinceCreatedAt || null,
    });
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function markNotificationRead(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const { notificationId } = req.params;
    const result = await markUserNotificationRead(workspaceId, userId, notificationId);
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function markAllNotificationsRead(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const result = await markAllUserNotificationsRead(workspaceId, userId);
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function markConversationRead(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { lastReadMessageId } = req.body || {};
    const { effectiveRole } = await agentService.authorizeConversationAccess(
      workspaceId,
      conversationId,
      userId,
      userRole,
      { requireContribute: false }
    );
    const result = await markConversationReadForUser(
      workspaceId,
      userId,
      effectiveRole,
      conversationId,
      { lastReadMessageId: lastReadMessageId || null }
    );
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function markConversationUnread(req, res, next) {
  try {
    const { workspaceId, userId, userRole } = getContext(req);
    const { conversationId } = req.params;
    const { effectiveRole } = await agentService.authorizeConversationAccess(
      workspaceId,
      conversationId,
      userId,
      userRole,
      { requireContribute: false }
    );
    const result = await markConversationUnreadForUser(
      workspaceId,
      userId,
      effectiveRole,
      conversationId
    );
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getProfile(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const profile = await agentService.getOrCreateAgentProfile(workspaceId, userId);
    return sendSuccess(res, { profile });
  } catch (error) {
    next(error);
  }
}

export async function updateProfile(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const updated = await agentService.updateAgentProfile(workspaceId, userId, req.body);
    return sendSuccess(res, { profile: updated }, "Profil mis à jour avec succès.");
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function heartbeatPresence(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const { tabId, idleMs } = req.body || {};

    await ensureWorkspaceSessionStartedAudit({
      workspaceId,
      userId,
      sessionToken: req.sessionToken,
      ipAddress: req.ip || req.socket?.remoteAddress || null,
      userAgent: req.headers["user-agent"] || null,
    }).catch(() => {});

    const prevPresence = await getUserPresence({ workspaceId, userId });
    const presence = await recordHeartbeat({
      workspaceId,
      userId,
      sessionToken: req.sessionToken,
      tabId: typeof tabId === "string" && tabId.trim() ? tabId.trim() : "default",
      idleMs: Number(idleMs) || 0,
    });

    if (prevPresence?.state !== presence?.state) {
      if (presence?.state === "ONLINE") {
        await recordWorkspaceActivitySafe(prisma, {
          workspaceId,
          userId,
          actorType: "HUMAN",
          category: "PRESENCE",
          action: AUDIT_ACTIONS.PRESENCE_ONLINE,
          entityType: "AGENT_PROFILE",
          entityId: `${workspaceId}:${userId}`,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "HEARTBEAT",
          previousValue: { state: prevPresence?.state || "OFFLINE" },
          newValue: { state: "ONLINE", activeSessions: presence.activeSessions },
        });
      } else if (presence?.state === "AWAY" && prevPresence?.state === "ONLINE") {
        await recordWorkspaceActivitySafe(prisma, {
          workspaceId,
          userId,
          actorType: "SYSTEM",
          category: "PRESENCE",
          action: AUDIT_ACTIONS.PRESENCE_AWAY,
          entityType: "AGENT_PROFILE",
          entityId: `${workspaceId}:${userId}`,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "INACTIVITY_DETECTOR",
          previousValue: { state: "ONLINE" },
          newValue: { state: "AWAY", activeSessions: presence.activeSessions },
        });
      }
    }

    if (prevPresence?.state !== "ONLINE" && presence?.state === "ONLINE") {
      agentService.triggerWorkspaceQueueRebalance(workspaceId).catch(() => {});
    }
    return sendSuccess(res, { presence, config: getPresenceConfig() });
  } catch (error) {
    if (error.status) {
      return sendError(res, error.message, error.status);
    }
    next(error);
  }
}

export async function leavePresenceController(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    let body = req.body || {};
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    const tabId = typeof body.tabId === "string" && body.tabId.trim() ? body.tabId.trim() : "default";
    const prevPresence = await getUserPresence({ workspaceId, userId });
    await leavePresence({
      workspaceId,
      userId,
      sessionToken: req.sessionToken,
      tabId,
    });
    const afterPresence = await getUserPresence({ workspaceId, userId });
    if (prevPresence?.state !== "OFFLINE" && afterPresence?.state === "OFFLINE") {
      await recordWorkspaceActivitySafe(prisma, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "PRESENCE",
        action: AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT,
        entityType: "AGENT_PROFILE",
        entityId: `${workspaceId}:${userId}`,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        previousValue: { state: prevPresence.state },
        newValue: { state: "OFFLINE" },
        details: { reason: "LAST_TAB_CLOSED" },
      });
    }
    return sendSuccess(res, { left: true });
  } catch (error) {
    next(error);
  }
}

export async function getMyPresence(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const presence = await getUserPresence({ workspaceId, userId });
    return sendSuccess(res, { presence, config: getPresenceConfig() });
  } catch (error) {
    next(error);
  }
}

export async function listTeamMembers(req, res, next) {
  try {
    const { workspaceId } = getContext(req);
    const result = await getWorkspaceAgents(workspaceId);
    return sendSuccess(res, { team: result, members: result });
  } catch (error) {
    next(error);
  }
}

export async function getPushVapidKey(req, res, next) {
  try {
    const publicKey = await getPublicVapidKey();
    return sendSuccess(res, { publicKey });
  } catch (error) {
    next(error);
  }
}

export async function getPushStatus(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const endpoint = typeof req.query?.endpoint === "string" ? req.query.endpoint.trim() : "";

    const [profile, subscriptions] = await Promise.all([
      prisma.agentProfile.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
        select: { notificationApp: true, notificationEmail: true },
      }),
      prisma.pushSubscription.findMany({
        where: { workspaceId, recipientType: "AGENT", userId },
        select: { id: true, endpoint: true },
      }),
    ]);

    const currentDeviceSubscribed = endpoint
      ? subscriptions.some((s) => s.endpoint === endpoint)
      : subscriptions.length > 0;

    return sendSuccess(res, {
      subscribed: currentDeviceSubscribed,
      deviceCount: subscriptions.length,
      notificationApp: profile ? profile.notificationApp : true,
      notificationEmail: profile ? profile.notificationEmail : true,
    });
  } catch (error) {
    next(error);
  }
}

export async function subscribePush(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const { subscription } = req.body || {};

    await upsertPushSubscription({
      recipientType: "AGENT",
      workspaceId,
      userId,
      subscription,
      userAgent: req.headers["user-agent"],
    });

    return sendSuccess(res, { subscribed: true }, "Alertes bureau activées sur cet appareil.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function unsubscribePush(req, res, next) {
  try {
    const { workspaceId, userId } = getContext(req);
    const { endpoint } = req.body || {};

    if (endpoint) {
      await removePushSubscription({
        recipientType: "AGENT",
        workspaceId,
        userId,
        endpoint,
      });
    } else {
      await prisma.pushSubscription.deleteMany({
        where: { workspaceId, recipientType: "AGENT", userId },
      });
    }

    return sendSuccess(res, { subscribed: false }, "Alertes bureau désactivées.");
  } catch (error) {
    next(error);
  }
}
