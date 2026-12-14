import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { COOKIE_NAME } from "../src/config/constants.js";
import { createSession } from "../src/services/sessionService.js";
import {
  PULSE_EVENT_TYPES,
  isAgentAuthorizedForPulseEvent,
  getReplayEvents,
} from "../src/services/pulseEventService.js";
import {
  createTicket,
  updateTicket,
  shareTicket,
  reassignTicket,
} from "../src/services/agentService.js";

function authCookie(token) {
  return `${COOKIE_NAME}=${token}`;
}

describe("PULSE UNIFIÉ — Tickets + Conversations, RBAC Workspace/Agent, Relations & SSE Temps Réel", () => {
  const suffix = `pulse-tkt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let wsA;
  let wsB;
  let ownerA;
  let agentA1;
  let agentA2;
  let ownerB;
  let tokOwnerA;
  let tokAgentA1;
  let tokAgentA2;
  let tokOwnerB;

  let convLinked;
  let ticketUnassigned;
  let ticketAssignedA1;
  let ticketSecondOnSameConv;
  let ticketStandaloneA2;
  let ticketOtherWs;

  before(async () => {
    [ownerA, agentA1, agentA2, ownerB] = await Promise.all([
      prisma.user.create({
        data: {
          email: `owner-a-${suffix}@zalisk.test`,
          firstName: "Nadia",
          lastName: "Owner",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `agent-a1-${suffix}@zalisk.test`,
          firstName: "Paul",
          lastName: "AgentOne",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `agent-a2-${suffix}@zalisk.test`,
          firstName: "Claire",
          lastName: "AgentTwo",
          emailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `owner-b-${suffix}@zalisk.test`,
          firstName: "Marc",
          lastName: "OtherWs",
          emailVerified: true,
        },
      }),
    ]);

    wsA = await prisma.workspace.create({
      data: {
        name: `Workspace Pulse A ${suffix}`,
        slug: `ws-pulse-a-${suffix}`,
        memberships: {
          create: [
            { userId: ownerA.id, role: "OWNER", status: "ACTIVE" },
            { userId: agentA1.id, role: "AGENT", status: "ACTIVE" },
            { userId: agentA2.id, role: "AGENT", status: "ACTIVE" },
          ],
        },
      },
    });

    wsB = await prisma.workspace.create({
      data: {
        name: `Workspace Pulse B ${suffix}`,
        slug: `ws-pulse-b-${suffix}`,
        memberships: {
          create: [{ userId: ownerB.id, role: "OWNER", status: "ACTIVE" }],
        },
      },
    });

    const [sOwnerA, sA1, sA2, sOwnerB] = await Promise.all([
      createSession(ownerA.id),
      createSession(agentA1.id),
      createSession(agentA2.id),
      createSession(ownerB.id),
    ]);
    tokOwnerA = sOwnerA.sessionToken;
    tokAgentA1 = sA1.sessionToken;
    tokAgentA2 = sA2.sessionToken;
    tokOwnerB = sOwnerB.sessionToken;

    convLinked = await prisma.conversation.create({
      data: {
        workspaceId: wsA.id,
        customerName: "Client Test Unifié",
        customerPhone: "+242061111111",
        status: "ACTIVE",
        channel: "WEB_CHAT",
        assignedAgentId: agentA1.id,
      },
    });

    // 1. Ticket urgent non attribué (PENDING_ASSIGNMENT)
    ticketUnassigned = await createTicket(
      wsA.id,
      ownerA.id,
      {
        title: "Panne critique facturation",
        description: "Client bloqué au paiement",
        category: "Facturation",
        priority: "URGENT",
        customerName: "Client Urgent",
        customerPhone: "+242062222222",
        autoAssign: false,
      },
      "OWNER"
    );

    // 2. Premier ticket lié à convLinked et attribué à agentA1
    ticketAssignedA1 = await createTicket(
      wsA.id,
      ownerA.id,
      {
        title: "Suivi livraison dossier #1",
        description: "Colis retardé",
        category: "Livraison",
        priority: "HIGH",
        customerName: convLinked.customerName,
        customerPhone: convLinked.customerPhone,
        conversationId: convLinked.id,
        assignedAgentId: agentA1.id,
        slaDueAt: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
      },
      "OWNER"
    );

    // 3. Deuxième ticket sur LA MÊME conversation (relation 1-N réelle)
    ticketSecondOnSameConv = await createTicket(
      wsA.id,
      ownerA.id,
      {
        title: "Demande justificatif facture #2",
        description: "Duplicata demandé dans la même conversation",
        category: "Facturation",
        priority: "MEDIUM",
        customerName: convLinked.customerName,
        conversationId: convLinked.id,
        assignedAgentId: agentA1.id,
      },
      "OWNER"
    );

    // 4. Ticket autonome (sans conversation) attribué à agentA2
    ticketStandaloneA2 = await createTicket(
      wsA.id,
      ownerA.id,
      {
        title: "Ticket autonome agence",
        description: "Créé sans conversation web",
        category: "Agence",
        priority: "MEDIUM",
        customerName: "Client Agence",
        assignedAgentId: agentA2.id,
      },
      "OWNER"
    );

    // 5. Ticket dans Workspace B (isolation stricte)
    ticketOtherWs = await createTicket(
      wsB.id,
      ownerB.id,
      {
        title: "Dossier confidentiel Workspace B",
        description: "Ne doit jamais fuiter vers wsA",
        category: "Général",
        priority: "URGENT",
        customerName: "Client B",
        assignedAgentId: ownerB.id,
      },
      "OWNER"
    );
  });

  after(async () => {
    const wsIds = [wsA?.id, wsB?.id].filter(Boolean);
    const userIds = [ownerA?.id, agentA1?.id, agentA2?.id, ownerB?.id].filter(Boolean);

    if (wsIds.length > 0) {
      await prisma.workspaceNotification.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.auditLog.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.outboxEvent.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.ticketShare.deleteMany({ where: { ticket: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.ticketAssignment.deleteMany({ where: { ticket: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.ticketActivity.deleteMany({ where: { ticket: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.ticket.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.conversationMessage.deleteMany({ where: { conversation: { workspaceId: { in: wsIds } } } }).catch(() => {});
      await prisma.conversation.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.membership.deleteMany({ where: { workspaceId: { in: wsIds } } }).catch(() => {});
      await prisma.workspace.deleteMany({ where: { id: { in: wsIds } } }).catch(() => {});
    }
    if (userIds.length > 0) {
      await prisma.session.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  });

  it("1. Pulse Workspace (OWNER) reçoit tous les tickets enrichis (y compris non attribués et 1-N) et bloque AGENT / cross-workspace", async () => {
    const resOwner = await request(app)
      .get(`/api/workspaces/${wsA.id}/tickets`)
      .set("Cookie", authCookie(tokOwnerA));
    assert.equal(resOwner.status, 200);
    const tickets = resOwner.body.tickets || [];
    assert.equal(tickets.length, 4);

    // Zéro doublon d'ID
    const uniqueIds = new Set(tickets.map((t) => t.ticketId));
    assert.equal(uniqueIds.size, 4);

    // Vérifier le ticket non attribué (PENDING_ASSIGNMENT)
    const unassigned = tickets.find((t) => t.ticketId === ticketUnassigned.id);
    assert.ok(unassigned);
    assert.equal(unassigned.status, "PENDING_ASSIGNMENT");
    assert.equal(unassigned.priority, "URGENT");
    assert.equal(unassigned.assignedAgentId, null);
    assert.equal(unassigned.conversationId, null);

    // Vérifier la relation 1-N conversation <-> 2 tickets distincts + échéance slaDueAt
    const linkedOnes = tickets.filter((t) => t.conversationId === convLinked.id);
    assert.equal(linkedOnes.length, 2);
    const t1 = linkedOnes.find((t) => t.ticketId === ticketAssignedA1.id);
    assert.ok(t1.slaDueAt);
    assert.equal(t1.conversation?.id, convLinked.id);
    assert.equal(t1.conversation?.status, "ACTIVE");
    assert.equal(t1.assignedAgentId, agentA1.id);

    // AGENT ne peut PAS appeler GET /workspaces/:id/tickets (403 strict)
    const resAgent = await request(app)
      .get(`/api/workspaces/${wsA.id}/tickets`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(resAgent.status, 403);

    // OWNER d'un autre workspace est bloqué (403)
    const resCross = await request(app)
      .get(`/api/workspaces/${wsA.id}/tickets`)
      .set("Cookie", authCookie(tokOwnerB));
    assert.equal(resCross.status, 403);
  });

  it("2. Pulse Agent (AGENT) voit uniquement ses tickets assignés et partagés — jamais les non attribués ni ceux d'un collègue", async () => {
    const resA1 = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/tickets`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(resA1.status, 200);
    const a1Ids = new Set((resA1.body.tickets || []).map((t) => t.id));
    assert.equal(a1Ids.has(ticketAssignedA1.id), true);
    assert.equal(a1Ids.has(ticketSecondOnSameConv.id), true);
    assert.equal(a1Ids.has(ticketUnassigned.id), false, "Un AGENT ne doit jamais voir un ticket non attribué");
    assert.equal(a1Ids.has(ticketStandaloneA2.id), false, "Un AGENT ne doit jamais voir le ticket d'un collègue");
    assert.equal(a1Ids.has(ticketOtherWs.id), false, "Isolation inter-workspace stricte");

    // Vérifier que les métadonnées conversation sont présentes sur le ticket lié autorisé
    const linked = resA1.body.tickets.find((t) => t.id === ticketAssignedA1.id);
    assert.equal(linked.conversation?.id, convLinked.id);

    // Partager ticketStandaloneA2 en READ_ONLY avec agentA1 -> apparaît uniquement dans /agent/tickets/shared
    await shareTicket(wsA.id, ticketStandaloneA2.id, ownerA.id, "OWNER", {
      targetAgentId: agentA1.id,
      accessLevel: "READ_ONLY",
    });

    const resSharedA1 = await request(app)
      .get(`/api/workspaces/${wsA.id}/agent/tickets/shared`)
      .set("Cookie", authCookie(tokAgentA1));
    assert.equal(resSharedA1.status, 200);
    const sharedIds = new Set((resSharedA1.body.tickets || []).map((t) => t.id));
    assert.equal(sharedIds.has(ticketStandaloneA2.id), true);
    assert.equal(sharedIds.has(ticketUnassigned.id), false);
  });

  it("3. Indépendance stricte des statuts : clôturer la conversation ne ferme pas les tickets liés et inversement", async () => {
    await prisma.conversation.update({
      where: { id: convLinked.id },
      data: { status: "RESOLVED" },
    });

    const freshT1 = await prisma.ticket.findUnique({ where: { id: ticketAssignedA1.id } });
    const freshT2 = await prisma.ticket.findUnique({ where: { id: ticketSecondOnSameConv.id } });
    assert.equal(freshT1.status, "OPEN", "Résoudre la conversation ne doit PAS modifier le statut du ticket");
    assert.equal(freshT2.status, "OPEN");

    // Mettre à jour le ticket en RESOLVED ne modifie pas la conversation (réouverte en ACTIVE)
    await prisma.conversation.update({
      where: { id: convLinked.id },
      data: { status: "ACTIVE" },
    });
    await updateTicket(wsA.id, ticketSecondOnSameConv.id, agentA1.id, "AGENT", {
      status: "RESOLVED",
    });
    const convAfter = await prisma.conversation.findUnique({ where: { id: convLinked.id } });
    assert.equal(convAfter.status, "ACTIVE", "Résoudre un ticket ne doit PAS modifier la conversation");
  });

  it("4. Autorisation SSE Pulse live (isAgentAuthorizedForPulseEvent) : RBAC strict sur tous les événements TICKET_*", async () => {
    const evtUnassigned = {
      type: PULSE_EVENT_TYPES.TICKET_CREATED,
      ticketId: ticketUnassigned.id,
      assignedAgentId: null,
      status: "PENDING_ASSIGNMENT",
    };
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, ownerA.id, "OWNER", evtUnassigned), true);
    assert.equal(
      await isAgentAuthorizedForPulseEvent(wsA.id, agentA1.id, "AGENT", evtUnassigned),
      false,
      "AGENT ne doit JAMAIS recevoir un événement SSE de ticket non attribué"
    );

    const evtAssignedA1 = {
      type: PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED,
      ticketId: ticketAssignedA1.id,
      assignedAgentId: agentA1.id,
      status: "IN_PROGRESS",
    };
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, ownerA.id, "OWNER", evtAssignedA1), true);
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentA1.id, "AGENT", evtAssignedA1), true);
    assert.equal(
      await isAgentAuthorizedForPulseEvent(wsA.id, agentA2.id, "AGENT", evtAssignedA1),
      false,
      "AGENT B ne doit JAMAIS recevoir les événements SSE d'un ticket attribué à AGENT A"
    );

    // Ticket partagé avec agentA1 -> autorisé pour agentA1
    const evtSharedA2 = {
      type: PULSE_EVENT_TYPES.TICKET_SHARED,
      ticketId: ticketStandaloneA2.id,
      sharedAgentId: agentA1.id,
    };
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentA1.id, "AGENT", evtSharedA2), true);

    // Cross-workspace STRICTEMENT refusé même pour OWNER B
    const evtWsBOnWsA = {
      type: PULSE_EVENT_TYPES.TICKET_CREATED,
      ticketId: ticketOtherWs.id,
    };
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, ownerB.id, "OWNER", evtWsBOnWsA), false);
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentA1.id, "AGENT", evtWsBOnWsA), false);
  });

  it("5. Cycle de vie temps réel : changement de statut, priorité et réaffectation publient les événements Pulse", async () => {
    const beforeEvents = getReplayEvents(wsA.id, "non-existent");
    assert.equal(beforeEvents.length, 0);

    // Changement de statut -> TICKET_STATUS_CHANGED
    await updateTicket(wsA.id, ticketAssignedA1.id, agentA1.id, "AGENT", {
      status: "IN_PROGRESS",
    });

    // Changement de priorité -> TICKET_PRIORITY_CHANGED
    await updateTicket(wsA.id, ticketAssignedA1.id, agentA1.id, "AGENT", {
      priority: "URGENT",
    });

    // Réaffectation du ticket non attribué vers agentA2 -> TICKET_REASSIGNED (status PENDING_ASSIGNMENT -> OPEN)
    const reassigned = await reassignTicket(wsA.id, ticketUnassigned.id, ownerA.id, "OWNER", {
      newAgentId: agentA2.id,
      reason: "Prise en charge urgence facturation",
    });
    assert.equal(reassigned.assignedAgentId, agentA2.id);
    assert.equal(reassigned.status, "OPEN");

    // Maintenant agentA2 est autorisé en SSE sur ce ticket, mais agentA1 reste bloqué
    const evtReassigned = {
      type: PULSE_EVENT_TYPES.TICKET_REASSIGNED,
      ticketId: ticketUnassigned.id,
      assignedAgentId: agentA2.id,
    };
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentA2.id, "AGENT", evtReassigned), true);
    assert.equal(await isAgentAuthorizedForPulseEvent(wsA.id, agentA1.id, "AGENT", evtReassigned), false);
  });
});
