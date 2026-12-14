import crypto from "crypto";
import { RAG_RETRIEVAL_CONFIG } from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";
import { ragRepository } from "./ragRepository.js";
import { logger } from "../utils/logger.js";

/**
 * Computes Reciprocal Rank Fusion (RRF) score combining vector and text rankings.
 * Ranks are 1-based integers (null if passage was not returned by that channel).
 */
export function computeRrfScore(
  vectorRank,
  textRank,
  {
    rrfK = RAG_RETRIEVAL_CONFIG.rrfK,
    vectorWeight = RAG_RETRIEVAL_CONFIG.vectorWeight,
    textWeight = RAG_RETRIEVAL_CONFIG.textWeight,
  } = {}
) {
  const vecPart = typeof vectorRank === "number" && vectorRank >= 1 ? vectorWeight / (rrfK + vectorRank) : 0;
  const txtPart = typeof textRank === "number" && textRank >= 1 ? textWeight / (rrfK + textRank) : 0;
  const rrfScore = vecPart + txtPart;
  const maxPossible = (vectorWeight + textWeight) / (rrfK + 1);
  const rrfNormalized = maxPossible > 0 ? Math.min(1, rrfScore / maxPossible) : 0;
  return {
    rrfScore: Number(rrfScore.toFixed(6)),
    rrfNormalized: Number(rrfNormalized.toFixed(4)),
  };
}

function normalizeContentFingerprint(text) {
  const clean = String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return crypto.createHash("sha256").update(clean).digest("hex");
}

function buildExcerpt(content, maxChars = RAG_RETRIEVAL_CONFIG.maxExcerptChars) {
  const clean = String(content || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

/**
 * Pure, deterministic fusion + deduplication + strict multi-tenant & active-version filter.
 */
export function fuseHybridResults({
  vectorHits = [],
  textHits = [],
  activeSourcesMap = null,
  workspaceId,
  maxSources = RAG_RETRIEVAL_CONFIG.defaultMaxSources,
  rrfK = RAG_RETRIEVAL_CONFIG.rrfK,
  vectorWeight = RAG_RETRIEVAL_CONFIG.vectorWeight,
  textWeight = RAG_RETRIEVAL_CONFIG.textWeight,
  maxExcerptChars = RAG_RETRIEVAL_CONFIG.maxExcerptChars,
}) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_QUESTION,
      "workspaceId obligatoire pour la fusion hybride.",
      400
    );
  }

  let droppedCrossTenant = 0;
  let droppedInactiveVersion = 0;

  const mergedByKey = new Map();

  const ingestHit = (hit, channel, rank) => {
    if (!hit || typeof hit !== "object") return;

    // Defense-in-depth multi-tenant isolation guard
    if (hit.workspaceId !== cleanWs) {
      droppedCrossTenant += 1;
      return;
    }

    // Never allow explicitly inactive chunks
    if (hit.isActive === false) {
      droppedInactiveVersion += 1;
      return;
    }

    // Strict active READY source + activeVersion match when source registry is provided
    let sourceInfo = null;
    if (activeSourcesMap instanceof Map) {
      sourceInfo = activeSourcesMap.get(hit.sourceId) || null;
      if (!sourceInfo || Number(hit.version) !== Number(sourceInfo.activeVersion)) {
        droppedInactiveVersion += 1;
        return;
      }
    }

    const content = String(hit.content || "").trim();
    if (!content) return;

    const key = `${hit.sourceId}::${hit.version ?? 1}::${hit.chunkIndex ?? 0}`;
    const existing = mergedByKey.get(key);

    if (!existing) {
      mergedByKey.set(key, {
        workspaceId: cleanWs,
        sourceId: hit.sourceId,
        title:
          sourceInfo?.name ||
          hit.metadata?.sourceName ||
          hit.title ||
          "Document sans titre",
        sourceType: sourceInfo?.type || hit.metadata?.sourceType || null,
        sourceUrl: sourceInfo?.sourceUrl || null,
        version: Number(hit.version ?? 1),
        chunkIndex: Number(hit.chunkIndex ?? 0),
        pageNumber:
          typeof hit.pageNumber === "number" && Number.isFinite(hit.pageNumber)
            ? hit.pageNumber
            : null,
        section: hit.section ? String(hit.section).trim() : null,
        content,
        excerpt: buildExcerpt(content, maxExcerptChars),
        vectorScore: channel === "vector" ? Number(hit.score || 0) : null,
        vectorRank: channel === "vector" ? rank : null,
        textScore: channel === "text" ? Number(hit.score || 0) : null,
        textRank: channel === "text" ? rank : null,
        matchedBy: [channel],
      });
    } else {
      if (channel === "vector") {
        if (existing.vectorRank === null || rank < existing.vectorRank) {
          existing.vectorRank = rank;
          existing.vectorScore = Number(hit.score || 0);
        }
      } else if (channel === "text") {
        if (existing.textRank === null || rank < existing.textRank) {
          existing.textRank = rank;
          existing.textScore = Number(hit.score || 0);
        }
      }
      if (!existing.matchedBy.includes(channel)) {
        existing.matchedBy.push(channel);
      }
    }
  };

  vectorHits.forEach((hit, idx) => ingestHit(hit, "vector", idx + 1));
  textHits.forEach((hit, idx) => ingestHit(hit, "text", idx + 1));

  // Compute RRF scores for every unique chunk
  const scored = Array.from(mergedByKey.values()).map((item) => {
    const { rrfScore, rrfNormalized } = computeRrfScore(item.vectorRank, item.textRank, {
      rrfK,
      vectorWeight,
      textWeight,
    });
    return {
      ...item,
      rrfScore,
      rrfNormalized,
    };
  });

  // Sort deterministically: RRF desc -> vectorScore desc -> textScore desc -> chunkIndex asc
  scored.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    const vecDiff = (b.vectorScore ?? -1) - (a.vectorScore ?? -1);
    if (vecDiff !== 0) return vecDiff;
    const txtDiff = (b.textScore ?? -1) - (a.textScore ?? -1);
    if (txtDiff !== 0) return txtDiff;
    return a.chunkIndex - b.chunkIndex;
  });

  // Secondary deduplication by normalized content hash (keeps highest-ranked passage)
  const seenFingerprints = new Set();
  const deduped = [];
  let duplicatesRemoved = 0;

  for (const passage of scored) {
    const fp = normalizeContentFingerprint(passage.content);
    if (seenFingerprints.has(fp)) {
      duplicatesRemoved += 1;
      continue;
    }
    seenFingerprints.add(fp);
    // Strip internal workspaceId from public passage payload after verification
    const { workspaceId: _ws, ...publicPassage } = passage;
    deduped.push(publicPassage);
  }

  const safeMax = Math.max(
    1,
    Math.min(RAG_RETRIEVAL_CONFIG.maxAllowedSources, Number(maxSources) || RAG_RETRIEVAL_CONFIG.defaultMaxSources)
  );

  return {
    passages: deduped.slice(0, safeMax),
    stats: {
      vectorCandidates: vectorHits.length,
      textCandidates: textHits.length,
      fusedUniqueChunks: scored.length,
      duplicatesRemoved,
      droppedCrossTenant,
      droppedInactiveVersion,
      returnedCount: Math.min(deduped.length, safeMax),
    },
  };
}

/**
 * Executes parallel vector ($vectorSearch) + full-text ($search) queries strictly scoped
 * to `workspaceId`, filters against active READY sources, and fuses rankings via RRF.
 */
export async function runHybridSearch(
  db,
  {
    workspaceId,
    queryText,
    queryVector,
    maxSources = RAG_RETRIEVAL_CONFIG.defaultMaxSources,
    sourceId = null,
    vectorCandidateLimit = RAG_RETRIEVAL_CONFIG.vectorCandidateLimit,
    textCandidateLimit = RAG_RETRIEVAL_CONFIG.textCandidateLimit,
  },
  deps = {}
) {
  const repo = deps.repository || ragRepository;
  const startedAt = Date.now();

  const [vectorRes, textRes] = await Promise.allSettled([
    repo.searchWorkspaceVectorChunks(db, workspaceId, queryVector, {
      limit: Math.max(vectorCandidateLimit, maxSources * 2),
      sourceId,
    }),
    repo.searchWorkspaceTextChunks(db, workspaceId, queryText, {
      limit: Math.max(textCandidateLimit, maxSources * 2),
      sourceId,
      fuzzyMaxEdits: RAG_RETRIEVAL_CONFIG.fuzzyMaxEdits,
      fuzzyPrefixLength: RAG_RETRIEVAL_CONFIG.fuzzyPrefixLength,
    }),
  ]);

  const vectorOk = vectorRes.status === "fulfilled";
  const textOk = textRes.status === "fulfilled";

  if (!vectorOk && !textOk) {
    const errMsg = vectorRes.reason?.message || textRes.reason?.message || "mongot indisponible";
    throw new RagError(
      RAG_ERROR_CODES.MONGOT_UNAVAILABLE,
      `Moteur de recherche vectorielle et textuelle indisponible : ${errMsg}`,
      503,
      { retryable: true, cause: vectorRes.reason || textRes.reason }
    );
  }

  let degradedMode = null;
  if (!vectorOk) {
    degradedMode = "TEXT_ONLY";
    logger.warn(`[RAG:HybridSearch] Recherche vectorielle indisponible, repli textuel : ${vectorRes.reason?.message}`);
  } else if (!textOk) {
    degradedMode = "VECTOR_ONLY";
    logger.warn(`[RAG:HybridSearch] Recherche textuelle indisponible, repli vectoriel : ${textRes.reason?.message}`);
  }

  const vectorHits = vectorOk && Array.isArray(vectorRes.value) ? vectorRes.value : [];
  const textHits = textOk && Array.isArray(textRes.value) ? textRes.value : [];

  const candidateSourceIds = [
    ...new Set([...vectorHits, ...textHits].map((h) => h?.sourceId).filter(Boolean)),
  ];

  let activeSourcesMap = new Map();
  if (candidateSourceIds.length > 0) {
    try {
      activeSourcesMap = await repo.getActiveReadySourcesMap(db, workspaceId, candidateSourceIds);
    } catch (err) {
      throw new RagError(
        RAG_ERROR_CODES.RAG_UNAVAILABLE,
        `Impossible de vérifier les sources actives dans MongoDB : ${err.message}`,
        503,
        { retryable: true, cause: err }
      );
    }
  }

  const fused = fuseHybridResults({
    vectorHits,
    textHits,
    activeSourcesMap,
    workspaceId,
    maxSources,
  });

  return {
    passages: fused.passages,
    stats: {
      ...fused.stats,
      degradedMode,
      searchLatencyMs: Date.now() - startedAt,
    },
  };
}
