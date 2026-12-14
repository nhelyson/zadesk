import JSZip from "jszip";
import mammoth from "mammoth";
import * as cheerio from "cheerio";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { RAG_INGESTION_LIMITS, SOURCE_TYPES } from "../ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../ragErrors.js";
import { safeFetchExternalUrl } from "../../utils/ragSecurity.js";

/**
 * Normalizes extracted text while preserving paragraph structure and French diacritics.
 */
export function normalizeExtractedText(raw) {
  return String(raw || "")
    .normalize("NFC")
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts text page-by-page from a PDF buffer using Mozilla pdfjs-dist (legacy Node build).
 * Detects corrupted PDFs and image-only/scanned PDFs without usable text layer.
 */
export async function extractPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Le fichier PDF est vide.", 422);
  }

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
    const pageCount = pdfDoc.numPages || 0;
    if (pageCount === 0) {
      throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Le document PDF ne contient aucune page.", 422);
    }

    const blocks = [];
    let totalMeaningfulChars = 0;

    for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();

      let currentLine = "";
      let lastY = null;
      const lines = [];

      for (const item of textContent.items || []) {
        if (!("str" in item)) continue;
        const str = String(item.str || "");
        const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;

        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = str;
        } else {
          currentLine += currentLine && str && !currentLine.endsWith(" ") && !str.startsWith(" ")
            ? ` ${str}`
            : str;
        }

        if (item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = "";
          lastY = null;
        } else {
          lastY = y;
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());

      const pageText = normalizeExtractedText(lines.join("\n"));
      const nonWhitespace = pageText.replace(/\s+/g, "").length;
      totalMeaningfulChars += nonWhitespace;

      if (nonWhitespace > 0) {
        blocks.push({
          text: pageText,
          pageNumber: pageNum,
          section: null,
        });
      }
    }

    if (totalMeaningfulChars < 20) {
      throw new RagError(
        RAG_ERROR_CODES.UNEXTRACTABLE_PDF_SCANNED,
        "Ce PDF ne contient pas de texte exploitable (document probablement scanné ou composé uniquement d'images). L'OCR des PDF scannés n'est pas encore activé dans cette version.",
        422,
        { details: { pageCount, extractedChars: totalMeaningfulChars } }
      );
    }

    let title = null;
    try {
      const meta = await pdfDoc.getMetadata();
      if (meta?.info?.Title && String(meta.info.Title).trim()) {
        title = String(meta.info.Title).trim().slice(0, 200);
      }
    } catch {
      // ignore metadata extraction failure
    }

    return {
      format: SOURCE_TYPES.PDF,
      title,
      pageCount,
      blocks,
      metadata: { pageCount, extractedChars: totalMeaningfulChars },
    };
  } finally {
    await pdfDoc.destroy().catch(() => {});
  }
}

/**
 * Validates DOCX ZIP structure against ZIP bombs, path traversal, and invalid archives
 * before extracting headings, paragraphs, lists, and tables via mammoth + cheerio.
 */
export async function extractDocxBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Le fichier DOCX est vide.", 422);
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.CORRUPTED_FILE,
      "Le fichier DOCX est corrompu ou n'est pas une archive valide.",
      422,
      { cause: err }
    );
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length > RAG_INGESTION_LIMITS.maxDocxEntries) {
    throw new RagError(
      RAG_ERROR_CODES.MALICIOUS_DOCUMENT,
      "Archive DOCX rejetée : nombre excessif d'entrées internes.",
      400
    );
  }

  if (!zip.files["word/document.xml"]) {
    throw new RagError(
      RAG_ERROR_CODES.CORRUPTED_FILE,
      "Structure DOCX invalide : word/document.xml est absent.",
      422
    );
  }

  let totalUncompressed = 0;
  for (const name of entryNames) {
    if (name.includes("..") || name.startsWith("/") || name.startsWith("\\")) {
      throw new RagError(
        RAG_ERROR_CODES.MALICIOUS_DOCUMENT,
        "Archive DOCX rejetée : chemin interne non autorisé détecté.",
        400
      );
    }
    const entry = zip.files[name];
    const uncompressed = entry?._data?.uncompressedSize || 0;
    const compressed = entry?._data?.compressedSize || 0;
    if (uncompressed > 0) {
      totalUncompressed += uncompressed;
      if (
        totalUncompressed > RAG_INGESTION_LIMITS.maxDocxUncompressedBytes ||
        (compressed > 0 && uncompressed / compressed > RAG_INGESTION_LIMITS.maxDocxCompressionRatio)
      ) {
        throw new RagError(
          RAG_ERROR_CODES.MALICIOUS_DOCUMENT,
          "Archive DOCX rejetée : taux ou volume de décompression suspect (protection anti-ZIP bomb).",
          400
        );
      }
    }
  }

  let htmlResult;
  try {
    htmlResult = await mammoth.convertToHtml({ buffer });
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.EXTRACTION_FAILED,
      "Impossible d'extraire le contenu du document DOCX.",
      422,
      { cause: err }
    );
  }

  const $ = cheerio.load(htmlResult.value || "");
  const blocks = [];
  let currentSection = null;
  let docTitle = null;

  $("body")
    .children()
    .each((_, el) => {
      const tag = (el.tagName || "").toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const headingText = normalizeExtractedText($(el).text());
        if (headingText) {
          currentSection = headingText.slice(0, 180);
          if (!docTitle && tag === "h1") docTitle = currentSection;
          blocks.push({ text: headingText, pageNumber: null, section: currentSection });
        }
        return;
      }

      if (tag === "table") {
        const rows = [];
        $(el)
          .find("tr")
          .each((__, tr) => {
            const cells = [];
            $(tr)
              .find("th, td")
              .each((___, cell) => {
                const val = normalizeExtractedText($(cell).text()).replace(/\n+/g, " ");
                cells.push(val);
              });
            if (cells.some(Boolean)) {
              rows.push(`| ${cells.join(" | ")} |`);
            }
          });
        const tableText = normalizeExtractedText(rows.join("\n"));
        if (tableText) {
          blocks.push({ text: tableText, pageNumber: null, section: currentSection });
        }
        return;
      }

      if (tag === "ul" || tag === "ol") {
        const items = [];
        $(el)
          .find("li")
          .each((__, li) => {
            const t = normalizeExtractedText($(li).text());
            if (t) items.push(`- ${t}`);
          });
        const listText = normalizeExtractedText(items.join("\n"));
        if (listText) {
          blocks.push({ text: listText, pageNumber: null, section: currentSection });
        }
        return;
      }

      const paraText = normalizeExtractedText($(el).text());
      if (paraText) {
        blocks.push({ text: paraText, pageNumber: null, section: currentSection });
      }
    });

  const totalChars = blocks.reduce((acc, b) => acc + b.text.replace(/\s+/g, "").length, 0);
  if (blocks.length === 0 || totalChars < 15) {
    throw new RagError(
      RAG_ERROR_CODES.EMPTY_DOCUMENT,
      "Le document DOCX ne contient aucun texte exploitable.",
      422
    );
  }

  return {
    format: SOURCE_TYPES.DOCX,
    title: docTitle,
    pageCount: null,
    blocks,
    metadata: { extractedChars: totalChars, blockCount: blocks.length },
  };
}

/**
 * Decodes TXT buffers with BOM detection, strict UTF-8 validation, and Windows-1252 fallback
 * (for legacy French business text files).
 */
export async function extractTxtBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Le fichier texte est vide.", 422);
  }

  let encoding = "utf-8";
  let rawText = "";

  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    encoding = "utf-8-bom";
    rawText = new TextDecoder("utf-8").decode(buffer.subarray(3));
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    encoding = "utf-16le";
    rawText = new TextDecoder("utf-16le").decode(buffer.subarray(2));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    encoding = "utf-16be";
    rawText = new TextDecoder("utf-16be").decode(buffer.subarray(2));
  } else {
    try {
      rawText = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      encoding = "utf-8";
    } catch {
      rawText = new TextDecoder("windows-1252").decode(buffer);
      encoding = "windows-1252";
    }
  }

  const normalized = normalizeExtractedText(rawText);
  if (normalized.replace(/\s+/g, "").length < 15) {
    throw new RagError(
      RAG_ERROR_CODES.EMPTY_DOCUMENT,
      "Le fichier texte ne contient pas suffisamment de contenu exploitable.",
      422
    );
  }

  // Split by Markdown-like headings if present to keep section context
  const lines = normalized.split("\n");
  const blocks = [];
  let currentSection = null;
  let bufferLines = [];

  const flush = () => {
    const text = normalizeExtractedText(bufferLines.join("\n"));
    if (text) {
      blocks.push({ text, pageNumber: null, section: currentSection });
    }
    bufferLines = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      flush();
      currentSection = headingMatch[1].trim().slice(0, 180);
      bufferLines.push(currentSection);
    } else {
      bufferLines.push(line);
    }
  }
  flush();

  return {
    format: SOURCE_TYPES.TXT,
    title: blocks[0]?.section || null,
    pageCount: null,
    blocks,
    metadata: { encoding, extractedChars: normalized.length },
  };
}

/**
 * Extracts main structured content from an HTML document, stripping navigation,
 * scripts, styles, footers, forms, and boilerplate chrome.
 */
export function extractHtmlContent(html, sourceUrl) {
  const $ = cheerio.load(String(html || ""));
  const title =
    normalizeExtractedText($("title").first().text()) ||
    normalizeExtractedText($("h1").first().text()) ||
    null;

  // Strip non-content boilerplate elements
  $(
    "script, style, noscript, iframe, svg, canvas, nav, header, footer, aside, form, button, input, select, textarea, [role='navigation'], [role='banner'], [role='contentinfo'], .cookie, .cookies, #cookie-banner"
  ).remove();

  const root = $("main").first().length
    ? $("main").first()
    : $("article").first().length
      ? $("article").first()
      : $("body").first();

  const blocks = [];
  let currentSection = title;

  root.find("h1, h2, h3, h4, p, li, blockquote, pre, tr").each((_, el) => {
    const tag = (el.tagName || "").toLowerCase();
    // Skip nested paragraphs inside list items or table rows already handled
    if (tag === "p" && $(el).closest("li, td, th").length > 0) return;

    const text = normalizeExtractedText($(el).text());
    if (!text) return;

    if (/^h[1-4]$/.test(tag)) {
      currentSection = text.slice(0, 180);
      blocks.push({ text, pageNumber: null, section: currentSection });
    } else if (tag === "tr") {
      const cells = [];
      $(el)
        .find("th, td")
        .each((__, c) => {
          const v = normalizeExtractedText($(c).text()).replace(/\n+/g, " ");
          if (v) cells.push(v);
        });
      if (cells.length > 0) {
        blocks.push({ text: `| ${cells.join(" | ")} |`, pageNumber: null, section: currentSection });
      }
    } else {
      blocks.push({ text, pageNumber: null, section: currentSection });
    }
  });

  // Fallback to root plain text if semantic tags were sparse
  if (blocks.length === 0) {
    const fallback = normalizeExtractedText(root.text());
    if (fallback) {
      blocks.push({ text: fallback, pageNumber: null, section: title });
    }
  }

  const totalChars = blocks.reduce((acc, b) => acc + b.text.replace(/\s+/g, "").length, 0);
  if (totalChars < 20) {
    throw new RagError(
      RAG_ERROR_CODES.EMPTY_DOCUMENT,
      "La page web ne contient aucun contenu textuel exploitable.",
      422
    );
  }

  return {
    format: SOURCE_TYPES.URL,
    title,
    pageCount: null,
    blocks,
    metadata: { sourceUrl, extractedChars: totalChars },
  };
}

/**
 * Fetches and extracts content from an external URL using SSRF-hardened fetcher.
 */
export async function extractFromUrl(sourceUrl, options = {}) {
  const { fetchUrlImpl = safeFetchExternalUrl, requireHttps } = options;

  let response;
  try {
    response = await fetchUrlImpl(sourceUrl, {
      maxBytes: RAG_INGESTION_LIMITS.maxUrlResponseBytes,
      requireHttps,
    });
  } catch (err) {
    const msg = String(err?.message || "");
    const isSecurity = /interdit|non autoris|privée|réservée|HTTPS|identifiants|redirections/i.test(
      msg
    );
    throw new RagError(
      isSecurity ? RAG_ERROR_CODES.URL_SECURITY_BLOCKED : RAG_ERROR_CODES.URL_UNREACHABLE,
      isSecurity ? msg : `Impossible de récupérer l'URL : ${msg}`,
      isSecurity ? 400 : 502,
      { retryable: !isSecurity, cause: err }
    );
  }

  if (!response || response.status < 200 || response.status >= 300) {
    throw new RagError(
      RAG_ERROR_CODES.URL_UNREACHABLE,
      `L'URL distante a répondu avec le statut HTTP ${response?.status || "inconnu"}.`,
      502,
      { retryable: response?.status >= 500 || response?.status === 429 }
    );
  }

  const contentType = String(response.contentType || "").toLowerCase().split(";")[0].trim();
  const finalUrl = response.finalUrl || sourceUrl;

  if (contentType === "application/pdf") {
    const pdf = await extractPdfBuffer(response.buffer);
    return { ...pdf, metadata: { ...pdf.metadata, sourceUrl: finalUrl } };
  }

  if (contentType === "text/plain" || contentType === "text/markdown") {
    const txt = await extractTxtBuffer(response.buffer);
    return { ...txt, format: SOURCE_TYPES.URL, metadata: { ...txt.metadata, sourceUrl: finalUrl } };
  }

  if (contentType === "text/html" || contentType === "application/xhtml+xml" || contentType === "") {
    const html = new TextDecoder("utf-8").decode(response.buffer);
    return extractHtmlContent(html, finalUrl);
  }

  throw new RagError(
    RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
    `Type de contenu distant non pris en charge (${contentType}).`,
    415
  );
}
