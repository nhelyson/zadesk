import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { COOKIE_NAME } from "../src/config/constants.js";
import { ROLES } from "../src/security/permissions.js";
import { createSession } from "../src/services/sessionService.js";
import {
  createWorkspaceForUser,
  createWorkspaceInvitation,
  acceptWorkspaceInvitation,
  suspendWorkspaceMember,
} from "../src/services/workspaceService.js";
import { assignConversation, rebalanceUnassignedConversations } from "../src/services/assignmentEngine.js";
import {
  recordHeartbeat,
  leavePresence,
  revokeSessionPresence,
  clearUserPresence,
  getUserPresence,
  PRESENCE_STATES,
} from "../src/services/presenceService.js";
import {
  PULSE_EVENT_TYPES,
  canAgentViewEvent,
  publishPulseMessageEvent,
  getReplayEvents,
  isAgentAuthorizedForPulseEvent,
} from "../src/services/pulseEventService.js";

describe("Système Centralisé d'Attribution, Supervision & Gestion des Conversations (37 scénarios)", () => {
  const ts = Date.now();
  const cookie = (tok) => `${COOKIE_NAME}=${tok}`;
  const createdUserIds = [];
  const createdWorkspaceIds = [];

  async function mkUser(tag, idx) {
    const u = await prisma.user.create({
      data: {
        email: `cas-${tag}-${ts}-${idx}@test.cg`,
        firstName: tag,
        lastName: `U${idx}`,
        emailVerified: true,
      },
    });
    createdUserIds.push(u.id);
    const s = await createSession(u.id);
    return { user: u, token: s.sessionToken };
  }

  async function mkWorkspace(ownerId, opts, withEntreprise = true) {
    const { workspace } = await createWorkspaceForUser(ownerId, opts);
    createdWorkspaceIds.push(workspace.id);
    if (withEntreprise) {
      await prisma.subscription.upsert({
        where: { workspaceId: workspace.id },
        update: { plan: "ENTREPRISE", status: "ACTIVE" },
        create: { workspaceId: workspace.id, plan: "ENTREPRISE", status: "ACTIVE" },
      });
    }
    return workspace;
  }

  async function setOnlineAvailable(workspaceId, userId, token, tabId = "tab-1") {
    await prisma.agentProfile.updateMany({
      where: { workspaceId, userId },
      data: { availability: "AVAILABLE" },
    });
    await recordHeartbeat({
      workspaceId,
      userId,
      sessionToken: token,
      tabId,
      idleMs: 0,
    });
  }

  async function createAndAssignConv(workspaceId, { category = "Général", name = "Client Engine" } = {}) {
    const conv = await prisma.conversation.create({
      data: {
        workspaceId,
        customerName: name,
        customerPhone: "+2420600000",
        category,
        status: "ACTIVE",
        assignedAgentId: null,
      },
    });
    return assignConversation({ conversationId: conv.id, workspaceId, category });
  }

  after(async () => {
    for (const userId of createdUserIds) {
      for (const workspaceId of createdWorkspaceIds) {
        await clearUserPresence({ workspaceId, userId }).catch(() => {});
      }
    }
    if (createdWorkspaceIds.length > 0) {
      await prisma.subscription.deleteMany({
        where: { workspaceId: { in: createdWorkspaceIds } },
      }).catch(() => {});
      await prisma.workspace.deleteMany({
        where: { id: { in: createdWorkspaceIds } },
      }).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      }).catch(() => {});
    }
  });

  // =========================================================================
  // A. Création d'entreprise / organisation (Scénarios 1 à 4)
  // =========================================================================
  describe("A. Création d'entreprise et adaptation organisationnelle", () => {
    it("1. Création d'entreprise individuelle -> le OWNER a un profil créé avec autoAssignmentEnabled = false", async () => {
      const owner = await mkUser("SoloOwner1", 1);
      const ws = await mkWorkspace(owner.user.id, {
        name: `Solo Shop ${ts}`,
        category: "Commerce",
        isPublic: true,
      }, false);

      const profile = await prisma.agentProfile.findUnique({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: owner.user.id } },
      });
      assert.ok(profile, "Le profil agent du OWNER doit être créé");
      assert.equal(profile.autoAssignmentEnabled, false);
      assert.equal(profile.availability, "AVAILABLE");
    });

    it("2. OWNER active son option 'recevoir automatiquement les demandes clients' -> reçoit les conversations publiques", async () => {
      const owner = await mkUser("SoloOwner2", 2);
      const ws = await mkWorkspace(owner.user.id, {
        name: `Solo Active ${ts}`,
        isPublic: true,
      }, false);

      await setOnlineAvailable(ws.id, owner.user.id, owner.token);

      const patchRes = await request(app)
        .patch(`/api/workspaces/${ws.id}/agent/profile`)
        .set("Cookie", cookie(owner.token))
        .send({ autoAssignmentEnabled: true, availability: "AVAILABLE" });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.body.profile.autoAssignmentEnabled, true);

      const chatRes = await request(app)
        .post(`/api/public/companies/${ws.slug}/chat`)
        .send({
          customerName: "Client Solo OptIn",
          message: "Bonjour patron, besoin d'aide !",
        });
      assert.ok([200, 201].includes(chatRes.status));

      const conv = await prisma.conversation.findUnique({
        where: { id: chatRes.body.conversationId },
      });
      assert.equal(conv.assignedAgentId, owner.user.id);
    });

    it("3. OWNER laisse cette option désactivée sans agent -> file non attribuée + notification OWNER", async () => {
      const owner = await mkUser("SoloOwner3", 3);
      const ws = await mkWorkspace(owner.user.id, {
        name: `Solo Queue ${ts}`,
        isPublic: true,
      }, false);
      await setOnlineAvailable(ws.id, owner.user.id, owner.token);

      const baseEv = await publishPulseMessageEvent(ws.id, {
        conversationId: "seed-before",
        messageId: "seed-before",
        senderType: "SYSTEM",
        senderName: "Système",
        content: "Init",
      });

      const chatRes = await request(app)
        .post(`/api/public/companies/${ws.slug}/chat`)
        .send({
          customerName: "Client Sans Reponse",
          message: "Y a-t-il quelqu'un ?",
        });
      assert.ok([200, 201].includes(chatRes.status));

      const conv = await prisma.conversation.findUnique({
        where: { id: chatRes.body.conversationId },
      });
      assert.equal(conv.assignedAgentId, null, "Le OWNER ne doit pas recevoir par défaut");

      const unassignedEv = getReplayEvents(ws.id, baseEv.id);
      const found = unassignedEv.find(
        (e) =>
          e.conversationId === conv.id &&
          e.type === PULSE_EVENT_TYPES.CONVERSATION_UNASSIGNED
      );
      assert.ok(found, "Un événement CONVERSATION_UNASSIGNED doit être émis");
      assert.equal(
        canAgentViewEvent(found, owner.user.id, ROLES.OWNER),
        true,
        "Le OWNER doit être notifié des conversations en attente"
      );
    });

    it("4. Petite entreprise OWNER + AGENTs sans manager -> fonctionnement complet et supervision OWNER", async () => {
      const owner = await mkUser("SmallOwner", 4);
      const ag1 = await mkUser("SmallAgent", 5);
      const ws = await mkWorkspace(owner.user.id, {
        name: `Small Biz ${ts}`,
        isPublic: true,
      });

      const inv = await createWorkspaceInvitation(ws.id, owner.user.id, {
        email: ag1.user.email,
        role: ROLES.AGENT,
      });
      await acceptWorkspaceInvitation(inv.token, ag1.user.id);
      await setOnlineAvailable(ws.id, owner.user.id, owner.token);
      await setOnlineAvailable(ws.id, ag1.user.id, ag1.token);

      const chatRes = await request(app)
        .post(`/api/public/companies/${ws.slug}/chat`)
        .send({ customerName: "Client PME", message: "Question commande" });
      assert.ok([200, 201].includes(chatRes.status));

      const conv = await prisma.conversation.findUnique({
        where: { id: chatRes.body.conversationId },
      });
      assert.equal(conv.assignedAgentId, ag1.user.id);

      const ownerList = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations`)
        .set("Cookie", cookie(owner.token));
      assert.equal(ownerList.status, 200);
      assert.ok(ownerList.body.conversations.some((c) => c.id === conv.id));
    });
  });

  // =========================================================================
  // B. Rôles et participation (Scénarios 5 à 8)
  // =========================================================================
  describe("B. Rôles et configuration de participation", () => {
    let ws, owner, admin, manager, agent;

    before(async () => {
      owner = await mkUser("RoleOwner", 10);
      admin = await mkUser("RoleAdmin", 11);
      manager = await mkUser("RoleManager", 12);
      agent = await mkUser("RoleAgent", 13);

      ws = await mkWorkspace(owner.user.id, {
        name: `Roles Corp ${ts}`,
        isPublic: true,
      });

      for (const [member, role] of [
        [admin, ROLES.ADMIN],
        [manager, ROLES.MANAGER],
        [agent, ROLES.AGENT],
      ]) {
        const inv = await createWorkspaceInvitation(ws.id, owner.user.id, {
          email: member.user.email,
          role,
        });
        await acceptWorkspaceInvitation(inv.token, member.user.id);
      }
    });

    it("5. AGENT créé/invité -> autoAssignmentEnabled = true par défaut", async () => {
      const p = await prisma.agentProfile.findUnique({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agent.user.id } },
      });
      assert.equal(p.autoAssignmentEnabled, true);
    });

    it("6. MANAGER et ADMIN créés/invités -> autoAssignmentEnabled = false par défaut", async () => {
      const [pm, pa] = await Promise.all([
        prisma.agentProfile.findUnique({
          where: { workspaceId_userId: { workspaceId: ws.id, userId: manager.user.id } },
        }),
        prisma.agentProfile.findUnique({
          where: { workspaceId_userId: { workspaceId: ws.id, userId: admin.user.id } },
        }),
      ]);
      assert.equal(pm.autoAssignmentEnabled, false);
      assert.equal(pa.autoAssignmentEnabled, false);
    });

    it("7. ADMIN/MANAGER avec option désactivée, même ONLINE + AVAILABLE, ne reçoit aucune conversation auto", async () => {
      await setOnlineAvailable(ws.id, admin.user.id, admin.token);
      await setOnlineAvailable(ws.id, manager.user.id, manager.token);
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: agent.user.id },
        data: { autoAssignmentEnabled: false },
      });

      const chatRes = await request(app)
        .post(`/api/public/companies/${ws.slug}/chat`)
        .send({ customerName: "Test Exclusion", message: "Pas d'admin svp" });
      assert.ok([200, 201].includes(chatRes.status));

      const conv = await prisma.conversation.findUnique({
        where: { id: chatRes.body.conversationId },
      });
      assert.equal(conv.assignedAgentId, null);

      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: agent.user.id },
        data: { autoAssignmentEnabled: true },
      });
    });

    it("8. Activation participation auto pour MANAGER ne change ni son rôle ni ses permissions", async () => {
      const patchRes = await request(app)
        .patch(`/api/workspaces/${ws.id}/agent/profile`)
        .set("Cookie", cookie(manager.token))
        .send({ autoAssignmentEnabled: true });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.body.profile.autoAssignmentEnabled, true);

      const membership = await prisma.membership.findUnique({
        where: { userId_workspaceId: { userId: manager.user.id, workspaceId: ws.id } },
      });
      assert.equal(membership.role, ROLES.MANAGER);

      // L'AGENT reste bloqué sur les endpoints superviseur même s'il participe à l'attribution
      const agentTicketsRes = await request(app)
        .get(`/api/workspaces/${ws.id}/tickets`)
        .set("Cookie", cookie(agent.token));
      assert.equal(agentTicketsRes.status, 403);
    });
  });

  // =========================================================================
  // C. Attribution équilibrée / Balanced Assignment (Scénarios 9 à 16)
  // =========================================================================
  describe("C. Attribution équilibrée, présence, disponibilité, capacité, compétences & concurrence", () => {
    let ws, owner, agA, agB, agC;

    before(async () => {
      owner = await mkUser("BalOwner", 20);
      agA = await mkUser("BalA", 21);
      agB = await mkUser("BalB", 22);
      agC = await mkUser("BalC", 23);

      ws = await mkWorkspace(owner.user.id, {
        name: `Balanced Corp ${ts}`,
        isPublic: true,
      });

      for (const ag of [agA, agB, agC]) {
        const inv = await createWorkspaceInvitation(ws.id, owner.user.id, {
          email: ag.user.email,
          role: ROLES.AGENT,
        });
        await acceptWorkspaceInvitation(inv.token, ag.user.id);
        await setOnlineAvailable(ws.id, ag.user.id, ag.token);
      }
    });

    it("9. AGENT A (1 conv) vs AGENT B (3 convs) -> AGENT A reçoit la nouvelle conversation", async () => {
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: agC.user.id },
        data: { autoAssignmentEnabled: false },
      });
      await prisma.conversation.create({
        data: { workspaceId: ws.id, customerName: "SeedA1", customerPhone: "+2420001", assignedAgentId: agA.user.id, status: "ACTIVE" },
      });
      await prisma.conversation.createMany({
        data: [
          { workspaceId: ws.id, customerName: "SeedB1", customerPhone: "+2420002", assignedAgentId: agB.user.id, status: "ACTIVE" },
          { workspaceId: ws.id, customerName: "SeedB2", customerPhone: "+2420003", assignedAgentId: agB.user.id, status: "ACTIVE" },
          { workspaceId: ws.id, customerName: "SeedB3", customerPhone: "+2420004", assignedAgentId: agB.user.id, status: "WAITING_CUSTOMER" },
        ],
      });

      const res = await createAndAssignConv(ws.id, { category: "Général" });
      assert.equal(res.agentId, agA.user.id);

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
    });

    it("10. Égalité de charge -> tie-break équitable par lastAssignedAt le plus ancien", async () => {
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: agC.user.id },
        data: { autoAssignmentEnabled: false },
      });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { lastAssignedAt: new Date(Date.now() - 1000) },
      });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agB.user.id } },
        data: { lastAssignedAt: new Date(Date.now() - 3600000) }, // B le plus ancien
      });

      const res = await createAndAssignConv(ws.id, { category: "Général" });
      assert.equal(res.agentId, agB.user.id);

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
    });

    it("11. Capacité max atteinte -> agent exclu et availability reste AVAILABLE", async () => {
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { maxCapacity: 1, availability: "AVAILABLE" },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agB.user.id, agC.user.id] } },
        data: { autoAssignmentEnabled: false },
      });
      await prisma.conversation.create({
        data: { workspaceId: ws.id, customerName: "FullA", customerPhone: "+242010", assignedAgentId: agA.user.id, status: "ACTIVE" },
      });

      const res = await createAndAssignConv(ws.id, { category: "Général" });
      assert.equal(res.agentId, null);

      const profileA = await prisma.agentProfile.findUnique({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
      });
      assert.equal(profileA.availability, "AVAILABLE", "availability ne doit pas être mutée par la capacité");

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { maxCapacity: 10 },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agB.user.id, agC.user.id] } },
        data: { autoAssignmentEnabled: true },
      });
    });

    it("12. Agent BUSY ou DND -> exclu de la distribution", async () => {
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { availability: "BUSY" },
      });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agB.user.id } },
        data: { availability: "DND" },
      });

      const res = await createAndAssignConv(ws.id, {});
      assert.equal(res.agentId, agC.user.id);

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agA.user.id, agB.user.id] } },
        data: { availability: "AVAILABLE" },
      });
    });

    it("13. Agent AWAY ou OFFLINE -> exclu de la distribution", async () => {
      await clearUserPresence({ workspaceId: ws.id, userId: agA.user.id }); // OFFLINE
      await recordHeartbeat({
        workspaceId: ws.id,
        userId: agB.user.id,
        sessionToken: agB.token,
        tabId: "tab-1",
        idleMs: 10 * 60 * 1000, // AWAY
      });
      await setOnlineAvailable(ws.id, agC.user.id, agC.token);

      const res = await createAndAssignConv(ws.id, {});
      assert.equal(res.agentId, agC.user.id);

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
      await setOnlineAvailable(ws.id, agA.user.id, agA.token);
      await setOnlineAvailable(ws.id, agB.user.id, agB.token);
    });

    it("14. Agent SUSPENDED -> exclu de la distribution", async () => {
      await prisma.membership.update({
        where: { userId_workspaceId: { userId: agA.user.id, workspaceId: ws.id } },
        data: { status: "SUSPENDED" },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: agB.user.id },
        data: { autoAssignmentEnabled: false },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: agC.user.id },
        data: { autoAssignmentEnabled: false },
      });

      const res = await createAndAssignConv(ws.id, {});
      assert.equal(res.agentId, null);

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
      await prisma.membership.update({
        where: { userId_workspaceId: { userId: agA.user.id, workspaceId: ws.id } },
        data: { status: "ACTIVE" },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agA.user.id, agB.user.id, agC.user.id] } },
        data: { autoAssignmentEnabled: true },
      });
    });

    it("15. Compétences requises -> sélection prioritaire de l'agent qualifié et éligible", async () => {
      const skill = await prisma.skill.create({
        data: { workspaceId: ws.id, name: "Facturation", isActive: true },
      });
      const profB = await prisma.agentProfile.findUnique({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agB.user.id } },
      });
      await prisma.agentSkill.create({
        data: {
          agentProfileId: profB.id,
          skillId: skill.id,
          validatedAt: new Date(),
        },
      });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agB.user.id } },
        data: { lastAssignedAt: new Date() },
      });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { lastAssignedAt: new Date(Date.now() - 86400000) },
      });

      const res = await createAndAssignConv(ws.id, { category: "Facturation" });
      assert.equal(res.agentId, agB.user.id, "L'agent spécialisé Facturation doit être retenu en priorité");
    });

    it("16. Concurrence : créations simultanées ne dépassent jamais maxCapacity", async () => {
      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { maxCapacity: 2, availability: "AVAILABLE", autoAssignmentEnabled: true },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agB.user.id, agC.user.id] } },
        data: { autoAssignmentEnabled: false },
      });

      const parallelCreates = Array.from({ length: 5 }, (_, i) =>
        request(app)
          .post(`/api/public/companies/${ws.slug}/chat`)
          .send({
            customerName: `Concurrent ${i}`,
            message: `Message parallèle ${i}`,
          })
      );
      const responses = await Promise.all(parallelCreates);
      for (const r of responses) {
        assert.ok([200, 201].includes(r.status));
      }

      const assignedToA = await prisma.conversation.count({
        where: { workspaceId: ws.id, assignedAgentId: agA.user.id, status: { in: ["ACTIVE", "WAITING_CUSTOMER"] } },
      });
      const unassignedCount = await prisma.conversation.count({
        where: { workspaceId: ws.id, assignedAgentId: null },
      });
      assert.equal(assignedToA, 2, "Exactement maxCapacity (2) conversations doivent être attribuées à A");
      assert.equal(unassignedCount, 3, "Les 3 surplus doivent rester non attribuées");

      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agA.user.id, agB.user.id, agC.user.id] } },
        data: { maxCapacity: 10, autoAssignmentEnabled: true },
      });
    });
  });

  // =========================================================================
  // D. File non attribuée & rééquilibrage (Scénarios 17 à 19)
  // =========================================================================
  describe("D. File d'attente non attribuée & rééquilibrage", () => {
    let ws, owner, ag;

    before(async () => {
      owner = await mkUser("QueueOwner", 30);
      ag = await mkUser("QueueAgent", 31);
      ws = await mkWorkspace(owner.user.id, {
        name: `Queue Corp ${ts}`,
        isPublic: true,
      });

      const inv = await createWorkspaceInvitation(ws.id, owner.user.id, {
        email: ag.user.email,
        role: ROLES.AGENT,
      });
      await acceptWorkspaceInvitation(inv.token, ag.user.id);
      await clearUserPresence({ workspaceId: ws.id, userId: ag.user.id }); // Hors ligne
    });

    it("17. Aucun agent éligible -> conversation reste assignedAgentId = null", async () => {
      const chatRes = await request(app)
        .post(`/api/public/companies/${ws.slug}/chat`)
        .send({ customerName: "Attente Client", message: "Personne en ligne" });
      assert.ok([200, 201].includes(chatRes.status));

      const conv = await prisma.conversation.findUnique({
        where: { id: chatRes.body.conversationId },
      });
      assert.equal(conv.assignedAgentId, null);
    });

    it("18. Retour d'un agent ONLINE + AVAILABLE -> reprise équilibrée de la file non attribuée", async () => {
      const hbRes = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/presence/heartbeat`)
        .set("Cookie", cookie(ag.token))
        .send({ tabId: "return-tab", idleMs: 0 });
      assert.equal(hbRes.status, 200);

      await rebalanceUnassignedConversations({ workspaceId: ws.id });

      const pendingRemaining = await prisma.conversation.count({
        where: { workspaceId: ws.id, assignedAgentId: null },
      });
      const assignedCount = await prisma.conversation.count({
        where: { workspaceId: ws.id, assignedAgentId: ag.user.id },
      });
      assert.equal(pendingRemaining, 0);
      assert.ok(assignedCount >= 1);
    });

    it("19. OWNER/MANAGER peut consulter scope=unassigned et prendre/réattribuer manuellement", async () => {
      const unConv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Manual Queue",
          customerPhone: "+2420099",
          assignedAgentId: null,
          status: "ACTIVE",
        },
      });

      const listRes = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations?scope=unassigned`)
        .set("Cookie", cookie(owner.token));
      assert.equal(listRes.status, 200);
      assert.ok(listRes.body.conversations.some((c) => c.id === unConv.id));

      const takeRes = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${unConv.id}/reassign`)
        .set("Cookie", cookie(owner.token))
        .send({ newAgentId: owner.user.id, reason: "Prise en charge superviseur" });
      assert.equal(takeRes.status, 200);
      assert.equal(takeRes.body.conversation.assignedAgentId, owner.user.id);
    });
  });

  // =========================================================================
  // E. Présence réelle (Scénarios 20 à 23)
  // =========================================================================
  describe("E. Détection d'activité réelle & multi-session", () => {
    let ws, owner, ag;

    before(async () => {
      owner = await mkUser("PresOwner", 40);
      ag = await mkUser("PresAgent", 41);
      ws = await mkWorkspace(owner.user.id, { name: `Presence Corp ${ts}`, isPublic: true }, false);
    });

    it("20. Session active avec interaction récente -> ONLINE", async () => {
      await clearUserPresence({ workspaceId: ws.id, userId: ag.user.id });
      const res = await recordHeartbeat({
        workspaceId: ws.id,
        userId: ag.user.id,
        sessionToken: ag.token,
        tabId: "p-1",
        idleMs: 1000,
      });
      assert.equal(res.state, PRESENCE_STATES.ONLINE);
    });

    it("21. Heartbeat prolongé sans interaction réelle -> passage à AWAY", async () => {
      await clearUserPresence({ workspaceId: ws.id, userId: ag.user.id });
      const res = await recordHeartbeat({
        workspaceId: ws.id,
        userId: ag.user.id,
        sessionToken: ag.token,
        tabId: "p-1",
        idleMs: 7 * 60 * 1000,
        config: { awayAfterSec: 300 },
      });
      assert.equal(res.state, PRESENCE_STATES.AWAY);
    });

    it("22. Expiration TTL -> passage à OFFLINE", async () => {
      await clearUserPresence({ workspaceId: ws.id, userId: ag.user.id });
      const now = Date.now();
      await recordHeartbeat({
        workspaceId: ws.id,
        userId: ag.user.id,
        sessionToken: ag.token,
        tabId: "p-ttl",
        idleMs: 0,
        now,
        config: { ttlSec: 2 },
      });
      const later = await getUserPresence({
        workspaceId: ws.id,
        userId: ag.user.id,
        now: now + 5000,
        config: { ttlSec: 2 },
      });
      assert.equal(later.state, PRESENCE_STATES.OFFLINE);
    });

    it("23. Multi-onglets / multi-sessions : fermeture d'un onglet préserve l'autre, déconnexion session passe OFFLINE", async () => {
      await clearUserPresence({ workspaceId: ws.id, userId: ag.user.id });
      const s2 = await createSession(ag.user.id);
      await recordHeartbeat({
        workspaceId: ws.id,
        userId: ag.user.id,
        sessionToken: ag.token,
        tabId: "tab-A",
        idleMs: 0,
      });
      await recordHeartbeat({
        workspaceId: ws.id,
        userId: ag.user.id,
        sessionToken: s2.sessionToken,
        tabId: "tab-B",
        idleMs: 0,
      });

      await leavePresence({ workspaceId: ws.id, userId: ag.user.id, sessionToken: ag.token, tabId: "tab-A" });
      const stillOn = await getUserPresence({ workspaceId: ws.id, userId: ag.user.id });
      assert.equal(stillOn.state, PRESENCE_STATES.ONLINE);

      await revokeSessionPresence(s2.sessionToken);
      const nowOff = await getUserPresence({ workspaceId: ws.id, userId: ag.user.id });
      assert.equal(nowOff.state, PRESENCE_STATES.OFFLINE);
    });
  });

  // =========================================================================
  // F. Relation Conversation <-> Ticket (Scénarios 24 à 28)
  // =========================================================================
  describe("F. Relation Conversation <-> Ticket (héritage + indépendance)", () => {
    let ws, owner, agA, agB, agC;

    before(async () => {
      owner = await mkUser("RelOwner", 50);
      agA = await mkUser("RelA", 51);
      agB = await mkUser("RelB", 52);
      agC = await mkUser("RelC", 53);
      ws = await mkWorkspace(owner.user.id, { name: `Rel Corp ${ts}`, isPublic: true });

      for (const ag of [agA, agB, agC]) {
        const inv = await createWorkspaceInvitation(ws.id, owner.user.id, {
          email: ag.user.email,
          role: ROLES.AGENT,
        });
        await acceptWorkspaceInvitation(inv.token, ag.user.id);
        await setOnlineAvailable(ws.id, ag.user.id, ag.token);
      }
    });

    it("24-26. Ticket créé depuis conversation hérite agent A, puis réattribution ticket->B et conv->C sont indépendantes", async () => {
      const conv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Client Ticket",
          customerPhone: "+2429001",
          assignedAgentId: agA.user.id,
          status: "ACTIVE",
        },
      });

      // 24. Création ticket lié via conversation
      const linkRes = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/ticket`)
        .set("Cookie", cookie(agA.token))
        .send({ title: "Incident Livraison", priority: "HIGH", category: "Livraison" });
      assert.ok([200, 201].includes(linkRes.status));
      const ticket = linkRes.body.ticket;
      assert.equal(ticket.conversationId, conv.id);
      assert.equal(ticket.assignedAgentId, agA.user.id);

      // 25. Réattribution ticket -> B ne touche pas conversation.assignedAgentId (= A)
      const reassTicket = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/tickets/${ticket.id}/reassign`)
        .set("Cookie", cookie(owner.token))
        .send({ newAgentId: agB.user.id, reason: "Spécialiste niveau 2" });
      assert.equal(reassTicket.status, 200);

      const convAfterTicket = await prisma.conversation.findUnique({ where: { id: conv.id } });
      assert.equal(convAfterTicket.assignedAgentId, agA.user.id);

      // 26. Réattribution conversation -> C ne touche pas ticket.assignedAgentId (= B)
      const reassConv = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/reassign`)
        .set("Cookie", cookie(owner.token))
        .send({ newAgentId: agC.user.id, reason: "Reprise chat" });
      assert.equal(reassConv.status, 200);

      const ticketAfterConv = await prisma.ticket.findUnique({ where: { id: ticket.id } });
      assert.equal(ticketAfterConv.assignedAgentId, agB.user.id);
    });

    it("27. Conversation non attribuée -> création d'un ticket via la conversation produit un ticket non attribué", async () => {
      const unConv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Client Unassigned",
          customerPhone: "+2429002",
          assignedAgentId: null,
          status: "ACTIVE",
        },
      });
      const res = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${unConv.id}/ticket`)
        .set("Cookie", cookie(owner.token))
        .send({ title: "Ticket File Attente" });
      assert.ok([200, 201].includes(res.status));
      assert.equal(res.body.ticket.assignedAgentId, null);
    });

    it("28. Capacités conversations et tickets restent indépendantes", async () => {
      await prisma.agentProfile.update({
        where: { workspaceId_userId: { workspaceId: ws.id, userId: agA.user.id } },
        data: { maxCapacity: 2, availability: "AVAILABLE", autoAssignmentEnabled: true },
      });
      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agB.user.id, agC.user.id] } },
        data: { autoAssignmentEnabled: false },
      });
      await prisma.conversation.deleteMany({ where: { workspaceId: ws.id } });

      // 5 tickets ouverts pour agA ne bloquent pas sa capacité de conversations (0/2)
      await prisma.ticket.createMany({
        data: Array.from({ length: 5 }, (_, i) => ({
          workspaceId: ws.id,
          reference: `TKT-CAP-${ts}-${i}`,
          title: `Ticket ${i}`,
          description: "Test",
          customerName: "Client",
          assignedAgentId: agA.user.id,
          status: "OPEN",
        })),
      });

      const res = await createAndAssignConv(ws.id, {});
      assert.equal(res.agentId, agA.user.id);
    });
  });

  // =========================================================================
  // G. Réattribution, Partage, Assistance & Suspension (Scénarios 29 à 33)
  // =========================================================================
  describe("G. Réattribution, Partage, Demande d'assistance & Suspension", () => {
    let ws, owner, agA, agB, agC;

    before(async () => {
      owner = await mkUser("CollabOwner", 60);
      agA = await mkUser("CollabA", 61);
      agB = await mkUser("CollabB", 62);
      agC = await mkUser("CollabC", 63);
      ws = await mkWorkspace(owner.user.id, { name: `Collab Corp ${ts}`, isPublic: true });

      for (const ag of [agA, agB, agC]) {
        const inv = await createWorkspaceInvitation(ws.id, owner.user.id, {
          email: ag.user.email,
          role: ROLES.AGENT,
        });
        await acceptWorkspaceInvitation(inv.token, ag.user.id);
        await setOnlineAvailable(ws.id, ag.user.id, ag.token);
      }
    });

    it("29. Réattribution crée un historique ConversationAssignment et transfère l'accès exclusif", async () => {
      const conv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Client Reass",
          customerPhone: "+2428001",
          assignedAgentId: agA.user.id,
          status: "ACTIVE",
        },
      });

      const res = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/reassign`)
        .set("Cookie", cookie(owner.token))
        .send({ newAgentId: agB.user.id, reason: "Changement d'équipe" });
      assert.equal(res.status, 200);

      const histRes = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/assignments`)
        .set("Cookie", cookie(agB.token));
      assert.equal(histRes.status, 200);
      assert.ok(histRes.body.assignments.length >= 1);
      assert.equal(histRes.body.assignments[0].newAgentId, agB.user.id);

      // agA ne peut plus lire sans partage
      const readOld = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}`)
        .set("Cookie", cookie(agA.token));
      assert.equal(readOld.status, 403);
    });

    it("30-31. Partages READ_ONLY / CONTRIBUTE, expiration et révocation", async () => {
      const conv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Client Share",
          customerPhone: "+2428002",
          assignedAgentId: agA.user.id,
          status: "ACTIVE",
        },
      });

      // Partage READ_ONLY -> agB lit (200) mais post bloqué (403)
      const sRo = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/share`)
        .set("Cookie", cookie(agA.token))
        .send({ targetAgentId: agB.user.id, accessLevel: "READ_ONLY" });
      assert.ok([200, 201].includes(sRo.status));

      const readRo = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}`)
        .set("Cookie", cookie(agB.token));
      assert.equal(readRo.status, 200);

      const postRo = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/messages`)
        .set("Cookie", cookie(agB.token))
        .send({ content: "Interdit en lecture seule" });
      assert.equal(postRo.status, 403);

      // Passage CONTRIBUTE -> agB peut poster
      const sCo = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/share`)
        .set("Cookie", cookie(agA.token))
        .send({ targetAgentId: agB.user.id, accessLevel: "CONTRIBUTE" });
      assert.ok([200, 201].includes(sCo.status));

      const postCo = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/messages`)
        .set("Cookie", cookie(agB.token))
        .send({ content: "Note de contribution", isInternalNote: true });
      assert.ok([200, 201].includes(postCo.status));

      // Révocation immédiate
      const rev = await request(app)
        .delete(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/share/${agB.user.id}`)
        .set("Cookie", cookie(agA.token));
      assert.equal(rev.status, 200);

      const readAfterRevoke = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}`)
        .set("Cookie", cookie(agB.token));
      assert.equal(readAfterRevoke.status, 403);

      // Partage expiré refusé
      await prisma.conversationShare.create({
        data: {
          conversationId: conv.id,
          agentId: agC.user.id,
          sharedById: agA.user.id,
          accessLevel: "CONTRIBUTE",
          expiresAt: new Date(Date.now() - 60000),
        },
      });
      const readExpired = await request(app)
        .get(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}`)
        .set("Cookie", cookie(agC.token));
      assert.equal(readExpired.status, 403);
    });

    it("32. Demande d'assistance -> événement HELP_REQUESTED ciblé sur les superviseurs", async () => {
      const conv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Client Help",
          customerPhone: "+2428003",
          assignedAgentId: agA.user.id,
          status: "ACTIVE",
        },
      });

      const anchor = await publishPulseMessageEvent(ws.id, {
        conversationId: conv.id,
        messageId: `anchor-${Date.now()}`,
        senderType: "SYSTEM",
        senderName: "Système",
        content: "Avant demande aide",
      });

      const helpRes = await request(app)
        .post(`/api/workspaces/${ws.id}/agent/conversations/${conv.id}/assistance`)
        .set("Cookie", cookie(agA.token))
        .send({ message: "Client demande un geste commercial" });
      assert.ok([200, 201].includes(helpRes.status));

      const events = getReplayEvents(ws.id, anchor.id);
      const helpEv = events.find(
        (e) => e.conversationId === conv.id && e.type === PULSE_EVENT_TYPES.HELP_REQUESTED
      );
      assert.ok(helpEv);
      assert.equal(canAgentViewEvent(helpEv, owner.user.id, ROLES.OWNER), true);
      assert.equal(canAgentViewEvent(helpEv, agB.user.id, ROLES.AGENT), false);
    });

    it("33. Suspension d'un agent -> présence OFFLINE, partages supprimés, conversations réouvertes en file non attribuée", async () => {
      const conv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Client Suspend",
          customerPhone: "+2428004",
          assignedAgentId: agC.user.id,
          status: "ACTIVE",
        },
      });
      await prisma.conversationShare.create({
        data: {
          conversationId: conv.id,
          agentId: agB.user.id,
          sharedById: owner.user.id,
          accessLevel: "READ_ONLY",
        },
      });

      await prisma.agentProfile.updateMany({
        where: { workspaceId: ws.id, userId: { in: [agA.user.id, agB.user.id] } },
        data: { autoAssignmentEnabled: false },
      });

      await suspendWorkspaceMember(owner.user.id, {
        workspaceId: ws.id,
        targetUserId: agC.user.id,
        reason: "MEMBER_SUSPENDED",
      });

      const presC = await getUserPresence({ workspaceId: ws.id, userId: agC.user.id });
      assert.equal(presC.state, PRESENCE_STATES.OFFLINE);

      const updatedConv = await prisma.conversation.findUnique({ where: { id: conv.id } });
      assert.equal(updatedConv.assignedAgentId, null);

      const remainingShares = await prisma.conversationShare.count({
        where: { agentId: agC.user.id },
      });
      assert.equal(remainingShares, 0);

      const suspHistory = await prisma.conversationAssignment.findFirst({
        where: { conversationId: conv.id, reason: "MEMBER_SUSPENDED" },
      });
      assert.ok(suspHistory);
    });
  });

  // =========================================================================
  // H. Permissions & Sécurité SSE (Scénarios 34 à 37)
  // =========================================================================
  describe("H. Permissions RBAC & Sécurité Pulse SSE", () => {
    let ws, owner, manager, ag1, ag2;

    before(async () => {
      owner = await mkUser("SseOwner", 70);
      manager = await mkUser("SseManager", 71);
      ag1 = await mkUser("SseAg1", 72);
      ag2 = await mkUser("SseAg2", 73);
      ws = await mkWorkspace(owner.user.id, { name: `SSE Corp ${ts}`, isPublic: true });

      for (const [m, r] of [
        [manager, ROLES.MANAGER],
        [ag1, ROLES.AGENT],
        [ag2, ROLES.AGENT],
      ]) {
        const inv = await createWorkspaceInvitation(ws.id, owner.user.id, { email: m.user.email, role: r });
        await acceptWorkspaceInvitation(inv.token, m.user.id);
      }
    });

    it("34. GET /tickets, /customers, /analytics refusés (403) à AGENT et autorisés (200) pour OWNER/MANAGER", async () => {
      for (const ep of ["tickets", "customers", "analytics"]) {
        const resAg = await request(app)
          .get(`/api/workspaces/${ws.id}/${ep}`)
          .set("Cookie", cookie(ag1.token));
        assert.equal(resAg.status, 403, `${ep} doit être interdit aux AGENTs`);

        const resMgr = await request(app)
          .get(`/api/workspaces/${ws.id}/${ep}`)
          .set("Cookie", cookie(manager.token));
        assert.equal(resMgr.status, 200, `${ep} doit rester autorisé au MANAGER`);
      }
    });

    it("35-37. Filtrage strict Pulse SSE : agent non autorisé bloqué en direct + lors du replay + post-révocation", async () => {
      const convPriv = await prisma.conversation.create({
        data: {
          workspaceId: ws.id,
          customerName: "Privée SSE",
          customerPhone: "+2427001",
          assignedAgentId: ag1.user.id,
          status: "ACTIVE",
        },
      });
      await prisma.conversationShare.create({
        data: {
          conversationId: convPriv.id,
          agentId: ag2.user.id,
          sharedById: ag1.user.id,
          accessLevel: "READ_ONLY",
        },
      });

      const ev = await publishPulseMessageEvent(ws.id, {
        conversationId: convPriv.id,
        messageId: `msg-sse-${Date.now()}`,
        senderType: "CUSTOMER",
        senderName: "Client SSE",
        content: "Confidentiel",
        assignedAgentId: ag1.user.id,
        isInternalNote: false,
      });

      // Pendant partage actif -> ag1, ag2 et owner autorisés en direct
      assert.equal(await isAgentAuthorizedForPulseEvent(ws.id, ag1.user.id, ROLES.AGENT, ev), true);
      assert.equal(await isAgentAuthorizedForPulseEvent(ws.id, ag2.user.id, ROLES.AGENT, ev), true);
      assert.equal(await isAgentAuthorizedForPulseEvent(ws.id, owner.user.id, ROLES.OWNER, ev), true);

      // Après révocation du partage d'ag2 -> isAgentAuthorizedForPulseEvent (live & replay) coupe immédiatement l'accès !
      await prisma.conversationShare.deleteMany({
        where: { conversationId: convPriv.id, agentId: ag2.user.id },
      });
      assert.equal(
        await isAgentAuthorizedForPulseEvent(ws.id, ag2.user.id, ROLES.AGENT, ev),
        false,
        "Après révocation, ag2 ne doit plus recevoir l'événement même en replay"
      );

      // Après suspension d'ag1 -> refusé même si assignedAgentId était encore dans l'event historique
      await prisma.membership.update({
        where: { userId_workspaceId: { userId: ag1.user.id, workspaceId: ws.id } },
        data: { status: "SUSPENDED" },
      });
      assert.equal(
        await isAgentAuthorizedForPulseEvent(ws.id, ag1.user.id, ROLES.AGENT, ev),
        false,
        "Un membre suspendu est bloqué sur le flux et le replay SSE"
      );
    });
  });
});
