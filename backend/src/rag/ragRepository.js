import {
  RAG_COLLECTIONS,
  RAG_INDEX_CONFIG,
  RAG_EMBEDDING_CONFIG,
  SOURCE_STATUS,
} from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";
import { logger } from "../utils/logger.js";

function assertWorkspaceId(workspaceId) {
  const clean = String(workspaceId || "").trim();
  if (!clean) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_DOCUMENT,
      "workspaceId obligatoire pour toute opération RAG (isolation multi-tenant).",
      400
    );
  }
  return clean;
}

let standardIndexesInitialized = false;

/**
 * Ensures standard B-tree MongoDB indexes exist on all 4 RAG collections (idempotent).
 * Never creates search/vector indexes on every request.
 */
export async function ensureStandardRagIndexes(db) {
  if (standardIndexesInitialized) return;

  const sources = db.collection(RAG_COLLECTIONS.SOURCES);
  const chunks = db.collection(RAG_COLLECTIONS.CHUNKS);
  const jobs = db.collection(RAG_COLLECTIONS.JOBS);
  const indexes = db.collection(RAG_COLLECTIONS.INDEXES);

  await Promise.all([
    sources.createIndex({ workspaceId: 1, sourceId: 1 }, { unique: true, name: "uniq_ws_source" }),
    sources.createIndex({ workspaceId: 1, checksum: 1 }, { name: "idx_ws_checksum" }),
    sources.createIndex({ workspaceId: 1, status: 1, updatedAt: -1 }, { name: "idx_ws_status_updated" }),
    chunks.createIndex(
      { workspaceId: 1, sourceId: 1, version: 1, chunkIndex: 1 },
      { unique: true, name: "uniq_ws_source_ver_chunk" }
    ),
    chunks.createIndex({ workspaceId: 1, isActive: 1, sourceId: 1 }, { name: "idx_ws_active_source" }),
    jobs.createIndex({ workspaceId: 1, sourceId: 1, createdAt: -1 }, { name: "idx_ws_job_source" }),
    jobs.createIndex({ workspaceId: 1, jobId: 1 }, { unique: true, name: "uniq_ws_job_id" }),
    indexes.createIndex({ name: 1 }, { unique: true, name: "uniq_index_name" }),
  ]);

  standardIndexesInitialized = true;
}

/**
 * Checks existing MongoDB Search/Vector Search indexes on `knowledge_chunks` and creates them
 * ONLY ONCE if absent. Verifies dimension (1024) and workspaceId prefilter strictly.
 */
export async function ensureRagSearchIndexes(db, options = {}) {
  const { waitForReady = true, timeoutMs = RAG_INDEX_CONFIG.WAIT_READY_TIMEOUT_MS } = options;

  // Ensure collection exists before calling listSearchIndexes / createSearchIndex
  const existingCols = await db.listCollections({ name: RAG_COLLECTIONS.CHUNKS }).toArray();
  if (existingCols.length === 0) {
    await db.createCollection(RAG_COLLECTIONS.CHUNKS);
  }

  const chunks = db.collection(RAG_COLLECTIONS.CHUNKS);
  const indexesCol = db.collection(RAG_COLLECTIONS.INDEXES);

  let currentIndexes;
  try {
    currentIndexes = await chunks.listSearchIndexes().toArray();
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE,
      `Moteur d'indexation MongoDB/mongot indisponible : ${err.message}`,
      503,
      { retryable: true, cause: err }
    );
  }

  const vectorDef = {
    fields: [
      {
        type: "vector",
        path: RAG_INDEX_CONFIG.VECTOR_FIELD,
        numDimensions: RAG_INDEX_CONFIG.NUM_DIMENSIONS,
        similarity: RAG_INDEX_CONFIG.SIMILARITY,
      },
      { type: "filter", path: "workspaceId" },
      { type: "filter", path: "sourceId" },
      { type: "filter", path: "version" },
      { type: "filter", path: "isActive" },
    ],
  };

  const textDef = {
    mappings: {
      dynamic: false,
      fields: {
        content: { type: "string" },
        section: { type: "string" },
        workspaceId: { type: "token" },
        sourceId: { type: "token" },
        version: { type: "number" },
        isActive: { type: "boolean" },
      },
    },
  };

  let vecIdx = currentIndexes.find((i) => i.name === RAG_INDEX_CONFIG.VECTOR_INDEX_NAME);
  if (!vecIdx) {
    logger.info(
      `[RAG:Index] Création initiale de l'index vectoriel "${RAG_INDEX_CONFIG.VECTOR_INDEX_NAME}" (${RAG_INDEX_CONFIG.NUM_DIMENSIONS}d, ${RAG_INDEX_CONFIG.SIMILARITY})`
    );
    await chunks.createSearchIndex({
      name: RAG_INDEX_CONFIG.VECTOR_INDEX_NAME,
      type: "vectorSearch",
      definition: vectorDef,
    });
  } else {
    // Verify vector dimension & workspaceId prefilter match configured specification
    const fields = vecIdx?.latestDefinition?.fields || [];
    const vecField = fields.find(
      (f) => f.type === "vector" && f.path === RAG_INDEX_CONFIG.VECTOR_FIELD
    );
    const hasWsFilter = fields.some((f) => f.type === "filter" && f.path === "workspaceId");
    if (
      !vecField ||
      vecField.numDimensions !== RAG_INDEX_CONFIG.NUM_DIMENSIONS ||
      !hasWsFilter
    ) {
      throw new RagError(
        RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE,
        `Configuration d'index vectoriel incompatible (${vecField?.numDimensions || "?"}d au lieu de ${RAG_INDEX_CONFIG.NUM_DIMENSIONS}d ou préfiltre workspaceId manquant).`,
        503,
        { retryable: false }
      );
    }
  }

  let txtIdx = currentIndexes.find((i) => i.name === RAG_INDEX_CONFIG.TEXT_INDEX_NAME);
  if (!txtIdx) {
    logger.info(`[RAG:Index] Création initiale de l'index textuel "${RAG_INDEX_CONFIG.TEXT_INDEX_NAME}"`);
    await chunks.createSearchIndex({
      name: RAG_INDEX_CONFIG.TEXT_INDEX_NAME,
      type: "search",
      definition: textDef,
    });
  }

  if (waitForReady) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const listed = await chunks.listSearchIndexes().toArray();
      vecIdx = listed.find((i) => i.name === RAG_INDEX_CONFIG.VECTOR_INDEX_NAME);
      txtIdx = listed.find((i) => i.name === RAG_INDEX_CONFIG.TEXT_INDEX_NAME);
      if (vecIdx?.queryable && txtIdx?.queryable) {
        break;
      }
      if (vecIdx?.status === "FAILED" || txtIdx?.status === "FAILED") {
        throw new RagError(
          RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE,
          "L'indexation MongoDB/mongot est en état FAILED.",
          503,
          { retryable: true }
        );
      }
      await new Promise((r) => setTimeout(r, RAG_INDEX_CONFIG.WAIT_READY_POLL_MS));
    }

    if (!vecIdx?.queryable) {
      throw new RagError(
        RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE,
        "L'index vectoriel MongoDB n'est pas encore prêt (timeout dépassé).",
        503,
        { retryable: true }
      );
    }
  }

  const now = new Date();
  await Promise.all([
    indexesCol.updateOne(
      { name: RAG_INDEX_CONFIG.VECTOR_INDEX_NAME },
      {
        $set: {
          name: RAG_INDEX_CONFIG.VECTOR_INDEX_NAME,
          type: "vectorSearch",
          collection: RAG_COLLECTIONS.CHUNKS,
          schemaVersion: RAG_INDEX_CONFIG.INDEX_SCHEMA_VERSION,
          embeddingModel: RAG_EMBEDDING_CONFIG.model,
          numDimensions: RAG_INDEX_CONFIG.NUM_DIMENSIONS,
          similarity: RAG_INDEX_CONFIG.SIMILARITY,
          prefilterFields: ["workspaceId", "sourceId", "version", "isActive"],
          status: vecIdx?.status || "READY",
          queryable: Boolean(vecIdx?.queryable),
          verifiedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    ),
    indexesCol.updateOne(
      { name: RAG_INDEX_CONFIG.TEXT_INDEX_NAME },
      {
        $set: {
          name: RAG_INDEX_CONFIG.TEXT_INDEX_NAME,
          type: "search",
          collection: RAG_COLLECTIONS.CHUNKS,
          schemaVersion: RAG_INDEX_CONFIG.INDEX_SCHEMA_VERSION,
          status: txtIdx?.status || "READY",
          queryable: Boolean(txtIdx?.queryable),
          verifiedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    ),
  ]);

  return {
    vectorIndex: RAG_INDEX_CONFIG.VECTOR_INDEX_NAME,
    textIndex: RAG_INDEX_CONFIG.TEXT_INDEX_NAME,
    dimensions: RAG_INDEX_CONFIG.NUM_DIMENSIONS,
    queryable: Boolean(vecIdx?.queryable),
  };
}

/**
 * Strictly workspace-isolated repository methods.
 */
export const ragRepository = {
  async findSourceById(db, workspaceId, sourceId) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.SOURCES).findOne({ workspaceId: ws, sourceId });
  },

  async findActiveSourceByChecksum(db, workspaceId, checksum) {
    const ws = assertWorkspaceId(workspaceId);
    if (!checksum) return null;
    return db.collection(RAG_COLLECTIONS.SOURCES).findOne({
      workspaceId: ws,
      checksum,
      status: { $in: [SOURCE_STATUS.PENDING, SOURCE_STATUS.PROCESSING, SOURCE_STATUS.INDEXING, SOURCE_STATUS.READY] },
    });
  },

  async findActiveSourceByUrl(db, workspaceId, sourceUrl) {
    const ws = assertWorkspaceId(workspaceId);
    if (!sourceUrl) return null;
    return db.collection(RAG_COLLECTIONS.SOURCES).findOne({
      workspaceId: ws,
      sourceUrl,
      status: { $in: [SOURCE_STATUS.PENDING, SOURCE_STATUS.PROCESSING, SOURCE_STATUS.INDEXING, SOURCE_STATUS.READY] },
    });
  },

  async insertSource(db, doc) {
    assertWorkspaceId(doc.workspaceId);
    await db.collection(RAG_COLLECTIONS.SOURCES).insertOne(doc);
    return doc;
  },

  async updateSource(db, workspaceId, sourceId, updateFields) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.SOURCES).updateOne(
      { workspaceId: ws, sourceId },
      { $set: { ...updateFields, updatedAt: new Date() } }
    );
  },

  async listSources(
    db,
    workspaceId,
    { status, type, category, search, sortBy = "updatedAt", sortDir = "desc", page = 1, limit = 20 } = {}
  ) {
    const ws = assertWorkspaceId(workspaceId);
    const filter = { workspaceId: ws };
    if (status) {
      filter.status = status;
    } else {
      filter.status = { $ne: SOURCE_STATUS.ARCHIVED };
    }
    if (type) {
      filter.type = type;
    }
    if (category) {
      filter.category = category;
    }
    if (search && String(search).trim()) {
      const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { name: { $regex: escaped, $options: "i" } },
        { originalFilename: { $regex: escaped, $options: "i" } },
        { category: { $regex: escaped, $options: "i" } },
      ];
    }

    const allowedSort = new Set(["updatedAt", "createdAt", "name", "status", "type"]);
    const safeSortField = allowedSort.has(sortBy) ? sortBy : "updatedAt";
    const safeSortDir = sortDir === "asc" ? 1 : -1;

    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (Math.max(1, Number(page) || 1) - 1) * safeLimit;

    const col = db.collection(RAG_COLLECTIONS.SOURCES);
    const [items, total, categories] = await Promise.all([
      col
        .find(filter, { projection: { _id: 0, storagePath: 0, pendingStoragePath: 0 } })
        .sort({ [safeSortField]: safeSortDir })
        .skip(skip)
        .limit(safeLimit)
        .toArray(),
      col.countDocuments(filter),
      col.distinct("category", { workspaceId: ws, status: { $ne: SOURCE_STATUS.ARCHIVED } }),
    ]);

    return {
      items: items.map((item) => ({ ...item, category: item.category || "Général" })),
      total,
      categories: [...new Set(["Général", ...categories.filter(Boolean)])],
      page: Math.max(1, Number(page) || 1),
      limit: safeLimit,
    };
  },

  async listActiveChunkExcerpts(db, workspaceId, sourceId, limit = 20) {
    const ws = assertWorkspaceId(workspaceId);
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    return db
      .collection(RAG_COLLECTIONS.CHUNKS)
      .find(
        { workspaceId: ws, sourceId, isActive: true },
        {
          projection: {
            _id: 0,
            chunkIndex: 1,
            version: 1,
            pageNumber: 1,
            section: 1,
            content: 1,
          },
        }
      )
      .sort({ chunkIndex: 1 })
      .limit(safeLimit)
      .toArray();
  },

  async insertIngestionJob(db, jobDoc) {
    assertWorkspaceId(jobDoc.workspaceId);
    await db.collection(RAG_COLLECTIONS.JOBS).insertOne(jobDoc);
    return jobDoc;
  },

  async updateIngestionJob(db, workspaceId, jobId, updateFields) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.JOBS).updateOne(
      { workspaceId: ws, jobId },
      { $set: { ...updateFields, updatedAt: new Date() } }
    );
  },

  async listJobsForSource(db, workspaceId, sourceId, limit = 10) {
    const ws = assertWorkspaceId(workspaceId);
    return db
      .collection(RAG_COLLECTIONS.JOBS)
      .find({ workspaceId: ws, sourceId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
  },

  async countActiveChunks(db, workspaceId, sourceId) {
    const ws = assertWorkspaceId(workspaceId);
    return db.collection(RAG_COLLECTIONS.CHUNKS).countDocuments({
      workspaceId: ws,
      sourceId,
      isActive: true,
    });
  },

  async insertVersionChunksInactive(db, workspaceId, sourceId, version, chunks) {
    const ws = assertWorkspaceId(workspaceId);
    const col = db.collection(RAG_COLLECTIONS.CHUNKS);
    // Idempotent cleanup of any interrupted previous attempt for the SAME target version only
    await col.deleteMany({ workspaceId: ws, sourceId, version });
    if (chunks.length === 0) return 0;

    const docs = chunks.map((c) => ({
      ...c,
      workspaceId: ws,
      sourceId,
      version,
      isActive: false,
    }));
    const res = await col.insertMany(docs, { ordered: true });
    return res.insertedCount;
  },

  async activateVersionAndPurgeOld(db, workspaceId, sourceId, newVersion) {
    const ws = assertWorkspaceId(workspaceId);
    const col = db.collection(RAG_COLLECTIONS.CHUNKS);

    // 1. Activate the fully verified new version first (zero search gap)
    await col.updateMany(
      { workspaceId: ws, sourceId, version: newVersion },
      { $set: { isActive: true, activatedAt: new Date() } }
    );

    // 2. Deactivate & delete superseded versions strictly scoped to (workspaceId, sourceId)
    const deleted = await col.deleteMany({
      workspaceId: ws,
      sourceId,
      version: { $ne: newVersion },
    });

    return { purgedOldChunks: deleted.deletedCount };
  },

  async cleanupFailedVersionChunks(db, workspaceId, sourceId, failedVersion) {
    const ws = assertWorkspaceId(workspaceId);
    const res = await db.collection(RAG_COLLECTIONS.CHUNKS).deleteMany({
      workspaceId: ws,
      sourceId,
      version: failedVersion,
      isActive: false,
    });
    return res.deletedCount;
  },

  async deleteAllSourceData(db, workspaceId, sourceId) {
    const ws = assertWorkspaceId(workspaceId);
    const [chunkRes, sourceRes] = await Promise.all([
      db.collection(RAG_COLLECTIONS.CHUNKS).deleteMany({ workspaceId: ws, sourceId }),
      db.collection(RAG_COLLECTIONS.SOURCES).deleteOne({ workspaceId: ws, sourceId }),
    ]);
    await db.collection(RAG_COLLECTIONS.JOBS).updateMany(
      { workspaceId: ws, sourceId, status: { $in: ["PENDING", "PROCESSING"] } },
      { $set: { status: "CANCELLED", updatedAt: new Date() } }
    );
    return {
      deletedChunks: chunkRes.deletedCount,
      deletedSources: sourceRes.deletedCount,
    };
  },

  /**
   * Strictly workspace-isolated vector search ($vectorSearch with mandatory workspaceId prefilter).
   */
  async searchWorkspaceVectorChunks(db, workspaceId, queryVector, { limit = 5, sourceId = null } = {}) {
    const ws = assertWorkspaceId(workspaceId);
    const filter = {
      workspaceId: { $eq: ws },
      isActive: { $eq: true },
    };
    if (sourceId) {
      filter.sourceId = { $eq: sourceId };
    }

    return db
      .collection(RAG_COLLECTIONS.CHUNKS)
      .aggregate([
        {
          $vectorSearch: {
            index: RAG_INDEX_CONFIG.VECTOR_INDEX_NAME,
            path: RAG_INDEX_CONFIG.VECTOR_FIELD,
            queryVector,
            numCandidates: Math.max(limit * 10, 40),
            limit,
            filter,
          },
        },
        {
          $project: {
            _id: 0,
            workspaceId: 1,
            sourceId: 1,
            version: 1,
            chunkIndex: 1,
            content: 1,
            pageNumber: 1,
            section: 1,
            metadata: 1,
            score: { $meta: "vectorSearchScore" },
          },
        },
      ])
      .toArray();
  },

  /**
   * Strictly workspace-isolated full-text search ($search on zalisk_knowledge_text_idx)
   * with fuzzy matching (maxEdits: 1) to tolerate French typos while matching exact references.
   */
  async searchWorkspaceTextChunks(
    db,
    workspaceId,
    queryText,
    { limit = 10, sourceId = null, fuzzyMaxEdits = 1, fuzzyPrefixLength = 2 } = {}
  ) {
    const ws = assertWorkspaceId(workspaceId);
    const cleaned = String(queryText || "").trim();
    if (!cleaned) return [];

    const filters = [
      { equals: { path: "workspaceId", value: ws } },
      { equals: { path: "isActive", value: true } },
    ];
    if (sourceId) {
      filters.push({ equals: { path: "sourceId", value: sourceId } });
    }

    return db
      .collection(RAG_COLLECTIONS.CHUNKS)
      .aggregate([
        {
          $search: {
            index: RAG_INDEX_CONFIG.TEXT_INDEX_NAME,
            compound: {
              should: [
                {
                  text: {
                    query: cleaned,
                    path: ["content", "section"],
                    fuzzy: {
                      maxEdits: fuzzyMaxEdits,
                      prefixLength: fuzzyPrefixLength,
                    },
                  },
                },
                {
                  phrase: {
                    query: cleaned,
                    path: "content",
                    slop: 2,
                    score: { boost: { value: 2 } },
                  },
                },
              ],
              minimumShouldMatch: 1,
              filter: filters,
            },
          },
        },
        { $limit: limit },
        {
          $project: {
            _id: 0,
            workspaceId: 1,
            sourceId: 1,
            version: 1,
            chunkIndex: 1,
            content: 1,
            pageNumber: 1,
            section: 1,
            metadata: 1,
            score: { $meta: "searchScore" },
          },
        },
      ])
      .toArray();
  },

  /**
   * Returns a Map of active READY sources (`sourceId -> { name, activeVersion, type, sourceUrl }`)
   * strictly scoped to `workspaceId`, guaranteeing inactive/archived/superseded versions are never returned.
   */
  async getActiveReadySourcesMap(db, workspaceId, sourceIds = []) {
    const ws = assertWorkspaceId(workspaceId);
    if (!Array.isArray(sourceIds) || sourceIds.length === 0) return new Map();

    const uniqueIds = [...new Set(sourceIds.filter(Boolean))];
    const docs = await db
      .collection(RAG_COLLECTIONS.SOURCES)
      .find(
        {
          workspaceId: ws,
          sourceId: { $in: uniqueIds },
          status: SOURCE_STATUS.READY,
          activeVersion: { $gt: 0 },
        },
        {
          projection: {
            _id: 0,
            sourceId: 1,
            name: 1,
            activeVersion: 1,
            type: 1,
            sourceUrl: 1,
          },
        }
      )
      .toArray();

    return new Map(docs.map((d) => [d.sourceId, d]));
  },
};
