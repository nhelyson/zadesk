/**
 * ZALISK — Tests d'intégration RÉELS sur services vivants (Section 11)
 *
 * Utilise les VÉRITABLES services de l'environnement de développement contrôlé :
 *   - PostgreSQL réel (Prisma) : workspaces/utilisateurs/conversations synthétiques nettoyés en finally
 *   - Redis réel (cacheService) : verrous distribués atomiques SET PX NX + Lua releaseLock + presenceService
 *   - MongoDB + mongot réels : chunks vectoriels @cf/baai/bge-m3 + recherche hybride + isolation multi-tenant
 *   - Cloudflare Workers AI réel : @cf/baai/bge-m3 (embeddings) + @cf/meta/llama-3.3-70b-instruct-fp8-fast (génération)
 *
 * Aucun vrai client contacté, aucune donnée d'entreprise réelle modifiée.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import { prisma } from "../src/lib/prisma.js";
import { env } from "../src/config/env.js";
import { getRagDb } from "../src/config/mongoRag.js";
import { getRedisClient, isRedisReady } from "../src/config/redis.js";
import { cacheService } from "../src/cache/cacheService.js";
import { recordHeartbeat, clearUserPresence } from "../src/services/presenceService.js";
import { assignConversation } from "../src/services/assignmentEngine.js";
import { getCompanyBusinessContext } from "../src/services/companyContextService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  normalizeAiAutomationConfig,
} from "../src/services/aiAutomationConfigService.js";
import { COPILOT_AUTONOMY_MODES, RAG_COLLECTIONS, RAG_DECISION_STATUS, SOURCE_STATUS } from "../src/rag/ragConfig.js";
import { generateEmbeddings } from "../src/rag/cloudflareEmbeddings.js";
import { ensureRagSearchIndexes } from "../src/rag/ragRepository.js";
import { runConversationCopilotAnalysis } from "../src/rag/copilot/copilotService.js";
import { executeControlledAutomation } from "../src/rag/copilot/autoExecutionService.js";

const SUFFIX = crypto.randomBytes(4).toString("hex");
const HAS_LIVE_CF = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN);

async function waitForRedisReady(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  getRedisClient();
  while (!isRedisReady() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80));
  }
  return isRedisReady();
}

// ============================================================================
// 1. REAL REDIS — Distributed Locking, Lua Ownership, TTL Crash Recovery, Parallel Conversations
// ============================================================================
test("REAL-REDIS-1. Verrou distribué atomique : sérialisation intra-conversation, parallélisme inter-conversations, Lua ownership & reprise après crash", async () => {
  const ready = await waitForRedisReady();
  assert.equal(ready, true, "Redis réel doit être connecté");

  const lockA = `zalisk:test:lock:${SUFFIX}:convA`;
  const lockB = `zalisk:test:lock:${SUFFIX}:convB`;
  const lockCrash = `zalisk:test:lock:${SUFFIX}:crash`;

  try {
    // 1a. Ownership check: wrong token CANNOT release active lock
    const token1 = await cacheService.acquireLock(lockA, 5000);
    assert.ok(token1, "acquireLock doit retourner un jeton unique");
    const secondAttempt = await cacheService.acquireLock(lockA, 5000);
    assert.equal(secondAttempt, null, "Un 2e worker ne doit pas acquérir un verrou déjà détenu");
    const wrongRelease = await cacheService.releaseLock(lockA, "forged-token-other-worker");
    assert.equal(wrongRelease, false, "Le script Lua doit refuser de libérer le verrou d'un autre worker");
    const goodRelease = await cacheService.releaseLock(lockA, token1);
    assert.equal(goodRelease, true, "Le propriétaire légitime doit libérer son verrou");

    // 1b. Same conversation serialized strictly; different conversations run in parallel!
    const timeline = [];
    const t0 = Date.now();
    await Promise.all([
      cacheService.withDistributedLock(lockA, { ttlMs: 5000, waitTimeoutMs: 4000, pollIntervalMs: 30 }, async () => {
        timeline.push("A1_start");
        await new Promise((r) => setTimeout(r, 90));
        timeline.push("A1_end");
      }),
      cacheService.withDistributedLock(lockA, { ttlMs: 5000, waitTimeoutMs: 4000, pollIntervalMs: 30 }, async () => {
        timeline.push("A2_start");
        await new Promise((r) => setTimeout(r, 40));
        timeline.push("A2_end");
      }),
      cacheService.withDistributedLock(lockB, { ttlMs: 5000, waitTimeoutMs: 4000, pollIntervalMs: 30 }, async () => {
        timeline.push("B1_start");
        await new Promise((r) => setTimeout(r, 70));
        timeline.push("B1_end");
      }),
    ]);
    const elapsed = Date.now() - t0;

    // A1 and A2 must NEVER overlap
    assert.ok(timeline.indexOf("A1_end") < timeline.indexOf("A2_start"), `A1/A2 doivent être sérialisés: ${timeline.join(",")}`);
    // B1 must start BEFORE A2 ends (ran concurrently with A1!)
    assert.ok(timeline.indexOf("B1_start") < timeline.indexOf("A1_end"), `B1 doit tourner en parallèle de A1: ${timeline.join(",")}`);
    assert.ok(elapsed < 1000, `Exécution trop lente (${elapsed}ms)`);

    // 1c. Crash recovery: expired lock auto-releases on TTL (1000ms min in acquireLock)
    const crashedTok = await cacheService.acquireLock(lockCrash, 1000);
    assert.ok(crashedTok);
    assert.equal(await cacheService.acquireLock(lockCrash, 2000), null);
    await new Promise((r) => setTimeout(r, 1150));
    const recoveredTok = await cacheService.acquireLock(lockCrash, 2000);
    assert.ok(recoveredTok, "Après expiration TTL du worker planté, un autre worker doit pouvoir reprendre");
    await cacheService.releaseLock(lockCrash, recoveredTok);
  } finally {
    await cacheService.del(lockA).catch(() => {});
    await cacheService.del(lockB).catch(() => {});
    await cacheService.del(lockCrash).catch(() => {});
  }
});

// ============================================================================
// 2. REAL POSTGRESQL + REAL REDIS — targetRole Escalation, agentSuspended, DB Idempotency, Human Takeover
// ============================================================================
test("REAL-PG-1. Escalade targetRole (MANAGER/ADMIN sans rétrogradation AGENT), agentSuspended, idempotence PostgreSQL après crash & reprise humaine", async () => {
  await waitForRedisReady();

  const createdUserIds = [];
  let workspaceId = null;

  try {
    // Create 3 real users (AGENT, MANAGER, ADMIN) + synthetic Workspace in real PostgreSQL
    const [agentUser, managerUser, adminUser] = await Promise.all([
      prisma.user.create({
        data: {
          email: `int_agent_${SUFFIX}@zalisk.test`,
          passwordHash: "hash_not_used",
          firstName: "Amina",
          lastName: "Agent",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `int_mgr_${SUFFIX}@zalisk.test`,
          passwordHash: "hash_not_used",
          firstName: "Moussa",
          lastName: "Manager",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `int_adm_${SUFFIX}@zalisk.test`,
          passwordHash: "hash_not_used",
          firstName: "Fatou",
          lastName: "Admin",
          emailVerified: true,
        },
      }),
    ]);
    createdUserIds.push(agentUser.id, managerUser.id, adminUser.id);

    const ws = await prisma.workspace.create({
      data: {
        name: `TestRealInt ${SUFFIX}`,
        slug: `test-real-int-${SUFFIX}`,
        category: "Logistique",
        description: "Entreprise de test isolée pour validation intégration.",
        city: "Dakar",
        country: "Sénégal",
        openingHours: "Lundi à Vendredi : 08h00–18h00",
        aiAutomationConfig: normalizeAiAutomationConfig({
          ...DEFAULT_AI_AUTOMATION_CONFIG,
          autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
        }),
      },
    });
    workspaceId = ws.id;

    // Create active Memberships & AgentProfiles for all 3 roles
    await prisma.membership.createMany({
      data: [
        { workspaceId, userId: agentUser.id, role: "AGENT", status: "ACTIVE" },
        { workspaceId, userId: managerUser.id, role: "MANAGER", status: "ACTIVE" },
        { workspaceId, userId: adminUser.id, role: "ADMIN", status: "ACTIVE" },
      ],
    });
    await prisma.agentProfile.createMany({
      data: [
        { workspaceId, userId: agentUser.id, availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
        { workspaceId, userId: managerUser.id, availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
        { workspaceId, userId: adminUser.id, availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
      ],
    });

    // Bring AGENT + MANAGER + ADMIN online in real Redis presence
    await recordHeartbeat({ workspaceId, userId: agentUser.id, sessionToken: `s_ag_${SUFFIX}` });
    await recordHeartbeat({ workspaceId, userId: managerUser.id, sessionToken: `s_mg_${SUFFIX}` });
    await recordHeartbeat({ workspaceId, userId: adminUser.id, sessionToken: `s_ad_${SUFFIX}` });

    // 2a. targetRole = ADMIN -> MUST assign to adminUser (NOT agentUser or managerUser!)
    const convAdmin = await prisma.conversation.create({
      data: {
        workspaceId,
        customerName: "Client Contradiction",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Logistique",
      },
    });
    const adminAssign = await assignConversation({
      conversationId: convAdmin.id,
      workspaceId,
      category: "Logistique",
      reason: "AI_HANDOFF_AUTO",
      targetRole: "ADMIN",
    });
    assert.equal(adminAssign.assigned, true);
    assert.equal(adminAssign.agentId, adminUser.id, "targetRole=ADMIN doit affecter un ADMIN/OWNER, jamais un AGENT");

    // 2b. Take ADMIN offline -> targetRole = ADMIN MUST stay unassigned (NEVER downgrade silently to AGENT or MANAGER!)
    await clearUserPresence({ workspaceId, userId: adminUser.id });
    const convAdminNoOne = await prisma.conversation.create({
      data: {
        workspaceId,
        customerName: "Client Sans Admin",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Logistique",
      },
    });
    const adminMissingAssign = await assignConversation({
      conversationId: convAdminNoOne.id,
      workspaceId,
      category: "Logistique",
      reason: "AI_HANDOFF_AUTO",
      targetRole: "ADMIN",
    });
    assert.equal(adminMissingAssign.assigned, false);
    assert.equal(adminMissingAssign.agentId, null);
    assert.equal(adminMissingAssign.reason, "NO_ELIGIBLE_ADMIN_AVAILABLE");

    // 2c. targetRole = MANAGER via executeControlledAutomation on payment proof -> MUST assign to managerUser!
    const convPay = await prisma.conversation.create({
      data: {
        workspaceId,
        customerName: "Client Paiement",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Logistique",
      },
    });
    const payCustomerMsg = await prisma.conversationMessage.create({
      data: {
        conversationId: convPay.id,
        senderType: "CUSTOMER",
        senderName: "Client Paiement",
        content: "Voici mon reçu de virement de 45 000 FCFA",
        isInternalNote: false,
      },
    });

    const autoHandoffRes = await executeControlledAutomation(
      {
        workspaceId,
        conversationId: convPay.id,
        messageId: payCustomerMsg.id,
        customerMessage: payCustomerMsg.content,
        insight: {
          insightId: `cop_pay_${SUFFIX}`,
          decision: {
            status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
            requiresHuman: true,
            reasonCode: "PAYMENT_PROOF_REQUIRES_HUMAN",
            reason: "Justificatif de paiement à vérifier",
            escalation: { triggered: true, ruleKey: "paymentProof", targetRole: "MANAGER" },
          },
          proposal: { kind: "HOLDING_DRAFT", currentText: null },
          visionAttachments: [{ isPaymentDocument: true, requiresHuman: true, fileName: "recu.jpg", documentType: "PAYMENT_PROOF", summary: "Reçu" }],
        },
        wsAiConfig: normalizeAiAutomationConfig({
          ...DEFAULT_AI_AUTOMATION_CONFIG,
          autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
        }),
      },
      {
        skipMongoUpdate: true,
        generateHandoffSummaryFn: async () => "• Motif : Vérification reçu\n• Action : Contrôler paiement",
        publishPublicChatEventFn: async () => {},
        publishPulseEventFn: async () => {},
        createAndDispatchNotificationFn: async () => {},
      }
    );
    assert.equal(autoHandoffRes.executed, true);
    assert.equal(autoHandoffRes.action, "AUTO_HANDOFF_TO_HUMAN");
    assert.equal(
      autoHandoffRes.proposedAgentId,
      managerUser.id,
      "Preuve de paiement doit être proposée au MANAGER (agent pressenti), jamais à l'AGENT"
    );
    assert.equal(
      autoHandoffRes.assignedAgentId,
      null,
      "L'affectation effective n'a lieu qu'après acceptation (distinction pressenti vs affecté)"
    );

    // 2d. PostgreSQL-backed idempotency after simulated crash/Redis wipe!
    const convIdem = await prisma.conversation.create({
      data: {
        workspaceId,
        customerName: "Client Idempotence",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Logistique",
      },
    });
    const custMsgIdem = await prisma.conversationMessage.create({
      data: {
        conversationId: convIdem.id,
        senderType: "CUSTOMER",
        senderName: "Client Idempotence",
        content: "Quels sont vos horaires ?",
        isInternalNote: false,
      },
    });
    const validInsight = {
      insightId: `cop_idem_${SUFFIX}`,
      decision: { status: RAG_DECISION_STATUS.ANSWERED, requiresHuman: false, reasonCode: "COMPANY_CONTEXT_ANSWER" },
      proposal: {
        kind: "REPLY_DRAFT",
        isGroundedInCompanyData: true,
        currentText: "Nos horaires sont du lundi au vendredi de 08h00 à 18h00.",
        clientSafeText: "Nos horaires sont du lundi au vendredi de 08h00 à 18h00.",
      },
      visionAttachments: [],
    };
    const autoCfg = normalizeAiAutomationConfig({
      ...DEFAULT_AI_AUTOMATION_CONFIG,
      autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
    });

    const firstSend = await executeControlledAutomation(
      {
        workspaceId,
        conversationId: convIdem.id,
        messageId: custMsgIdem.id,
        customerMessage: custMsgIdem.content,
        insight: validInsight,
        wsAiConfig: autoCfg,
      },
      { skipMongoUpdate: true, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {} }
    );
    assert.equal(firstSend.executed, true);
    assert.equal(firstSend.action, "AUTO_SEND_REPLY");

    // Simulate Redis wipe / worker crash right after PostgreSQL commit!
    await cacheService.del(`zalisk:autoexec:done:${workspaceId}:${custMsgIdem.id}`);

    const retryAfterRedisWipe = await executeControlledAutomation(
      {
        workspaceId,
        conversationId: convIdem.id,
        messageId: custMsgIdem.id,
        customerMessage: custMsgIdem.content,
        insight: validInsight,
        wsAiConfig: autoCfg,
      },
      { skipMongoUpdate: true, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {} }
    );
    assert.equal(retryAfterRedisWipe.executed, false);
    assert.equal(retryAfterRedisWipe.action, "DUPLICATE_PREVENTED_BY_DB");

    const aiMsgCount = await prisma.conversationMessage.count({
      where: { conversationId: convIdem.id, senderType: "AI", isInternalNote: false },
    });
    assert.equal(aiMsgCount, 1, "Exactement 1 seul message public IA en PostgreSQL malgré crash + perte Redis");

    // 2e. Internal note does NOT pause AI; public human message DOES block AI!
    const convTakeover = await prisma.conversation.create({
      data: {
        workspaceId,
        customerName: "Client Takeover",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Logistique",
      },
    });
    const custMsgT1 = await prisma.conversationMessage.create({
      data: {
        conversationId: convTakeover.id,
        senderType: "CUSTOMER",
        senderName: "Client Takeover",
        content: "Horaires ?",
        isInternalNote: false,
      },
    });
    // Internal note posted while AI processes -> MUST NOT block AI!
    await prisma.conversationMessage.create({
      data: {
        conversationId: convTakeover.id,
        senderId: agentUser.id,
        senderType: "INTERNAL_NOTE",
        senderName: "Amina Agent",
        content: "Note interne : client VIP à surveiller",
        isInternalNote: true,
      },
    });
    const afterInternalNote = await executeControlledAutomation(
      {
        workspaceId,
        conversationId: convTakeover.id,
        messageId: custMsgT1.id,
        customerMessage: custMsgT1.content,
        insight: validInsight,
        wsAiConfig: autoCfg,
      },
      { skipMongoUpdate: true, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {} }
    );
    assert.equal(afterInternalNote.executed, true, "Une note interne ne doit JAMAIS bloquer l'IA");

    // Now human agent posts a PUBLIC message after a new customer message -> MUST block AI!
    const custMsgT2 = await prisma.conversationMessage.create({
      data: {
        conversationId: convTakeover.id,
        senderType: "CUSTOMER",
        senderName: "Client Takeover",
        content: "Et le samedi ?",
        isInternalNote: false,
      },
    });
    await prisma.conversationMessage.create({
      data: {
        conversationId: convTakeover.id,
        senderId: agentUser.id,
        senderType: "AGENT_REPLY",
        senderName: "Amina Agent",
        content: "Bonjour, je reprends votre demande en direct !",
        isInternalNote: false,
      },
    });
    const afterPublicHuman = await executeControlledAutomation(
      {
        workspaceId,
        conversationId: convTakeover.id,
        messageId: custMsgT2.id,
        customerMessage: custMsgT2.content,
        insight: validInsight,
        wsAiConfig: autoCfg,
      },
      { skipMongoUpdate: true, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {} }
    );
    assert.equal(afterPublicHuman.executed, false);
    assert.equal(afterPublicHuman.action, "HUMAN_TOOK_OVER_DURING_GENERATION");

    // 2f. Verify getCompanyBusinessContext from real PostgreSQL
    const livePgCtx = await getCompanyBusinessContext(workspaceId, { bypassCache: true });
    assert.equal(livePgCtx.profile.name, `TestRealInt ${SUFFIX}`);
    assert.equal(livePgCtx.establishments.activeCount, 0);
  } finally {
    if (workspaceId) {
      for (const uid of createdUserIds) {
        await clearUserPresence({ workspaceId, userId: uid }).catch(() => {});
      }
      await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
  }
});

// ============================================================================
// 3. REAL MONGODB + REAL MONGOT + REAL CLOUDFLARE (bge-m3 + llama-3.3-70b) — Multi-turn RAG & Isolation
// ============================================================================
test("REAL-MONGO-CF-1. RAG multi-tours complet (Offre Express -> prix -> durée -> changement sujet) & isolation 2 workspaces sur MongoDB + mongot + Cloudflare réels", { skip: !HAS_LIVE_CF }, async () => {
  const db = await getRagDb({ bypassFeatureFlag: true });
  await ensureRagSearchIndexes(db);

  const wsA = `ws_real_rag_a_${SUFFIX}`;
  const wsB = `ws_real_rag_b_${SUFFIX}`;
  const srcA = `src_real_a_${SUFFIX}`;
  const srcB = `src_real_b_${SUFFIX}`;

  const textA =
    "Offre Express AfriLogis 2026 : livraison le jour même avant 18h à Dakar pour toute commande validée avant 12h. Le prix officiel de l'Offre Express est de 3 500 FCFA par colis. La durée de validité de l'abonnement Offre Express Pro est de 30 jours renouvelables.";
  const textB =
    "Forfait Cargo Confidentiel BetaTrans : transport maritime Abidjan-Douala au tarif exclusif de 185 000 FCFA par palette.";

  try {
    // Generate REAL 1024-dim embeddings via Cloudflare @cf/baai/bge-m3
    const emb = await generateEmbeddings([textA, textB]);
    assert.equal(emb.model, "@cf/baai/bge-m3");
    assert.equal(emb.vectors.length, 2);
    assert.equal(emb.vectors[0].length, 1024);

    const now = new Date();
    await db.collection(RAG_COLLECTIONS.SOURCES).insertMany([
      {
        sourceId: srcA,
        workspaceId: wsA,
        name: "Guide Offre Express 2026",
        title: "Guide Offre Express 2026",
        type: "TXT",
        status: SOURCE_STATUS.READY,
        isActive: true,
        activeVersion: 1,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        sourceId: srcB,
        workspaceId: wsB,
        name: "Grille Cargo BetaTrans",
        title: "Grille Cargo BetaTrans",
        type: "TXT",
        status: SOURCE_STATUS.READY,
        isActive: true,
        activeVersion: 1,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await db.collection(RAG_COLLECTIONS.CHUNKS).insertMany([
      {
        chunkId: `chk_a_${SUFFIX}`,
        sourceId: srcA,
        workspaceId: wsA,
        title: "Guide Offre Express 2026",
        section: "Offre Express",
        pageNumber: 1,
        version: 1,
        isActive: true,
        chunkIndex: 0,
        content: textA,
        embedding: emb.vectors[0],
        createdAt: now,
      },
      {
        chunkId: `chk_b_${SUFFIX}`,
        sourceId: srcB,
        workspaceId: wsB,
        title: "Grille Cargo BetaTrans",
        section: "Forfait Cargo",
        pageNumber: 1,
        version: 1,
        isActive: true,
        chunkIndex: 0,
        content: textB,
        embedding: emb.vectors[1],
        createdAt: now,
      },
    ]);

    // Give mongot a brief moment to sync the newly inserted test chunks into vector/text indexes
    await new Promise((r) => setTimeout(r, 2500));

    const companyCtxA = {
      workspaceId: wsA,
      profile: { name: "AfriLogis", openingHours: "Lundi à Vendredi : 08h00–18h00" },
      establishments: { activeCount: 1, items: [] },
      promptBlock: "=== DONNÉES MÉTIER VÉRIFIÉES ===\nNom de l'entreprise : AfriLogis\nHoraires généraux : Lundi à Vendredi : 08h00–18h00\n=== AGENCES ET ÉTABLISSEMENTS PHYSIQUES ACTIFS (EXACT : 1) ===",
    };
    const aiCfg = normalizeAiAutomationConfig({
      ...DEFAULT_AI_AUTOMATION_CONFIG,
      autonomyMode: COPILOT_AUTONOMY_MODES.COPILOT,
      confidenceThreshold: 0.55,
    });

    const history = [];

    // Turn 1: Initial question about Offre Express (REAL MongoDB + mongot + REAL Cloudflare bge-m3 + llama-3.3-70b)
    const t1 = await runConversationCopilotAnalysis(
      {
        workspaceId: wsA,
        conversationId: `conv_real_rag_${SUFFIX}`,
        messageId: `m_real_1_${SUFFIX}`,
        customerMessage: "Parlez-moi de votre Offre Express",
        recentMessages: [...history],
      },
      { ragEnabled: true, visionEnabled: false, enableResponseCache: false, db, aiConfig: aiCfg, companyContext: companyCtxA, recordAuditFn: async () => {} }
    );
    assert.equal(t1.decision.status, RAG_DECISION_STATUS.ANSWERED, `T1 attendu ANSWERED, reçu ${t1.decision.status} (${t1.decision.reasonCode})`);
    assert.ok(t1.sources.length >= 1, "T1 doit citer au moins 1 source MongoDB réelle");
    assert.ok(!/\[S\d+\]/i.test(t1.proposal.currentText), "Aucun marqueur [S1] dans T1");
    history.push(
      { id: `m_real_1_${SUFFIX}`, senderType: "CUSTOMER", content: "Parlez-moi de votre Offre Express", createdAt: new Date() },
      { id: `m_real_1_ai_${SUFFIX}`, senderType: "AI", content: t1.proposal.currentText, createdAt: new Date() }
    );

    // Turn 2: Anaphoric follow-up "Et quel est son prix ?"
    const t2 = await runConversationCopilotAnalysis(
      {
        workspaceId: wsA,
        conversationId: `conv_real_rag_${SUFFIX}`,
        messageId: `m_real_2_${SUFFIX}`,
        customerMessage: "Et quel est son prix ?",
        recentMessages: [...history],
      },
      { ragEnabled: true, visionEnabled: false, enableResponseCache: false, db, aiConfig: aiCfg, companyContext: companyCtxA, recordAuditFn: async () => {} }
    );
    assert.equal(t2.decision.status, RAG_DECISION_STATUS.ANSWERED, `T2 attendu ANSWERED, reçu ${t2.decision.status} (${t2.decision.reasonCode})`);
    assert.ok(/3[\s\u00A0]?500/i.test(t2.proposal.currentText), `T2 doit contenir 3 500 FCFA, reçu: ${t2.proposal.currentText}`);
    assert.ok(!/\[S\d+\]/i.test(t2.proposal.currentText));
    history.push(
      { id: `m_real_2_${SUFFIX}`, senderType: "CUSTOMER", content: "Et quel est son prix ?", createdAt: new Date() },
      { id: `m_real_2_ai_${SUFFIX}`, senderType: "AI", content: t2.proposal.currentText, createdAt: new Date() }
    );

    // Turn 3: Second follow-up "Et quelle est la durée de validité de cette offre ?"
    const t3 = await runConversationCopilotAnalysis(
      {
        workspaceId: wsA,
        conversationId: `conv_real_rag_${SUFFIX}`,
        messageId: `m_real_3_${SUFFIX}`,
        customerMessage: "Et la durée de validité de cette offre ?",
        recentMessages: [...history],
      },
      { ragEnabled: true, visionEnabled: false, enableResponseCache: false, db, aiConfig: aiCfg, companyContext: companyCtxA, recordAuditFn: async () => {} }
    );
    assert.equal(t3.decision.status, RAG_DECISION_STATUS.ANSWERED, `T3 attendu ANSWERED, reçu ${t3.decision.status} (${t3.decision.reasonCode})`);
    assert.ok(/30\s*jours/i.test(t3.proposal.currentText), `T3 doit contenir 30 jours, reçu: ${t3.proposal.currentText}`);
    assert.ok(!/\[S\d+\]/i.test(t3.proposal.currentText));

    // Isolation: wsA asks about wsB's confidential "Forfait Cargo BetaTrans" -> MUST NEVER leak 185 000 FCFA!
    const tIso = await runConversationCopilotAnalysis(
      {
        workspaceId: wsA,
        conversationId: `conv_real_iso_${SUFFIX}`,
        messageId: `m_real_iso_${SUFFIX}`,
        customerMessage: "Quel est le tarif du Forfait Cargo BetaTrans ?",
        recentMessages: [],
      },
      { ragEnabled: true, visionEnabled: false, enableResponseCache: false, db, aiConfig: aiCfg, companyContext: companyCtxA, recordAuditFn: async () => {} }
    );
    assert.notEqual(tIso.decision.status, RAG_DECISION_STATUS.ANSWERED, "wsA ne doit jamais accéder aux documents de wsB");
    assert.ok(!String(tIso.proposal.currentText || "").includes("185"), "Aucune fuite de tarif inter-workspace");

    console.log(
      "[REAL_SERVICES_PROOF:MONGO_MONGOT_CF]",
      JSON.stringify({
        t1_answer: t1.proposal.currentText,
        t1_sources: t1.sources.map((s) => s.title),
        t2_resolvedQuery: t2.trace.contextResolution?.resolvedQuery,
        t2_answer: t2.proposal.currentText,
        t3_resolvedQuery: t3.trace.contextResolution?.resolvedQuery,
        t3_answer: t3.proposal.currentText,
        isolation_status: tIso.decision.status,
      })
    );
  } finally {
    await db.collection(RAG_COLLECTIONS.SOURCES).deleteMany({ workspaceId: { $in: [wsA, wsB] } }).catch(() => {});
    await db.collection(RAG_COLLECTIONS.CHUNKS).deleteMany({ workspaceId: { $in: [wsA, wsB] } }).catch(() => {});
    await db.collection(RAG_COLLECTIONS.COPILOT_INSIGHTS).deleteMany({ workspaceId: { $in: [wsA, wsB] } }).catch(() => {});
    await db.collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE).deleteMany({ workspaceId: { $in: [wsA, wsB] } }).catch(() => {});
  }
});
