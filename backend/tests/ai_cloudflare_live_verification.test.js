/**
 * ZALISK — Vérification d'inférence RÉELLE Cloudflare Workers AI (Section 12)
 *
 * Exécute des appels RÉELS vers Cloudflare Workers AI avec les identifiants configurés :
 *   - Génération & contextualisation : @cf/meta/llama-3.3-70b-instruct-fp8-fast
 *   - Embeddings                     : @cf/baai/bge-m3 (1024 dimensions)
 *   - Modèle Vision vérifié en config: @cf/meta/llama-3.2-11b-vision-instruct
 *
 * Aucun vrai client contacté, aucune écriture DB de production.
 * Ne journalise jamais CLOUDFLARE_API_TOKEN ni CLOUDFLARE_ACCOUNT_ID.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { env, RAG_AI_MODELS } from "../src/config/env.js";
import { COPILOT_AUTONOMY_MODES, RAG_DECISION_STATUS } from "../src/rag/ragConfig.js";
import { generateEmbeddings } from "../src/rag/cloudflareEmbeddings.js";
import { answerWorkspaceQuestion } from "../src/rag/ragAnswerService.js";
import {
  reformulateCopilotProposal,
  runConversationCopilotAnalysis,
} from "../src/rag/copilot/copilotService.js";
import {
  executeControlledAutomation,
  generateHandoffSummary,
} from "../src/rag/copilot/autoExecutionService.js";
import { buildCompanyContextPromptBlock } from "../src/services/companyContextService.js";
import { DEFAULT_AI_AUTOMATION_CONFIG, normalizeAiAutomationConfig } from "../src/services/aiAutomationConfigService.js";

const HAS_LIVE_CF = Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN);

const FICTIONAL_WS_ID = "ws_live_cf_audit_kivutech";
const FICTIONAL_COMPANY_CTX = (() => {
  const ctx = {
    workspaceId: FICTIONAL_WS_ID,
    loadedAt: new Date().toISOString(),
    profile: {
      name: "KivuTech Solutions",
      slug: "kivutech-solutions",
      description: "Distributeur spécialisé en équipements solaires domestiques et stations d'énergie portables.",
      category: "Énergie & Électronique",
      address: "22 Boulevard Lumumba",
      city: "Kinshasa",
      country: "RD Congo",
      openingHours: "Lundi à Vendredi : 08h00–17h00 ; Samedi : 09h00–13h00 ; Dimanche : fermé",
      website: "https://kivutech.example.com",
      supportPhone: "+243 81 000 00 22",
      supportEmail: "support@kivutech.example.com",
      supportCategories: ["Kits solaires", "Installation", "SAV"],
    },
    establishments: {
      activeCount: 2,
      items: [
        {
          id: "est_k1",
          name: "Showroom Kinshasa Gombe",
          type: "HEADQUARTERS",
          typeLabel: "Siège social",
          isMain: true,
          address: "22 Boulevard Lumumba, Gombe",
          city: "Kinshasa",
          country: "RD Congo",
          phone: "+243 81 000 00 22",
          openingHours: "Lun–Ven 08h–17h",
          services: ["Vente", "SAV", "Démonstration"],
        },
        {
          id: "est_k2",
          name: "Agence Lubumbashi Centre",
          type: "BRANCH",
          typeLabel: "Agence",
          isMain: false,
          address: "Avenue Mobutu, Centre-ville",
          city: "Lubumbashi",
          country: "RD Congo",
          phone: "+243 82 000 00 44",
          openingHours: "Lun–Sam 08h30–16h30",
          services: ["Retrait", "Vente"],
        },
      ],
    },
    cannedResponses: [],
    promptBlock: "",
  };
  ctx.promptBlock = buildCompanyContextPromptBlock(ctx);
  return ctx;
})();

const FICTIONAL_KB = [
  {
    chunkId: "chk_solar_1",
    sourceId: "src_cat_kivu",
    title: "Catalogue Kits Solaires KivuTech 2026",
    version: 1,
    section: "Station HelioBox 600",
    pageNumber: 2,
    content:
      "La station portable HelioBox 600 dispose d'une batterie LiFePO4 de 600 Wh avec deux prises 220V et recharge solaire en 4 heures. Le prix officiel de la HelioBox 600 est de 420 USD TTC, incluant un panneau pliant 100W.",
    finalScore: 0.92,
    vectorScore: 0.91,
    textScore: 0.92,
  },
  {
    chunkId: "chk_solar_2",
    sourceId: "src_cat_kivu",
    title: "Catalogue Kits Solaires KivuTech 2026",
    version: 1,
    section: "Station HelioBox 1200",
    pageNumber: 4,
    content:
      "La station HelioBox 1200 offre 1200 Wh de capacité pour alimenter réfrigérateur et ordinateurs, au prix officiel de 780 USD TTC.",
    finalScore: 0.89,
    vectorScore: 0.88,
    textScore: 0.89,
  },
];

function makeLiveDeps() {
  const aiConfig = normalizeAiAutomationConfig({
    ...DEFAULT_AI_AUTOMATION_CONFIG,
    autonomyMode: COPILOT_AUTONOMY_MODES.COPILOT,
    confidenceThreshold: 0.6,
  });

  const retrieveFn = async ({ question }) => {
    const q = String(question || "").toLowerCase();
    const out = [];
    if (/heliobox\s*600|station\s+portable|600\s*wh|solaire|kit/i.test(q)) {
      out.push(FICTIONAL_KB[0]);
    }
    if (/heliobox\s*1200|1200\s*wh|mod[eè]les?|catalogue|stations?\s+disponibles?/i.test(q)) {
      out.push(FICTIONAL_KB[1]);
    }
    return { passages: out, embeddingLatencyMs: 0, searchLatencyMs: 2 };
  };

  // REAL Cloudflare generateGroundedAnswer (no generateFn mock!)
  const answerWorkspaceQuestionFn = (input, extraDeps = {}) =>
    answerWorkspaceQuestion(input, { ...extraDeps, retrieveFn });

  return {
    ragEnabled: true,
    visionEnabled: true,
    enableResponseCache: false,
    db: {},
    copilotRepository: {
      findByMessageId: async () => null,
      upsertInsight: async (_db, doc) => doc,
    },
    visionRepository: {
      findByAttachmentId: async () => null,
      listByConversation: async () => [],
    },
    aiConfig,
    companyContext: FICTIONAL_COMPANY_CTX,
    answerWorkspaceQuestionFn,
    recordAuditFn: async () => {},
  };
}

test("L0. Modèles Cloudflare de référence exactement configurés", () => {
  assert.equal(RAG_AI_MODELS.generationModel, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.equal(RAG_AI_MODELS.embeddingModel, "@cf/baai/bge-m3");
  assert.equal(RAG_AI_MODELS.visionModel, "@cf/meta/llama-3.2-11b-vision-instruct");
});

test("L1. Embeddings RÉELS Cloudflare @cf/baai/bge-m3 (1024 dimensions + trace EMBEDDING)", { skip: !HAS_LIVE_CF }, async () => {
  const res = await generateEmbeddings([
    "Quelle est la capacité de la station solaire HelioBox 600 ?",
  ]);

  assert.equal(res.model, "@cf/baai/bge-m3");
  assert.equal(res.dimensions, 1024);
  assert.equal(res.vectors.length, 1);
  assert.equal(res.vectors[0].length, 1024);
  assert.equal(res.inferenceTraces.length, 1);
  assert.equal(res.inferenceTraces[0].taskType, "EMBEDDING");
  assert.equal(res.inferenceTraces[0].status, "SUCCESS");
  console.log("[LIVE_PROOF:L1_EMBEDDING]", JSON.stringify(res.inferenceTraces[0]));
});

test("L2. Inférence RÉELLE Cloudflare : question inédite documentée + question formulée de manière inhabituelle", { skip: !HAS_LIVE_CF }, async () => {
  const deps = makeLiveDeps();

  // 2a. Question inédite
  const r1 = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_1",
      messageId: "msg_live_1",
      jobId: "job_live_1",
      customerMessage: "La HelioBox 600 vient-elle avec un panneau solaire pliant et en combien de temps se recharge-t-elle ?",
      recentMessages: [],
    },
    deps
  );

  assert.equal(r1.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.ok(r1.proposal.currentText && r1.proposal.currentText.length > 20);
  assert.ok(!/\[S\d+\]/i.test(r1.proposal.currentText), "Aucun marqueur [S1] exposé");
  assert.ok(r1.trace.inferenceCalls.length >= 1);
  assert.equal(r1.trace.inferenceCalls[0].model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  console.log(
    "[LIVE_PROOF:L2a_NOVEL_RAG]",
    JSON.stringify({
      status: r1.decision.status,
      answer: r1.proposal.currentText,
      inferenceCalls: r1.trace.inferenceCalls,
    })
  );

  // 2b. Question formulée de manière inhabituelle / familière sur info métier PG
  const r2 = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_2",
      messageId: "msg_live_2",
      jobId: "job_live_2",
      customerMessage: "Yo les gars, vous avez combien de bureaux ouverts au juste et on peut passer samedi matin ?",
      recentMessages: [],
    },
    deps
  );

  assert.equal(r2.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.ok(r2.proposal.currentText && r2.proposal.currentText.includes("2"));
  assert.ok(r2.trace.inferenceCalls.length >= 1);
  console.log(
    "[LIVE_PROOF:L2b_UNUSUAL_COMPANY]",
    JSON.stringify({
      status: r2.decision.status,
      reasonCode: r2.decision.reasonCode,
      answer: r2.proposal.currentText,
      inferenceCalls: r2.trace.inferenceCalls,
    })
  );
});

test("L3. Inférence RÉELLE Cloudflare : suivi multi-tours ('Et son prix ?') avec résolution de contexte", { skip: !HAS_LIVE_CF }, async () => {
  const deps = makeLiveDeps();

  const priorMessages = [
    {
      id: "m_prev_1",
      senderType: "CUSTOMER",
      content: "Parlez-moi de la station portable HelioBox 600.",
      createdAt: new Date(Date.now() - 10_000),
    },
    {
      id: "m_prev_2",
      senderType: "AI",
      content: "La station portable HelioBox 600 dispose d'une batterie LiFePO4 de 600 Wh avec recharge solaire en 4 heures et inclut un panneau pliant 100W.",
      createdAt: new Date(Date.now() - 5_000),
    },
  ];

  const rFollow = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_3",
      messageId: "msg_live_3",
      jobId: "job_live_3",
      customerMessage: "Et quel est son prix exact ?",
      recentMessages: priorMessages,
    },
    deps
  );

  assert.equal(rFollow.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.ok(rFollow.proposal.currentText.includes("420"), `Réponse attendue avec 420 USD, reçu: ${rFollow.proposal.currentText}`);
  assert.ok(!/\[S\d+\]/i.test(rFollow.proposal.currentText));
  assert.ok(rFollow.trace.inferenceCalls.some((c) => c.taskType === "QUERY_CONTEXTUALIZATION"));
  assert.ok(rFollow.trace.inferenceCalls.some((c) => c.taskType === "GENERATION"));
  console.log(
    "[LIVE_PROOF:L3_MULTITURN_FOLLOWUP]",
    JSON.stringify({
      resolvedQuery: rFollow.trace.contextResolution?.resolvedQuery,
      answer: rFollow.proposal.currentText,
      inferenceCalls: rFollow.trace.inferenceCalls,
    })
  );
});

test("L4. Inférence RÉELLE Cloudflare : absence de connaissance (ne fabrique rien) + question ambiguë (CLARIFY)", { skip: !HAS_LIVE_CF }, async () => {
  const deps = makeLiveDeps();

  // 4a. Info totalement absente des documents et de PG
  const rMissing = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_4a",
      messageId: "msg_live_4a",
      jobId: "job_live_4a",
      customerMessage: "Installez-vous des éoliennes offshore de 50 kW ?",
      recentMessages: [],
    },
    deps
  );

  console.log(
    "[LIVE_PROOF:L4a_MISSING_KNOWLEDGE]",
    JSON.stringify({
      status: rMissing.decision.status,
      reasonCode: rMissing.decision.reasonCode,
      proposal: rMissing.proposal.currentText,
      inferenceCalls: rMissing.trace.inferenceCalls,
    })
  );
  assert.notEqual(rMissing.decision.status, RAG_DECISION_STATUS.ANSWERED, "Ne doit pas inventer une réponse affirmative sur un service absent");
  assert.ok(rMissing.trace.inferenceCalls.length >= 1);

  // 4b. Question vague nécessitant une clarification
  const rAmbiguous = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_4b",
      messageId: "msg_live_4b",
      jobId: "job_live_4b",
      customerMessage: "J'ai un souci avec mon équipement depuis hier",
      recentMessages: [],
    },
    deps
  );

  assert.equal(rAmbiguous.decision.status, RAG_DECISION_STATUS.NEEDS_CLARIFICATION);
  assert.ok(rAmbiguous.proposal.currentText && rAmbiguous.proposal.currentText.includes("?"));
  assert.ok(rAmbiguous.trace.inferenceCalls.length >= 1);
  assert.equal(rAmbiguous.trace.generationOrigin, "CLOUDFLARE_AI");
  console.log(
    "[LIVE_PROOF:L4b_CLARIFY]",
    JSON.stringify({
      status: rAmbiguous.decision.status,
      generationOrigin: rAmbiguous.trace.generationOrigin,
      clarification: rAmbiguous.proposal.currentText,
      inferenceCalls: rAmbiguous.trace.inferenceCalls,
    })
  );
});

test("L5. Reformulation Copilote RÉELLE Cloudflare (tone='empathetic') + erreur transparente si Cloudflare indisponible", { skip: !HAS_LIVE_CF }, async () => {
  const storedInsight = {
    insightId: "cop_live_ref_1",
    workspaceId: FICTIONAL_WS_ID,
    conversationId: "conv_live_5",
    demandSummary: { topic: "HelioBox 600" },
    proposal: {
      originalText: "La HelioBox 600 coûte 420 USD TTC et inclut un panneau solaire pliant de 100W avec recharge en 4 heures.",
      currentText: "La HelioBox 600 coûte 420 USD TTC et inclut un panneau solaire pliant de 100W avec recharge en 4 heures.",
      reformulationsCount: 0,
    },
    sources: [
      {
        citationId: "S1",
        title: "Catalogue Kits Solaires KivuTech 2026",
        excerpt: "La station portable HelioBox 600 dispose d'une batterie LiFePO4 de 600 Wh avec recharge solaire en 4 heures. Prix officiel : 420 USD TTC incluant un panneau pliant 100W.",
      },
    ],
  };

  const fakeRepo = {
    async findByInsightId() {
      return storedInsight;
    },
    async updateInsightById(_db, _ws, _conv, _id, updates) {
      storedInsight.proposal.currentText = updates["proposal.currentText"];
      storedInsight.proposal.reformulationsCount = updates["proposal.reformulationsCount"];
    },
  };

  const refRes = await reformulateCopilotProposal(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_5",
      insightId: "cop_live_ref_1",
      tone: "empathetic",
      userId: "agent_audit_1",
    },
    { db: {}, copilotRepository: fakeRepo, recordAuditFn: async () => {} }
  );

  assert.equal(refRes.generationOrigin, "CLOUDFLARE_AI");
  assert.equal(refRes.inferenceTrace.taskType, "REFORMULATION");
  assert.equal(refRes.inferenceTrace.model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.equal(refRes.inferenceTrace.status, "SUCCESS");
  assert.ok(refRes.reformulatedText.includes("420"));
  assert.ok(!/\[S\d+\]/i.test(refRes.reformulatedText));
  console.log(
    "[LIVE_PROOF:L5_REFORMULATION]",
    JSON.stringify({
      tone: refRes.tone,
      generationOrigin: refRes.generationOrigin,
      reformulatedText: refRes.reformulatedText,
      inferenceTrace: refRes.inferenceTrace,
    })
  );

  // Outage check: reformulation MUST throw 503 CLOUDFLARE_UNAVAILABLE (zero fake fallback!)
  await assert.rejects(
    () =>
      reformulateCopilotProposal(
        {
          workspaceId: FICTIONAL_WS_ID,
          conversationId: "conv_live_5",
          insightId: "cop_live_ref_1",
          tone: "concise",
          userId: "agent_audit_1",
        },
        {
          db: {},
          copilotRepository: fakeRepo,
          fetchImpl: async () => ({ ok: false, status: 503, async json() { return { success: false }; } }),
        }
      ),
    { code: "CLOUDFLARE_UNAVAILABLE" }
  );
});

test("L6. Accusé de réception : salutation générée par Cloudflare vs HOLDING_DRAFT sensible marqué DETERMINISTIC_POLICY", { skip: !HAS_LIVE_CF }, async () => {
  const deps = makeLiveDeps();

  // 6a. Salutation / accueil -> réel appel Cloudflare CONVERSATIONAL_GENERATION
  const greetRes = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_6a",
      messageId: "msg_live_6a",
      jobId: "job_live_6a",
      customerMessage: "Bonjour !",
      recentMessages: [],
    },
    deps
  );
  assert.equal(greetRes.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.equal(greetRes.trace.generationOrigin, "CLOUDFLARE_AI");
  assert.equal(greetRes.trace.inferenceCalls[0].taskType, "CONVERSATIONAL_GENERATION");
  assert.equal(greetRes.trace.inferenceCalls[0].model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  console.log(
    "[LIVE_PROOF:L6a_GREETING_CF]",
    JSON.stringify({
      generationOrigin: greetRes.trace.generationOrigin,
      reply: greetRes.proposal.currentText,
      inferenceCalls: greetRes.trace.inferenceCalls,
    })
  );

  // 6b. Accusé de réception sensible (remboursement) -> règle déterministe clairement identifiée (jamais présentée comme Cloudflare)
  const holdRes = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_6b",
      messageId: "msg_live_6b",
      jobId: "job_live_6b",
      customerMessage: "Je demande un remboursement immédiat de ma commande #CMD-500.",
      recentMessages: [],
    },
    deps
  );
  assert.equal(holdRes.decision.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.equal(holdRes.proposal.kind, "HOLDING_DRAFT");
  assert.equal(holdRes.trace.generationOrigin, "DETERMINISTIC_POLICY");
  assert.equal(holdRes.trace.inferenceCalls.length, 0);
  console.log(
    "[LIVE_PROOF:L6b_SENSITIVE_HOLDING_DETERMINISTIC]",
    JSON.stringify({
      status: holdRes.decision.status,
      proposalKind: holdRes.proposal.kind,
      generationOrigin: holdRes.trace.generationOrigin,
      holdingDraft: holdRes.proposal.currentText,
    })
  );
});

test("L7. Transfert humain : résumé interne généré RÉELLEMENT par Cloudflare + confirmation publique transactionnelle", { skip: !HAS_LIVE_CF }, async () => {
  let summaryTrace = null;
  const summary = await generateHandoffSummary(
    {
      customerMessage: "Ma commande #CMD-901 n'est toujours pas livrée à Lubumbashi et mon téléphone +243 82 999 00 11 est joignable.",
      recentMessages: [
        { senderType: "CUSTOMER", content: "J'ai un souci avec ma livraison." },
        { senderType: "AI", content: "Pourriez-vous préciser votre numéro de commande et votre ville ?" },
      ],
      handoffReasonLabel: "Suivi de commande spécifique nécessitant vérification interne",
      customerName: "Patrick Mbuyi",
    },
    { onSummaryTrace: (t) => { summaryTrace = t; } }
  );

  assert.ok(summary && summary.length > 30);
  assert.ok(summaryTrace, "Trace d'inférence Cloudflare attendue sur HANDOFF_SUMMARY");
  assert.equal(summaryTrace.generationOrigin, "CLOUDFLARE_AI");
  assert.equal(summaryTrace.taskType, "HANDOFF_SUMMARY");
  assert.equal(summaryTrace.model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.equal(summaryTrace.status, "SUCCESS");
  console.log(
    "[LIVE_PROOF:L7_HANDOFF_SUMMARY_CF]",
    JSON.stringify({
      summary,
      summaryTrace,
    })
  );
});

test("L8. Indisponibilité fournisseur Cloudflare (HTTP 503) : status UNAVAILABLE, generationOrigin='NONE', zéro réponse fabriquée", async () => {
  const deps = makeLiveDeps();
  const resDown = await runConversationCopilotAnalysis(
    {
      workspaceId: FICTIONAL_WS_ID,
      conversationId: "conv_live_8",
      messageId: "msg_live_8",
      jobId: "job_live_8",
      customerMessage: "Bonjour, quels sont vos horaires ?",
      recentMessages: [],
    },
    {
      ...deps,
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        headers: new Headers({ "cf-ray": "simulated-503" }),
        async json() {
          return { success: false, errors: [{ message: "Service Unavailable" }] };
        },
      }),
    }
  );

  assert.equal(resDown.decision.status, RAG_DECISION_STATUS.UNAVAILABLE);
  assert.equal(resDown.proposal.available, false);
  assert.equal(resDown.proposal.currentText, null);
  assert.equal(resDown.trace.generationOrigin, "NONE");
  console.log(
    "[LIVE_PROOF:L8_UNAVAILABLE]",
    JSON.stringify({
      status: resDown.decision.status,
      reasonCode: resDown.decision.reasonCode,
      generationOrigin: resDown.trace.generationOrigin,
      proposalAvailable: resDown.proposal.available,
    })
  );
});
