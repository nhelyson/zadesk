import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveDocumentarySources,
  SOURCE_PRIORITY_TIERS,
} from "../src/rag/cognitive/sourceConflictResolver.js";
import {
  OBJECTIVE_STATES,
  HUMAN_CONTROL_MODES,
  canAiActOnObjective,
} from "../src/rag/cognitive/objectiveManager.js";
import {
  evaluateCognitiveTurn,
  processCognitiveEvent,
  COGNITIVE_EVENT_TYPES,
} from "../src/rag/cognitive/cognitiveBrainService.js";
import { normalizeAiAutomationConfig } from "../src/services/aiAutomationConfigService.js";

function createInMemoryPrisma(initialConv) {
  const convStore = new Map([[initialConv.id, { ...initialConv }]]);
  const createdMessages = [];
  return {
    createdMessages,
    convStore,
    conversation: {
      findFirst: async ({ where }) => {
        const c = convStore.get(where.id);
        if (!c || (where.workspaceId && c.workspaceId !== where.workspaceId)) return null;
        return { ...c };
      },
      update: async ({ where, data }) => {
        const cur = convStore.get(where.id);
        if (!cur) throw new Error("Conversation not found");
        const next = { ...cur, ...data };
        convStore.set(where.id, next);
        return next;
      },
    },
    conversationMessage: {
      create: async ({ data }) => {
        const msg = {
          id: `msg_${createdMessages.length + 1}`,
          createdAt: new Date().toISOString(),
          ...data,
        };
        createdMessages.push(msg);
        return msg;
      },
    },
  };
}

test("Scénario 1 — Information absente : l'IA n'invente pas et sollicite un humain ou une précision", async () => {
  const res = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_1",
      customerMessage: "Quelle est votre remise fidélité VIP de 40 % ?",
      documentarySources: [],
      establishments: [],
    },
    { skipPersist: true }
  );

  assert.equal(res.sourceResolution.hasUsableEvidence, false);
  assert.equal(res.brainState.objectives.length, 1);
  assert.equal(res.brainState.objectives[0].status, OBJECTIVE_STATES.WAITING_HUMAN);
  assert.equal(res.brainState.objectives[0].strategy, "ACKNOWLEDGE_MISSING_SOURCE");
});

test("Scénario 2 — Informations contradictoires : suspension si égalité de priorité, résolution si priorité supérieure", () => {
  // 2a. Conflit non résoluble (même priorité, même version, horaires différents) -> SUSPENDU
  const unresolved = resolveDocumentarySources({
    workspaceId: "ws_1",
    topic: "hours",
    sources: [
      {
        workspaceId: "ws_1",
        sourceId: "doc_a",
        title: "Brochure Agence A",
        text: "Nos horaires d'ouverture sont 08h00 - 17h00 du lundi au vendredi.",
        priorityTier: SOURCE_PRIORITY_TIERS.APPROVED_PROCEDURE_DOC,
        version: 1,
      },
      {
        workspaceId: "ws_1",
        sourceId: "doc_b",
        title: "Notice Accueil B",
        text: "L'agence est ouverte de 09h00 - 18h30 toute la semaine.",
        priorityTier: SOURCE_PRIORITY_TIERS.APPROVED_PROCEDURE_DOC,
        version: 1,
      },
    ],
  });

  assert.equal(unresolved.hasUnresolvedConflict, true);
  assert.equal(unresolved.suspendClaim, true);
  assert.equal(unresolved.requiresHumanValidation, true);

  // 2b. Conflit tranché par la règle de priorité (fiche PostgreSQL officielle > document général)
  const resolved = resolveDocumentarySources({
    workspaceId: "ws_1",
    topic: "hours",
    sources: [
      {
        workspaceId: "ws_1",
        sourceId: "pg_official",
        title: "Fiche officielle PostgreSQL",
        text: "Horaires officiels : 08h00 - 17h00.",
        priorityTier: SOURCE_PRIORITY_TIERS.OFFICIAL_BUSINESS_RECORD,
        version: 1,
      },
      {
        workspaceId: "ws_1",
        sourceId: "doc_old",
        title: "Ancien flyer",
        text: "Ouvert 09h00 - 18h00.",
        priorityTier: SOURCE_PRIORITY_TIERS.GENERAL_DOC,
        version: 1,
      },
    ],
  });

  assert.equal(resolved.hasUnresolvedConflict, false);
  assert.equal(resolved.applicableSources.length, 1);
  assert.equal(resolved.applicableSources[0].sourceId, "pg_official");
});

test("Scénario 3 — Plusieurs objectifs indépendants dans une même conversation", async () => {
  const res = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_multi",
      customerMessage:
        "Bonjour, quels sont les horaires de votre agence ? Aussi mon téléphone est défectueux, et je veux le suivi de mon ancienne réclamation TK-4021.",
      documentarySources: [
        {
          workspaceId: "ws_1",
          sourceId: "pg_est",
          title: "Agence Centre",
          text: "Agence Centre ouverte 08h00 - 17h00.",
          priorityTier: SOURCE_PRIORITY_TIERS.OFFICIAL_BUSINESS_RECORD,
        },
      ],
      establishments: [{ id: "est_1", name: "Agence Centre", openingHours: "08h00 - 17h00", isActive: true }],
      existingTickets: [
        { id: "tkt_4021", reference: "TK-4021", status: "IN_PROGRESS", conversationId: "conv_old" },
      ],
    },
    { skipPersist: true }
  );

  assert.equal(res.brainState.objectives.length, 3);
  const byIntent = Object.fromEntries(res.brainState.objectives.map((o) => [o.intent, o]));

  assert.equal(byIntent.INFO_HOURS_OR_AGENCY.status, OBJECTIVE_STATES.READY);
  assert.equal(byIntent.INFO_HOURS_OR_AGENCY.requiresTicketProposal, false);

  assert.equal(byIntent.DEFECTIVE_PRODUCT_OR_INCIDENT.requiresTicketProposal, true);
  assert.equal(byIntent.DEFECTIVE_PRODUCT_OR_INCIDENT.status, OBJECTIVE_STATES.WAITING_INFORMATION);

  assert.equal(byIntent.EXISTING_CASE_FOLLOWUP.status, OBJECTIVE_STATES.READY);
  assert.equal(byIntent.EXISTING_CASE_FOLLOWUP.linkedTicketReference, "TK-4021");
});

test("Scénario 4 — Validation d'une proposition de ticket par un agent réveille l'objectif", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_4",
      customerMessage: "Mon téléphone référence X200 est défectueux et ne démarre plus.",
      documentarySources: [],
    },
    { skipPersist: true }
  );

  const mockDb = createInMemoryPrisma({
    id: "conv_4",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 4",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const evtRes = await processCognitiveEvent(
    {
      eventId: "evt_tkt_val_1",
      eventType: COGNITIVE_EVENT_TYPES.TICKET_PROPOSAL_VALIDATED,
      workspaceId: "ws_1",
      conversationId: "conv_4",
      payload: { ticketId: "tkt_99", ticketReference: "TK-9099" },
    },
    { prisma: mockDb, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  assert.equal(evtRes.handled, true);
  assert.equal(evtRes.relevant, true);
  const obj = evtRes.brainState.objectives[0];
  assert.equal(obj.status, OBJECTIVE_STATES.IN_PROGRESS);
  assert.equal(obj.linkedTicketReference, "TK-9099");
  assert.equal(obj.executionStatus, "TICKET_CREATED_VERIFIED");
});

test("Scénario 5 — Prise en charge humaine d'un objectif sans interrompre les autres objectifs autorisés", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_5",
      customerMessage: "Quels sont vos horaires d'agence ? Et mon téléphone est défectueux.",
      establishments: [{ id: "est_1", name: "Agence Nord", openingHours: "08h00 - 17h00", isActive: true }],
    },
    { skipPersist: true }
  );

  const defectObj = evalRes.brainState.objectives.find((o) => o.intent === "DEFECTIVE_PRODUCT_OR_INCIDENT");
  const hoursObj = evalRes.brainState.objectives.find((o) => o.intent === "INFO_HOURS_OR_AGENCY");

  const mockDb = createInMemoryPrisma({
    id: "conv_5",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 5",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const evtRes = await processCognitiveEvent(
    {
      eventId: "evt_takeover_1",
      eventType: COGNITIVE_EVENT_TYPES.AGENT_OBJECTIVE_TAKEOVER,
      workspaceId: "ws_1",
      conversationId: "conv_5",
      objectiveId: defectObj.id,
      payload: { agentId: "agent_7" },
    },
    { prisma: mockDb, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  const updatedDefect = evtRes.brainState.objectives.find((o) => o.id === defectObj.id);
  const updatedHours = evtRes.brainState.objectives.find((o) => o.id === hoursObj.id);

  assert.equal(updatedDefect.humanControl, HUMAN_CONTROL_MODES.OBJECTIVE_TAKEOVER);
  assert.equal(canAiActOnObjective(evtRes.brainState, updatedDefect).allowed, false);
  assert.equal(canAiActOnObjective(evtRes.brainState, updatedHours).allowed, true);
});

test("Scénario 6 — Événement métier (paiement confirmé) : informe le client uniquement si proactivité relationnelle autorisée", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_6",
      customerMessage: "J'ai envoyé mon paiement mobile money pour la facture.",
    },
    { skipPersist: true }
  );

  // 6a. Proactivité interne seule (relational: false) -> met à jour l'objectif sans écrire au client
  const dbInternal = createInMemoryPrisma({
    id: "conv_6",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 6",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const resInternal = await processCognitiveEvent(
    {
      eventId: "evt_pay_1",
      eventType: COGNITIVE_EVENT_TYPES.PAYMENT_CONFIRMED,
      workspaceId: "ws_1",
      conversationId: "conv_6",
      payload: { transactionRef: "PAY-7788", provider: "STRIPE" },
      proactivityConfig: { internal: true, operational: true, relational: false },
      autonomyMode: "CONTROLLED_AUTOMATION",
    },
    { prisma: dbInternal, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  assert.equal(resInternal.brainState.objectives[0].status, OBJECTIVE_STATES.COMPLETED);
  assert.equal(dbInternal.createdMessages.length, 0);

  // 6b. Proactivité relationnelle autorisée + CONTROLLED_AUTOMATION -> notifie le client avec le fait vérifié
  const dbRelational = createInMemoryPrisma({
    id: "conv_6",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 6",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const resRelational = await processCognitiveEvent(
    {
      eventId: "evt_pay_2",
      eventType: COGNITIVE_EVENT_TYPES.PAYMENT_CONFIRMED,
      workspaceId: "ws_1",
      conversationId: "conv_6",
      payload: { transactionRef: "PAY-7788", provider: "STRIPE" },
      proactivityConfig: { internal: true, operational: true, relational: true },
      autonomyMode: "CONTROLLED_AUTOMATION",
    },
    { prisma: dbRelational, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  assert.equal(resRelational.brainState.objectives[0].status, OBJECTIVE_STATES.COMPLETED);
  assert.equal(dbRelational.createdMessages.length, 1);
  assert.match(dbRelational.createdMessages[0].content, /PAY-7788/);
});

test("Scénario 7 — Proactivité temporelle (échéance de relance configurée, sans inventer de délai)", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_7",
      customerMessage: "Je veux le suivi de mon dossier TK-1001.",
      existingTickets: [{ id: "tkt_1", reference: "TK-1001", status: "WAITING_CUSTOMER", conversationId: "conv_7" }],
    },
    { skipPersist: true }
  );

  const mockDb = createInMemoryPrisma({
    id: "conv_7",
    workspaceId: "ws_1",
    status: "WAITING_CUSTOMER",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 7",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const res = await processCognitiveEvent(
    {
      eventId: "evt_sla_1",
      eventType: COGNITIVE_EVENT_TYPES.SLA_REMINDER_DUE,
      workspaceId: "ws_1",
      conversationId: "conv_7",
      payload: {
        ticketId: "tkt_1",
        configuredReminderText: "Rappel automatique : votre dossier TK-1001 attend toujours votre confirmation.",
      },
      proactivityConfig: { internal: true, operational: true, relational: true },
      autonomyMode: "CONTROLLED_AUTOMATION",
    },
    { prisma: mockDb, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  assert.equal(res.relevant, true);
  assert.equal(mockDb.createdMessages.length, 1);
  assert.match(mockDb.createdMessages[0].content, /TK-1001/);
});

test("Scénario 8 — Événement sans pertinence (autre agence) : aucun message ni modification injustifiée", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_8",
      customerMessage: "Quels sont vos horaires ?",
      establishments: [{ id: "est_centre", name: "Agence Centre", openingHours: "08h00 - 17h00", isActive: true }],
    },
    { skipPersist: true }
  );
  evalRes.brainState.objectives[0].linkedEstablishmentId = "est_centre";

  const mockDb = createInMemoryPrisma({
    id: "conv_8",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 8",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const res = await processCognitiveEvent(
    {
      eventId: "evt_est_other",
      eventType: COGNITIVE_EVENT_TYPES.ESTABLISHMENT_UPDATED,
      workspaceId: "ws_1",
      conversationId: "conv_8",
      payload: { establishmentId: "est_banlieue_non_concernee" },
      proactivityConfig: { internal: true, operational: true, relational: true },
      autonomyMode: "CONTROLLED_AUTOMATION",
    },
    { prisma: mockDb, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  assert.equal(res.relevant, false);
  assert.equal(res.mutated, false);
  assert.equal(mockDb.createdMessages.length, 0);
});

test("Scénario 9 — Événement en double (idempotence stricte) : aucune duplication", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_9",
      customerMessage: "J'ai payé ma facture.",
    },
    { skipPersist: true }
  );

  const mockDb = createInMemoryPrisma({
    id: "conv_9",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 9",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const eventPayload = {
    eventId: "evt_dup_42",
    eventType: COGNITIVE_EVENT_TYPES.PAYMENT_CONFIRMED,
    workspaceId: "ws_1",
    conversationId: "conv_9",
    payload: { transactionRef: "PAY-DUP" },
    proactivityConfig: { internal: true, operational: true, relational: true },
    autonomyMode: "CONTROLLED_AUTOMATION",
  };
  const deps = {
    prisma: mockDb,
    publishPublicChatEventFn: async () => {},
    publishPulseEventFn: async () => {},
    recordAuditFn: async () => {},
  };

  const first = await processCognitiveEvent(eventPayload, deps);
  const second = await processCognitiveEvent(eventPayload, deps);

  assert.equal(first.handled, true);
  assert.equal(first.duplicate, false);
  assert.equal(second.handled, false);
  assert.equal(second.duplicate, true);
  assert.equal(mockDb.createdMessages.length, 1);
});

test("Scénario 10 — Source documentaire d'une autre entreprise : rejet multi-tenant absolu", () => {
  const res = resolveDocumentarySources({
    workspaceId: "ws_entreprise_A",
    sources: [
      {
        workspaceId: "ws_entreprise_B",
        sourceId: "secret_doc_B",
        title: "Tarifs Entreprise B",
        text: "Livraison gratuite en 2 heures pour tous les clients.",
        priorityTier: SOURCE_PRIORITY_TIERS.APPROVED_PROCEDURE_DOC,
      },
    ],
  });

  assert.equal(res.applicableSources.length, 0);
  assert.equal(res.hasUsableEvidence, false);
  assert.equal(res.rejectedCrossTenant.length, 1);
  assert.equal(res.rejectedCrossTenant[0].foreignWorkspaceId, "ws_entreprise_B");
});

test("Scénario 11 — Échec d'une opération externe : aucun succès fictif, attente ou escalade", async () => {
  const evalRes = await evaluateCognitiveTurn(
    {
      workspaceId: "ws_1",
      conversationId: "conv_11",
      customerMessage: "Vérifiez mon paiement s'il vous plaît.",
    },
    { skipPersist: true }
  );

  const mockDb = createInMemoryPrisma({
    id: "conv_11",
    workspaceId: "ws_1",
    status: "ACTIVE",
    aiPaused: false,
    assignedAgentId: null,
    customerName: "Client 11",
    aiSupervisionState: { cognitiveBrain: evalRes.brainState },
  });

  const res = await processCognitiveEvent(
    {
      eventId: "evt_fail_1",
      eventType: COGNITIVE_EVENT_TYPES.EXTERNAL_OP_FAILED,
      workspaceId: "ws_1",
      conversationId: "conv_11",
      payload: { retryable: false, error: "PAYMENT_GATEWAY_503" },
      proactivityConfig: { internal: true, operational: true, relational: true },
      autonomyMode: "CONTROLLED_AUTOMATION",
    },
    { prisma: mockDb, publishPublicChatEventFn: async () => {}, publishPulseEventFn: async () => {}, recordAuditFn: async () => {} }
  );

  assert.equal(res.brainState.objectives[0].executionStatus, "FAILED");
  assert.equal(res.brainState.objectives[0].status, OBJECTIVE_STATES.WAITING_HUMAN);
  assert.equal(mockDb.createdMessages.length, 0);
});

test("Scénario 12 — Document mis à jour : la nouvelle version validée remplace l'ancienne procédure", () => {
  const res = resolveDocumentarySources({
    workspaceId: "ws_1",
    sources: [
      {
        workspaceId: "ws_1",
        sourceId: "proc_v1",
        documentGroup: "politique_retour",
        title: "Politique de retour v1",
        text: "Retour accepté sous 7 jours.",
        version: 1,
        updatedAt: "2026-01-01T10:00:00Z",
      },
      {
        workspaceId: "ws_1",
        sourceId: "proc_v2",
        documentGroup: "politique_retour",
        title: "Politique de retour v2",
        text: "Retour accepté sous 14 jours.",
        version: 2,
        updatedAt: "2026-12-01T10:00:00Z",
      },
    ],
  });

  assert.equal(res.hasUnresolvedConflict, false);
  assert.equal(res.applicableSources.length, 1);
  assert.equal(res.applicableSources[0].sourceId, "proc_v2");
  assert.equal(res.supersededSources.length, 1);
  assert.equal(res.supersededSources[0].sourceId, "proc_v1");

  // Verify 3-level proactivity config defaults safely
  const cfg = normalizeAiAutomationConfig({});
  assert.deepEqual(cfg.proactivity, { internal: true, operational: false, relational: false });
});

test.after(() => {
  setTimeout(() => process.exit(0), 50);
});
