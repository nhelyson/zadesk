import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { cacheService } from "../cache/cacheService.js";
import { env, getRagEnvDiagnostics } from "../config/env.js";
import { COPILOT_AUTONOMY_MODES, RAG_POLICY_DEFAULTS } from "../rag/ragConfig.js";
import { detectPromptInjection } from "../rag/contextBuilder.js";
import {
  ACTIVE_AUTONOMY_MODE,
  AUTONOMY_MODE_SPECS,
  ENABLED_AUTONOMY_MODES,
  evaluateAdvancedAutonomyReadiness,
  evaluateControlledAutomationReadiness,
  resolveConversationAutonomyPolicy,
} from "../rag/copilot/autonomyPolicy.js";
import { invalidateWorkspaceAiCache } from "../rag/copilot/copilotResponseCache.js";
import {
  AUDIT_ACTIONS,
  recordWorkspaceActivitySafe,
} from "./activityAuditService.js";

export const AI_CATEGORY_KEYS = Object.freeze([
  "general_info",
  "product_availability",
  "delivery_conditions",
  "warranties",
  "returns",
  "complaints",
  "payments",
  "refunds",
]);

export const AI_CATEGORY_CATALOG = Object.freeze([
  { key: "general_info", label: "Informations générales", description: "Horaires, adresses, présentation et services." },
  { key: "product_availability", label: "Disponibilité de produits", description: "Stock, références, variantes et disponibilité." },
  { key: "delivery_conditions", label: "Conditions de livraison", description: "Délais, zones couvertes et frais de livraison." },
  { key: "warranties", label: "Garanties", description: "Durée de garantie, pièces couvertes et SAV." },
  { key: "returns", label: "Retours", description: "Conditions de retour et échanges produits." },
  { key: "complaints", label: "Réclamations", description: "Insatisfactions, incidents graves et litiges client." },
  { key: "payments", label: "Paiements", description: "Preuves de paiement, reçus et vérifications comptables." },
  { key: "refunds", label: "Remboursements", description: "Demandes d'avoir ou de remboursement financier." },
]);

export const AI_CATEGORY_POLICIES = Object.freeze(["SUGGEST", "CLARIFY", "HUMAN_HANDOFF"]);

export const AI_ESCALATION_ROLES = Object.freeze(["AGENT", "MANAGER", "ADMIN"]);

export const AI_BRAND_TONES = Object.freeze([
  "warm",
  "professional_concise",
  "technical",
  "formal",
]);

export const AI_RESPONSE_LENGTHS = Object.freeze(["concise", "balanced", "detailed"]);

export const AI_ESCALATION_KEYS = Object.freeze([
  "paymentProof",
  "financialDispute",
  "refundRequest",
  "sensitiveComplaint",
  "contradictorySources",
  "missingSources",
  "humanDecisionRequired",
]);

export const DEFAULT_AI_AUTOMATION_CONFIG = Object.freeze({
  autonomyMode: ACTIVE_AUTONOMY_MODE, // Strictly COPILOT
  confidenceThreshold: RAG_POLICY_DEFAULTS.confidenceThreshold, // 0.85
  categoryRules: {
    general_info: "SUGGEST",
    product_availability: "SUGGEST",
    delivery_conditions: "SUGGEST",
    warranties: "SUGGEST",
    returns: "SUGGEST",
    complaints: "HUMAN_HANDOFF",
    payments: "HUMAN_HANDOFF",
    refunds: "HUMAN_HANDOFF",
  },
  escalationRules: {
    paymentProof: { enabled: true, targetRole: "MANAGER" },
    financialDispute: { enabled: true, targetRole: "MANAGER" },
    refundRequest: { enabled: true, targetRole: "MANAGER" },
    sensitiveComplaint: { enabled: true, targetRole: "MANAGER" },
    contradictorySources: { enabled: true, targetRole: "ADMIN" },
    missingSources: { enabled: true, targetRole: "AGENT" },
    humanDecisionRequired: { enabled: true, targetRole: "MANAGER" },
  },
  brandStyle: {
    tone: "professional_concise",
    responseLength: "concise",
    customInstruction: "",
  },
  automationGuards: {
    agentSuspended: false,
    autoSendDiagnosticOnMissingDocs: true,
    autoSendClarifications: true,
    maxClarificationTurns: 2,
    maxConsecutiveAutoReplies: 6,
  },
  proactivity: {
    internal: true,
    operational: false,
    relational: false,
  },
});

const escalationRuleSchema = z.object({
  enabled: z.boolean(),
  targetRole: z.enum(AI_ESCALATION_ROLES),
});

const aiAutomationPatchSchema = z.object({
  autonomyMode: z.enum(Object.values(COPILOT_AUTONOMY_MODES)).optional(),
  confidenceThreshold: z.number().min(0.55).max(0.98).optional(),
  categoryRules: z
    .object({
      general_info: z.enum(AI_CATEGORY_POLICIES).optional(),
      product_availability: z.enum(AI_CATEGORY_POLICIES).optional(),
      delivery_conditions: z.enum(AI_CATEGORY_POLICIES).optional(),
      warranties: z.enum(AI_CATEGORY_POLICIES).optional(),
      returns: z.enum(AI_CATEGORY_POLICIES).optional(),
      complaints: z.enum(AI_CATEGORY_POLICIES).optional(),
      payments: z.enum(AI_CATEGORY_POLICIES).optional(),
      refunds: z.enum(AI_CATEGORY_POLICIES).optional(),
    })
    .optional(),
  escalationRules: z
    .object({
      paymentProof: escalationRuleSchema.optional(),
      financialDispute: escalationRuleSchema.optional(),
      refundRequest: escalationRuleSchema.optional(),
      sensitiveComplaint: escalationRuleSchema.optional(),
      contradictorySources: escalationRuleSchema.optional(),
      missingSources: escalationRuleSchema.optional(),
      humanDecisionRequired: escalationRuleSchema.optional(),
    })
    .optional(),
  brandStyle: z
    .object({
      tone: z.enum(AI_BRAND_TONES).optional(),
      responseLength: z.enum(AI_RESPONSE_LENGTHS).optional(),
      customInstruction: z.string().trim().max(400).optional(),
    })
    .optional(),
  automationGuards: z
    .object({
      agentSuspended: z.boolean().optional(),
      autoSendDiagnosticOnMissingDocs: z.boolean().optional(),
      autoSendClarifications: z.boolean().optional(),
      maxClarificationTurns: z.number().int().min(1).max(4).optional(),
      maxConsecutiveAutoReplies: z.number().int().min(1).max(12).optional(),
    })
    .optional(),
  proactivity: z
    .object({
      internal: z.boolean().optional(),
      operational: z.boolean().optional(),
      relational: z.boolean().optional(),
    })
    .optional(),
});

function getCacheKey(workspaceId) {
  return `workspace:${workspaceId}:ai_automation_config`;
}

/**
 * Merges raw persisted JSON from PostgreSQL with safe defaults, enforcing COPILOT invariants.
 */
export function normalizeAiAutomationConfig(raw = null) {
  const input = raw && typeof raw === "object" ? raw : {};
  const rawThreshold = Number(input.confidenceThreshold);
  const confidenceThreshold =
    Number.isFinite(rawThreshold) && rawThreshold >= 0.55 && rawThreshold <= 0.98
      ? Number(rawThreshold.toFixed(2))
      : DEFAULT_AI_AUTOMATION_CONFIG.confidenceThreshold;

  const categoryRules = {};
  for (const key of AI_CATEGORY_KEYS) {
    const val = input.categoryRules?.[key];
    categoryRules[key] = AI_CATEGORY_POLICIES.includes(val)
      ? val
      : DEFAULT_AI_AUTOMATION_CONFIG.categoryRules[key];
  }

  const escalationRules = {};
  for (const key of AI_ESCALATION_KEYS) {
    const def = DEFAULT_AI_AUTOMATION_CONFIG.escalationRules[key];
    const incoming = input.escalationRules?.[key];
    // Safety invariant: paymentProof escalation can NEVER be disabled
    const enabled =
      key === "paymentProof"
        ? true
        : typeof incoming?.enabled === "boolean"
          ? incoming.enabled
          : def.enabled;
    const targetRole = AI_ESCALATION_ROLES.includes(incoming?.targetRole)
      ? incoming.targetRole
      : def.targetRole;
    escalationRules[key] = { enabled, targetRole };
  }

  const rawTone = input.brandStyle?.tone;
  const tone = AI_BRAND_TONES.includes(rawTone)
    ? rawTone
    : DEFAULT_AI_AUTOMATION_CONFIG.brandStyle.tone;
  const rawLength = input.brandStyle?.responseLength;
  const responseLength = AI_RESPONSE_LENGTHS.includes(rawLength)
    ? rawLength
    : DEFAULT_AI_AUTOMATION_CONFIG.brandStyle.responseLength;
  const customInstruction =
    typeof input.brandStyle?.customInstruction === "string"
      ? input.brandStyle.customInstruction.trim().slice(0, 400)
      : "";

  const policy = resolveConversationAutonomyPolicy(input.autonomyMode || ACTIVE_AUTONOMY_MODE);

  const rawGuards = input.automationGuards && typeof input.automationGuards === "object"
    ? input.automationGuards
    : {};
  const rawMaxTurns = Number(rawGuards.maxConsecutiveAutoReplies);
  const maxConsecutiveAutoReplies =
    Number.isInteger(rawMaxTurns) && rawMaxTurns >= 1 && rawMaxTurns <= 12
      ? rawMaxTurns
      : DEFAULT_AI_AUTOMATION_CONFIG.automationGuards.maxConsecutiveAutoReplies;
  const rawMaxClarif = Number(rawGuards.maxClarificationTurns);
  const maxClarificationTurns =
    Number.isInteger(rawMaxClarif) && rawMaxClarif >= 1 && rawMaxClarif <= 4
      ? rawMaxClarif
      : DEFAULT_AI_AUTOMATION_CONFIG.automationGuards.maxClarificationTurns;

  return {
    autonomyMode: policy.effectiveMode,
    confidenceThreshold,
    categoryRules,
    escalationRules,
    brandStyle: {
      tone,
      responseLength,
      customInstruction,
    },
    automationGuards: {
      agentSuspended:
        typeof rawGuards.agentSuspended === "boolean"
          ? rawGuards.agentSuspended
          : DEFAULT_AI_AUTOMATION_CONFIG.automationGuards.agentSuspended,
      autoSendDiagnosticOnMissingDocs:
        typeof rawGuards.autoSendDiagnosticOnMissingDocs === "boolean"
          ? rawGuards.autoSendDiagnosticOnMissingDocs
          : DEFAULT_AI_AUTOMATION_CONFIG.automationGuards.autoSendDiagnosticOnMissingDocs,
      autoSendClarifications:
        typeof rawGuards.autoSendClarifications === "boolean"
          ? rawGuards.autoSendClarifications
          : DEFAULT_AI_AUTOMATION_CONFIG.automationGuards.autoSendClarifications,
      maxClarificationTurns,
      maxConsecutiveAutoReplies,
    },
    proactivity: {
      internal:
        typeof input.proactivity?.internal === "boolean"
          ? input.proactivity.internal
          : DEFAULT_AI_AUTOMATION_CONFIG.proactivity.internal,
      operational:
        typeof input.proactivity?.operational === "boolean"
          ? input.proactivity.operational
          : DEFAULT_AI_AUTOMATION_CONFIG.proactivity.operational,
      relational:
        typeof input.proactivity?.relational === "boolean"
          ? input.proactivity.relational
          : DEFAULT_AI_AUTOMATION_CONFIG.proactivity.relational,
    },
  };
}

/**
 * Reads workspace AI Automation configuration from PostgreSQL (source of truth),
 * cached briefly in Redis for fast RAG/Copilot runtime lookup.
 */
export async function getWorkspaceAiAutomationConfig(workspaceId, { db = prisma, bypassCache = false } = {}) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) {
    return normalizeAiAutomationConfig(null);
  }

  const cacheKey = getCacheKey(cleanWs);
  if (!bypassCache && db === prisma) {
    const cached = await cacheService.get(cacheKey).catch(() => null);
    if (cached && typeof cached === "object") {
      return normalizeAiAutomationConfig(cached);
    }
  }

  const ws = await db.workspace.findUnique({
    where: { id: cleanWs },
    select: { aiAutomationConfig: true, updatedAt: true },
  });

  const normalized = normalizeAiAutomationConfig(ws?.aiAutomationConfig || null);

  if (db === prisma) {
    await cacheService.set(cacheKey, normalized, 120).catch(() => {});
  }

  return normalized;
}

/**
 * Builds the full API response payload for GET/PUT `/api/workspaces/:workspaceId/ai-config`.
 */
export async function getWorkspaceAiAutomationView(workspaceId, { db = prisma } = {}) {
  const config = await getWorkspaceAiAutomationConfig(workspaceId, { db, bypassCache: true });
  const envDiag = getRagEnvDiagnostics();
  const controlledReadiness = evaluateControlledAutomationReadiness(envDiag);
  const advancedReadiness = evaluateAdvancedAutonomyReadiness();

  return {
    config,
    runtime: {
      ragEnabled: env.RAG_ENABLED,
      visionEnabled: env.VISION_ENABLED,
      autoSendEnabled:
        controlledReadiness.ready &&
        config.autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION &&
        !config.automationGuards?.agentSuspended,
      agentSuspended: Boolean(config.automationGuards?.agentSuspended),
      activeAutonomyMode: config.autonomyMode,
      controlledAutomationReadiness: controlledReadiness,
      advancedAutonomyReadiness: advancedReadiness,
    },
    autonomyModes: Object.values(AUTONOMY_MODE_SPECS),
    categoriesCatalog: AI_CATEGORY_CATALOG,
  };
}

/**
 * Validates and persists workspace AI Automation configuration in PostgreSQL.
 * Strictly rejects any attempt to activate CONTROLLED_AUTOMATION or ADVANCED_AUTONOMY
 * and rejects prompt-injection attempts inside customInstruction.
 */
export async function updateWorkspaceAiAutomationConfig(
  workspaceId,
  patchPayload,
  { userId = null, userRole = null, db = prisma } = {}
) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) {
    const err = new Error("workspaceId obligatoire.");
    err.status = 400;
    throw err;
  }

  const parsed = aiAutomationPatchSchema.safeParse(patchPayload || {});
  if (!parsed.success) {
    const first = parsed.error?.issues?.[0];
    const err = new Error(first?.message || "Paramètres de configuration IA invalides.");
    err.status = 400;
    err.details = parsed.error.issues;
    throw err;
  }

  const data = parsed.data;

  // Hard server-side lock: reject any attempt to activate locked future modes (ADVANCED_AUTONOMY)
  if (data.autonomyMode && !ENABLED_AUTONOMY_MODES.includes(data.autonomyMode)) {
    const advReadiness = evaluateAdvancedAutonomyReadiness();
    const err = new Error(
      `Le mode « ${data.autonomyMode} » n'est pas encore activable dans cette version.`
    );
    err.status = 400;
    err.code = "AUTONOMY_MODE_LOCKED";
    err.details = { missingPrerequisites: advReadiness.missingPrerequisites };
    throw err;
  }

  // Only OWNER or ADMIN can enable CONTROLLED_AUTOMATION (when role is explicitly passed from HTTP layer)
  if (
    data.autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION &&
    userRole &&
    !["OWNER", "ADMIN"].includes(String(userRole).toUpperCase())
  ) {
    const err = new Error(
      "Seul un propriétaire ou administrateur de l'espace peut activer l'automatisation contrôlée."
    );
    err.status = 403;
    err.code = "AUTONOMY_MODE_FORBIDDEN";
    throw err;
  }

  // Verify real server prerequisites before enabling CONTROLLED_AUTOMATION in live DB mode
  if (data.autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION && db === prisma) {
    const readiness = evaluateControlledAutomationReadiness(getRagEnvDiagnostics());
    if (!readiness.ready) {
      const err = new Error(
        `Impossible d'activer l'automatisation contrôlée : ${readiness.blockingReasons.join(" ")}`
      );
      err.status = 400;
      err.code = "CONTROLLED_AUTOMATION_PREREQUISITES_MISSING";
      err.details = { blockingReasons: readiness.blockingReasons, checks: readiness.checks };
      throw err;
    }
  }

  if (
    data.brandStyle?.customInstruction &&
    detectPromptInjection(data.brandStyle.customInstruction).detected
  ) {
    const err = new Error(
      "L'instruction complémentaire contient des motifs non autorisés susceptibles de contourner les règles de sécurité."
    );
    err.status = 400;
    err.code = "INVALID_CUSTOM_INSTRUCTION";
    throw err;
  }

  const current = await getWorkspaceAiAutomationConfig(cleanWs, { db, bypassCache: true });

  const merged = normalizeAiAutomationConfig({
    autonomyMode: data.autonomyMode ?? current.autonomyMode,
    confidenceThreshold: data.confidenceThreshold ?? current.confidenceThreshold,
    categoryRules: {
      ...current.categoryRules,
      ...(data.categoryRules || {}),
    },
    escalationRules: {
      ...current.escalationRules,
      ...(data.escalationRules || {}),
    },
    brandStyle: {
      ...current.brandStyle,
      ...(data.brandStyle || {}),
    },
    automationGuards: {
      ...current.automationGuards,
      ...(data.automationGuards || {}),
    },
    proactivity: {
      ...current.proactivity,
      ...(data.proactivity || {}),
    },
  });

  await db.workspace.update({
    where: { id: cleanWs },
    data: { aiAutomationConfig: merged },
  });

  if (db === prisma) {
    await cacheService.del(getCacheKey(cleanWs)).catch(() => {});
    await invalidateWorkspaceAiCache(cleanWs).catch(() => {});
  }

  await recordWorkspaceActivitySafe(null, {
    workspaceId: cleanWs,
    userId,
    actorType: "HUMAN",
    category: "SETTINGS",
    action: AUDIT_ACTIONS.WORKSPACE_SETTINGS_UPDATED,
    entityType: "WORKSPACE",
    entityId: cleanWs,
    source: "WEB_APP",
    previousValue: {
      autonomyMode: current.autonomyMode,
      confidenceThreshold: current.confidenceThreshold,
      brandTone: current.brandStyle.tone,
    },
    newValue: {
      autonomyMode: merged.autonomyMode,
      confidenceThreshold: merged.confidenceThreshold,
      brandTone: merged.brandStyle.tone,
    },
    details: { section: "AI_AUTOMATION" },
  }).catch(() => {});

  return getWorkspaceAiAutomationView(cleanWs, { db });
}
