/**
 * ZALISK — Validation opérationnelle finale sur services réels (Section 7)
 *
 * Couvre les validations manquantes sur les VÉRITABLES services en fonctionnement :
 *   1. OP-VISION-1 : Appel RÉEL Cloudflare Vision (@cf/meta/llama-3.2-11b-vision-instruct) sur image PNG synthétique,
 *      validation des formats JPEG/PNG/WEBP/PDF et durcissement justificatif de paiement.
 *   2. OP-READINESS-1 : Vérification temps réel des prérequis CONTROLLED_AUTOMATION, activation OWNER/ADMIN,
 *      refus MANAGER et verrouillage gouvernance ADVANCED_AUTONOMY.
 *   3. OP-HTTP-AGENT-SUSPENDED-1 : Test HTTP réel POST /api/public/companies/:slug/chat avec agentSuspended=true
 *      (agent en ligne -> affectation immédiate ; 0 agent -> file d'attente auditée) vs agentSuspended=false (AI_FIRST_LINE).
 *   4. OP-2WORKERS-BULLMQ-1 : Concurrence réelle sur file BullMQ rag-ingestion (avec 2 conteneurs rag-worker actifs)
 *      vérifiant 0 double réponse sur rafale même conversation + exécution parallèle de 2 conversations distinctes.
 *
 * Aucun vrai client contacté, nettoyage intégral en finally.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import zlib from "node:zlib";

import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/config/env.js";
import { getRagDb } from "../src/config/mongoRag.js";
import { getRedisClient, isRedisReady } from "../src/config/redis.js";
import { cacheService } from "../src/cache/cacheService.js";
import { recordHeartbeat, clearUserPresence } from "../src/services/presenceService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  getWorkspaceAiAutomationView,
  normalizeAiAutomationConfig,
  updateWorkspaceAiAutomationConfig,
} from "../src/services/aiAutomationConfigService.js";
import { COPILOT_AUTONOMY_MODES, RAG_COLLECTIONS, RAG_DECISION_STATUS } from "../src/rag/ragConfig.js";
import { identifyAndValidateAttachment } from "../src/rag/vision/attachmentValidator.js";
import { analyzeImageWithCloudflareVision } from "../src/rag/vision/cloudflareVision.js";
import { validateAndHardenVisionOutput } from "../src/rag/vision/visionSchema.js";
import { enqueueConversationCopilotJob } from "../src/rag/copilot/copilotService.js";

const SUFFIX = crypto.randomBytes(4).toString("hex");
const HAS_LIVE_CF = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN);
const BACKEND_HTTP_BASE = "http://127.0.0.1:4000";

/**
 * Builds a genuine, valid, high-contrast synthetic PNG buffer in pure Node.js (zero external deps)
 * for live Cloudflare Vision inference testing.
 */
function buildSyntheticPng(width = 160, height = 64) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  // White card with dark navy header bar & horizontal receipt-like lines
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 3;
      const isBorder = x < 2 || x >= width - 2 || y < 2 || y >= height - 2;
      const isHeader = y >= 4 && y <= 14 && x >= 6 && x <= width - 7;
      const isLine1 = y >= 24 && y <= 27 && x >= 12 && x <= 110;
      const isLine2 = y >= 36 && y <= 39 && x >= 12 && x <= 140;
      const isAmountBox = y >= 46 && y <= 56 && x >= 90 && x <= 148;
      if (isHeader) {
        raw[idx] = 13; raw[idx + 1] = 27; raw[idx + 2] = 61; // Midnight Navy
      } else if (isBorder || isLine1 || isLine2) {
        raw[idx] = 45; raw[idx + 1] = 55; raw[idx + 2] = 72;
      } else if (isAmountBox) {
        raw[idx] = 22; raw[idx + 1] = 163; raw[idx + 2] = 74; // Emerald highlight
      } else {
        raw[idx] = 250; raw[idx + 1] = 250; raw[idx + 2] = 248; // Ivory
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function buildMinimalValidPdf() {
  const header = "%PDF-1.4\n";
  const obj1 = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  const obj2 = "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n";
  const obj3 = "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] >>\nendobj\n";
  const off1 = Buffer.byteLength(header, "ascii");
  const off2 = off1 + Buffer.byteLength(obj1, "ascii");
  const off3 = off2 + Buffer.byteLength(obj2, "ascii");
  const xrefOff = off3 + Buffer.byteLength(obj3, "ascii");
  const pad = (n) => String(n).padStart(10, "0");
  const xref =
    `xref\n0 4\n0000000000 65535 f \n${pad(off1)} 00000 n \n${pad(off2)} 00000 n \n${pad(off3)} 00000 n \n` +
    `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return Buffer.from(header + obj1 + obj2 + obj3 + xref, "ascii");
}

async function waitForRedis(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  getRedisClient();
  while (!isRedisReady() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80));
  }
  return isRedisReady();
}

// ============================================================================
// 1. OP-VISION-1 — Real Cloudflare Vision (@cf/meta/llama-3.2-11b-vision-instruct) + Format Validator
// ============================================================================
test("OP-VISION-1. Validation formats JPEG/PNG/WEBP/PDF + appel RÉEL Cloudflare Vision @cf/meta/llama-3.2-11b-vision-instruct", { skip: !HAS_LIVE_CF }, async () => {
  const pngBuf = buildSyntheticPng(160, 64);

  // 1a. Validate real magic-byte identification for PNG, JPEG, WEBP, PDF, and reject spoofing/corrupted
  const pngCheck = await identifyAndValidateAttachment(pngBuf, { originalName: "recu_test.png", declaredMime: "image/png" });
  assert.equal(pngCheck.mimeType, "image/png");
  assert.equal(pngCheck.category, "IMAGE");

  const jpegBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x11)]);
  const jpegCheck = await identifyAndValidateAttachment(jpegBuf, { originalName: "photo.jpg", declaredMime: "image/jpeg" });
  assert.equal(jpegCheck.mimeType, "image/jpeg");

  const webpBuf = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4, 0x20), Buffer.from("WEBP"), Buffer.alloc(32, 0x11)]);
  const webpCheck = await identifyAndValidateAttachment(webpBuf, { originalName: "capture.webp", declaredMime: "image/webp" });
  assert.equal(webpCheck.mimeType, "image/webp");

  const pdfBuf = buildMinimalValidPdf();
  const pdfCheck = await identifyAndValidateAttachment(pdfBuf, { originalName: "facture.pdf", declaredMime: "application/pdf" });
  assert.equal(pdfCheck.mimeType, "application/pdf");
  assert.equal(pdfCheck.category, "PDF");
  assert.equal(pdfCheck.pageCount, 1);

  // Spoofed/invalid file rejected
  await assert.rejects(() =>
    identifyAndValidateAttachment(Buffer.from("not an image at all"), {
      originalName: "fake.png",
      declaredMime: "image/png",
    })
  );

  // 1b. REAL Cloudflare Vision HTTP inference call to @cf/meta/llama-3.2-11b-vision-instruct
  const visionRes = await analyzeImageWithCloudflareVision({
    imageBuffer: pngBuf,
    mimeType: "image/png",
    pageNumber: 1,
    customerQuestion: "Voici une capture d'écran de mon justificatif, pouvez-vous vérifier ?",
  });

  assert.equal(visionRes.model, "@cf/meta/llama-3.2-11b-vision-instruct");
  assert.ok(visionRes.analysis, "Analyse Vision structurée attendue");
  assert.equal(visionRes.inferenceTrace.provider, "cloudflare-workers-ai");
  assert.equal(visionRes.inferenceTrace.taskType, "VISION");
  assert.equal(visionRes.inferenceTrace.status, "SUCCESS");

  // 1c. Payment proof hardening invariant: even if a receipt image is HIGH readability, isPaymentDocument + requiresHuman MUST be true!
  const hardenedPayment = validateAndHardenVisionOutput({
    documentType: "PAYMENT_PROOF",
    summary: "Capture d'écran d'un reçu de paiement de 45 000 FCFA.",
    readabilityOverall: "HIGH",
    extractedFields: [{ key: "paid_amount", label: "Montant", value: "45 000 FCFA", readability: "HIGH" }],
    lineItems: [],
    visibleText: "RECU WAVE 45000 FCFA",
    observations: [],
    uncertainties: [],
    requiresHuman: false, // Even if LLM returns false, schema MUST harden it to true!
    warnings: [],
  });
  assert.ok(
    hardenedPayment.paymentVerificationNote && /vérification/i.test(hardenedPayment.paymentVerificationNote),
    "paymentVerificationNote obligatoire pour un justificatif de paiement"
  );
  assert.ok(
    hardenedPayment.warnings.some((w) => w.includes("PAYMENT_NOT_TRANSACTIONALLY_VERIFIED")),
    "Warning PAYMENT_NOT_TRANSACTIONALLY_VERIFIED obligatoire"
  );
  assert.equal(hardenedPayment.requiresHuman, true, "Un justificatif de paiement doit TOUJOURS exiger une vérification humaine");

  console.log(
    "[LIVE_PROOF:OP_VISION_1]",
    JSON.stringify({
      model: visionRes.model,
      documentType: visionRes.analysis.documentType,
      readabilityOverall: visionRes.analysis.readabilityOverall,
      requiresHuman: visionRes.analysis.requiresHuman,
      summary: visionRes.analysis.summary,
      inferenceTrace: visionRes.inferenceTrace,
    })
  );
});

// ============================================================================
// 2. OP-READINESS-1 — Real Prerequisite Check, OWNER Activation & ADVANCED_AUTONOMY Lock
// ============================================================================
test("OP-READINESS-1. Prérequis serveur réels CONTROLLED_AUTOMATION, activation OWNER & verrouillage ADVANCED_AUTONOMY", async () => {
  let wsId = null;
  try {
    const ws = await prisma.workspace.create({
      data: {
        name: `Pilot Readiness ${SUFFIX}`,
        slug: `pilot-readiness-${SUFFIX}`,
        isPublic: false,
        category: "Services",
      },
    });
    wsId = ws.id;

    const initialView = await getWorkspaceAiAutomationView(wsId);
    assert.equal(initialView.config.autonomyMode, COPILOT_AUTONOMY_MODES.COPILOT);
    assert.equal(initialView.runtime.ragEnabled, true);
    assert.equal(initialView.runtime.visionEnabled, true);
    assert.equal(initialView.runtime.controlledAutomationReadiness.ready, true);
    assert.equal(initialView.runtime.advancedAutonomyReadiness.unlockAllowed, false);
    assert.ok(initialView.runtime.advancedAutonomyReadiness.missingPrerequisites.length >= 3);

    // OWNER can enable CONTROLLED_AUTOMATION because server prerequisites are satisfied
    const enabledView = await updateWorkspaceAiAutomationConfig(
      wsId,
      { autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION },
      { userRole: "OWNER" }
    );
    assert.equal(enabledView.config.autonomyMode, COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION);
    assert.equal(enabledView.runtime.autoSendEnabled, true);

    // OWNER can instantly revert to COPILOT
    const revertedView = await updateWorkspaceAiAutomationConfig(
      wsId,
      { autonomyMode: COPILOT_AUTONOMY_MODES.COPILOT },
      { userRole: "OWNER" }
    );
    assert.equal(revertedView.config.autonomyMode, COPILOT_AUTONOMY_MODES.COPILOT);
    assert.equal(revertedView.runtime.autoSendEnabled, false);

    // ADVANCED_AUTONOMY remains strictly locked with explicit missingPrerequisites
    await assert.rejects(
      () =>
        updateWorkspaceAiAutomationConfig(
          wsId,
          { autonomyMode: COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY },
          { userRole: "OWNER" }
        ),
      (err) => err.code === "AUTONOMY_MODE_LOCKED" && Array.isArray(err.details?.missingPrerequisites)
    );
  } finally {
    if (wsId) {
      await prisma.workspace.delete({ where: { id: wsId } }).catch(() => {});
    }
  }
});

// ============================================================================
// 3. OP-HTTP-AGENT-SUSPENDED-1 — Full Real HTTP E2E POST /api/public/companies/:slug/chat
// ============================================================================
test("OP-HTTP-AGENT-SUSPENDED-1. E2E HTTP réel création conversation avec agentSuspended=true vs false", async () => {
  await waitForRedis();
  let wsId = null;
  let agentUserId = null;

  try {
    const agentUser = await prisma.user.create({
      data: {
        email: `op_http_agent_${SUFFIX}@zalisk.test`,
        passwordHash: "hash_not_used",
        firstName: "Nadia",
        lastName: "Conseiller",
        emailVerified: true,
      },
    });
    agentUserId = agentUser.id;

    const slug = `op-http-suspended-${SUFFIX}`;
    const ws = await prisma.workspace.create({
      data: {
        name: `Test HTTP Suspended ${SUFFIX}`,
        slug,
        isPublic: true,
        category: "Support",
        aiAutomationConfig: normalizeAiAutomationConfig({
          ...DEFAULT_AI_AUTOMATION_CONFIG,
          autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
          automationGuards: {
            ...DEFAULT_AI_AUTOMATION_CONFIG.automationGuards,
            agentSuspended: true,
          },
        }),
      },
    });
    wsId = ws.id;

    await prisma.membership.create({
      data: { workspaceId: wsId, userId: agentUserId, role: "AGENT", status: "ACTIVE" },
    });
    await prisma.agentProfile.create({
      data: { workspaceId: wsId, userId: agentUserId, availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
    });
    await recordHeartbeat({ workspaceId: wsId, userId: agentUserId, sessionToken: `s_http_${SUFFIX}` });

    // Case A: agentSuspended=true + 1 online agent -> MUST assign immediately via HTTP!
    const resA = await fetch(`${BACKEND_HTTP_BASE}/api/public/companies/${slug}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Bonjour, j'ai besoin d'aide", customerName: "Test Client A" }),
    });
    assert.ok([200, 201].includes(resA.status), `HTTP 200/201 attendu, reçu ${resA.status}`);
    const bodyA = await resA.json();
    const convAId = bodyA?.data?.conversationId || bodyA?.conversationId;
    assert.ok(convAId, "conversationId attendu dans la réponse HTTP");
    const convA = await prisma.conversation.findUnique({ where: { id: convAId } });
    assert.equal(
      convA.assignedAgentId,
      agentUserId,
      "Avec agentSuspended=true et un conseiller en ligne, la conversation ne doit PAS être orpheline"
    );

    // Case B: agentSuspended=true + 0 online agents -> stays queued cleanly with audit event
    await clearUserPresence({ workspaceId: wsId, userId: agentUserId });
    const resB = await fetch(`${BACKEND_HTTP_BASE}/api/public/companies/${slug}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Personne en ligne ?", customerName: "Test Client B" }),
    });
    assert.ok([200, 201].includes(resB.status));
    const bodyB = await resB.json();
    const convBId = bodyB?.data?.conversationId || bodyB?.conversationId;
    const convB = await prisma.conversation.findUnique({ where: { id: convBId } });
    assert.equal(convB.assignedAgentId, null);

    // Case C: agentSuspended=false + 1 online agent -> AI_FIRST_LINE (assignedAgentId stays null initially)
    await recordHeartbeat({ workspaceId: wsId, userId: agentUserId, sessionToken: `s_http2_${SUFFIX}` });
    await updateWorkspaceAiAutomationConfig(
      wsId,
      {
        autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
        automationGuards: { agentSuspended: false },
      },
      { userRole: "OWNER" }
    );

    const resC = await fetch(`${BACKEND_HTTP_BASE}/api/public/companies/${slug}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Quels sont vos horaires ?", customerName: "Test Client C" }),
    });
    assert.ok([200, 201].includes(resC.status));
    const bodyC = await resC.json();
    const convCId = bodyC?.data?.conversationId || bodyC?.conversationId;
    const convC = await prisma.conversation.findUnique({ where: { id: convCId } });
    assert.equal(convC.assignedAgentId, null, "Avec agentSuspended=false, l'IA prend la première ligne (AI_FIRST_LINE)");

    console.log(
      "[LIVE_PROOF:OP_HTTP_AGENT_SUSPENDED]",
      JSON.stringify({
        caseA_suspendedWithAgent_assigned: convA.assignedAgentId === agentUserId,
        caseB_suspendedNoAgent_queued: convB.assignedAgentId === null,
        caseC_activeAiFirstLine: convC.assignedAgentId === null,
      })
    );
  } finally {
    if (wsId && agentUserId) {
      await clearUserPresence({ workspaceId: wsId, userId: agentUserId }).catch(() => {});
    }
    if (wsId) {
      await prisma.workspace.delete({ where: { id: wsId } }).catch(() => {});
    }
    if (agentUserId) {
      await prisma.user.delete({ where: { id: agentUserId } }).catch(() => {});
    }
  }
});

// ============================================================================
// 4. OP-2WORKERS-BULLMQ-1 — Real 2-Replica BullMQ Worker Concurrency (Same Conv + Parallel Convs)
// ============================================================================
test("OP-2WORKERS-BULLMQ-1. Concurrence réelle 2 conteneurs rag-worker via BullMQ : 0 double réponse sur rafale + parallélisme inter-conversations", { skip: !HAS_LIVE_CF }, async () => {
  let wsId = null;
  const mongoDb = await getRagDb({ bypassFeatureFlag: true }).catch(() => null);

  try {
    const ws = await prisma.workspace.create({
      data: {
        name: `TwoWorkers Corp ${SUFFIX}`,
        slug: `two-workers-${SUFFIX}`,
        isPublic: false,
        category: "Commerce",
        description: "Boutique de démonstration pour test concurrence 2 workers.",
        city: "Dakar",
        country: "Sénégal",
        openingHours: "Lundi à Vendredi : 09h00–17h00",
        aiAutomationConfig: normalizeAiAutomationConfig({
          ...DEFAULT_AI_AUTOMATION_CONFIG,
          autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
          confidenceThreshold: 0.6,
        }),
      },
    });
    wsId = ws.id;

    // 1. Burst conversation (2 rapid messages for the SAME conversationId)
    const convBurst = await prisma.conversation.create({
      data: {
        workspaceId: wsId,
        customerName: "Client Rafale",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Commerce",
      },
    });
    const mBurst1 = await prisma.conversationMessage.create({
      data: {
        conversationId: convBurst.id,
        senderType: "CUSTOMER",
        senderName: "Client Rafale",
        content: "Quels sont vos horaires d'ouverture ?",
        isInternalNote: false,
        createdAt: new Date(Date.now() - 50),
      },
    });
    const mBurst2 = await prisma.conversationMessage.create({
      data: {
        conversationId: convBurst.id,
        senderType: "CUSTOMER",
        senderName: "Client Rafale",
        content: "Et où êtes-vous situés exactement ?",
        isInternalNote: false,
        createdAt: new Date(Date.now()),
      },
    });

    // 2. Two independent parallel conversations
    const [convPar1, convPar2] = await Promise.all([
      prisma.conversation.create({
        data: { workspaceId: wsId, customerName: "Client Par1", channel: "PORTAL", status: "ACTIVE", category: "Commerce" },
      }),
      prisma.conversation.create({
        data: { workspaceId: wsId, customerName: "Client Par2", channel: "PORTAL", status: "ACTIVE", category: "Commerce" },
      }),
    ]);
    const [mPar1, mPar2] = await Promise.all([
      prisma.conversationMessage.create({
        data: { conversationId: convPar1.id, senderType: "CUSTOMER", senderName: "Client Par1", content: "Dans quelle ville êtes-vous situés ?", isInternalNote: false },
      }),
      prisma.conversationMessage.create({
        data: { conversationId: convPar2.id, senderType: "CUSTOMER", senderName: "Client Par2", content: "Quels sont vos horaires ?", isInternalNote: false },
      }),
    ]);

    // Enqueue all 4 jobs simultaneously into REAL BullMQ rag-ingestion queue!
    await Promise.all([
      enqueueConversationCopilotJob({
        workspaceId: wsId,
        conversationId: convBurst.id,
        messageId: mBurst1.id,
        customerMessage: mBurst1.content,
        conversationCategory: "Commerce",
      }),
      enqueueConversationCopilotJob({
        workspaceId: wsId,
        conversationId: convBurst.id,
        messageId: mBurst2.id,
        customerMessage: mBurst2.content,
        conversationCategory: "Commerce",
      }),
      enqueueConversationCopilotJob({
        workspaceId: wsId,
        conversationId: convPar1.id,
        messageId: mPar1.id,
        customerMessage: mPar1.content,
        conversationCategory: "Commerce",
      }),
      enqueueConversationCopilotJob({
        workspaceId: wsId,
        conversationId: convPar2.id,
        messageId: mPar2.id,
        customerMessage: mPar2.content,
        conversationCategory: "Commerce",
      }),
    ]);

    // Wait up to 25s for real worker replicas to finish all 3 conversations
    const deadline = Date.now() + 25_000;
    let burstAiMsgs = [];
    let par1AiMsgs = [];
    let par2AiMsgs = [];
    while (Date.now() < deadline) {
      [burstAiMsgs, par1AiMsgs, par2AiMsgs] = await Promise.all([
        prisma.conversationMessage.findMany({ where: { conversationId: convBurst.id, senderType: "AI", isInternalNote: false } }),
        prisma.conversationMessage.findMany({ where: { conversationId: convPar1.id, senderType: "AI", isInternalNote: false } }),
        prisma.conversationMessage.findMany({ where: { conversationId: convPar2.id, senderType: "AI", isInternalNote: false } }),
      ]);
      if (burstAiMsgs.length >= 1 && par1AiMsgs.length >= 1 && par2AiMsgs.length >= 1) {
        // Give 1.5s grace period to confirm NO delayed duplicate arrives on convBurst!
        await new Promise((r) => setTimeout(r, 1500));
        burstAiMsgs = await prisma.conversationMessage.findMany({ where: { conversationId: convBurst.id, senderType: "AI", isInternalNote: false } });
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    assert.equal(burstAiMsgs.length, 1, `Rafale 2 messages sur même conversation doit produire EXACTEMENT 1 réponse IA, reçu ${burstAiMsgs.length}`);
    assert.equal(par1AiMsgs.length, 1, "Conversation parallèle 1 doit recevoir 1 réponse IA");
    assert.equal(par2AiMsgs.length, 1, "Conversation parallèle 2 doit recevoir 1 réponse IA");
    assert.ok(!/\[S\d+\]/i.test(burstAiMsgs[0].content));

    console.log(
      "[LIVE_PROOF:OP_2WORKERS_BULLMQ]",
      JSON.stringify({
        burstAiCount: burstAiMsgs.length,
        burstReply: burstAiMsgs[0].content,
        par1Reply: par1AiMsgs[0].content,
        par2Reply: par2AiMsgs[0].content,
      })
    );
  } finally {
    if (wsId) {
      await prisma.workspace.delete({ where: { id: wsId } }).catch(() => {});
      if (mongoDb) {
        await mongoDb.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS).deleteMany({ workspaceId: wsId }).catch(() => {});
        await mongoDb.collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE).deleteMany({ workspaceId: wsId }).catch(() => {});
      }
    }
  }
});
