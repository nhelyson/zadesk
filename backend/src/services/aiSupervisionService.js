import crypto from "crypto";
import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";
import { ROLES, PERMISSIONS, hasWorkspacePermission } from "../security/permissions.js";
import {
  findBestBalancedCandidate,
  runWithWorkspaceAssignmentLock,
} from "./assignmentEngine.js";
import {
  publishPulseEvent,
  publishPublicChatEvent,
  PULSE_EVENT_TYPES,
} from "./pulseEventService.js";
import {
  NOTIFICATION_TYPES,
  createAndDispatchNotification,
} from "./notificationService.js";
import {
  AUDIT_ACTIONS,
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
} from "./activityAuditService.js";
import { invalidateWorkspaceDataCache } from "./workspaceService.js";

export const AI_SUPERVISION_STATES = Object.freeze({
  AI_ACTIVE: "AI_ACTIVE",
  HANDOFF_PROPOSED: "HANDOFF_PROPOSED",
  WAITING_ASSIGNMENT: "WAITING_ASSIGNMENT",
  HUMAN_ASSIGNED: "HUMAN_ASSIGNED",
  AI_PAUSED: "AI_PAUSED",
  RESOLVED: "RESOLVED",
});

const SUPERVISOR_ROLES = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER];
const HANDOFF_PROPOSAL_TTL_MS = 15 * 60 * 1000; // 15 min advisory window

function safeStateObj(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function formatUserName(user) {
  if (!user) return "Conseiller";
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return full || user.email || "Conseiller";
}

function stripMessageComments(raw) {
  return String(raw || "")
    .replace(/\n?<!--ZALISK_ATTACHMENTS:[\s\S]*?-->\s*/g, "")
    .replace(/\n?<!--ZALISK_REPLY:[\s\S]*?-->\s*/g, "")
    .trim();
}

/**
 * Returns true if the conversation is currently actively handled by AI
 * (unassigned, AI not paused, and either marked AI_ACTIVE or has at least one AI reply).
 */
export function isConversationAiManaged(conversation) {
  if (!conversation) return false;
  if (conversation.status === "RESOLVED" || conversation.status === "CLOSED") return false;
  if (conversation.assignedAgentId) return false;
  if (conversation.aiPaused) return false;
  const sup = safeStateObj(conversation.aiSupervisionState);
  if (sup.supervisionStatus === AI_SUPERVISION_STATES.AI_ACTIVE) return true;
  if (Number(conversation.aiAutoReplyCount || 0) > 0) return true;
  return false;
}

/**
 * Returns true if the given userId is currently the pending handoff candidate ("agent pressenti").
 */
export function isUserProposedForConversation(conversation, userId) {
  if (!conversation || !userId) return false;
  if (conversation.assignedAgentId) return false;
  const sup = safeStateObj(conversation.aiSupervisionState);
  return (
    sup.handoff?.status === "PENDING" &&
    String(sup.handoff?.proposedAgentId || "") === String(userId)
  );
}

/**
 * Computes a deterministic, frontend-ready supervision snapshot for a conversation.
 * Strictly separates "proposed candidate" (agent pressenti) from "assigned agent" (agent affecté).
 */
export function computeConversationSupervisionSnapshot(
  conversation,
  {
    workspaceAutonomyMode = "COPILOT",
    viewerUserId = null,
    viewerRole = null,
    viewerMembership = null,
    myAccessLevel = null,
  } = {}
) {
  if (!conversation) return null;
  const sup = safeStateObj(conversation.aiSupervisionState);
  const handoff = safeStateObj(sup.handoff);
  const humanTakeover = safeStateObj(sup.humanTakeover);

  const isClosed = conversation.status === "RESOLVED" || conversation.status === "CLOSED";
  const hasAssignedHuman = Boolean(conversation.assignedAgentId);
  const isProposalPending =
    !hasAssignedHuman &&
    !isClosed &&
    handoff.status === "PENDING" &&
    Boolean(handoff.proposedAgentId);
  const isWaitingQueue =
    !hasAssignedHuman &&
    !isClosed &&
    (handoff.status === "WAITING_QUEUE" ||
      conversation.status === "WAITING_ASSIGNMENT" ||
      (Boolean(conversation.aiPaused) && !isProposalPending));
  const isAiActive =
    !hasAssignedHuman &&
    !isClosed &&
    !conversation.aiPaused &&
    (sup.supervisionStatus === AI_SUPERVISION_STATES.AI_ACTIVE ||
      Number(conversation.aiAutoReplyCount || 0) > 0 ||
      (workspaceAutonomyMode === "CONTROLLED_AUTOMATION" &&
        conversation.status !== "WAITING_ASSIGNMENT" &&
        !handoff.status));

  let state = AI_SUPERVISION_STATES.AI_PAUSED;
  if (isClosed) {
    state = AI_SUPERVISION_STATES.RESOLVED;
  } else if (hasAssignedHuman) {
    state = AI_SUPERVISION_STATES.HUMAN_ASSIGNED;
  } else if (isProposalPending) {
    state = AI_SUPERVISION_STATES.HANDOFF_PROPOSED;
  } else if (isAiActive) {
    state = AI_SUPERVISION_STATES.AI_ACTIVE;
  } else if (isWaitingQueue) {
    state = AI_SUPERVISION_STATES.WAITING_ASSIGNMENT;
  }

  const effectiveRole = viewerMembership?.role || viewerRole || null;
  const isSupervisor = SUPERVISOR_ROLES.includes(effectiveRole);
  const isProposedToMe = Boolean(
    isProposalPending && viewerUserId && String(handoff.proposedAgentId) === String(viewerUserId)
  );
  const hasTakeoverPerm = viewerMembership
    ? hasWorkspacePermission(viewerMembership, PERMISSIONS.AI_CONVERSATIONS_TAKEOVER)
    : isSupervisor;
  const isReadOnlyShare = !isSupervisor && myAccessLevel === "READ_ONLY" && !isProposedToMe;

  const canAcceptOrDeclineProposal = Boolean(isProposedToMe && !isClosed && !hasAssignedHuman);
  const canTakeOver = Boolean(
    !isClosed &&
      !hasAssignedHuman &&
      !isReadOnlyShare &&
      (isSupervisor || hasTakeoverPerm || isProposedToMe || myAccessLevel === "CONTRIBUTE")
  );
  const canSuspendAi = Boolean(
    !isClosed &&
      (isSupervisor ||
        (hasAssignedHuman && String(conversation.assignedAgentId) === String(viewerUserId)) ||
        myAccessLevel === "CONTRIBUTE")
  );

  const proposedAgent = isProposalPending
    ? {
        id: handoff.proposedAgentId,
        name: handoff.proposedAgentName || "Conseiller pressenti",
        proposedAt: handoff.proposedAt || null,
        expiresAt: handoff.expiresAt || null,
        targetRole: handoff.targetRole || null,
        reasonCode: handoff.reasonCode || conversation.aiPausedReason || null,
        reasonLabel: handoff.reasonLabel || null,
        proposalId: handoff.proposalId || null,
      }
    : null;

  return {
    state,
    aiActive: state === AI_SUPERVISION_STATES.AI_ACTIVE,
    aiPaused: Boolean(conversation.aiPaused),
    aiPausedReason: conversation.aiPausedReason || null,
    aiAutoReplyCount: Number(conversation.aiAutoReplyCount || 0),
    needsHumanIntervention:
      state === AI_SUPERVISION_STATES.HANDOFF_PROPOSED ||
      state === AI_SUPERVISION_STATES.WAITING_ASSIGNMENT,
    waitingAssignment: state === AI_SUPERVISION_STATES.WAITING_ASSIGNMENT,
    proposedAgent,
    isProposedToMe,
    canTakeOver,
    canAcceptOrDeclineProposal,
    canSuspendAi,
    handoffReasonCode: handoff.reasonCode || conversation.aiPausedReason || null,
    handoffReasonLabel: handoff.reasonLabel || null,
    handoffSummaryPreview: handoff.summaryPreview || null,
    structuredSummary: handoff.structuredSummary || null,
    internalNoteMessageId: handoff.internalNoteMessageId || null,
    declinedAgentCount: Array.isArray(handoff.declinedAgentIds) ? handoff.declinedAgentIds.length : 0,
    aiStartedAt: sup.aiStartedAt || null,
    aiLastReplyAt: sup.aiLastReplyAt || null,
    humanTakeover: humanTakeover.byUserId
      ? {
          byUserId: humanTakeover.byUserId,
          byUserName: humanTakeover.byUserName || null,
          at: humanTakeover.at || null,
          mode: humanTakeover.mode || null,
        }
      : null,
  };
}

/**
 * Builds an exhaustive, structured French handoff brief (Section 10) clearly distinguishing:
 * - confirmed facts (company data / RAG)
 * - customer statements (unverified client claims)
 * - AI hypotheses (explicitly labeled as non-verified when present)
 */
export function buildStructuredHandoffSummary({
  customerMessage = "",
  recentMessages = [],
  demandSummary = null,
  ragSources = [],
  companyFacts = [],
  visionAttachments = [],
  handoffReasonCode = "HUMAN_HANDOFF_REQUIRED",
  handoffReasonLabel = "Relais conseiller requis",
  aiHypotheses = [],
} = {}) {
  const customerStatements = [];
  const questionsAsked = [];
  const answersObtained = [];

  for (const m of recentMessages || []) {
    const clean = stripMessageComments(m?.content || m?.text || "");
    if (!clean) continue;
    const st = String(m?.senderType || "").toUpperCase();
    if (st === "CUSTOMER") {
      if (!customerStatements.includes(clean)) customerStatements.push(clean.slice(0, 260));
    } else if (st === "AI" && !m?.isInternalNote) {
      if (clean.includes("?")) {
        questionsAsked.push(clean.slice(0, 220));
      } else {
        answersObtained.push(clean.slice(0, 220));
      }
    }
  }

  const latestClean = stripMessageComments(customerMessage);
  if (latestClean && !customerStatements.includes(latestClean)) {
    customerStatements.push(latestClean.slice(0, 260));
  }

  const initialReason =
    customerStatements[0] ||
    demandSummary?.intentLabel ||
    "Demande client nécessitant une prise en charge humaine.";

  const customerProblem =
    demandSummary?.intentLabel ||
    (customerStatements.length > 1
      ? customerStatements[customerStatements.length - 1]
      : initialReason);

  const confirmedFacts = [];
  for (const fact of companyFacts || []) {
    if (fact && typeof fact === "string" && fact.trim()) {
      confirmedFacts.push(fact.trim().slice(0, 200));
    }
  }
  const companyAndRagFacts = [...confirmedFacts];
  for (const src of (ragSources || []).slice(0, 4)) {
    const label = src?.sourceName || src?.title || src?.documentName || null;
    const excerpt = src?.excerpt || src?.snippet || null;
    if (label || excerpt) {
      const line = [label ? `Source « ${label} »` : "Document entreprise", excerpt ? String(excerpt).slice(0, 140) : null]
        .filter(Boolean)
        .join(" : ");
      companyAndRagFacts.push(line);
      confirmedFacts.push(line);
    }
  }

  const attachmentFindings = (visionAttachments || []).slice(0, 5).map((va) => ({
    fileName: va?.fileName || "Pièce jointe",
    documentType: va?.documentType || "DOCUMENT",
    summary: va?.summary || "Analysée",
    isPaymentDocument: Boolean(va?.isPaymentDocument),
    requiresHuman: Boolean(va?.requiresHuman),
    verificationNote: va?.isPaymentDocument
      ? "Document visuel non vérifié comptablement — contrôle transactionnel obligatoire."
      : va?.paymentVerificationNote || null,
  }));

  const missingInfo = [];
  if (Array.isArray(demandSummary?.missingInfo)) {
    for (const item of demandSummary.missingInfo) {
      if (item) missingInfo.push(String(item).slice(0, 180));
    }
  }
  if (missingInfo.length === 0) {
    if (handoffReasonCode === "NO_KNOWLEDGE_FOUND" || handoffReasonCode === "DIAGNOSTIC_COMPLETED_OPTION_A") {
      missingInfo.push("Information métier ou vérification dossier non disponible dans la base de connaissances.");
    } else if (attachmentFindings.some((a) => a.isPaymentDocument)) {
      missingInfo.push("Validation transactionnelle du paiement dans le système comptable.");
    }
  }

  const recommendedAction = attachmentFindings.some((a) => a.isPaymentDocument)
    ? "Vérifier la preuve de paiement dans le système comptable avant toute confirmation au client."
    : handoffReasonCode === "EXPLICIT_HUMAN_REQUEST"
      ? "Reprendre l'échange directement en tenant compte des éléments déjà transmis par le client."
      : handoffReasonCode === "CONTRADICTORY_SOURCES"
        ? "Arbitrer la contradiction entre sources internes et apporter la réponse officielle au client."
        : "Prendre le relais directement avec le client sans lui faire répéter les éléments ci-dessus.";

  const cleanHypotheses = (aiHypotheses || [])
    .map((h) => String(h || "").trim())
    .filter(Boolean)
    .slice(0, 3);

  const structured = {
    initialReason: initialReason.slice(0, 260),
    customerProblem: customerProblem.slice(0, 260),
    questionsAsked: questionsAsked.slice(-3),
    answersObtained: answersObtained.slice(-3),
    companyAndRagFacts: [...new Set(companyAndRagFacts)].slice(0, 4),
    attachmentFindings,
    missingInfo: [...new Set(missingInfo)].slice(0, 4),
    handoffReasonCode,
    handoffReason: handoffReasonLabel,
    recommendedAction,
    confirmedFacts: [...new Set(confirmedFacts)].slice(0, 4),
    customerStatements: customerStatements.slice(-4),
    aiHypotheses: cleanHypotheses,
  };

  const noteLines = [
    `• Motif de la demande : ${structured.initialReason}`,
    `• Problème exprimé (client) : ${structured.customerProblem}`,
    structured.questionsAsked.length > 0
      ? `• Questions déjà posées par l'IA : ${structured.questionsAsked.join(" | ").slice(0, 240)}`
      : null,
    structured.answersObtained.length > 0
      ? `• Réponses déjà apportées : ${structured.answersObtained.join(" | ").slice(0, 240)}`
      : null,
    structured.confirmedFacts.length > 0
      ? `• Faits confirmés (Entreprise / Connaissances) : ${structured.confirmedFacts.join(" · ").slice(0, 280)}`
      : null,
    structured.customerStatements.length > 1
      ? `• Éléments communiqués par le client (à vérifier) : ${structured.customerStatements.slice(1).join(" · ").slice(0, 260)}`
      : null,
    structured.attachmentFindings.length > 0
      ? `• Pièces jointes analysées : ${structured.attachmentFindings
          .map((a) => `${a.fileName} (${a.documentType}) — ${a.summary}`)
          .join(" ; ")
          .slice(0, 280)}`
      : null,
    structured.missingInfo.length > 0
      ? `• Informations manquantes : ${structured.missingInfo.join(" · ").slice(0, 240)}`
      : null,
    structured.aiHypotheses.length > 0
      ? `• Hypothèses IA (non vérifiées) : ${structured.aiHypotheses.join(" · ").slice(0, 200)}`
      : null,
    `• Raison du transfert : ${structured.handoffReason}`,
    `• Action recommandée : ${structured.recommendedAction}`,
  ].filter(Boolean);

  return {
    structured,
    formattedText: noteLines.join("\n"),
  };
}

async function listEligibleSupervisors(dbPrisma, workspaceId, targetRole = null) {
  const roles =
    String(targetRole || "").toUpperCase() === "ADMIN"
      ? [ROLES.OWNER, ROLES.ADMIN]
      : SUPERVISOR_ROLES;
  return dbPrisma.membership
    .findMany({
      where: { workspaceId, status: "ACTIVE", role: { in: roles } },
      select: { userId: true, role: true },
      take: 15,
    })
    .catch(() => []);
}

/**
 * Records non-blocking AI activity supervision state when AI answers a customer message.
 * Notifies supervisors ONCE when AI starts handling a conversation (never per message!).
 */
export async function recordAiConversationActivity(
  {
    workspaceId,
    conversationId,
    customerName = "Client",
    aiAutoReplyCount = 1,
    isFirstReply = false,
    category = "Général",
    replyPreview = null,
  },
  deps = {}
) {
  const dbPrisma = deps.prisma || prisma;
  const pubPulseFn = deps.publishPulseEventFn || publishPulseEvent;
  const pubPublicFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  const notifyFn = deps.createAndDispatchNotificationFn || createAndDispatchNotification;
  const auditFn = deps.recordAuditFn || recordWorkspaceActivitySafe;

  const nowIso = new Date().toISOString();
  try {
    const existing = await dbPrisma.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: { aiSupervisionState: true, assignedAgentId: true, status: true },
    });
    if (!existing) return null;

    const prevSup = safeStateObj(existing.aiSupervisionState);
    const nextSup = {
      ...prevSup,
      supervisionStatus: existing.assignedAgentId
        ? AI_SUPERVISION_STATES.HUMAN_ASSIGNED
        : AI_SUPERVISION_STATES.AI_ACTIVE,
      aiStartedAt: prevSup.aiStartedAt || nowIso,
      aiLastReplyAt: nowIso,
    };

    await dbPrisma.conversation.update({
      where: { id: conversationId },
      data: { aiSupervisionState: nextSup },
    });

    await pubPulseFn(workspaceId, {
      type: PULSE_EVENT_TYPES.AI_SUPERVISION_UPDATED,
      conversationId,
      supervisionStatus: nextSup.supervisionStatus,
      aiActive: nextSup.supervisionStatus === AI_SUPERVISION_STATES.AI_ACTIVE,
      aiPaused: false,
      aiAutoReplyCount,
      assignedAgentId: existing.assignedAgentId || null,
      status: existing.status,
    }).catch(() => {});

    if (isFirstReply && !prevSup.aiStartedAt) {
      await auditFn(null, {
        workspaceId,
        actorType: "SYSTEM",
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.AI_CONVERSATION_STARTED,
        entityType: "CONVERSATION",
        entityId: conversationId,
        severity: "INFO",
        source: "AI_SUPERVISION",
        idempotencyKey: `ai-conv-started:${workspaceId}:${conversationId}`,
        details: {
          customerName,
          category,
          aiAutoReplyCount,
        },
      }).catch(() => {});

      // Single informative notification to supervisors (deduplicated per conversation)
      const supervisors = await listEligibleSupervisors(dbPrisma, workspaceId);
      for (const sup of supervisors) {
        await notifyFn({
          workspaceId,
          userId: sup.userId,
          type: NOTIFICATION_TYPES.AI_CONVERSATION_STARTED,
          category: "AI_ACTIVITY",
          severity: "INFO",
          title: `IA active · ${customerName}`,
          body: replyPreview
            ? `L'assistant IA a démarré la prise en charge : ${String(replyPreview).slice(0, 120)}`
            : `L'assistant IA a démarré le traitement de la conversation avec ${customerName}.`,
          actorName: "Assistant Zalisk",
          entityType: "CONVERSATION",
          entityId: conversationId,
          conversationId,
          pulseNodeId: conversationId,
          actionUrl: `/app/conversations?id=${encodeURIComponent(conversationId)}`,
          requiresToast: false,
          dedupeKey: `ai-started:${workspaceId}:${conversationId}:${sup.userId}`,
          metadata: {
            supervisionStatus: AI_SUPERVISION_STATES.AI_ACTIVE,
            aiActive: true,
          },
        }).catch(() => {});
      }
    }

    return nextSup;
  } catch (err) {
    logger.warn(`[AISupervision] Erreur non bloquante recordAiConversationActivity: ${err.message}`);
    return null;
  }
}

/**
 * Selects the best eligible human candidate via Balanced Assignment and proposes the handoff
 * WITHOUT forcibly assigning the conversation before confirmation (distinction agent pressenti vs affecté).
 * If no candidate is eligible, places the conversation cleanly in WAITING_ASSIGNMENT and alerts supervisors.
 */
export async function proposeHandoffToCandidate(
  {
    workspaceId,
    conversationId,
    category = null,
    targetRole = null,
    reasonCode = "HUMAN_HANDOFF_REQUIRED",
    reasonLabel = "Intervention d'un conseiller requise.",
    summaryPreview = null,
    structuredSummary = null,
    internalNoteMessageId = null,
    customerName = "Client",
    excludeUserIds = [],
    isSensitive = false,
    dedupeNonce = null,
    source = "COPILOT_ENGINE",
  },
  deps = {}
) {
  const dbPrisma = deps.prisma || prisma;
  const lockFn = deps.runWithAssignmentLockFn || runWithWorkspaceAssignmentLock;
  const findCandidateFn = deps.findBestBalancedCandidateFn || findBestBalancedCandidate;
  const pubPulseFn = deps.publishPulseEventFn || publishPulseEvent;
  const pubPublicFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  const notifyFn = deps.createAndDispatchNotificationFn || createAndDispatchNotification;
  const auditFn = deps.recordAuditFn || recordWorkspaceActivitySafe;
  const invalidateCacheFn = deps.invalidateWorkspaceDataCacheFn || invalidateWorkspaceDataCache;

  const proposalId = `prop_${crypto.randomBytes(8).toString("hex")}`;
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + HANDOFF_PROPOSAL_TTL_MS).toISOString();

  const txResult = await lockFn(workspaceId, null, async (tx) => {
    const conv = await tx.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: {
        id: true,
        workspaceId: true,
        assignedAgentId: true,
        customerName: true,
        category: true,
        status: true,
        aiSupervisionState: true,
      },
    });

    if (!conv) {
      return { outcome: "CONVERSATION_NOT_FOUND" };
    }

    if (conv.assignedAgentId) {
      return {
        outcome: "ALREADY_ASSIGNED",
        assignedAgentId: conv.assignedAgentId,
      };
    }

    const prevSup = safeStateObj(conv.aiSupervisionState);
    const prevDeclined = Array.isArray(prevSup.handoff?.declinedAgentIds)
      ? prevSup.handoff.declinedAgentIds
      : [];
    const mergedExcluded = [...new Set([...prevDeclined, ...(excludeUserIds || [])].filter(Boolean))];

    const candidateRes = await findCandidateFn({
      workspaceId,
      category: category || conv.category,
      targetRole,
      excludeUserIds: mergedExcluded,
      requireOnlinePresence: true,
      db: tx,
    });

    const effectiveCustomerName = customerName || conv.customerName || "Client";

    if (candidateRes?.candidate) {
      const cand = candidateRes.candidate;
      const nextSup = {
        ...prevSup,
        supervisionStatus: AI_SUPERVISION_STATES.HANDOFF_PROPOSED,
        aiEndedAt: nowIso,
        handoff: {
          proposalId,
          status: "PENDING",
          proposedAgentId: cand.userId,
          proposedAgentName: cand.userName,
          proposedAt: nowIso,
          expiresAt: expiresAtIso,
          reasonCode,
          reasonLabel,
          targetRole: candidateRes.targetRole || targetRole || null,
          declinedAgentIds: mergedExcluded,
          summaryPreview: summaryPreview || reasonLabel,
          internalNoteMessageId: internalNoteMessageId || prevSup.handoff?.internalNoteMessageId || null,
          structuredSummary: structuredSummary || prevSup.handoff?.structuredSummary || null,
        },
      };

      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          aiPaused: true,
          aiPausedReason: reasonCode,
          status: "WAITING_ASSIGNMENT",
          aiSupervisionState: nextSup,
          lastMessageAt: now,
        },
      });

      await auditFn(tx, {
        workspaceId,
        actorType: "SYSTEM",
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.AI_HANDOFF_PROPOSED,
        entityType: "CONVERSATION",
        entityId: conv.id,
        severity: isSensitive ? "WARNING" : "INFO",
        source,
        idempotencyKey: `ai-handoff-proposed:${workspaceId}:${conv.id}:${cand.userId}:${dedupeNonce || proposalId}`,
        details: {
          proposalId,
          proposedAgentId: cand.userId,
          proposedAgentName: cand.userName,
          reasonCode,
          targetRole: candidateRes.targetRole || targetRole || null,
          customerName: effectiveCustomerName,
          declinedCount: mergedExcluded.length,
        },
        triggerRelay: false,
      }).catch(() => {});

      return {
        outcome: "PROPOSED",
        proposalId,
        proposedAgentId: cand.userId,
        proposedAgentName: cand.userName,
        targetRole: candidateRes.targetRole || targetRole || null,
        customerName: effectiveCustomerName,
        category: conv.category || category || "Général",
        supervisionState: nextSup,
      };
    }

    // No candidate available -> keep conversation safely queued in WAITING_ASSIGNMENT
    const nextSup = {
      ...prevSup,
      supervisionStatus: AI_SUPERVISION_STATES.WAITING_ASSIGNMENT,
      aiEndedAt: nowIso,
      handoff: {
        proposalId: null,
        status: "WAITING_QUEUE",
        proposedAgentId: null,
        proposedAgentName: null,
        proposedAt: null,
        expiresAt: null,
        reasonCode,
        reasonLabel,
        noCandidateReason: candidateRes?.reason || "NO_AVAILABLE_AGENTS",
        targetRole: candidateRes?.targetRole || targetRole || null,
        declinedAgentIds: mergedExcluded,
        summaryPreview: summaryPreview || reasonLabel,
        internalNoteMessageId: internalNoteMessageId || prevSup.handoff?.internalNoteMessageId || null,
        structuredSummary: structuredSummary || prevSup.handoff?.structuredSummary || null,
      },
    };

    await tx.conversation.update({
      where: { id: conv.id },
      data: {
        aiPaused: true,
        aiPausedReason: reasonCode,
        status: "WAITING_ASSIGNMENT",
        aiSupervisionState: nextSup,
        lastMessageAt: now,
      },
    });

    await auditFn(tx, {
      workspaceId,
      actorType: "SYSTEM",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.AI_HANDOFF_NO_CANDIDATE,
      entityType: "CONVERSATION",
      entityId: conv.id,
      severity: "WARNING",
      source,
      idempotencyKey: `ai-handoff-nocand:${workspaceId}:${conv.id}:${dedupeNonce || now.getTime()}`,
      details: {
        reasonCode,
        noCandidateReason: candidateRes?.reason || "NO_AVAILABLE_AGENTS",
        targetRole: candidateRes?.targetRole || targetRole || null,
        customerName: effectiveCustomerName,
        declinedCount: mergedExcluded.length,
      },
      triggerRelay: false,
    }).catch(() => {});

    return {
      outcome: "WAITING_QUEUE",
      proposedAgentId: null,
      proposedAgentName: null,
      noCandidateReason: candidateRes?.reason || "NO_AVAILABLE_AGENTS",
      targetRole: candidateRes?.targetRole || targetRole || null,
      customerName: effectiveCustomerName,
      category: conv.category || category || "Général",
      supervisionState: nextSup,
    };
  });

  if (txResult.outcome === "CONVERSATION_NOT_FOUND" || txResult.outcome === "ALREADY_ASSIGNED") {
    return txResult;
  }

  triggerAuditRelayAsync(workspaceId);
  const nonce = dedupeNonce || txResult.proposalId || String(now.getTime());

  // Non-blocking SSE + Notifications dispatch (failures NEVER corrupt conversation state)
  if (txResult.outcome === "PROPOSED") {
    await pubPublicFn(conversationId, {
      type: "HANDOFF_STATUS",
      phase: "SEARCHING_ADVISOR",
      advisorFirstName: null,
    }).catch(() => {});

    await pubPulseFn(workspaceId, {
      type: PULSE_EVENT_TYPES.AI_HANDOFF_PROPOSED,
      conversationId,
      proposalId: txResult.proposalId,
      proposedAgentId: txResult.proposedAgentId,
      proposedAgentName: txResult.proposedAgentName,
      assignedAgentId: null,
      aiPaused: true,
      aiPausedReason: reasonCode,
      supervisionStatus: AI_SUPERVISION_STATES.HANDOFF_PROPOSED,
      status: "WAITING_ASSIGNMENT",
      customerName: txResult.customerName,
      category: txResult.category,
      reasonLabel,
    }).catch(() => {});

    await pubPulseFn(workspaceId, {
      type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
      conversationId,
      assignedAgentId: null,
      aiPaused: true,
      aiPausedReason: reasonCode,
      status: "WAITING_ASSIGNMENT",
      aiSupervisionState: txResult.supervisionState,
    }).catch(() => {});

    // Notify proposed candidate (clearly marked roleStatus: "PROPOSED", NOT assigned!)
    await notifyFn({
      workspaceId,
      userId: txResult.proposedAgentId,
      type: NOTIFICATION_TYPES.AI_HANDOFF_PROPOSED,
      category: "HUMAN_INTERVENTION",
      severity: isSensitive ? "CRITICAL" : "WARNING",
      title: `Reprise proposée · ${txResult.customerName}`,
      body: summaryPreview || reasonLabel,
      actorName: "Assistant Zalisk",
      entityType: "CONVERSATION",
      entityId: conversationId,
      conversationId,
      pulseNodeId: conversationId,
      actionUrl: `/app/conversations?id=${encodeURIComponent(conversationId)}`,
      requiresToast: true,
      dedupeKey: `ai-prop:${workspaceId}:${conversationId}:${txResult.proposedAgentId}:${nonce}`,
      metadata: {
        proposalId: txResult.proposalId,
        roleStatus: "PROPOSED",
        aiPaused: true,
        reasonCode,
        reasonLabel,
        summaryPreview: summaryPreview || reasonLabel,
        internalNoteMessageId,
      },
    }).catch(() => {});

    // If sensitive situation (payment, refund, critical dispute), also alert supervisors
    if (isSensitive) {
      const supervisors = await listEligibleSupervisors(dbPrisma, workspaceId, txResult.targetRole);
      for (const sup of supervisors) {
        if (sup.userId === txResult.proposedAgentId) continue;
        await notifyFn({
          workspaceId,
          userId: sup.userId,
          type: NOTIFICATION_TYPES.AI_SENSITIVE_ALERT,
          category: "CRITICAL_ALERT",
          severity: "CRITICAL",
          title: `Situation sensible · ${txResult.customerName}`,
          body: `${reasonLabel} — Pressenti : ${txResult.proposedAgentName}.`,
          actorName: "Assistant Zalisk",
          entityType: "CONVERSATION",
          entityId: conversationId,
          conversationId,
          pulseNodeId: conversationId,
          actionUrl: `/app/conversations?id=${encodeURIComponent(conversationId)}`,
          requiresToast: true,
          dedupeKey: `ai-sensitive:${workspaceId}:${conversationId}:${sup.userId}:${nonce}`,
          metadata: {
            reasonCode,
            proposedAgentId: txResult.proposedAgentId,
            proposedAgentName: txResult.proposedAgentName,
            criticalNonDismissable: true,
          },
        }).catch(() => {});
      }
    }
  } else if (txResult.outcome === "WAITING_QUEUE") {
    await pubPublicFn(conversationId, {
      type: "HANDOFF_STATUS",
      phase: "WAITING_OFFLINE",
      advisorFirstName: null,
    }).catch(() => {});

    await pubPulseFn(workspaceId, {
      type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
      conversationId,
      assignedAgentId: null,
      aiPaused: true,
      aiPausedReason: reasonCode,
      status: "WAITING_ASSIGNMENT",
      aiSupervisionState: txResult.supervisionState,
    }).catch(() => {});

    const supervisors = await listEligibleSupervisors(dbPrisma, workspaceId, txResult.targetRole);
    for (const sup of supervisors) {
      await notifyFn({
        workspaceId,
        userId: sup.userId,
        type: NOTIFICATION_TYPES.AI_HANDOFF_NO_CANDIDATE,
        category: "CRITICAL_ALERT",
        severity: isSensitive ? "CRITICAL" : "WARNING",
        title: `Aucun conseiller disponible · ${txResult.customerName}`,
        body: summaryPreview || `${reasonLabel} — Conversation placée en file d'attente.`,
        actorName: "Assistant Zalisk",
        entityType: "CONVERSATION",
        entityId: conversationId,
        conversationId,
        pulseNodeId: conversationId,
        actionUrl: `/app/conversations?id=${encodeURIComponent(conversationId)}`,
        requiresToast: true,
        dedupeKey: `ai-nocand:${workspaceId}:${conversationId}:${sup.userId}:${nonce}`,
        metadata: {
          reasonCode,
          noCandidateReason: txResult.noCandidateReason,
          targetRole: txResult.targetRole,
          unassigned: true,
          criticalNonDismissable: true,
        },
      }).catch(() => {});
    }
  }

  await invalidateCacheFn(workspaceId).catch(() => {});
  return txResult;
}

/**
 * Atomic human takeover of a conversation from AI (explicit "Prendre la main" or accepting a proposal).
 * - Enforces strict RBAC (READ_ONLY share or unauthorized AGENT is strictly rejected with 403).
 * - Prevents simultaneous takeover by two agents via `pg_advisory_xact_lock` (409 Conflict on race).
 * - Immediately sets `aiPaused: true` so any in-flight AI generation aborts in `verifyStillAuthorizedToSend()`.
 */
export async function takeOverConversationFromAi(
  {
    workspaceId,
    conversationId,
    userId,
    userRole = null,
    mode = "MANUAL_TAKEOVER", // "MANUAL_TAKEOVER" | "ACCEPT_PROPOSAL"
    reason = null,
  },
  deps = {}
) {
  const dbPrisma = deps.prisma || prisma;
  const lockFn = deps.runWithAssignmentLockFn || runWithWorkspaceAssignmentLock;
  const pubPulseFn = deps.publishPulseEventFn || publishPulseEvent;
  const pubPublicFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  const notifyFn = deps.createAndDispatchNotificationFn || createAndDispatchNotification;
  const auditFn = deps.recordAuditFn || recordWorkspaceActivitySafe;
  const invalidateCacheFn = deps.invalidateWorkspaceDataCacheFn || invalidateWorkspaceDataCache;

  const membership = await dbPrisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
  });

  if (!membership || membership.status !== "ACTIVE") {
    const err = new Error("Accès refusé à cet espace de travail.");
    err.status = 403;
    throw err;
  }

  const effectiveRole = membership.role || userRole;
  const isSupervisor = SUPERVISOR_ROLES.includes(effectiveRole);
  const actorName = formatUserName(membership.user);
  const advisorFirstName =
    (membership.user?.firstName && String(membership.user.firstName).trim()) ||
    actorName.split(/\s+/)[0] ||
    "Un conseiller";
  const now = new Date();
  const nowIso = now.toISOString();

  const txResult = await lockFn(workspaceId, null, async (tx) => {
    const conv = await tx.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      include: {
        assignedAgent: { select: { id: true, firstName: true, lastName: true, email: true } },
        shares: {
          where: {
            agentId: userId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { id: true, accessLevel: true },
          take: 1,
        },
      },
    });

    if (!conv) {
      const err = new Error("Conversation introuvable.");
      err.status = 404;
      throw err;
    }

    if (conv.status === "RESOLVED" || conv.status === "CLOSED") {
      const err = new Error("Impossible de reprendre une conversation résolue ou clôturée.");
      err.status = 400;
      throw err;
    }

    const prevSup = safeStateObj(conv.aiSupervisionState);
    const prevHandoff = safeStateObj(prevSup.handoff);
    const isPendingCandidate =
      !conv.assignedAgentId &&
      prevHandoff.status === "PENDING" &&
      String(prevHandoff.proposedAgentId || "") === String(userId);
    const share = conv.shares?.[0] || null;

    // Strict permission enforcement BEFORE any state change
    if (mode === "ACCEPT_PROPOSAL") {
      if (!isPendingCandidate && !isSupervisor) {
        const err = new Error("Aucune proposition de reprise active ne vous est adressée pour cette conversation.");
        err.status = 403;
        throw err;
      }
    } else {
      const hasTakeoverPerm = hasWorkspacePermission(membership, PERMISSIONS.AI_CONVERSATIONS_TAKEOVER);
      const canTakeOver =
        isSupervisor ||
        isPendingCandidate ||
        hasTakeoverPerm ||
        share?.accessLevel === "CONTRIBUTE";

      if (!canTakeOver) {
        const err = new Error(
          share?.accessLevel === "READ_ONLY"
            ? "Action non autorisée : votre accès sur cette conversation est en lecture seule."
            : "Vous n'avez pas l'autorisation de prendre la main sur cette conversation."
        );
        err.status = 403;
        throw err;
      }
    }

    // Atomic concurrency guard: NEVER allow two agents to take over simultaneously
    if (conv.assignedAgentId && conv.assignedAgentId !== userId) {
      const holderName = formatUserName(conv.assignedAgent);
      const err = new Error(`Cette conversation est déjà prise en charge par ${holderName}.`);
      err.status = 409;
      err.code = "CONVERSATION_ALREADY_TAKEN_OVER";
      throw err;
    }

    // If AGENT accepting a proposal, verify capacity limit isn't exceeded
    if (!isSupervisor && !conv.assignedAgentId) {
      const profile = await tx.agentProfile.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
        select: { id: true, maxCapacity: true, availability: true },
      });
      if (profile) {
        const activeLoad = await tx.conversation.count({
          where: {
            workspaceId,
            assignedAgentId: userId,
            status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
          },
        });
        const cap = Math.max(1, Number(profile.maxCapacity) || 10);
        if (activeLoad >= cap) {
          const err = new Error(
            `Capacité maximale atteinte (${activeLoad}/${cap} conversations actives).`
          );
          err.status = 409;
          err.code = "AGENT_CAPACITY_REACHED";
          throw err;
        }
        await tx.agentProfile.update({
          where: { id: profile.id },
          data: { lastAssignedAt: now },
        });
      }
    }

    const previousProposedAgentId =
      prevHandoff.status === "PENDING" && prevHandoff.proposedAgentId !== userId
        ? prevHandoff.proposedAgentId
        : null;

    const nextHandoffStatus =
      mode === "ACCEPT_PROPOSAL" || isPendingCandidate
        ? "ACCEPTED"
        : prevHandoff.status === "PENDING"
          ? "SUPERSEDED"
          : prevHandoff.status || "NONE";

    const nextSup = {
      ...prevSup,
      supervisionStatus: AI_SUPERVISION_STATES.HUMAN_ASSIGNED,
      aiEndedAt: prevSup.aiEndedAt || nowIso,
      handoff: {
        ...prevHandoff,
        status: nextHandoffStatus,
        acceptedById: mode === "ACCEPT_PROPOSAL" || isPendingCandidate ? userId : prevHandoff.acceptedById || null,
        acceptedAt: mode === "ACCEPT_PROPOSAL" || isPendingCandidate ? nowIso : prevHandoff.acceptedAt || null,
      },
      humanTakeover: {
        byUserId: userId,
        byUserName: actorName,
        at: nowIso,
        mode: isPendingCandidate ? "ACCEPT_PROPOSAL" : mode,
        reason: reason || null,
      },
    };

    const updatedConv = await tx.conversation.update({
      where: { id: conv.id },
      data: {
        assignedAgentId: userId,
        aiPaused: true,
        aiPausedReason: "HUMAN_TAKEOVER",
        status: "ACTIVE",
        aiSupervisionState: nextSup,
        lastMessageAt: now,
      },
      include: {
        assignedAgent: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    // Clean anonymized customer-visible system timeline event when a human advisor joins from AI/waiting room
    let joinedSystemMsg = null;
    if (!conv.assignedAgentId) {
      joinedSystemMsg = await tx.conversationMessage.create({
        data: {
          conversationId: conv.id,
          senderId: userId,
          senderType: "SYSTEM",
          senderName: "Système",
          content: "Un conseiller a rejoint la conversation.",
          isInternalNote: false,
        },
      });
    }

    if (!conv.assignedAgentId) {
      await tx.conversationAssignment.create({
        data: {
          conversationId: conv.id,
          previousAgentId: null,
          newAgentId: userId,
          assignedById: userId,
          reason:
            mode === "ACCEPT_PROPOSAL" || isPendingCandidate
              ? "AI_HANDOFF_ACCEPTED"
              : reason || "AI_HUMAN_TAKEOVER",
        },
      });
    }

    const auditAction =
      mode === "ACCEPT_PROPOSAL" || isPendingCandidate
        ? AUDIT_ACTIONS.AI_HANDOFF_ACCEPTED
        : AUDIT_ACTIONS.AI_HUMAN_TAKEOVER;

    await auditFn(tx, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "CONVERSATION",
      action: auditAction,
      entityType: "CONVERSATION",
      entityId: conv.id,
      severity: "INFO",
      source: "WEB_APP",
      previousValue: {
        assignedAgentId: conv.assignedAgentId,
        aiPaused: Boolean(conv.aiPaused),
        status: conv.status,
      },
      newValue: {
        assignedAgentId: userId,
        aiPaused: true,
        status: "ACTIVE",
      },
      details: {
        customerName: conv.customerName,
        assignedAgentName: actorName,
        mode: isPendingCandidate ? "ACCEPT_PROPOSAL" : mode,
        proposalId: prevHandoff.proposalId || null,
      },
      triggerRelay: false,
    }).catch(() => {});

    return {
      conversation: updatedConv,
      joinedSystemMsg,
      previousProposedAgentId,
      proposalId: prevHandoff.proposalId || null,
      effectiveMode: isPendingCandidate ? "ACCEPT_PROPOSAL" : mode,
      supervisionState: nextSup,
    };
  });

  triggerAuditRelayAsync(workspaceId);

  // Real-time customer chat notification: anonymized advisor joined + transition divider
  const pubPublicTakeoverFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  await pubPublicTakeoverFn(conversationId, {
    type: "HANDOFF_STATUS",
    phase: "ADVISOR_JOINED",
    advisorFirstName: null,
  }).catch(() => {});

  if (txResult.joinedSystemMsg) {
    await pubPublicTakeoverFn(conversationId, {
      type: "MESSAGE_CREATED",
      messageId: txResult.joinedSystemMsg.id,
      senderType: "SYSTEM",
      senderName: "Système",
      content: txResult.joinedSystemMsg.content,
      replyTo: null,
      attachments: [],
      createdAt: txResult.joinedSystemMsg.createdAt,
    }).catch(() => {});
  }

  const eventType =
    txResult.effectiveMode === "ACCEPT_PROPOSAL"
      ? PULSE_EVENT_TYPES.AI_HANDOFF_ACCEPTED
      : PULSE_EVENT_TYPES.AI_HUMAN_TAKEOVER;

  await pubPulseFn(workspaceId, {
    type: eventType,
    conversationId,
    assignedAgentId: userId,
    assignedAgentName: actorName,
    aiPaused: true,
    aiPausedReason: "HUMAN_TAKEOVER",
    supervisionStatus: AI_SUPERVISION_STATES.HUMAN_ASSIGNED,
    status: "ACTIVE",
    customerName: txResult.conversation.customerName,
  }).catch(() => {});

  await pubPulseFn(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_ASSIGNED,
    conversationId,
    customerName: txResult.conversation.customerName,
    category: txResult.conversation.category || "Général",
    assignedAgentId: userId,
    assignedAgentName: actorName,
    reason: txResult.effectiveMode,
  }).catch(() => {});

  await pubPulseFn(workspaceId, {
    type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
    conversationId,
    assignedAgentId: userId,
    assignedAgentName: actorName,
    aiPaused: true,
    aiPausedReason: "HUMAN_TAKEOVER",
    status: "ACTIVE",
    aiSupervisionState: txResult.supervisionState,
  }).catch(() => {});

  // Notify supervisors of accepted/taken over handoff (excluding the acting user)
  const supervisors = await listEligibleSupervisors(dbPrisma, workspaceId);
  for (const sup of supervisors) {
    if (sup.userId === userId) continue;
    await notifyFn({
      workspaceId,
      userId: sup.userId,
      type:
        txResult.effectiveMode === "ACCEPT_PROPOSAL"
          ? NOTIFICATION_TYPES.AI_HANDOFF_ACCEPTED
          : NOTIFICATION_TYPES.AI_HUMAN_TAKEOVER,
      category: "HUMAN_INTERVENTION",
      severity: "INFO",
      title:
        txResult.effectiveMode === "ACCEPT_PROPOSAL"
          ? `Reprise acceptée · ${txResult.conversation.customerName}`
          : `Reprise manuelle IA · ${txResult.conversation.customerName}`,
      body: `${actorName} a pris en charge la conversation avec ${txResult.conversation.customerName}.`,
      actorUserId: userId,
      actorName,
      entityType: "CONVERSATION",
      entityId: conversationId,
      conversationId,
      pulseNodeId: conversationId,
      actionUrl: `/app/conversations?id=${encodeURIComponent(conversationId)}`,
      requiresToast: false,
      dedupeKey: `ai-takeover:${workspaceId}:${conversationId}:${userId}:${sup.userId}:${txResult.proposalId || "manual"}`,
      metadata: {
        assignedAgentId: userId,
        assignedAgentName: actorName,
        mode: txResult.effectiveMode,
      },
    }).catch(() => {});
  }

  await invalidateCacheFn(workspaceId).catch(() => {});

  return {
    conversation: txResult.conversation,
    aiSupervision: computeConversationSupervisionSnapshot(txResult.conversation, {
      viewerUserId: userId,
      viewerRole: effectiveRole,
      viewerMembership: membership,
    }),
  };
}

/**
 * Declines a pending handoff proposal for the current candidate and immediately
 * triggers Balanced Assignment to search for the next eligible candidate (or queues cleanly).
 */
export async function declineHandoffProposal(
  { workspaceId, conversationId, userId, userRole = null, reason = null },
  deps = {}
) {
  const dbPrisma = deps.prisma || prisma;
  const lockFn = deps.runWithAssignmentLockFn || runWithWorkspaceAssignmentLock;
  const pubPulseFn = deps.publishPulseEventFn || publishPulseEvent;
  const pubPublicFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  const notifyFn = deps.createAndDispatchNotificationFn || createAndDispatchNotification;
  const auditFn = deps.recordAuditFn || recordWorkspaceActivitySafe;

  const membership = await dbPrisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    include: {
      user: { select: { id: true, firstName: true, lastName: true, email: true } },
    },
  });

  if (!membership || membership.status !== "ACTIVE") {
    const err = new Error("Accès refusé à cet espace de travail.");
    err.status = 403;
    throw err;
  }

  const actorName = formatUserName(membership.user);
  const nowIso = new Date().toISOString();

  const declineMeta = await lockFn(workspaceId, null, async (tx) => {
    const conv = await tx.conversation.findFirst({
      where: { id: conversationId, workspaceId },
      select: {
        id: true,
        workspaceId: true,
        assignedAgentId: true,
        customerName: true,
        category: true,
        aiPausedReason: true,
        aiSupervisionState: true,
      },
    });

    if (!conv) {
      const err = new Error("Conversation introuvable.");
      err.status = 404;
      throw err;
    }

    if (conv.assignedAgentId) {
      const err = new Error("Cette conversation est déjà attribuée à un conseiller.");
      err.status = 409;
      throw err;
    }

    const prevSup = safeStateObj(conv.aiSupervisionState);
    const prevHandoff = safeStateObj(prevSup.handoff);
    if (
      prevHandoff.status !== "PENDING" ||
      String(prevHandoff.proposedAgentId || "") !== String(userId)
    ) {
      const err = new Error("Aucune proposition de reprise active ne vous est adressée.");
      err.status = 403;
      throw err;
    }

    const declinedAgentIds = [
      ...new Set([...(prevHandoff.declinedAgentIds || []), userId]),
    ];

    const updatedSup = {
      ...prevSup,
      supervisionStatus: AI_SUPERVISION_STATES.WAITING_ASSIGNMENT,
      handoff: {
        ...prevHandoff,
        status: "DECLINED",
        proposedAgentId: null,
        proposedAgentName: null,
        declinedAt: nowIso,
        declinedById: userId,
        declineReason: reason || null,
        declinedAgentIds,
      },
    };

    await tx.conversation.update({
      where: { id: conv.id },
      data: {
        aiSupervisionState: updatedSup,
        status: "WAITING_ASSIGNMENT",
      },
    });

    await auditFn(tx, {
      workspaceId,
      userId,
      actorType: "HUMAN",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.AI_HANDOFF_DECLINED,
      entityType: "CONVERSATION",
      entityId: conv.id,
      severity: "INFO",
      source: "WEB_APP",
      details: {
        customerName: conv.customerName,
        declinedByName: actorName,
        proposalId: prevHandoff.proposalId || null,
        reason: reason || null,
        declinedCount: declinedAgentIds.length,
      },
      triggerRelay: false,
    }).catch(() => {});

    return {
      customerName: conv.customerName,
      category: conv.category,
      targetRole: prevHandoff.targetRole || null,
      reasonCode: prevHandoff.reasonCode || conv.aiPausedReason || "HUMAN_HANDOFF_REQUIRED",
      reasonLabel: prevHandoff.reasonLabel || "Relais conseiller requis",
      summaryPreview: prevHandoff.summaryPreview || null,
      structuredSummary: prevHandoff.structuredSummary || null,
      internalNoteMessageId: prevHandoff.internalNoteMessageId || null,
      declinedAgentIds,
      proposalId: prevHandoff.proposalId || null,
    };
  });

  triggerAuditRelayAsync(workspaceId);

  await pubPulseFn(workspaceId, {
    type: PULSE_EVENT_TYPES.AI_HANDOFF_DECLINED,
    conversationId,
    declinedById: userId,
    declinedByName: actorName,
    customerName: declineMeta.customerName,
  }).catch(() => {});

  // Notify supervisors of the decline (non-blocking)
  const supervisors = await listEligibleSupervisors(dbPrisma, workspaceId, declineMeta.targetRole);
  for (const sup of supervisors) {
    if (sup.userId === userId) continue;
    await notifyFn({
      workspaceId,
      userId: sup.userId,
      type: NOTIFICATION_TYPES.AI_HANDOFF_DECLINED,
      category: "HUMAN_INTERVENTION",
      severity: "INFO",
      title: `Reprise déclinée · ${declineMeta.customerName}`,
      body: `${actorName} a décliné la reprise — recherche d'un autre conseiller en cours.`,
      actorUserId: userId,
      actorName,
      entityType: "CONVERSATION",
      entityId: conversationId,
      conversationId,
      pulseNodeId: conversationId,
      actionUrl: `/app/conversations?id=${encodeURIComponent(conversationId)}`,
      requiresToast: false,
      dedupeKey: `ai-declined:${workspaceId}:${conversationId}:${userId}:${declineMeta.proposalId || Date.now()}`,
      metadata: {
        declinedById: userId,
        declinedByName: actorName,
      },
    }).catch(() => {});
  }

  // Immediately search for the next best available candidate excluding declined agents
  const nextProposal = await proposeHandoffToCandidate(
    {
      workspaceId,
      conversationId,
      category: declineMeta.category,
      targetRole: declineMeta.targetRole,
      reasonCode: declineMeta.reasonCode,
      reasonLabel: declineMeta.reasonLabel,
      summaryPreview: declineMeta.summaryPreview,
      structuredSummary: declineMeta.structuredSummary,
      internalNoteMessageId: declineMeta.internalNoteMessageId,
      customerName: declineMeta.customerName,
      excludeUserIds: declineMeta.declinedAgentIds,
      dedupeNonce: `repropose-${declineMeta.declinedAgentIds.length}-${Date.now()}`,
      source: "AI_HANDOFF_FALLBACK",
    },
    deps
  );

  return {
    declinedById: userId,
    nextProposal,
  };
}
