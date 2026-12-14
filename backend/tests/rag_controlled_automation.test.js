import test from "node:test";
import assert from "node:assert/strict";
import { COPILOT_AUTONOMY_MODES, RAG_DECISION_STATUS } from "../src/rag/ragConfig.js";
import {
  detectExplicitHumanRequest,
  executeControlledAutomation,
} from "../src/rag/copilot/autoExecutionService.js";
import { detectConversationalMessage } from "../src/rag/copilot/copilotService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  normalizeAiAutomationConfig,
  updateWorkspaceAiAutomationConfig,
} from "../src/services/aiAutomationConfigService.js";

function createFakeEnv(initialConversation = {}) {
  const convState = {
    id: "conv_auto_1",
    workspaceId: "ws_auto_1",
    status: "ACTIVE",
    assignedAgentId: null,
    customerName: "Jean Dupont",
    category: "Support technique",
    aiPaused: false,
    aiPausedReason: null,
    aiAutoReplyCount: 0,
    aiDiagnosticSent: false,
    ...initialConversation,
  };

  const createdMessages = [];
  const publicEvents = [];
  const pulseEvents = [];
  const notifications = [];
  const audits = [];
  let assignCalls = 0;

  const fakePrisma = {
    conversation: {
      async findFirst({ where }) {
        if (where.id === convState.id && where.workspaceId === convState.workspaceId) {
          return { ...convState };
        }
        return null;
      },
      async update({ where, data }) {
        assert.equal(where.id, convState.id);
        Object.assign(convState, data);
        return { ...convState };
      },
    },
    conversationMessage: {
      async create({ data }) {
        const msg = {
          id: `msg_${createdMessages.length + 1}`,
          createdAt: new Date(),
          ...data,
        };
        createdMessages.push(msg);
        return msg;
      },
    },
    membership: {
      async findMany() {
        return [{ userId: "owner_1" }];
      },
    },
  };

  const deps = {
    prisma: fakePrisma,
    skipMongoUpdate: true,
    skipDedupeLock: true,
    runWithAssignmentLockFn: async (_ws, _arg, fn) => fn(fakePrisma),
    assignConversationFn: async ({ conversationId, workspaceId }) => {
      assignCalls += 1;
      convState.assignedAgentId = "agent_free_42";
      return {
        assigned: true,
        conversationId,
        workspaceId,
        agentId: "agent_free_42",
        agentName: "Aminata Diallo",
      };
    },
    publishPublicChatEventFn: async (convId, payload) => {
      publicEvents.push({ convId, payload });
    },
    publishPulseEventFn: async (wsId, payload) => {
      pulseEvents.push({ wsId, payload });
    },
    createAndDispatchNotificationFn: async (payload) => {
      notifications.push(payload);
    },
    recordAuditFn: async (_tx, payload) => {
      audits.push(payload);
    },
    invalidateWorkspaceDataCacheFn: async () => {},
    generateHandoffSummaryFn: async ({ customerMessage, recentMessages, handoffReasonLabel }) => {
      const joined = [...(recentMessages || []).map((m) => m.content), customerMessage]
        .filter(Boolean)
        .join(" | ");
      return [
        `• Demande : Problème de connexion signalé (${joined.slice(0, 120)})`,
        `• Éléments collectés : ${customerMessage}`,
        `• Motif du transfert : ${handoffReasonLabel}`,
        "• Action recommandée : Débloquer le compte client et confirmer l'accès.",
      ].join("\n");
    },
  };

  return {
    convState,
    createdMessages,
    publicEvents,
    pulseEvents,
    notifications,
    audits,
    getAssignCalls: () => assignCalls,
    deps,
  };
}

const CONTROLLED_CONFIG = normalizeAiAutomationConfig({
  ...DEFAULT_AI_AUTOMATION_CONFIG,
  autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
  automationGuards: {
    ...DEFAULT_AI_AUTOMATION_CONFIG.automationGuards,
    maxConsecutiveAutoReplies: 3,
    maxClarificationTurns: 1,
  },
});

test("01 [AUTO] Mode COPILOT ne publie JAMAIS de message automatique", async () => {
  const env = createFakeEnv();
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_1",
      customerMessage: "Bonjour",
      wsAiConfig: normalizeAiAutomationConfig({ autonomyMode: COPILOT_AUTONOMY_MODES.COPILOT }),
      insight: {
        insightId: "ins_1",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "CONVERSATIONAL_GREETING" },
        proposal: { available: true, kind: "REPLY_DRAFT", currentText: "Bonjour !" },
      },
    },
    env.deps
  );

  assert.equal(res.executed, false);
  assert.equal(res.action, "COPILOT_ONLY");
  assert.equal(env.createdMessages.length, 0);
  assert.equal(env.publicEvents.length, 0);
});

test("02 [AUTO] Mode Automatisation contrôlée répond seul sur une réponse documentée vérifiée", async () => {
  const env = createFakeEnv();
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_2",
      customerMessage: "Quels sont vos horaires ?",
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_2",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "GROUNDED_ANSWER" },
        proposal: {
          available: true,
          kind: "REPLY_DRAFT",
          isGroundedInDocs: true,
          currentText: "Nous sommes ouverts du lundi au vendredi de 8h à 18h.",
        },
      },
    },
    env.deps
  );

  assert.equal(res.executed, true);
  assert.equal(res.action, "AUTO_SEND_REPLY");
  assert.equal(env.createdMessages.length, 1);
  assert.equal(env.createdMessages[0].senderType, "AI");
  assert.equal(env.createdMessages[0].isInternalNote, false);
  assert.equal(env.convState.aiAutoReplyCount, 1);
  assert.equal(env.convState.aiPaused, false);
  assert.equal(env.getAssignCalls(), 0);
  assert.ok(env.publicEvents.some((e) => e.payload.type === "MESSAGE_CREATED"));
  assert.ok(env.pulseEvents.some((e) => e.payload.type === "PULSE_MESSAGE_CREATED"));
});

test("03 [AUTO Option A] Tour 1 pose 1 question de diagnostic sûre -> Tour 2 génère résumé interne + transfert conseiller libre", async () => {
  const env = createFakeEnv();

  // TOUR 1 : Problème non documenté ("depuis ce matin je n'arrive plus à me connecter")
  const turn1 = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_optA_1",
      customerMessage: "depuis ce matin je n'arrive plus à me connecter",
      recentMessages: [
        { senderType: "CUSTOMER", content: "depuis ce matin je n'arrive plus à me connecter" },
      ],
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_optA_1",
        decision: {
          status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
          requiresHuman: true,
          reasonCode: "NO_KNOWLEDGE_FOUND",
        },
        proposal: {
          available: true,
          kind: "GENERAL_DRAFT",
          isGroundedInDocs: false,
          currentText:
            "Je comprends votre souci de connexion. Pouvez-vous m'indiquer l'adresse e-mail de votre compte et le message d'erreur affiché ?",
        },
      },
    },
    env.deps
  );

  assert.equal(turn1.executed, true);
  assert.equal(turn1.action, "AUTO_SEND_DIAGNOSTIC");
  assert.equal(env.convState.aiDiagnosticSent, true);
  assert.equal(env.convState.aiAutoReplyCount, 1);
  assert.equal(env.convState.aiPaused, false);
  assert.equal(env.getAssignCalls(), 0, "Ne doit pas encore assigner un conseiller au Tour 1");

  // TOUR 2 : Le client fournit son e-mail + message d'erreur
  const turn2 = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_optA_2",
      customerMessage: "jean.dupont@test.com et le message indique Compte temporairement bloqué",
      recentMessages: [
        { senderType: "CUSTOMER", content: "depuis ce matin je n'arrive plus à me connecter" },
        {
          senderType: "AI",
          content:
            "Je comprends votre souci de connexion. Pouvez-vous m'indiquer l'adresse e-mail de votre compte et le message d'erreur affiché ?",
        },
        {
          senderType: "CUSTOMER",
          content: "jean.dupont@test.com et le message indique Compte temporairement bloqué",
        },
      ],
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_optA_2",
        demandSummary: { intentLabel: "Problème de connexion", keyPoints: ["Compte temporairement bloqué"] },
        decision: {
          status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
          requiresHuman: true,
          reasonCode: "NO_KNOWLEDGE_FOUND",
        },
        proposal: {
          available: true,
          kind: "GENERAL_DRAFT",
          isGroundedInDocs: false,
          currentText: "Une autre question...",
        },
      },
    },
    env.deps
  );

  assert.equal(turn2.executed, true);
  assert.equal(turn2.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(turn2.reasonCode, "DIAGNOSTIC_COMPLETED_OPTION_A");
  assert.equal(turn2.assignedAgentId, "agent_free_42");
  assert.equal(env.convState.aiPaused, true, "L'IA doit se mettre en pause après transfert");
  assert.equal(env.getAssignCalls(), 1, "Doit assigner un conseiller libre via assignConversation");

  // Vérifier la note interne invisible + message client public (sans doublon de titre)
  const internalNotes = env.createdMessages.filter((m) => m.isInternalNote);
  assert.equal(internalNotes.length, 1);
  assert.equal(internalNotes[0].senderType, "AI");
  assert.match(internalNotes[0].content, /Demande\s*:/i);
  assert.match(internalNotes[0].content, /jean\.dupont@test\.com/i);
  assert.doesNotMatch(internalNotes[0].content, /Prise en charge conseiller/i);

  // CRITIQUE : La note interne ne doit JAMAIS être poussée sur le flux public client !
  const leakedPublic = env.publicEvents.some((e) =>
    String(e.payload?.content || "").includes("Éléments collectés")
  );
  assert.equal(leakedPublic, false, "La note interne de résumé ne doit JAMAIS fuiter au client");

  // Vérifier la notification ciblée vers le conseiller libre assigné (en plus de l'activité IA de démarrage superviseur)
  const handoffNotifs = env.notifications.filter((n) => n.userId === "agent_free_42");
  assert.equal(handoffNotifs.length, 1);
  assert.equal(handoffNotifs[0].requiresToast, true);
  assert.match(handoffNotifs[0].title, /Relais IA/i);
});

test("04 [AUTO Sécurité] Preuve de paiement / HOLDING_DRAFT transfère immédiatement sans jamais confirmer un paiement", async () => {
  const env = createFakeEnv();
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_pay_1",
      customerMessage: "Voici mon reçu Wave de 25 000 FCFA",
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_pay_1",
        decision: {
          status: RAG_DECISION_STATUS.HUMAN_HANDOFF,
          requiresHuman: true,
          reasonCode: "PAYMENT_PROOF_REQUIRES_HUMAN",
          reason: "Preuve de paiement détectée : vérification humaine obligatoire.",
        },
        proposal: {
          available: true,
          kind: "HOLDING_DRAFT",
          isGroundedInDocs: false,
          currentText: "Merci, un conseiller vérifie votre paiement.",
        },
        visionAttachments: [{ fileName: "wave.jpg", isPaymentDocument: true, requiresHuman: true }],
      },
    },
    env.deps
  );

  assert.equal(res.executed, true);
  assert.equal(res.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(res.reasonCode, "SENSITIVE_VERIFICATION_REQUIRED");
  assert.equal(env.convState.aiPaused, true);
  assert.equal(env.convState.aiDiagnosticSent, false);
  assert.equal(env.getAssignCalls(), 1);
});

test("05 [AUTO Sécurité] Human Takeover (aiPaused=true) bloque tout envoi automatique", async () => {
  const env = createFakeEnv({ aiPaused: true, aiPausedReason: "HUMAN_TAKEOVER" });
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_paused_1",
      customerMessage: "Bonjour, vous êtes là ?",
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_paused_1",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "CONVERSATIONAL_CHECK_IN" },
        proposal: { available: true, kind: "REPLY_DRAFT", currentText: "Oui, nous sommes là !" },
      },
    },
    env.deps
  );

  assert.equal(res.executed, false);
  assert.equal(res.action, "PAUSED_BY_HUMAN");
  assert.equal(env.createdMessages.length, 0);
});

test("06 [AUTO Sécurité] Demande explicite d'un humain transfère immédiatement avec résumé", async () => {
  assert.equal(detectExplicitHumanRequest("Je veux parler à un conseiller humain svp"), true);
  assert.equal(detectExplicitHumanRequest("Passez-moi un agent"), true);
  assert.equal(detectExplicitHumanRequest("Quels sont vos horaires ?"), false);

  const env = createFakeEnv();
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_human_1",
      customerMessage: "Je veux parler à un conseiller humain s'il vous plaît",
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_human_1",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "CONVERSATIONAL_CHECK_IN" },
        proposal: { available: true, kind: "REPLY_DRAFT", currentText: "Je suis là pour vous aider." },
      },
    },
    env.deps
  );

  assert.equal(res.executed, true);
  assert.equal(res.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(res.reasonCode, "EXPLICIT_HUMAN_REQUEST");
  assert.equal(env.convState.aiPaused, true);
  assert.equal(env.getAssignCalls(), 1);
});

test("07 [AUTO Sécurité] Plafond anti-boucle (3 réponses IA consécutives) déclenche le transfert humain", async () => {
  const env = createFakeEnv({ aiAutoReplyCount: 3 });
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_loop_4",
      customerMessage: "Et sinon vos horaires le samedi ?",
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_loop_4",
        decision: { status: RAG_DECISION_STATUS.ANSWERED, reasonCode: "GROUNDED_ANSWER" },
        proposal: {
          available: true,
          kind: "REPLY_DRAFT",
          isGroundedInDocs: true,
          currentText: "Le samedi de 9h à 13h.",
        },
      },
    },
    env.deps
  );

  assert.equal(res.executed, true);
  assert.equal(res.action, "AUTO_HANDOFF_TO_HUMAN");
  assert.equal(res.reasonCode, "MAX_AI_TURNS_REACHED");
  assert.equal(env.convState.aiPaused, true);
  assert.equal(env.getAssignCalls(), 1);
});

test("08 [CONFIG] Seul OWNER/ADMIN peut activer CONTROLLED_AUTOMATION et ADVANCED_AUTONOMY reste verrouillé", async () => {
  let savedConfig = null;
  const mockDb = {
    workspace: {
      async findUnique() {
        return { aiAutomationConfig: savedConfig, updatedAt: new Date() };
      },
      async update({ data }) {
        savedConfig = data.aiAutomationConfig;
        return { aiAutomationConfig: savedConfig };
      },
    },
  };

  await assert.rejects(
    () =>
      updateWorkspaceAiAutomationConfig(
        "ws_cfg_1",
        { autonomyMode: COPILOT_AUTONOMY_MODES.ADVANCED_AUTONOMY },
        { userId: "u1", userRole: "OWNER", db: mockDb }
      ),
    (err) => err.code === "AUTONOMY_MODE_LOCKED" && err.status === 400
  );

  await assert.rejects(
    () =>
      updateWorkspaceAiAutomationConfig(
        "ws_cfg_1",
        { autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION },
        { userId: "u2", userRole: "MANAGER", db: mockDb }
      ),
    (err) => err.code === "AUTONOMY_MODE_FORBIDDEN" && err.status === 403
  );

  const view = await updateWorkspaceAiAutomationConfig(
    "ws_cfg_1",
    {
      autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
      automationGuards: {
        autoSendDiagnosticOnMissingDocs: true,
        autoSendClarifications: true,
        maxConsecutiveAutoReplies: 4,
      },
    },
    { userId: "u1", userRole: "OWNER", db: mockDb }
  );

  assert.equal(view.config.autonomyMode, COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION);
  assert.equal(view.runtime.autoSendEnabled, true);
  assert.equal(view.config.automationGuards.maxConsecutiveAutoReplies, 4);
});

test("09 [AUTO UX] Question pratique ('est ce que peux vous envoyer une image ?') après diagnostic répond sans transférer trop tôt", async () => {
  const cap = detectConversationalMessage("est ce que peux vous envoyer une image ?");
  assert.equal(cap?.kind, "CHAT_CAPABILITY");
  assert.equal(cap?.reasonCode, "CONVERSATIONAL_CAPABILITY");

  // Un message sensible (reçu de paiement) ne doit PAS être classé en simple capacité chat
  assert.equal(detectConversationalMessage("puis-je vous envoyer la photo de mon reçu de paiement ?"), null);

  // Même si aiDiagnosticSent=true, la question pratique obtient une réponse auto SANS déclencher le transfert Option A
  const env = createFakeEnv({ aiDiagnosticSent: true, aiAutoReplyCount: 1 });
  const res = await executeControlledAutomation(
    {
      workspaceId: "ws_auto_1",
      conversationId: "conv_auto_1",
      messageId: "cust_img_q",
      customerMessage: "est ce que peux vous envoyer une image ?",
      wsAiConfig: CONTROLLED_CONFIG,
      insight: {
        insightId: "ins_img_q",
        decision: {
          status: RAG_DECISION_STATUS.ANSWERED,
          requiresHuman: false,
          reasonCode: "CONVERSATIONAL_CAPABILITY",
        },
        proposal: {
          available: true,
          kind: "REPLY_DRAFT",
          isGroundedInDocs: false,
          currentText: "Oui, bien sûr ! Vous pouvez cliquer sur l'icône pièce jointe pour envoyer votre image.",
        },
      },
    },
    env.deps
  );

  assert.equal(res.executed, true);
  assert.equal(res.action, "AUTO_SEND_REPLY");
  assert.equal(env.convState.aiPaused, false, "L'IA reste active pour recevoir la capture d'écran");
  assert.equal(env.getAssignCalls(), 0, "Ne doit pas transférer avant d'avoir reçu l'image");
});
