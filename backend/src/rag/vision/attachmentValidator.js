import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { VISION_CONFIG } from "../ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../ragErrors.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CHAT_ATTACHMENTS_ROOT = path.resolve(__dirname, "../../../uploads/chat-attachments");

/**
 * Detects real MIME type strictly from binary magic bytes (never trusts filename or client MIME alone).
 * Supported formats for Vision & OCR analysis: JPEG, PNG, WEBP, PDF.
 *
 * @param {Buffer} buffer
 * @returns {{ mimeType: string, extension: string, category: "IMAGE" | "PDF" } | null}
 */
export function detectMagicMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: "image/jpeg", extension: ".jpg", category: "IMAGE" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: "image/png", extension: ".png", category: "IMAGE" };
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mimeType: "image/webp", extension: ".webp", category: "IMAGE" };
  }

  // PDF: %PDF- (allow optional leading whitespace/BOM within first 16 bytes)
  const head = buffer.subarray(0, Math.min(buffer.length, 16)).toString("latin1");
  if (head.includes("%PDF-")) {
    return { mimeType: "application/pdf", extension: ".pdf", category: "PDF" };
  }

  return null;
}

/**
 * Extracts image width & height directly from binary headers (PNG / JPEG / WEBP) with zero external deps.
 */
export function readImageDimensions(buffer, mimeType) {
  try {
    if (mimeType === "image/png" && buffer.length >= 24) {
      return {
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
      };
    }

    if (mimeType === "image/jpeg") {
      let offset = 2;
      while (offset + 8 < buffer.length) {
        if (buffer[offset] !== 0xff) break;
        const marker = buffer[offset + 1];
        // Skip padding 0xFF bytes
        if (marker === 0xff) {
          offset += 1;
          continue;
        }
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && offset + 9 < buffer.length) {
          return {
            height: buffer.readUInt16BE(offset + 5),
            width: buffer.readUInt16BE(offset + 7),
          };
        }
        if (marker === 0xd9 || marker === 0xda) break;
        const segLen = buffer.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }

    if (mimeType === "image/webp" && buffer.length >= 30) {
      const chunkHeader = buffer.subarray(12, 16).toString("ascii");
      if (chunkHeader === "VP8X" && buffer.length >= 30) {
        const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
        const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
        return { width, height };
      }
      if (chunkHeader === "VP8 " && buffer.length >= 30) {
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        return { width, height };
      }
      if (chunkHeader === "VP8L" && buffer.length >= 25) {
        const bits = buffer.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return { width, height };
      }
    }
  } catch {
    // non-fatal header parsing fallback
  }
  return { width: null, height: null };
}

/**
 * Ensures a resolved attachment file path stays strictly inside the authorized chat attachments directory
 * for the given conversationId (prevents path traversal or reading arbitrary system files).
 */
export function assertAuthorizedAttachmentPath(fullPath, conversationId, allowedRoot = CHAT_ATTACHMENTS_ROOT) {
  const safeConvId = String(conversationId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeConvId) {
    throw new RagError(
      RAG_ERROR_CODES.ATTACHMENT_ACCESS_DENIED,
      "Identifiant de conversation invalide pour l'accès à la pièce jointe.",
      403
    );
  }

  const resolvedRoot = path.resolve(allowedRoot, safeConvId);
  const resolvedTarget = path.resolve(String(fullPath || ""));

  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new RagError(
      RAG_ERROR_CODES.ATTACHMENT_ACCESS_DENIED,
      "Accès refusé : fichier en dehors de l'emplacement autorisé de la conversation.",
      403
    );
  }

  return resolvedTarget;
}

/**
 * Step A — Full binary identification & validation of a conversation attachment.
 * Never relies solely on file extension or client-declared MIME type.
 *
 * @param {Buffer} buffer
 * @param {{ originalName?: string, declaredMime?: string, maxFileSizeBytes?: number, maxPdfPages?: number }} [options]
 */
export async function identifyAndValidateAttachment(buffer, options = {}) {
  const {
    originalName = "piece_jointe",
    declaredMime = "",
    maxFileSizeBytes = VISION_CONFIG.maxFileSizeBytes,
    maxPdfPages = VISION_CONFIG.maxPdfPages,
  } = options;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new RagError(
      RAG_ERROR_CODES.EMPTY_DOCUMENT,
      "La pièce jointe est vide ou illisible.",
      400
    );
  }

  if (buffer.length > maxFileSizeBytes) {
    const limitMb = Math.round((maxFileSizeBytes / (1024 * 1024)) * 10) / 10;
    throw new RagError(
      RAG_ERROR_CODES.IMAGE_TOO_LARGE,
      `La pièce jointe dépasse la taille maximale autorisée pour l'analyse (${limitMb} Mo).`,
      413,
      { details: { sizeBytes: buffer.length, maxFileSizeBytes } }
    );
  }

  const detected = detectMagicMime(buffer);
  if (!detected) {
    throw new RagError(
      RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
      "Format de fichier non pris en charge par l'analyse Vision & OCR. Formats acceptés : JPEG, PNG, WEBP et PDF.",
      415,
      { details: { declaredMime: String(declaredMime || ""), originalName: path.basename(String(originalName)) } }
    );
  }

  const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
  const declaredExt = path.extname(String(originalName || "")).toLowerCase();
  const warnings = [];

  if (declaredMime && declaredMime.toLowerCase() !== detected.mimeType) {
    // Allow image/jpg alias for image/jpeg
    const isJpgAlias =
      declaredMime.toLowerCase() === "image/jpg" && detected.mimeType === "image/jpeg";
    if (!isJpgAlias) {
      warnings.push(
        `Type MIME déclaré (${declaredMime}) différent du contenu réel détecté (${detected.mimeType}).`
      );
    }
  }

  if (detected.category === "IMAGE") {
    const { width, height } = readImageDimensions(buffer, detected.mimeType);
    if (width !== null && height !== null && (width < 32 || height < 32)) {
      warnings.push(
        `Image de très faible résolution (${width}x${height}px) : lisibilité potentiellement insuffisante.`
      );
    }

    return {
      mimeType: detected.mimeType,
      extension: detected.extension,
      declaredExtension: declaredExt || null,
      category: "IMAGE",
      sizeBytes: buffer.length,
      checksum,
      pageCount: 1,
      dimensions: { width, height },
      warnings,
    };
  }

  // Category === "PDF": verify PDF integrity & page count
  let pdfDoc;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.CORRUPTED_FILE,
      "Le fichier PDF est corrompu, chiffré ou illisible.",
      422,
      { cause: err }
    );
  }

  try {
    const pageCount = Number(pdfDoc.numPages || 0);
    if (pageCount === 0) {
      throw new RagError(
        RAG_ERROR_CODES.EMPTY_DOCUMENT,
        "Le document PDF ne contient aucune page.",
        422
      );
    }

    if (pageCount > maxPdfPages) {
      throw new RagError(
        RAG_ERROR_CODES.PDF_PAGE_LIMIT_EXCEEDED,
        `Le document PDF comporte ${pageCount} pages, dépassant la limite autorisée pour l'analyse automatique (${maxPdfPages} pages).`,
        422,
        { details: { pageCount, maxPdfPages } }
      );
    }

    return {
      mimeType: detected.mimeType,
      extension: detected.extension,
      declaredExtension: declaredExt || null,
      category: "PDF",
      sizeBytes: buffer.length,
      checksum,
      pageCount,
      dimensions: { width: null, height: null },
      warnings,
    };
  } finally {
    await pdfDoc.destroy().catch(() => {});
  }
}
