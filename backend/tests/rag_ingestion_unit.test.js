import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import {
  extractPdfBuffer,
  extractDocxBuffer,
  extractTxtBuffer,
  extractFromUrl,
} from "../src/rag/extractors/index.js";
import { chunkExtractedDocument } from "../src/rag/chunker.js";
import { generateEmbeddings, validateEmbeddingVectors } from "../src/rag/cloudflareEmbeddings.js";
import { detectAndValidateMagicBytes } from "../src/utils/ragStorage.js";
import { validateExternalUrl } from "../src/utils/ragSecurity.js";
import { RAG_ERROR_CODES } from "../src/rag/ragErrors.js";
import { RAG_EMBEDDING_CONFIG } from "../src/rag/ragConfig.js";

/**
 * Generates a minimal, structurally valid multi-page PDF buffer containing real extractable text.
 */
export function buildValidPdfBuffer(pages = ["Page une : Conditions generales de livraison Zalisk sous 48 heures.", "Page deux : Politique de retour et remboursement sous 14 jours."]) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(""); // placeholder 1
  const pagesId = addObj(""); // placeholder 2
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  const pageIds = [];
  for (const text of pages) {
    const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const stream = `BT /F1 12 Tf 50 750 Td (${escaped}) Tj ET`;
    const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

/**
 * Generates a minimal, valid OOXML DOCX buffer with headings, paragraphs, and a table.
 */
export async function buildValidDocxBuffer({
  heading = "Politique SAV Entreprise",
  paragraph = "Le client peut demander une verification de sa facture ou un echange produit sous 14 jours ouvrables.",
  tableRow = ["Delai standard", "48 heures"],
} = {}) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${heading}</w:t></w:r></w:p>
        <w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>${tableRow[0]}</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>${tableRow[1]}</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

test("1. Extraction PDF valide avec conservation des numeros de page", async () => {
  const pdfBuf = buildValidPdfBuffer();
  const magic = detectAndValidateMagicBytes(pdfBuf, "application/pdf");
  assert.equal(magic.valid, true);
  assert.equal(magic.mimeType, "application/pdf");

  const extracted = await extractPdfBuffer(pdfBuf);
  assert.equal(extracted.format, "PDF");
  assert.equal(extracted.pageCount, 2);
  assert.equal(extracted.blocks.length, 2);
  assert.equal(extracted.blocks[0].pageNumber, 1);
  assert.equal(extracted.blocks[1].pageNumber, 2);
  assert.match(extracted.blocks[0].text, /livraison Zalisk/i);
  assert.match(extracted.blocks[1].text, /remboursement/i);
});

test("2. Extraction DOCX valide avec titre, paragraphe et tableau", async () => {
  const docxBuf = await buildValidDocxBuffer();
  const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const magic = detectAndValidateMagicBytes(docxBuf, docxMime);
  assert.equal(magic.valid, true);

  const extracted = await extractDocxBuffer(docxBuf);
  assert.equal(extracted.format, "DOCX");
  const joined = extracted.blocks.map((b) => b.text).join("\n");
  assert.match(joined, /Politique SAV Entreprise/);
  assert.match(joined, /verification de sa facture/);
  assert.match(joined, /Delai standard \| 48 heures/);
});

test("3. Extraction TXT valide (UTF-8 BOM + Windows-1252 francais)", async () => {
  const utf8Bom = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from("# Livraison\nLes colis sont livrés en 24h à Brazzaville et Pointe-Noire.", "utf8"),
  ]);
  const resUtf8 = await extractTxtBuffer(utf8Bom);
  assert.equal(resUtf8.metadata.encoding, "utf-8-bom");
  assert.equal(resUtf8.blocks[0].section, "Livraison");
  assert.match(resUtf8.blocks[0].text, /livrés en 24h/);

  // Legacy Windows-1252 bytes for "Réclamation clientèle : délai de réponse garanti."
  const win1252 = Buffer.from([
    0x52, 0xe9, 0x63, 0x6c, 0x61, 0x6d, 0x61, 0x74, 0x69, 0x6f, 0x6e, 0x20,
    0x63, 0x6c, 0x69, 0x65, 0x6e, 0x74, 0xe8, 0x6c, 0x65, 0x20, 0x3a, 0x20,
    0x64, 0xe9, 0x6c, 0x61, 0x69, 0x20, 0x67, 0x61, 0x72, 0x61, 0x6e, 0x74, 0x69, 0x2e,
  ]);
  const resWin = await extractTxtBuffer(win1252);
  assert.equal(resWin.metadata.encoding, "windows-1252");
  assert.match(resWin.blocks[0].text, /Réclamation clientèle/);
});

test("4. Extraction URL valide avec suppression des elements inutiles (mock HTTP)", async () => {
  const html = `<!doctype html>
  <html lang="fr">
    <head><title>FAQ Livraison Zalisk</title><style>.x{color:red}</style><script>alert(1)</script></head>
    <body>
      <nav>Accueil Tarifs Contact</nav>
      <main>
        <h1>Suivi de commande</h1>
        <p>Chaque client peut suivre sa livraison depuis son numéro de commande en temps réel.</p>
      </main>
      <footer>Copyright 2026</footer>
    </body>
  </html>`;

  const extracted = await extractFromUrl("https://docs.example.com/livraison", {
    fetchUrlImpl: async () => ({
      status: 200,
      contentType: "text/html; charset=utf-8",
      finalUrl: "https://docs.example.com/livraison",
      buffer: Buffer.from(html, "utf8"),
    }),
  });

  assert.equal(extracted.format, "URL");
  assert.equal(extracted.title, "FAQ Livraison Zalisk");
  const fullText = extracted.blocks.map((b) => b.text).join(" ");
  assert.match(fullText, /suivre sa livraison/);
  assert.doesNotMatch(fullText, /alert\(1\)|Copyright 2026|Accueil Tarifs/);
});

test("5. Rejet d'un format interdit ou executable deguise", () => {
  const elfDisguised = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
  const peDisguised = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
  const shebang = Buffer.from("#!/bin/sh\nrm -rf /\n", "utf8");

  assert.equal(detectAndValidateMagicBytes(elfDisguised, "application/pdf").reason, "EXECUTABLE_BLOCKED");
  assert.equal(detectAndValidateMagicBytes(peDisguised, "application/pdf").reason, "EXECUTABLE_BLOCKED");
  assert.equal(detectAndValidateMagicBytes(shebang, "text/plain").reason, "EXECUTABLE_BLOCKED");
  assert.equal(detectAndValidateMagicBytes(Buffer.from("random binary \x00\x01\x02"), "application/octet-stream").valid, false);
});

test("6. Rejet d'un PDF corrompu, PDF sans texte (scanne) et DOCX corrompu", async () => {
  await assert.rejects(
    () => extractPdfBuffer(Buffer.from("%PDF-1.7 CORRUPTED GARBAGE DATA")),
    (err) => err.code === RAG_ERROR_CODES.CORRUPTED_FILE
  );

  // Valid PDF structure but blank page (simulates scanned image-only PDF without text layer)
  const emptyPdf = buildValidPdfBuffer([""]);
  await assert.rejects(
    () => extractPdfBuffer(emptyPdf),
    (err) => err.code === RAG_ERROR_CODES.UNEXTRACTABLE_PDF_SCANNED
  );

  await assert.rejects(
    () => extractDocxBuffer(Buffer.from("PK\x03\x04 NOT_A_REAL_DOCX")),
    (err) => err.code === RAG_ERROR_CODES.CORRUPTED_FILE
  );
});

test("7. Rejet des URL locales, privees, Docker internes et protocoles interdits (SSRF)", async () => {
  const blockedUrls = [
    "http://127.0.0.1/admin",
    "http://localhost:4000/api/health",
    "http://postgres:5432/",
    "http://redis:6379/",
    "http://mongodb-rag:27017/",
    "http://mongot-rag:8080/health",
    "http://169.254.169.254/latest/meta-data/",
    "http://172.18.0.5/secret",
    "http://192.168.1.1/",
    "http://[::1]/",
    "file:///etc/passwd",
    "ftp://example.com/file.txt",
    "https://user:pass@example.com/doc.pdf",
  ];

  for (const url of blockedUrls) {
    await assert.rejects(() => validateExternalUrl(url, { requireHttps: false }), `Expected SSRF rejection for ${url}`);
  }
});

test("8. Decoupage intelligent en chunks francais avec chevauchement et metadonnees", () => {
  const longSection = Array.from(
    { length: 14 },
    (_, i) =>
      `Article ${i + 1}. Les conditions générales précisent que toute réclamation client est enregistrée avec un suivi horodaté et une réponse claire sous vingt-quatre heures ouvrées.`
  ).join(" ");

  const chunks = chunkExtractedDocument({
    workspaceId: "ws_unit_1",
    sourceId: "src_unit_1",
    version: 1,
    sourceName: "CGV.pdf",
    title: "Conditions Générales",
    blocks: [
      { text: longSection, pageNumber: 1, section: "Garantie et SAV" },
      { text: "Pour contacter l'équipe logistique, indiquez votre numéro de bon de commande.", pageNumber: 2, section: "Logistique" },
    ],
  });

  assert.ok(chunks.length >= 2, "Expected multiple chunks for long document");
  for (let i = 0; i < chunks.length; i += 1) {
    assert.equal(chunks[i].workspaceId, "ws_unit_1");
    assert.equal(chunks[i].sourceId, "src_unit_1");
    assert.equal(chunks[i].version, 1);
    assert.equal(chunks[i].chunkIndex, i);
    assert.ok(chunks[i].content.length >= 60);
    assert.ok(chunks[i].pageNumber === 1 || chunks[i].pageNumber === 2);
  }
  assert.equal(chunks[chunks.length - 1].section, "Logistique");
  assert.equal(chunks[chunks.length - 1].pageNumber, 2);
});

test("9. Validation stricte des embeddings 1024 dimensions (rejet NaN/Infini/mauvaise dim)", () => {
  const validVec = Array.from({ length: 1024 }, (_, i) => i / 1024);
  assert.doesNotThrow(() => validateEmbeddingVectors([validVec], 1, 1024));

  assert.throws(
    () => validateEmbeddingVectors([[0.1, 0.2, 0.3]], 1, 1024),
    (err) => err.code === RAG_ERROR_CODES.INVALID_EMBEDDING
  );

  const nanVec = [...validVec];
  nanVec[500] = Number.NaN;
  assert.throws(
    () => validateEmbeddingVectors([nanVec], 1, 1024),
    (err) => err.code === RAG_ERROR_CODES.INVALID_EMBEDDING
  );

  const infVec = [...validVec];
  infVec[10] = Number.POSITIVE_INFINITY;
  assert.throws(
    () => validateEmbeddingVectors([infVec], 1, 1024),
    (err) => err.code === RAG_ERROR_CODES.INVALID_EMBEDDING
  );
});

test("11. Reprise apres echec transitoire Cloudflare (HTTP 503 puis 429 puis 200 — mock)", async () => {
  let calls = 0;
  const mockVec = Array.from({ length: RAG_EMBEDDING_CONFIG.dimensions }, () => 0.01);

  const mockFetch = async () => {
    calls += 1;
    if (calls === 1) {
      return { status: 503, ok: false, headers: new Headers(), json: async () => ({ success: false }) };
    }
    if (calls === 2) {
      return { status: 429, ok: false, headers: new Headers({ "retry-after": "1" }), json: async () => ({ success: false }) };
    }
    return {
      status: 200,
      ok: true,
      headers: new Headers(),
      json: async () => ({ success: true, result: { data: [mockVec] } }),
    };
  };

  const result = await generateEmbeddings(["Phrase de test pour reprise Cloudflare."], {
    fetchImpl: mockFetch,
    accountId: "test-account",
    apiToken: "test-token",
    baseBackoffMs: 20,
    maxRetries: 3,
  });

  assert.equal(calls, 3);
  assert.equal(result.dimensions, 1024);
  assert.equal(result.vectors.length, 1);
  assert.equal(result.vectors[0].length, 1024);
});
