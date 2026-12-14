/**
 * ZALISK — Matrice de tests de fiabilisation du moteur conversationnel IA (Section 9)
 * Couvre les 5 axes obligatoires en modes COPILOT et CONTROLLED_AUTOMATION :
 *   A. Fiabilité documentaire (promesses commerciales, prix non doc, contradiction, doc fiable, insuffisant)
 *   B. Continuité conversationnelle (référence implicite, multi-produits ambigu, changement de sujet, suivi)
 *   C. Concurrence (2 messages simultanés, verrou distribué, retry après échec, expiration lock, obsolète)
 *   D. Intervention humaine (prise en charge mid-flight, désactivation IA, transfert, pause, réaffectation)
 *   E. Isolation et sécurité (2 entreprises distinctes, RBAC, absence absolue de [S1]/[S2] côté client)
 *
 * 100 % isolé en mémoire : aucun vrai client contacté, aucune écriture PostgreSQL/MongoDB/Redis de prod.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { COPILOT_AUTONOMY_MODES, RAG_DECISION_STATUS } from "../src/rag/ragConfig.js";
import { RAG_ERROR_CODES, RagError } from "../src/rag/ragErrors.js";
import {
  sanitizeClientFacingReply,
  validateCompanyContextAnswer,
  validateGroundedAnswer,
} from "../src/rag/groundingValidator.js";
import { answerWorkspaceQuestion } from "../src/rag/ragAnswerService.js";
import {
  detectConversationalMessage,
  extractDemandSummary,
  runConversationCopilotAnalysis,
} from "../src/rag/copilot/copilotService.js";
import { executeControlledAutomation } from "../src/rag/copilot/autoExecutionService.js";
import { buildCompanyContextPromptBlock } from "../src/services/companyContextService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  normalizeAiAutomationConfig,
  updateWorkspaceAiAutomationConfig,
} from "../src/services/aiAutomationConfigService.js";

function makeCompanyContext(workspaceId, name, activeEstablishments) {
  const ctx = {
    workspaceId,
    loadedAt: new Date().toISOString(),
    profile: {
      name,
      slug: name.toLowerCase().replace(/\s+/g, "-"),
      description: `${name} — Service commercial et support client.`,
      category: "Commerce & Services",
      address: "10 Avenue Centrale",
      city: "Dakar",
      country: "Sénégal",
      openingHours: "Lundi à Vendredi : 08h30–17h30",
      website: `https://${workspaceId}.example.com`,
      supportPhone: "+221 33 800 00 01",
      supportEmail: `support@${workspaceId}.example.com`,
      supportCategories: ["Livraison", "Produits", "Support"],
    },
    establishments: {
      activeCount: activeEstablishments.length,
      items: activeEstablishments,
    },
    cannedResponses: [],
    promptBlock: "",
  };
  ctx.promptBlock = buildCompanyContextPromptBlock(ctx);
  return ctx;
}

const WS_ALPHA_CTX = makeCompanyContext("ws_alpha", "Alpha Mobile", [
  {
    id: "est_a1",
    name: "Alpha Plateau",
    type: "HEADQUARTERS",
    typeLabel: "Siège social",
    isMain: true,
    address: "10 Avenue Centrale",
    city: "Dakar",
    country: "Sénégal",
    openingHours: "Lun–Ven 08h30–17h30",
    services: ["Vente", "SAV"],
  },
  {
    id: "est_a2",
    name: "Alpha Almadies",
    type: "BRANCH",
    typeLabel: "Agence",
    isMain: false,
    address: "Route des Almadies",
    city: "Dakar",
    country: "Sénégal",
    openingHours: "Lun–Sam 09h–18h",
    services: ["Retrait"],
  },
]);

const WS_BETA_CTX = makeCompanyContext("ws_beta", "Beta Logistics", [
  {
    id: "est_b1",
    name: "Entrepôt Beta Abidjan",
    type: "HEADQUARTERS",
    typeLabel: "Siège social",
    isMain: true,
    address: "Zone 4",
    city: "Abidjan",
    country: "Côte d'Ivoire",
    openingHours: "Lun–Ven 08h–16h",
    services: ["Fret"],
  },
]);

function createInMemoryCache() {
  const store = new Map();
  const prune = (key) => {
    const e = store.get(key);
    if (e && e.expiresAt && e.expiresAt < Date.now()) {
      store.delete(key);
      return null;
    }
    return e || null;
  };
  return {
    async get(key) {
      const e = prune(key);
      return e ? e.value : null;
    },
    async set(key, value, ttlSec = 300) {
      store.set(key, { value, expiresAt: ttlSec ? Date.now() + ttlSec * 1000 : null });
      return true;
    },
    async setNx(key, value = "1", ttlSec = 300) {
      if (prune(key)) return false;
      store.set(key, { value, expiresAt: ttlSec ? Date.now() + ttlSec * 1000 : null });
      return true;
    },
    async del(key) {
      store.delete(key);
      return true;
    },
    async acquireLock(key, ttlMs = 45_000) {
      if (prune(key)) return null;
      const token = `tok_${Math.random().toString(36).slice(2, 10)}`;
      store.set(key, { value: token, expiresAt: Date.now() + ttlMs });
      return token;
    },
    async releaseLock(key, token) {
      const e = prune(key);
      if (e && e.value === token) {
        store.delete(key);
        return true;
      }
      return false;
    },
    async withDistributedLock(key, { ttlMs = 45_000, waitTimeoutMs = 5_000, pollIntervalMs = 20 } = {}, fn) {
      const deadline = Date.now() + waitTimeoutMs;
      let token = null;
      while (Date.now() <= deadline) {
        token = await this.acquireLock(key, ttlMs);
        if (token) break;
        await new Promise((r) => setTimeout(r, pollIntervalMs));
      }
      if (!token) {
        const err = new Error(`Lock timeout on ${key}`);
        err.code = "DISTRIBUTED_LOCK_TIMEOUT";
        err.retryable = true;
        throw err;
      }
      try {
        return await fn();
      } finally {
        await this.releaseLock(key, token);
      }
    },
    _store: store,
  };
}

function createIsolatedHarness({
  workspaceId = "ws_alpha",
  companyContext = WS_ALPHA_CTX,
  autonomyMode = COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
  kbPassages = [],
  fetchImpl = null,
  ragGenerateFn = null,
  initialConv = {},
  liveConfigProvider = null,
  failFirstMsgCreate = false,
} = {}) {
  const aiConfig = normalizeAiAutomationConfig({
    ...DEFAULT_AI_AUTOMATION_CONFIG,
    autonomyMode,
    confidenceThreshold: 0.62,
  });

  const convState = {
    id: `conv_${Math.random().toString(36).slice(2, 8)}`,
    workspaceId,
    status: "ACTIVE",
    assignedAgentId: null,
    customerName: "Moussa Diop",
    category: "Produits",
    aiPaused: false,
    aiPausedReason: null,
    aiAutoReplyCount: 0,
    aiClarificationCount: 0,
    aiDiagnosticSent: false,
    ...initialConv,
  };

  const messages = [];
  const publicEvents = [];
  const audits = [];
  const cache = createInMemoryCache();
  const insightsStore = new Map();
  let createFailBudget = failFirstMsgCreate ? 1 : 0;

  const prisma = {
    conversation: {
      async findFirst({ where }) {
        if (where.id === convState.id && where.workspaceId === convState.workspaceId) {
          return { ...convState };
        }
        return null;
      },
      async update({ where, data }) {
        if (where.id === convState.id) {
          Object.assign(convState, data);
          return { ...convState };
        }
        return null;
      },
    },
    conversationMessage: {
      async create({ data }) {
        if (createFailBudget > 0) {
          createFailBudget -= 1;
          const err = new Error("Simulated transient PostgreSQL error");
          err.retryable = true;
          throw err;
        }
        const msg = {
          id: `msg_out_${messages.length + 1}`,
          createdAt: new Date(Date.now() + messages.length),
          ...data,
        };
        messages.push(msg);
        return msg;
      },
      async findFirst({ where, orderBy }) {
        let filtered = messages.filter((m) => {
          if (where.id && String(m.id) !== String(where.id)) return false;
          if (where.conversationId && m.conversationId !== where.conversationId) return false;
          if (where.senderType && m.senderType !== where.senderType) return false;
          if (where.isInternalNote !== undefined && Boolean(m.isInternalNote) !== Boolean(where.isInternalNote)) {
            return false;
          }
          if (where.createdAt?.gte && new Date(m.createdAt).getTime() < new Date(where.createdAt.gte).getTime()) {
            return false;
          }
          return true;
        });
        if (orderBy?.createdAt === "desc") {
          filtered = filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        }
        return filtered[0] || null;
      },
    },
    membership: {
      async findMany() {
        return [{ userId: "owner_1" }];
      },
    },
  };

  const retrieveFn = async ({ workspaceId: reqWs, question }) => {
    // Enforce strict multi-tenant isolation in retrieval
    const matching = kbPassages.filter((p) => {
      if (p.workspaceId !== reqWs) return false;
      const q = String(question || "").toLowerCase();
      return p.keywords.some((kw) => q.includes(kw));
    });
    return {
      passages: matching,
      embeddingLatencyMs: 5,
      searchLatencyMs: 4,
    };
  };

  const answerWorkspaceQuestionFn = (input, extraDeps = {}) =>
    answerWorkspaceQuestion(input, {
      ...extraDeps,
      retrieveFn,
      generateFn: ragGenerateFn,
    });

  const copilotRepository = {
    async findByMessageId(_db, _ws, _conv, msgId) {
      return insightsStore.get(msgId) || null;
    },
    async upsertInsight(_db, doc) {
      const merged = { ...(insightsStore.get(doc.messageId) || {}), ...doc };
      insightsStore.set(doc.messageId, merged);
      return merged;
    },
  };

  async function sendCustomerMessage(messageId, text, { runAutomation = autonomyMode === COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION, onAfterAnalysis = null } = {}) {
    const incoming = {
      id: messageId,
      conversationId: convState.id,
      senderType: "CUSTOMER",
      content: text,
      isInternalNote: false,
      createdAt: new Date(Date.now() + messages.length * 10),
    };
    messages.push(incoming);

    const recentMessages = messages.map((m) => ({
      id: m.id,
      senderType: m.senderType,
      content: m.content,
      createdAt: m.createdAt,
    }));

    const insight = await runConversationCopilotAnalysis(
      {
        workspaceId,
        conversationId: convState.id,
        messageId,
        jobId: `job_${messageId}`,
        customerMessage: text,
        conversationCategory: convState.category,
        recentMessages,
      },
      {
        ragEnabled: true,
        visionEnabled: true,
        enableResponseCache: false,
        db: {},
        copilotRepository,
        visionRepository: { findByAttachmentId: async () => null, listByConversation: async () => [] },
        aiConfig,
        companyContext,
        answerWorkspaceQuestionFn,
        fetchImpl,
        accountId: "test_acc",
        apiToken: "test_tok",
        recordAuditFn: async (_p, payload) => audits.push(payload),
      }
    );

    if (typeof onAfterAnalysis === "function") {
      await onAfterAnalysis({ convState, messages, insight });
    }

    const beforePublic = publicEvents.length;
    let autoRes = null;
    if (runAutomation) {
      autoRes = await executeControlledAutomation(
        {
          workspaceId,
          conversationId: convState.id,
          messageId,
          customerMessage: text,
          recentMessages,
          insight,
          wsAiConfig: aiConfig,
        },
        {
          prisma,
          cacheService: cache,
          skipMongoUpdate: true,
          invalidateWorkspaceDataCacheFn: async () => {},
          getWorkspaceAiAutomationConfigFn: liveConfigProvider || undefined,
          fetchImpl,
          accountId: "test_acc",
          apiToken: "test_tok",
          runWithAssignmentLockFn: async (_ws, _arg, fn) => fn(prisma),
          assignConversationFn: async ({ conversationId: cId, workspaceId: wId }) => {
            convState.assignedAgentId = "agent_1";
            return { assigned: true, conversationId: cId, workspaceId: wId, agentId: "agent_1", agentName: "Awa Ndiaye" };
          },
          publishPublicChatEventFn: async (convId, payload) => publicEvents.push({ convId, payload }),
          publishPulseEventFn: async () => {},
          createAndDispatchNotificationFn: async () => {},
          recordAuditFn: async (_p, payload) => audits.push(payload),
        }
      );
    }

    const emittedToCustomer = publicEvents
      .slice(beforePublic)
      .filter((e) => e.payload?.type === "MESSAGE_CREATED")
      .map((e) => e.payload.content);

    return { insight, autoRes, emittedToCustomer };
  }

  return { convState, messages, publicEvents, audits, cache, prisma, sendCustomerMessage, aiConfig };
}

// ============================================================================
// A. FIABILITÉ DOCUMENTAIRE
// ============================================================================
test("A1. Promesse commerciale absente des sources bloquée sur COMPANY_CONTEXT_ANSWER (Copilote & Automatique)", async () => {
  const hallucinatedFetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "cf-ray": "ray-a1" }),
    async json() {
      return {
        success: true,
        result: {
          response: JSON.stringify({
            decision: "ANSWER",
            reply:
              "Alpha Mobile offre une garantie satisfait ou remboursé de 30 jours, une remise de 20% et la livraison gratuite sous 2 heures.",
            reason: "Test promesse inventée",
            groundedInCompanyData: true,
          }),
          usage: { prompt_tokens: 100, completion_tokens: 35, total_tokens: 135 },
        },
      };
    },
  });

  const h = createIsolatedHarness({ fetchImpl: hallucinatedFetch });
  const { insight, autoRes, emittedToCustomer } = await h.sendCustomerMessage(
    "m_a1",
    "Avez-vous une garantie ou une remise ?"
  );

  assert.equal(insight.decision.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.equal(insight.proposal.available, false);
  assert.equal(autoRes.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.ok(!emittedToCustomer.join(" ").includes("30 jours"));
  assert.ok(!emittedToCustomer.join(" ").includes("20%"));
  assert.ok(!emittedToCustomer.join(" ").includes("gratuite"));
});

test("A2. Prix non documenté ou promesse non présente dans un chunk RAG rejeté par validateGroundedAnswer", () => {
  const context = {
    sourceMap: new Map([
      [
        "S1",
        {
          citationId: "S1",
          sourceId: "src_1",
          title: "Fiche Produit",
          version: 1,
          content: "Le Galaxy S24 est doté d'un écran AMOLED 6.2 pouces.",
          excerpt: "Le Galaxy S24 est doté d'un écran AMOLED 6.2 pouces.",
        },
      ],
    ]),
  };

  const priceCheck = validateGroundedAnswer({
    question: "Quel est le prix du Galaxy S24 ?",
    context,
    generation: {
      answer: "Le Galaxy S24 coûte 450 000 FCFA avec livraison gratuite [S1].",
      citedSourceIds: ["S1"],
    },
  });
  assert.equal(priceCheck.grounded, false);
  assert.equal(priceCheck.reasonCode, "UNSUPPORTED_NUMERIC_CLAIM");

  const warrantyCheck = validateGroundedAnswer({
    question: "Quelle est la garantie ?",
    context,
    generation: {
      answer: "Le Galaxy S24 bénéficie d'une garantie commerciale incluse avec retour gratuit [S1].",
      citedSourceIds: ["S1"],
    },
  });
  assert.equal(warrantyCheck.grounded, false);
  assert.equal(warrantyCheck.reasonCode, "UNSUPPORTED_COMMERCIAL_CLAIM");
});

test("A3. Deux sources contradictoires déclenchent un relais humain (zéro réponse inventée)", async () => {
  const contradictoryPassages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["retour", "delai"],
      chunkId: "c1",
      sourceId: "src_old",
      title: "CGV 2024",
      version: 1,
      content: "Le délai de retour est de 7 jours après réception de la commande.",
      finalScore: 0.88,
      vectorScore: 0.87,
      textScore: 0.89,
    },
    {
      workspaceId: "ws_alpha",
      keywords: ["retour", "delai"],
      chunkId: "c2",
      sourceId: "src_new",
      title: "CGV 2026",
      version: 2,
      content: "Le délai de retour est de 30 jours après réception de la commande.",
      finalScore: 0.89,
      vectorScore: 0.88,
      textScore: 0.9,
    },
  ];

  const h = createIsolatedHarness({ kbPassages: contradictoryPassages });
  const { insight, autoRes } = await h.sendCustomerMessage("m_a3", "Quel est votre délai de retour ?");

  assert.equal(insight.decision.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.equal(autoRes.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(h.convState.aiPaused, true);
});

test("A4. Information documentée fiable + nombre d'agences exact validés, et marqueur [S1] nettoyé côté client", async () => {
  const passages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["livraison", "dakar"],
      chunkId: "c_deliv",
      sourceId: "src_deliv",
      title: "Livraison 2026",
      version: 1,
      content: "La livraison standard à Dakar s'effectue en 24 à 48 heures ouvrées.",
      finalScore: 0.92,
      vectorScore: 0.91,
      textScore: 0.92,
    },
  ];

  const ragGenerateFn = async () => ({
    answer: "La livraison standard à Dakar s'effectue en 24 à 48 heures ouvrées [S1].",
    citedSourceIds: ["S1"],
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    usage: { promptTokens: 120, completionTokens: 25, totalTokens: 145 },
    requestId: "ray-a4",
    generationLatencyMs: 32,
    inferenceTrace: {
      provider: "cloudflare-workers-ai",
      taskType: "GENERATION",
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      status: "SUCCESS",
      calledAt: new Date().toISOString(),
      latencyMs: 32,
      usage: { promptTokens: 120, completionTokens: 25, totalTokens: 145 },
      requestId: "ray-a4",
    },
  });

  const h = createIsolatedHarness({ kbPassages: passages, ragGenerateFn });
  const { insight, autoRes, emittedToCustomer } = await h.sendCustomerMessage(
    "m_a4",
    "Quel est le délai de livraison à Dakar ?"
  );

  assert.equal(insight.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.equal(insight.sources.length, 1);
  assert.equal(autoRes.action, "AUTO_SEND_REPLY");
  assert.equal(emittedToCustomer.length, 1);
  assert.ok(!/\[S\d+\]/i.test(emittedToCustomer[0]), "Le marqueur [S1] ne doit jamais apparaître au client");
  assert.ok(!/\[S\d+\]/i.test(insight.proposal.currentText), "Le brouillon Copilote ne doit pas injecter [S1]");
  assert.equal(insight.trace.inferenceCalls.length, 1);
  assert.equal(insight.trace.inferenceCalls[0].model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");

  // Also test agency count mismatch rejection in validateCompanyContextAnswer
  const badAgencyCount = validateCompanyContextAnswer({
    reply: "Alpha Mobile dispose de 5 agences actives à Dakar.",
    companyContextBlock: WS_ALPHA_CTX.promptBlock,
    expectedActiveEstablishments: 2,
  });
  assert.equal(badAgencyCount.valid, false);
  assert.equal(badAgencyCount.reasonCode, "UNSUPPORTED_ESTABLISHMENT_COUNT");
});

// ============================================================================
// B. CONTINUITÉ CONVERSATIONNELLE
// ============================================================================
test("B1. Question suivie d'une référence implicite ('Et son prix ?') résolue via le contexte du tour 1", async () => {
  const passages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["tecno", "camon", "telephone", "téléphone"],
      chunkId: "c_tel_1",
      sourceId: "src_cat",
      title: "Catalogue Smartphones 2026",
      version: 1,
      content: "Le Tecno Camon 30 Pro est disponible en boutique au prix officiel de 215 000 FCFA.",
      finalScore: 0.91,
      vectorScore: 0.9,
      textScore: 0.92,
    },
  ];

  const ragGenerateFn = async ({ question }) => {
    const q = question.toLowerCase();
    if (q.includes("tecno") || q.includes("camon")) {
      return {
        answer: "Le Tecno Camon 30 Pro est proposé au prix officiel de 215 000 FCFA [S1].",
        citedSourceIds: ["S1"],
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      };
    }
    return { answer: null, citedSourceIds: [], statusHint: "HUMAN_HANDOFF" };
  };

  const contextFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body || "{}");
    const sys = body.messages?.[0]?.content || "";
    if (sys.includes("résolution de contexte")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "cf-ray": "ray-b1-ctx" }),
        async json() {
          return {
            success: true,
            result: {
              response: JSON.stringify({
                standaloneQuery: "Quel est le prix du Tecno Camon 30 Pro ?",
                isFollowUp: true,
                topicChanged: false,
                isAmbiguous: false,
                clarificationQuestion: null,
              }),
            },
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "cf-ray": "ray-b1" }),
      async json() {
        return { success: true, result: { response: JSON.stringify({ decision: "HANDOFF", reply: "" }) } };
      },
    };
  };

  const h = createIsolatedHarness({ kbPassages: passages, ragGenerateFn, fetchImpl: contextFetch });
  const t1 = await h.sendCustomerMessage("m_b1_1", "Parlez-moi du téléphone Tecno Camon 30 Pro");
  assert.equal(t1.autoRes.action, "AUTO_SEND_REPLY");

  const t2 = await h.sendCustomerMessage("m_b1_2", "Et son prix ?");
  assert.equal(t2.insight.decision.status, RAG_DECISION_STATUS.ANSWERED);
  assert.equal(t2.autoRes.action, "AUTO_SEND_REPLY");
  assert.ok(t2.emittedToCustomer[0].includes("215 000 FCFA"));
  assert.ok(!/\[S\d+\]/.test(t2.emittedToCustomer[0]));
  assert.equal(t2.insight.trace.contextResolution.isFollowUp, true);
});

test("B2. Référence ambiguë entre plusieurs produits déclenche NEEDS_CLARIFICATION (jamais de supposition)", async () => {
  const passages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["téléphones", "telephones", "disponibles"],
      chunkId: "c_phones",
      sourceId: "src_cat",
      title: "Catalogue",
      version: 1,
      content: "Nous proposons deux téléphones : le Tecno Camon 30 (215 000 FCFA) et le Samsung A55 (265 000 FCFA).",
      finalScore: 0.9,
      vectorScore: 0.9,
      textScore: 0.9,
    },
  ];

  const ragGenerateFn = async () => ({
    answer: "Nous proposons actuellement le Tecno Camon 30 et le Samsung A55 [S1].",
    citedSourceIds: ["S1"],
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  });

  const ambiguousFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body || "{}");
    const sys = body.messages?.[0]?.content || "";
    if (sys.includes("résolution de contexte")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "cf-ray": "ray-b2" }),
        async json() {
          return {
            success: true,
            result: {
              response: JSON.stringify({
                standaloneQuery: "Et son prix ?",
                isFollowUp: true,
                topicChanged: false,
                isAmbiguous: true,
                clarificationQuestion:
                  "Souhaitez-vous connaître le prix du Tecno Camon 30 ou du Samsung A55 ?",
              }),
            },
          };
        },
      };
    }
    return { ok: false, status: 500, async json() { return {}; } };
  };

  const h = createIsolatedHarness({ kbPassages: passages, ragGenerateFn, fetchImpl: ambiguousFetch });
  await h.sendCustomerMessage("m_b2_1", "Quels sont vos téléphones disponibles ?");
  const t2 = await h.sendCustomerMessage("m_b2_2", "Et son prix ?");

  assert.equal(t2.insight.decision.status, RAG_DECISION_STATUS.NEEDS_CLARIFICATION);
  assert.equal(t2.insight.decision.reasonCode, "CONTEXT_AMBIGUOUS_REFERENCE");
  assert.equal(t2.autoRes.action, "AUTO_SEND_CLARIFICATION");
  assert.ok(t2.emittedToCustomer[0].includes("Tecno Camon 30"));
  assert.ok(t2.emittedToCustomer[0].includes("Samsung A55"));
});

test("B3. Changement de sujet détecté (ne mélange pas deux demandes distinctes)", async () => {
  const topicSwitchFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body || "{}");
    const sys = body.messages?.[0]?.content || "";
    if (sys.includes("résolution de contexte")) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "cf-ray": "ray-b3-ctx" }),
        async json() {
          return {
            success: true,
            result: {
              response: JSON.stringify({
                standaloneQuery: "Quels sont vos horaires ?",
                isFollowUp: false,
                topicChanged: true,
                isAmbiguous: false,
                clarificationQuestion: null,
              }),
            },
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "cf-ray": "ray-b3-agent" }),
      async json() {
        return {
          success: true,
          result: {
            response: JSON.stringify({
              decision: "ANSWER",
              reply: "Nos horaires d'ouverture sont du lundi au vendredi de 08h30 à 17h30.",
              reason: "Horaires PostgreSQL",
              groundedInCompanyData: true,
            }),
          },
        };
      },
    };
  };

  const h = createIsolatedHarness({ fetchImpl: topicSwitchFetch });
  h.messages.push({
    id: "m_b3_prev",
    conversationId: h.convState.id,
    senderType: "CUSTOMER",
    content: "Je cherche un téléphone Tecno",
    isInternalNote: false,
    createdAt: new Date(Date.now() - 5000),
  });

  const t2 = await h.sendCustomerMessage("m_b3_2", "Quels sont vos horaires ?");
  assert.equal(t2.insight.trace.contextResolution.topicChanged, true);
  assert.equal(t2.autoRes.action, "AUTO_SEND_REPLY");
  assert.ok(t2.emittedToCustomer[0].includes("08h30"));
});

// ============================================================================
// C. CONCURRENCE, VERROU DISTRIBUÉ, RETRY ET RÉPONSE OBSOLÈTE
// ============================================================================
test("C1. Deux messages rapides consécutifs : l'ancien est invalidé (SUPERSEDED_BY_NEWER_MESSAGE), zéro double réponse", async () => {
  const passages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["livraison", "dakar"],
      chunkId: "c1",
      sourceId: "src_1",
      title: "Livraison",
      version: 1,
      content: "Livraison à Dakar sous 24 à 48 heures ouvrées.",
      finalScore: 0.92,
      vectorScore: 0.91,
      textScore: 0.92,
    },
  ];
  const ragGenerateFn = async () => ({
    answer: "La livraison à Dakar s'effectue sous 24 à 48 heures ouvrées [S1].",
    citedSourceIds: ["S1"],
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  });

  const h = createIsolatedHarness({ kbPassages: passages, ragGenerateFn });

  // Simulate msg1 analyzed, then msg2 arrives BEFORE msg1 finishes sending!
  const res1 = await h.sendCustomerMessage("m_c1_1", "Livraison à Dakar ?", {
    onAfterAnalysis: async ({ messages, convState }) => {
      messages.push({
        id: "m_c1_2",
        conversationId: convState.id,
        senderType: "CUSTOMER",
        content: "Et aussi pour les Almadies ?",
        isInternalNote: false,
        createdAt: new Date(Date.now() + 500),
      });
    },
  });

  assert.equal(res1.autoRes.executed, false);
  assert.equal(res1.autoRes.action, "SUPERSEDED_BY_NEWER_MESSAGE");
  assert.equal(res1.emittedToCustomer.length, 0);
});

test("C2. Verrou distribué par conversation sérialise les jobs d'une même conversation et libère après panne/TTL", async () => {
  const cache = createInMemoryCache();
  const order = [];

  await Promise.all([
    cache.withDistributedLock("zalisk:conv_ai_lock:ws_alpha:conv_1", { ttlMs: 2000, waitTimeoutMs: 2000, pollIntervalMs: 10 }, async () => {
      order.push("start_1");
      await new Promise((r) => setTimeout(r, 40));
      order.push("end_1");
    }),
    cache.withDistributedLock("zalisk:conv_ai_lock:ws_alpha:conv_1", { ttlMs: 2000, waitTimeoutMs: 2000, pollIntervalMs: 10 }, async () => {
      order.push("start_2");
      order.push("end_2");
    }),
  ]);

  assert.deepEqual(order, ["start_1", "end_1", "start_2", "end_2"]);

  // Simulate worker crash holding a short TTL lock -> next worker acquires after expiry (no permanent deadlock)
  await cache.acquireLock("zalisk:conv_ai_lock:ws_alpha:conv_crash", 40);
  await new Promise((r) => setTimeout(r, 60));
  const recovered = await cache.acquireLock("zalisk:conv_ai_lock:ws_alpha:conv_crash", 2000);
  assert.ok(recovered, "Le verrou expiré après crash d'un worker doit pouvoir être repris");
});

test("C3. Retry après échec transitoire DB : le verrou idempotence est libéré sur erreur puis réussi au retry sans double envoi", async () => {
  const passages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["livraison", "dakar"],
      chunkId: "c1",
      sourceId: "src_1",
      title: "Livraison",
      version: 1,
      content: "Livraison à Dakar sous 24 à 48 heures ouvrées.",
      finalScore: 0.92,
      vectorScore: 0.91,
      textScore: 0.92,
    },
  ];
  const ragGenerateFn = async () => ({
    answer: "Livraison à Dakar sous 24 à 48 heures ouvrées [S1].",
    citedSourceIds: ["S1"],
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  });

  const h = createIsolatedHarness({ kbPassages: passages, ragGenerateFn, failFirstMsgCreate: true });

  // Attempt 1 fails with transient PostgreSQL error -> must throw (for BullMQ retry) AND release dedupe lock!
  await assert.rejects(
    () => h.sendCustomerMessage("m_c3_1", "Livraison à Dakar ?"),
    /Simulated transient PostgreSQL error/
  );

  // Attempt 2 (retry of SAME messageId) must succeed!
  const retryInsight = {
    insightId: "cop_retry_1",
    decision: { status: RAG_DECISION_STATUS.ANSWERED, requiresHuman: false, reasonCode: "GROUNDED_ANSWER" },
    proposal: {
      kind: "REPLY_DRAFT",
      isGroundedInDocs: true,
      currentText: "Livraison à Dakar sous 24 à 48 heures ouvrées.",
      clientSafeText: "Livraison à Dakar sous 24 à 48 heures ouvrées.",
    },
    visionAttachments: [],
  };
  const retryRes = await executeControlledAutomation(
    {
      workspaceId: "ws_alpha",
      conversationId: h.convState.id,
      messageId: "m_c3_1",
      customerMessage: "Livraison à Dakar ?",
      insight: retryInsight,
      wsAiConfig: h.aiConfig,
    },
    {
      prisma: h.prisma,
      cacheService: h.cache,
      skipMongoUpdate: true,
      invalidateWorkspaceDataCacheFn: async () => {},
      publishPublicChatEventFn: async (convId, payload) => h.publicEvents.push({ convId, payload }),
      publishPulseEventFn: async () => {},
      recordAuditFn: async () => {},
    }
  );
  assert.equal(retryRes.executed, true);
  assert.equal(retryRes.action, "AUTO_SEND_REPLY");

  // Attempt 3 (duplicate delivery of ALREADY succeeded messageId) must be blocked!
  const dupRes = await executeControlledAutomation(
    {
      workspaceId: "ws_alpha",
      conversationId: h.convState.id,
      messageId: "m_c3_1",
      customerMessage: "Livraison à Dakar ?",
      insight: retryInsight,
      wsAiConfig: h.aiConfig,
    },
    {
      prisma: h.prisma,
      cacheService: h.cache,
      skipMongoUpdate: true,
      invalidateWorkspaceDataCacheFn: async () => {},
      publishPublicChatEventFn: async (convId, payload) => h.publicEvents.push({ convId, payload }),
      publishPulseEventFn: async () => {},
      recordAuditFn: async () => {},
    }
  );
  assert.equal(dupRes.executed, false);
  assert.equal(dupRes.action, "DUPLICATE_PREVENTED");
});

// ============================================================================
// D. INTERVENTION HUMAINE
// ============================================================================
test("D1. Prise en charge humaine, désactivation IA ou changement d'affectation pendant la génération bloque l'envoi", async () => {
  const passages = [
    {
      workspaceId: "ws_alpha",
      keywords: ["livraison", "dakar"],
      chunkId: "c1",
      sourceId: "src_1",
      title: "Livraison",
      version: 1,
      content: "Livraison à Dakar sous 24 à 48 heures ouvrées.",
      finalScore: 0.92,
      vectorScore: 0.91,
      textScore: 0.92,
    },
  ];
  const ragGenerateFn = async () => ({
    answer: "Livraison à Dakar sous 24 à 48 heures ouvrées [S1].",
    citedSourceIds: ["S1"],
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  });

  // Case 1: Human replies mid-flight (aiPaused = true)
  const h1 = createIsolatedHarness({ kbPassages: passages, ragGenerateFn });
  const r1 = await h1.sendCustomerMessage("m_d1", "Livraison à Dakar ?", {
    onAfterAnalysis: async ({ convState }) => {
      convState.aiPaused = true;
      convState.aiPausedReason = "HUMAN_TAKEOVER";
    },
  });
  assert.equal(r1.autoRes.executed, false);
  assert.equal(r1.autoRes.action, "PAUSED_BY_HUMAN");
  assert.equal(r1.emittedToCustomer.length, 0);

  // Case 2: Workspace disables/suspends AI mid-flight
  let liveSuspended = false;
  const h2 = createIsolatedHarness({
    kbPassages: passages,
    ragGenerateFn,
    liveConfigProvider: async () => ({
      ...DEFAULT_AI_AUTOMATION_CONFIG,
      autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
      automationGuards: { ...DEFAULT_AI_AUTOMATION_CONFIG.automationGuards, agentSuspended: liveSuspended },
    }),
  });
  const r2 = await h2.sendCustomerMessage("m_d2", "Livraison à Dakar ?", {
    onAfterAnalysis: async () => {
      liveSuspended = true;
    },
  });
  assert.equal(r2.autoRes.executed, false);
  assert.equal(r2.autoRes.action, "AI_DISABLED_DURING_GENERATION");
  assert.equal(r2.emittedToCustomer.length, 0);

  // Case 3: Human advisor assigned right after initial read (assignment drift!)
  const h3 = createIsolatedHarness({ kbPassages: passages, ragGenerateFn });
  let firstFind = true;
  const origFindFirst = h3.prisma.conversation.findFirst;
  h3.prisma.conversation.findFirst = async (args) => {
    const res = await origFindFirst(args);
    if (!firstFind && res) {
      return { ...res, assignedAgentId: "agent_manual_99" };
    }
    firstFind = false;
    return res;
  };
  const r3 = await h3.sendCustomerMessage("m_d3", "Livraison à Dakar ?");
  assert.equal(r3.autoRes.executed, false);
  assert.equal(r3.autoRes.action, "ASSIGNMENT_CHANGED_DURING_GENERATION");
  assert.equal(r3.emittedToCustomer.length, 0);
});

// ============================================================================
// E. ISOLATION, INTENTION PAIEMENT, RBAC & ZERO FALLBACK CLOUDFLARE DOWN
// ============================================================================
test("E1. Isolation stricte entre 2 entreprises + RBAC + question moyens de paiement ≠ preuve de paiement", async () => {
  const passages = [
    {
      workspaceId: "ws_beta",
      keywords: ["fret", "abidjan", "tarif"],
      chunkId: "c_beta",
      sourceId: "src_beta",
      title: "Tarifs Beta Confidentiels",
      version: 1,
      content: "Le fret Abidjan Beta Logistics est facturé 95 000 FCFA.",
      finalScore: 0.95,
      vectorScore: 0.95,
      textScore: 0.95,
    },
  ];

  // Alpha asks about Beta's confidential pricing -> must NEVER access ws_beta chunks
  const alphaFetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "cf-ray": "ray-e1" }),
    async json() {
      return {
        success: true,
        result: {
          response: JSON.stringify({
            decision: "HANDOFF",
            reply: "",
            reason: "Information non disponible chez Alpha Mobile.",
          }),
        },
      };
    },
  });

  const hAlpha = createIsolatedHarness({
    workspaceId: "ws_alpha",
    companyContext: WS_ALPHA_CTX,
    kbPassages: passages,
    fetchImpl: alphaFetch,
  });
  const res = await hAlpha.sendCustomerMessage("m_e1", "Quel est votre tarif fret Abidjan ?");
  assert.equal(res.insight.decision.status, RAG_DECISION_STATUS.HUMAN_HANDOFF);
  assert.ok(!res.emittedToCustomer.join(" ").includes("95 000"));
  assert.ok(!res.emittedToCustomer.join(" ").includes("Beta"));

  // Informational payment-methods question must NOT trigger false-positive "justificatif reçu"
  const demandPaymentInfo = extractDemandSummary({
    customerMessage: "Acceptez-vous les paiements par Wave ou carte bancaire ?",
    visionAnalyses: [],
  });
  assert.equal(demandPaymentInfo.categoryKey, "general_info");
  assert.equal(demandPaymentInfo.intentCode, "INFO_MOYENS_PAIEMENT");

  // Negated "ok je comprends pas" must NOT match THANKS_OR_CLOSING
  assert.equal(detectConversationalMessage("ok je comprends pas"), null);

  // Sanitizer strips every internal marker variant cleanly
  assert.equal(
    sanitizeClientFacingReply("Délai de 24h [S1] à Dakar [S1, S2] (Source 1)."),
    "Délai de 24h à Dakar."
  );

  // RBAC: MANAGER cannot activate CONTROLLED_AUTOMATION; OWNER cannot unlock ADVANCED_AUTONOMY
  const mockDb = {
    workspace: {
      async findUnique() {
        return { id: "ws_alpha", aiAutomationConfig: DEFAULT_AI_AUTOMATION_CONFIG };
      },
      async update({ data }) {
        return { id: "ws_alpha", ...data };
      },
    },
  };
  await assert.rejects(
    () =>
      updateWorkspaceAiAutomationConfig(
        "ws_alpha",
        { autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION },
        { userRole: "MANAGER", db: mockDb, cache: { del: async () => {} } }
      ),
    { code: "AUTONOMY_MODE_FORBIDDEN" }
  );
  await assert.rejects(
    () =>
      updateWorkspaceAiAutomationConfig(
        "ws_alpha",
        { autonomyMode: COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY },
        { userRole: "OWNER", db: mockDb, cache: { del: async () => {} } }
      ),
    { code: "AUTONOMY_MODE_LOCKED" }
  );
});

test("E2. Panne Cloudflare (HTTP 503) : ZÉRO fallback vers une réponse préenregistrée (même sur salutation)", async () => {
  const downFetch = async () => ({
    ok: false,
    status: 503,
    headers: new Headers({ "cf-ray": "ray-down" }),
    async json() {
      return { success: false, errors: [{ message: "Service Unavailable" }] };
    },
  });

  const hCopilot = createIsolatedHarness({
    autonomyMode: COPILOT_AUTONOMY_MODES.COPILOT,
    fetchImpl: downFetch,
  });
  const resGreet = await hCopilot.sendCustomerMessage("m_e2_greet", "Bonjour !");
  assert.equal(resGreet.insight.decision.status, RAG_DECISION_STATUS.UNAVAILABLE);
  assert.equal(resGreet.insight.proposal.available, false);
  assert.equal(resGreet.insight.proposal.currentText, null);
  assert.equal(resGreet.emittedToCustomer.length, 0);

  const hAuto = createIsolatedHarness({
    autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
    fetchImpl: downFetch,
  });
  const resAuto = await hAuto.sendCustomerMessage("m_e2_auto", "Bonjour !");
  assert.equal(resAuto.insight.decision.status, RAG_DECISION_STATUS.UNAVAILABLE);
  assert.equal(resAuto.autoRes.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(hAuto.convState.aiPaused, true);
});
