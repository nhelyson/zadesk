import test from "node:test";
import assert from "node:assert/strict";
import { COPILOT_AUTONOMY_MODES, RAG_DECISION_STATUS } from "../src/rag/ragConfig.js";
import {
  getCompanyBusinessContext,
  buildCompanyContextPromptBlock,
} from "../src/services/companyContextService.js";
import { runConversationCopilotAnalysis } from "../src/rag/copilot/copilotService.js";
import { executeControlledAutomation } from "../src/rag/copilot/autoExecutionService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  normalizeAiAutomationConfig,
} from "../src/services/aiAutomationConfigService.js";

function buildMockPrismaForWorkspaces() {
  const workspaces = {
    ws_alpha: {
      id: "ws_alpha",
      name: "Alpha Telecom",
      slug: "alpha-telecom",
      description: "Opérateur fibre optique et téléphonie d'entreprise au Congo.",
      category: "Technologie et informatique",
      website: "https://alphatelecom.cg",
      supportPhone: "+242 06 100 20 30",
      supportEmail: "support@alphatelecom.cg",
      address: "12 Avenue de la Paix",
      city: "Brazzaville",
      country: "Congo",
      openingHours: "Lun–Ven 08h00–18h00, Sam 09h00–13h00",
      businessHours: null,
      supportCategories: ["Fibre optique", "Téléphonie", "Facturation"],
      cannedResponses: [
        { title: "Délai d'installation", category: "Technique", content: "Installation fibre sous 72h ouvrées après validation." },
      ],
    },
    ws_beta: {
      id: "ws_beta",
      name: "Beta Boutique",
      slug: "beta-boutique",
      description: null,
      category: "Commerce et boutique",
      website: null,
      supportPhone: null,
      supportEmail: null,
      address: "5 Rue du Marché",
      city: "Pointe-Noire",
      country: "Congo",
      openingHours: null,
      businessHours: null,
      supportCategories: [],
      cannedResponses: [],
    },
  };

  const establishments = [
    {
      id: "est_1",
      workspaceId: "ws_alpha",
      name: "Agence Centre-Ville",
      type: "HEADQUARTERS",
      description: "Accueil clients et SAV principal",
      isMain: true,
      isActive: true,
      isPublic: true,
      address: "12 Avenue de la Paix",
      city: "Brazzaville",
      country: "Congo",
      phone: "+242 06 100 20 31",
      openingHours: "Lun–Ven 08h00–18h00",
      services: ["Abonnement", "SAV"],
    },
    {
      id: "est_2",
      workspaceId: "ws_alpha",
      name: "Agence Pointe-Noire Port",
      type: "BRANCH",
      description: "Agence commerciale littoral",
      isMain: false,
      isActive: true,
      isPublic: true,
      address: "44 Boulevard Loango",
      city: "Pointe-Noire",
      country: "Congo",
      phone: "+242 06 100 20 32",
      openingHours: "Lun–Sam 08h30–17h30",
      services: ["Retrait matériel", "SAV"],
    },
    {
      id: "est_3_inactive",
      workspaceId: "ws_alpha",
      name: "Ancienne Agence Fermée",
      type: "BRANCH",
      isMain: false,
      isActive: false, // MUST BE EXCLUDED!
      isPublic: true,
      address: "99 Rue Fermée",
      city: "Dolisie",
      country: "Congo",
    },
  ];

  return {
    workspace: {
      async findUnique({ where }) {
        return workspaces[where.id] || null;
      },
    },
    establishment: {
      async findMany({ where }) {
        return establishments.filter(
          (e) =>
            e.workspaceId === where.workspaceId &&
            (where.isActive === undefined || e.isActive === where.isActive) &&
            (where.isPublic === undefined || e.isPublic === where.isPublic)
        );
      },
    },
  };
}

test("01 [CONTEXTE] companyContextService charge le profil, compte EXACTEMENT les agences actives et isole les workspaces", async () => {
  const mockDb = buildMockPrismaForWorkspaces();

  const ctxAlpha = await getCompanyBusinessContext("ws_alpha", { db: mockDb, bypassCache: true });
  assert.ok(ctxAlpha);
  assert.equal(ctxAlpha.profile.name, "Alpha Telecom");
  assert.equal(ctxAlpha.establishments.activeCount, 2, "Doit compter uniquement les 2 agences actives (exclure est_3_inactive)");
  assert.equal(ctxAlpha.establishments.items.some((e) => e.id === "est_3_inactive"), false);
  assert.match(ctxAlpha.promptBlock, /EXACT : 2/);
  assert.match(ctxAlpha.promptBlock, /Agence Centre-Ville/);
  assert.match(ctxAlpha.promptBlock, /Agence Pointe-Noire Port/);
  assert.doesNotMatch(ctxAlpha.promptBlock, /Ancienne Agence Fermée/);

  // Isolation & absence de données inventées sur ws_beta
  const ctxBeta = await getCompanyBusinessContext("ws_beta", { db: mockDb, bypassCache: true });
  assert.ok(ctxBeta);
  assert.equal(ctxBeta.profile.name, "Beta Boutique");
  assert.equal(ctxBeta.establishments.activeCount, 0);
  assert.doesNotMatch(ctxBeta.promptBlock, /Alpha Telecom/);
  assert.match(ctxBeta.promptBlock, /EXACT : 0/);
  assert.equal(buildCompanyContextPromptBlock(ctxBeta).includes("Aucune agence"), true);
});

test("02 [CONVERSATION 4 TOURS] Bonjour -> Infos entreprise -> Combien d'agences -> Horaires : 0 transfert prématuré", async () => {
  const mockDb = buildMockPrismaForWorkspaces();
  const ctxAlpha = await getCompanyBusinessContext("ws_alpha", { db: mockDb, bypassCache: true });

  const convState = {
    id: "conv_seq_4",
    workspaceId: "ws_alpha",
    status: "ACTIVE",
    assignedAgentId: null,
    customerName: "Client Test",
    category: "Informations générales",
    aiPaused: false,
    aiPausedReason: null,
    aiAutoReplyCount: 0,
    aiClarificationCount: 0,
    aiDiagnosticSent: false,
  };
  const createdMessages = [];
  let assignCalls = 0;

  const autoDeps = {
    prisma: {
      conversation: {
        findFirst: async () => ({ ...convState }),
        update: async ({ data }) => Object.assign(convState, data),
      },
      conversationMessage: {
        create: async ({ data }) => {
          const m = { id: `m_${createdMessages.length + 1}`, createdAt: new Date(), ...data };
          createdMessages.push(m);
          return m;
        },
      },
      membership: { findMany: async () => [] },
    },
    skipMongoUpdate: true,
    skipDedupeLock: true,
    runWithAssignmentLockFn: async (_w, _a, fn) => fn(),
    assignConversationFn: async () => {
      assignCalls += 1;
      return { assigned: true, agentId: "ag_1", agentName: "Agent 1" };
    },
    publishPublicChatEventFn: async () => {},
    publishPulseEventFn: async () => {},
    createAndDispatchNotificationFn: async () => {},
    recordAuditFn: async () => {},
    invalidateWorkspaceDataCacheFn: async () => {},
  };

  const controlledCfg = normalizeAiAutomationConfig({
    ...DEFAULT_AI_AUTOMATION_CONFIG,
    autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
  });

  const mockAgentFn = async ({ customerMessage, companyContext }) => {
    const q = customerMessage.toLowerCase();
    if (q.includes("information")) {
      return {
        decision: "ANSWER",
        reply: `${companyContext.profile.name} est un opérateur fibre optique et téléphonie d'entreprise à ${companyContext.profile.city}. Sur quel point puis-je vous renseigner ?`,
        reason: "Présentation entreprise fondée sur le profil PostgreSQL.",
        groundedInCompanyData: true,
      };
    }
    if (q.includes("agence")) {
      return {
        decision: "ANSWER",
        reply: `Nous possédons exactement ${companyContext.establishments.activeCount} agences actives : Agence Centre-Ville (Brazzaville) et Agence Pointe-Noire Port.`,
        reason: "Nombre exact d'agences actives depuis PostgreSQL.",
        groundedInCompanyData: true,
      };
    }
    if (q.includes("horaire")) {
      return {
        decision: "ANSWER",
        reply: `Nos horaires d'ouverture sont : ${companyContext.profile.openingHours}.`,
        reason: "Horaires officiels depuis PostgreSQL.",
        groundedInCompanyData: true,
      };
    }
    return { decision: "CLARIFY", reply: "Pouvez-vous préciser ?", reason: "Précision", groundedInCompanyData: false };
  };

  const turns = [
    { id: "c1", text: "Bonjour." },
    { id: "c2", text: "Je cherche des informations concernant votre entreprise." },
    { id: "c3", text: "Combien d'agences possédez-vous ?" },
    { id: "c4", text: "Quels sont vos horaires ?" },
  ];

  const history = [];
  for (const turn of turns) {
    history.push({ id: turn.id, senderType: "CUSTOMER", content: turn.text });
    const insight = await runConversationCopilotAnalysis(
      {
        workspaceId: "ws_alpha",
        conversationId: "conv_seq_4",
        messageId: turn.id,
        customerMessage: turn.text,
        recentMessages: [...history],
        clarificationCount: convState.aiClarificationCount,
      },
      {
        ragEnabled: true,
        visionEnabled: false,
        enableResponseCache: false,
        aiConfig: controlledCfg,
        companyContext: ctxAlpha,
        recordAuditFn: async () => null,
        generateSafeConversationalReplyFn: async () => "Bonjour ! Bienvenue chez Alpha Telecom. Comment puis-je vous aider ?",
        answerWorkspaceQuestionFn: async () => ({
          status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
          answer: null,
          requiresHuman: true,
          sources: [],
          reasonCode: "NO_KNOWLEDGE_FOUND",
        }),
        runConversationalAgentFn: mockAgentFn,
      }
    );

    const execRes = await executeControlledAutomation(
      {
        workspaceId: "ws_alpha",
        conversationId: "conv_seq_4",
        messageId: turn.id,
        customerMessage: turn.text,
        recentMessages: [...history],
        insight,
        wsAiConfig: controlledCfg,
      },
      autoDeps
    );

    assert.equal(execRes.executed, true, `Tour ${turn.id} doit être exécuté`);
    assert.equal(execRes.action, "AUTO_SEND_REPLY", `Tour ${turn.id} doit répondre directement sans transférer`);
    history.push({ id: execRes.messageId, senderType: "AI", content: insight.proposal.currentText });
  }

  assert.equal(convState.aiPaused, false, "Aucun transfert prématuré ne doit mettre l'IA en pause");
  assert.equal(assignCalls, 0, "Aucun conseiller humain sollicité inutilement");
  assert.equal(convState.aiAutoReplyCount, 4);
  assert.match(createdMessages[2].content, /2 agences actives/);
  assert.match(createdMessages[3].content, /Lun–Ven 08h00–18h00/);
});

test("03 [IDEMPOTENCE + RACE + SUSPENSION + AUCUN AGENT LIBRE] Sécurité complète de l'envoi autonome", async () => {
  const memRedis = new Map();
  const mockCache = {
    get: async (k) => (memRedis.has(k) ? memRedis.get(k) : null),
    set: async (k, v) => {
      memRedis.set(k, v);
      return true;
    },
  };

  let convState = {
    id: "conv_guard_1",
    workspaceId: "ws_alpha",
    status: "ACTIVE",
    assignedAgentId: null,
    customerName: "Paul",
    category: "Support",
    aiPaused: false,
    aiAutoReplyCount: 0,
    aiClarificationCount: 0,
    aiDiagnosticSent: false,
  };
  const created = [];
  const supervisorNotifs = [];

  const baseDeps = {
    cacheService: mockCache,
    skipMongoUpdate: true,
    prisma: {
      conversation: {
        findFirst: async () => ({ ...convState }),
        update: async ({ data }) => Object.assign(convState, data),
      },
      conversationMessage: {
        create: async ({ data }) => {
          const m = { id: `msg_${created.length + 1}`, createdAt: new Date(), ...data };
          created.push(m);
          return m;
        },
      },
      membership: { findMany: async () => [{ userId: "owner_alpha" }] },
    },
    runWithAssignmentLockFn: async (_w, _a, fn) => fn(),
    assignConversationFn: async () => ({ assigned: false, agentId: null, agentName: null }),
    publishPublicChatEventFn: async () => {},
    publishPulseEventFn: async () => {},
    createAndDispatchNotificationFn: async (n) => supervisorNotifs.push(n),
    recordAuditFn: async () => {},
    invalidateWorkspaceDataCacheFn: async () => {},
    generateHandoffSummaryFn: async () =>
      "• Motif de la demande : Déblocage de compte\n• Problème rencontré : Compte bloqué\n• Informations déjà communiquées : paul@mail.com\n• Action humaine attendue : Débloquer le compte.",
  };

  // A. Suspension générale bloque tout envoi
  const suspendedCfg = normalizeAiAutomationConfig({
    autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
    automationGuards: { agentSuspended: true },
  });
  const resSusp = await executeControlledAutomation(
    {
      workspaceId: "ws_alpha",
      conversationId: "conv_guard_1",
      messageId: "m_susp",
      customerMessage: "Bonjour",
      wsAiConfig: suspendedCfg,
      insight: {
        insightId: "i_susp",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "CONVERSATIONAL_GREETING" },
        proposal: { available: true, kind: "REPLY_DRAFT", currentText: "Bonjour !" },
      },
    },
    baseDeps
  );
  assert.equal(resSusp.action, "AGENT_SUSPENDED");
  assert.equal(created.length, 0);

  // B. Idempotence anti-doublon après retry BullMQ sur le même messageId
  const activeCfg = normalizeAiAutomationConfig({
    autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
  });
  const payload = {
    workspaceId: "ws_alpha",
    conversationId: "conv_guard_1",
    messageId: "m_idem_1",
    customerMessage: "Bonjour",
    wsAiConfig: activeCfg,
    insight: {
      insightId: "i_idem_1",
      decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "CONVERSATIONAL_GREETING" },
      proposal: { available: true, kind: "REPLY_DRAFT", currentText: "Bonjour !" },
    },
  };
  const firstRun = await executeControlledAutomation(payload, baseDeps);
  const retryRun = await executeControlledAutomation(payload, baseDeps);
  assert.equal(firstRun.executed, true);
  assert.equal(retryRun.executed, false);
  assert.equal(retryRun.action, "DUPLICATE_PREVENTED");
  assert.equal(created.length, 1, "Un retry BullMQ ne doit JAMAIS envoyer deux fois la réponse");

  // C. Absence de conseiller disponible -> message client honnête + alerte superviseur
  const handoffRes = await executeControlledAutomation(
    {
      workspaceId: "ws_alpha",
      conversationId: "conv_guard_1",
      messageId: "m_no_agent",
      customerMessage: "Je veux parler à un conseiller",
      wsAiConfig: activeCfg,
      insight: {
        insightId: "i_no_agent",
        decision: { status: RAG_DECISION_STATUS.HUMAN_HANDOFF, requiresHuman: true },
        proposal: { available: false },
      },
    },
    baseDeps
  );
  assert.equal(handoffRes.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(handoffRes.assignedAgentId, null);
  const publicHandoffMsg = created.find((m) => !m.isInternalNote && m.id === handoffRes.customerMessageId);
  assert.match(publicHandoffMsg.content, /Aucun conseiller n'est actuellement disponible en direct/i);
  assert.equal(supervisorNotifs.length, 1);
  assert.equal(supervisorNotifs[0].userId, "owner_alpha");

  // D. Conflit de traitement (un conseiller humain répond pendant que le LLM génère)
  convState.aiPaused = false;
  let findCalls = 0;
  const raceRes = await executeControlledAutomation(
    {
      workspaceId: "ws_alpha",
      conversationId: "conv_guard_1",
      messageId: "m_race",
      customerMessage: "Quels sont vos horaires ?",
      wsAiConfig: activeCfg,
      insight: {
        insightId: "i_race",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "COMPANY_CONTEXT_ANSWER" },
        proposal: { available: true, kind: "REPLY_DRAFT", isGroundedInCompanyData: true, currentText: "8h-18h" },
      },
    },
    {
      ...baseDeps,
      prisma: {
        ...baseDeps.prisma,
        conversation: {
          ...baseDeps.prisma.conversation,
          findFirst: async () => {
            findCalls += 1;
            // 1st check: AI active; 2nd check right before send: human took over!
            return { ...convState, aiPaused: findCalls >= 2 };
          },
        },
      },
    }
  );
  assert.equal(raceRes.executed, false);
  assert.equal(raceRes.action, "HUMAN_TOOK_OVER_DURING_GENERATION");
});
