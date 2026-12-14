import { env } from "../config/env.js";
import { RAG_EMBEDDING_CONFIG } from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";
import { logger } from "../utils/logger.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validates that every returned embedding vector matches the exact configured dimension (1024)
 * and contains strictly finite numeric values (no NaN, no Infinity).
 */
export function validateEmbeddingVectors(vectors, expectedCount, expectedDims = RAG_EMBEDDING_CONFIG.dimensions) {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_EMBEDDING,
      `Nombre d'embeddings invalide : attendu ${expectedCount}, reçu ${Array.isArray(vectors) ? vectors.length : 0}.`,
      502
    );
  }

  for (let i = 0; i < vectors.length; i += 1) {
    const vec = vectors[i];
    if (!Array.isArray(vec) || vec.length !== expectedDims) {
      throw new RagError(
        RAG_ERROR_CODES.INVALID_EMBEDDING,
        `Dimension d'embedding invalide à l'index ${i} : attendu ${expectedDims}, reçu ${Array.isArray(vec) ? vec.length : "invalide"}.`,
        502
      );
    }
    for (let j = 0; j < vec.length; j += 1) {
      const val = vec[j];
      if (typeof val !== "number" || !Number.isFinite(val)) {
        throw new RagError(
          RAG_ERROR_CODES.INVALID_EMBEDDING,
          `Valeur d'embedding invalide (NaN/Infini) détectée à l'index ${i}[${j}].`,
          502
        );
      }
    }
  }

  return vectors;
}

/**
 * Calls Cloudflare Workers AI for a single batch of texts with retry, backoff, and Retry-After handling.
 */
async function embedBatchWithRetry(texts, options = {}) {
  const {
    fetchImpl = fetch,
    accountId = env.CLOUDFLARE_ACCOUNT_ID,
    apiToken = env.CLOUDFLARE_API_TOKEN,
    model = RAG_EMBEDDING_CONFIG.model,
    dimensions = RAG_EMBEDDING_CONFIG.dimensions,
    maxRetries = RAG_EMBEDDING_CONFIG.maxRetries,
    baseBackoffMs = RAG_EMBEDDING_CONFIG.baseBackoffMs,
    timeoutMs = RAG_EMBEDDING_CONFIG.timeoutMs,
  } = options;

  if (!accountId || !apiToken) {
    throw new RagError(
      RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE,
      "Configuration Cloudflare Workers AI absente côté serveur.",
      503,
      { retryable: false }
    );
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
  const startedAt = Date.now();
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: texts }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 429) {
        const retryHeader = res.headers?.get?.("retry-after");
        const retryAfterMs = retryHeader
          ? Math.max(1000, Number.parseInt(retryHeader, 10) * 1000 || 5000)
          : baseBackoffMs * Math.pow(2, attempt);

        lastError = new RagError(
          RAG_ERROR_CODES.CLOUDFLARE_QUOTA_EXCEEDED,
          "Quota ou limite de débit Cloudflare Workers AI atteint.",
          429,
          { retryable: true, retryAfterMs }
        );

        if (attempt < maxRetries) {
          logger.warn(`[RAG:Embeddings] HTTP 429 Cloudflare — nouvelle tentative ${attempt + 1}/${maxRetries} après ${retryAfterMs}ms`);
          await sleep(Math.min(retryAfterMs, 15_000));
          continue;
        }
        throw lastError;
      }

      if (res.status >= 500) {
        lastError = new RagError(
          RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE,
          `Cloudflare Workers AI temporairement indisponible (HTTP ${res.status}).`,
          503,
          { retryable: true }
        );
        if (attempt < maxRetries) {
          const wait = Math.round(baseBackoffMs * Math.pow(2, attempt - 1) + Math.random() * 300);
          logger.warn(`[RAG:Embeddings] HTTP ${res.status} Cloudflare — tentative ${attempt + 1}/${maxRetries} dans ${wait}ms`);
          await sleep(wait);
          continue;
        }
        throw lastError;
      }

      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.success) {
        const errMsg = payload?.errors?.[0]?.message || `HTTP ${res.status}`;
        throw new RagError(
          RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE,
          `Erreur API Cloudflare Workers AI : ${errMsg}`,
          res.status === 401 || res.status === 403 ? 503 : 502,
          { retryable: false }
        );
      }

      const requestId =
        res.headers?.get?.("cf-ray") ||
        res.headers?.get?.("x-request-id") ||
        null;
      const vectors = payload?.result?.data;
      const validatedVectors = validateEmbeddingVectors(vectors, texts.length, dimensions);
      const latencyMs = Date.now() - startedAt;
      logger.info(
        `[RAG:Embeddings] provider=cloudflare-workers-ai taskType=EMBEDDING model=${model} count=${texts.length} latencyMs=${latencyMs} requestId=${requestId || "n/a"}`
      );
      return {
        vectors: validatedVectors,
        inferenceTrace: {
          provider: RAG_EMBEDDING_CONFIG.provider || "cloudflare-workers-ai",
          taskType: "EMBEDDING",
          model,
          status: "SUCCESS",
          calledAt: new Date(startedAt).toISOString(),
          latencyMs,
          itemCount: texts.length,
          requestId,
        },
      };
    } catch (err) {
      if (err instanceof RagError) {
        if (!err.retryable || attempt >= maxRetries) throw err;
        lastError = err;
      } else {
        lastError = new RagError(
          RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE,
          `Erreur réseau ou délai dépassé vers Cloudflare Workers AI : ${err?.message || "inconnu"}`,
          503,
          { retryable: true, cause: err }
        );
        if (attempt >= maxRetries) throw lastError;
        const wait = Math.round(baseBackoffMs * Math.pow(2, attempt - 1) + Math.random() * 300);
        await sleep(wait);
      }
    }
  }

  throw lastError || new RagError(RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE, "Échec de génération des embeddings.", 503, { retryable: true });
}

/**
 * Generates validated 1024-dimensional embeddings for an array of texts in bounded batches.
 * Never logs secrets.
 *
 * @param {string[]} texts
 * @param {{ batchSize?: number, fetchImpl?: typeof fetch, onBatchProgress?: (done: number, total: number) => Promise<void> | void }} [options]
 * @returns {Promise<{ vectors: number[][], model: string, dimensions: number }>}
 */
export async function generateEmbeddings(texts, options = {}) {
  if (!Array.isArray(texts) || texts.length === 0) {
    throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Aucun texte à vectoriser.", 422);
  }

  const batchSize = Math.max(1, options.batchSize || RAG_EMBEDDING_CONFIG.batchSize);
  const model = options.model || RAG_EMBEDDING_CONFIG.model;
  const dimensions = options.dimensions || RAG_EMBEDDING_CONFIG.dimensions;
  const allVectors = [];
  const inferenceTraces = [];

  for (let start = 0; start < texts.length; start += batchSize) {
    const slice = texts.slice(start, start + batchSize);
    const batchRes = await embedBatchWithRetry(slice, {
      ...options,
      model,
      dimensions,
    });
    allVectors.push(...batchRes.vectors);
    if (batchRes.inferenceTrace) {
      inferenceTraces.push(batchRes.inferenceTrace);
    }
    if (typeof options.onBatchProgress === "function") {
      await options.onBatchProgress(allVectors.length, texts.length);
    }
  }

  return {
    vectors: allVectors,
    model,
    dimensions,
    inferenceTraces,
  };
}
