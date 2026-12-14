import { prisma } from "../../lib/prisma.js";
import { queueManager, QUEUE_NAMES } from "../../queues/queueManager.js";
import { logger } from "../../utils/logger.js";
import {
  publishPublicChatEvent,
  publishPulseEvent,
  PULSE_EVENT_TYPES,
} from "../../services/pulseEventService.js";
import {
  AUDIT_ACTIONS,
  recordWorkspaceActivitySafe,
} from "../../services/activityAuditService.js";
import {
  OBJECTIVE_STATES,
  HUMAN_CONTROL_MODES,
  AUTHORIZATION_LEVELS,
  detectObjectivesFromMessage,
  mergeDetectedObjectives,
  normalizeCognitiveBrainState,
  canAiActOnObjective,
} from "./objectiveManager.js";
import {
  resolveDocumentarySources,
  SOURCE_PRIORITY_TIERS,
} from "./sourceConflictResolver.js";

export const COGNITIVE_EVENT_JOB_NAME = "COGNITIVE_EVENT";

export const COGNITIVE_EVENT_TYPES = Object.freeze({
  CUSTOMER_MESSAGE: "CUSTOMER_MESSAGE",
  TICKET_PROPOSAL_VALIDATED: "TICKET_PROPOSAL_VALIDATED",
  TICKET_PROPOSAL_REJECTED: "TICKET_PROPOSAL_REJECTED",
  TICKET_STATUS_CHANGED: "TICKET_STATUS_CHANGED",
  PAYMENT_CONFIRMED: "PAYMENT_CONFIRMED",
  PAYMENT_FAILED: "PAYMENT_FAILED",
  EXTERNAL_OP_FAILED: "EXTERNAL_OP_FAILED",
  SLA_REMINDER_DUE: "SLA_REMINDER_DUE",
  ESTABLISHMENT_UPDATED: "ESTABLISHMENT_UPDATED",
  DOCUMENT_UPDATED: "DOCUMENT_UPDATED",
  AGENCY_ARRIVAL_RECORDED: "AGENCY_ARRIVAL_RECORDED",
  AGENT_OBJECTIVE_TAKEOVER: "AGENT_OBJECTIVE_TAKEOVER",
  AGENT_CONVERSATION_TAKEOVER: "AGENT_CONVERSATION_TAKEOVER",
  AGENT_RELEASED_CONTROL: "AGENT_RELEASED_CONTROL",
});

export const DEFAULT_PROACTIVITY_CONFIG = Object.freeze({
  internal: true, // Level 1: analyze events, update objectives, prepare next steps (no customer message)
  operational: false, // Level 2: internal operations (lookup tickets, notify agents, prep)
  relational: false, // Level 3: proactively message customer when authorized & verified
});

export function normalizeProactivityConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    internal: typeof src.internal === "boolean" ? src.internal : DEFAULT_PROACTIVITY_CONFIG.internal,
    operational:
      typeof src.operational === "boolean" ? src.operational : DEFAULT_PROACTIVITY_CONFIG.operational,
    relational:
      typeof src.relational === "boolean" ? src.relational : DEFAULT_PROACTIVITY_CONFIG.relational,
  };
}

function safeObj(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

/**
 * Evaluates a customer message through the 7-step cognitive loop:
 * 1. Perception (multi-objective detection)
 * 2. Context construction (verified facts vs client statements)
 * 3. Documentary grounding & conflict resolution (multi-tenant safe)
 * 4. Diagnosis & Strategy selection per objective
 * 5. Respecting human control per objective
 * 6. Persistence in Conversation.aiSupervisionState.cognitiveBrain (zero Prisma migration)
 */
export async function evaluateCognitiveTurn(
  {
    workspaceId,
    conversationId,
    customerMessage,
    existingBrainState = null,
    documentarySources = [],
    existingTickets = [],
    establishments = [],
    autonomyMode = "COPILOT",
  },
  deps = {}
) {
  const dbPrisma = deps.prisma || prisma;
  const nowIso = new Date().toISOString();

  // 1. Perception: detect all independent objectives in this message
  const detected = detectObjectivesFromMessage(customerMessage);
  const { state, createdIds, updatedIds } = mergeDetectedObjectives(existingBrainState, detected, {
    triggerEvent: COGNITIVE_EVENT_TYPES.CUSTOMER_MESSAGE,
  });

  // 2. Documentary grounding & conflict resolution (strict workspace isolation)
  const sourceResolution = resolveDocumentarySources({
    workspaceId,
    sources: documentarySources,
  });

  const objectiveDecisions = [];

  for (const obj of state.objectives) {
    if (obj.status === OBJECTIVE_STATES.COMPLETED || obj.status === OBJECTIVE_STATES.CANCELLED) {
      continue;
    }

    // 3. Respect human control priority (Scenario 5)
    const controlCheck = canAiActOnObjective(state, obj);
    if (!controlCheck.allowed) {
      objectiveDecisions.push({
        objectiveId: obj.id,
        intent: obj.intent,
        status: obj.status,
        action: "SKIPPED_HUMAN_CONTROL",
        reason: controlCheck.reason,
      });
      continue;
    }

    // 4. Diagnose & choose strategy per objective
    if (sourceResolution.hasUnresolvedConflict && obj.intent === "INFO_HOURS_OR_AGENCY") {
      obj.status = OBJECTIVE_STATES.WAITING_HUMAN;
      obj.strategy = "SUSPEND_CONFLICTING_CLAIM";
      obj.nextAction = "REQUEST_HUMAN_SOURCE_VALIDATION";
      obj.humanControl = HUMAN_CONTROL_MODES.VALIDATION;
      obj.lastEvaluatedAt = nowIso;
      objectiveDecisions.push({
        objectiveId: obj.id,
        intent: obj.intent,
        status: obj.status,
        action: "SUSPENDED_DUE_TO_SOURCE_CONFLICT",
        conflicts: sourceResolution.unresolvedConflicts,
      });
      continue;
    }

    if (obj.intent === "INFO_HOURS_OR_AGENCY") {
      const hasEstHours =
        Array.isArray(establishments) && establishments.some((e) => e.isActive !== false && e.openingHours);
      const hasDocHours = sourceResolution.applicableSources.some((s) =>
        /\d{1,2}\s*[h:]/i.test(String(s.text || s.content || ""))
      );
      if (hasEstHours || hasDocHours) {
        obj.status = OBJECTIVE_STATES.READY;
        obj.strategy = "ANSWER_FROM_AUTHORIZED_SOURCES";
        obj.nextAction = "SEND_GROUNDED_ANSWER";
        obj.sources = sourceResolution.applicableSources.slice(0, 4).map((s) => ({
          sourceId: s.sourceId || s.id || "company_record",
          title: s.title || "Source autorisée",
          version: s.version ?? null,
        }));
      } else {
        obj.status = OBJECTIVE_STATES.WAITING_HUMAN;
        obj.strategy = "ACKNOWLEDGE_MISSING_SOURCE";
        obj.nextAction = "ESCALATE_MISSING_INFO";
      }
    } else if (obj.intent === "EXISTING_CASE_FOLLOWUP") {
      const matchedTicket = Array.isArray(existingTickets)
        ? existingTickets.find(
            (t) =>
              (obj.linkedTicketReference &&
                String(t.reference || "").toUpperCase() === obj.linkedTicketReference) ||
              t.conversationId === conversationId
          )
        : null;

      if (matchedTicket) {
        obj.linkedTicketId = matchedTicket.id;
        obj.linkedTicketReference = matchedTicket.reference;
        obj.status = OBJECTIVE_STATES.READY;
        obj.strategy = "REPORT_VERIFIED_TICKET_STATUS";
        obj.nextAction = "SHARE_TICKET_STATUS";
        if (!obj.verifiedFacts.some((f) => f.key === "ticket_status")) {
          obj.verifiedFacts.push({
            key: "ticket_status",
            value: `${matchedTicket.reference} (${matchedTicket.status})`,
            source: "POSTGRES_TICKET",
            verifiedAt: nowIso,
          });
        }
      } else {
        obj.status = OBJECTIVE_STATES.WAITING_INFORMATION;
        obj.strategy = "COLLECT_CASE_REFERENCE";
        obj.nextAction = "ASK_TICKET_REFERENCE_OR_EMAIL";
      }
    } else if (obj.requiresTicketProposal) {
      // Never auto-create a ticket; prepare proposal for human validation
      obj.authorizationLevel = AUTHORIZATION_LEVELS.REQUIRES_HUMAN_VALIDATION;
      if (obj.missingInfo && obj.missingInfo.length > 0) {
        obj.status = OBJECTIVE_STATES.WAITING_INFORMATION;
        obj.strategy = "QUALIFY_BEFORE_TICKET_PROPOSAL";
        obj.nextAction = "ASK_MISSING_DETAILS";
      } else {
        obj.status = OBJECTIVE_STATES.WAITING_HUMAN;
        obj.humanControl = HUMAN_CONTROL_MODES.VALIDATION;
        obj.strategy = "PREPARE_TICKET_PROPOSAL";
        obj.nextAction = "AWAIT_AGENT_TICKET_VALIDATION";
      }
    } else if (!sourceResolution.hasUsableEvidence) {
      obj.status = OBJECTIVE_STATES.WAITING_HUMAN;
      obj.strategy = "ACKNOWLEDGE_MISSING_SOURCE";
      obj.nextAction = "REQUEST_CLARIFICATION_OR_AGENT";
    } else {
      obj.status = OBJECTIVE_STATES.READY;
      obj.strategy = "ANSWER_FROM_AUTHORIZED_SOURCES";
      obj.nextAction = "SEND_GROUNDED_ANSWER";
      obj.sources = sourceResolution.applicableSources.slice(0, 4).map((s) => ({
        sourceId: s.sourceId || s.id || "rag_source",
        title: s.title || "Document autorisé",
        version: s.version ?? null,
      }));
    }

    obj.lastEvaluatedAt = nowIso;
    objectiveDecisions.push({
      objectiveId: obj.id,
      intent: obj.intent,
      status: obj.status,
      strategy: obj.strategy,
      nextAction: obj.nextAction,
      authorizationLevel: obj.authorizationLevel,
    });
  }

  // Persist into Conversation.aiSupervisionState.cognitiveBrain when conversationId & prisma available
  if (conversationId && dbPrisma?.conversation && !deps.skipPersist) {
    try {
      const conv = await dbPrisma.conversation.findFirst({
        where: { id: conversationId, workspaceId },
        select: { aiSupervisionState: true },
      });
      if (conv) {
        const currentSup = safeObj(conv.aiSupervisionState);
        await dbPrisma.conversation.update({
          where: { id: conversationId },
          data: {
            aiSupervisionState: {
              ...currentSup,
              cognitiveBrain: state,
            },
          },
        });
      }
    } catch (err) {
      logger.warn("[CognitiveBrain] Failed to persist cognitive state (non-blocking):", err?.message);
    }
  }

  return {
    brainState: state,
    createdObjectiveIds: createdIds,
    updatedObjectiveIds: updatedIds,
    sourceResolution,
    objectiveDecisions,
    autonomyMode,
  };
}

/**
 * Event-driven, idempotent processor for business, ticket, agent, temporal and technical events.
 * Strictly respects:
 * - Idempotency via eventId (Scenario 9)
 * - Relevance filtering (Scenario 8)
 * - 3 configurable proactivity levels (internal, operational, relational)
 * - Human control priority (Scenario 5)
 * - Verification of external operation results (Scenarios 6 & 11)
 */
export async function processCognitiveEvent(event, deps = {}) {
  const {
    eventId,
    eventType,
    workspaceId,
    conversationId,
    objectiveId = null,
    payload = {},
    proactivityConfig = DEFAULT_PROACTIVITY_CONFIG,
    autonomyMode = "COPILOT",
  } = event || {};

  if (!eventType || !workspaceId || !conversationId) {
    return { handled: false, reason: "INVALID_EVENT_PAYLOAD" };
  }

  const dbPrisma = deps.prisma || prisma;
  const pubPublicFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  const pubPulseFn = deps.publishPulseEventFn || publishPulseEvent;
  const auditFn = deps.recordAuditFn || recordWorkspaceActivitySafe;
  const proactivity = normalizeProactivityConfig(proactivityConfig);

  // Load current conversation & cognitive state
  const conv = await dbPrisma.conversation.findFirst({
    where: { id: conversationId, workspaceId },
    select: {
      id: true,
      workspaceId: true,
      status: true,
      aiPaused: true,
      assignedAgentId: true,
      customerName: true,
      aiSupervisionState: true,
    },
  });

  if (!conv) {
    return { handled: false, reason: "CONVERSATION_NOT_FOUND" };
  }

  const sup = safeObj(conv.aiSupervisionState);
  const state = normalizeCognitiveBrainState(sup.cognitiveBrain);

  // 1. Strict Idempotency guard (Scenario 9)
  const dedupeId = String(eventId || "").trim();
  if (dedupeId && state.processedEventIds.includes(dedupeId)) {
    return {
      handled: false,
      duplicate: true,
      reason: "DUPLICATE_EVENT_IGNORED",
      brainState: state,
    };
  }

  const nowIso = new Date().toISOString();
  let mutated = false;
  let relevant = false;
  let customerMessageToSend = null;
  const actionsTaken = [];

  // Helper to find target objective(s)
  const findTargetObjective = (predicate) => {
    if (objectiveId) {
      return state.objectives.find((o) => o.id === objectiveId) || null;
    }
    return state.objectives.find(predicate) || null;
  };

  // 2. Route by event category
  if (eventType === COGNITIVE_EVENT_TYPES.AGENT_OBJECTIVE_TAKEOVER) {
    const target = findTargetObjective((o) => o.id === objectiveId || o.intent === payload.intent);
    if (target) {
      relevant = true;
      mutated = true;
      target.humanControl = HUMAN_CONTROL_MODES.OBJECTIVE_TAKEOVER;
      target.assignedAgentId = payload.agentId || null;
      target.status = OBJECTIVE_STATES.IN_PROGRESS;
      target.lastTriggerEvent = eventType;
      target.lastEvaluatedAt = nowIso;
      actionsTaken.push("OBJECTIVE_TAKEN_OVER_BY_AGENT");
    }
  } else if (eventType === COGNITIVE_EVENT_TYPES.AGENT_CONVERSATION_TAKEOVER) {
    relevant = true;
    mutated = true;
    state.conversationControl = HUMAN_CONTROL_MODES.CONVERSATION_TAKEOVER;
    state.conversationControllerAgentId = payload.agentId || null;
    actionsTaken.push("CONVERSATION_TAKEN_OVER_BY_AGENT");
  } else if (eventType === COGNITIVE_EVENT_TYPES.AGENT_RELEASED_CONTROL) {
    relevant = true;
    mutated = true;
    if (objectiveId) {
      const target = findTargetObjective((o) => o.id === objectiveId);
      if (target) {
        target.humanControl = HUMAN_CONTROL_MODES.NONE;
        target.lastTriggerEvent = eventType;
        target.lastEvaluatedAt = nowIso;
      }
    } else {
      state.conversationControl = HUMAN_CONTROL_MODES.NONE;
      state.conversationControllerAgentId = null;
    }
    actionsTaken.push("CONTROL_RELEASED_TO_AI");
  } else if (eventType === COGNITIVE_EVENT_TYPES.TICKET_PROPOSAL_VALIDATED) {
    // Scenario 4: Agent validates AI ticket proposal → wakes up objective
    const target = findTargetObjective(
      (o) =>
        o.requiresTicketProposal ||
        o.humanControl === HUMAN_CONTROL_MODES.VALIDATION ||
        o.status === OBJECTIVE_STATES.WAITING_HUMAN
    );
    if (target) {
      relevant = true;
      mutated = true;
      target.linkedTicketId = payload.ticketId || target.linkedTicketId;
      target.linkedTicketReference = payload.ticketReference || target.linkedTicketReference;
      target.humanControl = HUMAN_CONTROL_MODES.NONE;
      target.status = OBJECTIVE_STATES.IN_PROGRESS;
      target.executionStatus = "TICKET_CREATED_VERIFIED";
      target.nextAction = "TRACK_TICKET_LIFECYCLE";
      target.verifiedFacts.push({
        key: "ticket_created",
        value: payload.ticketReference || payload.ticketId || "Ticket validé",
        source: "AGENT_VALIDATION",
        verifiedAt: nowIso,
      });
      target.lastTriggerEvent = eventType;
      target.lastEvaluatedAt = nowIso;
      actionsTaken.push("OBJECTIVE_WOKEN_ON_TICKET_VALIDATION");
    }
  } else if (eventType === COGNITIVE_EVENT_TYPES.PAYMENT_CONFIRMED) {
    // Scenario 6: Verified payment confirmation from authorized integration
    const target = findTargetObjective(
      (o) => o.intent === "PAYMENT_OR_BILLING" || o.status === OBJECTIVE_STATES.WAITING_EXTERNAL
    );
    if (target) {
      relevant = true;
      mutated = true;
      target.verifiedFacts.push({
        key: "payment_confirmed",
        value: payload.transactionRef || payload.amount || "Confirmé",
        source: payload.provider || "AUTHORIZED_PAYMENT_INTEGRATION",
        verifiedAt: nowIso,
      });
      target.executionStatus = "VERIFIED_SUCCESS";
      target.status = OBJECTIVE_STATES.COMPLETED;
      target.nextAction = "NONE";
      if (target.humanControl === HUMAN_CONTROL_MODES.VALIDATION) {
        target.humanControl = HUMAN_CONTROL_MODES.NONE;
      }
      target.lastTriggerEvent = eventType;
      target.lastEvaluatedAt = nowIso;
      actionsTaken.push("PAYMENT_VERIFIED_OBJECTIVE_COMPLETED");

      const canAct = canAiActOnObjective(state, { ...target, status: OBJECTIVE_STATES.IN_PROGRESS });
      if (
        proactivity.relational &&
        autonomyMode === "CONTROLLED_AUTOMATION" &&
        !conv.aiPaused &&
        canAct.allowed
      ) {
        customerMessageToSend = `Votre paiement${payload.transactionRef ? ` (réf. **${payload.transactionRef}**)` : ""} a bien été confirmé. Votre dossier est désormais à jour.`;
      }
    }
  } else if (
    eventType === COGNITIVE_EVENT_TYPES.EXTERNAL_OP_FAILED ||
    eventType === COGNITIVE_EVENT_TYPES.PAYMENT_FAILED
  ) {
    // Scenario 11: External integration failure — NEVER announce fake success
    const target = findTargetObjective(
      (o) => o.status !== OBJECTIVE_STATES.COMPLETED && o.status !== OBJECTIVE_STATES.CANCELLED
    );
    if (target) {
      relevant = true;
      mutated = true;
      target.executionStatus = "FAILED";
      target.status = payload.retryable
        ? OBJECTIVE_STATES.WAITING_EXTERNAL
        : OBJECTIVE_STATES.WAITING_HUMAN;
      target.nextAction = payload.retryable ? "RETRY_WHEN_AVAILABLE" : "ESCALATE_INTEGRATION_ERROR";
      target.lastTriggerEvent = eventType;
      target.lastEvaluatedAt = nowIso;
      actionsTaken.push(
        payload.retryable ? "EXTERNAL_OP_FAILED_RETRY_SCHEDULED" : "EXTERNAL_OP_FAILED_ESCALATED"
      );
    }
  } else if (eventType === COGNITIVE_EVENT_TYPES.SLA_REMINDER_DUE) {
    // Scenario 7: Temporal proactivity based on configured policy (never invents deadlines)
    const target = findTargetObjective(
      (o) =>
        (payload.ticketId && o.linkedTicketId === payload.ticketId) ||
        (o.status !== OBJECTIVE_STATES.COMPLETED && o.status !== OBJECTIVE_STATES.CANCELLED)
    );
    if (target) {
      relevant = true;
      mutated = true;
      target.lastTriggerEvent = eventType;
      target.lastEvaluatedAt = nowIso;
      actionsTaken.push("SLA_POLICY_EVALUATED");

      const canAct = canAiActOnObjective(state, target);
      if (
        proactivity.relational &&
        autonomyMode === "CONTROLLED_AUTOMATION" &&
        !conv.aiPaused &&
        canAct.allowed &&
        payload.configuredReminderText
      ) {
        customerMessageToSend = String(payload.configuredReminderText).trim();
      } else if (proactivity.operational) {
        actionsTaken.push("AGENT_NOTIFIED_SLA_DUE");
      }
    }
  } else if (eventType === COGNITIVE_EVENT_TYPES.ESTABLISHMENT_UPDATED) {
    // Scenario 8: Irrelevant event filter — only react if an active objective references this establishment
    const estId = String(payload.establishmentId || "");
    const concerned = state.objectives.filter(
      (o) =>
        o.status !== OBJECTIVE_STATES.COMPLETED &&
        o.status !== OBJECTIVE_STATES.CANCELLED &&
        estId &&
        String(o.linkedEstablishmentId || "") === estId
    );
    if (concerned.length > 0) {
      relevant = true;
      mutated = true;
      for (const obj of concerned) {
        obj.lastTriggerEvent = eventType;
        obj.lastEvaluatedAt = nowIso;
        obj.nextAction = "REEVALUATE_WITH_UPDATED_ESTABLISHMENT";
      }
      actionsTaken.push("CONCERNED_OBJECTIVES_REEVALUATED");
    } else {
      relevant = false;
      actionsTaken.push("IRRELEVANT_EVENT_IGNORED");
    }
  } else if (eventType === COGNITIVE_EVENT_TYPES.DOCUMENT_UPDATED) {
    // Scenario 12: New validated version of a document
    const activeObjs = state.objectives.filter(
      (o) => o.status !== OBJECTIVE_STATES.COMPLETED && o.status !== OBJECTIVE_STATES.CANCELLED
    );
    if (activeObjs.length > 0) {
      relevant = true;
      mutated = true;
      for (const obj of activeObjs) {
        obj.lastTriggerEvent = eventType;
        obj.lastEvaluatedAt = nowIso;
        obj.nextAction = "REEVALUATE_WITH_UPDATED_DOCUMENT";
      }
      actionsTaken.push("ACTIVE_OBJECTIVES_MARKED_FOR_DOC_REEVALUATION");
    }
  }

  // Record dedupe id even if irrelevant so repeated identical events remain idempotent
  if (dedupeId) {
    state.processedEventIds = [...state.processedEventIds.slice(-99), dedupeId];
  }
  state.lastEventAt = nowIso;

  // 3. Persist updated cognitive state when mutated or dedupeId recorded
  if ((mutated || dedupeId) && !deps.skipPersist) {
    await dbPrisma.conversation.update({
      where: { id: conversationId },
      data: {
        aiSupervisionState: {
          ...sup,
          cognitiveBrain: state,
        },
      },
    });
  }

  // 4. Level 3 Relational Proactivity: send verified customer message ONLY if authorized & verified
  let sentMessageId = null;
  if (customerMessageToSend && !deps.skipCustomerSend) {
    const createdMsg = await dbPrisma.conversationMessage.create({
      data: {
        conversationId,
        senderId: null,
        senderType: "AI",
        senderName: "Assistant Zalisk",
        content: customerMessageToSend,
        isInternalNote: false,
      },
    });
    sentMessageId = createdMsg.id;
    actionsTaken.push("PROACTIVE_CUSTOMER_MESSAGE_SENT");

    await pubPublicFn(conversationId, {
      type: "MESSAGE_CREATED",
      messageId: createdMsg.id,
      senderType: "AI",
      senderName: "Assistant Zalisk",
      content: customerMessageToSend,
      createdAt: createdMsg.createdAt,
    }).catch(() => {});

    await pubPulseFn(workspaceId, {
      type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
      conversationId,
      messageId: createdMsg.id,
      senderType: "AI",
      senderName: "Assistant Zalisk",
      content: customerMessageToSend,
      contentPreview: customerMessageToSend.slice(0, 120),
      isInternalNote: false,
      assignedAgentId: conv.assignedAgentId,
      customerName: conv.customerName,
    }).catch(() => {});
  }

  if (relevant && auditFn) {
    await auditFn(null, {
      workspaceId,
      actorType: "SYSTEM",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.COPILOT_AUTO_REPLY_SENT || "COGNITIVE_EVENT_PROCESSED",
      entityType: "CONVERSATION",
      entityId: conversationId,
      source: "COGNITIVE_BRAIN",
      idempotencyKey: dedupeId ? `cognitive-evt:${workspaceId}:${dedupeId}` : undefined,
      details: {
        eventType,
        relevant,
        actionsTaken,
        sentMessageId,
      },
    }).catch(() => {});
  }

  return {
    handled: true,
    duplicate: false,
    relevant,
    mutated,
    actionsTaken,
    sentMessageId,
    customerMessageSent: customerMessageToSend,
    brainState: state,
  };
}

/**
 * Enqueues a cognitive event asynchronously onto the existing BullMQ `rag-ingestion` queue.
 * Non-blocking and idempotent via deterministic jobId.
 */
export async function dispatchCognitiveEvent(event) {
  try {
    if (!event?.eventType || !event?.workspaceId || !event?.conversationId) return false;
    const queue = queueManager.getQueue(QUEUE_NAMES.RAG_INGESTION);
    if (!queue) return false;

    const jobId = event.eventId
      ? `cog-${event.workspaceId}-${event.eventId}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120)
      : undefined;

    await queue.add(COGNITIVE_EVENT_JOB_NAME, event, {
      jobId,
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { count: 200 },
      removeOnFail: { count: 200 },
    });
    return true;
  } catch (err) {
    logger.warn("[CognitiveBrain] Non-blocking event dispatch failed:", err?.message);
    return false;
  }
}

export { SOURCE_PRIORITY_TIERS, OBJECTIVE_STATES, HUMAN_CONTROL_MODES, AUTHORIZATION_LEVELS };
