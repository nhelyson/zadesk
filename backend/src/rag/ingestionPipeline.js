import fs from "fs/promises";
import path from "path";
import {
  INGESTION_STAGES,
  RAG_EMBEDDING_CONFIG,
  SOURCE_ORIGIN,
  SOURCE_STATUS,
  SOURCE_TYPES,
} from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";
import {
  extractDocxBuffer,
  extractFromUrl,
  extractPdfBuffer,
  extractTxtBuffer,
} from "./extractors/index.js";
import { chunkExtractedDocument } from "./chunker.js";
import { generateEmbeddings, validateEmbeddingVectors } from "./cloudflareEmbeddings.js";
import {
  ensureRagSearchIndexes,
  ensureStandardRagIndexes,
  ragRepository,
} from "./ragRepository.js";
import { withRagTempDir } from "../utils/ragStorage.js";
import { logger } from "../utils/logger.js";
import { invalidateWorkspaceAiCache } from "./copilot/copilotResponseCache.js";

/**
 * Executes the full 5-stage versioned ingestion pipeline for a single knowledge source:
 *   1. INGEST_DOCUMENT    (10%) — validate source record & target version
 *   2. EXTRACT_DOCUMENT   (30%) — extract structured blocks (PDF / DOCX / TXT / URL)
 *   3. CHUNK_DOCUMENT     (50%) — smart French-aware chunking with overlap & section/page refs
 *   4. GENERATE_EMBEDDINGS(80%) — batched @cf/baai/bge-m3 1024-dim embeddings + validation
 *   5. INDEX_DOCUMENT    (100%) — verify MongoDB vector index, write chunks, atomic version swap
 *
 * Versioning safety:
 *   If `source.activeVersion > 0`, the existing active version remains 100% live throughout processing.
 *   On ANY failure, partial chunks for `targetVersion` are purged and the previous activeVersion stays intact.
 *
 * @param {{
 *   db: import("mongodb").Db,
 *   workspaceId: string,
 *   sourceId: string,
 *   jobId: string,
 *   targetVersion: number,
 *   attempt?: number,
 *   maxAttempts?: number,
 * }} params
 * @param {{
 *   embedFn?: typeof generateEmbeddings,
 *   fetchUrlImpl?: Function,
 *   ensureSearchIndexesFn?: typeof ensureRagSearchIndexes,
 *   onProgress?: (progress: number, stage: string) => Promise<void> | void,
 *   requireHttpsForUrl?: boolean,
 * }} [deps]
 */
export async function runDocumentIngestionPipeline(params, deps = {}) {
  const {
    db,
    workspaceId,
    sourceId,
    jobId,
    targetVersion,
    attempt = 1,
    maxAttempts = 3,
  } = params;

  const {
    embedFn = generateEmbeddings,
    fetchUrlImpl,
    ensureSearchIndexesFn = ensureRagSearchIndexes,
    onProgress,
    requireHttpsForUrl,
  } = deps;

  const reportStage = async (stage, progress, extraJobFields = {}) => {
    await ragRepository.updateIngestionJob(db, workspaceId, jobId, {
      status: "PROCESSING",
      stage,
      progress,
      attempts: attempt,
      ...extraJobFields,
    });
    if (typeof onProgress === "function") {
      await onProgress(progress, stage);
    }
  };

  await ensureStandardRagIndexes(db);

  // =========================================================================
  // STAGE 1: INGEST_DOCUMENT
  // =========================================================================
  const source = await ragRepository.findSourceById(db, workspaceId, sourceId);
  if (!source) {
    throw new RagError(
      RAG_ERROR_CODES.SOURCE_NOT_FOUND,
      `Source documentaire introuvable (${sourceId}).`,
      404
    );
  }

  if (source.status === SOURCE_STATUS.ARCHIVED) {
    logger.info(`[RAG:Pipeline] Source ${sourceId} archivée — ingestion annulée proprement.`);
    await ragRepository.updateIngestionJob(db, workspaceId, jobId, {
      status: "CANCELLED",
      stage: INGESTION_STAGES.INGEST_DOCUMENT,
    });
    return { skipped: true, reason: "SOURCE_ARCHIVED" };
  }

  const hasPreviousActiveVersion = Number(source.activeVersion || 0) > 0;
  const previousStoragePath = source.storagePath || null;

  await reportStage(INGESTION_STAGES.INGEST_DOCUMENT, 10, { startedAt: new Date() });

  // Only transition top-level status to PROCESSING if no prior version is live;
  // if a prior version is live, track `pendingVersion` while keeping the source queryable!
  await ragRepository.updateSource(db, workspaceId, sourceId, {
    ...(hasPreviousActiveVersion ? {} : { status: SOURCE_STATUS.PROCESSING }),
    pendingVersion: targetVersion,
    lastJobId: jobId,
    error: null,
  });

  try {
    return await withRagTempDir(jobId, async () => {
      // =====================================================================
      // STAGE 2: EXTRACT_DOCUMENT
      // =====================================================================
      await reportStage(INGESTION_STAGES.EXTRACT_DOCUMENT, 30);

      let extracted;
      const targetStoragePath =
        source.pendingStoragePath && source.pendingVersion === targetVersion
          ? source.pendingStoragePath
          : source.storagePath;

      if (source.origin === SOURCE_ORIGIN.URL) {
        extracted = await extractFromUrl(source.sourceUrl, {
          fetchUrlImpl,
          requireHttps: requireHttpsForUrl,
        });
      } else {
        if (!targetStoragePath) {
          throw new RagError(
            RAG_ERROR_CODES.INVALID_DOCUMENT,
            "Chemin de stockage physique absent pour ce document.",
            400
          );
        }
        let fileBuffer;
        try {
          fileBuffer = await fs.readFile(targetStoragePath);
        } catch (err) {
          throw new RagError(
            RAG_ERROR_CODES.EXTRACTION_FAILED,
            "Fichier original introuvable dans le volume de stockage.",
            422,
            { cause: err }
          );
        }

        if (source.type === SOURCE_TYPES.PDF) {
          extracted = await extractPdfBuffer(fileBuffer);
        } else if (source.type === SOURCE_TYPES.DOCX) {
          extracted = await extractDocxBuffer(fileBuffer);
        } else if (source.type === SOURCE_TYPES.TXT) {
          extracted = await extractTxtBuffer(fileBuffer);
        } else {
          throw new RagError(
            RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
            `Format de document non pris en charge : ${source.type}`,
            415
          );
        }
      }

      // =====================================================================
      // STAGE 3: CHUNK_DOCUMENT
      // =====================================================================
      await reportStage(INGESTION_STAGES.CHUNK_DOCUMENT, 50, {
        extractedStats: extracted.metadata || null,
      });

      const chunks = chunkExtractedDocument({
        workspaceId,
        sourceId,
        version: targetVersion,
        sourceName: source.name,
        sourceUrl: source.sourceUrl || null,
        title: extracted.title || source.name,
        blocks: extracted.blocks,
      });

      // =====================================================================
      // STAGE 4: GENERATE_EMBEDDINGS (@cf/baai/bge-m3 — 1024 dimensions)
      // =====================================================================
      await reportStage(INGESTION_STAGES.GENERATE_EMBEDDINGS, 65, {
        chunkCount: chunks.length,
      });

      const texts = chunks.map((c) => c.content);
      const embedResult = await embedFn(texts, {
        onBatchProgress: async (done, total) => {
          const pct = 65 + Math.round((done / Math.max(1, total)) * 20);
          await reportStage(INGESTION_STAGES.GENERATE_EMBEDDINGS, Math.min(85, pct));
        },
      });

      // Mandatory defensive validation — never index a chunk with missing or malformed vector
      validateEmbeddingVectors(
        embedResult.vectors,
        chunks.length,
        RAG_EMBEDDING_CONFIG.dimensions
      );

      const enrichedChunks = chunks.map((chunk, idx) => ({
        ...chunk,
        embedding: embedResult.vectors[idx],
        embeddingModel: embedResult.model || RAG_EMBEDDING_CONFIG.model,
        embeddingDimensions: embedResult.dimensions || RAG_EMBEDDING_CONFIG.dimensions,
      }));

      // =====================================================================
      // STAGE 5: INDEX_DOCUMENT (Verify index -> insert inactive -> atomic swap)
      // =====================================================================
      await reportStage(INGESTION_STAGES.INDEX_DOCUMENT, 90);
      if (!hasPreviousActiveVersion) {
        await ragRepository.updateSource(db, workspaceId, sourceId, {
          status: SOURCE_STATUS.INDEXING,
        });
      }

      // 5.1 Ensure vector & text indexes exist and match 1024d + workspaceId prefilter
      await ensureSearchIndexesFn(db, { waitForReady: true });

      // 5.2 Write new version chunks as inactive first
      const insertedCount = await ragRepository.insertVersionChunksInactive(
        db,
        workspaceId,
        sourceId,
        targetVersion,
        enrichedChunks
      );

      if (insertedCount !== enrichedChunks.length) {
        throw new RagError(
          RAG_ERROR_CODES.INGESTION_INTERRUPTED,
          `Nombre de chunks insérés incohérent (${insertedCount}/${enrichedChunks.length}).`,
          500,
          { retryable: true }
        );
      }

      // 5.3 Atomic promotion: activate new version, update source metadata, purge old chunks
      const { purgedOldChunks } = await ragRepository.activateVersionAndPurgeOld(
        db,
        workspaceId,
        sourceId,
        targetVersion
      );

      const now = new Date();
      await ragRepository.updateSource(db, workspaceId, sourceId, {
        status: SOURCE_STATUS.READY,
        activeVersion: targetVersion,
        pendingVersion: null,
        storagePath: targetStoragePath || source.storagePath,
        pendingStoragePath: null,
        name: source.name || extracted.title || source.originalFilename || source.sourceUrl,
        chunkCount: insertedCount,
        pageCount: extracted.pageCount ?? null,
        embeddingModel: embedResult.model || RAG_EMBEDDING_CONFIG.model,
        embeddingDimensions: embedResult.dimensions || RAG_EMBEDDING_CONFIG.dimensions,
        lastIndexedAt: now,
        error: null,
      });

      await ragRepository.updateIngestionJob(db, workspaceId, jobId, {
        status: "COMPLETED",
        stage: INGESTION_STAGES.INDEX_DOCUMENT,
        progress: 100,
        chunkCount: insertedCount,
        purgedOldChunks,
        completedAt: now,
        error: null,
      });

      // 5.4 Controlled cleanup of superseded physical version directory (ONLY after new version is READY)
      if (
        hasPreviousActiveVersion &&
        previousStoragePath &&
        targetStoragePath &&
        previousStoragePath !== targetStoragePath
      ) {
        await fs.rm(path.dirname(previousStoragePath), { recursive: true, force: true }).catch(() => {});
      }

      logger.info(`[RAG:Pipeline] Ingestion terminée avec succès`, {
        workspaceId,
        sourceId,
        version: targetVersion,
        chunkCount: insertedCount,
        purgedOldChunks,
      });

      await invalidateWorkspaceAiCache(workspaceId, { db }).catch(() => {});

      return {
        success: true,
        workspaceId,
        sourceId,
        version: targetVersion,
        chunkCount: insertedCount,
        purgedOldChunks,
        embeddingModel: embedResult.model || RAG_EMBEDDING_CONFIG.model,
        embeddingDimensions: embedResult.dimensions || RAG_EMBEDDING_CONFIG.dimensions,
      };
    });
  } catch (err) {
    // Cleanup any partial inactive chunks for the failed targetVersion without touching activeVersion!
    await ragRepository
      .cleanupFailedVersionChunks(db, workspaceId, sourceId, targetVersion)
      .catch(() => {});

    const errorInfo = {
      code: err?.code || RAG_ERROR_CODES.INGESTION_INTERRUPTED,
      message: err?.message || "Erreur inattendue durant l'ingestion documentaire.",
      retryable: Boolean(err?.retryable),
      at: new Date(),
    };

    const isFinalFailure = !errorInfo.retryable || attempt >= maxAttempts;

    await ragRepository
      .updateIngestionJob(db, workspaceId, jobId, {
        status: isFinalFailure ? "FAILED" : "RETRYING",
        attempts: attempt,
        error: errorInfo,
        ...(isFinalFailure ? { failedAt: new Date() } : {}),
      })
      .catch(() => {});

    if (isFinalFailure) {
      // Preserve old active version if one already exists!
      await ragRepository
        .updateSource(db, workspaceId, sourceId, {
          status: hasPreviousActiveVersion ? SOURCE_STATUS.READY : SOURCE_STATUS.FAILED,
          pendingVersion: null,
          pendingStoragePath: null,
          error: errorInfo,
        })
        .catch(() => {});
    }

    throw err;
  }
}
