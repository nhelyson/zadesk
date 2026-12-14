/**
 * Centralized domain errors for Zalisk RAG ingestion & indexing pipeline.
 * Every error sets both `status` and `statusCode` for Express errorHandler compatibility.
 */
export const RAG_ERROR_CODES = Object.freeze({
  UNSUPPORTED_FORMAT: "UNSUPPORTED_FORMAT",
  INVALID_DOCUMENT: "INVALID_DOCUMENT",
  CORRUPTED_FILE: "CORRUPTED_FILE",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  MALICIOUS_DOCUMENT: "MALICIOUS_DOCUMENT",
  EXTRACTION_FAILED: "EXTRACTION_FAILED",
  EMPTY_DOCUMENT: "EMPTY_DOCUMENT",
  UNEXTRACTABLE_PDF_SCANNED: "UNEXTRACTABLE_PDF_SCANNED",
  URL_UNREACHABLE: "URL_UNREACHABLE",
  URL_SECURITY_BLOCKED: "URL_SECURITY_BLOCKED",
  CLOUDFLARE_UNAVAILABLE: "CLOUDFLARE_UNAVAILABLE",
  CLOUDFLARE_QUOTA_EXCEEDED: "CLOUDFLARE_QUOTA_EXCEEDED",
  INVALID_EMBEDDING: "INVALID_EMBEDDING",
  MONGO_INDEX_UNAVAILABLE: "MONGO_INDEX_UNAVAILABLE",
  RAG_UNAVAILABLE: "RAG_UNAVAILABLE",
  INGESTION_INTERRUPTED: "INGESTION_INTERRUPTED",
  SOURCE_NOT_FOUND: "SOURCE_NOT_FOUND",
  INGESTION_IN_PROGRESS: "INGESTION_IN_PROGRESS",
  INVALID_QUESTION: "INVALID_QUESTION",
  NO_KNOWLEDGE_FOUND: "NO_KNOWLEDGE_FOUND",
  MONGOT_UNAVAILABLE: "MONGOT_UNAVAILABLE",
  GENERATION_INVALID: "GENERATION_INVALID",
  UNGROUNDED_ANSWER: "UNGROUNDED_ANSWER",
  INSUFFICIENT_CONTEXT: "INSUFFICIENT_CONTEXT",
  VISION_DISABLED: "VISION_DISABLED",
  VISION_UNAVAILABLE: "VISION_UNAVAILABLE",
  VISION_INVALID_OUTPUT: "VISION_INVALID_OUTPUT",
  PDF_PAGE_LIMIT_EXCEEDED: "PDF_PAGE_LIMIT_EXCEEDED",
  IMAGE_TOO_LARGE: "IMAGE_TOO_LARGE",
  ATTACHMENT_NOT_FOUND: "ATTACHMENT_NOT_FOUND",
  ATTACHMENT_ACCESS_DENIED: "ATTACHMENT_ACCESS_DENIED",
  DUPLICATE_ANALYSIS_IN_PROGRESS: "DUPLICATE_ANALYSIS_IN_PROGRESS",
});

export class RagError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [statusCode=400]
   * @param {{ retryable?: boolean, retryAfterMs?: number, details?: unknown, cause?: unknown }} [options]
   */
  constructor(code, message, statusCode = 400, options = {}) {
    super(message);
    this.name = "RagError";
    this.code = code;
    this.status = statusCode;
    this.statusCode = statusCode;
    this.retryable = Boolean(options.retryable);
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.details !== undefined) this.details = options.details;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export function isRetryableRagError(err) {
  if (!err) return false;
  if (err.retryable === true) return true;
  const retryableCodes = new Set([
    RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE,
    RAG_ERROR_CODES.CLOUDFLARE_QUOTA_EXCEEDED,
    RAG_ERROR_CODES.VISION_UNAVAILABLE,
    RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE,
    RAG_ERROR_CODES.MONGOT_UNAVAILABLE,
    RAG_ERROR_CODES.RAG_UNAVAILABLE,
    RAG_ERROR_CODES.INGESTION_INTERRUPTED,
    RAG_ERROR_CODES.URL_UNREACHABLE,
  ]);
  return retryableCodes.has(err.code);
}
