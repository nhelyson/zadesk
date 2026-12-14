import { getRagDb } from "../config/mongoRag.js";
import { cacheService } from "../cache/cacheService.js";
import {
  RAG_COLLECTIONS,
  RAG_EMBEDDING_CONFIG,
  RAG_RETRIEVAL_CONFIG,
  SOURCE_STATUS,
} from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";
import { generateEmbeddings } from "./cloudflareEmbeddings.js";
import { runHybridSearch } from "./hybridSearch.js";

export function getWorkspaceHasReadyKnowledgeKey(workspaceId) {
  return `zalisk:rag:has_ready:${workspaceId}`;
}

async function checkWorkspaceHasReadyKnowledge(db, workspaceId) {
  const cacheKey = getWorkspaceHasReadyKnowledgeKey(workspaceId);
  const cached = await cacheService.get(cacheKey).catch(() => null);
  if (cached === true || cached === "1" || cached === 1) return true;
  if (cached === false || cached === "0" || cached === 0) return false;

  const one = await db
    .collection(RAG_COLLECTIONS.SOURCES)
    .findOne(
      { workspaceId, status: SOURCE_STATUS.READY },
      { projection: { _id: 1 } }
    )
    .catch(() => null);
  const hasReady = Boolean(one);
  await cacheService.set(cacheKey, hasReady ? "1" : "0", 60).catch(() => {});
  return hasReady;
}

const VALID_RESPONSE_MODES = new Set(["concise", "detailed"]);

/**
 * Validates and normalizes an incoming RAG question query.
 * Strictly requires a server-controlled `workspaceId`.
 */
export function validateRetrievalInput(input = {}) {
  const workspaceId = String(input.workspaceId || "").trim();
  if (!workspaceId) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_QUESTION,
      "workspaceId obligatoire pour interroger la base de connaissances.",
      400
    );
  }

  const rawQuestion = typeof input.question === "string" ? input.question : "";
  // Strip invisible control chars except standard spaces/newlines
  const question = rawQuestion.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();

  if (question.length < RAG_RETRIEVAL_CONFIG.minQuestionLength) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_QUESTION,
      `La question est trop courte (minimum ${RAG_RETRIEVAL_CONFIG.minQuestionLength} caractères).`,
      400
    );
  }

  if (question.length > RAG_RETRIEVAL_CONFIG.maxQuestionLength) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_QUESTION,
      `La question dépasse la limite autorisée (${RAG_RETRIEVAL_CONFIG.maxQuestionLength} caractères).`,
      400
    );
  }

  // Reject questions containing only punctuation or symbols
  if (!/[\p{L}\p{N}]/u.test(question)) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_QUESTION,
      "La question doit contenir au moins un mot ou chiffre exploitable.",
      400
    );
  }

  const rawMax = input.maxSources ?? RAG_RETRIEVAL_CONFIG.defaultMaxSources;
  const maxSources = Math.max(
    1,
    Math.min(RAG_RETRIEVAL_CONFIG.maxAllowedSources, Math.floor(Number(rawMax) || RAG_RETRIEVAL_CONFIG.defaultMaxSources))
  );

  const responseMode = VALID_RESPONSE_MODES.has(input.responseMode)
    ? input.responseMode
    : "concise";

  const language = String(input.language || "fr").trim().toLowerCase().slice(0, 10) || "fr";
  const sourceId = input.sourceId ? String(input.sourceId).trim() : null;
  const conversationId = input.conversationId ? String(input.conversationId).trim() : null;

  return {
    workspaceId,
    question,
    maxSources,
    responseMode,
    language,
    sourceId,
    conversationId,
  };
}

/**
 * Generates the query embedding (@cf/baai/bge-m3, 1024d) and runs workspace-isolated hybrid search.
 *
 * @param {{ workspaceId: string, question: string, language?: string, maxSources?: number, responseMode?: string, sourceId?: string, conversationId?: string }} input
 * @param {{ embedFn?: typeof generateEmbeddings, getDb?: () => Promise<any>, hybridSearchFn?: typeof runHybridSearch, repository?: any, fetchImpl?: typeof fetch }} [deps]
 */
export async function retrieveWorkspaceKnowledge(input, deps = {}) {
  const query = validateRetrievalInput(input);
  const embedFn = deps.embedFn || generateEmbeddings;
  const hybridSearchFn = deps.hybridSearchFn || runHybridSearch;
  const getDb = deps.getDb || getRagDb;

  let db;
  try {
    db = await getDb();
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.RAG_UNAVAILABLE,
      `Base documentaire MongoDB indisponible : ${err.message}`,
      503,
      { retryable: true, cause: err }
    );
  }

  // Fast-path: when using live MongoDB hybridSearch and workspace has 0 READY documents,
  // skip bge-m3 embedding + mongot search completely (~800ms saved!).
  if (
    !deps.hybridSearchFn &&
    !deps.repository &&
    typeof db?.collection === "function" &&
    !deps.skipEmptyKnowledgeFastPath
  ) {
    const hasReady = await checkWorkspaceHasReadyKnowledge(db, query.workspaceId);
    if (!hasReady) {
      return {
        query,
        passages: [],
        stats: {
          embeddingLatencyMs: 0,
          searchLatencyMs: 0,
          vectorCandidates: 0,
          textCandidates: 0,
          returnedPassages: 0,
          degradedMode: null,
          skippedEmptyKnowledge: true,
        },
      };
    }
  }

  // Reuse precomputed bge-m3 embedding from Copilot semantic cache lookup (0ms extra latency!)
  let queryVector = Array.isArray(input?.precomputedQueryVector) && input.precomputedQueryVector.length > 0
    ? input.precomputedQueryVector
    : null;
  let embeddingLatencyMs = 0;
  let embedResult = null;

  if (!queryVector) {
    const embedStart = Date.now();
    embedResult = await embedFn([query.question], {
      fetchImpl: deps.fetchImpl,
    });
    embeddingLatencyMs = Date.now() - embedStart;
    queryVector = embedResult?.vectors?.[0];
  }

  if (!Array.isArray(queryVector) || queryVector.length === 0) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_EMBEDDING,
      "Embedding de requête manquant ou invalide.",
      502
    );
  }

  const searchResult = await hybridSearchFn(
    db,
    {
      workspaceId: query.workspaceId,
      queryText: query.question,
      queryVector,
      maxSources: query.maxSources,
      sourceId: query.sourceId,
    },
    { repository: deps.repository }
  );

  return {
    query,
    passages: searchResult.passages,
    stats: {
      ...searchResult.stats,
      embeddingModel: embedResult?.model || RAG_EMBEDDING_CONFIG.model,
      embeddingDimensions: embedResult?.dimensions || queryVector.length,
      embeddingLatencyMs,
    },
  };
}
