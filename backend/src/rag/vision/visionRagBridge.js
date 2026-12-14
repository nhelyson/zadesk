import { RAG_DECISION_STATUS, VISION_DOCUMENT_TYPES } from "../ragConfig.js";
import { answerWorkspaceQuestion } from "../ragAnswerService.js";
import { detectPromptInjection } from "../contextBuilder.js";

/**
 * Determines whether confronting the extracted attachment analysis with the workspace RAG
 * knowledge base is relevant and useful.
 */
export function shouldQueryRagForAnalysis(analysis, customerQuestion = "") {
  const cleanQuestion = String(customerQuestion || "").trim();
  if (cleanQuestion.length >= 6) return true;

  if (!analysis) return false;
  const ragRelevantTypes = new Set([
    VISION_DOCUMENT_TYPES.INVOICE,
    VISION_DOCUMENT_TYPES.RECEIPT,
    VISION_DOCUMENT_TYPES.PAYMENT_PROOF,
    VISION_DOCUMENT_TYPES.DELIVERY_NOTE,
    VISION_DOCUMENT_TYPES.COMMERCIAL_DOCUMENT,
    VISION_DOCUMENT_TYPES.SCREENSHOT,
  ]);

  return (
    ragRelevantTypes.has(analysis.documentType) &&
    ((analysis.extractedFields?.length || 0) > 0 || (analysis.summary?.length || 0) > 20)
  );
}

/**
 * Builds a compact, prompt-injection-safe query for the existing Zalisk RAG Answer Engine
 * from the customer's real question and the structured fields extracted from the attachment.
 */
export function buildRagQueryFromVisionAnalysis(analysis, customerQuestion = "") {
  const cleanQuestion = String(customerQuestion || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);

  const safeFields = (analysis?.extractedFields || [])
    .filter((f) => f && f.value !== null && f.value !== undefined && String(f.value).trim() !== "")
    .filter((f) => !detectPromptInjection(`${f.label} ${f.value}`).detected)
    .slice(0, 8)
    .map((f) => `${f.label}: ${f.value}`);

  const safeSummary =
    analysis?.summary && !detectPromptInjection(analysis.summary).detected
      ? analysis.summary.slice(0, 260)
      : "";

  const docTypeLabel = analysis?.documentType || VISION_DOCUMENT_TYPES.UNIDENTIFIABLE;

  const parts = [];
  if (cleanQuestion) {
    parts.push(cleanQuestion);
  } else {
    parts.push(
      `Quelles sont les règles commerciales, tarifaires ou procédures applicables pour ce document (${docTypeLabel}) ?`
    );
  }

  if (safeFields.length > 0) {
    parts.push(`Éléments extraits de la pièce jointe (${docTypeLabel}) : ${safeFields.join(" ; ")}.`);
  } else if (safeSummary) {
    parts.push(`Contexte pièce jointe (${docTypeLabel}) : ${safeSummary}`);
  }

  return parts.join(" ").slice(0, 1450);
}

/**
 * Confronts structured attachment analysis against the workspace's RAG knowledge base
 * strictly scoped to the server-controlled `workspaceId`.
 *
 * Never adds extracted attachment data to the RAG knowledge base and never publishes
 * any customer message.
 */
export async function confrontVisionAnalysisWithRag(
  {
    workspaceId,
    conversationId = null,
    customerQuestion = "",
    analysis,
    language = "fr",
    responseMode = "concise",
    policyOverrides,
  },
  deps = {}
) {
  if (!shouldQueryRagForAnalysis(analysis, customerQuestion)) {
    return {
      consulted: false,
      ragQuery: null,
      ragResult: null,
      recommendation: {
        status: analysis?.requiresHuman
          ? RAG_DECISION_STATUS.HUMAN_HANDOFF
          : RAG_DECISION_STATUS.NEEDS_CLARIFICATION,
        requiresHuman: Boolean(analysis?.requiresHuman),
        draftAnswer: null,
        sources: [],
        reason: analysis?.requiresHuman
          ? "Vérification par un agent humain requise sur la pièce jointe."
          : "Pièce jointe analysée ; aucune question métier à confronter à la base documentaire.",
      },
    };
  }

  const ragQuery = buildRagQueryFromVisionAnalysis(analysis, customerQuestion);
  const answerFn = deps.answerWorkspaceQuestionFn || answerWorkspaceQuestion;

  const ragResult = await answerFn(
    {
      workspaceId,
      conversationId,
      question: ragQuery,
      language,
      responseMode,
      policyOverrides,
    },
    deps.ragDeps || {}
  );

  // Critical reliability rule: if Vision flagged requiresHuman (payment proof, blurry, cropped, injection,
  // unidentifiable doc), NEVER downgrade requiresHuman to false even if RAG answered general policy!
  const finalRequiresHuman = Boolean(analysis?.requiresHuman || ragResult.requiresHuman);
  let finalStatus = ragResult.status;

  if (finalRequiresHuman && finalStatus === RAG_DECISION_STATUS.ANSWERED) {
    finalStatus = RAG_DECISION_STATUS.HUMAN_HANDOFF;
  }

  const finalReason =
    analysis?.requiresHuman && ragResult.status === RAG_DECISION_STATUS.ANSWERED
      ? "Des règles pertinentes ont été retrouvées dans la base de connaissances, mais la pièce jointe nécessite une validation humaine avant réponse au client."
      : ragResult.reason;

  return {
    consulted: true,
    ragQuery,
    ragResult,
    recommendation: {
      status: finalStatus,
      requiresHuman: finalRequiresHuman,
      draftAnswer: finalStatus === RAG_DECISION_STATUS.ANSWERED ? ragResult.answer : null,
      agentSuggestedContext: ragResult.answer || null,
      sources: ragResult.sources || [],
      confidence: ragResult.confidence ?? 0,
      reason: finalReason,
      reasonCode: ragResult.reasonCode || null,
    },
  };
}
