import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { getRagDb } from "../config/mongoRag.js";
import {
  INGESTION_STAGES,
  RAG_INGESTION_LIMITS,
  SOURCE_ORIGIN,
  SOURCE_STATUS,
  SOURCE_TYPES,
} from "../rag/ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../rag/ragErrors.js";
import { ensureStandardRagIndexes, ragRepository } from "../rag/ragRepository.js";
import { invalidateWorkspaceAiCache } from "../rag/copilot/copilotResponseCache.js";
import {
  buildRagDocumentDir,
  detectAndValidateMagicBytes,
  generatePhysicalFileName,
} from "../utils/ragStorage.js";
import { validateExternalUrl } from "../utils/ragSecurity.js";
import { queueManager, QUEUE_NAMES } from "../queues/queueManager.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";

const MIME_TO_SOURCE_TYPE = {
  "application/pdf": SOURCE_TYPES.PDF,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": SOURCE_TYPES.DOCX,
  "text/plain": SOURCE_TYPES.TXT,
  "text/markdown": SOURCE_TYPES.TXT,
};

function sanitizeDisplayName(raw, fallback = "Document") {
  const cleaned = path
    .basename(String(raw || fallback).trim())
    .replace(/[\r\n\t<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return cleaned || fallback;
}

async function recordAuditSafe(workspaceId, userId, action, entityId, details = {}) {
  try {
    await prisma.auditLog.create({
      data: {
        workspaceId,
        userId: userId || null,
        action,
        entityType: "KNOWLEDGE_SOURCE",
        entityId,
        details,
      },
    });
  } catch (err) {
    logger.warn(`[KnowledgeService] Échec enregistrement AuditLog (${action}): ${err.message}`);
  }
}

async function enqueueIngestionJob({ workspaceId, sourceId, jobId, targetVersion }) {
  // Never store binary files or embeddings in Redis — lightweight reference payload only
  const res = await queueManager.addJob(
    QUEUE_NAMES.RAG_INGESTION,
    INGESTION_STAGES.INGEST_DOCUMENT,
    {
      workspaceId,
      sourceId,
      jobId,
      targetVersion,
    },
    {
      jobId: `rag_${workspaceId}_${sourceId}_v${targetVersion}_${jobId.slice(-8)}`,
      attempts: 3,
      backoff: { type: "ragBackoff" },
      removeOnComplete: { count: 100, age: 3600 },
      removeOnFail: { count: 200, age: 86400 },
    }
  );

  if (!res.success) {
    throw new RagError(
      RAG_ERROR_CODES.INGESTION_INTERRUPTED,
      `Impossible de mettre en file d'attente le traitement RAG : ${res.error || "Redis indisponible"}`,
      503,
      { retryable: true }
    );
  }
  return res.jobId;
}

/**
 * Imports a PDF, DOCX, or TXT upload into persistent storage (`rag_documents`),
 * registers metadata in MongoDB (`knowledge_sources` + `ingestion_jobs`), and queues async processing.
 * Supports idempotent deduplication (same SHA-256) and atomic versioned replacement (`replaceSourceId`).
 */
function sanitizeCategory(raw) {
  const cleaned = String(raw || "")
    .replace(/[\r\n\t<>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return cleaned || "Général";
}

function sanitizeSourcePublic(doc) {
  if (!doc) return null;
  const { _id, storagePath, pendingStoragePath, ...rest } = doc;
  return {
    ...rest,
    category: rest.category || "Général",
  };
}

export async function importUploadedDocument({
  workspaceId,
  userId,
  file,
  name,
  category = "Général",
  replaceSourceId = null,
}) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Aucun fichier valide n'a été transmis.", 400);
  }

  if (file.buffer.length > RAG_INGESTION_LIMITS.maxFileSizeBytes) {
    throw new RagError(
      RAG_ERROR_CODES.FILE_TOO_LARGE,
      `Le fichier dépasse la taille maximale autorisée (${Math.round(RAG_INGESTION_LIMITS.maxFileSizeBytes / (1024 * 1024))} Mo).`,
      413
    );
  }

  // Validate real binary signature (magic bytes) — rejects executables and disguised formats
  const magic = detectAndValidateMagicBytes(file.buffer, file.mimetype);
  if (!magic.valid) {
    if (magic.reason === "EXECUTABLE_BLOCKED") {
      throw new RagError(
        RAG_ERROR_CODES.MALICIOUS_DOCUMENT,
        "Fichier exécutable interdit pour des raisons de sécurité.",
        400
      );
    }
    if (magic.reason === "FILE_TOO_LARGE") {
      throw new RagError(RAG_ERROR_CODES.FILE_TOO_LARGE, "Fichier trop volumineux.", 413);
    }
    throw new RagError(
      RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
      "Format de fichier non pris en charge ou incohérent. Formats autorisés : PDF, DOCX, TXT.",
      415
    );
  }

  if (!RAG_INGESTION_LIMITS.allowedUploadMimes.has(magic.mimeType)) {
    throw new RagError(
      RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
      `Format non pris en charge pour l'ingestion documentaire (${magic.mimeType}). Formats acceptés : PDF, DOCX, TXT.`,
      415
    );
  }

  const sourceType = MIME_TO_SOURCE_TYPE[magic.mimeType];
  const { sha256, fileName } = generatePhysicalFileName(file.buffer, magic.ext);
  const originalFilename = sanitizeDisplayName(file.originalname, `document${magic.ext}`);
  const displayName = sanitizeDisplayName(name || originalFilename, originalFilename);
  const safeCategory = sanitizeCategory(category);

  const db = await getRagDb();
  await ensureStandardRagIndexes(db);

  // Deduplication check when creating a new source (prevents duplicate chunks on re-import)
  if (!replaceSourceId) {
    const duplicate = await ragRepository.findActiveSourceByChecksum(db, workspaceId, sha256);
    if (duplicate) {
      return {
        source: duplicate,
        job: null,
        deduplicated: true,
      };
    }
  }

  let sourceId = `src_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  let targetVersion = 1;
  let existingSource = null;

  if (replaceSourceId) {
    existingSource = await ragRepository.findSourceById(db, workspaceId, replaceSourceId);
    if (!existingSource || existingSource.status === SOURCE_STATUS.ARCHIVED) {
      throw new RagError(
        RAG_ERROR_CODES.SOURCE_NOT_FOUND,
        "Source documentaire à remplacer introuvable dans cet espace de travail.",
        404
      );
    }
    if (existingSource.pendingVersion) {
      throw new RagError(
        RAG_ERROR_CODES.INGESTION_IN_PROGRESS,
        "Une ingestion est déjà en cours pour cette source.",
        409
      );
    }
    sourceId = existingSource.sourceId;
    targetVersion = Number(existingSource.activeVersion || 0) + 1;
  }

  // Persist original binary file outside MongoDB under /data/rag-docs/{workspaceId}/{sourceId}/v{version}/
  const targetDir = buildRagDocumentDir(workspaceId, sourceId, targetVersion);
  await fs.mkdir(targetDir, { recursive: true, mode: 0o750 });
  const storagePath = path.resolve(targetDir, fileName);
  if (!storagePath.startsWith(targetDir + path.sep)) {
    throw new RagError(RAG_ERROR_CODES.INVALID_DOCUMENT, "Chemin de stockage non autorisé.", 400);
  }
  await fs.writeFile(storagePath, file.buffer, { mode: 0o640 });

  const now = new Date();
  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  if (existingSource) {
    await ragRepository.updateSource(db, workspaceId, sourceId, {
      name: displayName,
      category: safeCategory,
      type: sourceType,
      origin: SOURCE_ORIGIN.UPLOAD,
      originalFilename,
      mimeType: magic.mimeType,
      pendingStoragePath: storagePath,
      fileSize: file.buffer.length,
      checksum: sha256,
      pendingVersion: targetVersion,
      lastJobId: jobId,
      error: null,
    });
  } else {
    await ragRepository.insertSource(db, {
      workspaceId,
      sourceId,
      name: displayName,
      category: safeCategory,
      type: sourceType,
      origin: SOURCE_ORIGIN.UPLOAD,
      originalFilename,
      mimeType: magic.mimeType,
      storagePath,
      pendingStoragePath: null,
      sourceUrl: null,
      fileSize: file.buffer.length,
      checksum: sha256,
      status: SOURCE_STATUS.PENDING,
      activeVersion: 0,
      pendingVersion: targetVersion,
      chunkCount: 0,
      pageCount: null,
      createdByUserId: userId || null,
      lastJobId: jobId,
      createdAt: now,
      updatedAt: now,
      lastIndexedAt: null,
      error: null,
    });
  }

  const jobDoc = {
    workspaceId,
    sourceId,
    jobId,
    targetVersion,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    createdByUserId: userId || null,
    createdAt: now,
    updatedAt: now,
    error: null,
  };
  await ragRepository.insertIngestionJob(db, jobDoc);

  await enqueueIngestionJob({ workspaceId, sourceId, jobId, targetVersion });
  await recordAuditSafe(workspaceId, userId, "KNOWLEDGE_DOCUMENT_IMPORTED", sourceId, {
    type: sourceType,
    targetVersion,
    fileSize: file.buffer.length,
    isReplacement: Boolean(existingSource),
  });

  const savedSource = await ragRepository.findSourceById(db, workspaceId, sourceId);
  return {
    source: sanitizeSourcePublic(savedSource),
    job: jobDoc,
    deduplicated: false,
  };
}

/**
 * Validates an external URL against SSRF/private IP rules, registers metadata in MongoDB,
 * and queues asynchronous extraction + indexing in `rag-worker`.
 */
export async function importUrlSource({
  workspaceId,
  userId,
  url,
  name = null,
  category = "Général",
  replaceSourceId = null,
  requireHttps,
}) {
  let validated;
  try {
    validated = await validateExternalUrl(url, { requireHttps });
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.URL_SECURITY_BLOCKED,
      err.message || "URL bloquée pour raison de sécurité.",
      400
    );
  }

  const normalizedUrl = validated.url.toString();
  const urlChecksum = crypto.createHash("sha256").update(`url:${normalizedUrl}`).digest("hex");
  const displayName = sanitizeDisplayName(
    name || `${validated.url.hostname}${validated.url.pathname === "/" ? "" : validated.url.pathname}`,
    validated.url.hostname
  );

  const db = await getRagDb();
  await ensureStandardRagIndexes(db);

  if (!replaceSourceId) {
    const duplicate = await ragRepository.findActiveSourceByUrl(db, workspaceId, normalizedUrl);
    if (duplicate) {
      return {
        source: duplicate,
        job: null,
        deduplicated: true,
      };
    }
  }

  let sourceId = `src_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  let targetVersion = 1;
  let existingSource = null;

  if (replaceSourceId) {
    existingSource = await ragRepository.findSourceById(db, workspaceId, replaceSourceId);
    if (!existingSource || existingSource.status === SOURCE_STATUS.ARCHIVED) {
      throw new RagError(RAG_ERROR_CODES.SOURCE_NOT_FOUND, "Source URL introuvable.", 404);
    }
    if (existingSource.pendingVersion) {
      throw new RagError(
        RAG_ERROR_CODES.INGESTION_IN_PROGRESS,
        "Une ingestion est déjà en cours pour cette source.",
        409
      );
    }
    sourceId = existingSource.sourceId;
    targetVersion = Number(existingSource.activeVersion || 0) + 1;
  }

  const now = new Date();
  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  if (existingSource) {
    await ragRepository.updateSource(db, workspaceId, sourceId, {
      name: displayName,
      category: sanitizeCategory(category),
      type: SOURCE_TYPES.URL,
      origin: SOURCE_ORIGIN.URL,
      sourceUrl: normalizedUrl,
      checksum: urlChecksum,
      pendingVersion: targetVersion,
      lastJobId: jobId,
      error: null,
    });
  } else {
    await ragRepository.insertSource(db, {
      workspaceId,
      sourceId,
      name: displayName,
      category: sanitizeCategory(category),
      type: SOURCE_TYPES.URL,
      origin: SOURCE_ORIGIN.URL,
      originalFilename: null,
      mimeType: "text/html",
      storagePath: null,
      pendingStoragePath: null,
      sourceUrl: normalizedUrl,
      fileSize: 0,
      checksum: urlChecksum,
      status: SOURCE_STATUS.PENDING,
      activeVersion: 0,
      pendingVersion: targetVersion,
      chunkCount: 0,
      pageCount: null,
      createdByUserId: userId || null,
      lastJobId: jobId,
      createdAt: now,
      updatedAt: now,
      lastIndexedAt: null,
      error: null,
    });
  }

  const jobDoc = {
    workspaceId,
    sourceId,
    jobId,
    targetVersion,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    createdByUserId: userId || null,
    createdAt: now,
    updatedAt: now,
    error: null,
  };
  await ragRepository.insertIngestionJob(db, jobDoc);

  await enqueueIngestionJob({ workspaceId, sourceId, jobId, targetVersion });
  await recordAuditSafe(workspaceId, userId, "KNOWLEDGE_URL_IMPORTED", sourceId, {
    sourceUrl: normalizedUrl,
    targetVersion,
  });

  const savedSource = await ragRepository.findSourceById(db, workspaceId, sourceId);
  return {
    source: sanitizeSourcePublic(savedSource),
    job: jobDoc,
    deduplicated: false,
  };
}

export async function listWorkspaceSources({
  workspaceId,
  status,
  type,
  category,
  search,
  sortBy,
  sortDir,
  page,
  limit,
}) {
  const db = await getRagDb();
  await ensureStandardRagIndexes(db);
  return ragRepository.listSources(db, workspaceId, {
    status,
    type,
    category,
    search,
    sortBy,
    sortDir,
    page,
    limit,
  });
}

export async function updateWorkspaceSourceMetadata({ workspaceId, userId, sourceId, name, category }) {
  const db = await getRagDb();
  const existing = await ragRepository.findSourceById(db, workspaceId, sourceId);
  if (!existing || existing.status === SOURCE_STATUS.ARCHIVED) {
    throw new RagError(RAG_ERROR_CODES.SOURCE_NOT_FOUND, "Source documentaire introuvable.", 404);
  }

  const updates = {};
  if (name !== undefined) updates.name = sanitizeDisplayName(name, existing.name);
  if (category !== undefined) updates.category = sanitizeCategory(category);

  if (Object.keys(updates).length > 0) {
    await ragRepository.updateSource(db, workspaceId, sourceId, updates);
    await recordAuditSafe(workspaceId, userId, "KNOWLEDGE_SOURCE_UPDATED", sourceId, updates);
    await invalidateWorkspaceAiCache(workspaceId, { db }).catch(() => {});
  }

  const refreshed = await ragRepository.findSourceById(db, workspaceId, sourceId);
  return { source: sanitizeSourcePublic(refreshed) };
}

export async function getWorkspaceSourceDetail({ workspaceId, sourceId }) {
  const db = await getRagDb();
  const source = await ragRepository.findSourceById(db, workspaceId, sourceId);
  if (!source) {
    throw new RagError(RAG_ERROR_CODES.SOURCE_NOT_FOUND, "Source documentaire introuvable.", 404);
  }
  const [jobs, activeChunkCount, chunksPreview] = await Promise.all([
    ragRepository.listJobsForSource(db, workspaceId, sourceId, 10),
    ragRepository.countActiveChunks(db, workspaceId, sourceId),
    ragRepository.listActiveChunkExcerpts(db, workspaceId, sourceId, 20),
  ]);

  return {
    source: sanitizeSourcePublic(source),
    activeChunkCount,
    jobs,
    chunksPreview,
  };
}

export async function deleteWorkspaceSource({ workspaceId, userId, sourceId }) {
  const db = await getRagDb();
  const source = await ragRepository.findSourceById(db, workspaceId, sourceId);
  if (!source) {
    throw new RagError(RAG_ERROR_CODES.SOURCE_NOT_FOUND, "Source documentaire introuvable.", 404);
  }

  // 1. Delete chunks & source document strictly scoped to (workspaceId, sourceId)
  const dbResult = await ragRepository.deleteAllSourceData(db, workspaceId, sourceId);

  // 2. Remove physical document directory on rag_documents volume
  try {
    const versionDir = buildRagDocumentDir(workspaceId, sourceId, 1);
    const sourceRootDir = path.dirname(versionDir);
    await fs.rm(sourceRootDir, { recursive: true, force: true });
  } catch (err) {
    logger.warn(`[KnowledgeService] Suppression physique partielle pour ${sourceId}: ${err.message}`);
  }

  await recordAuditSafe(workspaceId, userId, "KNOWLEDGE_SOURCE_DELETED", sourceId, {
    deletedChunks: dbResult.deletedChunks,
  });

  await invalidateWorkspaceAiCache(workspaceId, { db }).catch(() => {});

  return {
    sourceId,
    deleted: true,
    deletedChunks: dbResult.deletedChunks,
  };
}

export async function retryWorkspaceSourceIngestion({ workspaceId, userId, sourceId }) {
  const db = await getRagDb();
  const source = await ragRepository.findSourceById(db, workspaceId, sourceId);
  if (!source || source.status === SOURCE_STATUS.ARCHIVED) {
    throw new RagError(RAG_ERROR_CODES.SOURCE_NOT_FOUND, "Source documentaire introuvable.", 404);
  }

  if (
    [SOURCE_STATUS.PENDING, SOURCE_STATUS.PROCESSING, SOURCE_STATUS.INDEXING].includes(source.status) &&
    source.pendingVersion
  ) {
    throw new RagError(
      RAG_ERROR_CODES.INGESTION_IN_PROGRESS,
      "Un traitement est déjà en cours pour cette source.",
      409
    );
  }

  const targetVersion = Number(source.activeVersion || 0) + 1;
  const now = new Date();
  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  await ragRepository.updateSource(db, workspaceId, sourceId, {
    ...(source.activeVersion > 0 ? {} : { status: SOURCE_STATUS.PENDING }),
    pendingVersion: targetVersion,
    lastJobId: jobId,
    error: null,
  });

  const jobDoc = {
    workspaceId,
    sourceId,
    jobId,
    targetVersion,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    trigger: "RETRY",
    createdByUserId: userId || null,
    createdAt: now,
    updatedAt: now,
    error: null,
  };
  await ragRepository.insertIngestionJob(db, jobDoc);
  await enqueueIngestionJob({ workspaceId, sourceId, jobId, targetVersion });
  await recordAuditSafe(workspaceId, userId, "KNOWLEDGE_SOURCE_RETRIED", sourceId, { targetVersion });

  return { sourceId, job: jobDoc };
}

export async function reindexWorkspaceSource({ workspaceId, userId, sourceId }) {
  const db = await getRagDb();
  const source = await ragRepository.findSourceById(db, workspaceId, sourceId);
  if (!source || source.status === SOURCE_STATUS.ARCHIVED) {
    throw new RagError(RAG_ERROR_CODES.SOURCE_NOT_FOUND, "Source documentaire introuvable.", 404);
  }

  if (source.pendingVersion) {
    throw new RagError(
      RAG_ERROR_CODES.INGESTION_IN_PROGRESS,
      "Une réindexation est déjà en cours pour cette source.",
      409
    );
  }

  const targetVersion = Number(source.activeVersion || 0) + 1;
  const now = new Date();
  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  // Keep existing activeVersion live while targetVersion processes!
  await ragRepository.updateSource(db, workspaceId, sourceId, {
    pendingVersion: targetVersion,
    lastJobId: jobId,
    error: null,
  });

  const jobDoc = {
    workspaceId,
    sourceId,
    jobId,
    targetVersion,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    trigger: "REINDEX",
    createdByUserId: userId || null,
    createdAt: now,
    updatedAt: now,
    error: null,
  };
  await ragRepository.insertIngestionJob(db, jobDoc);
  await enqueueIngestionJob({ workspaceId, sourceId, jobId, targetVersion });
  await recordAuditSafe(workspaceId, userId, "KNOWLEDGE_SOURCE_REINDEX_REQUESTED", sourceId, {
    previousVersion: source.activeVersion,
    targetVersion,
  });

  return { sourceId, previousVersion: source.activeVersion, targetVersion, job: jobDoc };
}
