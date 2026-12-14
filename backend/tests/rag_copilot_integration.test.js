import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { MongoClient } from "mongodb";
import { prisma } from "../src/lib/prisma.js";
import {
  ACTIVE_AUTONOMY_MODE,
  evaluateExecutionDirective,
  resolveConversationAutonomyPolicy,
} from "../src/rag/copilot/autonomyPolicy.js";
import {
  copilotRepository,
  ensureCopilotIndexes,
} from "../src/rag/copilot/copilotRepository.js";
import {
  COPILOT_JOB_NAME,
  detectConversationalMessage,
  enqueueConversationCopilotJob,
  reformulateCopilotProposal,
  runConversationCopilotAnalysis,
  trackCopilotProposalEvent,
  validateSafeGeneralDraft,
} from "../src/rag/copilot/copilotService.js";
import {
  invalidateWorkspaceAiCache,
  isCacheableCopilotMessage,
} from "../src/rag/copilot/copilotResponseCache.js";
import {
  COPILOT_AUTONOMY_MODES,
  COPILOT_INSIGHT_STATUS,
  RAG_COLLECTIONS,
  RAG_DECISION_STATUS,
  VISION_DOCUMENT_TYPES,
  VISION_READABILITY_LEVELS,
} from "../src/rag/ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../src/rag/ragErrors.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * TARGETED INTEGRATION TEST SUITE — Zalisk Conversations RAG + Vision Copilot
 * Covers all 10 required verification checks:
 * 1. Normal conversation flow when RAG_ENABLED=false
 * 2. Normal conversation flow when VISION_ENABLED=false
 * 3. Client message triggers Copilot assistance idempotently when enabled
 * 4. Vision attachment enriches Copilot context (preserving HUMAN_HANDOFF for payment proofs)
 * 5. AI proposals remain unsent until explicit agent validation (EDITED / USED / SENT trace)
 * 6. HUMAN_HANDOFF and NEEDS_CLARIFICATION cleanly represented
 * 7. Cross-tenant isolation between workspaces (MongoDB + server workspaceId)
 * 8. Cloudflare / Redis outage never blocks messaging
 * 9. Zero automatic message sending (COPILOT only; CONTROLLED_AUTOMATION / ADVANCED_AUTONOMY locked)
 * 10. PostgreSQL ConversationMessage count strictly unchanged (0 auto-sent messages)
 */

const WS_A = `ws_cop_a_${crypto.randomBytes(4).toString("hex")}`;
const WS_B = `ws_cop_b_${crypto.randomBytes(4).toString("hex")}`;

let mongoClient;
let db;
let initialMessageCount = 0;

before(async () => {
  const uri = process.env.MONGODB_RAG_URI;
  const dbName = process.env.MONGO_RAG_DB || "zalisk_rag";
  if (uri) {
    mongoClient = new MongoClient(uri);
    await mongoClient.connect();
    db = mongoClient.db(dbName);
    await ensureCopilotIndexes(db);
  }
  initialMessageCount = await prisma.conversationMessage.count();
});

after(async () => {
  if (db) {
    await db
      .collection(RAG_COLLECTIONS.COPILOT_INSIGHTS)
      .deleteMany({ workspaceId: { $in: [WS_A, WS_B] } });
    await db
      .collection(RAG_COLLECTIONS.COPILOT_RESPONSE_CACHE)
      .deleteMany({ workspaceId: { $in: [WS_A, WS_B] } });
  }
  if (mongoClient) await mongoClient.close();
  await prisma.$disconnect();
});

// 1 & 2. RAG_ENABLED=false et VISION_ENABLED=false : fonctionnement normal non bloquant
test("01-02 [INTEGRATION] Conversation normale lorsque RAG_ENABLED=false et VISION_ENABLED=false", async () => {
  const queued = await enqueueConversationCopilotJob(
    {
      workspaceId: WS_A,
      conversationId: "conv_disabled_1",
      messageId: "msg_disabled_1",
      customerMessage: "Bonjour, quels sont vos horaires ?",
      attachments: [{ id: "att1", fileName: "att1.png", name: "photo.png", type: "image/png" }],
    },
    { ragEnabled: false, visionEnabled: false }
  );

  assert.equal(queued.queued, false);
  assert.equal(queued.reason, "COPILOT_DISABLED");

  // Even when only RAG is off and Vision is off in direct call -> UNAVAILABLE, zero throw
  const insight = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_disabled_1",
      messageId: "msg_disabled_1",
      customerMessage: "Bonjour",
    },
    { db, ragEnabled: false, visionEnabled: false, recordAuditFn: async () => null }
  );

  assert.equal(insight.decision.status, RAG_DECISION_STATUS.UNAVAILABLE);
  assert.equal(insight.proposal.autoSent, false);
  assert.equal(insight.autonomy.canAutoSend, false);
});

// 3. Message client déclenche le Copilote de façon idempotente lorsque activé
test("03 [INTEGRATION] Message client déclenche le Copilote (jobId idempotent + proposition fondée + sources)", async () => {
  const enqueuedJobs = [];
  const qRes = await enqueueConversationCopilotJob(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      messageId: "msg_active_3",
      customerMessage: "Quel est le délai de remboursement ?",
    },
    {
      ragEnabled: true,
      visionEnabled: false,
      queueManager: {
        async addJob(queue, name, data, opts) {
          enqueuedJobs.push({ queue, name, data, opts });
          return { success: true, jobId: opts.jobId };
        },
      },
    }
  );

  assert.equal(qRes.queued, true);
  assert.equal(enqueuedJobs.length, 1);
  assert.equal(enqueuedJobs[0].name, COPILOT_JOB_NAME);
  assert.equal(enqueuedJobs[0].opts.jobId, `copilot-${WS_A}-conv_active_3-msg_active_3`);

  let ragCalls = 0;
  const insight1 = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      messageId: "msg_active_3",
      customerMessage: "Quel est le délai de remboursement après livraison ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      aiConfig: {
        autonomyMode: "COPILOT",
        confidenceThreshold: 0.85,
        categoryRules: { refunds: "SUGGEST" },
        escalationRules: { refundRequest: { enabled: false, targetRole: "MANAGER" } },
        brandStyle: { tone: "professional_concise", customInstruction: "" },
      },
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async (input) => {
        ragCalls += 1;
        assert.equal(input.workspaceId, WS_A);
        return {
          status: RAG_DECISION_STATUS.ANSWERED,
          answer: "Le délai de remboursement est de 14 jours calendaires après réception du colis.",
          requiresHuman: false,
          confidence: 0.94,
          sources: [
            {
              citationId: "S1",
              sourceId: "src_policy_1",
              title: "Politique_Retours.pdf",
              version: 1,
              pageNumber: 2,
              excerpt: "Remboursement intégral sous 14 jours calendaires.",
            },
          ],
          reason: "Réponse fondée sur les sources actives.",
          reasonCode: "GROUNDED_ANSWER",
          model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        };
      },
    }
  );

  assert.equal(insight1.status, COPILOT_INSIGHT_STATUS.READY);
  assert.equal(insight1.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.equal(insight1.proposal.available, true);
  assert.equal(insight1.proposal.autoSent, false);
  assert.equal(insight1.sources.length, 1);
  assert.equal(insight1.sources[0].title, "Politique_Retours.pdf");
  assert.equal(insight1.demandSummary.intentCode, "DEMANDE_REMBOURSEMENT_RETOUR");

  // Second call for the EXACT SAME messageId returns deduplicated insight without re-calling RAG
  const insight2 = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      messageId: "msg_active_3",
      customerMessage: "Quel est le délai de remboursement après livraison ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      aiConfig: {
        autonomyMode: "COPILOT",
        confidenceThreshold: 0.85,
        categoryRules: { refunds: "SUGGEST" },
        escalationRules: { refundRequest: { enabled: false, targetRole: "MANAGER" } },
        brandStyle: { tone: "professional_concise", customInstruction: "" },
      },
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async () => {
        ragCalls += 1;
        throw new Error("Should be deduplicated");
      },
    }
  );

  assert.equal(insight2.deduplicated, true);
  assert.equal(ragCalls, 1);
});

// 4. Pièce jointe Vision enrichit le contexte + préserve HUMAN_HANDOFF pour preuve de paiement
test("04 [INTEGRATION] Pièce jointe Vision enrichit le contexte Copilote et impose HUMAN_HANDOFF sur preuve de paiement", async () => {
  let receivedRagQuery = "";
  const insight = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_vision_4",
      messageId: "msg_vision_4",
      customerMessage: "Voici mon reçu Wave, pouvez-vous confirmer mon paiement ?",
      attachments: [{ id: "att_wave", fileName: "att_wave.png", name: "recu_wave.png", type: "image/png" }],
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: true,
      recordAuditFn: async () => null,
      analyzeConversationAttachmentFn: async () => ({
        attachmentId: "att_wave",
        file: { originalName: "recu_wave.png", mimeType: "image/png" },
        extractionStrategy: "VISION_IMAGE",
        analysis: {
          documentType: VISION_DOCUMENT_TYPES.PAYMENT_PROOF,
          summary: "Capture Wave affichant 15 000 FCFA, référence WV-88412.",
          readabilityOverall: VISION_READABILITY_LEVELS.HIGH,
          extractedFields: [
            { key: "payment_reference", label: "Référence", value: "WV-88412", page: 1, readability: "HIGH", uncertainty: null },
            { key: "paid_amount", label: "Montant affiché", value: "15 000 FCFA", page: 1, readability: "HIGH", uncertainty: null },
          ],
          uncertainties: [],
          warnings: ["PAYMENT_NOT_TRANSACTIONALLY_VERIFIED"],
          requiresHuman: true,
          paymentVerificationNote:
            "Information visuelle uniquement : vérification dans le système transactionnel indispensable.",
          pagesProcessed: 1,
        },
      }),
      answerWorkspaceQuestionFn: async (input) => {
        receivedRagQuery = input.question;
        return {
          status: RAG_DECISION_STATUS.ANSWERED,
          answer: "Les paiements Wave sont crédités après validation comptable.",
          requiresHuman: false,
          confidence: 0.92,
          sources: [{ sourceId: "src_pay", title: "Procédure Paiement.pdf", version: 1 }],
          reason: "Réponse fondée",
        };
      },
    }
  );

  assert.match(receivedRagQuery, /WV-88412/);
  assert.equal(insight.visionAttachments.length, 1);
  assert.equal(insight.visionAttachments[0].isPaymentDocument, true);
  assert.ok(insight.visionAttachments[0].paymentVerificationNote);
  // Critical safety rule: payment proof ALWAYS stays HUMAN_HANDOFF even when RAG answered!
  assert.equal(insight.decision.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.equal(insight.decision.requiresHuman, true);
  assert.equal(insight.demandSummary.humanInterventionLevel, "REQUIRED");
});

// 5. Propositions restent non envoyées + traçabilité EDITED -> USED -> SENT + reformulation fondée
test("05 [INTEGRATION] Traçabilité proposition (EDITED -> USED -> SENT) et reformulation fondée", async () => {
  const latest = await copilotRepository.findByMessageId(db, WS_A, "conv_active_3", "msg_active_3");
  assert.ok(latest?.insightId);

  const auditEvents = [];
  const mockAudit = async (_tx, payload) => {
    auditEvents.push(payload);
    return payload;
  };

  // Reformulation grounded against existing sources
  const refRes = await reformulateCopilotProposal(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      insightId: latest.insightId,
      tone: "empathetic",
      userId: "agent_1",
    },
    {
      db,
      recordAuditFn: mockAudit,
      accountId: "acc_test",
      apiToken: "tok_test",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            response: JSON.stringify({
              reformulated:
                "Soyez rassuré : vous disposez de 14 jours calendaires après réception de votre colis pour demander un remboursement intégral.",
            }),
          },
        }),
      }),
    }
  );
  assert.match(refRes.reformulatedText, /14 jours/);
  assert.equal(refRes.reformulationsCount, 1);

  await trackCopilotProposalEvent(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      insightId: latest.insightId,
      eventType: "EDITED",
      edited: true,
      userId: "agent_1",
    },
    { db, recordAuditFn: mockAudit }
  );

  await trackCopilotProposalEvent(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      insightId: latest.insightId,
      eventType: "USED",
      edited: true,
      userId: "agent_1",
    },
    { db, recordAuditFn: mockAudit }
  );

  await trackCopilotProposalEvent(
    {
      workspaceId: WS_A,
      conversationId: "conv_active_3",
      insightId: latest.insightId,
      eventType: "SENT",
      edited: true,
      sentMessageId: "msg_agent_reply_99",
      userId: "agent_1",
    },
    { db, recordAuditFn: mockAudit }
  );

  const updated = await copilotRepository.findByInsightId(db, WS_A, "conv_active_3", latest.insightId);
  assert.equal(updated.proposal.editedByAgent, true);
  assert.equal(updated.proposal.usedByAgent, true);
  assert.equal(updated.proposal.sentMessageId, "msg_agent_reply_99");
  assert.equal(updated.proposal.autoSent, false);
  assert.equal(auditEvents.length, 4);
});

// 6. HUMAN_HANDOFF et NEEDS_CLARIFICATION correctement représentés
test("06 [INTEGRATION] NEEDS_CLARIFICATION et HUMAN_HANDOFF exposent clairement incertitude et question", async () => {
  const clarifInsight = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_clarif_6",
      messageId: "msg_clarif_6",
      customerMessage: "C'est combien ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      aiConfig: {
        autonomyMode: "COPILOT",
        confidenceThreshold: 0.85,
        categoryRules: { refunds: "SUGGEST" },
        escalationRules: { refundRequest: { enabled: false, targetRole: "MANAGER" } },
        brandStyle: { tone: "professional_concise", customInstruction: "" },
      },
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async () => ({
        status: RAG_DECISION_STATUS.NEEDS_CLARIFICATION,
        answer: "Pouvez-vous préciser le forfait ou le service concerné ?",
        requiresHuman: false,
        confidence: 0.6,
        sources: [],
        reason: "Question trop générale vis-à-vis des offres disponibles.",
        reasonCode: "AMBIGUOUS_QUESTION",
      }),
    }
  );

  assert.equal(clarifInsight.decision.status, RAG_DECISION_STATUS.NEEDS_CLARIFICATION);
  assert.equal(clarifInsight.proposal.kind, "CLARIFICATION");
  assert.match(clarifInsight.proposal.clarificationQuestion, /forfait|service/i);
  assert.equal(clarifInsight.demandSummary.humanInterventionLevel, "RECOMMENDED");
  assert.ok(clarifInsight.demandSummary.missingInfo.length >= 1);
});

// 7. Isolation multi-tenant stricte entre deux entreprises
test("07 [INTEGRATION] Isolation stricte entre WS_A et WS_B dans copilotRepository", async () => {
  const visibleByA = await copilotRepository.findLatestByConversation(db, WS_A, "conv_active_3");
  const visibleByB = await copilotRepository.findLatestByConversation(db, WS_B, "conv_active_3");

  assert.ok(visibleByA, "WS_A doit voir son propre insight");
  assert.equal(visibleByB, null, "WS_B ne doit JAMAIS accéder aux insights de WS_A");

  await assert.rejects(
    () =>
      trackCopilotProposalEvent(
        {
          workspaceId: WS_B,
          conversationId: "conv_active_3",
          insightId: visibleByA.insightId,
          eventType: "USED",
        },
        { db }
      ),
    (err) => err instanceof RagError && err.code === RAG_ERROR_CODES.SOURCE_NOT_FOUND
  );
});

// 8. Indisponibilité Cloudflare / Redis ne bloque jamais la messagerie
test("08 [INTEGRATION] Panne Cloudflare et panne Redis ne bloquent pas la messagerie", async () => {
  // Redis queue failure -> never throws
  const qRes = await enqueueConversationCopilotJob(
    {
      workspaceId: WS_A,
      conversationId: "conv_outage_8",
      messageId: "msg_outage_8",
      customerMessage: "Où est mon colis ?",
    },
    {
      ragEnabled: true,
      visionEnabled: true,
      queueManager: {
        async addJob() {
          throw new Error("Redis ECONNREFUSED");
        },
      },
    }
  );
  assert.equal(qRes.queued, false);
  assert.equal(qRes.reason, "QUEUE_UNAVAILABLE");

  // Cloudflare outage during Copilot run -> UNAVAILABLE + requiresHuman: true (no crash)
  const insight = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_outage_8",
      messageId: "msg_outage_8",
      customerMessage: "Où est mon colis ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      aiConfig: {
        autonomyMode: "COPILOT",
        confidenceThreshold: 0.85,
        categoryRules: { refunds: "SUGGEST" },
        escalationRules: { refundRequest: { enabled: false, targetRole: "MANAGER" } },
        brandStyle: { tone: "professional_concise", customInstruction: "" },
      },
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async () => {
        throw new RagError(RAG_ERROR_CODES.CLOUDFLARE_UNAVAILABLE, "Cloudflare 503", 503);
      },
    }
  );

  assert.equal(insight.decision.status, RAG_DECISION_STATUS.UNAVAILABLE);
  assert.equal(insight.decision.requiresHuman, true);
  assert.equal(insight.proposal.available, false);
});

// 9 & 10. Mode COPILOT par défaut, ADVANCED_AUTONOMY verrouillé, copilotService sans envoi auto & 0 ConversationMessage créé
test("09-10 [INTEGRATION] Mode COPILOT par défaut, ADVANCED_AUTONOMY verrouillé, zéro ConversationMessage créé par copilotService", async () => {
  assert.equal(ACTIVE_AUTONOMY_MODE, COPILOT_AUTONOMY_MODES.COPILOT);

  // CONTROLLED_AUTOMATION is opt-in; ADVANCED_AUTONOMY MUST still clamp to COPILOT
  const p1 = resolveConversationAutonomyPolicy(COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION);
  const p2 = resolveConversationAutonomyPolicy(COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY);
  assert.equal(p1.effectiveMode, COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION);
  assert.equal(p1.allowAutoSend, true);
  assert.equal(p2.effectiveMode, COPILOT_AUTONOMY_MODES.COPILOT);
  assert.equal(p2.allowAutoSend, false);

  const directive = evaluateExecutionDirective({
    decisionStatus: RAG_DECISION_STATUS.ANSWERED,
    requiresHuman: false,
  });
  assert.equal(directive.canAutoSend, false);
  assert.equal(directive.executionAction, "PROPOSE_TO_AGENT");

  // Static audit: copilot analysis modules NEVER create or publish ConversationMessage
  const copilotFiles = ["autonomyPolicy.js", "copilotRepository.js", "copilotService.js"];
  for (const file of copilotFiles) {
    const src = await fs.readFile(path.resolve(__dirname, "../src/rag/copilot", file), "utf8");
    assert.equal(
      /conversationMessage\.create|sendConversationMessage|publishPulseEvent/i.test(src),
      false,
      `${file} ne doit jamais envoyer de message automatique`
    );
  }

  // PostgreSQL invariant: 0 ConversationMessage created during entire Copilot analysis test run
  const finalMessageCount = await prisma.conversationMessage.count();
  assert.equal(finalMessageCount, initialMessageCount);
});

// 11. Routage conversationnel (salutations / fautes de frappe / remerciements sans recherche documentaire)
test("11 [INTEGRATION] Salutations ('Bnjour je suis le meilleire') et remerciements proposent une réponse directe sans bloquer en relais humain", async () => {
  // Pure greetings (with typo) & thanks MUST be detected as conversational
  assert.equal(detectConversationalMessage("Bnjour je suis le meilleire")?.kind, "GREETING");
  assert.equal(detectConversationalMessage("Bonjour")?.kind, "GREETING");
  assert.equal(detectConversationalMessage("Merci beaucoup, parfait !")?.kind, "THANKS_OR_CLOSING");
  assert.equal(detectConversationalMessage("Vous êtes là ?")?.kind, "CHECK_IN");

  // Real business / pricing / delivery / payment questions MUST NEVER bypass document lookup
  assert.equal(detectConversationalMessage("Bonjour, combien coûte le billet VIP ?"), null);
  assert.equal(detectConversationalMessage("Salut, quels sont vos délais de livraison ?"), null);
  assert.equal(detectConversationalMessage("Bonjour, je veux un remboursement"), null);
  assert.equal(detectConversationalMessage("Bonjour voici ma facture FAC-2026-01"), null);

  let ragCalled = false;
  const greetingInsight = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_greeting_11",
      messageId: "msg_greeting_11",
      customerMessage: "Bnjour je suis le meilleire",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: true,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async () => {
        ragCalled = true;
        throw new Error("Ne doit pas appeler la recherche documentaire pour un simple bonjour");
      },
    }
  );

  assert.equal(ragCalled, false);
  assert.equal(greetingInsight.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.equal(greetingInsight.decision.requiresHuman, false);
  assert.equal(greetingInsight.decision.reasonCode, "CONVERSATIONAL_GREETING");
  assert.equal(greetingInsight.demandSummary.humanInterventionLevel, "OPTIONAL");
  assert.equal(greetingInsight.proposal.available, true);
  assert.equal(greetingInsight.proposal.autoSent, false);
  assert.match(greetingInsight.proposal.currentText, /bonjour/i);

  // Greeting WITH a real business question MUST still call document lookup
  let businessRagCalled = false;
  await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_greeting_biz_11",
      messageId: "msg_greeting_biz_11",
      customerMessage: "Bonjour, quel est le prix du billet ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      aiConfig: {
        autonomyMode: "COPILOT",
        confidenceThreshold: 0.85,
        categoryRules: { refunds: "SUGGEST" },
        escalationRules: { refundRequest: { enabled: false, targetRole: "MANAGER" } },
        brandStyle: { tone: "professional_concise", customInstruction: "" },
      },
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async () => {
        businessRagCalled = true;
        return {
          status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
          answer: null,
          requiresHuman: true,
          confidence: 0,
          sources: [],
          reason: "Aucun document de l'entreprise ne couvre encore cette demande.",
          reasonCode: "NO_KNOWLEDGE_FOUND",
        };
      },
    }
  );
  assert.equal(businessRagCalled, true);
});

// 12. Tier-2 / Tier-3 : Brouillon de diagnostic sûr hors documents ('depuis ce matin je n'aarrive plus a me connecter')
test("12 [INTEGRATION] Demande technique hors documents génère un brouillon de diagnostic sûr (GENERAL_DRAFT) sans inventer de faits", async () => {
  // Anti-hallucination guard checks
  assert.equal(
    validateSafeGeneralDraft("Votre paiement a été confirmé avec succès !", "Voici mon reçu"),
    false
  );
  assert.equal(
    validateSafeGeneralDraft("Le déblocage coûte 15 000 FCFA pour votre compte.", "je n'arrive pas à me connecter"),
    false
  );
  assert.equal(
    validateSafeGeneralDraft(
      "Bonjour, je suis désolé pour ce souci de connexion. Pourriez-vous nous préciser l'adresse e-mail utilisée ainsi que le message d'erreur affiché ?",
      "depuis ce matin je n'aarrive plus a me connecter"
    ),
    true
  );

  const loginInsight = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_login_12",
      messageId: "msg_login_12",
      customerMessage: "depuis ce matin je n'aarrive plus a me connecter",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      skipLlmTriage: true,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: async () => ({
        status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
        answer: null,
        requiresHuman: true,
        confidence: 0,
        sources: [],
        reason: "Aucun document de l'entreprise ne couvre encore cette demande.",
        reasonCode: "NO_KNOWLEDGE_FOUND",
      }),
    }
  );

  assert.equal(loginInsight.demandSummary.intentCode, "PROBLEME_CONNEXION_COMPTE");
  assert.equal(loginInsight.demandSummary.intentLabel, "Accès & Connexion");
  assert.equal(loginInsight.decision.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.equal(loginInsight.proposal.available, true);
  assert.equal(loginInsight.proposal.kind, "GENERAL_DRAFT");
  assert.equal(loginInsight.proposal.isGroundedInDocs, false);
  assert.equal(loginInsight.proposal.autoSent, false);
  assert.match(loginInsight.proposal.currentText, /e-mail|adresse|erreur|capture/i);
});

// 13. Cache IA 2 étages (Redis exact + MongoDB sémantique) + isolation multi-tenant + invalidation auto
test("13 [INTEGRATION] Cache IA 2 étages économise les tokens Cloudflare (exact + sémantique), exclut les PII et s'invalide sur mise à jour", async () => {
  // PII / order ref / attachments MUST NEVER be cached
  assert.equal(isCacheableCopilotMessage({ customerMessage: "Mon email est client@test.com" }), false);
  assert.equal(isCacheableCopilotMessage({ customerMessage: "Commande CMD-9921 en retard" }), false);
  assert.equal(isCacheableCopilotMessage({ customerMessage: "Bonjour", attachments: [{ id: "a1" }] }), false);
  assert.equal(isCacheableCopilotMessage({ customerMessage: "Quels sont vos horaires ?" }), true);

  const memMap = new Map();
  const mockCache = {
    async get(k) {
      return memMap.has(k) ? memMap.get(k) : null;
    },
    async set(k, v) {
      memMap.set(k, v);
      return true;
    },
    async del(k) {
      memMap.delete(k);
      return true;
    },
  };

  // Deterministic 4-dim vectors for semantic test
  const mockEmbed = async (texts) => {
    const t = String(texts[0] || "").toLowerCase();
    if (t.includes("horaire") || t.includes("ouvrez")) {
      return { vectors: [[0.98, 0.19, 0.01, 0.0]], model: "mock-bge-m3", dimensions: 4 };
    }
    return { vectors: [[0.01, 0.02, 0.99, 0.1]], model: "mock-bge-m3", dimensions: 4 };
  };

  let llmCalls = 0;
  const mockAnswerFn = async () => {
    llmCalls += 1;
    return {
      status: RAG_DECISION_STATUS.ANSWERED,
      answer: "Nous sommes ouverts du lundi au samedi de 8h à 18h.",
      requiresHuman: false,
      confidence: 0.95,
      sources: [{ sourceId: "s_hours", title: "Infos_Pratiques.pdf", version: 1 }],
      reason: "Réponse fondée sur les documents actifs.",
      reasonCode: "GROUNDED_ANSWER",
    };
  };

  // 1st call -> CACHE MISS -> calls real LLM (llmCalls becomes 1)
  const res1 = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_cache_13a",
      messageId: "msg_cache_13a",
      customerMessage: "Quels sont vos horaires ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      generateEmbeddingsFn: mockEmbed,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: mockAnswerFn,
    }
  );
  assert.equal(llmCalls, 1);
  assert.equal(res1.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.match(res1.proposal.currentText, /8h à 18h/);

  // 2nd call (exact phrasing normalized, different conversation) -> TIER 1 EXACT_REDIS HIT -> 0 LLM call!
  const res2 = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_cache_13b",
      messageId: "msg_cache_13b",
      customerMessage: "quels sont vos horaires",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      generateEmbeddingsFn: mockEmbed,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: mockAnswerFn,
    }
  );
  assert.equal(llmCalls, 1, "Tier-1 Exact cache MUST NOT re-invoke LLM");
  assert.equal(res2.cacheHit, true);
  assert.equal(res2.cacheTier, "EXACT_REDIS");
  assert.match(res2.proposal.currentText, /8h à 18h/);

  // 3rd call (rephrased semantically equivalent question) -> TIER 2 SEMANTIC_VECTOR HIT -> 0 LLM call!
  const res3 = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_cache_13c",
      messageId: "msg_cache_13c",
      customerMessage: "Vous ouvrez à quelle heure exactement ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      generateEmbeddingsFn: mockEmbed,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: mockAnswerFn,
    }
  );
  assert.equal(llmCalls, 1, "Tier-2 Semantic cache MUST NOT re-invoke LLM");
  assert.equal(res3.cacheHit, true);
  assert.equal(res3.cacheTier, "SEMANTIC_VECTOR");

  // 4th call: DIFFERENT workspace (WS_B) MUST NEVER hit WS_A's cache!
  await runConversationCopilotAnalysis(
    {
      workspaceId: WS_B,
      conversationId: "conv_cache_13d",
      messageId: "msg_cache_13d",
      customerMessage: "Quels sont vos horaires ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      generateEmbeddingsFn: mockEmbed,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: mockAnswerFn,
    }
  );
  assert.equal(llmCalls, 2, "WS_B must be isolated from WS_A cache");

  // 5th call: invalidate WS_A cache (simulating doc update) -> MUST re-invoke LLM!
  await invalidateWorkspaceAiCache(WS_A, { db, cacheService: mockCache });
  await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_cache_13e",
      messageId: "msg_cache_13e",
      customerMessage: "Quels sont vos horaires ?",
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      generateEmbeddingsFn: mockEmbed,
      recordAuditFn: async () => null,
      answerWorkspaceQuestionFn: mockAnswerFn,
    }
  );
  assert.equal(llmCalls, 3, "Invalidation must force fresh AI call");
});

// 14. Isolation anti-fuite entre deux conversations du même workspace (jamais de cache sur une réponse contextuelle)
test("14 [INTEGRATION] Un 'Bonjour' au milieu de la conversation A ne contamine JAMAIS le cache partagé pour la conversation B", async () => {
  const memRedis = new Map();
  const mockCache = {
    get: async (k) => (memRedis.has(k) ? memRedis.get(k) : null),
    set: async (k, v) => {
      memRedis.set(k, v);
      return true;
    },
    del: async (k) => {
      memRedis.delete(k);
      return true;
    },
  };

  let convReplyCalls = 0;
  const mockConvReplyFn = async ({ recentMessages }) => {
    convReplyCalls += 1;
    if (Array.isArray(recentMessages) && recentMessages.length > 0) {
      return "Bonjour ! Nous étions en train de discuter de votre problème de connexion, pouvez-vous confirmer votre e-mail ?";
    }
    return "Bonjour ! Comment puis-je vous aider aujourd'hui ?";
  };

  // Conversation A : a DÉJÀ un historique de problème de connexion, puis envoie "Bonjour"
  const resConvA = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_leak_A",
      messageId: "msg_leak_A2",
      customerMessage: "Bonjour",
      recentMessages: [
        { id: "msg_leak_A1", senderType: "CUSTOMER", content: "depuis ce matin je n'arrive plus à me connecter" },
        { id: "msg_leak_A2", senderType: "CUSTOMER", content: "Bonjour" },
      ],
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      recordAuditFn: async () => null,
      generateSafeConversationalReplyFn: mockConvReplyFn,
    }
  );

  assert.match(resConvA.proposal.currentText, /problème de connexion/i);
  assert.equal(convReplyCalls, 1);

  // Conversation B (nouveau navigateur / nouveau client, 0 message précédent) envoie "Bonjour"
  // NE DOIT JAMAIS recevoir la réponse de la conversation A !
  const resConvB = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_leak_B",
      messageId: "msg_leak_B1",
      customerMessage: "Bonjour",
      recentMessages: [
        { id: "msg_leak_B1", senderType: "CUSTOMER", content: "Bonjour" },
      ],
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      recordAuditFn: async () => null,
      generateSafeConversationalReplyFn: mockConvReplyFn,
    }
  );

  assert.doesNotMatch(resConvB.proposal.currentText, /problème de connexion/i);
  assert.match(resConvB.proposal.currentText, /Comment puis-je vous aider/i);
  assert.equal(convReplyCalls, 2, "Conv B ne doit pas frapper une entrée empoisonnée par Conv A");

  // Conversation C (autre nouveau client) envoie "Bonjour" -> DOIT frapper le cache propre généré par Conv B (0 token LLM !)
  const resConvC = await runConversationCopilotAnalysis(
    {
      workspaceId: WS_A,
      conversationId: "conv_leak_C",
      messageId: "msg_leak_C1",
      customerMessage: "Bonjour",
      recentMessages: [
        { id: "msg_leak_C1", senderType: "CUSTOMER", content: "Bonjour" },
      ],
    },
    {
      db,
      ragEnabled: true,
      visionEnabled: false,
      cacheService: mockCache,
      recordAuditFn: async () => null,
      generateSafeConversationalReplyFn: mockConvReplyFn,
    }
  );

  assert.equal(resConvC.cacheHit, true);
  assert.equal(resConvC.cacheTier, "EXACT_REDIS");
  assert.match(resConvC.proposal.currentText, /Comment puis-je vous aider/i);
  assert.equal(convReplyCalls, 2, "Conv C réutilise la réponse générique propre sans appel LLM");
});
