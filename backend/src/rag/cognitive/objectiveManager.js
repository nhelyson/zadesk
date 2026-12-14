import crypto from "crypto";

/**
 * Multi-Objective State Manager for Zalisk Cognitive Brain.
 *
 * Maintains independent, structured objectives inside a single conversation
 * without conflating an objective with a Ticket.
 */

export const OBJECTIVE_STATES = Object.freeze({
  DETECTED: "DETECTED",
  UNDERSTANDING: "UNDERSTANDING",
  WAITING_INFORMATION: "WAITING_INFORMATION",
  READY: "READY",
  IN_PROGRESS: "IN_PROGRESS",
  WAITING_EXTERNAL: "WAITING_EXTERNAL",
  WAITING_HUMAN: "WAITING_HUMAN",
  COMPLETED: "COMPLETED",
  BLOCKED: "BLOCKED",
  CANCELLED: "CANCELLED",
});

export const HUMAN_CONTROL_MODES = Object.freeze({
  NONE: "NONE",
  CONSULTATION: "CONSULTATION",
  VALIDATION: "VALIDATION",
  OBJECTIVE_TAKEOVER: "OBJECTIVE_TAKEOVER",
  CONVERSATION_TAKEOVER: "CONVERSATION_TAKEOVER",
});

export const AUTHORIZATION_LEVELS = Object.freeze({
  AUTHORIZED: "AUTHORIZED",
  REQUIRES_HUMAN_VALIDATION: "REQUIRES_HUMAN_VALIDATION",
  FORBIDDEN: "FORBIDDEN",
});

const TERMINAL_STATES = new Set([
  OBJECTIVE_STATES.COMPLETED,
  OBJECTIVE_STATES.CANCELLED,
]);

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const OBJECTIVE_DETECTORS = [
  {
    intent: "INFO_HOURS_OR_AGENCY",
    category: "general_info",
    label: "Horaires ou localisation d'agence",
    requiresTicketProposal: false,
    defaultAuth: AUTHORIZATION_LEVELS.AUTHORIZED,
    pattern:
      /\b(horaire\w*|heure\w*\s+d'?ouverture|ouvert\w*|ferm[eé]\w*|agence\w*|adresse\w*|etablissement\w*|succursale\w*|ou\s+etes[\s-]vous)\b/i,
  },
  {
    intent: "DEFECTIVE_PRODUCT_OR_INCIDENT",
    category: "complaints",
    label: "Signalement produit défectueux ou incident",
    requiresTicketProposal: true,
    defaultAuth: AUTHORIZATION_LEVELS.REQUIRES_HUMAN_VALIDATION,
    pattern:
      /\b(defectueu\w*|en\s+panne|cass[eé]\w*|ne\s+marche\s+plus|ne\s+fonctionne\s+plus|abim[eé]\w*|ecran\s+fissur\w*|telephone\s+defectueu\w*|produit\s+defectueu\w*|sav|reparation|panne)\b/i,
  },
  {
    intent: "EXISTING_CASE_FOLLOWUP",
    category: "general_info",
    label: "Suivi d'un dossier ou d'une ancienne réclamation",
    requiresTicketProposal: false,
    defaultAuth: AUTHORIZATION_LEVELS.AUTHORIZED,
    pattern:
      /\b(suivi|suivre|ancienne?\s+reclamation|ancien\s+dossier|dossier\s+existant|statut\s+de\s+ma|ou\s+en\s+est\s+(?:ma|mon|le)|tk-\d+|reference\s+de\s+(?:mon|ma)\s+(?:dossier|ticket|reclamation))\b/i,
  },
  {
    intent: "PAYMENT_OR_BILLING",
    category: "payments",
    label: "Vérification de paiement ou facturation",
    requiresTicketProposal: true,
    defaultAuth: AUTHORIZATION_LEVELS.REQUIRES_HUMAN_VALIDATION,
    pattern:
      /\b(paiement|payer|virement|facture|recu\s+de\s+paiement|mobile\s+money|prelevement|debite|transaction)\b/i,
  },
  {
    intent: "REFUND_OR_RETURN",
    category: "refunds",
    label: "Demande de remboursement ou retour",
    requiresTicketProposal: true,
    defaultAuth: AUTHORIZATION_LEVELS.REQUIRES_HUMAN_VALIDATION,
    pattern: /\b(remboursement|rembourser|avoir|retourner|echanger|annuler\s+ma\s+commande)\b/i,
  },
  {
    intent: "COMMERCIAL_CONDITIONS",
    category: "delivery_conditions",
    label: "Conditions commerciales, tarifs ou livraison",
    requiresTicketProposal: false,
    defaultAuth: AUTHORIZATION_LEVELS.AUTHORIZED,
    pattern:
      /\b(tarif\w*|prix|cout|livraison|delai\w*|garantie\w*|reduction\w*|remise\w*|condition\w*\s+commerciale\w*|offre\w*)\b/i,
  },
];

function extractTicketRef(text) {
  const m = String(text || "").match(/\b(TK-\d{3,10})\b/i);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Splits a multi-part customer message into candidate segments and detects
 * all independent objectives without duplicating active ones.
 */
export function detectObjectivesFromMessage(messageText) {
  const raw = String(messageText || "").trim();
  if (!raw) return [];

  const norm = normalizeText(raw);
  const detected = [];
  const seenIntents = new Set();
  const ticketRef = extractTicketRef(raw);

  for (const detector of OBJECTIVE_DETECTORS) {
    if (detector.pattern.test(norm) && !seenIntents.has(detector.intent)) {
      seenIntents.add(detector.intent);
      const missingInfo = [];
      if (detector.intent === "DEFECTIVE_PRODUCT_OR_INCIDENT") {
        if (!/\b(modele|reference|serie|numero|facture|date)\b/i.test(norm)) {
          missingInfo.push("Référence/modèle du produit ou détail de la panne");
        }
      }
      if (detector.intent === "EXISTING_CASE_FOLLOWUP" && !ticketRef) {
        missingInfo.push("Référence du dossier (ex. TK-...) ou e-mail associé");
      }

      detected.push({
        intent: detector.intent,
        category: detector.category,
        label: detector.label,
        requiresTicketProposal: detector.requiresTicketProposal,
        authorizationLevel: detector.defaultAuth,
        clientStatement: raw.slice(0, 320),
        ticketReferenceMentioned: ticketRef,
        missingInfo,
      });
    }
  }

  // Fallback generic objective if nothing specific matched
  if (detected.length === 0) {
    detected.push({
      intent: "GENERAL_INQUIRY",
      category: "general_info",
      label: "Demande client générale",
      requiresTicketProposal: false,
      authorizationLevel: AUTHORIZATION_LEVELS.AUTHORIZED,
      clientStatement: raw.slice(0, 320),
      ticketReferenceMentioned: ticketRef,
      missingInfo: [],
    });
  }

  return detected;
}

export function createInitialCognitiveBrainState() {
  return {
    version: 1,
    conversationControl: HUMAN_CONTROL_MODES.NONE,
    conversationControllerAgentId: null,
    objectives: [],
    processedEventIds: [],
    lastEventAt: null,
    lastEvaluatedAt: null,
  };
}

export function normalizeCognitiveBrainState(raw) {
  const base = createInitialCognitiveBrainState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  return {
    version: 1,
    conversationControl: Object.values(HUMAN_CONTROL_MODES).includes(raw.conversationControl)
      ? raw.conversationControl
      : HUMAN_CONTROL_MODES.NONE,
    conversationControllerAgentId: raw.conversationControllerAgentId || null,
    objectives: Array.isArray(raw.objectives) ? raw.objectives.slice(0, 20) : [],
    processedEventIds: Array.isArray(raw.processedEventIds)
      ? raw.processedEventIds.slice(-100)
      : [],
    lastEventAt: raw.lastEventAt || null,
    lastEvaluatedAt: raw.lastEvaluatedAt || null,
  };
}

/**
 * Merges newly detected objectives into the existing conversation cognitive state.
 * - Never duplicates an already active objective with the same intent.
 * - Appends new client statements without promoting them to verified facts.
 */
export function mergeDetectedObjectives(brainState, detectedList, { triggerEvent = "CUSTOMER_MESSAGE" } = {}) {
  const state = normalizeCognitiveBrainState(brainState);
  const nowIso = new Date().toISOString();
  const createdIds = [];
  const updatedIds = [];

  for (const det of detectedList) {
    const existing = state.objectives.find(
      (obj) => obj.intent === det.intent && !TERMINAL_STATES.has(obj.status)
    );

    if (existing) {
      if (det.clientStatement && !existing.clientStatements.includes(det.clientStatement)) {
        existing.clientStatements = [...existing.clientStatements.slice(-4), det.clientStatement];
      }
      if (det.ticketReferenceMentioned && !existing.linkedTicketReference) {
        existing.linkedTicketReference = det.ticketReferenceMentioned;
        existing.missingInfo = (existing.missingInfo || []).filter(
          (m) => !/reference/i.test(normalizeText(m))
        );
      }
      existing.lastTriggerEvent = triggerEvent;
      existing.lastEvaluatedAt = nowIso;
      updatedIds.push(existing.id);
    } else {
      const id = `obj_${crypto.randomBytes(5).toString("hex")}`;
      state.objectives.push({
        id,
        intent: det.intent,
        category: det.category,
        label: det.label,
        status: OBJECTIVE_STATES.DETECTED,
        verifiedFacts: [],
        clientStatements: det.clientStatement ? [det.clientStatement] : [],
        hypotheses: [],
        missingInfo: Array.isArray(det.missingInfo) ? [...det.missingInfo] : [],
        sources: [],
        dependencies: [],
        strategy: det.requiresTicketProposal
          ? "QUALIFY_AND_PROPOSE_TICKET"
          : "ANSWER_FROM_AUTHORIZED_SOURCES",
        nextAction: det.missingInfo?.length > 0 ? "REQUEST_INFORMATION" : "EVALUATE_SOURCES",
        authorizationLevel: det.authorizationLevel || AUTHORIZATION_LEVELS.AUTHORIZED,
        executionStatus: "PENDING",
        humanControl: HUMAN_CONTROL_MODES.NONE,
        assignedAgentId: null,
        requiresTicketProposal: Boolean(det.requiresTicketProposal),
        linkedTicketId: null,
        linkedTicketReference: det.ticketReferenceMentioned || null,
        linkedEstablishmentId: null,
        lastTriggerEvent: triggerEvent,
        lastEvaluatedAt: nowIso,
        createdAt: nowIso,
      });
      createdIds.push(id);
    }
  }

  state.lastEvaluatedAt = nowIso;
  return { state, createdIds, updatedIds };
}

/**
 * Checks whether AI is allowed to act autonomously on a specific objective.
 * Respects both conversation-level takeover and per-objective takeover (Scenario 5).
 */
export function canAiActOnObjective(brainState, objective) {
  const state = normalizeCognitiveBrainState(brainState);
  if (state.conversationControl === HUMAN_CONTROL_MODES.CONVERSATION_TAKEOVER) {
    return { allowed: false, reason: "CONVERSATION_TAKEOVER_ACTIVE" };
  }
  if (!objective) {
    return { allowed: false, reason: "OBJECTIVE_NOT_FOUND" };
  }
  if (TERMINAL_STATES.has(objective.status)) {
    return { allowed: false, reason: `OBJECTIVE_${objective.status}` };
  }
  if (objective.humanControl === HUMAN_CONTROL_MODES.OBJECTIVE_TAKEOVER) {
    return { allowed: false, reason: "OBJECTIVE_TAKEN_OVER_BY_HUMAN" };
  }
  if (objective.humanControl === HUMAN_CONTROL_MODES.VALIDATION) {
    return { allowed: false, reason: "WAITING_HUMAN_VALIDATION" };
  }
  if (objective.authorizationLevel === AUTHORIZATION_LEVELS.FORBIDDEN) {
    return { allowed: false, reason: "OPERATION_FORBIDDEN" };
  }
  return { allowed: true, reason: null };
}
