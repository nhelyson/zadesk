import { RAG_CHUNKING_CONFIG, RAG_INGESTION_LIMITS } from "./ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "./ragErrors.js";

/**
 * Splits a paragraph into sentences respecting French punctuation and abbreviations.
 */
function splitIntoSentences(text) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return [];

  // Split on sentence-ending punctuation followed by whitespace
  const rawParts = cleaned.split(/(?<=[.!?…»])\s+(?=[A-ZÀ-ÖØ-Þ0-9«"(\-])/u);
  const sentences = [];
  for (const part of rawParts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.length <= RAG_CHUNKING_CONFIG.maxChars) {
      sentences.push(trimmed);
    } else {
      // Fallback hard split on word boundaries for pathologically long unpunctuated lines
      let cursor = 0;
      while (cursor < trimmed.length) {
        let end = Math.min(cursor + RAG_CHUNKING_CONFIG.targetChars, trimmed.length);
        if (end < trimmed.length) {
          const lastSpace = trimmed.lastIndexOf(" ", end);
          if (lastSpace > cursor + 200) end = lastSpace;
        }
        sentences.push(trimmed.slice(cursor, end).trim());
        cursor = end;
      }
    }
  }
  return sentences;
}

/**
 * Computes a sentence-aligned trailing overlap slice up to `overlapChars`.
 */
function buildSentenceOverlap(sentences, overlapChars) {
  if (!Array.isArray(sentences) || sentences.length === 0 || overlapChars <= 0) {
    return [];
  }
  const kept = [];
  let len = 0;
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    const s = sentences[i];
    if (len + s.length > overlapChars && kept.length > 0) break;
    kept.unshift(s);
    len += s.length + 1;
    if (len >= overlapChars) break;
  }
  return kept;
}

/**
 * Intelligently chunks extracted structured document blocks into RAG chunks.
 * Preserves section headings, page numbers, source title, sentence boundaries, and controlled overlap.
 *
 * @param {{
 *   workspaceId: string,
 *   sourceId: string,
 *   version: number,
 *   sourceName: string,
 *   sourceUrl?: string | null,
 *   title?: string | null,
 *   blocks: Array<{ text: string, pageNumber?: number | null, section?: string | null }>
 * }} input
 * @param {Partial<typeof RAG_CHUNKING_CONFIG>} [overrides]
 */
export function chunkExtractedDocument(input, overrides = {}) {
  const cfg = { ...RAG_CHUNKING_CONFIG, ...overrides };
  const { workspaceId, sourceId, version, sourceName, sourceUrl = null, title = null, blocks = [] } =
    input;

  if (!workspaceId || !sourceId) {
    throw new RagError(
      RAG_ERROR_CODES.INVALID_DOCUMENT,
      "workspaceId et sourceId sont obligatoires pour le découpage.",
      400
    );
  }

  const rawChunks = [];
  let accSentences = [];
  let accLength = 0;
  let activeSection = title || null;
  let activePage = null;

  const flushChunk = (keepOverlap = true) => {
    if (accSentences.length === 0) return;
    const body = accSentences.join(" ").replace(/\s+/g, " ").trim();
    if (!body) {
      accSentences = [];
      accLength = 0;
      return;
    }

    const prefixParts = [];
    if (title && (!activeSection || title !== activeSection)) {
      prefixParts.push(title);
    }
    if (activeSection) {
      prefixParts.push(activeSection);
    }

    const content =
      prefixParts.length > 0 && !body.startsWith(prefixParts[0])
        ? `[${prefixParts.join(" — ")}]\n${body}`
        : body;

    rawChunks.push({
      content,
      bodyLength: body.length,
      pageNumber: activePage,
      section: activeSection,
    });

    if (keepOverlap) {
      const overlap = buildSentenceOverlap(accSentences, cfg.overlapChars);
      accSentences = overlap;
      accLength = overlap.reduce((sum, s) => sum + s.length + 1, 0);
    } else {
      accSentences = [];
      accLength = 0;
    }
  };

  for (const block of blocks) {
    const blockText = String(block?.text || "").trim();
    if (!blockText) continue;

    const blockSection = block.section || activeSection;
    const blockPage = block.pageNumber ?? activePage;

    // Flush cleanly on major section change if current chunk already has meaningful body
    if (
      blockSection &&
      activeSection &&
      blockSection !== activeSection &&
      accLength >= cfg.minChars
    ) {
      flushChunk(false);
    }

    activeSection = blockSection;
    if (activePage === null && blockPage !== null) {
      activePage = blockPage;
    }

    const paragraphs = blockText.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    for (const para of paragraphs) {
      const sentences = splitIntoSentences(para);
      for (const sentence of sentences) {
        if (accLength > 0 && accLength + sentence.length + 1 > cfg.targetChars) {
          flushChunk(true);
          activePage = blockPage;
        }
        if (accSentences.length === 0) {
          activePage = blockPage;
        }
        accSentences.push(sentence);
        accLength += sentence.length + 1;

        if (accLength >= cfg.maxChars) {
          flushChunk(true);
          activePage = blockPage;
        }
      }
    }
  }

  flushChunk(false);

  // Filter out empty or near-empty noise chunks, unless it's the sole chunk of a short valid document
  let filtered = rawChunks.filter((c) => c.bodyLength >= cfg.minChars);
  if (filtered.length === 0) {
    filtered = rawChunks.filter((c) => c.bodyLength >= cfg.minSingleDocChars);
  }

  if (filtered.length === 0) {
    throw new RagError(
      RAG_ERROR_CODES.EMPTY_DOCUMENT,
      "Aucun segment exploitable n'a pu être généré à partir du document.",
      422
    );
  }

  if (filtered.length > RAG_INGESTION_LIMITS.maxChunksPerDocument) {
    throw new RagError(
      RAG_ERROR_CODES.FILE_TOO_LARGE,
      `Le document génère trop de segments (${filtered.length} > ${RAG_INGESTION_LIMITS.maxChunksPerDocument}).`,
      413
    );
  }

  const now = new Date();
  return filtered.map((chunk, idx) => ({
    workspaceId,
    sourceId,
    version,
    chunkIndex: idx,
    content: chunk.content,
    pageNumber: chunk.pageNumber ?? null,
    section: chunk.section ?? null,
    metadata: {
      sourceName,
      title: title || sourceName,
      sourceUrl,
      charCount: chunk.content.length,
    },
    createdAt: now,
  }));
}
