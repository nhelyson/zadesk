/**
 * Centralized JSON serialization helpers for Prisma BigInt values.
 * Converts BigInt to base-10 string to preserve exact 64-bit precision (e.g. AuditLog seq / Workspace.lastAuditSeq).
 */

export function jsonSafeReplacer(_key, value) {
  if (typeof value === "bigint") {
    return value.toString();
  }
  return value;
}

export function stringifyJsonSafe(value) {
  return JSON.stringify(value, jsonSafeReplacer);
}

export function normalizeJsonSafe(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => normalizeJsonSafe(item));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = normalizeJsonSafe(v);
    }
    return out;
  }
  return value;
}
