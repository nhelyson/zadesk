import fs from "fs/promises";
import path from "path";
import { env } from "../../config/env.js";
import { getRagDb } from "../../config/mongoRag.js";
import { resolveChatAttachmentFile } from "../../utils/chatAttachments.js";
import { queueManager, QUEUE_NAMES } from "../../queues/queueManager.js";
import { logger } from "../../utils/logger.js";
import {
  VISION_ANALYSIS_STATUS,
  VISION_CONFIG,
  VISION_DOCUMENT_TYPES,
  VISION_READABILITY_LEVELS,
} from "../ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../ragErrors.js";
import {
  assertAuthorizedAttachmentPath,
  identifyAndValidateAttachment,
} from "./attachmentValidator.js";
import { extractPdfPagesForAnalysis } from "./pdfVisionExtractor.js";
import {
  analyzeImageWithCloudflareVision,
  structureExtractedPdfText,
} from "./cloudflareVision.js";
import { validateAndHardenVisionOutput } from "./visionSchema.js";
import { ensureVisionIndexes, visionRepository } from "./visionRepository.js";
import { confrontVisionAnalysisWithRag } from "./visionRagBridge.js";

export const VISION_JOB_NAME = "VISION_ANALYZE_ATTACHMENT";

const VISION_SUPPORTED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".pdf"]);

/**
 * Merges multiple page-level Vision/text analyses into a single coherent Zod-hardened structure.
 */
export function mergeMultiPageAnalyses(pageResults = [], extraWarnings = []) {
  if (pageResults.length === 0) {
    return validateAndHardenVisionOutput(
      {
        documentType: VISION_DOCUMENT_TYPES.UNIDENTIFIABLE,
        summary: "Aucune page exploitable n'a pu être analysée.",
        extractedFields: [],
        lineItems: [],
        visibleText: "",
        observations: [],
        uncertainties: ["Aucun contenu visuel ou textuel n'a pu être extrait."],
        requiresHuman: true,
        warnings: extraWarnings,
        pagesProcessed: 0,
        readabilityOverall: VISION_READABILITY_LEVELS.UNREADABLE,
      },
      { pagesProcessed: 0, extraWarnings }
    );
  }

  if (pageResults.length === 1) {
    return validateAndHardenVisionOutput(pageResults[0].analysis, {
      pagesProcessed: pageResults[0].analysis.pagesProcessed || 1,
      extraWarnings,
    });
  }

  // Prefer first identifiable documentType across pages
  const primaryType =
    pageResults.find((r) => r.analysis.documentType !== VISION_DOCUMENT_TYPES.UNIDENTIFIABLE)
      ?.analysis.documentType || VISION_DOCUMENT_TYPES.UNIDENTIFIABLE;

  const summaries = pageResults.map((r) => r.analysis.summary).filter(Boolean);
  const extractedFields = [];
  const lineItems = [];
  const visibleTexts = [];
  const observations = [];
  const uncertainties = [];
  const warnings = [...extraWarnings];
  let requiresHuman = false;
  let worstReadability = VISION_READABILITY_LEVELS.HIGH;

  const readabilityRank = {
    [VISION_READABILITY_LEVELS.HIGH]: 3,
    [VISION_READABILITY_LEVELS.MEDIUM]: 2,
    [VISION_READABILITY_LEVELS.LOW]: 1,
    [VISION_READABILITY_LEVELS.UNREADABLE]: 0,
  };

  for (const item of pageResults) {
    const a = item.analysis;
    if (a.requiresHuman) requiresHuman = true;
    if ((readabilityRank[a.readabilityOverall] ?? 2) < (readabilityRank[worstReadability] ?? 3)) {
      worstReadability = a.readabilityOverall;
    }
    extractedFields.push(...(a.extractedFields || []));
    lineItems.push(...(a.lineItems || []));
    if (a.visibleText) visibleTexts.push(a.visibleText);
    observations.push(...(a.observations || []));
    uncertainties.push(...(a.uncertainties || []));
    warnings.push(...(a.warnings || []));
  }

  const totalPages = pageResults.reduce((acc, r) => acc + (r.analysis.pagesProcessed || 1), 0);

  return validateAndHardenVisionOutput(
    {
      documentType: primaryType,
      summary: summaries.slice(0, 3).join(" ").slice(0, 1450),
      extractedFields: extractedFields.slice(0, 60),
      lineItems: lineItems.slice(0, 100),
      visibleText: visibleTexts.join("\n---\n").slice(0, 12000),
      observations,
      uncertainties,
      requiresHuman,
      warnings,
      pagesProcessed: totalPages,
      readabilityOverall: worstReadability,
    },
    { pagesProcessed: totalPages, extraWarnings }
  );
}

/**
 * Full Vision & OCR analysis pipeline on a validated attachment buffer:
 * Step A: Binary identification (magic bytes, size, page count)
 * Step B: Smart extraction (native PDF text vs page-by-page Vision for images/scanned PDFs)
 * Step C & D: Structured understanding + Zod validation + financial/security hardening
 * Step E (optional): Confrontation with workspace RAG Answer Engine (never writes to knowledge base)
 */
export async function analyzeAttachmentBuffer(
  {
    workspaceId,
    conversationId = null,
    attachmentId = null,
    buffer,
    originalName = "piece_jointe",
    declaredMime = "",
    customerQuestion = "",
    confrontWithRag = true,
    language = "fr",
    responseMode = "concise",
    policyOverrides,
    maxFileSizeBytes = VISION_CONFIG.maxFileSizeBytes,
    maxPdfPages = VISION_CONFIG.maxPdfPages,
    maxVisionPages = VISION_CONFIG.maxVisionPagesPerPdf,
  },
  deps = {}
) {
  const startedAt = Date.now();
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) {
    throw new RagError(
      RAG_ERROR_CODES.ATTACHMENT_ACCESS_DENIED,
      "workspaceId obligatoire pour analyser une pièce jointe.",
      400
    );
  }

  const analyzeImageFn = deps.analyzeImageFn || analyzeImageWithCloudflareVision;
  const structureTextFn = deps.structureTextFn || structureExtractedPdfText;
  const onProgress = typeof deps.onProgress === "function" ? deps.onProgress : async () => {};

  // Step A — Identification & Validation
  await onProgress(15, "IDENTIFY_ATTACHMENT");
  const fileInfo = await identifyAndValidateAttachment(buffer, {
    originalName,
    declaredMime,
    maxFileSizeBytes,
    maxPdfPages,
  });

  const pageResults = [];
  const extraWarnings = [...fileInfo.warnings];
  const modelsUsed = new Set();
  const totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let extractionStrategy = fileInfo.category === "IMAGE" ? "VISION_IMAGE" : "PDF_UNKNOWN";

  const addUsage = (u) => {
    if (!u) return;
    totalUsage.promptTokens += Number(u.promptTokens || 0);
    totalUsage.completionTokens += Number(u.completionTokens || 0);
    totalUsage.totalTokens += Number(u.totalTokens || 0);
  };

  // Step B & C — Extraction & Understanding
  await onProgress(40, "EXTRACT_AND_UNDERSTAND");

  if (fileInfo.category === "IMAGE") {
    const visionRes = await analyzeImageFn(
      {
        imageBuffer: buffer,
        mimeType: fileInfo.mimeType,
        pageNumber: 1,
        customerQuestion,
      },
      { fetchImpl: deps.fetchImpl }
    );
    modelsUsed.add(visionRes.model || VISION_CONFIG.model);
    addUsage(visionRes.usage);
    pageResults.push(visionRes);
  } else {
    // PDF: hybrid text + scanned page extraction
    const extracted = await extractPdfPagesForAnalysis(buffer, {
      maxPdfPages,
      maxVisionPages,
    });
    extractionStrategy = extracted.pdfMode;
    extraWarnings.push(...extracted.warnings);

    // 1. Native text pages -> reuse text extraction + structured LLM understanding
    if (extracted.textPages.length > 0) {
      const textRes = await structureTextFn(
        {
          textPages: extracted.textPages,
          customerQuestion,
        },
        { fetchImpl: deps.fetchImpl }
      );
      modelsUsed.add(textRes.model);
      addUsage(textRes.usage);
      pageResults.push(textRes);
    }

    // 2. Scanned image pages -> page-by-page Cloudflare Vision (never sends raw PDF binary)
    for (const vPage of extracted.visionPages) {
      const visionRes = await analyzeImageFn(
        {
          imageBuffer: vPage.buffer,
          mimeType: vPage.mimeType,
          pageNumber: vPage.pageNumber,
          customerQuestion,
        },
        { fetchImpl: deps.fetchImpl }
      );
      modelsUsed.add(visionRes.model || VISION_CONFIG.model);
      addUsage(visionRes.usage);
      pageResults.push(visionRes);
    }
  }

  // Step D — Merge & Harden Structured Result
  await onProgress(75, "VALIDATE_STRUCTURE");
  const analysis = mergeMultiPageAnalyses(pageResults, extraWarnings);

  // Step E — Optional RAG Confrontation (strictly workspace-isolated, read-only against knowledge base)
  let ragBridge = {
    consulted: false,
    ragQuery: null,
    ragResult: null,
    recommendation: {
      status: analysis.requiresHuman ? "HUMAN_HANDOFF" : "ANSWERED",
      requiresHuman: analysis.requiresHuman,
      draftAnswer: null,
      sources: [],
      reason: analysis.requiresHuman
        ? "Vérification humaine recommandée suite à l'analyse de la pièce jointe."
        : "Pièce jointe analysée avec succès.",
    },
  };

  if (confrontWithRag) {
    await onProgress(88, "CONFRONT_WITH_RAG");
    ragBridge = await confrontVisionAnalysisWithRag(
      {
        workspaceId: cleanWs,
        conversationId,
        customerQuestion,
        analysis,
        language,
        responseMode,
        policyOverrides,
      },
      deps
    );
  }

  const latencyMs = Date.now() - startedAt;

  logger.info(
    `[RAG:Vision] Analyse terminée workspace=${cleanWs} conv=${conversationId || "-"} attachment=${attachmentId || "-"} type=${analysis.documentType} strategy=${extractionStrategy} requiresHuman=${ragBridge.recommendation.requiresHuman} latencyMs=${latencyMs}`
  );

  return {
    workspaceId: cleanWs,
    conversationId,
    attachmentId,
    file: {
      originalName: path.basename(String(originalName || "piece_jointe")),
      mimeType: fileInfo.mimeType,
      extension: fileInfo.extension,
      category: fileInfo.category,
      sizeBytes: fileInfo.sizeBytes,
      pageCount: fileInfo.pageCount,
      checksum: fileInfo.checksum,
      dimensions: fileInfo.dimensions,
    },
    extractionStrategy,
    analysis,
    rag: {
      consulted: ragBridge.consulted,
      query: ragBridge.ragQuery,
      status: ragBridge.ragResult?.status || null,
      confidence: ragBridge.ragResult?.confidence ?? null,
      sources: ragBridge.ragResult?.sources || [],
    },
    recommendation: ragBridge.recommendation,
    modelsUsed: [...modelsUsed],
    usage: totalUsage.totalTokens > 0 ? totalUsage : null,
    latencyMs,
    processedExternally: true,
    externalProvider: VISION_CONFIG.provider,
  };
}

/**
 * Loads an existing conversation attachment from Zalisk's shared `chat_uploads` storage,
 * checks duplicate-processing protection in MongoDB, runs Vision analysis, and stores
 * the result in `attachment_analyses` (NEVER in `knowledge_sources`).
 */
export async function analyzeConversationAttachment(
  {
    workspaceId,
    conversationId,
    messageId = null,
    attachmentId,
    fileName,
    originalName = null,
    declaredMime = "",
    customerQuestion = "",
    confrontWithRag = true,
    forceReanalyze = false,
  },
  deps = {}
) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs || !conversationId || !fileName) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_DOCUMENT,
      "workspaceId, conversationId et fileName sont obligatoires.",
      400
    );
  }

  const resolveFileFn = deps.resolveChatAttachmentFileFn || resolveChatAttachmentFile;
  const repo = deps.visionRepository || visionRepository;

  // 1. Resolve existing file strictly inside authorized chat_uploads directory
  const resolved = await resolveFileFn(conversationId, fileName);
  if (!resolved) {
    throw new RagError(
      RAG_ERROR_CODES.ATTACHMENT_NOT_FOUND,
      "Pièce jointe introuvable dans le stockage de la conversation.",
      404
    );
  }

  const safePath = assertAuthorizedAttachmentPath(
    resolved.fullPath,
    conversationId,
    deps.allowedAttachmentsRoot
  );
  const buffer = await fs.readFile(safePath);

  // 2. Acquire MongoDB handle when available (gracefully degrades if RAG DB disabled)
  let db = deps.db || null;
  if (!db && deps.getDb) {
    db = await deps.getDb();
  } else if (!db && env.RAG_ENABLED) {
    try {
      db = await getRagDb();
    } catch {
      db = null;
    }
  }

  const effectiveAttachmentId = String(attachmentId || path.parse(resolved.fileName).name);

  // 3. Duplicate-processing protection (by attachmentId and by SHA-256 checksum inside same conversation)
  if (db) {
    await ensureVisionIndexes(db);
    if (!forceReanalyze) {
      const existingById = await repo.findByAttachmentId(db, cleanWs, conversationId, effectiveAttachmentId);
      if (existingById?.status === VISION_ANALYSIS_STATUS.COMPLETED && existingById.result) {
        return { ...existingById.result, deduplicated: true };
      }
      if (existingById?.status === VISION_ANALYSIS_STATUS.PROCESSING) {
        throw new RagError(
          RAG_ERROR_CODES.DUPLICATE_ANALYSIS_IN_PROGRESS,
          "Cette pièce jointe est déjà en cours d'analyse.",
          409,
          { retryable: false }
        );
      }
    }

    await repo.upsertAnalysisState(db, {
      workspaceId: cleanWs,
      conversationId,
      messageId,
      attachmentId: effectiveAttachmentId,
      fileName: resolved.fileName,
      originalName: originalName || resolved.fileName,
      status: VISION_ANALYSIS_STATUS.PROCESSING,
      progress: 10,
      stage: "STARTING",
      error: null,
    });
  }

  try {
    // Check checksum deduplication before calling Cloudflare Vision
    const fileProbe = await identifyAndValidateAttachment(buffer, {
      originalName: originalName || resolved.fileName,
      declaredMime: declaredMime || resolved.mimeType,
    });

    if (db && !forceReanalyze) {
      const existingByChecksum = await repo.findCompletedByChecksum(
        db,
        cleanWs,
        conversationId,
        fileProbe.checksum
      );
      if (existingByChecksum?.result) {
        await repo.updateAnalysisProgress(db, cleanWs, conversationId, effectiveAttachmentId, {
          status: VISION_ANALYSIS_STATUS.COMPLETED,
          checksum: fileProbe.checksum,
          progress: 100,
          stage: "DEDUPLICATED",
          result: existingByChecksum.result,
        });
        return { ...existingByChecksum.result, deduplicated: true };
      }
    }

    const result = await analyzeAttachmentBuffer(
      {
        workspaceId: cleanWs,
        conversationId,
        attachmentId: effectiveAttachmentId,
        buffer,
        originalName: originalName || resolved.fileName,
        declaredMime: declaredMime || resolved.mimeType,
        customerQuestion,
        confrontWithRag,
      },
      {
        ...deps,
        onProgress: async (progress, stage) => {
          if (typeof deps.onProgress === "function") await deps.onProgress(progress, stage);
          if (db) {
            await repo
              .updateAnalysisProgress(db, cleanWs, conversationId, effectiveAttachmentId, {
                progress,
                stage,
              })
              .catch(() => {});
          }
        },
      }
    );

    if (db) {
      await repo.updateAnalysisProgress(db, cleanWs, conversationId, effectiveAttachmentId, {
        status: VISION_ANALYSIS_STATUS.COMPLETED,
        checksum: result.file.checksum,
        progress: 100,
        stage: "COMPLETED",
        result,
        error: null,
      });
    }

    return { ...result, deduplicated: false };
  } catch (err) {
    if (db) {
      await repo
        .updateAnalysisProgress(db, cleanWs, conversationId, effectiveAttachmentId, {
          status: VISION_ANALYSIS_STATUS.FAILED,
          stage: "FAILED",
          error: {
            code: err?.code || "VISION_ANALYSIS_FAILED",
            message: err?.message || "Erreur lors de l'analyse de la pièce jointe.",
          },
        })
        .catch(() => {});
    }
    throw err;
  }
}

/**
 * Non-blocking conversation hook: enqueues supported customer attachments (JPEG/PNG/WEBP/PDF)
 * to BullMQ for background Vision & OCR analysis.
 *
 * Guarantees:
 * - Disabled by default (`VISION_ENABLED=false`).
 * - NEVER throws or delays sending a customer message.
 * - Deduplicates via deterministic BullMQ `jobId`.
 * - Never sends DOCX/TXT/XLS to Vision.
 */
export async function enqueueConversationAttachmentsAnalysis(
  {
    workspaceId,
    conversationId,
    messageId = null,
    customerMessage = "",
    attachments = [],
  },
  deps = {}
) {
  const visionEnabled = deps.visionEnabled ?? env.VISION_ENABLED;
  if (!visionEnabled) {
    return { queued: 0, skipped: attachments?.length || 0, reason: "VISION_DISABLED" };
  }

  if (!workspaceId || !conversationId || !Array.isArray(attachments) || attachments.length === 0) {
    return { queued: 0, skipped: 0, reason: "NO_ATTACHMENTS" };
  }

  const qm = deps.queueManager || queueManager;
  let queued = 0;
  let skipped = 0;
  const jobIds = [];

  for (const att of attachments.slice(0, VISION_CONFIG.maxImagesPerBatch)) {
    const fileName = String(att?.fileName || "").trim();
    const ext = path.extname(fileName).toLowerCase();
    if (!fileName || !VISION_SUPPORTED_EXTENSIONS.has(ext)) {
      skipped += 1;
      continue;
    }

    const attachmentId = String(att.id || path.parse(fileName).name);
    // Deterministic BullMQ jobId prevents duplicate queuing for the exact same file
    const deterministicJobId = `vision-${workspaceId}-${conversationId}-${attachmentId}`;

    try {
      const res = await qm.addJob(
        QUEUE_NAMES.RAG_INGESTION,
        VISION_JOB_NAME,
        {
          workspaceId,
          conversationId,
          messageId,
          attachmentId,
          fileName,
          originalName: att.name || fileName,
          declaredMime: att.type || "",
          customerQuestion: String(customerMessage || "").slice(0, 600),
          confrontWithRag: Boolean(env.RAG_ENABLED),
        },
        {
          jobId: deterministicJobId,
          attempts: 3,
          backoff: { type: "ragBackoff" },
        }
      );

      if (res?.success) {
        queued += 1;
        jobIds.push(res.jobId);
      } else {
        skipped += 1;
      }
    } catch (err) {
      skipped += 1;
      logger.warn(
        `[RAG:Vision] Impossible d'enfiler l'analyse de ${fileName} (messagerie non bloquée) : ${err.message}`
      );
    }
  }

  return { queued, skipped, jobIds };
}
