import { RAG_GENERATION_CONFIG, RAG_RELEVANCE_TIER } from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";
import { retrieveWorkspaceKnowledge, validateRetrievalInput } from "./retrievalService.js";
import { evaluateRetrievalRelevance } from "./relevanceEvaluator.js";
import { buildGroundedContext } from "./contextBuilder.js";
import { generateGroundedAnswer } from "./cloudflareGeneration.js";
import { validateGroundedAnswer } from "./groundingValidator.js";
import { decideRagOutcome, resolveWorkspaceRagPolicy } from "./ragPolicy.js";
import { logger } from "../utils/logger.js";

const UNAVAILABLE_CODES = new Set([
  RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE,
  RAG_ERROR_CODES.CLOUDFLARE_QUOTA_EXCEEDED,
  RAG_ERROR_CODES.MONGOT_UNAVAILABLE,
  RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE,
  RAG_ERROR_CODES.RAG_UNAVAILABLE,
]);

/**
 * Reusable core RAG Answer Engine orchestrator.
 *
 * Guarantees:
 * - Strictly workspace-isolated (never reads across workspaces).
 * - Never writes or publishes any message to any conversation.
 * - Gracefully handles Cloudflare / MongoDB / mongot outages as `UNAVAILABLE` (`requiresHuman: true`).
 * - Separates retrieval relevance, similarity score, and grounding validation.
 *
 * @param {{
 *   workspaceId: string,
 *   question: string,
 *   conversationId?: string | null,
 *   language?: string,
 *   maxSources?: number,
 *   responseMode?: "concise" | "detailed",
 *   sourceId?: string | null,
 *   policyOverrides?: { confidenceThreshold?: number, allowClarification?: boolean, strictContradictionHandoff?: boolean }
 * }} input
 * @param {{
 *   retrieveFn?: typeof retrieveWorkspaceKnowledge,
 *   generateFn?: typeof generateGroundedAnswer,
 *   embedFn?: Function,
 *   getDb?: Function,
 *   hybridSearchFn?: Function,
 *   repository?: object,
 *   fetchImpl?: typeof fetch,
 * }} [deps]
 */
export async function answerWorkspaceQuestion(input, deps = {}) {
  const startedAt = Date.now();

  // 1. Validate question & workspaceId synchronously (throws 400 RagError on invalid input)
  const validated = validateRetrievalInput(input);
  const policy = resolveWorkspaceRagPolicy(input?.policyOverrides || {});

  const retrieveFn = deps.retrieveFn || retrieveWorkspaceKnowledge;
  const generateFn = deps.generateFn || generateGroundedAnswer;
  const modelName = RAG_GENERATION_CONFIG.model;

  // 2. Retrieve candidate passages via hybrid vector + text search
  let retrieval;
  try {
    retrieval = await retrieveFn(
      {
        ...validated,
        precomputedQueryVector: input?.precomputedQueryVector || null,
      },
      deps
    );
  } catch (err) {
    if (err instanceof RagError && UNAVAILABLE_CODES.has(err.code)) {
      const outcome = decideRagOutcome({
        relevance: null,
        policyOverrides: policy,
        unavailableError: err,
      });
      return finalizeResult({
        outcome,
        model: modelName,
        usage: null,
        startedAt,
        workspaceId: validated.workspaceId,
        extraMetrics: {
          promptInjectionDetected: false,
          embeddingLatencyMs: 0,
          searchLatencyMs: 0,
          generationLatencyMs: 0,
        },
      });
    }
    throw err;
  }

  // 3. Deterministic relevance & sufficiency evaluation (zero extra LLM call)
  const relevance = evaluateRetrievalRelevance(validated.question, retrieval.passages, policy);
  const context = buildGroundedContext(retrieval.passages);

  // 4. Short-circuit before LLM generation when deterministic checks already require handoff or clarification
  const shouldSkipGeneration =
    relevance.tier === RAG_RELEVANCE_TIER.NONE ||
    relevance.tier === RAG_RELEVANCE_TIER.WEAK ||
    relevance.missingPricing ||
    (relevance.contradiction.hasContradiction && policy.strictContradictionHandoff) ||
    (relevance.isAmbiguous && policy.allowClarification);

  if (shouldSkipGeneration) {
    const outcome = decideRagOutcome({
      relevance,
      generation: null,
      grounding: null,
      context,
      policyOverrides: policy,
    });
    return finalizeResult({
      outcome,
      model: modelName,
      usage: null,
      startedAt,
      workspaceId: validated.workspaceId,
      extraMetrics: {
        promptInjectionDetected: context.promptInjectionDetected,
        embeddingLatencyMs: retrieval.stats?.embeddingLatencyMs ?? 0,
        searchLatencyMs: retrieval.stats?.searchLatencyMs ?? 0,
        generationLatencyMs: 0,
        degradedMode: retrieval.stats?.degradedMode ?? null,
      },
    });
  }

  // 5. Generate grounded answer via Cloudflare Workers AI (@cf/meta/llama-3.3-70b-instruct-fp8-fast)
  let generation;
  try {
    generation = await generateFn(
      {
        question: validated.question,
        contextText: context.contextText,
        conversationContext: input?.conversationContext || "",
        language: validated.language,
        responseMode: validated.responseMode,
        promptInjectionDetected: context.promptInjectionDetected,
        brandStyle: input?.brandStyle || null,
      },
      { fetchImpl: deps.fetchImpl, accountId: deps.accountId, apiToken: deps.apiToken }
    );
  } catch (err) {
    if (err instanceof RagError && UNAVAILABLE_CODES.has(err.code)) {
      const outcome = decideRagOutcome({
        relevance,
        policyOverrides: policy,
        unavailableError: err,
      });
      return finalizeResult({
        outcome,
        model: modelName,
        usage: null,
        startedAt,
        workspaceId: validated.workspaceId,
        extraMetrics: {
          promptInjectionDetected: context.promptInjectionDetected,
          embeddingLatencyMs: retrieval.stats?.embeddingLatencyMs ?? 0,
          searchLatencyMs: retrieval.stats?.searchLatencyMs ?? 0,
          generationLatencyMs: 0,
        },
      });
    }

    if (err instanceof RagError && err.code === RAG_ERROR_CODES.GENERATION_INVALID) {
      const outcome = decideRagOutcome({
        relevance,
        generation: null,
        grounding: {
          grounded: false,
          groundingScore: 0,
          validSources: [],
          reasonCode: RAG_ERROR_CODES.GENERATION_INVALID,
          reason: "Réponse structurée invalide du modèle de génération ; relais humain requis.",
        },
        context,
        policyOverrides: policy,
      });
      return finalizeResult({
        outcome,
        model: modelName,
        usage: null,
        startedAt,
        workspaceId: validated.workspaceId,
        extraMetrics: {
          promptInjectionDetected: context.promptInjectionDetected,
          embeddingLatencyMs: retrieval.stats?.embeddingLatencyMs ?? 0,
          searchLatencyMs: retrieval.stats?.searchLatencyMs ?? 0,
          generationLatencyMs: 0,
        },
      });
    }

    throw err;
  }

  // 6. Post-generation grounding validation (never trust HTTP 200 blindly)
  const grounding = validateGroundedAnswer({
    generation,
    context,
    question: validated.question,
  });

  // 7. Final deterministic policy decision
  const outcome = decideRagOutcome({
    relevance,
    generation,
    grounding,
    context,
    policyOverrides: policy,
  });

  const result = finalizeResult({
    outcome,
    model: generation.model || modelName,
    usage: generation.usage || null,
    startedAt,
    workspaceId: validated.workspaceId,
    extraMetrics: {
      promptInjectionDetected: context.promptInjectionDetected,
      embeddingLatencyMs: retrieval.stats?.embeddingLatencyMs ?? 0,
      searchLatencyMs: retrieval.stats?.searchLatencyMs ?? 0,
      generationLatencyMs: generation.generationLatencyMs ?? 0,
      degradedMode: retrieval.stats?.degradedMode ?? null,
      retrievedCount: retrieval.passages?.length ?? 0,
      isAmbiguous: Boolean(relevance?.isAmbiguous),
      missingPricing: Boolean(relevance?.missingPricing),
      hasContradiction: Boolean(relevance?.contradiction?.hasContradiction),
      contradictionDetails: relevance?.contradiction?.details || [],
    },
  });

  const generationTrace = generation.inferenceTrace
    ? {
        ...generation.inferenceTrace,
        validationResult: grounding.grounded ? "GROUNDED" : grounding.reasonCode,
      }
    : null;

  return {
    ...result,
    requestId: generation.requestId || null,
    inferenceTrace: generationTrace,
  };
}

function finalizeResult({ outcome, model, usage, startedAt, workspaceId, extraMetrics }) {
  const latencyMs = Date.now() - startedAt;

  logger.info(
    `[RAG:AnswerEngine] workspace=${workspaceId} status=${outcome.status} reason=${outcome.reasonCode} confidence=${outcome.confidence} sources=${outcome.sources.length} latencyMs=${latencyMs}`
  );

  return {
    answer: outcome.answer,
    status: outcome.status,
    confidence: outcome.confidence,
    sources: outcome.sources,
    requiresHuman: outcome.requiresHuman,
    reason: outcome.reason,
    reasonCode: outcome.reasonCode,
    model,
    usage,
    latencyMs,
    metrics: {
      ...outcome.metrics,
      ...extraMetrics,
    },
  };
}
