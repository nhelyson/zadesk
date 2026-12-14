import { COPILOT_AUTONOMY_MODES, RAG_DECISION_STATUS } from "../ragConfig.js";

/**
 * Normalizes text for deterministic explicit-human-request matching (shared across Copilot & Automation).
 */
function normalizeHumanRequestText(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Detects an explicit customer request to speak with a human advisor.
 */
export function detectExplicitHumanRequest(customerMessage) {
  const norm = normalizeHumanRequestText(customerMessage);
  if (!norm || norm.length < 4) return false;

  const patterns = [
    /\bparler\s+a\s+(un\s+)?(humain|conseiller|agent|operateur|responsable|quelqu'?un|vrai\w*)\b/,
    /\b(passez|passer|transfere\w*|mettez|mettre)(?:[\s-]+moi)?\s+(a\s+|en\s+relation\s+avec\s+|avec\s+)?(un\s+|une\s+)?(humain|conseiller|conseillere|agent|operateur|responsable)\b/,
    /\b(je\s+veux|je\s+souhaite|j'?aimerais|besoin\s+d'?)\s*(parler\s+a\s+)?(un\s+|une\s+)?(humain|conseiller|conseillere|agent|personne\s+reelle)\b/,
    /\b(pas\s+un\s+(robot|bot)|pas\s+une\s+ia|arrete\s+le\s+bot|vrai\s+conseiller|service\s+client\s+humain)\b/,
    /\b(un\s+conseiller|une\s+conseillere|un\s+agent|un\s+humain)\s+(svp|s'?il\s+vous\s+plait|merci|maintenant)\b/,
    /\b(talk|speak)\s+to\s+(a\s+)?(human|agent|representative|person)\b/,
  ];

  return patterns.some((rx) => rx.test(norm));
}

/**
 * Progressive autonomy architecture for Zalisk Conversations AI.
 *
 * Supported tiers:
 * - `COPILOT` (default for all workspaces): strictly MANUAL_AGENT_ONLY, NEVER auto-sends.
 * - `CONTROLLED_AUTOMATION` (opt-in per workspace by OWNER/ADMIN):
 *     Intent-driven Conversational Agent (ANSWER / CLARIFY / HANDOFF) connected to live
 *     PostgreSQL business data + MongoDB RAG documents + Vision analyses, guarded by hard
 *     circuit breakers (global suspension, Human Takeover, sensitive payment/dispute block,
 *     explicit human request, clarification cap, anti-loop ceiling, idempotency).
 * - `ADVANCED_AUTONOMY`: locked ("À venir") in this release.
 */

export const ACTIVE_AUTONOMY_MODE = COPILOT_AUTONOMY_MODES.COPILOT;

export const ENABLED_AUTONOMY_MODES = Object.freeze([
  COPILOT_AUTONOMY_MODES.COPILOT,
  COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
]);

export const ADVANCED_AUTONOMY_GOVERNANCE = Object.freeze({
  allowedActionClasses: Object.freeze([
    "READ_ONLY_BUSINESS_LOOKUP",
    "STRUCTURED_TICKET_ENRICHMENT",
    "INTERNAL_TAG_AND_ROUTING_SUGGESTION",
  ]),
  humanApprovalRequiredClasses: Object.freeze([
    "PAYMENT_CONFIRMATION",
    "REFUND_EXECUTION",
    "ACCOUNT_UNLOCK_OR_CREDENTIAL_CHANGE",
    "COMMERCIAL_EXCEPTION_OR_DISCOUNT",
    "LEGAL_OR_FINANCIAL_DISPUTE_RESOLUTION",
  ]),
  mandatorySupervisionControls: Object.freeze([
    "EXPLICIT_HUMAN_APPROVAL_GATE",
    "VERIFIED_TRANSACTIONAL_CONNECTORS",
    "PER_ACTION_IDEMPOTENCY_AND_ROLLBACK",
    "INSTANT_WORKSPACE_KILL_SWITCH",
    "IMMUTABLE_ACTION_AUDIT_TRAIL",
  ]),
});

/**
 * Evaluates real runtime prerequisites before allowing OWNER/ADMIN to enable CONTROLLED_AUTOMATION.
 */
export function evaluateControlledAutomationReadiness({
  ragEnabled = false,
  visionEnabled = false,
  cloudflareConfigured = false,
  mongoConfigured = false,
} = {}) {
  const blockingReasons = [];
  if (!cloudflareConfigured) {
    blockingReasons.push("Identifiants Cloudflare Workers AI non configurés côté serveur.");
  }
  if (!ragEnabled && !visionEnabled) {
    blockingReasons.push("Aucun module IA actif côté serveur (RAG_ENABLED et VISION_ENABLED sont désactivés).");
  }
  if (ragEnabled && !mongoConfigured) {
    blockingReasons.push("RAG_ENABLED est actif mais MONGODB_RAG_URI n'est pas configuré.");
  }

  return {
    ready: blockingReasons.length === 0,
    blockingReasons,
    checks: {
      cloudflareConfigured: Boolean(cloudflareConfigured),
      ragEnabled: Boolean(ragEnabled),
      visionEnabled: Boolean(visionEnabled),
      mongoConfigured: Boolean(mongoConfigured),
      aiModuleEnabled: Boolean(ragEnabled || visionEnabled),
    },
  };
}

/**
 * Evaluates formal readiness of ADVANCED_AUTONOMY.
 * Remains strictly locked (`unlockAllowed: false`) until verified transactional connectors
 * and human-approval execution gates exist and pass end-to-end validation.
 */
export function evaluateAdvancedAutonomyReadiness({
  transactionalConnectorsVerified = false,
  humanApprovalWorkflowVerified = false,
  actionExecutionSandboxVerified = false,
} = {}) {
  const missingPrerequisites = [];
  if (!transactionalConnectorsVerified) {
    missingPrerequisites.push("TRANSACTIONAL_CONNECTORS_NOT_INTEGRATED");
  }
  if (!humanApprovalWorkflowVerified) {
    missingPrerequisites.push("HUMAN_APPROVAL_WORKFLOW_NOT_IMPLEMENTED");
  }
  if (!actionExecutionSandboxVerified) {
    missingPrerequisites.push("ACTION_EXECUTION_SANDBOX_NOT_VERIFIED");
  }

  return {
    mode: COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY,
    unlockAllowed: false, // Hard release lock until transactional action architecture is built & verified
    missingPrerequisites,
    governance: ADVANCED_AUTONOMY_GOVERNANCE,
  };
}

export const AUTONOMY_MODE_SPECS = Object.freeze({
  [COPILOT_AUTONOMY_MODES.COPILOT]: Object.freeze({
    mode: COPILOT_AUTONOMY_MODES.COPILOT,
    enabledInRelease: true,
    allowAutoSend: false,
    executionPolicy: "MANUAL_AGENT_ONLY",
    label: "Mode Copilote",
    description:
      "L'assistant analyse et prépare une réponse ; un conseiller humain valide toujours avant l'envoi.",
  }),
  [COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION]: Object.freeze({
    mode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
    enabledInRelease: true,
    allowAutoSend: true,
    executionPolicy: "AUTO_SEND_GUARDED",
    label: "Agent IA autonome (contrôlé)",
    description:
      "L'agent répond directement aux clients à partir des données métier et documents de l'entreprise, clarifie si nécessaire, et transfère avec résumé à un conseiller libre dès qu'une intervention humaine est requise.",
  }),
  [COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY]: Object.freeze({
    mode: COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY,
    enabledInRelease: false,
    allowAutoSend: false,
    executionPolicy: "NOT_ACTIVABLE_YET",
    label: "Autonomie avancée (bientôt)",
    description:
      "Actions métier multi-étapes automatisées (non activable dans cette version).",
  }),
});

/**
 * Resolves the effective autonomy policy for a workspace.
 * - `COPILOT` -> `allowAutoSend: false`, `executionPolicy: "MANUAL_AGENT_ONLY"`
 * - `CONTROLLED_AUTOMATION` -> `allowAutoSend: true`, `executionPolicy: "AUTO_SEND_GUARDED"`
 * - `ADVANCED_AUTONOMY` or unknown -> clamped safely to `COPILOT` (`allowAutoSend: false`)
 */
export function resolveConversationAutonomyPolicy(requestedMode = ACTIVE_AUTONOMY_MODE) {
  const isRequestedKnown = Object.values(COPILOT_AUTONOMY_MODES).includes(requestedMode);
  const candidateSpec = isRequestedKnown ? AUTONOMY_MODE_SPECS[requestedMode] : null;
  const effectiveSpec =
    candidateSpec && candidateSpec.enabledInRelease
      ? candidateSpec
      : AUTONOMY_MODE_SPECS[COPILOT_AUTONOMY_MODES.COPILOT];

  return {
    effectiveMode: effectiveSpec.mode,
    requestedMode: isRequestedKnown ? requestedMode : ACTIVE_AUTONOMY_MODE,
    allowAutoSend: Boolean(effectiveSpec.allowAutoSend),
    executionPolicy: effectiveSpec.executionPolicy,
    futureModesPrepared: [COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY],
  };
}

/**
 * Evaluates execution eligibility from an Agent decision and live conversation state.
 * Guarantees ZERO automatic message publication whenever mode is `COPILOT`, the workspace
 * agent is suspended, the conversation is paused by a human, or any security breaker trips.
 */
export function evaluateExecutionDirective({
  requestedMode = ACTIVE_AUTONOMY_MODE,
  agentSuspended = false,
  decisionStatus,
  requiresHuman = false,
  hasSensitiveAttachment = false,
  proposalKind = null,
  isGroundedInDocs = false,
  isGroundedInCompanyData = false,
  isConversational = false,
  aiPaused = false,
  aiAutoReplyCount = 0,
  maxConsecutiveAutoReplies = 6,
  aiClarificationCount = 0,
  maxClarificationTurns = 2,
  aiDiagnosticSent = false,
  autoSendDiagnosticOnMissingDocs = true,
  autoSendClarifications = true,
  explicitHumanRequest = false,
} = {}) {
  const policy = resolveConversationAutonomyPolicy(requestedMode);

  const humanInterventionLevel =
    requiresHuman ||
    hasSensitiveAttachment ||
    explicitHumanRequest ||
    decisionStatus === RAG_DECISION_STATUS.HUMAN_HANDOFF ||
    decisionStatus === RAG_DECISION_STATUS.UNAVAILABLE
      ? "REQUIRED"
      : decisionStatus === RAG_DECISION_STATUS.NEEDS_CLARIFICATION
        ? "RECOMMENDED"
        : "OPTIONAL";

  // Hard invariant 1: COPILOT mode NEVER auto-sends.
  if (!policy.allowAutoSend) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: false,
      executionAction: "PROPOSE_TO_AGENT",
      humanInterventionLevel,
    };
  }

  // Hard invariant 2: Workspace-wide global suspension kill-switch
  if (agentSuspended) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: false,
      executionAction: "AGENT_SUSPENDED",
      humanInterventionLevel,
    };
  }

  // Hard invariant 3: AI paused on this thread (Human Takeover or manual pause)
  if (aiPaused) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: false,
      executionAction: "PAUSED_BY_HUMAN",
      humanInterventionLevel,
    };
  }

  // Hard invariant 4: Explicit human request, sensitive attachment/holding draft,
  // unavailability, or safety turn ceiling -> immediate handoff with summary.
  const turnCap = Math.max(1, Math.min(12, Number(maxConsecutiveAutoReplies) || 6));
  const clarifCap = Math.max(1, Math.min(4, Number(maxClarificationTurns) || 2));
  const effectiveClarifCount = Math.max(
    Number(aiClarificationCount || 0),
    aiDiagnosticSent ? 1 : 0
  );

  if (
    explicitHumanRequest ||
    hasSensitiveAttachment ||
    proposalKind === "HOLDING_DRAFT" ||
    decisionStatus === RAG_DECISION_STATUS.UNAVAILABLE ||
    Number(aiAutoReplyCount || 0) >= turnCap
  ) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: false,
      executionAction: "AUTO_HANDOFF_TO_HUMAN",
      humanInterventionLevel: "REQUIRED",
    };
  }

  // Safe auto-send 1 (ANSWER): Verified company data, verified documents, or conversational/capability
  if (
    decisionStatus === RAG_DECISION_STATUS.ANSWERED &&
    (isGroundedInDocs || isGroundedInCompanyData || isConversational)
  ) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: true,
      executionAction: "AUTO_SEND_REPLY",
      humanInterventionLevel: "OPTIONAL",
    };
  }

  // Safe auto-send 2 (CLARIFY): Multi-turn clarification within configured clarification budget
  if (
    decisionStatus === RAG_DECISION_STATUS.NEEDS_CLARIFICATION &&
    autoSendClarifications &&
    effectiveClarifCount < clarifCap
  ) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: true,
      executionAction: "AUTO_SEND_CLARIFICATION",
      humanInterventionLevel: "RECOMMENDED",
    };
  }

  // Safe auto-send 3 (Option A diagnostic fallback when no company/doc context answered):
  if (
    decisionStatus === RAG_DECISION_STATUS.HUMAN_HANDOFF &&
    proposalKind === "GENERAL_DRAFT" &&
    autoSendDiagnosticOnMissingDocs &&
    !aiDiagnosticSent &&
    effectiveClarifCount < clarifCap
  ) {
    return {
      autonomyMode: policy.effectiveMode,
      canAutoSend: true,
      executionAction: "AUTO_SEND_DIAGNOSTIC",
      humanInterventionLevel: "RECOMMENDED",
    };
  }

  // Otherwise (true HANDOFF decision, clarification cap reached, or category HUMAN_HANDOFF):
  return {
    autonomyMode: policy.effectiveMode,
    canAutoSend: false,
    executionAction: "AUTO_HANDOFF_TO_HUMAN",
    humanInterventionLevel: "REQUIRED",
  };
}
