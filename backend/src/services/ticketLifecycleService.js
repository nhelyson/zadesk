import crypto from "crypto";
import path from "path";
import fs from "fs/promises";
import { prisma } from "../lib/prisma.js";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { ROLES } from "../security/permissions.js";
import {
  AUDIT_ACTIONS,
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
} from "./activityAuditService.js";
import {
  NOTIFICATION_TYPES,
  notifyTicketStakeholders,
} from "./notificationService.js";
import {
  PULSE_EVENT_TYPES,
  publishPulseEvent,
  publishPulseTicketEvent,
  publishPublicChatEvent,
} from "./pulseEventService.js";
import { invalidateWorkspaceDataCache } from "./workspaceService.js";
import { dispatchTicketCustomerEmailJob } from "../jobs/notificationJobs.js";
import {
  savePublicChatAttachments,
  resolveChatAttachmentFile,
  parseMessageWithAttachments,
} from "../utils/chatAttachments.js";
import { generateQrPngBuffer } from "../utils/qrPng.js";
import { maskEmail } from "./zavuService.js";

export const HANDLING_MODES = {
  REMOTE: "REMOTE",
  IN_AGENCY: "IN_AGENCY",
  HYBRID: "HYBRID",
};

export const CLIENT_STATUS_LABELS = {
  PENDING_ASSIGNMENT: "En attente de prise en charge",
  OPEN: "Pris en charge",
  IN_PROGRESS: "En cours de traitement",
  WAITING_CUSTOMER: "Informations complémentaires nécessaires",
  RESOLVED: "Problème résolu",
  CLOSED: "Dossier clôturé",
};

export const DEFAULT_TICKET_CONFIG = {
  autoCloseDelayHours: 72,
  autoCloseReminderHoursBefore: 12,
  allowCustomerAgencySelection: true,
};

function getTokenEncryptionKey() {
  const secret =
    env.JWT_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.DATABASE_URL ||
    "zalisk-ticket-tracking-default-key";
  return crypto.createHash("sha256").update(String(secret)).digest();
}

export function hashTrackingToken(rawToken) {
  if (!rawToken || typeof rawToken !== "string") return null;
  return crypto.createHash("sha256").update(rawToken.trim()).digest("hex");
}

export function verifyTrackingToken(rawToken, storedHash) {
  if (!rawToken || !storedHash || typeof rawToken !== "string" || typeof storedHash !== "string") {
    return false;
  }
  const computed = hashTrackingToken(rawToken);
  if (!computed || computed.length !== storedHash.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(computed, "hex"), Buffer.from(storedHash, "hex"));
  } catch {
    return false;
  }
}

function encryptTrackingToken(rawToken) {
  const key = getTokenEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}.${tag.toString("hex")}.${encrypted.toString("hex")}`;
}

export function decryptTrackingToken(encoded) {
  if (!encoded || typeof encoded !== "string") return null;
  try {
    const parts = encoded.split(".");
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    const key = getTokenEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function generateTicketTrackingCredentials() {
  const rawToken = crypto.randomBytes(24).toString("hex");
  return {
    rawToken,
    publicTokenHash: hashTrackingToken(rawToken),
    encryptedTrackingToken: encryptTrackingToken(rawToken),
  };
}

export function buildPublicTrackingPath(reference, rawToken) {
  if (!reference || !rawToken) return null;
  return `/suivi/${encodeURIComponent(reference)}?t=${encodeURIComponent(rawToken)}`;
}

export function extractTicketTrackingPath(ticket) {
  if (!ticket?.reference) return null;
  const encoded = ticket?.metadata?.encryptedTrackingToken;
  const rawToken = decryptTrackingToken(encoded);
  if (!rawToken) return null;
  return buildPublicTrackingPath(ticket.reference, rawToken);
}

/**
 * Ensures any legacy ticket created before publicTokenHash existed receives a cryptographic tracking token.
 */
export async function ensureTicketTrackingToken(ticket) {
  if (!ticket?.id) return null;
  const existingPath = extractTicketTrackingPath(ticket);
  if (ticket.publicTokenHash && existingPath) {
    return {
      trackingPath: existingPath,
      qrPayload: `zalisk:ticket:${ticket.reference}`,
    };
  }
  const creds = generateTicketTrackingCredentials();
  const prevMeta = ticket.metadata && typeof ticket.metadata === "object" ? ticket.metadata : {};
  await prisma.ticket.update({
    where: { id: ticket.id },
    data: {
      publicTokenHash: creds.publicTokenHash,
      metadata: {
        ...prevMeta,
        encryptedTrackingToken: creds.encryptedTrackingToken,
      },
    },
  });
  return {
    trackingPath: buildPublicTrackingPath(ticket.reference, creds.rawToken),
    qrPayload: `zalisk:ticket:${ticket.reference}`,
  };
}

/**
 * Parses a raw ticket reference, QR payload ("zalisk:ticket:ZDK-..."), or tracking URL (".../suivi/ZDK-...?t=...").
 * Note: QR payload ONLY identifies the reference — authentication & workspace authorization are strictly enforced server-side.
 */
export function parseQrOrReference(rawInput) {
  if (!rawInput || typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Format: zalisk:ticket:ZDK-1234
  const qrMatch = trimmed.match(/^zalisk:ticket:([A-Za-z0-9_-]{3,40})$/i);
  if (qrMatch) return qrMatch[1].toUpperCase();

  // Format: URL containing /suivi/ZDK-1234
  const urlMatch = trimmed.match(/\/suivi\/([A-Za-z0-9_-]{3,40})(?:[/?#]|$)/i);
  if (urlMatch) return decodeURIComponent(urlMatch[1]).toUpperCase();

  // Raw reference (optional leading #)
  const clean = trimmed.replace(/^#/, "").trim();
  if (/^[A-Za-z0-9_-]{3,40}$/.test(clean)) {
    return clean.toUpperCase();
  }
  return null;
}

export function normalizeTicketConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const delayHours = Number(src.autoCloseDelayHours);
  const reminderHours = Number(src.autoCloseReminderHoursBefore);

  return {
    autoCloseDelayHours:
      Number.isFinite(delayHours) && delayHours >= 1 && delayHours <= 720
        ? Math.round(delayHours)
        : DEFAULT_TICKET_CONFIG.autoCloseDelayHours,
    autoCloseReminderHoursBefore:
      Number.isFinite(reminderHours) && reminderHours >= 0 && reminderHours <= 168
        ? Math.round(reminderHours)
        : DEFAULT_TICKET_CONFIG.autoCloseReminderHoursBefore,
    allowCustomerAgencySelection:
      typeof src.allowCustomerAgencySelection === "boolean"
        ? src.allowCustomerAgencySelection
        : DEFAULT_TICKET_CONFIG.allowCustomerAgencySelection,
  };
}

export async function getWorkspaceTicketConfig(workspaceId) {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, ticketConfig: true },
  });
  if (!ws) {
    const err = new Error("Espace de travail introuvable.");
    err.status = 404;
    throw err;
  }
  return normalizeTicketConfig(ws.ticketConfig);
}

export async function updateWorkspaceTicketConfig(workspaceId, userId, userRole, patch = {}) {
  if (![ROLES.OWNER, ROLES.ADMIN].includes(userRole)) {
    const err = new Error("Seuls les propriétaires et administrateurs peuvent configurer la clôture automatique.");
    err.status = 403;
    throw err;
  }
  const current = await getWorkspaceTicketConfig(workspaceId);
  const next = normalizeTicketConfig({ ...current, ...patch });

  if (next.autoCloseReminderHoursBefore >= next.autoCloseDelayHours) {
    next.autoCloseReminderHoursBefore = Math.max(0, Math.floor(next.autoCloseDelayHours / 2));
  }

  await prisma.$transaction(async (tx) => {
    await tx.workspace.update({
      where: { id: workspaceId },
      data: { ticketConfig: next },
    });
    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_CONFIG_UPDATED,
      entityType: "WORKSPACE",
      entityId: workspaceId,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: current,
      newValue: next,
      triggerRelay: false,
    });
  });

  triggerAuditRelayAsync(workspaceId);
  return next;
}

// ============================================================================
// 1. PUBLIC PASSWORDLESS CUSTOMER TRACKING SPACE (TOKEN-GATED, ZERO INTERNAL LEAKS)
// ============================================================================

async function resolveAuthorizedPublicTicket(reference, token) {
  const ref = parseQrOrReference(reference);
  if (!ref) {
    const err = new Error("Référence de ticket invalide.");
    err.status = 400;
    throw err;
  }
  if (!token || typeof token !== "string" || token.trim().length < 16) {
    const err = new Error("Accès sécurisé requis pour consulter ce dossier.");
    err.status = 403;
    throw err;
  }

  const candidates = await prisma.ticket.findMany({
    where: {
      reference: { equals: ref, mode: "insensitive" },
    },
    include: {
      workspace: {
        select: {
          id: true,
          name: true,
          slug: true,
          logoUrl: true,
          supportPhone: true,
          supportEmail: true,
          supportWhatsApp: true,
          address: true,
          city: true,
          country: true,
          openingHours: true,
          ticketConfig: true,
          establishments: {
            where: { isActive: true, isPublic: true },
            orderBy: [{ isMain: "desc" }, { name: "asc" }],
            select: {
              id: true,
              name: true,
              type: true,
              address: true,
              city: true,
              country: true,
              addressDetails: true,
              phone: true,
              whatsapp: true,
              openingHours: true,
              practicalInfo: true,
              services: true,
              isMain: true,
            },
          },
        },
      },
      recommendedEstablishment: {
        select: {
          id: true,
          name: true,
          type: true,
          address: true,
          city: true,
          country: true,
          addressDetails: true,
          phone: true,
          whatsapp: true,
          openingHours: true,
          practicalInfo: true,
        },
      },
      selectedEstablishment: {
        select: {
          id: true,
          name: true,
          type: true,
          address: true,
          city: true,
          country: true,
          addressDetails: true,
          phone: true,
          whatsapp: true,
          openingHours: true,
          practicalInfo: true,
        },
      },
      agencyEstablishment: {
        select: {
          id: true,
          name: true,
          address: true,
          city: true,
          phone: true,
        },
      },
      assignments: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          newAgentId: true,
          createdAt: true,
        },
        take: 10,
      },
      activities: {
        where: { isPublic: true },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          type: true,
          content: true,
          attachments: true,
          createdAt: true,
        },
      },
    },
  });

  if (!candidates || candidates.length === 0) {
    const err = new Error("Dossier introuvable.");
    err.status = 404;
    throw err;
  }

  const matched = candidates.find(
    (t) => t.publicTokenHash && verifyTrackingToken(token, t.publicTokenHash)
  );
  if (!matched) {
    const err = new Error("Lien de suivi invalide ou non autorisé.");
    err.status = 403;
    throw err;
  }

  return matched;
}

export function buildRealProgressionSteps(ticket) {
  const activities = Array.isArray(ticket.activities) ? ticket.activities : [];
  const assignments = Array.isArray(ticket.assignments) ? ticket.assignments : [];

  const firstAssignedAt =
    assignments.find((a) => Boolean(a.newAgentId))?.createdAt ||
    (ticket.assignedAgentId ? ticket.createdAt : null);
  const inProgressAct = activities.find(
    (a) => a.type === "STATUS_CHANGE" && /en cours|in_progress/i.test(a.content || "")
  );
  const waitingAct = activities.find(
    (a) => a.type === "STATUS_CHANGE" && /attente|waiting_customer/i.test(a.content || "")
  );

  const isStarted =
    ["IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"].includes(ticket.status) ||
    Boolean(inProgressAct);
  const isResolvedOrClosed = ["RESOLVED", "CLOSED"].includes(ticket.status);
  const isClosed = ticket.status === "CLOSED";
  const needsAgency =
    ticket.handlingMode === HANDLING_MODES.IN_AGENCY ||
    ticket.handlingMode === HANDLING_MODES.HYBRID ||
    Boolean(ticket.agencyArrivedAt) ||
    Boolean(ticket.selectedEstablishment) ||
    Boolean(ticket.recommendedEstablishment);

  const steps = [
    {
      key: "CREATED",
      label: "Demande enregistrée",
      state: "completed",
      at: ticket.createdAt,
    },
    {
      key: "ASSIGNED",
      label: "Dossier pris en charge",
      state:
        firstAssignedAt || ticket.status !== "PENDING_ASSIGNMENT"
          ? "completed"
          : "current",
      at: firstAssignedAt || null,
    },
    {
      key: "IN_PROGRESS",
      label: "Traitement commencé",
      state: isStarted
        ? ticket.status === "IN_PROGRESS" && !ticket.agencyArrivedAt
          ? "current"
          : "completed"
        : firstAssignedAt && ticket.status === "OPEN"
        ? "current"
        : "upcoming",
      at: inProgressAct?.createdAt || (isStarted ? ticket.updatedAt : null),
    },
  ];

  if (ticket.status === "WAITING_CUSTOMER" || waitingAct) {
    steps.push({
      key: "WAITING_CUSTOMER",
      label: "Informations complémentaires",
      state: ticket.status === "WAITING_CUSTOMER" ? "current" : "completed",
      at: waitingAct?.createdAt || (ticket.status === "WAITING_CUSTOMER" ? ticket.updatedAt : null),
    });
  }

  if (needsAgency) {
    steps.push({
      key: "AGENCY_VISIT",
      label: ticket.agencyArrivedAt ? "Arrivée en agence enregistrée" : "Passage en agence",
      state: ticket.agencyArrivedAt
        ? isResolvedOrClosed
          ? "completed"
          : "current"
        : isResolvedOrClosed
        ? "completed"
        : "upcoming",
      at: ticket.agencyArrivedAt || null,
    });
  }

  steps.push({
    key: "RESOLVED",
    label: "Problème résolu",
    state: isClosed ? "completed" : ticket.status === "RESOLVED" ? "current" : "upcoming",
    at: ticket.resolvedAt || null,
  });

  steps.push({
    key: "CLOSED",
    label: "Dossier clôturé",
    state: isClosed ? "completed" : "upcoming",
    at: ticket.closedAt || null,
  });

  return steps;
}

function formatPublicTicketProjection(ticket, rawToken, linkedConversationMessages = []) {
  const cfg = normalizeTicketConfig(ticket.workspace?.ticketConfig);
  const activeEstablishment =
    ticket.selectedEstablishment || ticket.recommendedEstablishment || null;

  const mapAttachments = (atts) => {
    if (!Array.isArray(atts)) return [];
    return atts.map((a) => ({
      id: a.id || a.fileName,
      name: a.name || a.fileName,
      fileName: a.fileName,
      size: a.size || 0,
      type: a.type || "application/octet-stream",
      isImage: Boolean(a.isImage),
      url: a.fileName
        ? `/api/public/tickets/${encodeURIComponent(ticket.reference)}/attachments/${encodeURIComponent(
            a.fileName
          )}?t=${encodeURIComponent(rawToken)}`
        : null,
    }));
  };

  const meta = ticket.metadata && typeof ticket.metadata === "object" ? ticket.metadata : {};
  const portalLinkedConvMsgIds = new Set(
    Object.values(meta.portalMessageLinks || {}).filter((v) => typeof v === "string")
  );
  const attachedConvMsgIds = new Set(
    Array.isArray(meta.attachedMessageIds) ? meta.attachedMessageIds : []
  );

  // Build unified communication thread: portal replies/public company notes + origin conversation public messages (zero duplicates, zero internal notes)
  const unifiedMessages = [];
  const companyName = ticket.workspace?.name || "Service Client";

  for (const act of ticket.activities || []) {
    if (
      act.type === "CUSTOMER_REPLY" ||
      act.type === "PUBLIC_MESSAGE" ||
      act.type === "NOTE" ||
      act.type === "CONVERSATION_LINKED_INFO"
    ) {
      const isCustomer = act.type === "CUSTOMER_REPLY" || act.type === "CONVERSATION_LINKED_INFO";
      unifiedMessages.push({
        id: `act-${act.id}`,
        source: "PORTAL",
        senderType: isCustomer ? "CUSTOMER" : "COMPANY",
        senderLabel: isCustomer ? "Vous" : companyName,
        content: act.content,
        attachments: mapAttachments(act.attachments),
        createdAt: act.createdAt,
      });
    }
  }

  for (const msg of linkedConversationMessages || []) {
    if (portalLinkedConvMsgIds.has(msg.id) || attachedConvMsgIds.has(msg.id)) {
      continue; // Already represented in portal activities — prevent duplicate display
    }
    const parsed = parseMessageWithAttachments(msg.content || "", null);
    const cleanText = String(parsed.content || "").trim();
    if (!cleanText && (!parsed.attachments || parsed.attachments.length === 0)) continue;

    const isCustomer = msg.senderType === "CUSTOMER";
    const isAi = msg.senderType === "AI";
    unifiedMessages.push({
      id: `conv-${msg.id}`,
      source: "CONVERSATION",
      senderType: isCustomer ? "CUSTOMER" : isAi ? "ASSISTANT" : "COMPANY",
      senderLabel: isCustomer ? "Vous" : isAi ? "Assistant" : "Conseiller",
      content: cleanText,
      attachments: (parsed.attachments || []).map((a) => ({
        id: a.id || a.fileName,
        name: a.name || a.fileName,
        fileName: a.fileName,
        size: a.size || 0,
        type: a.type || "application/octet-stream",
        isImage: Boolean(a.isImage),
        url: null, // Conversation-scoped attachments stay protected by conversation session token
      })),
      createdAt: msg.createdAt,
    });
  }

  unifiedMessages.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  // Consolidate all downloadable public ticket documents
  const documents = [];
  for (const act of ticket.activities || []) {
    for (const att of mapAttachments(act.attachments)) {
      documents.push({
        ...att,
        uploadedAt: act.createdAt,
        uploadedBy: act.type === "CUSTOMER_REPLY" ? "Vous" : companyName,
      });
    }
  }

  // Latest company request when status is WAITING_CUSTOMER
  let pendingInfoRequest = null;
  if (ticket.status === "WAITING_CUSTOMER") {
    const companyMsgs = [...unifiedMessages]
      .reverse()
      .find((m) => m.senderType === "COMPANY" || m.senderType === "ASSISTANT");
    if (companyMsgs) {
      pendingInfoRequest = {
        content: companyMsgs.content,
        requestedAt: companyMsgs.createdAt,
      };
    }
  }

  let nextStepHint = "Votre dossier est en cours de traitement par notre équipe.";
  let primaryActionType = "WAIT";
  if (ticket.status === "PENDING_ASSIGNMENT") {
    nextStepHint = "Votre dossier est enregistré et en attente de prise en charge par un conseiller.";
    primaryActionType = "WAIT";
  } else if (ticket.status === "WAITING_CUSTOMER") {
    nextStepHint = "Nous avons besoin d'une information complémentaire pour poursuivre le traitement.";
    primaryActionType = "PROVIDE_INFO";
  } else if (ticket.status === "RESOLVED") {
    nextStepHint =
      "Votre dossier est déclaré résolu : confirmez la résolution ou signalez si le problème persiste.";
    primaryActionType = "CONFIRM_OR_CONTEST";
  } else if (ticket.status === "CLOSED") {
    nextStepHint = "Ce dossier est définitivement clôturé.";
    primaryActionType = "CLOSED";
  } else if (
    (ticket.handlingMode === HANDLING_MODES.IN_AGENCY ||
      ticket.handlingMode === HANDLING_MODES.HYBRID) &&
    !ticket.agencyArrivedAt
  ) {
    nextStepHint = activeEstablishment
      ? `Présentez votre référence ou votre QR code à l'accueil de l'agence « ${activeEstablishment.name} ».`
      : "Choisissez une agence autorisée pour votre prise en charge sur place.";
    primaryActionType = activeEstablishment ? "VISIT_AGENCY" : "CHOOSE_AGENCY";
  } else if (ticket.agencyArrivedAt) {
    nextStepHint = "Votre arrivée en agence est enregistrée. Un conseiller poursuit le traitement de votre dossier.";
    primaryActionType = "WAIT";
  }

  return {
    reference: ticket.reference,
    title: ticket.title,
    description: ticket.description,
    category: ticket.category || "Général",
    status: ticket.status,
    clientStatusLabel: CLIENT_STATUS_LABELS[ticket.status] || ticket.status,
    handlingMode: ticket.handlingMode || HANDLING_MODES.REMOTE,
    hasLinkedConversation: Boolean(ticket.conversationId),
    hasCustomerEmail: Boolean(ticket.customerEmail),
    maskedCustomerEmail: ticket.customerEmail ? maskEmail(ticket.customerEmail) : null,
    customerName: ticket.customerName,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    resolvedAt: ticket.resolvedAt,
    closedAt: ticket.closedAt,
    resolutionSummary: ticket.resolutionSummary || null,
    resolutionConfirmedAt: ticket.resolutionConfirmedAt || null,
    autoCloseAt: ticket.autoCloseAt || null,
    reopenCount: Number(ticket.reopenCount || 0),
    agencyArrivedAt: ticket.agencyArrivedAt || null,
    agencyEstablishment: ticket.agencyEstablishment || null,
    recommendedEstablishment: ticket.recommendedEstablishment || null,
    selectedEstablishment: ticket.selectedEstablishment || null,
    activeEstablishment,
    availableEstablishments: cfg.allowCustomerAgencySelection
      ? ticket.workspace?.establishments || []
      : [],
    allowCustomerAgencySelection: cfg.allowCustomerAgencySelection,
    nextStepHint,
    primaryActionType,
    pendingInfoRequest,
    progressionSteps: buildRealProgressionSteps(ticket),
    documents,
    messages: unifiedMessages,
    qrPayload: `zalisk:ticket:${ticket.reference}`,
    canReply: ticket.status !== "CLOSED",
    canConfirmOrContest: ticket.status === "RESOLVED",
    satisfaction:
      meta.satisfaction && typeof meta.satisfaction === "object" && Number(meta.satisfaction.score) >= 1
        ? {
            score: Number(meta.satisfaction.score),
            tags: Array.isArray(meta.satisfaction.tags) ? meta.satisfaction.tags : [],
            comment: meta.satisfaction.comment || null,
            submittedAt: meta.satisfaction.submittedAt || null,
          }
        : null,
    canRateSatisfaction:
      (ticket.status === "CLOSED" || ticket.status === "RESOLVED") &&
      !(meta.satisfaction && Number(meta.satisfaction.score) >= 1),
    company: ticket.workspace
      ? {
          name: ticket.workspace.name,
          slug: ticket.workspace.slug,
          logoUrl: ticket.workspace.logoUrl,
          supportPhone: ticket.workspace.supportPhone,
          supportEmail: ticket.workspace.supportEmail,
          supportWhatsApp: ticket.workspace.supportWhatsApp,
          address: ticket.workspace.address,
          city: ticket.workspace.city,
          country: ticket.workspace.country,
          openingHours: ticket.workspace.openingHours,
        }
      : null,
    timeline: (ticket.activities || []).map((a) => ({
      id: a.id,
      type: a.type,
      content: a.content,
      attachments: mapAttachments(a.attachments),
      createdAt: a.createdAt,
    })),
  };
}

export async function getPublicTicketTracking(reference, token) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  let linkedConversationMessages = [];
  if (ticket.conversationId) {
    linkedConversationMessages = await prisma.conversationMessage.findMany({
      where: {
        conversationId: ticket.conversationId,
        isInternalNote: false,
        senderType: { in: ["CUSTOMER", "AGENT_REPLY", "AI"] },
      },
      orderBy: { createdAt: "asc" },
      take: 60,
      select: {
        id: true,
        senderType: true,
        content: true,
        createdAt: true,
      },
    });
  }
  return formatPublicTicketProjection(ticket, token, linkedConversationMessages);
}

export async function postPublicTicketReply(reference, token, { content = "", attachments = [] } = {}) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  if (ticket.status === "CLOSED") {
    const err = new Error("Ce dossier est clôturé et n'accepte plus de nouveaux messages.");
    err.status = 400;
    throw err;
  }

  const trimmed = String(content || "").trim();
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  if (!trimmed && !hasAttachments) {
    const err = new Error("Veuillez saisir un message ou joindre au moins un document.");
    err.status = 400;
    throw err;
  }

  let savedAttachments = [];
  if (hasAttachments) {
    savedAttachments = await savePublicChatAttachments(
      `ticket-${ticket.workspaceId}-${ticket.id}`,
      attachments
    );
  }

  const nextStatus =
    ticket.status === "WAITING_CUSTOMER"
      ? ticket.assignedAgentId
        ? "IN_PROGRESS"
        : "PENDING_ASSIGNMENT"
      : ticket.status;

  const updated = await prisma.$transaction(async (tx) => {
    const activity = await tx.ticketActivity.create({
      data: {
        ticketId: ticket.id,
        authorId: null,
        type: "CUSTOMER_REPLY",
        content: trimmed || `Pièce(s) jointe(s) transmise(s) (${savedAttachments.length})`,
        isPublic: true,
        attachments: savedAttachments.length > 0 ? savedAttachments : undefined,
      },
    });

    let mirroredConvMessage = null;
    const prevMeta =
      ticket.metadata && typeof ticket.metadata === "object" ? { ...ticket.metadata } : {};
    const portalMessageLinks =
      prevMeta.portalMessageLinks && typeof prevMeta.portalMessageLinks === "object"
        ? { ...prevMeta.portalMessageLinks }
        : {};

    // Link portal message to origin conversation (unified communication thread, zero duplicate in portal)
    if (ticket.conversationId) {
      const attNotice =
        savedAttachments.length > 0
          ? `\n[Pièce(s) jointe(s) sur le dossier ${ticket.reference} : ${savedAttachments
              .map((a) => a.name || a.fileName)
              .join(", ")}]`
          : "";
      const convText = `[Suivi ${ticket.reference}] ${trimmed || "Nouveau document transmis"}${attNotice}`;
      mirroredConvMessage = await tx.conversationMessage.create({
        data: {
          conversationId: ticket.conversationId,
          senderType: "CUSTOMER",
          senderName: ticket.customerName,
          content: convText,
          isInternalNote: false,
        },
      });
      portalMessageLinks[activity.id] = mirroredConvMessage.id;

      await tx.conversation.updateMany({
        where: { id: ticket.conversationId, workspaceId: ticket.workspaceId },
        data: { updatedAt: new Date() },
      });
    }

    const saved = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        status: nextStatus,
        metadata: {
          ...prevMeta,
          portalMessageLinks,
        },
        updatedAt: new Date(),
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId: ticket.workspaceId,
      userId: null,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_CUSTOMER_REPLIED,
      entityType: "TICKET",
      entityId: ticket.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "PUBLIC_PORTAL",
      details: {
        reference: ticket.reference,
        attachmentsCount: savedAttachments.length,
        linkedConversationMessageId: mirroredConvMessage?.id || null,
        statusChanged: nextStatus !== ticket.status ? { from: ticket.status, to: nextStatus } : null,
      },
      triggerRelay: false,
    });

    return { saved, activity, mirroredConvMessage };
  });

  if (updated.mirroredConvMessage && ticket.conversationId) {
    publishPulseEvent(ticket.workspaceId, {
      type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
      conversationId: ticket.conversationId,
      messageId: updated.mirroredConvMessage.id,
      senderType: "CUSTOMER",
      senderName: ticket.customerName,
      contentPreview: (trimmed || `${savedAttachments.length} pièce(s) jointe(s)`).slice(0, 100),
      isInternalNote: false,
      customerName: ticket.customerName,
      isClientMessage: true,
      assignedAgentId: updated.saved.assignedAgentId,
    }).catch(() => {});

    publishPublicChatEvent(ticket.conversationId, {
      type: "MESSAGE_CREATED",
      conversationId: ticket.conversationId,
      messageId: updated.mirroredConvMessage.id,
      senderType: "CUSTOMER",
      senderName: ticket.customerName,
      content: updated.mirroredConvMessage.content,
      createdAt: updated.mirroredConvMessage.createdAt,
    }).catch(() => {});
  }

  triggerAuditRelayAsync(ticket.workspaceId);
  invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

  notifyTicketStakeholders(ticket.workspaceId, {
    eventType: NOTIFICATION_TYPES.TICKET_CUSTOMER_REPLY,
    ticket: updated.saved,
    reason: trimmed ? trimmed.slice(0, 120) : `${savedAttachments.length} document(s) ajouté(s) par le client.`,
    includeAssignedAgent: true,
    includeSupervisors: !updated.saved.assignedAgentId,
  }).catch(() => {});

  publishPulseTicketEvent(ticket.workspaceId, {
    type:
      nextStatus !== ticket.status
        ? PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED
        : PULSE_EVENT_TYPES.TICKET_UPDATED,
    ticketId: updated.saved.id,
    reference: updated.saved.reference,
    title: updated.saved.title,
    status: updated.saved.status,
    priority: updated.saved.priority,
    customerName: updated.saved.customerName,
    assignedAgentId: updated.saved.assignedAgentId,
    conversationId: updated.saved.conversationId,
    updatedAt: updated.saved.updatedAt.toISOString(),
  }).catch(() => {});

  return getPublicTicketTracking(reference, token);
}

export async function selectPublicTicketAgency(reference, token, { establishmentId }) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  if (ticket.status === "CLOSED") {
    const err = new Error("Impossible de modifier l'agence sur un dossier clôturé.");
    err.status = 400;
    throw err;
  }

  const cfg = normalizeTicketConfig(ticket.workspace?.ticketConfig);
  if (!cfg.allowCustomerAgencySelection) {
    const err = new Error("La sélection d'agence par le client n'est pas autorisée pour cette entreprise.");
    err.status = 403;
    throw err;
  }

  if (!establishmentId) {
    const err = new Error("Veuillez sélectionner une agence.");
    err.status = 400;
    throw err;
  }

  // Strict multi-tenant & authorization check: agency MUST belong to the SAME workspace and be active + public
  const est = await prisma.establishment.findFirst({
    where: {
      id: establishmentId,
      workspaceId: ticket.workspaceId,
      isActive: true,
      isPublic: true,
    },
    select: { id: true, name: true, city: true, address: true },
  });

  if (!est) {
    const err = new Error("Agence introuvable ou non autorisée pour ce dossier.");
    err.status = 404;
    throw err;
  }

  const nextHandlingMode =
    ticket.handlingMode === HANDLING_MODES.REMOTE ? HANDLING_MODES.HYBRID : ticket.handlingMode;

  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        selectedEstablishmentId: est.id,
        handlingMode: nextHandlingMode,
      },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId: ticket.id,
        authorId: null,
        type: "AGENCY_SELECTED",
        content: `Agence choisie par le client : ${est.name} (${est.city}).`,
        isPublic: true,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId: ticket.workspaceId,
      userId: null,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_AGENCY_SELECTED,
      entityType: "TICKET",
      entityId: ticket.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "PUBLIC_PORTAL",
      newValue: { selectedEstablishmentId: est.id, handlingMode: nextHandlingMode },
      details: { reference: ticket.reference, establishmentName: est.name },
      triggerRelay: false,
    });

    return saved;
  });

  triggerAuditRelayAsync(ticket.workspaceId);
  invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

  notifyTicketStakeholders(ticket.workspaceId, {
    eventType: NOTIFICATION_TYPES.TICKET_AGENCY_VISIT_SCHEDULED,
    ticket: updated,
    reason: `Le client a choisi l'agence « ${est.name} » pour la suite du dossier ${ticket.reference}.`,
    includeAssignedAgent: true,
    includeSupervisors: true,
  }).catch(() => {});

  publishPulseTicketEvent(ticket.workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_UPDATED,
    ticketId: updated.id,
    reference: updated.reference,
    title: updated.title,
    status: updated.status,
    priority: updated.priority,
    customerName: updated.customerName,
    assignedAgentId: updated.assignedAgentId,
    conversationId: updated.conversationId,
    updatedAt: updated.updatedAt.toISOString(),
  }).catch(() => {});

  if (updated.conversationId) {
    publishPublicChatEvent(updated.conversationId, {
      type: "TICKET_LINKED",
      conversationId: updated.conversationId,
      reference: updated.reference,
      title: updated.title,
      status: updated.status,
    }).catch(() => {});
  }

  return getPublicTicketTracking(reference, token);
}

export async function confirmPublicTicketResolution(reference, token, { feedback = "" } = {}) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  if (ticket.status !== "RESOLVED") {
    const err = new Error("Seul un dossier en statut résolu peut être confirmé par le client.");
    err.status = 400;
    throw err;
  }

  const now = new Date();
  const noteText = String(feedback || "").trim();

  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        status: "CLOSED",
        resolutionConfirmedAt: now,
        closedAt: now,
        autoCloseAt: null,
      },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId: ticket.id,
        authorId: null,
        type: "RESOLUTION_CONFIRMED",
        content: noteText
          ? `Résolution confirmée par le client : ${noteText}`
          : "Le client a confirmé que le problème est résolu. Dossier clôturé.",
        isPublic: true,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId: ticket.workspaceId,
      userId: null,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_RESOLUTION_CONFIRMED,
      entityType: "TICKET",
      entityId: ticket.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "PUBLIC_PORTAL",
      previousValue: { status: "RESOLVED" },
      newValue: { status: "CLOSED", resolutionConfirmedAt: now.toISOString() },
      details: { reference: ticket.reference },
      triggerRelay: false,
    });

    return saved;
  });

  triggerAuditRelayAsync(ticket.workspaceId);
  invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

  notifyTicketStakeholders(ticket.workspaceId, {
    eventType: NOTIFICATION_TYPES.TICKET_RESOLVED,
    ticket: updated,
    reason: `Le client a confirmé la résolution du dossier ${ticket.reference}.`,
    includeAssignedAgent: true,
    includeSupervisors: false,
  }).catch(() => {});

  publishPulseTicketEvent(ticket.workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED,
    ticketId: updated.id,
    reference: updated.reference,
    title: updated.title,
    status: "CLOSED",
    priority: updated.priority,
    customerName: updated.customerName,
    assignedAgentId: updated.assignedAgentId,
    conversationId: updated.conversationId,
    closedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }).catch(() => {});

  return getPublicTicketTracking(reference, token);
}

export async function contestPublicTicketResolution(reference, token, { reason = "" } = {}) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  if (ticket.status !== "RESOLVED") {
    const err = new Error("Seule une résolution proposée (statut résolu) peut être contestée.");
    err.status = 400;
    throw err;
  }

  const trimmedReason = String(reason || "").trim();
  if (!trimmedReason || trimmedReason.length < 3) {
    const err = new Error("Veuillez préciser pourquoi le problème persiste afin de rouvrir le dossier.");
    err.status = 400;
    throw err;
  }

  const reopenedStatus = ticket.assignedAgentId ? "OPEN" : "PENDING_ASSIGNMENT";
  const now = new Date();

  const updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        status: reopenedStatus,
        resolvedAt: null,
        closedAt: null,
        resolutionConfirmedAt: null,
        autoCloseAt: null,
        autoCloseNotifiedAt: null,
        reopenCount: { increment: 1 },
      },
    });

    await tx.ticketActivity.create({
      data: {
        ticketId: ticket.id,
        authorId: null,
        type: "RESOLUTION_CONTESTED",
        content: `Résolution contestée par le client — dossier rouvert : ${trimmedReason}`,
        isPublic: true,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId: ticket.workspaceId,
      userId: null,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_REOPENED,
      entityType: "TICKET",
      entityId: ticket.id,
      severity: "WARNING",
      retentionClass: "OPERATIONAL",
      source: "PUBLIC_PORTAL",
      previousValue: { status: "RESOLVED" },
      newValue: { status: reopenedStatus, reopenCount: saved.reopenCount },
      details: { reference: ticket.reference, reason: trimmedReason },
      triggerRelay: false,
    });

    return saved;
  });

  triggerAuditRelayAsync(ticket.workspaceId);
  invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

  notifyTicketStakeholders(ticket.workspaceId, {
    eventType: NOTIFICATION_TYPES.TICKET_REOPENED,
    ticket: updated,
    reason: trimmedReason,
    includeAssignedAgent: true,
    includeSupervisors: true,
  }).catch(() => {});

  publishPulseTicketEvent(ticket.workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED,
    ticketId: updated.id,
    reference: updated.reference,
    title: updated.title,
    status: reopenedStatus,
    priority: updated.priority,
    customerName: updated.customerName,
    assignedAgentId: updated.assignedAgentId,
    conversationId: updated.conversationId,
    resolvedAt: null,
    closedAt: null,
    updatedAt: now.toISOString(),
  }).catch(() => {});

  if (updated.conversationId) {
    publishPublicChatEvent(updated.conversationId, {
      type: "TICKET_LINKED",
      conversationId: updated.conversationId,
      reference: updated.reference,
      title: updated.title,
      status: updated.status,
    }).catch(() => {});
  }

  return getPublicTicketTracking(reference, token);
}

export async function getPublicTicketAttachmentFile(reference, token, fileName) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  const safeName = path.basename(String(fileName || ""));
  if (!safeName) {
    const err = new Error("Fichier invalide.");
    err.status = 400;
    throw err;
  }

  // Verify the requested file belongs to a PUBLIC activity on THIS ticket
  const allowed = (ticket.activities || []).some(
    (act) =>
      Array.isArray(act.attachments) &&
      act.attachments.some((a) => a && a.fileName === safeName)
  );
  if (!allowed) {
    const err = new Error("Pièce jointe introuvable sur ce dossier.");
    err.status = 404;
    throw err;
  }

  const resolved = await resolveChatAttachmentFile(
    `ticket-${ticket.workspaceId}-${ticket.id}`,
    safeName
  );
  if (!resolved?.fullPath) {
    const err = new Error("Pièce jointe indisponible.");
    err.status = 404;
    throw err;
  }

  return resolved.fullPath;
}

const ALLOWED_CSAT_TAGS = new Set([
  "Rapidité",
  "Clarté des échanges",
  "Problème bien réglé",
  "Accueil agence",
  "Équipe à l'écoute",
]);

export async function submitPublicTicketSatisfaction(
  reference,
  token,
  { score, tags = [], comment = "", source = "PORTAL" } = {}
) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  if (!["RESOLVED", "CLOSED"].includes(ticket.status)) {
    const err = new Error("L'évaluation de satisfaction est disponible une fois le dossier résolu ou clôturé.");
    err.status = 400;
    throw err;
  }

  const parsedScore = Number(score);
  if (!Number.isInteger(parsedScore) || parsedScore < 1 || parsedScore > 5) {
    const err = new Error("La note de satisfaction doit être un entier compris entre 1 et 5.");
    err.status = 400;
    throw err;
  }

  const existingMeta =
    ticket.metadata && typeof ticket.metadata === "object" && !Array.isArray(ticket.metadata)
      ? ticket.metadata
      : {};
  const existingSat = existingMeta.satisfaction || null;
  const now = new Date();

  const isUpdatingRecentRating =
    Boolean(existingSat?.submittedAt) &&
    now.getTime() - new Date(existingSat.submittedAt).getTime() <= 15 * 60 * 1000;

  if (existingSat && !isUpdatingRecentRating) {
    return getPublicTicketTracking(reference, token);
  }

  const cleanTags = Array.isArray(tags)
    ? tags
        .map((t) => String(t || "").trim())
        .filter((t) => t && (ALLOWED_CSAT_TAGS.has(t) || t.length <= 40))
        .slice(0, 5)
    : existingSat?.tags || [];
  const cleanComment =
    String(comment || "").trim().slice(0, 1000) ||
    (isUpdatingRecentRating ? existingSat?.comment || null : null);

  const satisfactionRecord = {
    score: parsedScore,
    tags: cleanTags,
    comment: cleanComment,
    source: source === "EMAIL_ONE_CLICK" ? "EMAIL_ONE_CLICK" : "PORTAL",
    submittedAt: existingSat?.submittedAt || now.toISOString(),
    updatedAt: now.toISOString(),
  };

  await prisma.$transaction(async (tx) => {
    await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        metadata: {
          ...existingMeta,
          satisfaction: satisfactionRecord,
        },
      },
    });

    if (!existingSat) {
      await tx.ticketActivity.create({
        data: {
          ticketId: ticket.id,
          authorId: null,
          type: "SATISFACTION_RATED",
          content: `Satisfaction client enregistrée : ${parsedScore}/5${
            cleanTags.length > 0 ? ` (${cleanTags.join(", ")})` : ""
          }${cleanComment ? ` — « ${cleanComment} »` : ""}`,
          isPublic: false,
        },
      });
    }

    await recordWorkspaceActivitySafe(tx, {
      workspaceId: ticket.workspaceId,
      userId: null,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_UPDATED,
      entityType: "TICKET",
      entityId: ticket.id,
      severity: parsedScore <= 2 ? "WARN" : "INFO",
      retentionClass: "OPERATIONAL",
      source: satisfactionRecord.source === "EMAIL_ONE_CLICK" ? "EMAIL_CSAT" : "PUBLIC_PORTAL",
      newValue: { satisfactionScore: parsedScore, tags: cleanTags },
      details: { reference: ticket.reference, score: parsedScore, hasComment: Boolean(cleanComment) },
      triggerRelay: false,
    });
  });

  triggerAuditRelayAsync(ticket.workspaceId);
  invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

  if (!existingSat && parsedScore <= 2) {
    notifyTicketStakeholders(ticket.workspaceId, {
      eventType: NOTIFICATION_TYPES.TICKET_URGENT_ALERT,
      ticket,
      reason: `Note de satisfaction faible (${parsedScore}/5) déposée sur le dossier ${ticket.reference}${
        cleanComment ? ` : « ${cleanComment.slice(0, 120)} »` : ""
      }.`,
      includeAssignedAgent: true,
      includeSupervisors: true,
    }).catch(() => {});
  }

  if (ticket.conversationId) {
    publishPublicChatEvent(ticket.conversationId, {
      type: "TICKET_LINKED",
      conversationId: ticket.conversationId,
      reference: ticket.reference,
      title: ticket.title,
      status: ticket.status,
    }).catch(() => {});
  }

  return getPublicTicketTracking(reference, token);
}

export async function updatePublicTicketContactEmail(reference, token, { email } = {}) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    const err = new Error("Veuillez saisir une adresse e-mail valide.");
    err.status = 400;
    throw err;
  }

  await prisma.$transaction(async (tx) => {
    await tx.ticket.update({
      where: { id: ticket.id },
      data: { customerEmail: cleanEmail },
    });

    if (ticket.conversationId) {
      const conv = await tx.conversation.findUnique({
        where: { id: ticket.conversationId },
        select: { customerEmail: true },
      });
      if (conv && !conv.customerEmail) {
        await tx.conversation.update({
          where: { id: ticket.conversationId },
          data: { customerEmail: cleanEmail },
        });
      }
    }
  });

  invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

  const eventType =
    ticket.status === "CLOSED"
      ? "TICKET_CLOSED"
      : ticket.status === "RESOLVED"
      ? "TICKET_RESOLVED"
      : ticket.handlingMode === HANDLING_MODES.IN_AGENCY || ticket.handlingMode === HANDLING_MODES.HYBRID
      ? "TICKET_AGENCY_INSTRUCTIONS"
      : "TICKET_CREATED";

  dispatchTicketCustomerEmailJob({
    workspaceId: ticket.workspaceId,
    ticketId: ticket.id,
    eventType,
    resolutionSummary: ticket.resolutionSummary || null,
    autoCloseAt: ticket.autoCloseAt || null,
    dedupeSuffix: `contact-${Date.now()}`,
  }).catch(() => {});

  if (ticket.conversationId) {
    publishPublicChatEvent(ticket.conversationId, {
      type: "TICKET_LINKED",
      conversationId: ticket.conversationId,
      reference: ticket.reference,
      title: ticket.title,
      status: ticket.status,
    }).catch(() => {});
  }

  return getPublicTicketTracking(reference, token);
}

export async function getPublicTicketQrPngBuffer(reference, token) {
  const ticket = await resolveAuthorizedPublicTicket(reference, token);
  return {
    reference: ticket.reference,
    buffer: generateQrPngBuffer(`zalisk:ticket:${ticket.reference}`, { scale: 6, margin: 3 }),
  };
}

// ============================================================================
// 2. AGENCY RECEPTION DESK (AUTHENTICATED WORKSPACE MEMBERS, STRICT ISOLATION)
// ============================================================================

export async function lookupReceptionTicket(workspaceId, userId, userRole, rawQuery) {
  const ref = parseQrOrReference(rawQuery);
  if (!ref) {
    const err = new Error("Veuillez saisir une référence valide ou scanner un QR code Zalisk.");
    err.status = 400;
    throw err;
  }

  // Strict workspace isolation: QR code or ref NEVER resolves a ticket in another workspace
  const ticket = await prisma.ticket.findFirst({
    where: {
      workspaceId,
      reference: { equals: ref, mode: "insensitive" },
    },
    include: {
      assignedAgent: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
      recommendedEstablishment: {
        select: { id: true, name: true, city: true, address: true, phone: true },
      },
      selectedEstablishment: {
        select: { id: true, name: true, city: true, address: true, phone: true },
      },
      agencyEstablishment: {
        select: { id: true, name: true, city: true, address: true },
      },
      agencyArrivedBy: {
        select: { id: true, firstName: true, lastName: true },
      },
      shares: {
        where: {
          agentId: userId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { accessLevel: true },
        take: 1,
      },
      activities: {
        orderBy: { createdAt: "desc" },
        take: 12,
        include: {
          author: { select: { id: true, firstName: true, lastName: true } },
        },
      },
    },
  });

  if (!ticket) {
    const err = new Error(`Aucun dossier trouvé pour la référence « ${ref} » dans votre entreprise.`);
    err.status = 404;
    throw err;
  }

  const isSupervisor = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(userRole);
  const isAssigned = ticket.assignedAgentId === userId;
  const hasShare = (ticket.shares || []).length > 0;
  const canSeeInternalNotes = isSupervisor || isAssigned || hasShare;

  const visibleActivities = canSeeInternalNotes
    ? ticket.activities
    : (ticket.activities || []).filter((a) => a.isPublic || a.type === "AGENCY_ARRIVAL");

  return {
    id: ticket.id,
    reference: ticket.reference,
    title: ticket.title,
    description: ticket.description,
    category: ticket.category || "Général",
    priority: ticket.priority,
    status: ticket.status,
    clientStatusLabel: CLIENT_STATUS_LABELS[ticket.status] || ticket.status,
    handlingMode: ticket.handlingMode,
    customerName: ticket.customerName,
    customerPhone: ticket.customerPhone,
    customerEmail: ticket.customerEmail,
    conversationId: ticket.conversationId,
    assignedAgentId: ticket.assignedAgentId,
    assignedAgent: ticket.assignedAgent,
    recommendedEstablishment: ticket.recommendedEstablishment,
    selectedEstablishment: ticket.selectedEstablishment,
    agencyEstablishment: ticket.agencyEstablishment,
    agencyArrivedAt: ticket.agencyArrivedAt,
    agencyArrivedBy: ticket.agencyArrivedBy,
    resolutionSummary: ticket.resolutionSummary,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    canOpenFullDossier: canSeeInternalNotes,
    canCheckIn: ticket.status !== "CLOSED",
    recentContext: visibleActivities.map((a) => ({
      id: a.id,
      type: a.type,
      content: a.content,
      isPublic: Boolean(a.isPublic),
      createdAt: a.createdAt,
      authorName: a.author ? `${a.author.firstName} ${a.author.lastName}`.trim() : null,
    })),
  };
}

export async function checkInTicketAtAgency(
  workspaceId,
  ticketId,
  userId,
  userRole,
  { establishmentId = null, orientationNote = "", orientToAgentId = null } = {}
) {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId },
    include: {
      assignedAgent: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  if (!ticket) {
    const err = new Error("Ticket introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  if (ticket.status === "CLOSED") {
    const err = new Error("Impossible d'enregistrer une arrivée sur un dossier clôturé.");
    err.status = 400;
    throw err;
  }

  const targetEstId =
    establishmentId || ticket.selectedEstablishmentId || ticket.recommendedEstablishmentId || null;
  let estRecord = null;
  if (targetEstId) {
    estRecord = await prisma.establishment.findFirst({
      where: { id: targetEstId, workspaceId },
      select: { id: true, name: true, city: true },
    });
    if (!estRecord) {
      const err = new Error("Agence invalide pour cet espace de travail.");
      err.status = 400;
      throw err;
    }
  }

  let orientAgent = null;
  if (orientToAgentId) {
    const m = await prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: orientToAgentId, workspaceId } },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!m || m.status !== "ACTIVE") {
      const err = new Error("L'agent d'orientation sélectionné n'est pas actif dans cette entreprise.");
      err.status = 400;
      throw err;
    }
    orientAgent = m.user;
  }

  const now = new Date();
  const nextHandlingMode =
    ticket.handlingMode === HANDLING_MODES.REMOTE ? HANDLING_MODES.HYBRID : ticket.handlingMode;
  const noteTrim = String(orientationNote || "").trim();

  const updated = await prisma.$transaction(async (tx) => {
    // CRITICAL REQUIREMENT (Section 6 & 7):
    // Arrival is recorded as a DISTINCT event (agencyArrivedAt) and NEVER alters ticket.status!
    const saved = await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        agencyArrivedAt: now,
        agencyArrivedById: userId,
        agencyEstablishmentId: estRecord?.id || null,
        selectedEstablishmentId: ticket.selectedEstablishmentId || estRecord?.id || null,
        handlingMode: nextHandlingMode,
      },
      include: {
        assignedAgent: { select: { id: true, firstName: true, lastName: true } },
        agencyEstablishment: { select: { id: true, name: true, city: true } },
      },
    });

    const arrivalText = [
      `Client arrivé à l'accueil${estRecord ? ` (${estRecord.name})` : ""}.`,
      orientAgent ? `Orienté vers ${orientAgent.firstName} ${orientAgent.lastName}.` : null,
      noteTrim ? `Note d'accueil : ${noteTrim}` : null,
    ]
      .filter(Boolean)
      .join(" ");

    await tx.ticketActivity.create({
      data: {
        ticketId: ticket.id,
        authorId: userId,
        type: "AGENCY_ARRIVAL",
        content: arrivalText,
        isPublic: true,
      },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "TICKET",
      action: AUDIT_ACTIONS.TICKET_AGENCY_ARRIVED,
      entityType: "TICKET",
      entityId: ticket.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      newValue: {
        agencyArrivedAt: now.toISOString(),
        agencyEstablishmentId: estRecord?.id || null,
        handlingMode: nextHandlingMode,
        statusUnchanged: ticket.status,
      },
      details: {
        reference: ticket.reference,
        establishmentName: estRecord?.name || null,
        orientToAgentId: orientAgent?.id || null,
      },
      triggerRelay: false,
    });

    return saved;
  });

  triggerAuditRelayAsync(workspaceId);
  invalidateWorkspaceDataCache(workspaceId).catch(() => {});

  const actor = await prisma.user
    .findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } })
    .catch(() => null);
  const actorName = actor ? `${actor.firstName} ${actor.lastName}`.trim() : "Accueil";

  notifyTicketStakeholders(workspaceId, {
    eventType: NOTIFICATION_TYPES.TICKET_AGENCY_ARRIVAL,
    ticket: updated,
    actorUserId: userId,
    actorName,
    reason: `${ticket.customerName} est arrivé(e)${estRecord ? ` à ${estRecord.name}` : " en agence"} pour ${ticket.reference}.${noteTrim ? ` ${noteTrim}` : ""}`,
    extraTargetUserIds: orientAgent ? [orientAgent.id] : [],
    includeAssignedAgent: true,
    includeSupervisors: true,
  }).catch(() => {});

  publishPulseTicketEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_UPDATED,
    ticketId: updated.id,
    reference: updated.reference,
    title: updated.title,
    status: updated.status,
    priority: updated.priority,
    customerName: updated.customerName,
    assignedAgentId: updated.assignedAgentId,
    conversationId: updated.conversationId,
    updatedAt: now.toISOString(),
  }).catch(() => {});

  return updated;
}

export async function listReceptionVisits(workspaceId, { establishmentId = null } = {}) {
  const where = {
    workspaceId,
    status: { not: "CLOSED" },
    OR: [
      { handlingMode: { in: [HANDLING_MODES.IN_AGENCY, HANDLING_MODES.HYBRID] } },
      { agencyArrivedAt: { not: null } },
    ],
  };

  if (establishmentId) {
    where.AND = [
      {
        OR: [
          { selectedEstablishmentId: establishmentId },
          { recommendedEstablishmentId: establishmentId },
          { agencyEstablishmentId: establishmentId },
        ],
      },
    ];
  }

  const rows = await prisma.ticket.findMany({
    where,
    orderBy: [{ agencyArrivedAt: "desc" }, { updatedAt: "desc" }],
    take: 60,
    include: {
      assignedAgent: { select: { id: true, firstName: true, lastName: true } },
      recommendedEstablishment: { select: { id: true, name: true, city: true } },
      selectedEstablishment: { select: { id: true, name: true, city: true } },
      agencyEstablishment: { select: { id: true, name: true, city: true } },
    },
  });

  return rows.map((t) => ({
    id: t.id,
    reference: t.reference,
    title: t.title,
    customerName: t.customerName,
    customerPhone: t.customerPhone,
    status: t.status,
    clientStatusLabel: CLIENT_STATUS_LABELS[t.status] || t.status,
    priority: t.priority,
    handlingMode: t.handlingMode,
    assignedAgentId: t.assignedAgentId,
    assignedAgent: t.assignedAgent,
    targetEstablishment: t.agencyEstablishment || t.selectedEstablishment || t.recommendedEstablishment,
    agencyArrivedAt: t.agencyArrivedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  }));
}

// ============================================================================
// 3. CONFIGURABLE AUTOMATIC CLOSURE SWEEP (BULLMQ / WORKER + TESTABLE DIRECTLY)
// ============================================================================

export async function processAutoCloseTickets(now = new Date()) {
  const resolvedWithSchedule = await prisma.ticket.findMany({
    where: {
      status: "RESOLVED",
      autoCloseAt: { not: null },
    },
    include: {
      workspace: {
        select: { id: true, ticketConfig: true },
      },
    },
    take: 200,
  });

  let remindedCount = 0;
  let closedCount = 0;

  for (const ticket of resolvedWithSchedule) {
    const cfg = normalizeTicketConfig(ticket.workspace?.ticketConfig);
    const autoCloseMs = new Date(ticket.autoCloseAt).getTime();
    const nowMs = now.getTime();
    const reminderThresholdMs = autoCloseMs - cfg.autoCloseReminderHoursBefore * 3600 * 1000;

    // 1. Pre-closure reminder notification
    if (
      !ticket.autoCloseNotifiedAt &&
      cfg.autoCloseReminderHoursBefore > 0 &&
      nowMs >= reminderThresholdMs &&
      nowMs < autoCloseMs
    ) {
      await prisma.$transaction(async (tx) => {
        await tx.ticket.update({
          where: { id: ticket.id },
          data: { autoCloseNotifiedAt: now },
        });
        await tx.ticketActivity.create({
          data: {
            ticketId: ticket.id,
            authorId: null,
            type: "AUTO_CLOSE_REMINDER",
            content: `Rappel : sans contestation de votre part, ce dossier sera clôturé automatiquement le ${new Date(
              ticket.autoCloseAt
            ).toLocaleDateString("fr-FR", {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
            })}.`,
            isPublic: true,
          },
        });
      });
      remindedCount++;
      if (ticket.customerEmail) {
        dispatchTicketCustomerEmailJob({
          workspaceId: ticket.workspaceId,
          ticketId: ticket.id,
          eventType: "TICKET_AUTO_CLOSE_REMINDER",
          autoCloseAt: ticket.autoCloseAt,
          dedupeSuffix: `rem-${ticket.reopenCount || 0}`,
        }).catch(() => {});
      }
      continue;
    }

    // 2. Final automatic closure when deadline expired
    if (nowMs >= autoCloseMs) {
      const closed = await prisma.$transaction(async (tx) => {
        // Atomic guard: only close if STILL RESOLVED
        const guard = await tx.ticket.updateMany({
          where: { id: ticket.id, status: "RESOLVED" },
          data: {
            status: "CLOSED",
            closedAt: now,
            autoCloseNotifiedAt: ticket.autoCloseNotifiedAt || now,
          },
        });
        if (guard.count === 0) return null;

        await tx.ticketActivity.create({
          data: {
            ticketId: ticket.id,
            authorId: null,
            type: "AUTO_CLOSED",
            content: `Clôture automatique après expiration du délai de confirmation (${cfg.autoCloseDelayHours} h sans contestation).`,
            isPublic: true,
          },
        });

        await recordWorkspaceActivitySafe(tx, {
          workspaceId: ticket.workspaceId,
          userId: null,
          actorType: "SYSTEM",
          category: "TICKET",
          action: AUDIT_ACTIONS.TICKET_AUTO_CLOSED,
          entityType: "TICKET",
          entityId: ticket.id,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "WORKER",
          previousValue: { status: "RESOLVED" },
          newValue: { status: "CLOSED", closedAt: now.toISOString() },
          details: {
            reference: ticket.reference,
            autoCloseDelayHours: cfg.autoCloseDelayHours,
          },
          triggerRelay: false,
        });

        return ticket;
      });

      if (closed) {
        closedCount++;
        triggerAuditRelayAsync(ticket.workspaceId);
        invalidateWorkspaceDataCache(ticket.workspaceId).catch(() => {});

        await notifyTicketStakeholders(ticket.workspaceId, {
          eventType: NOTIFICATION_TYPES.TICKET_AUTO_CLOSED,
          ticket,
          includeAssignedAgent: true,
          includeSupervisors: !ticket.assignedAgentId,
        }).catch(() => {});

        if (ticket.customerEmail) {
          dispatchTicketCustomerEmailJob({
            workspaceId: ticket.workspaceId,
            ticketId: ticket.id,
            eventType: "TICKET_CLOSED",
            dedupeSuffix: `closed-${ticket.reopenCount || 0}`,
          }).catch(() => {});
        }

        publishPulseTicketEvent(ticket.workspaceId, {
          type: PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED,
          ticketId: ticket.id,
          reference: ticket.reference,
          title: ticket.title,
          status: "CLOSED",
          priority: ticket.priority,
          customerName: ticket.customerName,
          assignedAgentId: ticket.assignedAgentId,
          conversationId: ticket.conversationId,
          closedAt: now.toISOString(),
          updatedAt: now.toISOString(),
        }).catch(() => {});
      }
    }
  }

  return { checked: resolvedWithSchedule.length, remindedCount, closedCount };
}

// ============================================================================
// 4. AI TICKET DETECTION & HUMAN-VALIDATED PROPOSAL (NEVER AUTO-CREATES)
// ============================================================================

const SIMPLE_INFO_ONLY_RE =
  /\b(horaire\w*|heure\s*d\s*ouverture|ouvert\w*|ferm\w*|adresse\w*|localisation|ou\s+se\s+trouve|combien\s+d\s*agences?|numero\s+de\s+tel|telephon\w*|contact\w*|site\s+web|tarif\w*|prix|catalogue|offre\w*|bonjour|bonsoir|salut|merci|au\s+revoir)\b/i;

const ACTIONABLE_TICKET_PATTERNS = [
  {
    category: "Technique & Produit",
    priority: "HIGH",
    handlingMode: HANDLING_MODES.HYBRID,
    re: /\b(defectueu\w*|en\s+panne|panne\b|casse\w*|abime\w*|ne\s+(?:s\s*allume|marche|fonctionne)\s+plus|dysfonctionnement|reparation|garantie|ecran\s+(?:noir|casse|fissure)|batterie\s+hs|appareil\s+bloque)\b/i,
    missingHints: ["Numéro de série ou référence produit", "Photo du défaut ou preuve d'achat"],
  },
  {
    category: "Paiement & Facturation",
    priority: "URGENT",
    handlingMode: HANDLING_MODES.REMOTE,
    re: /\b(double\s+prelevement|debite\s+deux\s+fois|preleve\s+sans|paiement\s+(?:echoue|bloque|non\s+credite|debite)|remboursement|rembourser|erreur\s+de\s+factur\w*|facture\s+(?:erronee|fausse)|litige|fraude|arnaque)\b/i,
    missingHints: ["Référence de transaction ou reçu de paiement", "Date et montant prélevé"],
  },
  {
    category: "Livraison & Commande",
    priority: "HIGH",
    handlingMode: HANDLING_MODES.REMOTE,
    re: /\b(colis\s+(?:perdu|non\s+recu|manquant|endommage|en\s+retard)|jamais\s+recu|commande\s+(?:incomplete|non\s+livree|erronee)|mauvais\s+(?:article|produit)|retard\s+de\s+livraison)\b/i,
    missingHints: ["Numéro de commande ou bordereau", "Adresse de livraison confirmée"],
  },
  {
    category: "Réclamation & Compte",
    priority: "MEDIUM",
    handlingMode: HANDLING_MODES.REMOTE,
    re: /\b(reclamation|plainte|compte\s+(?:bloque|suspendu|pirate)|impossible\s+de\s+me\s+connecter|acces\s+bloque|demande\s+d\s*intervention|probleme\s+persistant|toujours\s+pas\s+resolu)\b/i,
    missingHints: ["Identifiant ou e-mail du compte", "Capture d'écran du message d'erreur"],
  },
];

function normalizeForMatch(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenJaccard(a, b) {
  const stop = new Set(["le", "la", "les", "de", "du", "des", "un", "une", "et", "en", "sur", "pour", "avec", "mon", "ma", "mes", "client", "demande", "probleme", "suivi"]);
  const toSet = (s) =>
    new Set(
      normalizeForMatch(s)
        .split(" ")
        .filter((w) => w.length >= 3 && !stop.has(w))
    );
  const sa = toSet(a);
  const sb = toSet(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const w of sa) {
    if (sb.has(w)) inter++;
  }
  return inter / (sa.size + sb.size - inter);
}

/**
 * Analyzes a conversation + latest message to decide whether an AI ticket proposal should be
 * prepared for HUMAN validation (NEVER auto-creates the ticket).
 * Enforces:
 * - Simple info queries -> action: "NONE"
 * - Existing open ticket covering same issue -> action: "REUSE_EXISTING"
 * - Distinct actionable problem -> action: "PROPOSE_NEW" (allows multiple tickets on same conversation!)
 */
export async function analyzeConversationForTicketProposal({
  workspaceId,
  conversationId,
  customerMessage = "",
  latestMessageId = null,
  recentMessages = [],
}) {
  const rawLatest = String(customerMessage || "").trim();
  const normLatest = normalizeForMatch(rawLatest);

  if (!normLatest || normLatest.length < 6) {
    return {
      action: "NONE",
      reason: "Message trop court pour justifier un ticket.",
      existingTicket: null,
      suggestedAttachment: null,
      draft: null,
    };
  }

  // Match against actionable incident patterns on the LATEST customer message first
  let matchedPattern = null;
  for (const pat of ACTIONABLE_TICKET_PATTERNS) {
    if (pat.re.test(normLatest)) {
      matchedPattern = pat;
      break;
    }
  }

  // Load conversation + existing open tickets (needed both for deduplication AND for follow-up precision detection)
  const conv = conversationId
    ? await prisma.conversation.findFirst({
        where: { id: conversationId, workspaceId },
        select: {
          id: true,
          customerName: true,
          customerPhone: true,
          customerEmail: true,
          category: true,
        },
      })
    : null;

  const existingOpenTickets =
    conversationId || conv?.customerPhone || conv?.customerEmail
      ? await prisma.ticket.findMany({
          where: {
            workspaceId,
            status: { notIn: ["CLOSED"] },
            OR: [
              ...(conversationId ? [{ conversationId }] : []),
              ...(conv?.customerPhone ? [{ customerPhone: conv.customerPhone }] : []),
              ...(conv?.customerEmail ? [{ customerEmail: conv.customerEmail }] : []),
            ],
          },
          orderBy: { updatedAt: "desc" },
          take: 15,
          select: {
            id: true,
            reference: true,
            title: true,
            description: true,
            category: true,
            priority: true,
            status: true,
            conversationId: true,
            metadata: true,
          },
        })
      : [];

  // If latest message has NO new actionable incident pattern:
  // 1) Pure general info question -> NONE
  // 2) Follow-up factual precision on a conversation that already has an open ticket -> REUSE_EXISTING with suggestedAttachment
  if (!matchedPattern) {
    const isSimpleInfo = SIMPLE_INFO_ONLY_RE.test(normLatest);
    const convOpenTicket = existingOpenTickets.find((t) => t.conversationId === conversationId);
    const hasFollowUpData =
      !isSimpleInfo &&
      convOpenTicket &&
      (/\b(?:CMD|FAC|REF|TX|ORD|BL|ZDK|SN|TK)[-\s]?[A-Z0-9]{2,16}\b/i.test(rawLatest) ||
        /\b(numero\s+de\s+serie|facture|recu|photo|piece\s*jointe|voici|complement|precision|mon\s+dossier|toujours|encore|en\s+plus)\b/i.test(
          normLatest
        ));

    if (hasFollowUpData && convOpenTicket) {
      const meta =
        convOpenTicket.metadata && typeof convOpenTicket.metadata === "object"
          ? convOpenTicket.metadata
          : {};
      const attachedIds = Array.isArray(meta.attachedMessageIds) ? meta.attachedMessageIds : [];
      const portalIds = Object.values(meta.portalMessageLinks || {});
      const alreadyAttached = Boolean(
        latestMessageId && (attachedIds.includes(latestMessageId) || portalIds.includes(latestMessageId))
      );

      return {
        action: "REUSE_EXISTING",
        requiresHumanValidation: true,
        reason: `Ce message apporte un complément utile pour le dossier ouvert (${convOpenTicket.reference}). Vous pouvez le rattacher au dossier sans créer de doublon.`,
        existingTicket: {
          id: convOpenTicket.id,
          reference: convOpenTicket.reference,
          title: convOpenTicket.title,
          category: convOpenTicket.category,
          priority: convOpenTicket.priority,
          status: convOpenTicket.status,
          clientStatusLabel: CLIENT_STATUS_LABELS[convOpenTicket.status] || convOpenTicket.status,
        },
        suggestedAttachment: latestMessageId
          ? {
              ticketId: convOpenTicket.id,
              ticketReference: convOpenTicket.reference,
              ticketTitle: convOpenTicket.title,
              messageId: latestMessageId,
              messageContent: rawLatest.slice(0, 400),
              alreadyAttached,
            }
          : null,
        draft: null,
      };
    }

    return {
      action: "NONE",
      reason: isSimpleInfo
        ? "Demande d'information générale : aucun ticket nécessaire."
        : "Aucun incident nécessitant l'ouverture d'un dossier de suivi détecté.",
      existingTicket: null,
      suggestedAttachment: null,
      draft: null,
    };
  }

  // Check if an existing open ticket already covers the SAME problem (category match or lexical similarity)
  for (const existing of existingOpenTickets) {
    const sameCategory =
      existing.category &&
      normalizeForMatch(existing.category) === normalizeForMatch(matchedPattern.category);
    const sim = tokenJaccard(`${existing.title} ${existing.description}`, rawLatest);
    if ((sameCategory && sim >= 0.14) || sim >= 0.34) {
      const meta = existing.metadata && typeof existing.metadata === "object" ? existing.metadata : {};
      const attachedIds = Array.isArray(meta.attachedMessageIds) ? meta.attachedMessageIds : [];
      const portalIds = Object.values(meta.portalMessageLinks || {});
      const alreadyAttached = Boolean(
        latestMessageId && (attachedIds.includes(latestMessageId) || portalIds.includes(latestMessageId))
      );

      return {
        action: "REUSE_EXISTING",
        requiresHumanValidation: true,
        reason: `Un dossier ouvert (${existing.reference}) couvre déjà un problème similaire. Réutilisez-le plutôt que de créer un doublon.`,
        existingTicket: {
          id: existing.id,
          reference: existing.reference,
          title: existing.title,
          category: existing.category,
          priority: existing.priority,
          status: existing.status,
          clientStatusLabel: CLIENT_STATUS_LABELS[existing.status] || existing.status,
        },
        suggestedAttachment: latestMessageId
          ? {
              ticketId: existing.id,
              ticketReference: existing.reference,
              ticketTitle: existing.title,
              messageId: latestMessageId,
              messageContent: rawLatest.slice(0, 400),
              alreadyAttached,
            }
          : null,
        draft: null,
      };
    }
  }

  // Extract already-provided information from conversation + recent messages
  const allCustomerText = [
    ...(Array.isArray(recentMessages)
      ? recentMessages
          .filter((m) => m.senderType === "CUSTOMER")
          .slice(-6)
          .map((m) => String(m.content || ""))
      : []),
    rawLatest,
  ].join("\n");

  const refMatches = allCustomerText.match(/\b(?:CMD|FAC|REF|TX|ORD|BL|ZDK)[-\s]?[A-Z0-9]{2,16}\b/gi) || [];
  const phoneMatch = conv?.customerPhone || (allCustomerText.match(/(?:\+?\d[\d\s-]{7,15})/)?.[0] || null);
  const emailMatch = conv?.customerEmail || (allCustomerText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/)?.[0] || null);

  const collectedInfo = [];
  if (conv?.customerName) collectedInfo.push(`Client : ${conv.customerName}`);
  if (phoneMatch) collectedInfo.push(`Téléphone : ${phoneMatch}`);
  if (emailMatch) collectedInfo.push(`E-mail : ${emailMatch}`);
  if (refMatches.length > 0) {
    collectedInfo.push(`Références citées : ${Array.from(new Set(refMatches)).join(", ")}`);
  }

  const missingInfo = [];
  if (!phoneMatch && !emailMatch) {
    missingInfo.push("Coordonnée de contact (téléphone ou e-mail) pour les notifications");
  }
  if (refMatches.length === 0 && matchedPattern.missingHints[0]) {
    missingInfo.push(matchedPattern.missingHints[0]);
  }
  if (matchedPattern.missingHints[1] && !/photo|capture|recu|pdf|piece\s*jointe/i.test(normLatest)) {
    missingInfo.push(matchedPattern.missingHints[1]);
  }

  const cleanSnippet = rawLatest.replace(/\s+/g, " ").trim();
  const shortTitle =
    cleanSnippet.length > 72 ? `${cleanSnippet.slice(0, 69)}...` : cleanSnippet;
  const draftTitle = `${matchedPattern.category.split(" ")[0]} — ${shortTitle}`;
  const draftDescription = [
    `Demande signalée par le client : ${cleanSnippet}`,
    collectedInfo.length > 0 ? `\nÉléments déjà collectés :\n- ${collectedInfo.join("\n- ")}` : null,
    missingInfo.length > 0 ? `\nÉléments à préciser :\n- ${missingInfo.join("\n- ")}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const suggestedClarificationQuestion =
    missingInfo.length > 0
      ? `Pour ouvrir et traiter votre dossier au plus vite, pourriez-vous nous préciser : ${missingInfo.slice(0, 2).join(" ainsi que ")} ?`
      : null;

  return {
    action: "PROPOSE_NEW",
    requiresHumanValidation: true,
    reason: `Incident détecté (${matchedPattern.category}) nécessitant un dossier de suivi. Validation humaine requise avant création.`,
    existingTicket: null,
    draft: {
      title: draftTitle,
      description: draftDescription,
      category: matchedPattern.category,
      priority: matchedPattern.priority,
      handlingMode: matchedPattern.handlingMode,
      sourceOrigin: "AI_PROPOSED",
      collectedInfo,
      missingInfo,
      suggestedClarificationQuestion,
    },
  };
}

/**
 * Attaches an existing customer conversation message to an authorized ticket after human agent validation.
 * Never mutates or deletes the original ConversationMessage; guarantees idempotency via metadata.attachedMessageIds.
 */
export async function attachConversationMessageToTicket(
  workspaceId,
  ticketId,
  userId,
  userRole,
  { messageId, isPublic = true, note = null } = {}
) {
  if (!messageId) {
    const err = new Error("L'identifiant du message à rattacher est requis.");
    err.status = 400;
    throw err;
  }

  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId },
    include: {
      shares: {
        where: {
          agentId: userId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { accessLevel: true },
        take: 1,
      },
    },
  });

  if (!ticket) {
    const err = new Error("Ticket introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  const isSupervisor = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(userRole);
  const isAssigned = ticket.assignedAgentId === userId;
  const shareAccess = ticket.shares?.[0]?.accessLevel || null;
  if (!isSupervisor && !isAssigned && shareAccess !== "CONTRIBUTE") {
    const err = new Error("Accès insuffisant pour rattacher un message à ce ticket.");
    err.status = 403;
    throw err;
  }

  const message = await prisma.conversationMessage.findFirst({
    where: {
      id: messageId,
      conversation: { workspaceId },
    },
    select: {
      id: true,
      conversationId: true,
      senderType: true,
      content: true,
      isInternalNote: true,
      createdAt: true,
    },
  });

  if (!message) {
    const err = new Error("Message introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  if (message.isInternalNote && isPublic) {
    const err = new Error("Une note interne ne peut jamais être publiée sur le portail client.");
    err.status = 400;
    throw err;
  }

  const prevMeta = ticket.metadata && typeof ticket.metadata === "object" ? { ...ticket.metadata } : {};
  const attachedMessageIds = Array.isArray(prevMeta.attachedMessageIds)
    ? [...prevMeta.attachedMessageIds]
    : [];

  if (attachedMessageIds.includes(message.id)) {
    return { alreadyAttached: true, ticketId: ticket.id, reference: ticket.reference, messageId: message.id };
  }

  const parsed = parseMessageWithAttachments(message.content || "", null);
  const cleanText = String(parsed.content || "").trim();
  const activityContent = note && String(note).trim()
    ? `${String(note).trim()}\n${cleanText}`
    : cleanText || "Précision client rattachée depuis la conversation.";

  const result = await prisma.$transaction(async (tx) => {
    const activity = await tx.ticketActivity.create({
      data: {
        ticketId: ticket.id,
        authorId: userId,
        type: "CONVERSATION_LINKED_INFO",
        content: activityContent,
        isPublic: Boolean(isPublic) && !message.isInternalNote,
      },
    });

    attachedMessageIds.push(message.id);
    await tx.ticket.update({
      where: { id: ticket.id },
      data: {
        metadata: {
          ...prevMeta,
          attachedMessageIds,
        },
        updatedAt: new Date(),
      },
    });

    return activity;
  });

  publishPulseTicketEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.TICKET_UPDATED,
    ticketId: ticket.id,
    reference: ticket.reference,
    title: ticket.title,
    status: ticket.status,
    priority: ticket.priority,
    customerName: ticket.customerName,
    assignedAgentId: ticket.assignedAgentId,
    conversationId: ticket.conversationId,
    updatedAt: new Date().toISOString(),
  }).catch(() => {});

  return {
    alreadyAttached: false,
    ticketId: ticket.id,
    reference: ticket.reference,
    messageId: message.id,
    activityId: result.id,
  };
}
