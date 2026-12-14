import { env, RAG_AI_MODELS } from "../config/env.js";

export const RAG_COLLECTIONS = Object.freeze({
  SOURCES: "knowledge_sources",
  CHUNKS: "knowledge_chunks",
  INDEXES: "knowledge_indexes",
  JOBS: "ingestion_jobs",
  ATTACHMENT_ANALYSES: "attachment_analyses",
  COPILOT_INSIGHTS: "conversation_copilot_insights",
  COPILOT_RESPONSE_CACHE: "copilot_response_cache",
});

export const SOURCE_STATUS = Object.freeze({
  PENDING: "PENDING",
  PROCESSING: "PROCESSING",
  INDEXING: "INDEXING",
  READY: "READY",
  FAILED: "FAILED",
  ARCHIVED: "ARCHIVED",
});

export const SOURCE_ORIGIN = Object.freeze({
  UPLOAD: "UPLOAD",
  URL: "URL",
});

export const SOURCE_TYPES = Object.freeze({
  PDF: "PDF",
  DOCX: "DOCX",
  TXT: "TXT",
  URL: "URL",
});

export const INGESTION_STAGES = Object.freeze({
  INGEST_DOCUMENT: "INGEST_DOCUMENT",
  EXTRACT_DOCUMENT: "EXTRACT_DOCUMENT",
  CHUNK_DOCUMENT: "CHUNK_DOCUMENT",
  GENERATE_EMBEDDINGS: "GENERATE_EMBEDDINGS",
  INDEX_DOCUMENT: "INDEX_DOCUMENT",
});

export const RAG_INDEX_CONFIG = Object.freeze({
  VECTOR_INDEX_NAME: "zalisk_knowledge_vector_idx",
  TEXT_INDEX_NAME: "zalisk_knowledge_text_idx",
  VECTOR_FIELD: "embedding",
  NUM_DIMENSIONS: RAG_AI_MODELS.embeddingDimensions, // 1024 for @cf/baai/bge-m3
  SIMILARITY: RAG_AI_MODELS.vectorSimilarity, // cosine
  INDEX_SCHEMA_VERSION: 1,
  WAIT_READY_TIMEOUT_MS: 45_000,
  WAIT_READY_POLL_MS: 1_500,
});

/**
 * Centralized chunking parameters tuned for French business documents & @cf/baai/bge-m3.
 * ~1 400 chars ≈ 260–340 tokens in French: preserves full clauses/paragraphs without diluting vector recall.
 */
export const RAG_CHUNKING_CONFIG = Object.freeze({
  targetChars: 1400,
  maxChars: 1850,
  minChars: 35,
  overlapChars: 220,
  minSingleDocChars: 15,
});

/**
 * Centralized embedding batching & resilience parameters.
 */
export const RAG_EMBEDDING_CONFIG = Object.freeze({
  provider: RAG_AI_MODELS.provider,
  model: RAG_AI_MODELS.embeddingModel,
  dimensions: RAG_AI_MODELS.embeddingDimensions,
  batchSize: 16,
  timeoutMs: 25_000,
  maxRetries: 3,
  baseBackoffMs: 1_500,
});

/**
 * Centralized security caps for uploads & archive inspection.
 */
export const RAG_INGESTION_LIMITS = Object.freeze({
  maxFileSizeBytes: env.RAG_MAX_FILE_SIZE_MB * 1024 * 1024,
  maxUrlResponseBytes: 10 * 1024 * 1024,
  maxDocxEntries: 500,
  maxDocxUncompressedBytes: 50 * 1024 * 1024,
  maxDocxCompressionRatio: 100,
  maxChunksPerDocument: 4000,
  allowedUploadMimes: new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
    "text/markdown",
  ]),
});

export const RAG_DECISION_STATUS = Object.freeze({
  ANSWERED: "ANSWERED",
  NEEDS_CLARIFICATION: "NEEDS_CLARIFICATION",
  HUMAN_HANDOFF: "HUMAN_HANDOFF",
  UNAVAILABLE: "UNAVAILABLE",
});

export const RAG_RELEVANCE_TIER = Object.freeze({
  VERY_RELEVANT: "VERY_RELEVANT",
  PARTIALLY_RELEVANT: "PARTIALLY_RELEVANT",
  WEAK: "WEAK",
  NONE: "NONE",
});

export const RAG_RETRIEVAL_CONFIG = Object.freeze({
  minQuestionLength: 3,
  maxQuestionLength: 1500,
  defaultMaxSources: 5,
  maxAllowedSources: 8,
  vectorCandidateLimit: 12,
  textCandidateLimit: 12,
  rrfK: 60,
  vectorWeight: 0.62,
  textWeight: 0.38,
  fuzzyMaxEdits: 1,
  fuzzyPrefixLength: 2,
  maxContextChars: 5500,
  maxExcerptChars: 360,
});

export const RAG_GENERATION_CONFIG = Object.freeze({
  provider: RAG_AI_MODELS.provider,
  model: RAG_AI_MODELS.generationModel,
  timeoutMs: 30_000,
  maxRetries: 2,
  baseBackoffMs: 1_200,
  temperature: 0.1,
  maxTokensConcise: 420,
  maxTokensDetailed: 700,
});

export const RAG_POLICY_DEFAULTS = Object.freeze({
  confidenceThreshold: 0.85,
  allowClarification: true,
  strictContradictionHandoff: true,
  minVectorScoreForHigh: 0.76,
  minVectorScoreForPartial: 0.66,
});

export const VISION_ANALYSIS_STATUS = Object.freeze({
  PENDING: "PENDING",
  PROCESSING: "PROCESSING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  SKIPPED: "SKIPPED",
});

export const VISION_DOCUMENT_TYPES = Object.freeze({
  INVOICE: "INVOICE",
  RECEIPT: "RECEIPT",
  PAYMENT_PROOF: "PAYMENT_PROOF",
  DELIVERY_NOTE: "DELIVERY_NOTE",
  COMMERCIAL_DOCUMENT: "COMMERCIAL_DOCUMENT",
  SCREENSHOT: "SCREENSHOT",
  PRODUCT_PHOTO: "PRODUCT_PHOTO",
  UNIDENTIFIABLE: "UNIDENTIFIABLE",
});

export const VISION_READABILITY_LEVELS = Object.freeze({
  HIGH: "HIGH",
  MEDIUM: "MEDIUM",
  LOW: "LOW",
  UNREADABLE: "UNREADABLE",
});

export const VISION_CONFIG = Object.freeze({
  provider: RAG_AI_MODELS.provider,
  model: RAG_AI_MODELS.visionModel,
  maxFileSizeBytes: env.VISION_MAX_FILE_SIZE_MB * 1024 * 1024,
  maxPdfPages: env.VISION_MAX_PDF_PAGES,
  maxVisionPagesPerPdf: env.VISION_MAX_VISION_PAGES,
  maxImagesPerBatch: 5,
  timeoutMs: 35_000,
  maxRetries: 2,
  baseBackoffMs: 1_500,
  temperature: 0.1,
  maxTokens: 1100,
  minTextCharsPerPdfPage: 25,
  allowedImageMimes: new Set(["image/jpeg", "image/png", "image/webp"]),
  allowedDocumentMimes: new Set(["application/pdf"]),
});

export const COPILOT_AUTONOMY_MODES = Object.freeze({
  COPILOT: "COPILOT",
  CONTROLLED_AUTOMATION: "CONTROLLED_AUTOMATION",
  ADVANCED_AUTONOMY: "ADVANCED_AUTONOMY",
});

export const COPILOT_INSIGHT_STATUS = Object.freeze({
  PENDING: "PENDING",
  PROCESSING: "PROCESSING",
  READY: "READY",
  FAILED: "FAILED",
});
