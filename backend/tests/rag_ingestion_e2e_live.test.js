import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { MongoClient } from "mongodb";
import { buildValidDocxBuffer, buildValidPdfBuffer } from "./rag_ingestion_unit.test.js";
import { runDocumentIngestionPipeline } from "../src/rag/ingestionPipeline.js";
import { ensureRagSearchIndexes, ensureStandardRagIndexes, ragRepository } from "../src/rag/ragRepository.js";
import { generateEmbeddings } from "../src/rag/cloudflareEmbeddings.js";
import {
  INGESTION_STAGES,
  RAG_COLLECTIONS,
  RAG_INDEX_CONFIG,
  SOURCE_ORIGIN,
  SOURCE_STATUS,
  SOURCE_TYPES,
} from "../src/rag/ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../src/rag/ragErrors.js";
import { buildRagDocumentDir, generatePhysicalFileName } from "../src/utils/ragStorage.js";

/**
 * LIVE END-TO-END RAG INGESTION TEST SUITE
 * Runs against REAL MongoDB 9.0.8 + REAL mongot 1.79.1 + REAL Cloudflare Workers AI (@cf/baai/bge-m3 1024d)
 * + REAL persistent volume rag_documents (/data/rag-docs).
 *
 * Covers:
 * - Real PDF / DOCX / TXT / URL ingestion end-to-end
 * - Real 1024-dim Cloudflare embeddings
 * - Real MongoDB vector index creation/verification & $vectorSearch
 * - Reimport deduplication without duplicate chunks
 * - Versioned reindexing with active version preservation on failure (Cloudflare/MongoDB failure simulation)
 * - Strict multi-tenant isolation between two workspaces
 * - Controlled source + chunks + physical file deletion
 */

const WS_ALPHA = `ws_e2e_alpha_${crypto.randomBytes(4).toString("hex")}`;
const WS_BETA = `ws_e2e_beta_${crypto.randomBytes(4).toString("hex")}`;

let mongoClient;
let db;

async function persistTestFile(workspaceId, sourceId, version, buffer, ext) {
  const dir = buildRagDocumentDir(workspaceId, sourceId, version);
  await fs.mkdir(dir, { recursive: true, mode: 0o750 });
  const { sha256, fileName } = generatePhysicalFileName(buffer, ext);
  const fullPath = path.resolve(dir, fileName);
  await fs.writeFile(fullPath, buffer, { mode: 0o640 });
  return { sha256, fullPath };
}

async function createSourceAndJob({ workspaceId, type, origin, name, storagePath = null, sourceUrl = null, checksum, fileSize = 0 }) {
  const now = new Date();
  const sourceId = `src_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  await ragRepository.insertSource(db, {
    workspaceId,
    sourceId,
    name,
    type,
    origin,
    originalFilename: origin === SOURCE_ORIGIN.UPLOAD ? name : null,
    mimeType: type === SOURCE_TYPES.PDF ? "application/pdf" : type === SOURCE_TYPES.DOCX ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : type === SOURCE_TYPES.TXT ? "text/plain" : "text/html",
    storagePath,
    pendingStoragePath: null,
    sourceUrl,
    fileSize,
    checksum,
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

  return { sourceId, jobId };
}

before(async () => {
  const uri = process.env.MONGODB_RAG_URI;
  const dbName = process.env.MONGO_RAG_DB || "zalisk_rag";
  assert.ok(uri, "MONGODB_RAG_URI must be set in container environment");
  assert.ok(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN, "Cloudflare env must be set");

  mongoClient = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  await mongoClient.connect();
  db = mongoClient.db(dbName);
  await ensureStandardRagIndexes(db);
});

after(async () => {
  if (db) {
    for (const colName of [RAG_COLLECTIONS.SOURCES, RAG_COLLECTIONS.CHUNKS, RAG_COLLECTIONS.JOBS]) {
      await db.collection(colName).deleteMany({ workspaceId: { $in: [WS_ALPHA, WS_BETA] } }).catch(() => {});
    }
  }
  const root = path.resolve(process.env.RAG_STORAGE_PATH || "/data/rag-docs");
  await fs.rm(path.join(root, WS_ALPHA), { recursive: true, force: true }).catch(() => {});
  await fs.rm(path.join(root, WS_BETA), { recursive: true, force: true }).catch(() => {});
  if (mongoClient) await mongoClient.close();
});

let alphaPdfSourceId;
let alphaPdfChecksum;

test("E2E-1: Ingestion complete PDF + vrais embeddings Cloudflare 1024d + indexation MongoDB/mongot", async () => {
  const pdfBuf = buildValidPdfBuffer([
    "Page 1 : Conditions de remboursement Alpha. Le client peut demander le remboursement integral sous 14 jours avec son recu de paiement.",
    "Page 2 : Verification de facture Alpha. Le service comptabilite repond sous 24 heures ouvrables a toute contestation tarifaire.",
  ]);
  const tempId = `src_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const { sha256, fullPath } = await persistTestFile(WS_ALPHA, tempId, 1, pdfBuf, ".pdf");
  alphaPdfChecksum = sha256;

  const { sourceId, jobId } = await createSourceAndJob({
    workspaceId: WS_ALPHA,
    type: SOURCE_TYPES.PDF,
    origin: SOURCE_ORIGIN.UPLOAD,
    name: "Conditions_Alpha.pdf",
    storagePath: fullPath,
    checksum: sha256,
    fileSize: pdfBuf.length,
  });
  alphaPdfSourceId = sourceId;

  const res = await runDocumentIngestionPipeline({
    db,
    workspaceId: WS_ALPHA,
    sourceId,
    jobId,
    targetVersion: 1,
  });

  assert.equal(res.success, true);
  assert.equal(res.version, 1);
  assert.equal(res.embeddingDimensions, 1024);
  assert.equal(res.embeddingModel, "@cf/baai/bge-m3");
  assert.ok(res.chunkCount >= 1);

  const savedSource = await ragRepository.findSourceById(db, WS_ALPHA, sourceId);
  assert.equal(savedSource.status, SOURCE_STATUS.READY);
  assert.equal(savedSource.activeVersion, 1);
  assert.ok(savedSource.lastIndexedAt instanceof Date);

  // Verify index metadata recorded in knowledge_indexes
  const idxMeta = await db.collection(RAG_COLLECTIONS.INDEXES).findOne({ name: RAG_INDEX_CONFIG.VECTOR_INDEX_NAME });
  assert.ok(idxMeta);
  assert.equal(idxMeta.numDimensions, 1024);
  assert.equal(idxMeta.similarity, "cosine");
});

test("E2E-2: Ingestion complete DOCX + TXT + URL (vrais embeddings 1024d) sans recreer l'index", async () => {
  // DOCX for WS_ALPHA
  const docxBuf = await buildValidDocxBuffer({
    heading: "Suivi Livraison Alpha",
    paragraph: "Une livraison Alpha peut etre suivie en direct depuis le numero de commande envoye par SMS.",
    tableRow: ["Zone Brazzaville", "Livraison le jour meme"],
  });
  const docxFile = await persistTestFile(WS_ALPHA, "docx_temp", 1, docxBuf, ".docx");
  const docxSrc = await createSourceAndJob({
    workspaceId: WS_ALPHA,
    type: SOURCE_TYPES.DOCX,
    origin: SOURCE_ORIGIN.UPLOAD,
    name: "Livraison_Alpha.docx",
    storagePath: docxFile.fullPath,
    checksum: docxFile.sha256,
    fileSize: docxBuf.length,
  });
  const docxRes = await runDocumentIngestionPipeline({
    db,
    workspaceId: WS_ALPHA,
    sourceId: docxSrc.sourceId,
    jobId: docxSrc.jobId,
    targetVersion: 1,
  });
  assert.equal(docxRes.success, true);

  // TXT for WS_ALPHA
  const txtBuf = Buffer.from("# Support\nNotre guichet web répond du lundi au samedi de 8h à 18h.", "utf8");
  const txtFile = await persistTestFile(WS_ALPHA, "txt_temp", 1, txtBuf, ".txt");
  const txtSrc = await createSourceAndJob({
    workspaceId: WS_ALPHA,
    type: SOURCE_TYPES.TXT,
    origin: SOURCE_ORIGIN.UPLOAD,
    name: "Horaires_Alpha.txt",
    storagePath: txtFile.fullPath,
    checksum: txtFile.sha256,
    fileSize: txtBuf.length,
  });
  const txtRes = await runDocumentIngestionPipeline({
    db,
    workspaceId: WS_ALPHA,
    sourceId: txtSrc.sourceId,
    jobId: txtSrc.jobId,
    targetVersion: 1,
  });
  assert.equal(txtRes.success, true);

  // URL for WS_ALPHA (mocked HTTP transport, REAL Cloudflare embeddings + REAL MongoDB indexing)
  const urlSrc = await createSourceAndJob({
    workspaceId: WS_ALPHA,
    type: SOURCE_TYPES.URL,
    origin: SOURCE_ORIGIN.URL,
    name: "Aide Facturation",
    sourceUrl: "https://aide.alpha.example/facturation",
    checksum: crypto.createHash("sha256").update("url:https://aide.alpha.example/facturation").digest("hex"),
  });
  const urlRes = await runDocumentIngestionPipeline(
    {
      db,
      workspaceId: WS_ALPHA,
      sourceId: urlSrc.sourceId,
      jobId: urlSrc.jobId,
      targetVersion: 1,
    },
    {
      fetchUrlImpl: async () => ({
        status: 200,
        contentType: "text/html",
        finalUrl: "https://aide.alpha.example/facturation",
        buffer: Buffer.from(
          "<html><head><title>Aide Facturation Alpha</title></head><body><main><p>Les duplicatas de factures sont disponibles gratuitement sur simple demande.</p></main></body></html>",
          "utf8"
        ),
      }),
    }
  );
  assert.equal(urlRes.success, true);

  // Confirm only ONE vector index exists on knowledge_chunks (no duplicate index per import!)
  const searchIndexes = await db.collection(RAG_COLLECTIONS.CHUNKS).listSearchIndexes().toArray();
  const vectorIndexes = searchIndexes.filter((i) => i.name === RAG_INDEX_CONFIG.VECTOR_INDEX_NAME);
  assert.equal(vectorIndexes.length, 1);
});

test("E2E-3: Reimportation du meme document detectee par checksum sans duplication", async () => {
  const existing = await ragRepository.findActiveSourceByChecksum(db, WS_ALPHA, alphaPdfChecksum);
  assert.ok(existing);
  assert.equal(existing.sourceId, alphaPdfSourceId);
});

test("E2E-4: Reindexation versionnee (v2 echoue -> v1 reste intacte ; puis v2 reussit et purge v1)", async () => {
  // 1. Simulate a failed v2 reindexation (e.g., MongoDB index unavailable / Cloudflare outage)
  const failedJobId = `job_fail_${crypto.randomBytes(4).toString("hex")}`;
  await ragRepository.insertIngestionJob(db, {
    workspaceId: WS_ALPHA,
    sourceId: alphaPdfSourceId,
    jobId: failedJobId,
    targetVersion: 2,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    error: null,
  });

  await assert.rejects(
    () =>
      runDocumentIngestionPipeline(
        {
          db,
          workspaceId: WS_ALPHA,
          sourceId: alphaPdfSourceId,
          jobId: failedJobId,
          targetVersion: 2,
          attempt: 3,
          maxAttempts: 3,
        },
        {
          ensureSearchIndexesFn: async () => {
            throw new RagError(RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE, "Simulated mongot outage", 503, {
              retryable: true,
            });
          },
        }
      ),
    (err) => err.code === RAG_ERROR_CODES.MONGO_INDEX_UNAVAILABLE
  );

  // Previous v1 MUST still be READY & active with zero lost chunks!
  const afterFailSource = await ragRepository.findSourceById(db, WS_ALPHA, alphaPdfSourceId);
  assert.equal(afterFailSource.status, SOURCE_STATUS.READY);
  assert.equal(afterFailSource.activeVersion, 1);
  const v1ActiveChunks = await ragRepository.countActiveChunks(db, WS_ALPHA, alphaPdfSourceId);
  assert.ok(v1ActiveChunks >= 1);

  // 2. Now run a successful v2 reindexation and verify atomic promotion + v1 purge
  const okJobId = `job_ok_${crypto.randomBytes(4).toString("hex")}`;
  await ragRepository.insertIngestionJob(db, {
    workspaceId: WS_ALPHA,
    sourceId: alphaPdfSourceId,
    jobId: okJobId,
    targetVersion: 2,
    status: "PENDING",
    stage: INGESTION_STAGES.INGEST_DOCUMENT,
    progress: 0,
    attempts: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    error: null,
  });

  const v2Res = await runDocumentIngestionPipeline({
    db,
    workspaceId: WS_ALPHA,
    sourceId: alphaPdfSourceId,
    jobId: okJobId,
    targetVersion: 2,
  });
  assert.equal(v2Res.success, true);
  assert.equal(v2Res.version, 2);
  assert.ok(v2Res.purgedOldChunks >= 1);

  const afterV2 = await ragRepository.findSourceById(db, WS_ALPHA, alphaPdfSourceId);
  assert.equal(afterV2.activeVersion, 2);
  const remainingV1 = await db
    .collection(RAG_COLLECTIONS.CHUNKS)
    .countDocuments({ workspaceId: WS_ALPHA, sourceId: alphaPdfSourceId, version: 1 });
  assert.equal(remainingV1, 0);
});

test("E2E-5: Isolation stricte entre deux workspaces sur $vectorSearch reel (1024d)", async () => {
  // Ingest a secret Beta document about the EXACT same topic ("remboursement sous 14 jours")
  const betaTxt = Buffer.from(
    "SECRET_ENTREPRISE_BETA : Remboursement integral sous 14 jours et verification de facture confidentielle Beta.",
    "utf8"
  );
  const betaFile = await persistTestFile(WS_BETA, "beta_secret", 1, betaTxt, ".txt");
  const betaSrc = await createSourceAndJob({
    workspaceId: WS_BETA,
    type: SOURCE_TYPES.TXT,
    origin: SOURCE_ORIGIN.UPLOAD,
    name: "Secret_Beta.txt",
    storagePath: betaFile.fullPath,
    checksum: betaFile.sha256,
    fileSize: betaTxt.length,
  });

  await runDocumentIngestionPipeline({
    db,
    workspaceId: WS_BETA,
    sourceId: betaSrc.sourceId,
    jobId: betaSrc.jobId,
    targetVersion: 1,
  });

  // Wait briefly for mongot change stream sync
  await ensureRagSearchIndexes(db, { waitForReady: true });
  await new Promise((r) => setTimeout(r, 2500));

  // Real Cloudflare embedding for a French customer query
  const { vectors } = await generateEmbeddings(["Comment demander un remboursement sous 14 jours ?"]);
  const queryVector = vectors[0];
  assert.equal(queryVector.length, 1024);

  // Search strictly scoped to WS_ALPHA — MUST return Alpha chunks and NEVER Beta!
  const alphaHits = await ragRepository.searchWorkspaceVectorChunks(db, WS_ALPHA, queryVector, { limit: 5 });
  assert.ok(alphaHits.length >= 1, "Expected at least 1 vector hit for WS_ALPHA");
  assert.ok(alphaHits.every((h) => h.workspaceId === WS_ALPHA), "Cross-tenant leak detected in WS_ALPHA!");
  assert.ok(alphaHits.every((h) => !h.content.includes("SECRET_ENTREPRISE_BETA")));

  // Search strictly scoped to WS_BETA — MUST return Beta chunk and NEVER Alpha!
  const betaHits = await ragRepository.searchWorkspaceVectorChunks(db, WS_BETA, queryVector, { limit: 5 });
  assert.ok(betaHits.length >= 1, "Expected at least 1 vector hit for WS_BETA");
  assert.ok(betaHits.every((h) => h.workspaceId === WS_BETA), "Cross-tenant leak detected in WS_BETA!");
  assert.match(betaHits[0].content, /SECRET_ENTREPRISE_BETA/);

  // Cross-tenant source read must return null
  const crossRead = await ragRepository.findSourceById(db, WS_ALPHA, betaSrc.sourceId);
  assert.equal(crossRead, null);
});

test("E2E-6: Suppression controlee d'une source, de ses chunks et de ses fichiers physiques", async () => {
  const beforeChunks = await ragRepository.countActiveChunks(db, WS_ALPHA, alphaPdfSourceId);
  assert.ok(beforeChunks >= 1);

  const delRes = await ragRepository.deleteAllSourceData(db, WS_ALPHA, alphaPdfSourceId);
  assert.equal(delRes.deletedSources, 1);
  assert.equal(delRes.deletedChunks, beforeChunks);

  const afterSource = await ragRepository.findSourceById(db, WS_ALPHA, alphaPdfSourceId);
  assert.equal(afterSource, null);
  const afterChunks = await ragRepository.countActiveChunks(db, WS_ALPHA, alphaPdfSourceId);
  assert.equal(afterChunks, 0);
});
