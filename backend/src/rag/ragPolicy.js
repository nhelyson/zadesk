import {
  RAG_DECISION_STATUS,
  RAG_POLICY_DEFAULTS,
  RAG_RELEVANCE_TIER,
} from "./ragConfig.js";
import { formatPublicSources } from "./groundingValidator.js";

/**
 * Resolves effective per-workspace RAG policy configuration.
 */
export function resolveWorkspaceRagPolicy(overrides = {}) {
  const rawThreshold = Number(overrides?.confidenceThreshold);
  const confidenceThreshold =
    Number.isFinite(rawThreshold) && rawThreshold >= 0.5 && rawThreshold <= 0.99
      ? rawThreshold
      : RAG_POLICY_DEFAULTS.confidenceThreshold;

  return {
    confidenceThreshold,
    allowClarification:
      typeof overrides?.allowClarification === "boolean"
        ? overrides.allowClarification
        : RAG_POLICY_DEFAULTS.allowClarification,
    strictContradictionHandoff:
      typeof overrides?.strictContradictionHandoff === "boolean"
        ? overrides.strictContradictionHandoff
        : RAG_POLICY_DEFAULTS.strictContradictionHandoff,
    minVectorScoreForHigh:
      Number.isFinite(Number(overrides?.minVectorScoreForHigh))
        ? Number(overrides.minVectorScoreForHigh)
        : RAG_POLICY_DEFAULTS.minVectorScoreForHigh,
    minVectorScoreForPartial:
      Number.isFinite(Number(overrides?.minVectorScoreForPartial))
        ? Number(overrides.minVectorScoreForPartial)
        : RAG_POLICY_DEFAULTS.minVectorScoreForPartial,
  };
}

/**
 * Deterministic RAG decision policy.
 * Clearly separates similarityScore, retrievalRelevance, and groundingConfidence.
 * Never presents confidence as a guaranteed accuracy percentage to end-customers.
 */
export function decideRagOutcome({
  relevance,
  generation = null,
  grounding = null,
  context = null,
  policyOverrides = {},
  unavailableError = null,
}) {
  const policy = resolveWorkspaceRagPolicy(policyOverrides);

  // 1. Technical unavailability (MongoDB / mongot / Cloudflare outage)
  if (unavailableError) {
    return {
      status: RAG_DECISION_STATUS.UNAVAILABLE,
      answer: null,
      requiresHuman: true,
      confidence: 0,
      sources: [],
      reasonCode: unavailableError.code || "RAG_UNAVAILABLE",
      reason:
        "L'assistant documentaire est momentanément indisponible ; transfert recommandé vers un conseiller.",
      metrics: {
        similarityScore: 0,
        retrievalRelevance: 0,
        groundingConfidence: 0,
        relevanceTier: RAG_RELEVANCE_TIER.NONE,
        confidenceThreshold: policy.confidenceThreshold,
      },
    };
  }

  const similarityScore = Number(relevance?.bestVectorScore ?? 0);
  const retrievalRelevance = Number(relevance?.retrievalScore ?? 0);
  const groundingConfidence = Number(grounding?.groundingScore ?? 0);
  const relevanceTier = relevance?.tier || RAG_RELEVANCE_TIER.NONE;

  const baseMetrics = {
    similarityScore,
    retrievalRelevance,
    groundingConfidence,
    relevanceTier,
    confidenceThreshold: policy.confidenceThreshold,
  };

  // 2. Contradictory sources -> always hand off to human under strict policy
  if (
    policy.strictContradictionHandoff &&
    (relevance?.contradiction?.hasContradiction || generation?.contradictionDetected)
  ) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: Number(Math.min(0.6, retrievalRelevance).toFixed(4)),
      sources: formatPublicSources(context?.sourcesMeta?.slice(0, 3) || []),
      reasonCode: "CONTRADICTORY_SOURCES",
      reason:
        relevance?.contradiction?.details?.[0] ||
        "Des informations contradictoires ont été détectées entre plusieurs sources ; vérification humaine requise.",
      metrics: baseMetrics,
    };
  }

  // 3. Missing pricing / tariff info when pricing was explicitly requested
  if (relevance?.missingPricing) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: Number(Math.min(0.45, retrievalRelevance).toFixed(4)),
      sources: [],
      reasonCode: "MISSING_PRICING_INFO",
      reason:
        "Aucun tarif ou montant exploitable n'a été trouvé dans les documents actifs pour répondre avec certitude.",
      metrics: baseMetrics,
    };
  }

  // 4. No relevant knowledge found
  if (relevanceTier === RAG_RELEVANCE_TIER.NONE) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: 0,
      sources: [],
      reasonCode: "NO_KNOWLEDGE_FOUND",
      reason: "Aucun document de l'entreprise ne couvre encore cette demande.",
      metrics: baseMetrics,
    };
  }

  // 5. Ambiguous question -> ask targeted clarification (if policy allows)
  if (
    policy.allowClarification &&
    (relevance?.isAmbiguous || generation?.statusHint === RAG_DECISION_STATUS.NEEDS_CLARIFICATION)
  ) {
    const clarificationText =
      generation?.clarificationQuestion ||
      relevance?.clarificationHint ||
      "Pouvez-vous préciser votre question (produit, service ou contexte concerné) afin que je puisse vous répondre précisément ?";
    return {
      status: RAG_DECISION_STATUS.NEEDS_CLARIFICATION,
      answer: clarificationText,
      requiresHuman: false,
      confidence: Number(Math.min(0.75, Math.max(0.4, retrievalRelevance)).toFixed(4)),
      sources: [],
      reasonCode: "AMBIGUOUS_QUESTION",
      reason: "La question nécessite une précision complémentaire avant de formuler une réponse fiable.",
      metrics: baseMetrics,
    };
  }

  // 6. Weak retrieval relevance
  if (relevanceTier === RAG_RELEVANCE_TIER.WEAK) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: Number(Math.min(0.55, retrievalRelevance).toFixed(4)),
      sources: [],
      reasonCode: "WEAK_RELEVANCE",
      reason: "Les passages retrouvés sont insuffisamment pertinents pour garantir une réponse fiable.",
      metrics: baseMetrics,
    };
  }

  // 7. Model declined or failed to produce an answer
  if (!generation || generation.statusHint === RAG_DECISION_STATUS.HUMAN_HANDOFF || !generation.answer) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: Number(Math.min(0.65, retrievalRelevance).toFixed(4)),
      sources: [],
      reasonCode: "INSUFFICIENT_CONTEXT",
      reason:
        generation?.missingInfo ||
        "Les documents disponibles ne suffisent pas à répondre de manière certaine ; relais humain requis.",
      metrics: baseMetrics,
    };
  }

  // 8. Grounding validation failed (invented citations, unsupported figures, fabricated action, injection)
  if (!grounding || !grounding.grounded) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: Number(Math.min(0.5, groundingConfidence).toFixed(4)),
      sources: [],
      reasonCode: grounding?.reasonCode || "UNGROUNDED_ANSWER",
      reason:
        grounding?.reason ||
        "La réponse générée n'a pas pu être vérifiée intégralement sur les sources citées.",
      metrics: baseMetrics,
    };
  }

  // 9. Calibrated composite confidence score vs workspace threshold (default 0.85)
  const compositeConfidence = Number(
    Math.max(0, Math.min(1, retrievalRelevance * 0.42 + groundingConfidence * 0.58)).toFixed(4)
  );

  if (compositeConfidence < policy.confidenceThreshold) {
    return {
      status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
      answer: null,
      requiresHuman: true,
      confidence: compositeConfidence,
      sources: grounding.validSources,
      reasonCode: "BELOW_CONFIDENCE_THRESHOLD",
      reason: `Indice de confiance interne (${compositeConfidence}) inférieur au seuil requis (${policy.confidenceThreshold}) ; transfert vers un agent recommandé.`,
      metrics: baseMetrics,
    };
  }

  // 10. Grounded, verified answer ready to propose
  return {
    status: RAG_DECISION_STATUS.ANSWERED,
    answer: generation.answer,
    requiresHuman: false,
    confidence: compositeConfidence,
    sources: grounding.validSources,
    reasonCode: "GROUNDED_ANSWER",
    reason: "Réponse fondée et vérifiée sur les documents actifs de l'entreprise.",
    metrics: baseMetrics,
  };
}
