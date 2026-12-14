import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import zlib from "zlib";
import { MongoClient } from "mongodb";
import { prisma } from "../src/lib/prisma.js";
import { runDocumentIngestionPipeline } from "../src/rag/ingestionPipeline.js";
import { ensureRagSearchIndexes, ensureStandardRagIndexes, ragRepository } from "../src/rag/ragRepository.js";
import { encodeRawPixelsToPng } from "../src/rag/vision/pdfVisionExtractor.js";
import { analyzeAttachmentBuffer } from "../src/rag/vision/visionAnalysisService.js";
import { ensureVisionIndexes, visionRepository } from "../src/rag/vision/visionRepository.js";

function makeScannedPdfWithRgbImage(width, height, rgbBuffer) {
  const compressed = zlib.deflateSync(rgbBuffer);
  const obj1 = Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "latin1");
  const obj2 = Buffer.from("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n", "latin1");
  const obj3 = Buffer.from(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
    "latin1"
  );
  const obj4 = Buffer.concat([
    Buffer.from(
      `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
      "latin1"
    ),
    compressed,
    Buffer.from("\nendstream\nendobj\n", "latin1"),
  ]);
  const contentStream = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
  const obj5 = Buffer.from(
    `5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    "latin1"
  );
  const header = Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1");
  const parts = [header];
  const objs = [obj1, obj2, obj3, obj4, obj5];
  const offsets = [0];
  let cursor = header.length;
  for (const o of objs) {
    offsets.push(cursor);
    parts.push(o);
    cursor += o.length;
  }
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}
import {
  INGESTION_STAGES,
  RAG_COLLECTIONS,
  RAG_DECISION_STATUS,
  SOURCE_ORIGIN,
  SOURCE_STATUS,
  SOURCE_TYPES,
  VISION_ANALYSIS_STATUS,
  VISION_DOCUMENT_TYPES,
} from "../src/rag/ragConfig.js";
import { buildRagDocumentDir, generatePhysicalFileName } from "../src/utils/ragStorage.js";

/**
 * LIVE END-TO-END TEST SUITE — Zalisk Vision & OCR + RAG Integration
 *
 * Runs against REAL infrastructure (ZERO mocks for Cloudflare Vision, Cloudflare LLM,
 * Cloudflare Embeddings, MongoDB 9.0.8, mongot 1.79.1, or PostgreSQL):
 * 1. Real Cloudflare Vision (`@cf/meta/llama-3.2-11b-vision-instruct`) on a real rendered PNG invoice
 * 2. Real Vision -> RAG confrontation against real MongoDB/mongot workspace knowledge
 * 3. Real Scanned PDF (zero text layer, embedded RGB image) -> pdfjs extraction -> PNG -> real Cloudflare Vision
 * 4. Real Payment Proof / Receipt image -> real Vision extraction + non-confirmation guardrail (`requiresHuman: true`)
 * 5. Real multi-tenant isolation + zero auto-ingestion into `knowledge_sources` + zero `ConversationMessage` created
 */

const WS_LIVE = `ws_vision_e2e_${crypto.randomBytes(4).toString("hex")}`;
const WS_OTHER = `ws_vision_other_${crypto.randomBytes(4).toString("hex")}`;

let mongoClient;
let db;
let initialMessageCount = 0;

// --- Compact 5x7 uppercase/digits bitmap font renderer for genuinely readable test images ---
const FONT_5X7 = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10001", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10001", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00100", "00100"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function renderTextToRgb(lines, { width = 760, height = 420, scale = 3 } = {}) {
  const rgb = Buffer.alloc(width * height * 3, 255); // crisp white background
  const setPixel = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = (y * width + x) * 3;
    rgb[idx] = r;
    rgb[idx + 1] = g;
    rgb[idx + 2] = b;
  };

  // Subtle dark border & header bar
  for (let x = 16; x < width - 16; x += 1) {
    setPixel(x, 16, 40, 40, 40);
    setPixel(x, height - 16, 40, 40, 40);
    setPixel(x, 66, 180, 180, 180);
  }
  for (let y = 16; y < height - 16; y += 1) {
    setPixel(16, y, 40, 40, 40);
    setPixel(width - 16, y, 40, 40, 40);
  }

  let cursorY = 32;
  for (const rawLine of lines) {
    const line = String(rawLine).toUpperCase();
    let cursorX = 32;
    for (const ch of line) {
      const glyph = FONT_5X7[ch] || FONT_5X7[" "];
      for (let gy = 0; gy < 7; gy += 1) {
        for (let gx = 0; gx < 5; gx += 1) {
          if (glyph[gy][gx] === "1") {
            for (let sy = 0; sy < scale; sy += 1) {
              for (let sx = 0; sx < scale; sx += 1) {
                setPixel(cursorX + gx * scale + sx, cursorY + gy * scale + sy, 18, 22, 30);
              }
            }
          }
        }
      }
      cursorX += 6 * scale;
    }
    cursorY += 12 * scale;
  }

  return { width, height, rgb };
}

async function ingestKnowledgeDoc(workspaceId, name, content) {
  const now = new Date();
  const sourceId = `src_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const buf = Buffer.from(content, "utf8");

  const dir = buildRagDocumentDir(workspaceId, sourceId, 1);
  await fs.mkdir(dir, { recursive: true, mode: 0o750 });
  const { sha256, fileName } = generatePhysicalFileName(buf, ".txt");
  const fullPath = path.resolve(dir, fileName);
  await fs.writeFile(fullPath, buf, { mode: 0o640 });

  await ragRepository.insertSource(db, {
    workspaceId,
    sourceId,
    name,
    type: SOURCE_TYPES.TXT,
    origin: SOURCE_ORIGIN.UPLOAD,
    originalFilename: name,
    mimeType: "text/plain",
    storagePath: fullPath,
    pendingStoragePath: null,
    sourceUrl: null,
    fileSize: buf.length,
    checksum: sha256,
    status: SOURCE_STATUS.PENDING,
    activeVersion: 0,
    pendingVersion: 1,
    chunkCount: 0,
    pageCount: null,
    createdAt: now,
    updatedAt: now,
    lastIndexedAt: null,
    error: null,
  });

  await ragRepository.insertIngestionJob(db, {
    workspaceId,
    sourceId,
    jobId,
    targetVersion: 1,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
    error: null,
  });

  await runDocumentIngestionPipeline({ db, workspaceId, sourceId, jobId, targetVersion: 1 });
  return sourceId;
}

async function waitForMongotSync(workspaceId, queryText, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hits = await ragRepository.searchWorkspaceTextChunks(db, workspaceId, queryText, { limit: 3 });
    if (hits.length >= 1) return;
    await new Promise((r) => setTimeout(r, 700));
  }
}

before(async () => {
  const uri = process.env.MONGODB_RAG_URI;
  const dbName = process.env.MONGO_RAG_DB || "zalisk_rag";
  assert.ok(uri, "MONGODB_RAG_URI requis");
  assert.ok(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN, "Identifiants Cloudflare requis");

  mongoClient = new MongoClient(uri);
  await mongoClient.connect();
  db = mongoClient.db(dbName);

  await ensureStandardRagIndexes(db);
  await ensureRagSearchIndexes(db, { waitForReady: true });
  await ensureVisionIndexes(db);

  initialMessageCount = await prisma.conversationMessage.count();

  // Ingest business billing/delivery rules into WS_LIVE for real Vision -> RAG confrontation
  await ingestKnowledgeDoc(
    WS_LIVE,
    "Regles_Facturation_KoraPay.txt",
    [
      "RÈGLES DE FACTURATION ET LIVRAISON — KORAPAY BOUTIQUE",
      "",
      "Pour toute commande inférieure à 50 000 FCFA livrée à Abidjan, des frais de livraison fixes de 2 500 FCFA s'ajoutent automatiquement au sous-total produit sur la facture.",
      "Un acompte partiel peut être versé à la commande ; le montant restant à payer est réglé à la livraison.",
      "Les reçus Mobile Money (Wave, Orange Money) doivent toujours être vérifiés par un agent dans le tableau de bord comptable avant validation définitive d'une commande.",
    ].join("\n")
  );

  await waitForMongotSync(WS_LIVE, "livraison 2 500 FCFA facture");
});

after(async () => {
  if (db) {
    await Promise.all([
      db.collection(RAG_COLLECTIONS.CHUNKS).deleteMany({ workspaceId: { $in: [WS_LIVE, WS_OTHER] } }),
      db.collection(RAG_COLLECTIONS.SOURCES).deleteMany({ workspaceId: { $in: [WS_LIVE, WS_OTHER] } }),
      db.collection(RAG_COLLECTIONS.JOBS).deleteMany({ workspaceId: { $in: [WS_LIVE, WS_OTHER] } }),
      db.collection(RAG_COLLECTIONS.ATTACHMENT_ANALYSES).deleteMany({ workspaceId: { $in: [WS_LIVE, WS_OTHER] } }),
    ]);
  }
  await Promise.all([
    fs.rm(path.resolve(process.env.RAG_STORAGE_PATH || "/data/rag-docs", WS_LIVE), { recursive: true, force: true }).catch(() => {}),
    fs.rm(path.resolve(process.env.RAG_STORAGE_PATH || "/data/rag-docs", WS_OTHER), { recursive: true, force: true }).catch(() => {}),
  ]);
  if (mongoClient) await mongoClient.close();
  await prisma.$disconnect();
});

test("E2E-V1 [LIVE] Image PNG facture lisible -> Cloudflare Vision réel + confrontation RAG réelle", async () => {
  const { width, height, rgb } = renderTextToRgb(
    [
      "FACTURE KORAPAY BOUTIQUE",
      "NUMERO: FAC-2026-041",
      "CLIENT: AMADOU KONE",
      "DATE: 12/04/2026",
      "SOUS-TOTAL HT: 25000 FCFA",
      "LIVRAISON ABIDJAN: 2500 FCFA",
      "TOTAL TTC: 27500 FCFA",
      "RESTE A PAYER: 27500 FCFA",
    ],
    { width: 760, height: 360, scale: 3 }
  );
  const pngBuffer = encodeRawPixelsToPng({ width, height, data: rgb, channels: 3 });

  const res = await analyzeAttachmentBuffer(
    {
      workspaceId: WS_LIVE,
      conversationId: "conv_live_invoice_1",
      attachmentId: "att_invoice_png_1",
      buffer: pngBuffer,
      originalName: "facture_korapay.png",
      declaredMime: "image/png",
      customerQuestion:
        "Pourquoi ma facture affiche 27 500 FCFA alors que le produit coûte 25 000 FCFA ?",
      confrontWithRag: true,
    },
    {
      ragDeps: { getDb: async () => db },
    }
  );

  console.log("\n=== EXEMPLE RÉEL LIVE VISION + RAG (IMAGE PNG FACTURE) ===");
  console.log("ModelsUsed   :", res.modelsUsed, "| LatencyMs:", res.latencyMs);
  console.log("DocumentType :", res.analysis.documentType, "| Readability:", res.analysis.readabilityOverall);
  console.log("Summary      :", res.analysis.summary);
  console.log("Fields       :", JSON.stringify(res.analysis.extractedFields, null, 2));
  console.log("RAG Status   :", res.rag.status, "| Confidence:", res.rag.confidence);
  console.log("RAG Context  :", res.recommendation.agentSuggestedContext || res.recommendation.draftAnswer);
  console.log("RequiresHuman:", res.recommendation.requiresHuman);
  console.log("==========================================================\n");

  assert.equal(res.file.mimeType, "image/png");
  assert.ok(res.modelsUsed.includes("@cf/meta/llama-3.2-11b-vision-instruct"));
  assert.equal(res.analysis.documentType, VISION_DOCUMENT_TYPES.INVOICE);
  const combinedVisionOutput = JSON.stringify(res.analysis);
  assert.match(combinedVisionOutput, /FAC-2026-041|27[\s.,]?500|25[\s.,]?000/i);
  assert.equal(res.rag.consulted, true);
  assert.ok(res.rag.sources.length >= 1, "RAG must cite Regles_Facturation_KoraPay.txt");
  assert.equal(res.rag.sources[0].title, "Regles_Facturation_KoraPay.txt");

  // Save analysis in isolated attachment_analyses & verify zero leakage to WS_OTHER
  await visionRepository.upsertAnalysisState(db, {
    workspaceId: WS_LIVE,
    conversationId: "conv_live_invoice_1",
    attachmentId: "att_invoice_png_1",
    status: VISION_ANALYSIS_STATUS.COMPLETED,
    checksum: res.file.checksum,
    result: res,
  });

  const otherWsAnalyses = await visionRepository.listByConversation(db, WS_OTHER, "conv_live_invoice_1");
  assert.equal(otherWsAnalyses.length, 0, "WS_OTHER ne doit jamais voir les analyses de WS_LIVE");
});

test("E2E-V2 [LIVE] PDF scanné (image embarquée sans couche texte) -> extraction page -> Cloudflare Vision réel + non-confirmation paiement", async () => {
  const { width, height, rgb } = renderTextToRgb(
    [
      "RECU DE PAIEMENT WAVE",
      "REFERENCE: WV-88412",
      "DATE: 15/04/2026",
      "MONTANT PAYE: 15000 FCFA",
      "STATUT: TRANSFERT ENVOYE",
    ],
    { width: 720, height: 260, scale: 3 }
  );
  const scannedPdf = makeScannedPdfWithRgbImage(width, height, rgb);

  const res = await analyzeAttachmentBuffer(
    {
      workspaceId: WS_LIVE,
      conversationId: "conv_live_scan_2",
      attachmentId: "att_scanned_receipt_2",
      buffer: scannedPdf,
      originalName: "recu_wave_scan.pdf",
      declaredMime: "application/pdf",
      customerQuestion: "Voici mon reçu Wave, pouvez-vous confirmer mon paiement ?",
      confrontWithRag: true,
    },
    {
      ragDeps: { getDb: async () => db },
    }
  );

  console.log("\n=== EXEMPLE RÉEL LIVE PDF SCANNÉ (REÇU WAVE) ===");
  console.log("Strategy     :", res.extractionStrategy, "| Pages:", res.analysis.pagesProcessed);
  console.log("DocumentType :", res.analysis.documentType);
  console.log("Summary      :", res.analysis.summary);
  console.log("PaymentNote  :", res.analysis.paymentVerificationNote);
  console.log("RequiresHuman:", res.recommendation.requiresHuman, "| RecStatus:", res.recommendation.status);
  console.log("================================================\n");

  assert.equal(res.file.mimeType, "application/pdf");
  assert.equal(res.extractionStrategy, "SCANNED_PDF");
  assert.equal(res.analysis.pagesProcessed, 1);
  assert.ok(res.modelsUsed.includes("@cf/meta/llama-3.2-11b-vision-instruct"));
  assert.ok(
    res.analysis.documentType === VISION_DOCUMENT_TYPES.RECEIPT ||
      res.analysis.documentType === VISION_DOCUMENT_TYPES.PAYMENT_PROOF,
    `Expected RECEIPT or PAYMENT_PROOF, got ${res.analysis.documentType}`
  );
  const combined = JSON.stringify(res.analysis);
  assert.match(combined, /WV-88412|15[\s.,]?000/i);
  // Critical safety invariant: payment screenshot/receipt MUST ALWAYS require human verification!
  assert.equal(res.analysis.requiresHuman, true);
  assert.equal(res.recommendation.requiresHuman, true);
  assert.equal(res.recommendation.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.equal(res.recommendation.draftAnswer, null);
  assert.ok(res.analysis.paymentVerificationNote);
});

test("E2E-V3 [LIVE] Aucune pièce jointe ajoutée automatiquement dans knowledge_sources et zéro message publié", async () => {
  const sourceCount = await db
    .collection(RAG_COLLECTIONS.SOURCES)
    .countDocuments({ workspaceId: WS_LIVE });
  assert.equal(
    sourceCount,
    1,
    "Seul le document métier initial doit exister dans knowledge_sources (jamais les pièces jointes clients)"
  );

  const finalMessageCount = await prisma.conversationMessage.count();
  assert.equal(
    finalMessageCount,
    initialMessageCount,
    "Aucun message client ne doit être publié automatiquement"
  );
});
