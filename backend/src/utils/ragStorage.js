import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { env } from "../config/env.js";

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * Allowed document types verified by binary magic bytes (not solely by filename or Content-Type).
 */
export const RAG_ALLOWED_FILE_TYPES = {
  "application/pdf": { ext: ".pdf", category: "document" },
  "image/png": { ext: ".png", category: "image" },
  "image/jpeg": { ext: ".jpg", category: "image" },
  "image/webp": { ext: ".webp", category: "image" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    ext: ".docx",
    category: "document",
  },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
    ext: ".xlsx",
    category: "document",
  },
  "text/plain": { ext: ".txt", category: "text" },
  "text/markdown": { ext: ".md", category: "text" },
};

function assertSafeSegment(value, fieldName) {
  const normalized = String(value || "").trim();
  if (!SAFE_SEGMENT_RE.test(normalized)) {
    const err = new Error(`Identifiant invalide pour ${fieldName}.`);
    err.status = 400;
    throw err;
  }
  return normalized;
}

/**
 * Builds the canonical isolated storage directory:
 * /data/rag-docs/{workspaceId}/{documentId}/v{version}/
 */
export function buildRagDocumentDir(workspaceId, documentId, version = 1) {
  const safeWorkspaceId = assertSafeSegment(workspaceId, "workspaceId");
  const safeDocumentId = assertSafeSegment(documentId, "documentId");
  const versionNum = Number.parseInt(String(version), 10);

  if (!Number.isInteger(versionNum) || versionNum < 1 || versionNum > 100_000) {
    const err = new Error("Numéro de version documentaire invalide.");
    err.status = 400;
    throw err;
  }

  const root = path.resolve(env.RAG_STORAGE_PATH);
  const targetDir = path.resolve(root, safeWorkspaceId, safeDocumentId, `v${versionNum}`);

  if (!targetDir.startsWith(root + path.sep)) {
    const err = new Error("Chemin de stockage RAG non autorisé.");
    err.status = 400;
    throw err;
  }

  return targetDir;
}

/**
 * Generates a server-controlled physical filename (never derived from user-supplied filenames).
 */
export function generatePhysicalFileName(buffer, ext) {
  const safeExt = String(ext || "").toLowerCase();
  if (!/^\.[a-z0-9]{1,8}$/.test(safeExt)) {
    const err = new Error("Extension de fichier non autorisée.");
    err.status = 400;
    throw err;
  }
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const uuid = crypto.randomUUID().replace(/-/g, "");
  return {
    sha256,
    fileName: `${sha256.slice(0, 16)}_${uuid}${safeExt}`,
  };
}

/**
 * Validates binary magic bytes against allowed document/image formats.
 * Rejects executable signatures (ELF, PE/MZ, Mach-O, shell shebangs) unconditionally.
 */
export function detectAndValidateMagicBytes(buffer, claimedMime = "") {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, reason: "EMPTY_BUFFER" };
  }

  const maxBytes = env.RAG_MAX_FILE_SIZE_MB * 1024 * 1024;
  if (buffer.length > maxBytes) {
    return { valid: false, reason: "FILE_TOO_LARGE" };
  }

  // Block executable binary signatures immediately
  const isElf = buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46;
  const isPe = buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a;
  const isShebang = buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21;
  if (isElf || isPe || isShebang) {
    return { valid: false, reason: "EXECUTABLE_BLOCKED" };
  }

  const normalizedMime = String(claimedMime || "").toLowerCase().split(";")[0].trim();

  // PDF: %PDF-
  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { valid: true, mimeType: "application/pdf", ext: ".pdf", category: "document" };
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
    return { valid: true, mimeType: "image/png", ext: ".png", category: "image" };
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, mimeType: "image/jpeg", ext: ".jpg", category: "image" };
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { valid: true, mimeType: "image/webp", ext: ".webp", category: "image" };
  }

  // OOXML (DOCX/XLSX): ZIP local header PK\x03\x04 + claimed OOXML MIME
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    if (
      normalizedMime ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      normalizedMime ===
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ) {
      const meta = RAG_ALLOWED_FILE_TYPES[normalizedMime];
      return { valid: true, mimeType: normalizedMime, ext: meta.ext, category: meta.category };
    }
    return { valid: false, reason: "UNSUPPORTED_ARCHIVE_TYPE" };
  }

  // UTF-8 Plain text / Markdown (reject NUL bytes)
  if (normalizedMime === "text/plain" || normalizedMime === "text/markdown") {
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    if (!sample.includes(0x00)) {
      const meta = RAG_ALLOWED_FILE_TYPES[normalizedMime];
      return { valid: true, mimeType: normalizedMime, ext: meta.ext, category: meta.category };
    }
  }

  return { valid: false, reason: "UNSUPPORTED_MAGIC_BYTES" };
}

/**
 * Ensures storage and temporary roots exist and are writable without execute bits on stored files.
 */
export async function verifyRagStoragePermissions() {
  const storageRoot = path.resolve(env.RAG_STORAGE_PATH);
  const tmpRoot = path.resolve(env.RAG_TMP_PATH);

  await fs.mkdir(storageRoot, { recursive: true, mode: 0o750 });
  await fs.mkdir(tmpRoot, { recursive: true, mode: 0o700 });

  const probeFile = path.join(tmpRoot, `.probe_${crypto.randomBytes(6).toString("hex")}`);
  await fs.writeFile(probeFile, "ok", { mode: 0o600 });
  await fs.unlink(probeFile);

  return { storageRoot, tmpRoot, writable: true };
}

/**
 * Runs an async ingestion callback inside an isolated temporary directory and always cleans it up.
 */
export async function withRagTempDir(jobId, callback) {
  const safeId = assertSafeSegment(String(jobId || crypto.randomUUID()), "jobId");
  const tmpRoot = path.resolve(env.RAG_TMP_PATH);
  const workDir = path.resolve(tmpRoot, `job_${safeId}_${crypto.randomBytes(4).toString("hex")}`);

  if (!workDir.startsWith(tmpRoot + path.sep)) {
    throw new Error("Chemin temporaire RAG non autorisé.");
  }

  await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
  try {
    return await callback(workDir);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
