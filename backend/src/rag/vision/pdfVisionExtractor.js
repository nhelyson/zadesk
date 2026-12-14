import zlib from "zlib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { normalizeExtractedText } from "../extractors/index.js";
import { VISION_CONFIG } from "../ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../ragErrors.js";

/**
 * Pure-Node PNG encoder for raw grayscale / RGB / RGBA pixel buffers extracted from PDF XObjects.
 * Zero native/C++ dependencies required.
 */
export function encodeRawPixelsToPng({ width, height, data, channels = 3 }) {
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i];
      for (let k = 0; k < 8; k += 1) {
        c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function makeChunk(type, payload) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(payload.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, payload])), 0);
    return Buffer.concat([len, typeBuf, payload, crc]);
  }

  const colorType = channels === 4 ? 6 : channels === 1 ? 0 : 2;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);

  for (let y = 0; y < height; y += 1) {
    const dstOffset = y * (stride + 1);
    raw[dstOffset] = 0; // filter type 0 (None)
    const srcOffset = y * stride;
    for (let i = 0; i < stride; i += 1) {
      raw[dstOffset + 1 + i] = data[srcOffset + i] ?? 255;
    }
  }

  const idat = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Fallback scanner that extracts embedded JPEG (/DCTDecode) byte streams directly from a PDF buffer
 * when pdfjs image object decoding is unavailable in headless Node mode.
 */
export function extractEmbeddedJpegsFromPdfBuffer(pdfBuffer, maxImages = 5) {
  const results = [];
  let offset = 0;
  const soi = Buffer.from([0xff, 0xd8, 0xff]);
  const eoi = Buffer.from([0xff, 0xd9]);

  while (offset < pdfBuffer.length && results.length < maxImages) {
    const start = pdfBuffer.indexOf(soi, offset);
    if (start === -1) break;
    const end = pdfBuffer.indexOf(eoi, start + 3);
    if (end === -1) break;

    const jpegBuf = pdfBuffer.subarray(start, end + 2);
    // Keep only realistic embedded scan images (> 200 bytes)
    if (jpegBuf.length > 200) {
      results.push({
        buffer: Buffer.from(jpegBuf),
        mimeType: "image/jpeg",
      });
    }
    offset = end + 2;
  }

  return results;
}

/**
 * Attempts to extract embedded raster image(s) from a single PDF page via pdfjs operator list.
 */
async function extractPageImageViaPdfjs(page) {
  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const imageNames = [];

    for (let i = 0; i < opList.fnArray.length; i += 1) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
        if (args && args[0] && !imageNames.includes(args[0])) {
          imageNames.push(args[0]);
        }
      } else if (fn === OPS.paintInlineImageXObject && args && args[0]) {
        const inlineObj = args[0];
        if (inlineObj?.width && inlineObj?.height && inlineObj?.data) {
          const channels = inlineObj.kind === 3 ? 4 : inlineObj.kind === 1 ? 1 : 3;
          return {
            buffer: encodeRawPixelsToPng({
              width: inlineObj.width,
              height: inlineObj.height,
              data: inlineObj.data,
              channels,
            }),
            mimeType: "image/png",
            width: inlineObj.width,
            height: inlineObj.height,
          };
        }
      }
    }

    for (const imgName of imageNames) {
      const imgObj = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 2000);
        try {
          if (page.objs.has(imgName)) {
            clearTimeout(timer);
            resolve(page.objs.get(imgName));
          } else {
            page.objs.get(imgName, (obj) => {
              clearTimeout(timer);
              resolve(obj || null);
            });
          }
        } catch {
          clearTimeout(timer);
          resolve(null);
        }
      });

      if (imgObj?.width >= 32 && imgObj?.height >= 32 && imgObj?.data) {
        // pdfjs ImageKind: 1 = GRAYSCALE_1BPP, 2 = RGB_24BPP, 3 = RGBA_32BPP
        let channels = 3;
        let pixelData = imgObj.data;
        if (imgObj.kind === 3) {
          channels = 4;
        } else if (imgObj.kind === 1) {
          // Unpack 1-bit grayscale into 8-bit grayscale
          channels = 1;
          const total = imgObj.width * imgObj.height;
          if (imgObj.data.length < total) {
            const expanded = new Uint8Array(total);
            const rowBytes = Math.ceil(imgObj.width / 8);
            for (let y = 0; y < imgObj.height; y += 1) {
              for (let x = 0; x < imgObj.width; x += 1) {
                const byte = imgObj.data[y * rowBytes + (x >> 3)];
                const bit = (byte >> (7 - (x & 7))) & 1;
                expanded[y * imgObj.width + x] = bit ? 255 : 0;
              }
            }
            pixelData = expanded;
          }
        }

        const pngBuf = encodeRawPixelsToPng({
          width: imgObj.width,
          height: imgObj.height,
          data: pixelData,
          channels,
        });

        return {
          buffer: pngBuf,
          mimeType: "image/png",
          width: imgObj.width,
          height: imgObj.height,
        };
      }
    }
  } catch {
    // fallback handled by caller
  }
  return null;
}

/**
 * Step B for PDFs: hybrid page-by-page extraction.
 * - Extracts native text pages directly via pdfjs-dist (reusing existing text pipeline logic).
 * - For scanned/image-only pages, extracts page images cleanly up to `maxVisionPages`
 *   without ever sending the raw PDF binary to the Vision model.
 *
 * @param {Buffer} pdfBuffer
 * @param {{ maxPdfPages?: number, maxVisionPages?: number, minTextCharsPerPage?: number }} [options]
 */
export async function extractPdfPagesForAnalysis(pdfBuffer, options = {}) {
  const {
    maxPdfPages = VISION_CONFIG.maxPdfPages,
    maxVisionPages = VISION_CONFIG.maxVisionPagesPerPdf,
    minTextCharsPerPage = VISION_CONFIG.minTextCharsPerPdfPage,
  } = options;

  let pdfDoc;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBuffer),
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    throw new RagError(
      RAG_ERROR_CODES.CORRUPTED_FILE,
      "Le document PDF est corrompu ou illisible.",
      422,
      { cause: err }
    );
  }

  try {
    const pageCount = pdfDoc.numPages || 0;
    if (pageCount === 0) {
      throw new RagError(RAG_ERROR_CODES.EMPTY_DOCUMENT, "Le document PDF est vide.", 422);
    }

    if (pageCount > maxPdfPages) {
      throw new RagError(
        RAG_ERROR_CODES.PDF_PAGE_LIMIT_EXCEEDED,
        `Le PDF dépasse la limite maximale de pages (${pageCount} > ${maxPdfPages}).`,
        422,
        { details: { pageCount, maxPdfPages } }
      );
    }

    const textPages = [];
    const scannedPageNumbers = [];
    const visionPages = [];
    const warnings = [];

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
          currentLine +=
            currentLine && str && !currentLine.endsWith(" ") && !str.startsWith(" ")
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

      if (nonWhitespace >= minTextCharsPerPage) {
        textPages.push({ pageNumber: pageNum, text: pageText });
      } else {
        scannedPageNumbers.push(pageNum);
        if (visionPages.length < maxVisionPages) {
          const extractedImg = await extractPageImageViaPdfjs(page);
          if (extractedImg) {
            visionPages.push({
              pageNumber: pageNum,
              buffer: extractedImg.buffer,
              mimeType: extractedImg.mimeType,
              width: extractedImg.width,
              height: extractedImg.height,
            });
          }
        }
      }
    }

    // Fallback: if scanned pages had embedded JPEG streams not exposed via pdfjs objs, extract them directly
    if (scannedPageNumbers.length > 0 && visionPages.length === 0) {
      const rawJpegs = extractEmbeddedJpegsFromPdfBuffer(pdfBuffer, maxVisionPages);
      rawJpegs.forEach((img, idx) => {
        visionPages.push({
          pageNumber: scannedPageNumbers[idx] || idx + 1,
          buffer: img.buffer,
          mimeType: img.mimeType,
          width: null,
          height: null,
        });
      });
    }

    if (scannedPageNumbers.length > maxVisionPages) {
      warnings.push(
        `Document volumineux : seules les ${maxVisionPages} premières pages scannées sur ${scannedPageNumbers.length} ont été soumises à l'analyse Vision.`
      );
    }

    if (scannedPageNumbers.length > 0 && visionPages.length === 0 && textPages.length === 0) {
      warnings.push(
        "Aucune image raster exploitable n'a pu être extraite de ce PDF scanné ; vérification manuelle recommandée."
      );
    }

    const pdfMode =
      textPages.length > 0 && scannedPageNumbers.length === 0
        ? "TEXT_PDF"
        : textPages.length === 0 && scannedPageNumbers.length > 0
          ? "SCANNED_PDF"
          : "MIXED_PDF";

    return {
      pdfMode,
      pageCount,
      textPages,
      visionPages,
      scannedPageNumbers,
      warnings,
    };
  } finally {
    await pdfDoc.destroy().catch(() => {});
  }
}
