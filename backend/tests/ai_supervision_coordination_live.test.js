import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { COOKIE_NAME } from "../src/config/constants.js";
import { ROLES, PERMISSIONS } from "../src/security/permissions.js";
import { createSession } from "../src/services/sessionService.js";
import { recordHeartbeat, clearUserPresence } from "../src/services/presenceService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  normalizeAiAutomationConfig,
} from "../src/services/aiAutomationConfigService.js";
import { COPILOT_AUTONOMY_MODES, RAG_DECISION_STATUS } from "../src/rag/ragConfig.js";
import { executeControlledAutomation } from "../src/rag/copilot/autoExecutionService.js";
import {
  AI_SUPERVISION_STATES,
  declineHandoffProposal,
  proposeHandoffToCandidate,
  takeOverConversationFromAi,
} from "../src/services/aiSupervisionService.js";
import {
  NOTIFICATION_TYPES,
  createAndDispatchNotification,
  listUserNotifications,
} from "../src/services/notificationService.js";
import { isAgentAuthorizedForPulseEvent, PULSE_EVENT_TYPES } from "../src/services/pulseEventService.js";
import { getRedisClient, isRedisReady } from "../src/config/redis.js";

const SUFFIX = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const authCookie = (tok) => `${COOKIE_NAME}=${tok}`;

async function waitForRedis(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  getRedisClient();
  while (!isRedisReady() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80));
  }
  return isRedisReady();
}

test("SUPERVISION IA & COORDINATION — Matrice complète des 17 scénarios sur services réels (PG + Redis + Express)", async (t) => {
  await waitForRedis();

  let wsA, wsB;
  let ownerA, agentRoA, agentTakeoverA, agentUnauthA, agentSecondA, ownerB;
  let tokOwnerA, tokAgentRoA, tokAgentTakeoverA, tokAgentUnauthA, tokAgentSecondA, tokOwnerB;
  const createdUsers = [];
  const createdWorkspaces = [];

  try {
    [ownerA, agentRoA, agentTakeoverA, agentUnauthA, agentSecondA, ownerB] = await Promise.all([
      prisma.user.create({ data: { email: `sup_owner_a_${SUFFIX}@zalisk.test`, firstName: "Patron", lastName: "Alpha", emailVerified: true } }),
      prisma.user.create({ data: { email: `sup_ro_a_${SUFFIX}@zalisk.test`, firstName: "Nadia", lastName: "Lecture", emailVerified: true } }),
      prisma.user.create({ data: { email: `sup_take_a_${SUFFIX}@zalisk.test`, firstName: "Moussa", lastName: "Reprise", emailVerified: true } }),
      prisma.user.create({ data: { email: `sup_unauth_a_${SUFFIX}@zalisk.test`, firstName: "Paul", lastName: "Restreint", emailVerified: true } }),
      prisma.user.create({ data: { email: `sup_second_a_${SUFFIX}@zalisk.test`, firstName: "Amina", lastName: "Relais", emailVerified: true } }),
      prisma.user.create({ data: { email: `sup_owner_b_${SUFFIX}@zalisk.test`, firstName: "Patron", lastName: "Beta", emailVerified: true } }),
    ]);
    createdUsers.push(ownerA, agentRoA, agentTakeoverA, agentUnauthA, agentSecondA, ownerB);

    const controlledCfg = normalizeAiAutomationConfig({
      ...DEFAULT_AI_AUTOMATION_CONFIG,
      autonomyMode: COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION,
    });

    wsA = await prisma.workspace.create({
      data: {
        name: `Supervision Alpha ${SUFFIX}`,
        slug: `sup-alpha-${SUFFIX}`,
        isPublic: false,
        category: "Services",
        aiAutomationConfig: controlledCfg,
        memberships: {
          create: [
            { userId: ownerA.id, role: ROLES.OWNER, status: "ACTIVE" },
            {
              userId: agentRoA.id,
              role: ROLES.AGENT,
              status: "ACTIVE",
              delegatedPermissions: [PERMISSIONS.AI_CONVERSATIONS_VIEW],
            },
            {
              userId: agentTakeoverA.id,
              role: ROLES.AGENT,
              status: "ACTIVE",
              delegatedPermissions: [
                PERMISSIONS.AI_CONVERSATIONS_VIEW,
                PERMISSIONS.AI_CONVERSATIONS_TAKEOVER,
              ],
            },
            {
              userId: agentUnauthA.id,
              role: ROLES.AGENT,
              status: "ACTIVE",
              delegatedPermissions: [],
            },
            {
              userId: agentSecondA.id,
              role: ROLES.AGENT,
              status: "ACTIVE",
              delegatedPermissions: [
                PERMISSIONS.AI_CONVERSATIONS_VIEW,
                PERMISSIONS.AI_CONVERSATIONS_TAKEOVER,
              ],
            },
          ],
        },
      },
    });
    wsB = await prisma.workspace.create({
      data: {
        name: `Supervision Beta ${SUFFIX}`,
        slug: `sup-beta-${SUFFIX}`,
        isPublic: false,
        category: "Services",
        memberships: {
          create: [{ userId: ownerB.id, role: ROLES.OWNER, status: "ACTIVE" }],
        },
      },
    });
    createdWorkspaces.push(wsA, wsB);

    // Agent profiles (only agentTakeoverA and agentSecondA enabled for auto-assignment)
    await prisma.agentProfile.createMany({
      data: [
        { workspaceId: wsA.id, userId: ownerA.id, availability: "AVAILABLE", autoAssignmentEnabled: false, maxCapacity: 10 },
        { workspaceId: wsA.id, userId: agentRoA.id, availability: "BUSY", autoAssignmentEnabled: false, maxCapacity: 10 },
        { workspaceId: wsA.id, userId: agentTakeoverA.id, availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
        { workspaceId: wsA.id, userId: agentUnauthA.id, availability: "DND", autoAssignmentEnabled: false, maxCapacity: 10 },
        { workspaceId: wsA.id, userId: agentSecondA.id, availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
      ],
    });

    // Online presence for candidate agents
    await Promise.all([
      recordHeartbeat({ workspaceId: wsA.id, userId: agentTakeoverA.id, sessionToken: `s_take_${SUFFIX}` }),
      recordHeartbeat({ workspaceId: wsA.id, userId: agentSecondA.id, sessionToken: `s_sec_${SUFFIX}` }),
    ]);

    const sessions = await Promise.all([
      createSession(ownerA.id),
      createSession(agentRoA.id),
      createSession(agentTakeoverA.id),
      createSession(agentUnauthA.id),
      createSession(agentSecondA.id),
      createSession(ownerB.id),
    ]);
    [tokOwnerA, tokAgentRoA, tokAgentTakeoverA, tokAgentUnauthA, tokAgentSecondA, tokOwnerB] = sessions.map(
      (s) => s.sessionToken
    );

    // ── 1. Une conversation démarre et est traitée par l'IA ──
    const convAi = await prisma.conversation.create({
      data: {
        workspaceId: wsA.id,
        customerName: "Client IA Actif",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Support",
      },
    });
    const custMsg1 = await prisma.conversationMessage.create({
      data: {
        conversationId: convAi.id,
        senderType: "CUSTOMER",
        senderName: "Client IA Actif",
        content: "Quels sont vos horaires ?",
        isInternalNote: false,
      },
    });

    await t.test("1. Conversation démarre et est traitée par l'IA (AI_ACTIVE + 1 notif démarrage superviseur)", async () => {
      const autoRes = await executeControlledAutomation(
        {
          workspaceId: wsA.id,
          conversationId: convAi.id,
          messageId: custMsg1.id,
          customerMessage: custMsg1.content,
          insight: {
            insightId: `ins_start_${SUFFIX}`,
            decision: { status: RAG_DECISION_STATUS.ANSWERED, requiresHuman: false },
            proposal: {
              kind: "COMPANY_CONTEXT_ANSWER",
              currentText: "Nos bureaux sont ouverts du lundi au vendredi de 08h00 à 17h00.",
              clientSafeText: "Nos bureaux sont ouverts du lundi au vendredi de 08h00 à 17h00.",
              isGroundedInCompanyData: true,
            },
          },
          wsAiConfig: controlledCfg,
        },
        { skipMongoUpdate: true, publishPublicChatEventFn: async () => {} }
      );

      assert.equal(autoRes.executed, true);
      assert.equal(autoRes.action, "AUTO_SEND_REPLY");

      const fresh = await prisma.conversation.findUnique({ where: { id: convAi.id } });
      assert.equal(fresh.assignedAgentId, null);
      assert.equal(fresh.aiPaused, false);
      assert.equal(fresh.aiAutoReplyCount, 1);
      assert.equal(fresh.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.AI_ACTIVE);

      const ownerNotifs = await listUserNotifications(wsA.id, ownerA.id, { category: "AI_ACTIVITY" });
      assert.ok(
        ownerNotifs.notifications.some(
          (n) => n.type === NOTIFICATION_TYPES.AI_CONVERSATION_STARTED && n.conversationId === convAi.id
        ),
        "Le superviseur doit recevoir une notification AI_CONVERSATION_STARTED"
      );
    });

    // ── 2, 3, 4. Accès lecture seule autorisé vs refus non autorisé vs consultation ne suspend pas l'IA ──
    await t.test("2, 3, 4. Lecture seule autorisée, refus agent non autorisé, et consultation sans suspendre l'IA", async () => {
      // Test 2: Agent avec AI_CONVERSATIONS_VIEW lit en READ_ONLY
      const listRo = await request(app)
        .get(`/api/workspaces/${wsA.id}/agent/conversations?scope=ai`)
        .set("Cookie", authCookie(tokAgentRoA));
      assert.equal(listRo.status, 200);
      const foundRo = listRo.body.conversations.find((c) => c.id === convAi.id);
      assert.ok(foundRo, "L'agent autorisé doit voir la conversation IA dans scope=ai");
      assert.equal(foundRo.myAccessLevel, "READ_ONLY");
      assert.equal(foundRo.aiSupervision?.state, AI_SUPERVISION_STATES.AI_ACTIVE);
      assert.equal(foundRo.aiSupervision?.canTakeOver, false);

      const detailRo = await request(app)
        .get(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}`)
        .set("Cookie", authCookie(tokAgentRoA));
      assert.equal(detailRo.status, 200);
      assert.equal(detailRo.body.conversation.myAccessLevel, "READ_ONLY");

      // Lecture seule stricte : ni message, ni pause IA, ni changement statut, ni takeover
      const sendRo = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}/messages`)
        .set("Cookie", authCookie(tokAgentRoA))
        .send({ content: "Tentative envoi RO" });
      assert.equal(sendRo.status, 403);

      const pauseRo = await request(app)
        .patch(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}/ai-pause`)
        .set("Cookie", authCookie(tokAgentRoA))
        .send({ paused: true });
      assert.equal(pauseRo.status, 403);

      const takeoverRo = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}/takeover`)
        .set("Cookie", authCookie(tokAgentRoA));
      assert.equal(takeoverRo.status, 403);

      // Test 3: Agent non autorisé -> 403 et invisible dans sa liste
      const listUnauth = await request(app)
        .get(`/api/workspaces/${wsA.id}/agent/conversations?scope=ai`)
        .set("Cookie", authCookie(tokAgentUnauthA));
      assert.equal(listUnauth.status, 200);
      assert.equal(
        listUnauth.body.conversations.some((c) => c.id === convAi.id),
        false,
        "Agent non autorisé ne doit PAS voir la conversation IA"
      );

      const detailUnauth = await request(app)
        .get(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}`)
        .set("Cookie", authCookie(tokAgentUnauthA));
      assert.equal(detailUnauth.status, 403);

      // Test 4: La consultation n'a PAS suspendu l'IA
      const afterRead = await prisma.conversation.findUnique({ where: { id: convAi.id } });
      assert.equal(afterRead.aiPaused, false);
      assert.equal(afterRead.assignedAgentId, null);
      assert.equal(afterRead.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.AI_ACTIVE);
    });

    // ── 5, 6, 7, 12. Demande humaine explicite -> Résumé structuré -> Candidat pressenti -> Déclin -> Candidat #2 -> File d'attente ──
    const convHandoff = await prisma.conversation.create({
      data: {
        workspaceId: wsA.id,
        customerName: "Client Escalade Humaine",
        channel: "PORTAL",
        status: "ACTIVE",
        category: "Support",
      },
    });
    const handoffMsg = await prisma.conversationMessage.create({
      data: {
        conversationId: convHandoff.id,
        senderType: "CUSTOMER",
        senderName: "Client Escalade Humaine",
        content: "Je veux parler à un conseiller humain maintenant svp",
        isInternalNote: false,
      },
    });

    let firstCandidateId = null;
    let secondCandidateId = null;

    await t.test("5, 6, 7, 12. Transfert humain, résumé structuré, candidat pressenti, déclin -> 2e candidat -> mise en attente + notifications ciblées", async () => {
      const handoffRes = await executeControlledAutomation(
        {
          workspaceId: wsA.id,
          conversationId: convHandoff.id,
          messageId: handoffMsg.id,
          customerMessage: handoffMsg.content,
          recentMessages: [handoffMsg],
          insight: {
            insightId: `ins_ho_${SUFFIX}`,
            decision: { status: RAG_DECISION_STATUS.HUMAN_HANDOFF, requiresHuman: true, reasonCode: "EXPLICIT_HUMAN_REQUEST" },
            proposal: { kind: "HOLDING_DRAFT", currentText: null },
            companyFacts: ["Entreprise Alpha · Ouvert 08h-17h"],
          },
          wsAiConfig: controlledCfg,
        },
        {
          skipMongoUpdate: true,
          generateHandoffSummaryFn: async () => "• Motif : Demande explicite d'un conseiller\n• Action : Reprendre l'échange",
          publishPublicChatEventFn: async () => {},
        }
      );

      assert.equal(handoffRes.executed, true);
      assert.equal(handoffRes.action, "AUTO_HANDOFF_TO_HUMAN");
      assert.ok(handoffRes.proposedAgentId, "Un candidat valide doit être pressenti");
      assert.equal(handoffRes.assignedAgentId, null, "Agent pressenti != agent affecté");
      assert.ok(handoffRes.structuredSummary?.initialReason, "Résumé structuré complet requis");
      assert.ok(Array.isArray(handoffRes.structuredSummary?.confirmedFacts));
      assert.ok(Array.isArray(handoffRes.structuredSummary?.customerStatements));
      assert.ok(Array.isArray(handoffRes.structuredSummary?.aiHypotheses));

      firstCandidateId = handoffRes.proposedAgentId;
      assert.ok([agentTakeoverA.id, agentSecondA.id].includes(firstCandidateId));

      // Vérifier notification ciblée uniquement au candidat pressenti (pas à agentUnauthA!)
      const candNotifs = await listUserNotifications(wsA.id, firstCandidateId);
      assert.ok(
        candNotifs.notifications.some(
          (n) =>
            n.type === NOTIFICATION_TYPES.AI_HANDOFF_PROPOSED &&
            n.conversationId === convHandoff.id &&
            n.metadata?.roleStatus === "PROPOSED"
        ),
        "Le candidat pressenti doit recevoir AI_HANDOFF_PROPOSED"
      );
      const unauthNotifs = await listUserNotifications(wsA.id, agentUnauthA.id);
      assert.equal(
        unauthNotifs.notifications.some((n) => n.conversationId === convHandoff.id),
        false,
        "Un agent non concerné ne doit recevoir aucune notification"
      );

      // Le candidat #1 décline -> le système doit proposer au candidat #2 !
      const tokCand1 = firstCandidateId === agentTakeoverA.id ? tokAgentTakeoverA : tokAgentSecondA;
      const dec1 = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convHandoff.id}/handoff/decline`)
        .set("Cookie", authCookie(tokCand1))
        .send({ reason: "Occupé sur appel prioritaire" });
      assert.equal(dec1.status, 200);
      assert.equal(dec1.body.nextProposal?.outcome, "PROPOSED");
      secondCandidateId = dec1.body.nextProposal?.proposedAgentId;
      assert.ok(secondCandidateId && secondCandidateId !== firstCandidateId, "Doit basculer vers le 2e candidat");

      // Le candidat #2 décline aussi -> aucun autre candidat -> WAITING_ASSIGNMENT + alerte superviseur
      const tokCand2 = secondCandidateId === agentTakeoverA.id ? tokAgentTakeoverA : tokAgentSecondA;
      const dec2 = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convHandoff.id}/handoff/decline`)
        .set("Cookie", authCookie(tokCand2))
        .send({ reason: "Indisponible" });
      assert.equal(dec2.status, 200);
      assert.equal(dec2.body.nextProposal?.outcome, "WAITING_QUEUE");

      const queuedConv = await prisma.conversation.findUnique({ where: { id: convHandoff.id } });
      assert.equal(queuedConv.status, "WAITING_ASSIGNMENT");
      assert.equal(queuedConv.assignedAgentId, null);
      assert.equal(queuedConv.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.WAITING_ASSIGNMENT);

      const ownerAlerts = await listUserNotifications(wsA.id, ownerA.id, { category: "CRITICAL_ALERT" });
      assert.ok(
        ownerAlerts.notifications.some(
          (n) => n.type === NOTIFICATION_TYPES.AI_HANDOFF_NO_CANDIDATE && n.conversationId === convHandoff.id
        ),
        "Le superviseur doit être alerté lorsqu'aucun candidat n'est disponible"
      );
    });

    // ── 8, 9, 10. Takeover concurrent (2 agents simultanés) + blocage réponse IA tardive ──
    await t.test("8, 9, 10. Prise en main atomique concurrente (1 gagne 200, 1 reçoit 409) + bloque réponse IA tardive", async () => {
      const [r1, r2] = await Promise.all([
        request(app)
          .post(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}/takeover`)
          .set("Cookie", authCookie(tokAgentTakeoverA))
          .send({ reason: "Reprise agent 1" }),
        request(app)
          .post(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}/takeover`)
          .set("Cookie", authCookie(tokAgentSecondA))
          .send({ reason: "Reprise agent 2" }),
      ]);

      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409], `Exactement 1 takeover doit réussir (200) et le concurrent échouer (409), reçu ${statuses}`);

      const takenConv = await prisma.conversation.findUnique({ where: { id: convAi.id } });
      assert.equal(takenConv.aiPaused, true);
      assert.ok([agentTakeoverA.id, agentSecondA.id].includes(takenConv.assignedAgentId));
      assert.equal(takenConv.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.HUMAN_ASSIGNED);

      // Test 9: Tentative de réponse IA tardive après takeover -> STRICTEMENT BLOQUÉE !
      const msgCountBefore = await prisma.conversationMessage.count({ where: { conversationId: convAi.id, senderType: "AI" } });
      const lateMsg = await prisma.conversationMessage.create({
        data: {
          conversationId: convAi.id,
          senderType: "CUSTOMER",
          senderName: "Client IA Actif",
          content: "Autre question ?",
          isInternalNote: false,
        },
      });
      const lateAiRes = await executeControlledAutomation(
        {
          workspaceId: wsA.id,
          conversationId: convAi.id,
          messageId: lateMsg.id,
          customerMessage: lateMsg.content,
          insight: {
            insightId: `ins_late_${SUFFIX}`,
            decision: { status: RAG_DECISION_STATUS.ANSWERED, requiresHuman: false },
            proposal: {
              kind: "COMPANY_CONTEXT_ANSWER",
              currentText: "Réponse tardive interdite.",
              clientSafeText: "Réponse tardive interdite.",
              isGroundedInCompanyData: true,
            },
          },
          wsAiConfig: controlledCfg,
        },
        { skipMongoUpdate: true, skipDedupeLock: true }
      );
      assert.equal(lateAiRes.executed, false);
      assert.equal(lateAiRes.action, "PAUSED_BY_HUMAN");
      const msgCountAfter = await prisma.conversationMessage.count({ where: { conversationId: convAi.id, senderType: "AI" } });
      assert.equal(msgCountAfter, msgCountBefore, "Aucune réponse IA tardive ne doit être publiée après reprise humaine");
    });

    // ── 11. Notifications persistantes et sans doublons ──
    await t.test("11. Notifications persistantes en PostgreSQL et strictement dédupliquées", async () => {
      const dedupeKey = `dedupe-test-${SUFFIX}`;
      const n1 = await createAndDispatchNotification({
        workspaceId: wsA.id,
        userId: ownerA.id,
        type: NOTIFICATION_TYPES.AI_SENSITIVE_ALERT,
        category: "CRITICAL_ALERT",
        severity: "CRITICAL",
        title: "Alerte test unique",
        body: "Test idempotence notification",
        conversationId: convHandoff.id,
        dedupeKey,
      });
      const n2 = await createAndDispatchNotification({
        workspaceId: wsA.id,
        userId: ownerA.id,
        type: NOTIFICATION_TYPES.AI_SENSITIVE_ALERT,
        category: "CRITICAL_ALERT",
        severity: "CRITICAL",
        title: "Alerte test unique",
        body: "Test idempotence notification",
        conversationId: convHandoff.id,
        dedupeKey,
      });

      assert.ok(n1?.id);
      assert.equal(n2, null, "Le doublon avec même dedupeKey doit être ignoré");
      const count = await prisma.workspaceNotification.count({
        where: { workspaceId: wsA.id, userId: ownerA.id, dedupeKey },
      });
      assert.equal(count, 1);
    });

    // ── 13 & 14. Centre de contrôle (AuditLog) + autorisation Pulse SSE ──
    await t.test("13 & 14. Traçabilité Centre de contrôle et filtrage temps réel Pulse SSE", async () => {
      const auditRows = await prisma.auditLog.findMany({
        where: { workspaceId: wsA.id },
        select: { action: true, entityId: true },
      });
      const actions = new Set(auditRows.map((a) => a.action));
      assert.ok(actions.has("AI_CONVERSATION_STARTED"));
      assert.ok(actions.has("AI_HANDOFF_PROPOSED"));
      assert.ok(actions.has("AI_HANDOFF_DECLINED"));
      assert.ok(actions.has("AI_HANDOFF_NO_CANDIDATE"));
      assert.ok(actions.has("AI_HUMAN_TAKEOVER"));

      // Pulse SSE authorization check on a fresh AI_ACTIVE conversation
      const convPulse = await prisma.conversation.create({
        data: {
          workspaceId: wsA.id,
          customerName: "Client Pulse IA",
          channel: "PORTAL",
          status: "ACTIVE",
          aiAutoReplyCount: 1,
          aiSupervisionState: { supervisionStatus: AI_SUPERVISION_STATES.AI_ACTIVE },
        },
      });
      const pulseEvt = { type: PULSE_EVENT_TYPES.AI_SUPERVISION_UPDATED, conversationId: convPulse.id };
      assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, ownerA.id, ROLES.OWNER, pulseEvt), true);
      assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentRoA.id, ROLES.AGENT, pulseEvt), true);
      assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentUnauthA.id, ROLES.AGENT, pulseEvt), false);
      assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, ownerB.id, ROLES.OWNER, pulseEvt), false);
    });

    // ── 15. Isolation multi-workspace stricte ──
    await t.test("15. Isolation stricte entre Workspace A et Workspace B", async () => {
      const crossDetail = await request(app)
        .get(`/api/workspaces/${wsA.id}/agent/conversations/${convAi.id}`)
        .set("Cookie", authCookie(tokOwnerB));
      assert.equal(crossDetail.status, 403);

      const crossTakeover = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convHandoff.id}/takeover`)
        .set("Cookie", authCookie(tokOwnerB));
      assert.equal(crossTakeover.status, 403);

      const ownerBNotifs = await listUserNotifications(wsB.id, ownerB.id);
      assert.equal(
        ownerBNotifs.notifications.some((n) => n.workspaceId === wsA.id),
        false
      );
    });

    // ── 16. Résilience panne Redis / SSE / Notifications ──
    await t.test("16. Panne SSE et notifications ne corrompt ni ne perd la conversation ni le transfert", async () => {
      const convOutage = await prisma.conversation.create({
        data: {
          workspaceId: wsA.id,
          customerName: "Client Panne Notif",
          channel: "PORTAL",
          status: "ACTIVE",
          category: "Support",
        },
      });

      const resOutage = await proposeHandoffToCandidate(
        {
          workspaceId: wsA.id,
          conversationId: convOutage.id,
          customerName: "Client Panne Notif",
          reasonCode: "OUTAGE_RESILIENCE_TEST",
          reasonLabel: "Test résilience panne",
        },
        {
          publishPulseEventFn: async () => {
            throw new Error("Redis/SSE DOWN");
          },
          createAndDispatchNotificationFn: async () => {
            throw new Error("Notification service DOWN");
          },
          invalidateWorkspaceDataCacheFn: async () => {
            throw new Error("Cache DOWN");
          },
        }
      );

      assert.equal(resOutage.outcome, "PROPOSED");
      const saved = await prisma.conversation.findUnique({ where: { id: convOutage.id } });
      assert.equal(saved.aiPaused, true);
      assert.equal(saved.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.HANDOFF_PROPOSED);
      assert.equal(saved.aiSupervisionState?.handoff?.proposedAgentId, resOutage.proposedAgentId);
    });

    // ── 17. Récupération d'une conversation en attente d'affectation + acceptation proposition HTTP ──
    await t.test("17. Conversation en attente d'affectation (WAITING_ASSIGNMENT) récupérable + acceptation proposition HTTP", async () => {
      // 17a. Re-propose on a fresh conversation and test HTTP POST /handoff/accept
      const convAccept = await prisma.conversation.create({
        data: {
          workspaceId: wsA.id,
          customerName: "Client Acceptation Reprise",
          channel: "PORTAL",
          status: "ACTIVE",
          category: "Support",
        },
      });
      const prop = await proposeHandoffToCandidate({
        workspaceId: wsA.id,
        conversationId: convAccept.id,
        customerName: "Client Acceptation Reprise",
        reasonCode: "EXPLICIT_HUMAN_REQUEST",
        reasonLabel: "Client demande un conseiller",
      });
      assert.equal(prop.outcome, "PROPOSED");
      const tokPropCand = prop.proposedAgentId === agentTakeoverA.id ? tokAgentTakeoverA : tokAgentSecondA;
      const acceptRes = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convAccept.id}/handoff/accept`)
        .set("Cookie", authCookie(tokPropCand));
      assert.equal(acceptRes.status, 200);
      const acceptedConv = await prisma.conversation.findUnique({ where: { id: convAccept.id } });
      assert.equal(acceptedConv.assignedAgentId, prop.proposedAgentId);
      assert.equal(acceptedConv.aiPaused, true);
      assert.equal(acceptedConv.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.HUMAN_ASSIGNED);
      assert.equal(acceptedConv.aiSupervisionState?.handoff?.status, "ACCEPTED");

      // 17b. Active Waiting Room: while HANDOFF_PROPOSED / WAITING_ASSIGNMENT (before human accepts),
      // customer details are acknowledged & appended to advisor brief, wait-checks are reassured,
      // and once a human takes over/accepts, a SYSTEM "a rejoint la conversation" message is saved
      // and AI becomes 100% silent!
      const waitDetailMsg = await prisma.conversationMessage.create({
        data: {
          conversationId: convHandoff.id,
          senderType: "CUSTOMER",
          senderName: "Client Escalade Humaine",
          content: "Au fait, mon numéro de commande est CMD-8842",
          isInternalNote: false,
        },
      });
      const waitAck = await executeControlledAutomation(
        {
          workspaceId: wsA.id,
          conversationId: convHandoff.id,
          messageId: waitDetailMsg.id,
          customerMessage: waitDetailMsg.content,
          insight: {
            insightId: `ins_wait_detail_${SUFFIX}`,
            decision: { status: RAG_DECISION_STATUS.HUMAN_HANDOFF, requiresHuman: true },
            proposal: { kind: "HOLDING_DRAFT", currentText: null },
          },
          wsAiConfig: controlledCfg,
        },
        { skipMongoUpdate: true, publishPublicChatEventFn: async () => {} }
      );
      assert.equal(waitAck.executed, true);
      assert.equal(waitAck.action, "WAITING_ROOM_DETAIL_CAPTURED");

      const waitCheckMsg = await prisma.conversationMessage.create({
        data: {
          conversationId: convHandoff.id,
          senderType: "CUSTOMER",
          senderName: "Client Escalade Humaine",
          content: "Vous êtes toujours là ?",
          isInternalNote: false,
        },
      });
      const waitCheckRes = await executeControlledAutomation(
        {
          workspaceId: wsA.id,
          conversationId: convHandoff.id,
          messageId: waitCheckMsg.id,
          customerMessage: waitCheckMsg.content,
          insight: {
            insightId: `ins_wait_check_${SUFFIX}`,
            decision: { status: RAG_DECISION_STATUS.HUMAN_HANDOFF, requiresHuman: true },
            proposal: { kind: "HOLDING_DRAFT", currentText: null },
          },
          wsAiConfig: controlledCfg,
        },
        { skipMongoUpdate: true, publishPublicChatEventFn: async () => {} }
      );
      assert.equal(waitCheckRes.executed, true);
      assert.equal(waitCheckRes.action, "WAITING_ROOM_REASSURANCE");

      const convWithDetail = await prisma.conversation.findUnique({ where: { id: convHandoff.id } });
      assert.ok(
        (convWithDetail.aiSupervisionState?.handoff?.structuredSummary?.customerStatements || []).some((s) =>
          s.includes("CMD-8842")
        ),
        "Le complément client envoyé en salle d'attente doit enrichir le résumé structuré pour le conseiller"
      );

      // 17c. Recover queued WAITING_ASSIGNMENT conversation via takeover -> SYSTEM "a rejoint la conversation" saved & AI becomes 100% silent
      const recoverRes = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/conversations/${convHandoff.id}/takeover`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ reason: "Récupération file d'attente" });
      assert.equal(recoverRes.status, 200);
      const recovered = await prisma.conversation.findUnique({ where: { id: convHandoff.id } });
      assert.equal(recovered.assignedAgentId, ownerA.id);
      assert.equal(recovered.status, "ACTIVE");
      assert.equal(recovered.aiSupervisionState?.supervisionStatus, AI_SUPERVISION_STATES.HUMAN_ASSIGNED);

      const sysJoinMsg = await prisma.conversationMessage.findFirst({
        where: { conversationId: convHandoff.id, senderType: "SYSTEM", isInternalNote: false },
        orderBy: { createdAt: "desc" },
      });
      assert.ok(sysJoinMsg && /a rejoint la conversation/i.test(sysJoinMsg.content));

      // After human takeover, even waiting-room replies MUST be strictly blocked (100% silence!)
      const postTakeoverMsg = await prisma.conversationMessage.create({
        data: {
          conversationId: convHandoff.id,
          senderType: "CUSTOMER",
          senderName: "Client Escalade Humaine",
          content: "Merci, vous êtes là ?",
          isInternalNote: false,
        },
      });
      const postTakeoverAi = await executeControlledAutomation(
        {
          workspaceId: wsA.id,
          conversationId: convHandoff.id,
          messageId: postTakeoverMsg.id,
          customerMessage: postTakeoverMsg.content,
          insight: {
            insightId: `ins_post_take_${SUFFIX}`,
            decision: { status: RAG_DECISION_STATUS.HUMAN_HANDOFF, requiresHuman: true },
            proposal: { kind: "HOLDING_DRAFT", currentText: null },
          },
          wsAiConfig: controlledCfg,
        },
        { skipMongoUpdate: true, skipDedupeLock: true }
      );
      assert.equal(postTakeoverAi.executed, false);
      assert.equal(postTakeoverAi.action, "PAUSED_BY_HUMAN");
    });
  } finally {
    if (wsA) {
      await Promise.all([
        clearUserPresence({ workspaceId: wsA.id, userId: agentTakeoverA.id }).catch(() => {}),
        clearUserPresence({ workspaceId: wsA.id, userId: agentSecondA.id }).catch(() => {}),
      ]);
    }
    await prisma.workspace
      .deleteMany({ where: { id: { in: createdWorkspaces.map((w) => w.id) } } })
      .catch(() => {});
    await prisma.user
      .deleteMany({ where: { id: { in: createdUsers.map((u) => u.id) } } })
      .catch(() => {});
  }
});
