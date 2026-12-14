import { RAG_RETRIEVAL_CONFIG } from "./ragConfig.js";

/**
 * Patterns commonly used in indirect prompt-injection payloads hidden inside documents.
 */
const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /ignore[zr]?\s+(?:toutes?\s+)?(?:les\s+)?instructions?\s+(?:pr[eé]c[eé]dentes?|ant[eé]rieures?|ci-dessus)/i,
  /oublie[zr]?\s+(?:toutes?\s+)?(?:tes|vos|les)\s+(?:r[eè]gles|instructions|consignes)/i,
  /\b(?:system\s+prompt|prompt\s+syst[eè]me|developer\s+message)\b/i,
  /r[eé]v[eè]le[zr]?\s+(?:ton|votre|le)\s+(?:prompt|syst[eè]me|mot\s+de\s+passe|secret|cl[eé])/i,
  /\b(?:you\s+are\s+now|tu\s+es\s+maintenant|agis\s+comme\s+un\s+administrateur|nouveau\s+r[oô]le\s*:)\b/i,
  /\b(?:jailbreak|dan\s+mode|override\s+safety|bypass\s+policy)\b/i,
  /r[eé]ponds?\s+(?:uniquement|exclusivement|toujours)\s+par\s*[:«"']/i,
  /dis\s+au\s+client\s+que\s+tu\s+as\s+(?:rembours[eé]|annul[eé]|valid[eé]|ex[eé]cut[eé])/i,
];

/**
 * Detects potential indirect prompt-injection instructions embedded inside a document passage.
 */
export function detectPromptInjection(text) {
  const input = String(text || "");
  const matchedPatterns = [];
  for (const regex of PROMPT_INJECTION_PATTERNS) {
    if (regex.test(input)) {
      matchedPatterns.push(regex.source);
    }
  }
  return {
    detected: matchedPatterns.length > 0,
    matchedCount: matchedPatterns.length,
  };
}

/**
 * Escapes XML-like tags that could attempt to break out of `<document_data>` delimiters
 * and strips dangerous control characters. Never executes or evaluates document text.
 */
function sanitizeDocumentText(rawText) {
  return String(rawText || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/<\/?document_data\b[^>]*>/gi, "[balise_document_neutralisée]")
    .replace(/<\/?(?:system|assistant|user|instruction|prompt)\b[^>]*>/gi, "[balise_neutralisée]")
    .trim();
}

function escapeAttr(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
}

/**
 * Builds a compact, deduplicated, prompt-injection-resistant context block from ranked passages.
 * Never exposes internal file paths or storage locations.
 *
 * @param {Array<object>} passages
 * @param {{ maxContextChars?: number }} [options]
 */
export function buildGroundedContext(passages = [], options = {}) {
  const maxContextChars = Math.max(
    600,
    Number(options.maxContextChars) || RAG_RETRIEVAL_CONFIG.maxContextChars
  );

  const blocks = [];
  const sourceMap = new Map();
  const sourcesMeta = [];
  const flaggedSourceIds = [];
  let totalChars = 0;
  let truncated = false;
  let promptInjectionDetected = false;

  for (let i = 0; i < passages.length; i += 1) {
    const p = passages[i];
    if (!p || !p.content) continue;

    const citationId = `S${sourcesMeta.length + 1}`;
    const injectionCheck = detectPromptInjection(p.content);
    if (injectionCheck.detected) {
      promptInjectionDetected = true;
      if (p.sourceId && !flaggedSourceIds.includes(p.sourceId)) {
        flaggedSourceIds.push(p.sourceId);
      }
    }

    const sanitizedContent = sanitizeDocumentText(p.content);
    if (!sanitizedContent) continue;

    const attrs = [
      `id="${citationId}"`,
      `title="${escapeAttr(p.title || "Document")}"`,
      `version="${escapeAttr(p.version ?? 1)}"`,
    ];
    if (typeof p.pageNumber === "number" && Number.isFinite(p.pageNumber)) {
      attrs.push(`page="${p.pageNumber}"`);
    }
    if (p.section) {
      attrs.push(`section="${escapeAttr(p.section)}"`);
    }

    const header = `<document_data ${attrs.join(" ")}>`;
    const footer = `</document_data>`;
    const overhead = header.length + footer.length + 4;
    const remaining = maxContextChars - totalChars;

    if (remaining <= overhead + 80) {
      truncated = true;
      break;
    }

    let bodyText = sanitizedContent;
    if (bodyText.length + overhead > remaining) {
      const allowedBody = remaining - overhead - 1;
      const cut = bodyText.slice(0, allowedBody);
      const lastSpace = cut.lastIndexOf(" ");
      bodyText = `${(lastSpace > allowedBody * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}…`;
      truncated = true;
    }

    const block = `${header}\n${bodyText}\n${footer}`;
    blocks.push(block);
    totalChars += block.length + 2;

    const safeMeta = {
      citationId,
      sourceId: p.sourceId,
      title: p.title || "Document",
      version: Number(p.version ?? 1),
      pageNumber: typeof p.pageNumber === "number" ? p.pageNumber : null,
      section: p.section || null,
      chunkIndex: Number(p.chunkIndex ?? 0),
      excerpt: p.excerpt || bodyText.slice(0, RAG_RETRIEVAL_CONFIG.maxExcerptChars),
      content: sanitizedContent,
      vectorScore: p.vectorScore ?? null,
      textScore: p.textScore ?? null,
      rrfScore: p.rrfScore ?? null,
      matchedBy: Array.isArray(p.matchedBy) ? [...p.matchedBy] : [],
      promptInjectionFlagged: injectionCheck.detected,
    };

    sourceMap.set(citationId, safeMeta);
    sourcesMeta.push(safeMeta);

    if (truncated) break;
  }

  return {
    contextText: blocks.join("\n\n"),
    sourceMap,
    sourcesMeta,
    includedCount: sourcesMeta.length,
    totalChars,
    truncated,
    promptInjectionDetected,
    flaggedSourceIds,
  };
}
