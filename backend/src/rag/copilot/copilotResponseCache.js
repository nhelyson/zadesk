import crypto from "crypto";
import { cacheService } from "../../cache/cacheService.js";
import { logger } from "../../utils/logger.js";
import { RAG_COLLECTIONS } from "../ragConfig.js";
import { generateEmbeddings } from "../cloudflareEmbeddings.js";
import { detectPromptInjection } from "../contextBuilder.js";
import { normalizeText } from "../relevanceEvaluator.js";

export const COPILOT_CACHE_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
export const COPILOT_SEMANTIC_SIMILARITY_THRESHOLD = 0.935;
const MAX_SEMANTIC_CANDIDATES = 250;

const PII_OR_PERSONAL_RE =
  /\S+@\S+\.\S+|(?:\+?\d[\d\s.-]{6,14}\d)|\b(?:FAC|CMD|REF|BL|TX|WV|ORD|TK)[-\s]?[A-Z0-9]{2,16}\b|\b\d[\d\s.,]*\s*(?:fcfa|xof|cfa|€|eur|usd|\$)\b/i;

let cacheIndexesEnsured = false;

/**
 * Deterministic normalization for Tier-1 exact Redis lookup.
 * "Quels sont vos horaires ?!" === "quels sont vos horaires"
 */
export function normalizeForExactCache(text = "") {
  const norm = normalizeText(String(text || ""));
  return norm.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

export function sha256Short(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex").slice(0, 24);
}

/**
 * Exact cosine similarity between two 1024-dim float vectors.
 */
export function computeCosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Strict safety gate: NEVER cache private/personalized messages, attachments, PII, or sensitive cases.
 */
export function isCacheableCopilotMessage({
  customerMessage = "",
  attachments = [],
  visionSummaries = [],
  hasSensitiveSignal = false,
} = {}) {
  if (hasSensitiveSignal) return false;
  if (Array.isArray(attachments) && attachments.length > 0) return false;
  if (Array.isArray(visionSummaries) && visionSummaries.length > 0) return false;

  const raw = String(customerMessage || "").replace(/\s+/g, " ").trim();
  if (raw.length < 2 || raw.length > 260) return false;
  if (detectPromptInjection(raw).detected) return false;
  if (PII_OR_PERSONAL_RE.test(raw)) return false;

  const normalized = normalizeForExactCache(raw);
  if (normalized.length < 2) return false;

  return true;
}

/**
 * Computes a short deterministic fingerprint of the workspace's AI config
 * so changing tone, custom instructions, threshold, or category rules automatically partitions cache.
 */
export function computeConfigCacheHash(wsAiConfig = {}) {
  const canonical = JSON.stringify({
    threshold: wsAiConfig?.confidenceThreshold ?? 0.85,
    tone: wsAiConfig?.brandStyle?.tone || "professional_concise",
    responseLength: wsAiConfig?.brandStyle?.responseLength || "concise",
    customInstruction: wsAiConfig?.brandStyle?.customInstruction || "",
    categoryRules: wsAiConfig?.categoryRules || {},
    escalationRules: wsAiConfig?.escalationRules || {},
  });
  return sha256Short(canonical).slice(0, 12);
}

function getEpochRedisKey(workspaceId) {
  return `zalisk:copilot:cache:epoch:${workspaceId}`;
}

function getExactRedisKey(workspaceId, scopeVersion, normalizedHash) {
  return `zalisk:copilot:cache:exact:${workspaceId}:${scopeVersion}:${normalizedHash}`;
}

export async function ensureCopilotCacheIndexes(db) {
  if (!db || cacheIndexesEnsured) return;
  try {
    const col = db.collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE);
    await col.createIndex(
      { workspaceId: 1, scopeVersion: 1, normalizedHash: 1 },
      { name: "copilot_cache_ws_scope_exact_idx", unique: true }
    );
    await col.createIndex(
      { workspaceId: 1, scopeVersion: 1, updatedAt: -1 },
      { name: "copilot_cache_ws_scope_recent_idx" }
    );
    await col.createIndex(
      { expiresAt: 1 },
      { name: "copilot_cache_ttl_idx", expireAfterSeconds: 0 }
    );
    cacheIndexesEnsured = true;
  } catch (err) {
    logger.warn(`[CopilotCache] Création d'index non bloquante: ${err.message}`);
  }
}

export async function getWorkspaceCacheEpoch(workspaceId, deps = {}) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) return "1";
  const cache = deps.cacheService || cacheService;
  const existing = await cache.get(getEpochRedisKey(cleanWs)).catch(() => null);
  if (existing && (typeof existing === "string" || typeof existing === "number")) {
    return String(existing);
  }
  return "1";
}

/**
 * Automatically invalidates all cached Copilot answers for a workspace whenever
 * knowledge documents or AI automation settings change.
 */
export async function invalidateWorkspaceAiCache(workspaceId, deps = {}) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) return null;

  const cache = deps.cacheService || cacheService;
  const nextEpoch = String(Date.now());
  await cache.set(getEpochRedisKey(cleanWs), nextEpoch, COPILOT_CACHE_TTL_SECONDS * 2).catch(() => {});
  await cache.del(`zalisk:rag:has_ready:${cleanWs}`).catch(() => {});

  if (deps.db) {
    await deps.db
      .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
      .deleteMany({ workspaceId: cleanWs })
      .catch(() => {});
  }

  logger.info(`[CopilotCache] Cache IA invalidé pour workspace=${cleanWs} (epoch=${nextEpoch})`);
  return nextEpoch;
}

/**
 * 2-Tier AI Response Cache Lookup:
 *  - Tier 1: Normalized Exact match in Redis (~2ms, 0 Cloudflare tokens!)
 *  - Tier 2: Semantic cosine similarity in MongoDB using @cf/baai/bge-m3 (0 Llama 3.3 tokens!)
 */
export async function lookupCopilotResponseCache(
  { workspaceId, customerMessage, wsAiConfig, enableSemantic = true },
  deps = {}
) {
  const cleanWs = String(workspaceId || "").trim();
  const normalized = normalizeForExactCache(customerMessage);
  if (!cleanWs || !normalized) {
    return { hit: false, tier: null, entry: null, queryVector: null };
  }

  const cache = deps.cacheService || cacheService;
  const epoch = await getWorkspaceCacheEpoch(cleanWs, { cacheService: cache });
  const scopeVersion = `${epoch}_${computeConfigCacheHash(wsAiConfig)}`;
  const normalizedHash = sha256Short(normalized);
  const exactKey = getExactRedisKey(cleanWs, scopeVersion, normalizedHash);

  // Tier 1: Exact normalized match in Redis (0 tokens!)
  const exactHit = await cache.get(exactKey).catch(() => null);
  if (exactHit && exactHit.proposalText) {
    if (deps.db) {
      deps.db
        .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
        .updateOne(
          { workspaceId: cleanWs, scopeVersion, normalizedHash },
          { $inc: { hitCount: 1 }, $set: { lastHitAt: new Date() } }
        )
        .catch(() => {});
    }
    return {
      hit: true,
      tier: "EXACT_REDIS",
      similarity: 1,
      entry: exactHit,
      queryVector: null,
      scopeVersion,
      normalizedHash,
    };
  }

  // Also check MongoDB exact key in case Redis restarted/evicted
  if (deps.db) {
    await ensureCopilotCacheIndexes(deps.db);
    const now = new Date();
    const mongoExact = await deps.db
      .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
      .findOne({
        workspaceId: cleanWs,
        scopeVersion,
        normalizedHash,
        expiresAt: { $gt: now },
      })
      .catch(() => null);

    if (mongoExact?.cachedResponse?.proposalText) {
      await cache.set(exactKey, mongoExact.cachedResponse, COPILOT_CACHE_TTL_SECONDS).catch(() => {});
      deps.db
        .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
        .updateOne({ _id: mongoExact._id }, { $inc: { hitCount: 1 }, $set: { lastHitAt: now } })
        .catch(() => {});
      return {
        hit: true,
        tier: "EXACT_MONGO",
        similarity: 1,
        entry: mongoExact.cachedResponse,
        queryVector: mongoExact.embedding || null,
        scopeVersion,
        normalizedHash,
      };
    }

    // Tier 2: Semantic lookup via bge-m3 embedding (skips heavy Llama 3.3 70B generation!)
    if (enableSemantic && normalized.length >= 6) {
      const candidates = await deps.db
        .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
        .find(
          {
            workspaceId: cleanWs,
            scopeVersion,
            expiresAt: { $gt: now },
            embedding: { $exists: true, $type: "array" },
          },
          {
            projection: { _id: 1, embedding: 1, cachedResponse: 1 },
          }
        )
        .sort({ updatedAt: -1 })
        .limit(MAX_SEMANTIC_CANDIDATES)
        .toArray()
        .catch(() => []);

      if (candidates.length > 0) {
        let queryVector = null;
        try {
          const embedFn = deps.generateEmbeddingsFn || generateEmbeddings;
          const embedRes = await embedFn([String(customerMessage || "").trim()], {
            fetchImpl: deps.fetchImpl,
            accountId: deps.accountId,
            apiToken: deps.apiToken,
            maxRetries: 1,
            timeoutMs: 8_000,
          });
          queryVector = embedRes?.vectors?.[0] || null;
        } catch (err) {
          logger.warn(`[CopilotCache] Embedding sémantique ignoré (${err.message})`);
        }

        if (queryVector) {
          let bestDoc = null;
          let bestSim = 0;
          const threshold = deps.semanticThreshold ?? COPILOT_SEMANTIC_SIMILARITY_THRESHOLD;

          for (const doc of candidates) {
            const sim = computeCosineSimilarity(queryVector, doc.embedding);
            if (sim > bestSim) {
              bestSim = sim;
              bestDoc = doc;
            }
          }

          if (bestDoc && bestSim >= threshold && bestDoc.cachedResponse?.proposalText) {
            // Promote this phrasing to Tier-1 Redis exact cache for future 0-token hits
            await cache.set(exactKey, bestDoc.cachedResponse, COPILOT_CACHE_TTL_SECONDS).catch(() => {});
            deps.db
              .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
              .updateOne({ _id: bestDoc._id }, { $inc: { hitCount: 1 }, $set: { lastHitAt: now } })
              .catch(() => {});

            return {
              hit: true,
              tier: "SEMANTIC_VECTOR",
              similarity: Number(bestSim.toFixed(4)),
              entry: bestDoc.cachedResponse,
              queryVector,
              scopeVersion,
              normalizedHash,
            };
          }

          return {
            hit: false,
            tier: null,
            entry: null,
            queryVector,
            scopeVersion,
            normalizedHash,
          };
        }
      }
    }
  }

  return {
    hit: false,
    tier: null,
    entry: null,
    queryVector: null,
    scopeVersion,
    normalizedHash,
  };
}

const CONTEXT_LEAK_GUARD_RE =
  /\b(nous\s+etions\s+en\s+train\s+de\s+discuter|votre\s+probleme\s+de|comme\s+indique\s+precedemment|suite\s+a\s+notre\s+echange|votre\s+dossier\s+en\s+cours)\b/i;

/**
 * Persists a validated STATELESS AI-generated Copilot response into Tier-1 Redis + Tier-2 MongoDB semantic cache.
 * Defense-in-depth: strictly refuses any response that used conversation history or looks context-specific.
 */
export async function storeCopilotResponseCache(
  {
    workspaceId,
    customerMessage,
    wsAiConfig,
    cachedResponse,
    usedConversationHistory = false,
    queryVector = null,
    scopeVersion = null,
    normalizedHash = null,
  },
  deps = {}
) {
  if (usedConversationHistory) return false;
  const cleanWs = String(workspaceId || "").trim();
  const normalized = normalizeForExactCache(customerMessage);
  if (!cleanWs || !normalized || !cachedResponse?.proposalText) return false;

  const normalizedReply = normalizeForExactCache(cachedResponse.proposalText);
  if (
    String(cachedResponse.reasonCode || "").startsWith("CONVERSATIONAL_") &&
    CONTEXT_LEAK_GUARD_RE.test(normalizedReply)
  ) {
    return false;
  }

  const cache = deps.cacheService || cacheService;
  const effectiveScope =
    scopeVersion ||
    `${await getWorkspaceCacheEpoch(cleanWs, { cacheService: cache })}_${computeConfigCacheHash(wsAiConfig)}`;
  const effectiveHash = normalizedHash || sha256Short(normalized);
  const exactKey = getExactRedisKey(cleanWs, effectiveScope, effectiveHash);

  // 1. Write to Tier-1 Redis
  await cache.set(exactKey, cachedResponse, COPILOT_CACHE_TTL_SECONDS).catch(() => {});

  // 2. Write to Tier-2 MongoDB (compute embedding once if not already computed and semantic enabled)
  if (deps.db) {
    await ensureCopilotCacheIndexes(deps.db);
    let embedding = Array.isArray(queryVector) ? queryVector : null;
    if (!embedding && normalized.length >= 6 && deps.enableSemantic !== false) {
      try {
        const embedFn = deps.generateEmbeddingsFn || generateEmbeddings;
        const embedRes = await embedFn([String(customerMessage || "").trim()], {
          fetchImpl: deps.fetchImpl,
          accountId: deps.accountId,
          apiToken: deps.apiToken,
          maxRetries: 1,
          timeoutMs: 8_000,
        });
        embedding = embedRes?.vectors?.[0] || null;
      } catch {
        embedding = null;
      }
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + COPILOT_CACHE_TTL_SECONDS * 1000);

    await deps.db
      .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
      .updateOne(
        { workspaceId: cleanWs, scopeVersion: effectiveScope, normalizedHash: effectiveHash },
        {
          $set: {
            workspaceId: cleanWs,
            scopeVersion: effectiveScope,
            normalizedHash: effectiveHash,
            normalizedQuestion: normalized,
            sampleQuestion: String(customerMessage || "").trim().slice(0, 260),
            cachedResponse,
            ...(embedding ? { embedding } : {}),
            updatedAt: now,
            expiresAt,
          },
          $setOnInsert: {
            hitCount: 0,
            createdAt: now,
          },
        },
        { upsert: true }
      )
      .catch((err) => {
        logger.warn(`[CopilotCache] Écriture MongoDB non bloquante: ${err.message}`);
      });
  }

  return true;
}
