import crypto from "crypto";
import {
  getPublicCompanies,
  getPopularPublicCompanies,
  getPublicCategories,
  getPublicCompanyBySlug,
} from "../services/publicCompanyService.js";
import { sendSuccess, sendError } from "../utils/response.js";
import { prisma } from "../lib/prisma.js";
import {
  publishPulseEvent,
  publishPulseTypingEvent,
  publishPublicChatEvent,
  streamPublicChatEvents,
  PULSE_EVENT_TYPES,
} from "../services/pulseEventService.js";
import {
  notifyConversationEvent,
  NOTIFICATION_TYPES,
} from "../services/notificationService.js";
import {
  setCustomerTyping,
  setAgentTyping,
  getPublicConversationTyping,
} from "../services/typingService.js";
import { isActiveWaitingRoomEligible } from "../rag/copilot/autoExecutionService.js";
import {
  dispatchAgentMessageAlertJob,
  dispatchTicketCustomerEmailJob,
} from "../jobs/notificationJobs.js";
import { invalidateWorkspaceDataCache } from "../services/workspaceService.js";
import {
  normalizeWidgetConfig,
  isOriginAllowedByWidget,
} from "../services/widgetConfigService.js";
import { assignConversation, runWithWorkspaceAssignmentLock } from "../services/assignmentEngine.js";
import {
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
  AUDIT_ACTIONS,
} from "../services/activityAuditService.js";
import {
  getPublicVapidKey,
  upsertPushSubscription,
  removePushSubscription,
} from "../services/pushNotificationService.js";
import {
  savePublicChatAttachments,
  encodeMessageWithAttachments,
  parseMessageWithAttachments,
  resolveChatAttachmentFile,
} from "../utils/chatAttachments.js";
import {
  CLIENT_STATUS_LABELS,
  ensureTicketTrackingToken,
  buildRealProgressionSteps,
} from "../services/ticketLifecycleService.js";
import { maskEmail } from "../services/zavuService.js";
import { enqueueConversationCopilotJob } from "../rag/copilot/copilotService.js";
import { getWorkspaceAiAutomationConfig } from "../services/aiAutomationConfigService.js";
import { COPILOT_AUTONOMY_MODES } from "../rag/ragConfig.js";
import { env } from "../config/env.js";

function hashToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

function verifyTokenHash(rawToken, storedHash) {
  if (!rawToken || !storedHash) return false;
  const computedHash = hashToken(rawToken);
  try {
    return crypto.timingSafeEqual(Buffer.from(computedHash, "hex"), Buffer.from(storedHash, "hex"));
  } catch {
    return false;
  }
}

/**
 * GET /api/public/companies
 * Query params: search, category, city, limit, offset
 */
export async function listPublicCompanies(req, res, next) {
  try {
    const { search, category, city, limit, offset } = req.query;
    const data = await getPublicCompanies({
      search: search || "",
      category: category || "",
      city: city || "",
      limit: limit ? parseInt(limit, 10) : 20,
      offset: offset ? parseInt(offset, 10) : 0,
    });
    return sendSuccess(res, data);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/public/companies/popular
 */
export async function listPopularCompanies(req, res, next) {
  try {
    const companies = await getPopularPublicCompanies();
    return sendSuccess(res, { companies });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/public/companies/categories
 */
export async function listPublicCategories(req, res, next) {
  try {
    const categories = await getPublicCategories();
    return sendSuccess(res, { categories });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/public/companies/:slug
 */
export async function getCompanyProfile(req, res, next) {
  try {
    const { slug } = req.params;
    const company = await getPublicCompanyBySlug(slug);

    if (!company) {
      return sendError(res, "Entreprise introuvable ou profil non public.", 404);
    }

    return sendSuccess(res, { company });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/public/companies/:slug/chat
 * Body: { message, conversationId, customerName, customerPhone, customerEmail }
 */
export async function getPublicWidgetConfig(req, res, next) {
  try {
    const { slug } = req.params;
    const workspace = await prisma.workspace.findFirst({
      where: {
        slug: String(slug || "").trim(),
        isPublic: true,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        category: true,
        logoUrl: true,
        brandColor: true,
        brandPalette: true,
        description: true,
        establishments: {
          where: { isActive: true },
          select: {
            id: true,
            name: true,
            address: true,
            city: true,
            phone: true,
            openingHours: true,
            type: true,
          },
          orderBy: { createdAt: "asc" },
          take: 12,
        },
      },
    });

    if (!workspace) {
      return sendError(res, "Entreprise introuvable ou widget indisponible.", 404);
    }

    const widget = normalizeWidgetConfig(workspace);
    const originHeader =
      req.query?.hostOrigin || req.headers.origin || req.headers.referer || "";
    const originAllowed = isOriginAllowedByWidget(widget, String(originHeader));

    return sendSuccess(res, {
      company: {
        name: workspace.name,
        slug: workspace.slug,
        category: workspace.category,
        logoUrl: workspace.logoUrl,
        brandColor: workspace.brandColor,
        description: workspace.description,
        establishments: workspace.establishments || [],
      },
      widget: {
        enabled: widget.enabled,
        position: widget.position,
        accentColor: widget.accentColor,
        welcomeMessage: widget.welcomeMessage,
        launcherLabel: widget.launcherLabel,
        showBranding: widget.showBranding,
      },
      originAllowed,
    });
  } catch (err) {
    return next(err);
  }
}

export async function sendPublicChatMessage(req, res, next) {
  try {
    const { slug } = req.params;
    const { message, attachments, replyTo, conversationId, customerName, customerPhone, customerEmail, channel } = req.body;
    const clientToken = req.headers["x-conversation-token"];
    const resolvedChannel =
      typeof channel === "string" && channel.toUpperCase() === "WEB_WIDGET"
        ? "WEB_WIDGET"
        : "PORTAL";

    const cleanMessage = typeof message === "string" ? message.trim() : "";
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;

    if (!cleanMessage && !hasAttachments) {
      return sendError(res, "Veuillez saisir un message ou joindre au moins un fichier.", 400);
    }

    const workspace = await prisma.workspace.findFirst({
      where: {
        slug: slug.trim(),
        isPublic: true,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        category: true,
        brandColor: true,
        brandPalette: true,
      },
    });

    if (!workspace) {
      return sendError(res, "Entreprise introuvable ou service SAV non disponible.", 404);
    }

    if (resolvedChannel === "WEB_WIDGET") {
      const widgetCfg = normalizeWidgetConfig(workspace);
      if (!widgetCfg.enabled) {
        return sendError(res, "Le widget web n'est pas activé pour cette entreprise.", 403);
      }
      const originHeader = req.headers.origin || req.headers.referer || "";
      if (!isOriginAllowedByWidget(widgetCfg, String(originHeader))) {
        return sendError(res, "Ce domaine n'est pas autorisé à utiliser ce widget.", 403);
      }
    }

    let conversation = null;
    let isNewConversation = false;
    let sessionToken = clientToken;
    let assignmentResult = null;

    if (conversationId) {
      conversation = await prisma.conversation.findFirst({
        where: {
          id: conversationId,
          workspaceId: workspace.id,
        },
      });

      if (conversation) {
        // Strict fail-closed cryptographic token verification (never allow unhashed/null legacy rows without token)
        if (!conversation.publicTokenHash || !verifyTokenHash(clientToken, conversation.publicTokenHash)) {
          return sendError(res, "Accès non autorisé à cette conversation.", 403);
        }
      }
    }

    if (!conversation) {
      isNewConversation = true;
      const rawToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = hashToken(rawToken);
      sessionToken = rawToken;

      const wsAiConfig = await getWorkspaceAiAutomationConfig(workspace.id).catch(() => null);
      const isControlledAutomation =
        wsAiConfig?.autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION &&
        !wsAiConfig?.automationGuards?.agentSuspended &&
        (env.RAG_ENABLED || env.VISION_ENABLED);

      const createdRes = await runWithWorkspaceAssignmentLock(workspace.id, null, async (tx) => {
        const created = await tx.conversation.create({
          data: {
            workspaceId: workspace.id,
            customerName: (customerName || "Visiteur Web").trim(),
            customerPhone: customerPhone?.trim() || null,
            customerEmail: customerEmail?.trim() || null,
            category: workspace.category || "Assistance SAV",
            channel: resolvedChannel,
            status: "ACTIVE",
            assignedAgentId: null,
            publicTokenHash: tokenHash,
            lastMessageAt: new Date(),
          },
        });

        await recordWorkspaceActivitySafe(tx, {
          workspaceId: workspace.id,
          userId: null,
          actorType: "SYSTEM",
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_CREATED,
          entityType: "CONVERSATION",
          entityId: created.id,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: resolvedChannel === "WEB_WIDGET" ? "WEB_WIDGET" : "PUBLIC_PORTAL",
          newValue: { status: "ACTIVE", channel: resolvedChannel },
          details: {
            customerName: created.customerName,
            category: created.category,
            channel: resolvedChannel,
            firstLineAi: isControlledAutomation,
          },
          triggerRelay: false,
        });

        // In CONTROLLED_AUTOMATION mode, AI handles first-line response without locking a human slot;
        // assignConversation() is invoked automatically upon human handoff with a structured summary.
        const assignRes = isControlledAutomation
          ? { assigned: false, agentId: null, agentName: null, reason: "AI_FIRST_LINE" }
          : await assignConversation({
              conversationId: created.id,
              workspaceId: workspace.id,
              category: created.category,
              reason: "AUTO_PUBLIC_PORTAL",
              tx,
            });

        return {
          conversation: {
            ...created,
            assignedAgentId: assignRes.agentId || null,
          },
          assignmentResult: assignRes,
        };
      });

      conversation = createdRes.conversation;
      assignmentResult = createdRes.assignmentResult;
      triggerAuditRelayAsync(workspace.id);
    } else {
      const previousStatus = conversation.status;
      const updateData = {
        lastMessageAt: new Date(),
        status: "ACTIVE",
      };
      if (customerName && customerName.trim() && conversation.customerName === "Visiteur Web") {
        updateData.customerName = customerName.trim();
      }
      if (customerPhone && customerPhone.trim() && !conversation.customerPhone) {
        updateData.customerPhone = customerPhone.trim();
      }
      if (customerEmail && customerEmail.trim() && !conversation.customerEmail) {
        updateData.customerEmail = customerEmail.trim();
      }

      conversation = await prisma.conversation.update({
        where: { id: conversation.id },
        data: updateData,
      });

      if (previousStatus === "RESOLVED" || previousStatus === "CLOSED") {
        await recordWorkspaceActivitySafe(prisma, {
          workspaceId: workspace.id,
          userId: null,
          actorType: "SYSTEM",
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_STATUS_CHANGED,
          entityType: "CONVERSATION",
          entityId: conversation.id,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "PUBLIC_PORTAL",
          previousValue: { status: previousStatus },
          newValue: { status: "ACTIVE" },
          details: { customerName: conversation.customerName, reason: "CUSTOMER_REOPENED" },
        });
      }
    }

    // Save uploaded attachments safely on disk before creating message
    let savedAttachments = [];
    if (hasAttachments) {
      try {
        savedAttachments = await savePublicChatAttachments(conversation.id, attachments);
      } catch (uploadErr) {
        return sendError(res, uploadErr.message || "Erreur lors de l'envoi des pièces jointes.", uploadErr.status || 400);
      }
    }

    const encodedContent = encodeMessageWithAttachments(cleanMessage, savedAttachments, replyTo);
    const buildPublicAttachmentUrl = (fileName) => {
      const base = `/api/public/companies/${encodeURIComponent(workspace.slug)}/chat/${conversation.id}/attachments/${encodeURIComponent(fileName)}`;
      return sessionToken ? `${base}?token=${encodeURIComponent(sessionToken)}` : base;
    };
    const parsedSaved = parseMessageWithAttachments(encodedContent, buildPublicAttachmentUrl);

    // Save conversation message in PostgreSQL
    const savedMessage = await prisma.conversationMessage.create({
      data: {
        conversationId: conversation.id,
        senderType: "CUSTOMER",
        senderName: conversation.customerName,
        content: encodedContent,
        isInternalNote: false,
      },
    });

    // Progressive auto-capture: if customer shares an email address in chat, persist on conversation & linked tickets
    const detectedEmail = !conversation.customerEmail ? extractEmailFromText(cleanMessage) : null;
    if (detectedEmail) {
      conversation.customerEmail = detectedEmail;
      syncCustomerEmailToConversationAndTickets(workspace.id, conversation.id, detectedEmail).catch(() => {});
    }

    // Non-blocking background Copilot (RAG + Vision/OCR) hook.
    // Strictly disabled by default (RAG_ENABLED=false & VISION_ENABLED=false).
    // Never blocks customer messaging, never runs duplicate Vision jobs, and NEVER auto-replies.
    enqueueConversationCopilotJob({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      messageId: savedMessage.id,
      customerMessage: cleanMessage,
      conversationCategory: conversation.category || null,
      attachments: savedAttachments,
    }).catch(() => {});

    // Pre-arm AI typing indicator in Redis + SSE immediately so 1st-message EventSource never misses it
    getWorkspaceAiAutomationConfig(workspace.id)
      .then((wsAiConfig) => {
        const shouldShowAiTyping =
          wsAiConfig?.autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION &&
          !wsAiConfig?.automationGuards?.agentSuspended &&
          conversation.status !== "RESOLVED" &&
          conversation.status !== "CLOSED" &&
          (!conversation.aiPaused || isActiveWaitingRoomEligible(conversation));
        if (shouldShowAiTyping) {
          setAgentTyping({
            conversationId: conversation.id,
            userId: "ai-assistant",
            agentName: "Assistant",
            isTyping: true,
            ttlSeconds: 12,
          }).catch(() => {});
          publishPublicChatEvent(conversation.id, {
            type: "TYPING",
            isEnterpriseTyping: true,
            typingAgentName: "Assistant",
          }).catch(() => {});
        }
      })
      .catch(() => {});

    // Clear ephemeral customer typing immediately when message is persisted
    await setCustomerTyping({ conversationId: conversation.id, isTyping: false }).catch(() => {});
    publishPulseTypingEvent(workspace.id, {
      conversationId: conversation.id,
      actorType: "CUSTOMER",
      actorId: conversation.id,
      actorName: conversation.customerName,
      isTyping: false,
      assignedAgentId: conversation.assignedAgentId,
    }).catch(() => {});

    const previewText = cleanMessage
      ? cleanMessage.slice(0, 100)
      : `📎 ${savedAttachments.length} pièce(s) jointe(s)`;

    // Publish Real-time Pulse Event
    if (isNewConversation) {
      await publishPulseEvent(workspace.id, {
        type: PULSE_EVENT_TYPES.CONVERSATION_CREATED,
        conversationId: conversation.id,
        customerName: conversation.customerName,
        category: conversation.category,
        assignedAgentId: conversation.assignedAgentId,
        assignedAgentName: assignmentResult?.agentName || null,
        isClientMessage: true,
        contentPreview: previewText,
        status: conversation.status,
      });

      if (conversation.assignedAgentId) {
        await publishPulseEvent(workspace.id, {
          type: PULSE_EVENT_TYPES.CONVERSATION_ASSIGNED,
          conversationId: conversation.id,
          customerName: conversation.customerName,
          category: conversation.category,
          assignedAgentId: conversation.assignedAgentId,
          assignedAgentName: assignmentResult?.agentName || null,
          isAutoAssigned: true,
          status: conversation.status,
        });
      } else {
        await publishPulseEvent(workspace.id, {
          type: PULSE_EVENT_TYPES.CONVERSATION_UNASSIGNED,
          conversationId: conversation.id,
          customerName: conversation.customerName,
          category: conversation.category,
          assignedAgentId: null,
          reason: assignmentResult?.reason || "NO_ONLINE_AVAILABLE_AGENTS",
          contentPreview: previewText,
          status: conversation.status,
        });
      }
    }

    await publishPulseEvent(workspace.id, {
      type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
      conversationId: conversation.id,
      messageId: savedMessage.id,
      senderType: "CUSTOMER",
      senderName: savedMessage.senderName,
      contentPreview: previewText,
      isInternalNote: false,
      customerName: conversation.customerName,
      category: conversation.category,
      isClientMessage: true,
      assignedAgentId: conversation.assignedAgentId,
      status: conversation.status,
    });

    // Persister les notifications globales dédupliquées (sans doublon entre création et 1er message)
    if (isNewConversation) {
      notifyConversationEvent(workspace.id, {
        eventType: conversation.assignedAgentId
          ? NOTIFICATION_TYPES.CONVERSATION_CREATED
          : NOTIFICATION_TYPES.CONVERSATION_UNASSIGNED,
        conversation,
        actorName: conversation.customerName,
        preview: previewText,
        assignedAgentName: assignmentResult?.agentName || null,
      }).catch(() => {});
    } else {
      notifyConversationEvent(workspace.id, {
        eventType: NOTIFICATION_TYPES.CONVERSATION_MESSAGE,
        conversation,
        actorName: conversation.customerName,
        preview: previewText,
        messageId: savedMessage.id,
      }).catch(() => {});
    }

    dispatchAgentMessageAlertJob({
      workspaceId: workspace.id,
      conversationId: conversation.id,
      messageId: savedMessage.id,
      customerName: conversation.customerName,
      assignedAgentId: conversation.assignedAgentId,
      contentPreview: previewText,
      isNewConversation,
    }).catch(() => {});

    invalidateWorkspaceDataCache(workspace.id).catch(() => {});

    return sendSuccess(
      res,
      {
        conversationId: conversation.id,
        sessionToken, // Returned ONLY in HTTP response body, never in URL
        customerName: conversation.customerName,
        message: {
          id: savedMessage.id,
          senderType: savedMessage.senderType,
          senderName: savedMessage.senderName,
          content: parsedSaved.content,
          attachments: parsedSaved.attachments,
          replyTo: parsedSaved.replyTo || null,
          createdAt: savedMessage.createdAt,
        },
      },
      201
    );
  } catch (error) {
    next(error);
  }
}

function extractEmailFromText(text) {
  if (!text || typeof text !== "string") return null;
  const match = text.match(/\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/i);
  if (!match) return null;
  const email = match[1].trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function syncCustomerEmailToConversationAndTickets(workspaceId, conversationId, email) {
  if (!workspaceId || !conversationId || !email) return;
  try {
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { customerEmail: email },
    });

    const ticketsWithoutEmail = await prisma.ticket.findMany({
      where: {
        workspaceId,
        conversationId,
        OR: [{ customerEmail: null }, { customerEmail: "" }],
      },
      select: { id: true, reference: true, title: true, status: true, handlingMode: true, resolutionSummary: true, autoCloseAt: true },
    });

    for (const t of ticketsWithoutEmail) {
      await prisma.ticket.update({
        where: { id: t.id },
        data: { customerEmail: email },
      });
      const eventType =
        t.status === "CLOSED"
          ? "TICKET_CLOSED"
          : t.status === "RESOLVED"
          ? "TICKET_RESOLVED"
          : t.handlingMode === "IN_AGENCY" || t.handlingMode === "HYBRID"
          ? "TICKET_AGENCY_INSTRUCTIONS"
          : "TICKET_CREATED";
      dispatchTicketCustomerEmailJob({
        workspaceId,
        ticketId: t.id,
        eventType,
        resolutionSummary: t.resolutionSummary || null,
        autoCloseAt: t.autoCloseAt || null,
        dedupeSuffix: "autocapture",
      }).catch(() => {});
    }

    if (ticketsWithoutEmail.length > 0) {
      publishPublicChatEvent(conversationId, {
        type: "TICKET_LINKED",
        conversationId,
        reference: ticketsWithoutEmail[0].reference,
        title: ticketsWithoutEmail[0].title,
        status: ticketsWithoutEmail[0].status,
      }).catch(() => {});
    }
  } catch {}
}

/**
 * Computes a safe, minimal customer-facing handoff status (NEVER exposes internal notes, agent IDs, or private data).
 */
function computePublicHandoffStatus(conversation) {
  if (!conversation) return { phase: "AI_ACTIVE", advisorFirstName: null, hasContactEmail: false };
  const hasContactEmail = Boolean(conversation.customerEmail);
  if (conversation.status === "RESOLVED" || conversation.status === "CLOSED") {
    return { phase: "RESOLVED", advisorFirstName: null, hasContactEmail };
  }
  if (conversation.assignedAgentId || conversation.assignedAgent?.id) {
    // Privacy: never expose real agent civil identity to public customers
    return { phase: "ADVISOR_JOINED", advisorFirstName: null, hasContactEmail };
  }
  const sup =
    conversation.aiSupervisionState && typeof conversation.aiSupervisionState === "object"
      ? conversation.aiSupervisionState
      : null;
  if (sup?.supervisionStatus === "HANDOFF_PROPOSED") {
    return { phase: "SEARCHING_ADVISOR", advisorFirstName: null, hasContactEmail };
  }
  if (
    sup?.supervisionStatus === "WAITING_ASSIGNMENT" ||
    conversation.status === "WAITING_ASSIGNMENT" ||
    conversation.aiPaused
  ) {
    return { phase: "WAITING_OFFLINE", advisorFirstName: null, hasContactEmail };
  }
  return { phase: "AI_ACTIVE", advisorFirstName: null, hasContactEmail };
}

/**
 * GET /api/public/companies/:slug/chat/:conversationId
 */
export async function getPublicChatMessages(req, res, next) {
  try {
    const { slug, conversationId } = req.params;
    const clientToken = req.headers["x-conversation-token"];

    const workspace = await prisma.workspace.findFirst({
      where: {
        slug: slug.trim(),
        isPublic: true,
      },
      select: { id: true },
    });

    if (!workspace) {
      return sendError(res, "Entreprise introuvable.", 404);
    }

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        workspaceId: workspace.id,
      },
      select: {
        id: true,
        customerName: true,
        customerEmail: true,
        status: true,
        channel: true,
        category: true,
        aiPaused: true,
        aiSupervisionState: true,
        assignedAgentId: true,
        publicTokenHash: true,
      },
    });

    if (!conversation) {
      return sendError(res, "Session de conversation introuvable.", 404);
    }

    // Strict fail-closed cryptographic token verification on read (blocks legacy null-token rows)
    if (!conversation.publicTokenHash || !verifyTokenHash(clientToken, conversation.publicTokenHash)) {
      return sendError(res, "Accès non autorisé à cette conversation.", 403);
    }

    const messages = await prisma.conversationMessage.findMany({
      where: {
        conversationId,
        isInternalNote: false, // Strict privacy: client never sees internal agent notes
      },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        senderType: true,
        senderName: true,
        content: true,
        createdAt: true,
      },
    });

    const buildPublicAttachmentUrl = (fileName) => {
      const base = `/api/public/companies/${encodeURIComponent(slug.trim())}/chat/${conversationId}/attachments/${encodeURIComponent(fileName)}`;
      return clientToken ? `${base}?token=${encodeURIComponent(clientToken)}` : base;
    };

    const hydratedMessages = messages.map((m) => {
      const parsed = parseMessageWithAttachments(m.content, buildPublicAttachmentUrl);
      let publicSenderName = m.senderName;
      let publicContent = parsed.content;

      if (m.senderType === "AGENT_REPLY") {
        publicSenderName = "Conseiller";
      } else if (m.senderType === "AI") {
        publicSenderName = "Assistant";
      } else if (m.senderType === "SYSTEM") {
        publicSenderName = "Système";
        if (/a rejoint la conversation/i.test(publicContent || "")) {
          publicContent = "Un conseiller a rejoint la conversation.";
        }
      }

      return {
        ...m,
        senderName: publicSenderName,
        content: publicContent,
        attachments: parsed.attachments,
        replyTo: parsed.replyTo || null,
      };
    });

    const typing = await getPublicConversationTyping(conversationId);
    const handoffStatus = computePublicHandoffStatus(conversation);

    // Fetch safe, customer-facing living ticket cards for tickets linked to this conversation (zero internal leak)
    const rawLinkedTickets = await prisma.ticket.findMany({
      where: {
        workspaceId: workspace.id,
        conversationId,
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        reference: true,
        title: true,
        status: true,
        handlingMode: true,
        customerEmail: true,
        assignedAgentId: true,
        resolutionSummary: true,
        autoCloseAt: true,
        agencyArrivedAt: true,
        publicTokenHash: true,
        metadata: true,
        createdAt: true,
        updatedAt: true,
        recommendedEstablishment: {
          select: { id: true, name: true, address: true, city: true, phone: true, openingHours: true },
        },
        selectedEstablishment: {
          select: { id: true, name: true, address: true, city: true, phone: true, openingHours: true },
        },
        assignments: {
          orderBy: { createdAt: "asc" },
          select: { id: true, newAgentId: true, createdAt: true },
          take: 5,
        },
        activities: {
          where: { isPublic: true },
          orderBy: { createdAt: "asc" },
          select: { id: true, type: true, content: true, createdAt: true },
          take: 25,
        },
      },
    });

    const linkedTickets = await Promise.all(
      rawLinkedTickets.map(async (t) => {
        const creds = await ensureTicketTrackingToken(t).catch(() => null);
        const meta =
          t.metadata && typeof t.metadata === "object" && !Array.isArray(t.metadata)
            ? t.metadata
            : {};
        const satisfaction =
          meta.satisfaction && Number(meta.satisfaction.score) >= 1
            ? {
                score: Number(meta.satisfaction.score),
                tags: Array.isArray(meta.satisfaction.tags) ? meta.satisfaction.tags : [],
                comment: meta.satisfaction.comment || null,
                submittedAt: meta.satisfaction.submittedAt || null,
              }
            : null;
        const activeEstablishment = t.selectedEstablishment || t.recommendedEstablishment || null;

        return {
          reference: t.reference,
          title: t.title,
          status: t.status,
          clientStatusLabel: CLIENT_STATUS_LABELS[t.status] || t.status,
          handlingMode: t.handlingMode || "REMOTE",
          trackingPath: creds?.trackingPath || null,
          qrPayload: `zalisk:ticket:${t.reference}`,
          hasCustomerEmail: Boolean(t.customerEmail),
          maskedCustomerEmail: t.customerEmail ? maskEmail(t.customerEmail) : null,
          resolutionSummary: t.resolutionSummary || null,
          autoCloseAt: t.autoCloseAt || null,
          activeEstablishment,
          progressionSteps: buildRealProgressionSteps(t),
          satisfaction,
          canConfirmOrContest: t.status === "RESOLVED",
          canRateSatisfaction: (t.status === "CLOSED" || t.status === "RESOLVED") && !satisfaction,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        };
      })
    );

    return sendSuccess(res, {
      conversation: {
        id: conversation.id,
        customerName: conversation.customerName,
        status: conversation.status,
        channel: conversation.channel,
        category: conversation.category,
        assignedAgent: conversation.assignedAgentId ? { displayName: "Conseiller" } : null,
      },
      messages: hydratedMessages,
      linkedTickets,
      typing,
      handoffStatus,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/public/companies/:slug/chat/:conversationId/attachments/:fileName
 */
export async function getPublicChatAttachment(req, res, next) {
  try {
    const { slug, conversationId, fileName } = req.params;
    const clientToken = req.headers["x-conversation-token"] || req.query.token;

    const workspace = await prisma.workspace.findFirst({
      where: {
        slug: slug.trim(),
        isPublic: true,
      },
      select: { id: true },
    });

    if (!workspace) {
      return sendError(res, "Entreprise introuvable.", 404);
    }

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        workspaceId: workspace.id,
      },
      select: {
        id: true,
        publicTokenHash: true,
      },
    });

    if (!conversation) {
      return sendError(res, "Session de conversation introuvable.", 404);
    }

    if (!conversation.publicTokenHash || !verifyTokenHash(clientToken, conversation.publicTokenHash)) {
      return sendError(res, "Accès non autorisé à cette pièce jointe.", 403);
    }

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
    next(error);
  }
}

/**
 * Helper: authorize a public customer access to their conversation via x-conversation-token
 */
async function authorizePublicConversation(slug, conversationId, clientToken) {
  const workspace = await prisma.workspace.findFirst({
    where: { slug: slug.trim(), isPublic: true },
    select: { id: true },
  });
  if (!workspace) {
    return { error: "Entreprise introuvable.", status: 404 };
  }

  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, workspaceId: workspace.id },
    select: {
      id: true,
      workspaceId: true,
      publicTokenHash: true,
      customerEmail: true,
      customerName: true,
      status: true,
      aiPaused: true,
      aiSupervisionState: true,
      assignedAgentId: true,
    },
  });
  if (!conversation) {
    return { error: "Session de conversation introuvable.", status: 404 };
  }

  if (!conversation.publicTokenHash || !verifyTokenHash(clientToken, conversation.publicTokenHash)) {
    return { error: "Accès non autorisé à cette conversation.", status: 403 };
  }

  return { workspace, conversation };
}

/**
 * POST /api/public/companies/:slug/chat/:conversationId/typing
 * Body: { isTyping: boolean }
 */
export async function postPublicChatTyping(req, res, next) {
  try {
    const { slug, conversationId } = req.params;
    const clientToken = req.headers["x-conversation-token"];
    const { isTyping } = req.body || {};

    const auth = await authorizePublicConversation(slug, conversationId, clientToken);
    if (auth.error) {
      return sendError(res, auth.error, auth.status);
    }

    const active = Boolean(isTyping);
    await setCustomerTyping({
      conversationId: auth.conversation.id,
      customerName: auth.conversation.customerName || "Client",
      isTyping: active,
    });

    publishPulseTypingEvent(auth.workspace.id, {
      conversationId: auth.conversation.id,
      actorType: "CUSTOMER",
      actorId: auth.conversation.id,
      actorName: auth.conversation.customerName || "Client",
      isTyping: active,
      assignedAgentId: auth.conversation.assignedAgentId || null,
    }).catch(() => {});

    return sendSuccess(res, { isTyping: active });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/public/companies/:slug/chat/:conversationId/stream?token=...
 */
export async function streamPublicChat(req, res, next) {
  try {
    const { slug, conversationId } = req.params;
    const clientToken = req.query?.token || req.headers["x-conversation-token"];

    const auth = await authorizePublicConversation(slug, conversationId, clientToken);
    if (auth.error) {
      return sendError(res, auth.error, auth.status);
    }

    const initialTyping = await getPublicConversationTyping(auth.conversation.id);
    const initialHandoffStatus = computePublicHandoffStatus(auth.conversation);
    await streamPublicChatEvents(req, res, {
      conversationId: auth.conversation.id,
      initialTyping,
      initialHandoffStatus,
    });
  } catch (error) {
    next(error);
  }
}

export async function getPublicPushVapidKey(req, res, next) {
  try {
    const publicKey = await getPublicVapidKey();
    return sendSuccess(res, { publicKey });
  } catch (error) {
    next(error);
  }
}

export async function subscribePublicPush(req, res, next) {
  try {
    const { slug, conversationId } = req.params;
    const clientToken = req.headers["x-conversation-token"];
    const { subscription } = req.body || {};

    const auth = await authorizePublicConversation(slug, conversationId, clientToken);
    if (auth.error) {
      return sendError(res, auth.error, auth.status);
    }

    await upsertPushSubscription({
      recipientType: "CUSTOMER",
      workspaceId: auth.workspace.id,
      conversationId: auth.conversation.id,
      subscription,
      userAgent: req.headers["user-agent"],
    });

    return sendSuccess(res, { subscribed: true }, "Alertes navigateur activées.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function unsubscribePublicPush(req, res, next) {
  try {
    const { slug, conversationId } = req.params;
    const clientToken = req.headers["x-conversation-token"];
    const { endpoint } = req.body || {};

    const auth = await authorizePublicConversation(slug, conversationId, clientToken);
    if (auth.error) {
      return sendError(res, auth.error, auth.status);
    }

    await removePushSubscription({
      recipientType: "CUSTOMER",
      workspaceId: auth.workspace.id,
      conversationId: auth.conversation.id,
      endpoint,
    });

    return sendSuccess(res, { subscribed: false }, "Alertes navigateur désactivées.");
  } catch (error) {
    next(error);
  }
}

export async function savePublicNotificationEmail(req, res, next) {
  try {
    const { slug, conversationId } = req.params;
    const clientToken = req.headers["x-conversation-token"];
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";

    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return sendError(res, "Veuillez saisir une adresse email valide.", 400);
    }

    const auth = await authorizePublicConversation(slug, conversationId, clientToken);
    if (auth.error) {
      return sendError(res, auth.error, auth.status);
    }

    await syncCustomerEmailToConversationAndTickets(auth.workspace.id, auth.conversation.id, rawEmail);

    invalidateWorkspaceDataCache(auth.workspace.id).catch(() => {});

    return sendSuccess(res, { emailSaved: true }, "Adresse email enregistrée. Vous recevrez les réponses et le suivi de vos dossiers par email.");
  } catch (error) {
    next(error);
  }
}
