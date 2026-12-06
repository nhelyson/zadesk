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
  streamPublicChatEvents,
  PULSE_EVENT_TYPES,
} from "../services/pulseEventService.js";
import {
  notifyConversationEvent,
  NOTIFICATION_TYPES,
} from "../services/notificationService.js";
import {
  setCustomerTyping,
  getPublicConversationTyping,
} from "../services/typingService.js";
import { dispatchAgentMessageAlertJob } from "../jobs/notificationJobs.js";
import { invalidateWorkspaceDataCache } from "../services/workspaceService.js";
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
export async function sendPublicChatMessage(req, res, next) {
  try {
    const { slug } = req.params;
    const { message, attachments, replyTo, conversationId, customerName, customerPhone, customerEmail } = req.body;
    const clientToken = req.headers["x-conversation-token"];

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
      },
    });

    if (!workspace) {
      return sendError(res, "Entreprise introuvable ou service SAV non disponible.", 404);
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

      const createdRes = await runWithWorkspaceAssignmentLock(workspace.id, null, async (tx) => {
        const created = await tx.conversation.create({
          data: {
            workspaceId: workspace.id,
            customerName: (customerName || "Visiteur Web").trim(),
            customerPhone: customerPhone?.trim() || null,
            customerEmail: customerEmail?.trim() || null,
            category: workspace.category || "Assistance SAV",
            channel: "PORTAL",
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
          source: "PUBLIC_PORTAL",
          newValue: { status: "ACTIVE", channel: "PORTAL" },
          details: {
            customerName: created.customerName,
            category: created.category,
            channel: "PORTAL",
          },
          triggerRelay: false,
        });

        const assignRes = await assignConversation({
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
        status: true,
        channel: true,
        category: true,
        publicTokenHash: true,
        assignedAgent: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            avatarUrl: true,
          },
        },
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
      return {
        ...m,
        content: parsed.content,
        attachments: parsed.attachments,
        replyTo: parsed.replyTo || null,
      };
    });

    const typing = await getPublicConversationTyping(conversationId);

    return sendSuccess(res, {
      conversation: {
        id: conversation.id,
        customerName: conversation.customerName,
        status: conversation.status,
        channel: conversation.channel,
        category: conversation.category,
        assignedAgent: conversation.assignedAgent,
      },
      messages: hydratedMessages,
      typing,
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
    await streamPublicChatEvents(req, res, {
      conversationId: auth.conversation.id,
      initialTyping,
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

    await prisma.conversation.update({
      where: { id: auth.conversation.id },
      data: { customerEmail: rawEmail },
    });

    invalidateWorkspaceDataCache(auth.workspace.id).catch(() => {});

    return sendSuccess(res, { emailSaved: true }, "Vous serez averti par email dès qu'un conseiller répondra.");
  } catch (error) {
    next(error);
  }
}
