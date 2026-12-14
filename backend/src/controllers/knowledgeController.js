import multer from "multer";
import { z } from "zod";
import {
  RAG_INGESTION_LIMITS,
  RAG_RETRIEVAL_CONFIG,
  SOURCE_STATUS,
  SOURCE_TYPES,
} from "../rag/ragConfig.js";
import { env } from "../config/env.js";
import { RAG_ERROR_CODES, RagError } from "../rag/ragErrors.js";
import { answerWorkspaceQuestion } from "../rag/ragAnswerService.js";
import { getWorkspaceAiAutomationConfig } from "../services/aiAutomationConfigService.js";
import {
  deleteWorkspaceSource,
  getWorkspaceSourceDetail,
  importUploadedDocument,
  importUrlSource,
  listWorkspaceSources,
  reindexWorkspaceSource,
  retryWorkspaceSourceIngestion,
  updateWorkspaceSourceMetadata,
} from "../services/knowledgeService.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: RAG_INGESTION_LIMITS.maxFileSizeBytes,
    files: 1,
  },
});

export function handleSingleDocumentUpload(req, res, next) {
  upload.single("file")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return next(
        new RagError(
          RAG_ERROR_CODES.FILE_TOO_LARGE,
          `Le fichier dépasse la limite autorisée (${Math.round(RAG_INGESTION_LIMITS.maxFileSizeBytes / (1024 * 1024))} Mo).`,
          413
        )
      );
    }
    return next(
      new RagError(
        RAG_ERROR_CODES.INVALID_DOCUMENT,
        err.message || "Erreur lors de la réception du fichier.",
        400,
        { cause: err }
      )
    );
  });
}

const documentBodySchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  replaceSourceId: z.string().trim().min(1).max(128).optional(),
});

const urlImportSchema = z.object({
  url: z.string().trim().url("L'adresse URL fournie est invalide.").max(2048),
  name: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  replaceSourceId: z.string().trim().min(1).max(128).optional(),
});

const updateSourceSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(60).optional(),
});

const listQuerySchema = z.object({
  status: z.enum(Object.values(SOURCE_STATUS)).optional(),
  type: z.enum(Object.values(SOURCE_TYPES)).optional(),
  category: z.string().trim().max(60).optional(),
  search: z.string().trim().max(120).optional(),
  sortBy: z.enum(["updatedAt", "createdAt", "name", "status", "type"]).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const knowledgeQuerySchema = z.object({
  question: z
    .string({ required_error: "La question est obligatoire." })
    .trim()
    .min(
      RAG_RETRIEVAL_CONFIG.minQuestionLength,
      `La question doit contenir au moins ${RAG_RETRIEVAL_CONFIG.minQuestionLength} caractères.`
    )
    .max(
      RAG_RETRIEVAL_CONFIG.maxQuestionLength,
      `La question ne peut pas dépasser ${RAG_RETRIEVAL_CONFIG.maxQuestionLength} caractères.`
    ),
  language: z.string().trim().min(2).max(10).optional(),
  maxSources: z.coerce
    .number()
    .int()
    .min(1)
    .max(RAG_RETRIEVAL_CONFIG.maxAllowedSources)
    .optional(),
  responseMode: z.enum(["concise", "detailed"]).optional(),
  sourceId: z.string().trim().min(1).max(128).optional(),
  conversationId: z.string().trim().min(1).max(128).optional(),
  confidenceThreshold: z.coerce.number().min(0.5).max(0.99).optional(),
  workspaceId: z.string().trim().optional(),
});

function formatZodError(zodErr) {
  const first = zodErr?.issues?.[0];
  return new RagError(
    RAG_ERROR_CODES.INVALID_DOCUMENT,
    first?.message || "Paramètres de requête invalides.",
    400,
    { details: zodErr.issues }
  );
}

export async function uploadDocumentController(req, res, next) {
  try {
    const parsed = documentBodySchema.safeParse(req.body || {});
    if (!parsed.success) throw formatZodError(parsed.error);

    // Strictly derive workspaceId from authenticated PostgreSQL membership context
    const workspaceId = req.currentWorkspaceId;
    const userId = req.user?.id || null;

    const result = await importUploadedDocument({
      workspaceId,
      userId,
      file: req.file,
      name: parsed.data.name,
      category: parsed.data.category,
      replaceSourceId: parsed.data.replaceSourceId || null,
    });

    return res.status(result.deduplicated ? 200 : 202).json({
      success: true,
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

export async function importUrlController(req, res, next) {
  try {
    const parsed = urlImportSchema.safeParse(req.body || {});
    if (!parsed.success) throw formatZodError(parsed.error);

    const workspaceId = req.currentWorkspaceId;
    const userId = req.user?.id || null;

    const result = await importUrlSource({
      workspaceId,
      userId,
      url: parsed.data.url,
      name: parsed.data.name,
      category: parsed.data.category,
      replaceSourceId: parsed.data.replaceSourceId || null,
    });

    return res.status(result.deduplicated ? 200 : 202).json({
      success: true,
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

export async function listSourcesController(req, res, next) {
  try {
    const parsed = listQuerySchema.safeParse(req.query || {});
    if (!parsed.success) throw formatZodError(parsed.error);

    if (!env.RAG_ENABLED) {
      return res.status(200).json({
        success: true,
        ragEnabled: false,
        items: [],
        total: 0,
        categories: ["Général"],
        page: parsed.data.page || 1,
        limit: parsed.data.limit || 20,
      });
    }

    const data = await listWorkspaceSources({
      workspaceId: req.currentWorkspaceId,
      ...parsed.data,
    });

    return res.status(200).json({
      success: true,
      ragEnabled: true,
      ...data,
    });
  } catch (err) {
    return next(err);
  }
}

export async function updateSourceController(req, res, next) {
  try {
    const parsed = updateSourceSchema.safeParse(req.body || {});
    if (!parsed.success) throw formatZodError(parsed.error);

    const data = await updateWorkspaceSourceMetadata({
      workspaceId: req.currentWorkspaceId,
      userId: req.user?.id || null,
      sourceId: req.params.sourceId,
      ...parsed.data,
    });

    return res.status(200).json({
      success: true,
      ...data,
    });
  } catch (err) {
    return next(err);
  }
}

export async function getSourceDetailController(req, res, next) {
  try {
    const data = await getWorkspaceSourceDetail({
      workspaceId: req.currentWorkspaceId,
      sourceId: req.params.sourceId,
    });

    return res.status(200).json({
      success: true,
      ...data,
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteSourceController(req, res, next) {
  try {
    const data = await deleteWorkspaceSource({
      workspaceId: req.currentWorkspaceId,
      userId: req.user?.id || null,
      sourceId: req.params.sourceId,
    });

    return res.status(200).json({
      success: true,
      ...data,
    });
  } catch (err) {
    return next(err);
  }
}

export async function retrySourceController(req, res, next) {
  try {
    const data = await retryWorkspaceSourceIngestion({
      workspaceId: req.currentWorkspaceId,
      userId: req.user?.id || null,
      sourceId: req.params.sourceId,
    });

    return res.status(202).json({
      success: true,
      ...data,
    });
  } catch (err) {
    return next(err);
  }
}

export async function reindexSourceController(req, res, next) {
  try {
    const data = await reindexWorkspaceSource({
      workspaceId: req.currentWorkspaceId,
      userId: req.user?.id || null,
      sourceId: req.params.sourceId,
    });

    return res.status(202).json({
      success: true,
      ...data,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * Protected internal test endpoint for the Zalisk RAG Retrieval & Answer Engine.
 * Strictly isolated to `req.currentWorkspaceId`. Never publishes a message to any conversation.
 */
export async function queryKnowledgeController(req, res, next) {
  try {
    const parsed = knowledgeQuerySchema.safeParse(req.body || {});
    if (!parsed.success) {
      const first = parsed.error?.issues?.[0];
      throw new RagError(
        RAG_ERROR_CODES.INVALID_QUESTION,
        first?.message || "Question ou paramètres de recherche invalides.",
        400,
        { details: parsed.error.issues }
      );
    }

    // Never allow client body to override server-derived workspaceId
    if (parsed.data.workspaceId && parsed.data.workspaceId !== req.currentWorkspaceId) {
      throw new RagError(
        RAG_ERROR_CODES.INVALID_QUESTION,
        "workspaceId incompatible avec le contexte d'entreprise authentifié.",
        403
      );
    }

    const wsAiConfig = await getWorkspaceAiAutomationConfig(req.currentWorkspaceId).catch(() => null);
    const effectiveThreshold =
      parsed.data.confidenceThreshold !== undefined
        ? parsed.data.confidenceThreshold
        : wsAiConfig?.confidenceThreshold;

    const result = await answerWorkspaceQuestion({
      workspaceId: req.currentWorkspaceId,
      question: parsed.data.question,
      language: parsed.data.language,
      maxSources: parsed.data.maxSources,
      responseMode: parsed.data.responseMode,
      sourceId: parsed.data.sourceId || null,
      conversationId: parsed.data.conversationId || null,
      brandStyle: wsAiConfig?.brandStyle || null,
      policyOverrides:
        effectiveThreshold !== undefined
          ? { confidenceThreshold: effectiveThreshold }
          : undefined,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}
