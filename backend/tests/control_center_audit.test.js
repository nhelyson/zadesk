import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { COOKIE_NAME } from "../src/config/constants.js";
import { ROLES, PERMISSIONS, ROLE_PERMISSIONS } from "../src/security/permissions.js";
import { createSession } from "../src/services/sessionService.js";
import * as presenceService from "../src/services/presenceService.js";
import { getRedisClient } from "../src/config/redis.js";
import {
  AUDIT_ACTIONS,
  recordWorkspaceActivity,
  recordWorkspaceActivitySafe,
} from "../src/services/activityAuditService.js";
import {
  assignCommitSeqForWorkspace,
  relayWorkspaceAuditEvents,
  relayAllPendingAuditEvents,
  getControlCenterPublisher,
  getControlCenterSubscriber,
  getControlCenterChannel,
  getControlCenterSubscriptionStats,
  projectAuditEventForRole,
} from "../src/services/auditRelayService.js";
import * as workspaceService from "../src/services/workspaceService.js";
import { purgeExpiredAuditLogs } from "../src/services/controlCenterService.js";
import { processMaintenanceJob } from "../src/workers/maintenanceWorker.js";

describe("Centre de contrôle Zalisk V3 — AuditLog, Relais Durable, SSE, Présence, Délégation & Rétention", () => {
  const ts = Date.now();
  let wsA, wsB, wsRelay, wsRetention, wsSse;
  let ownerA, adminA, managerA, agentA, ownerB;
  let tokOwnerA, tokAdminA, tokManagerA, tokAgentA, tokOwnerB;
  const createdUserIds = [];
  const createdWorkspaceIds = [];

  const authCookie = (token) => `${COOKIE_NAME}=${token}`;

  before(async () => {
    presenceService.clearInMemoryPresence();

    [ownerA, adminA, managerA, agentA, ownerB] = await Promise.all([
      prisma.user.create({
        data: { email: `cc-owner-a-${ts}@test.cg`, firstName: "Patron", lastName: "Alpha", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `cc-admin-a-${ts}@test.cg`, firstName: "Admin", lastName: "Alpha", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `cc-manager-a-${ts}@test.cg`, firstName: "Manager", lastName: "Alpha", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `cc-agent-a-${ts}@test.cg`, firstName: "Agent", lastName: "Alpha", emailVerified: true },
      }),
      prisma.user.create({
        data: { email: `cc-owner-b-${ts}@test.cg`, firstName: "Patron", lastName: "Beta", emailVerified: true },
      }),
    ]);
    createdUserIds.push(ownerA.id, adminA.id, managerA.id, agentA.id, ownerB.id);

    [wsA, wsB, wsRelay, wsRetention, wsSse] = await Promise.all([
      prisma.workspace.create({
        data: {
          name: `CC Workspace A ${ts}`,
          slug: `cc-ws-a-${ts}`,
          memberships: {
            create: [
              { userId: ownerA.id, role: ROLES.OWNER },
              { userId: adminA.id, role: ROLES.ADMIN },
              { userId: managerA.id, role: ROLES.MANAGER },
              { userId: agentA.id, role: ROLES.AGENT },
            ],
          },
        },
      }),
      prisma.workspace.create({
        data: {
          name: `CC Workspace B ${ts}`,
          slug: `cc-ws-b-${ts}`,
          memberships: {
            create: [
              { userId: ownerB.id, role: ROLES.OWNER },
              { userId: agentA.id, role: ROLES.AGENT },
            ],
          },
        },
      }),
      prisma.workspace.create({
        data: {
          name: `CC Relay WS ${ts}`,
          slug: `cc-ws-relay-${ts}`,
          memberships: { create: [{ userId: ownerA.id, role: ROLES.OWNER }] },
        },
      }),
      prisma.workspace.create({
        data: {
          name: `CC Retention WS ${ts}`,
          slug: `cc-ws-ret-${ts}`,
          memberships: {
            create: [
              { userId: ownerA.id, role: ROLES.OWNER },
              { userId: managerA.id, role: ROLES.MANAGER, delegatedPermissions: [PERMISSIONS.VIEW_TEAM_ACTIVITY] },
            ],
          },
        },
      }),
      prisma.workspace.create({
        data: {
          name: `CC SSE WS ${ts}`,
          slug: `cc-ws-sse-${ts}`,
          memberships: {
            create: [
              { userId: ownerA.id, role: ROLES.OWNER },
              { userId: managerA.id, role: ROLES.MANAGER, delegatedPermissions: [PERMISSIONS.VIEW_TEAM_ACTIVITY] },
            ],
          },
        },
      }),
    ]);
    createdWorkspaceIds.push(wsA.id, wsB.id, wsRelay.id, wsRetention.id, wsSse.id);

    await prisma.agentProfile.createMany({
      data: [
        { workspaceId: wsA.id, userId: agentA.id, availability: "AVAILABLE", maxCapacity: 5 },
        { workspaceId: wsB.id, userId: agentA.id, availability: "AVAILABLE", maxCapacity: 5 },
      ],
    });

    const [s1, s2, s3, s4, s5] = await Promise.all([
      createSession(ownerA.id, "PASSWORD"),
      createSession(adminA.id, "OTP"),
      createSession(managerA.id, "PASSWORD"),
      createSession(agentA.id, "GOOGLE"),
      createSession(ownerB.id, "PASSWORD"),
    ]);
    tokOwnerA = s1.sessionToken;
    tokAdminA = s2.sessionToken;
    tokManagerA = s3.sessionToken;
    tokAgentA = s4.sessionToken;
    tokOwnerB = s5.sessionToken;
  });

  after(async () => {
    await prisma.subscription.deleteMany({ where: { workspaceId: { in: createdWorkspaceIds } } }).catch(() => {});
    await prisma.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  });

  describe("1. Permissions & Délégation VIEW_TEAM_ACTIVITY", () => {
    it("1.1 ADMIN conserve toutes les 22 permissions existantes (dont SETTINGS_MANAGE) sans VIEW_TEAM_ACTIVITY ni DELEGATE_TEAM_ACTIVITY", () => {
      const adminPerms = ROLE_PERMISSIONS[ROLES.ADMIN];
      assert.ok(Array.isArray(adminPerms));
      assert.equal(adminPerms.length, 22);
      assert.equal(adminPerms.includes(PERMISSIONS.SETTINGS_MANAGE), true);
      assert.equal(adminPerms.includes(PERMISSIONS.VIEW_TEAM_ACTIVITY), false);
      assert.equal(adminPerms.includes(PERMISSIONS.DELEGATE_TEAM_ACTIVITY), false);
    });

    it("1.2 Seul OWNER accède au Centre de contrôle par défaut ; ADMIN, MANAGER, AGENT et cross-tenant reçoivent 403", async () => {
      const ownerRes = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/events`)
        .set("Cookie", authCookie(tokOwnerA));
      assert.equal(ownerRes.status, 200);

      for (const tok of [tokAdminA, tokManagerA, tokAgentA, tokOwnerB]) {
        const res = await request(app)
          .get(`/api/workspaces/${wsA.id}/control-center/events`)
          .set("Cookie", authCookie(tok));
        assert.equal(res.status, 403);
      }
    });

    it("1.3 ADMIN/MANAGER ne peuvent pas déléguer, OWNER ne peut pas déléguer à un AGENT ni s'auto-modifier", async () => {
      const adminListRes = await request(app)
        .get(`/api/workspaces/${wsA.id}/permissions/delegations`)
        .set("Cookie", authCookie(tokAdminA));
      assert.equal(adminListRes.status, 403);

      const adminPutRes = await request(app)
        .put(`/api/workspaces/${wsA.id}/members/${managerA.id}/permissions`)
        .set("Cookie", authCookie(tokAdminA))
        .send({ viewTeamActivity: true });
      assert.equal(adminPutRes.status, 403);

      const managerPutRes = await request(app)
        .put(`/api/workspaces/${wsA.id}/members/${adminA.id}/permissions`)
        .set("Cookie", authCookie(tokManagerA))
        .send({ viewTeamActivity: true });
      assert.equal(managerPutRes.status, 403);

      const agentTargetRes = await request(app)
        .put(`/api/workspaces/${wsA.id}/members/${agentA.id}/permissions`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ viewTeamActivity: true });
      assert.equal(agentTargetRes.status, 400);

      const selfTargetRes = await request(app)
        .put(`/api/workspaces/${wsA.id}/members/${ownerA.id}/permissions`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ viewTeamActivity: true });
      assert.equal(selfTargetRes.status, 400);
    });

    it("1.4 OWNER délègue et révoque VIEW_TEAM_ACTIVITY à MANAGER avec audit TEAM_PERMISSION_GRANTED / REVOKED", async () => {
      const listRes = await request(app)
        .get(`/api/workspaces/${wsA.id}/permissions/delegations`)
        .set("Cookie", authCookie(tokOwnerA));
      assert.equal(listRes.status, 200);
      assert.ok((listRes.body.members || listRes.body.data?.members)?.length >= 2);

      const grantRes = await request(app)
        .put(`/api/workspaces/${wsA.id}/members/${managerA.id}/permissions`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ viewTeamActivity: true });
      assert.equal(grantRes.status, 200);

      const mgrEventsRes = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/events`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(mgrEventsRes.status, 200);

      const mgrTeamRes = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/team-status`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(mgrTeamRes.status, 200);

      // MANAGER délégué peut lire /retention mais PAS modifier PATCH /retention
      const mgrRetGet = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/retention`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(mgrRetGet.status, 200);

      const mgrRetPatch = await request(app)
        .patch(`/api/workspaces/${wsA.id}/control-center/retention`)
        .set("Cookie", authCookie(tokManagerA))
        .send({ operationalDays: 180, sensitiveDays: 365 });
      assert.equal(mgrRetPatch.status, 403);

      const revokeRes = await request(app)
        .put(`/api/workspaces/${wsA.id}/members/${managerA.id}/permissions`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ viewTeamActivity: false });
      assert.equal(revokeRes.status, 200);

      const blockedAgain = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/events`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(blockedAgain.status, 403);

      const permLogs = await prisma.auditLog.findMany({
        where: {
          workspaceId: wsA.id,
          action: { in: [AUDIT_ACTIONS.TEAM_PERMISSION_GRANTED, AUDIT_ACTIONS.TEAM_PERMISSION_REVOKED] },
        },
        orderBy: { createdAt: "asc" },
      });
      assert.equal(permLogs.some((l) => l.action === AUDIT_ACTIONS.TEAM_PERMISSION_GRANTED), true);
      assert.equal(permLogs.some((l) => l.action === AUDIT_ACTIONS.TEAM_PERMISSION_REVOKED), true);
    });
  });

  describe("2. Isolation Multi-Tenant & Sessions Workspace", () => {
    it("2.1 Heartbeat sur wsA enregistre WORKSPACE_SESSION_STARTED & PRESENCE_ONLINE sur wsA uniquement (jamais wsB), puis logout n'audite que wsA", async () => {
      const sAgentIso = await createSession(agentA.id, "PASSWORD");
      const hbRes = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/presence/heartbeat`)
        .set("Cookie", authCookie(sAgentIso.sessionToken))
        .send({ tabId: "tab-iso-1", idleMs: 0 });
      assert.equal(hbRes.status, 200);

      // Répéter heartbeat ne crée pas un doublon PRESENCE_ONLINE
      const hbRes2 = await request(app)
        .post(`/api/workspaces/${wsA.id}/agent/presence/heartbeat`)
        .set("Cookie", authCookie(sAgentIso.sessionToken))
        .send({ tabId: "tab-iso-1", idleMs: 0 });
      assert.equal(hbRes2.status, 200);

      const wsALogs = await prisma.auditLog.findMany({
        where: {
          workspaceId: wsA.id,
          userId: agentA.id,
          action: { in: [AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED, AUDIT_ACTIONS.PRESENCE_ONLINE] },
        },
      });
      const wsBLogs = await prisma.auditLog.findMany({
        where: {
          workspaceId: wsB.id,
          userId: agentA.id,
          action: { in: [AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED, AUDIT_ACTIONS.PRESENCE_ONLINE] },
        },
      });
      assert.equal(wsALogs.filter((l) => l.action === AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED).length, 1);
      assert.equal(wsALogs.filter((l) => l.action === AUDIT_ACTIONS.PRESENCE_ONLINE).length, 1);
      assert.equal(wsBLogs.length, 0);

      const logoutRes = await request(app)
        .post(`/api/auth/logout`)
        .set("Cookie", authCookie(sAgentIso.sessionToken));
      assert.equal(logoutRes.status, 200);

      const endA = await prisma.auditLog.findMany({
        where: {
          workspaceId: wsA.id,
          userId: agentA.id,
          action: { in: [AUDIT_ACTIONS.WORKSPACE_SESSION_ENDED, AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT] },
        },
      });
      const endB = await prisma.auditLog.findMany({
        where: {
          workspaceId: wsB.id,
          userId: agentA.id,
          action: { in: [AUDIT_ACTIONS.WORKSPACE_SESSION_ENDED, AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT] },
        },
      });
      assert.equal(endA.some((l) => l.action === AUDIT_ACTIONS.WORKSPACE_SESSION_ENDED), true);
      assert.equal(endA.some((l) => l.action === AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT), true);
      assert.equal(endB.length, 0);
    });
  });

  describe("3. Relais Durable, Crash Recovery & Concurrence commitSeq", () => {
    it("3.1 Récupère un événement sans commitSeq ET un événement fréquent (CONVERSATION_REPLY_SENT / PRESENCE_ONLINE) bloqué à PENDING après commitSeq", async () => {
      const ev1 = await recordWorkspaceActivity(prisma, {
        workspaceId: wsRelay.id,
        userId: ownerA.id,
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_CREATED,
        entityType: "TICKET",
        entityId: `t-crash-1-${ts}`,
        triggerRelay: false,
      });
      assert.equal(ev1.commitSeq, null);
      assert.equal(ev1.broadcastStatus, "PENDING");

      // Relais attribue commitSeq et publie
      const r1 = await relayWorkspaceAuditEvents(wsRelay.id, { skipPublish: true });
      assert.equal(r1.finalized, 1);

      // Ajouter un événement fréquent déjà avec commitSeq assigné mais PENDING (crash simulé après commitSeq avant Redis)
      const wsCurrent = await prisma.workspace.findUnique({ where: { id: wsRelay.id }, select: { lastAuditSeq: true } });
      const nextSeq = BigInt(wsCurrent.lastAuditSeq || 0n) + 1n;
      const frequentStuck = await prisma.auditLog.create({
        data: {
          workspaceId: wsRelay.id,
          userId: ownerA.id,
          actorType: "HUMAN",
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_REPLY_SENT,
          entityType: "CONVERSATION",
          entityId: `conv-stuck-${ts}`,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          commitSeq: nextSeq,
          broadcastStatus: "PENDING",
          expiresAt: new Date(Date.now() + 365 * 86400 * 1000),
        },
      });
      await prisma.workspace.update({
        where: { id: wsRelay.id },
        data: { lastAuditSeq: nextSeq },
      });

      const r2 = await relayAllPendingAuditEvents({ maxWorkspaces: 50 });
      assert.ok(r2.published >= 2);

      const refreshed1 = await prisma.auditLog.findUnique({ where: { id: ev1.id } });
      const refreshed2 = await prisma.auditLog.findUnique({ where: { id: frequentStuck.id } });
      assert.equal(refreshed1.broadcastStatus, "PUBLISHED");
      assert.equal(refreshed2.broadcastStatus, "PUBLISHED");
    });

    it("3.2 Transactions concurrentes (Tx_A lente, Tx_B rapide, Tx_C rollback) -> commitSeq strictement contigus sans trou", async () => {
      const beforeWs = await prisma.workspace.findUnique({
        where: { id: wsRelay.id },
        select: { lastAuditSeq: true },
      });
      const baseSeq = BigInt(beforeWs.lastAuditSeq || 0n);

      const txA = prisma.$transaction(async (tx) => {
        const logA = await recordWorkspaceActivity(tx, {
          workspaceId: wsRelay.id,
          userId: ownerA.id,
          category: "SETTINGS",
          action: "CONCURRENT_TX_A_SLOW",
          entityType: "WORKSPACE",
          entityId: wsRelay.id,
          triggerRelay: false,
        });
        await new Promise((r) => setTimeout(r, 150));
        return logA;
      });

      const txB = prisma.$transaction(async (tx) => {
        await new Promise((r) => setTimeout(r, 25));
        return recordWorkspaceActivity(tx, {
          workspaceId: wsRelay.id,
          userId: ownerA.id,
          category: "SETTINGS",
          action: "CONCURRENT_TX_B_FAST",
          entityType: "WORKSPACE",
          entityId: wsRelay.id,
          triggerRelay: false,
        });
      });

      const txC = prisma
        .$transaction(async (tx) => {
          await recordWorkspaceActivity(tx, {
            workspaceId: wsRelay.id,
            userId: ownerA.id,
            category: "SETTINGS",
            action: "CONCURRENT_TX_C_ROLLBACK",
            entityType: "WORKSPACE",
            entityId: wsRelay.id,
            triggerRelay: false,
          });
          throw new Error("Simulated rollback");
        })
        .catch(() => null);

      const [resA, resB, resC] = await Promise.all([txA, txB, txC]);
      assert.ok(resA?.id);
      assert.ok(resB?.id);
      assert.equal(resC, null);

      const finalizedCount = await assignCommitSeqForWorkspace(wsRelay.id);
      assert.equal(finalizedCount, 2);

      const committed = await prisma.auditLog.findMany({
        where: { workspaceId: wsRelay.id, commitSeq: { gt: baseSeq } },
        orderBy: { commitSeq: "asc" },
      });
      assert.equal(committed.length, 2);
      assert.equal(BigInt(committed[0].commitSeq), baseSeq + 1n);
      assert.equal(BigInt(committed[1].commitSeq), baseSeq + 2n);
      assert.equal(committed.some((r) => r.action === "CONCURRENT_TX_C_ROLLBACK"), false);
    });

    it("3.3 Insertion legacy directe sans commitSeq ni retentionClass fonctionne via trigger SQL (zéro expiresAt IS NULL)", async () => {
      const legacyId = `legacy-test-${ts}`;
      await prisma.$executeRaw`
        INSERT INTO "audit_logs" ("id", "workspaceId", "action", "entityType", "entityId")
        VALUES (${legacyId}, ${wsRelay.id}, 'LEGACY_DIRECT_WRITE', 'COMMERCIAL_DOWNGRADE', 'legacy-ent')
      `;
      const row = await prisma.auditLog.findUnique({ where: { id: legacyId } });
      assert.ok(row);
      assert.ok(row.expiresAt instanceof Date);
      assert.equal(row.broadcastStatus, "PENDING");
      assert.equal(row.retentionClass, "SENSITIVE");

      const nullExpiryCount = await prisma.$queryRaw`
        SELECT COUNT(*)::int AS cnt FROM "audit_logs" WHERE "expiresAt" IS NULL
      `;
      assert.equal(nullExpiryCount[0].cnt, 0);
    });
  });

  describe("4. Confidentialité, Projection par Rôle, Présence Lua & Alertes", () => {
    it("4.1 Filtre de confidentialité (zéro content/password/token) + masquage IP/email/UserAgent hors OWNER", async () => {
      await recordWorkspaceActivity(prisma, {
        workspaceId: wsRetention.id,
        userId: ownerA.id,
        category: "CONVERSATION",
        action: AUDIT_ACTIONS.CONVERSATION_REPLY_SENT,
        entityType: "CONVERSATION",
        entityId: `conv-priv-${ts}`,
        ipAddress: "192.168.77.88",
        userAgent: "Mozilla/5.0 Chrome/140.0",
        details: {
          content: "TEXTE_CLIENT_CONFIDENTIEL",
          password: "my-secret-password",
          token: "tok-123456",
          messageLength: 25,
        },
        triggerRelay: false,
      });

      await recordWorkspaceActivity(prisma, {
        workspaceId: wsRetention.id,
        userId: ownerA.id,
        category: "SECURITY",
        action: AUDIT_ACTIONS.SECURITY_UNRECOGNIZED_DEVICE,
        entityType: "SESSION",
        entityId: `sec-priv-${ts}`,
        severity: "WARNING",
        retentionClass: "SENSITIVE",
        ipAddress: "192.168.77.88",
        userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0.0.0",
        details: { rawPayload: "SHOULD_STRIP", deviceLabel: "Chrome" },
        triggerRelay: false,
      });

      const ownerEvts = await request(app)
        .get(`/api/workspaces/${wsRetention.id}/control-center/events`)
        .set("Cookie", authCookie(tokOwnerA));
      assert.equal(ownerEvts.status, 200);
      const ownerEvents = ownerEvts.body.events || ownerEvts.body.data?.events;
      const ownerOpMatch = ownerEvents.find((e) => e.entityId === `conv-priv-${ts}`);
      assert.ok(ownerOpMatch);
      assert.equal(ownerOpMatch.details?.content, undefined);
      assert.equal(ownerOpMatch.details?.password, undefined);
      assert.equal(ownerOpMatch.details?.token, undefined);
      assert.equal(ownerOpMatch.details?.messageLength, 25);
      // IP non collectée pour événement opérationnel courant
      assert.equal(ownerOpMatch.ipAddress, null);

      const ownerSecMatch = ownerEvents.find((e) => e.entityId === `sec-priv-${ts}`);
      assert.ok(ownerSecMatch);
      assert.equal(ownerSecMatch.ipAddress, "192.168.77.88");
      assert.ok(ownerSecMatch.userAgent);
      assert.ok(ownerSecMatch.actorEmail);

      const mgrEvts = await request(app)
        .get(`/api/workspaces/${wsRetention.id}/control-center/events`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(mgrEvts.status, 200);
      const mgrSecMatch = (mgrEvts.body.events || mgrEvts.body.data?.events).find(
        (e) => e.entityId === `sec-priv-${ts}`
      );
      assert.ok(mgrSecMatch);
      assert.equal(mgrSecMatch.ipAddress, null);
      assert.equal(mgrSecMatch.userAgent, null);
      assert.equal(mgrSecMatch.actorEmail, null);
    });

    it("4.2 Expiration présence Lua atomique : un heartbeat concurrent (ZADD GT) empêche le claim, puis expiration réelle émet 1 seul PRESENCE_OFFLINE_TIMEOUT", async () => {
      const redis = getRedisClient();
      const member = `${wsA.id}:${agentA.id}`;
      const pastScore = Date.now() - 10000;

      // Forcer une deadline expirée dans ZSET
      await redis.zadd(presenceService.PRESENCE_EXPIRATIONS_ZSET_KEY, pastScore, member);
      // Un heartbeat concurrent met à jour avec ZADD GT vers le futur
      const sConcurrent = await createSession(agentA.id, "PASSWORD");
      await presenceService.recordHeartbeat({
        workspaceId: wsA.id,
        userId: agentA.id,
        sessionToken: sConcurrent.sessionToken,
        tabId: "race-tab",
      });

      const claimedRace = await presenceService.claimExpiredPresenceDeadlines(Date.now(), 100);
      assert.equal(
        claimedRace.some((c) => c.workspaceId === wsA.id && c.userId === agentA.id),
        false
      );

      // Maintenant simuler absence réelle : supprimer présence et poser un score expiré
      await presenceService.revokeSessionPresence(sConcurrent.sessionToken);
      await prisma.session.deleteMany({ where: { sessionToken: sConcurrent.sessionToken } });
      // S'assurer que le dernier état audit présence est PRESENCE_ONLINE
      await recordWorkspaceActivity(prisma, {
        workspaceId: wsA.id,
        userId: agentA.id,
        category: "PRESENCE",
        action: AUDIT_ACTIONS.PRESENCE_ONLINE,
        entityType: "AGENT_PRESENCE",
        entityId: agentA.id,
        triggerRelay: false,
      });

      const realExpiredScore = Date.now() - 2000;
      await redis.zadd(presenceService.PRESENCE_EXPIRATIONS_ZSET_KEY, realExpiredScore, member);

      const workerRes1 = await processMaintenanceJob({
        id: "test-presence-exp-1",
        name: "presence:process_expirations",
        data: {},
      });
      assert.equal(workerRes1.success, true);
      assert.ok(workerRes1.auditedTimeouts >= 1);

      // Une 2e exécution après ré-insertion ne duplique pas car dernier event est PRESENCE_OFFLINE_TIMEOUT
      await redis.zadd(presenceService.PRESENCE_EXPIRATIONS_ZSET_KEY, realExpiredScore + 10, member);
      const workerRes2 = await processMaintenanceJob({
        id: "test-presence-exp-2",
        name: "presence:process_expirations",
        data: {},
      });
      assert.equal(workerRes2.auditedTimeouts, 0);
    });

    it("4.3 Alertes opérationnelles live vs historique immuable & acquittement séparé", async () => {
      const unconv = await prisma.conversation.create({
        data: {
          workspaceId: wsA.id,
          customerName: "Client Attente Alerte",
          status: "ACTIVE",
          assignedAgentId: null,
        },
      });

      const criticalLog = await recordWorkspaceActivity(prisma, {
        workspaceId: wsA.id,
        userId: ownerA.id,
        category: "SECURITY",
        action: AUDIT_ACTIONS.SECURITY_LOGIN_LOCKOUT,
        entityType: "USER",
        entityId: agentA.id,
        severity: "CRITICAL",
        retentionClass: "SENSITIVE",
        triggerRelay: false,
      });

      const alertsBefore = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/alerts`)
        .set("Cookie", authCookie(tokOwnerA));
      assert.equal(alertsBefore.status, 200);
      const dataBefore = alertsBefore.body.data || alertsBefore.body;
      assert.ok(
        dataBefore.activeOperationalAlerts.unassignedConversations.some((c) => c.conversationId === unconv.id)
      );
      assert.ok(dataBefore.historicalAlertEvents.some((e) => e.id === criticalLog.id));

      const ackRes = await request(app)
        .post(`/api/workspaces/${wsA.id}/control-center/alerts/${criticalLog.id}/acknowledge`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ note: "Vérifié par le superviseur" });
      assert.equal(ackRes.status, 200);

      const alertsAfter = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/alerts?includeAcknowledged=false`)
        .set("Cookie", authCookie(tokOwnerA));
      const dataAfter = alertsAfter.body.data || alertsAfter.body;
      assert.equal(
        dataAfter.historicalAlertEvents.some((e) => e.id === criticalLog.id),
        false
      );

      const alertsWithAck = await request(app)
        .get(`/api/workspaces/${wsA.id}/control-center/alerts?includeAcknowledged=true`)
        .set("Cookie", authCookie(tokOwnerA));
      const dataWithAck = alertsWithAck.body.data || alertsWithAck.body;
      const acked = dataWithAck.historicalAlertEvents.find((e) => e.id === criticalLog.id);
      assert.ok(acked);
      assert.equal(acked.acknowledged, true);
    });
  });

  describe("5. Rétention Configurable & Purge Bornée Protectrice", () => {
    it("5.1 Rétention configurable par OWNER et purge protège COMMERCIAL_DOWNGRADE SCHEDULED et invitations actives", async () => {
      const updRet = await request(app)
        .patch(`/api/workspaces/${wsRetention.id}/control-center/retention`)
        .set("Cookie", authCookie(tokOwnerA))
        .send({ operationalDays: 60, sensitiveDays: 730 });
      assert.equal(updRet.status, 200);

      const pastDate = new Date(Date.now() - 86400 * 1000);

      // 1. Ligne opérationnelle expirée -> DOIT être purgée
      const expiredOp = await prisma.auditLog.create({
        data: {
          workspaceId: wsRetention.id,
          userId: ownerA.id,
          actorType: "SYSTEM",
          category: "CONVERSATION",
          action: "OLD_EXPIRED_OP",
          entityType: "CONVERSATION",
          entityId: "old-conv",
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          broadcastStatus: "PUBLISHED",
          expiresAt: pastDate,
        },
      });

      // 2. Fallback COMMERCIAL_DOWNGRADE SCHEDULED expiré -> DOIT être protégé
      const protectedDowngrade = await prisma.auditLog.create({
        data: {
          workspaceId: wsRetention.id,
          userId: ownerA.id,
          actorType: "SYSTEM",
          category: "BILLING",
          action: "COMMERCIAL_DOWNGRADE_SCHEDULED",
          entityType: "COMMERCIAL_DOWNGRADE",
          entityId: `cdr-prot-${ts}`,
          severity: "WARNING",
          retentionClass: "SENSITIVE",
          details: { status: "SCHEDULED" },
          broadcastStatus: "PUBLISHED",
          expiresAt: pastDate,
        },
      });

      // 3. Invitation active non expirée avec AuditLog d'idempotence email expiré -> DOIT être protégé
      const activeInv = await prisma.workspaceInvitation.create({
        data: {
          workspaceId: wsRetention.id,
          email: `invite-prot-${ts}@test.cg`,
          role: ROLES.AGENT,
          token: `invtok-${ts}`,
          expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
          invitedById: ownerA.id,
        },
      });
      const protectedInvAudit = await prisma.auditLog.create({
        data: {
          workspaceId: wsRetention.id,
          userId: ownerA.id,
          actorType: "SYSTEM",
          category: "TEAM",
          action: "INVITATION_EMAIL_DISPATCHED",
          entityType: "WORKSPACE_INVITATION",
          entityId: activeInv.id,
          severity: "INFO",
          retentionClass: "SENSITIVE",
          broadcastStatus: "PUBLISHED",
          expiresAt: pastDate,
        },
      });

      const purgeRes = await purgeExpiredAuditLogs({ batchSize: 100, maxBatches: 5 });
      assert.ok(purgeRes.deletedCount >= 1);

      assert.equal(await prisma.auditLog.findUnique({ where: { id: expiredOp.id } }), null);
      assert.ok(await prisma.auditLog.findUnique({ where: { id: protectedDowngrade.id } }));
      assert.ok(await prisma.auditLog.findUnique({ where: { id: protectedInvAudit.id } }));
    });
  });

  describe("6. SSE Temps Réel : Replay, Déduplication, Gap-Fill, sync_required (>200), CURSOR_EXPIRED & Révocation Live", () => {
    const parseSseFrames = (text) => {
      const frames = [];
      const blocks = text.split("\n\n");
      for (const block of blocks) {
        if (!block.trim() || block.trim().startsWith(":")) continue;
        let id = null;
        let event = null;
        let dataRaw = null;
        for (const line of block.split("\n")) {
          if (line.startsWith("id:")) id = line.slice(3).trim();
          else if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataRaw = line.slice(5).trim();
        }
        if (event && dataRaw) {
          try {
            frames.push({ id, event, data: JSON.parse(dataRaw) });
          } catch {}
        }
      }
      return frames;
    };

    const readUntil = async (reader, decoder, accRef, predicate, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate(accRef.text)) return true;
        const remaining = Math.max(50, deadline - Date.now());
        const chunk = await Promise.race([
          reader.read().then((r) => (r.done ? "__DONE__" : decoder.decode(r.value || new Uint8Array()))),
          new Promise((resolve) => setTimeout(() => resolve("__TIMEOUT__"), remaining)),
        ]);
        if (chunk === "__DONE__" || chunk === "__TIMEOUT__") break;
        accRef.text += chunk;
      }
      return predicate(accRef.text);
    };

    it("6.1 Replay Last-Event-ID, déduplication double publish Redis et gap-fill SQL automatique (k+2 avant k+1)", async () => {
      // Créer 3 événements initiaux (commitSeq 1, 2, 3)
      const e1 = await recordWorkspaceActivity(prisma, {
        workspaceId: wsSse.id,
        userId: ownerA.id,
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_CREATED,
        entityType: "TICKET",
        entityId: `sse-t1-${ts}`,
        triggerRelay: false,
      });
      const e2 = await recordWorkspaceActivity(prisma, {
        workspaceId: wsSse.id,
        userId: ownerA.id,
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_ASSIGNED,
        entityType: "TICKET",
        entityId: `sse-t2-${ts}`,
        triggerRelay: false,
      });
      const e3 = await recordWorkspaceActivity(prisma, {
        workspaceId: wsSse.id,
        userId: ownerA.id,
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_STATUS_CHANGED,
        entityType: "TICKET",
        entityId: `sse-t3-${ts}`,
        triggerRelay: false,
      });
      await relayWorkspaceAuditEvents(wsSse.id);

      const e1Row = await prisma.auditLog.findUnique({ where: { id: e1.id } });
      const server = app.listen(0);
      const { port } = server.address();
      const controller = new AbortController();
      const acc = { text: "" };

      try {
        // Connexion avec Last-Event-ID = e1.commitSeq (doit rejouer seq 2 et seq 3)
        const resp = await fetch(
          `http://127.0.0.1:${port}/api/workspaces/${wsSse.id}/control-center/stream`,
          {
            headers: {
              Cookie: authCookie(tokOwnerA),
              "Last-Event-ID": String(e1Row.commitSeq),
            },
            signal: controller.signal,
          }
        );
        assert.equal(resp.status, 200);
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();

        const gotReplay = await readUntil(reader, decoder, acc, (txt) => {
          const frames = parseSseFrames(txt);
          return (
            frames.some((f) => f.event === "connected") &&
            frames.some((f) => f.data?.id === e2.id) &&
            frames.some((f) => f.data?.id === e3.id)
          );
        });
        assert.equal(gotReplay, true);

        // Préparer commitSeq 4 et 5 directement sans publier sur Redis puis publier seq 5 en avance (gap-fill) + doublon seq 5
        const e4 = await recordWorkspaceActivity(prisma, {
          workspaceId: wsSse.id,
          userId: ownerA.id,
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_CREATED,
          entityType: "CONVERSATION",
          entityId: `sse-c4-${ts}`,
          triggerRelay: false,
        });
        const e5 = await recordWorkspaceActivity(prisma, {
          workspaceId: wsSse.id,
          userId: ownerA.id,
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_ASSIGNED,
          entityType: "CONVERSATION",
          entityId: `sse-c5-${ts}`,
          triggerRelay: false,
        });
        await relayWorkspaceAuditEvents(wsSse.id, { skipPublish: true });
        const e5Row = await prisma.auditLog.findUnique({ where: { id: e5.id } });

        const pub = getControlCenterPublisher();
        const channel = getControlCenterChannel(wsSse.id);
        const dupPayload = JSON.stringify({
          id: e5Row.id,
          workspaceId: wsSse.id,
          commitSeq: String(e5Row.commitSeq),
          action: e5Row.action,
          entityType: e5Row.entityType,
          entityId: e5Row.entityId,
          createdAt: e5Row.createdAt.toISOString(),
        });
        // Publier seq 5 deux fois sans publier seq 4 -> le flux SSE doit rattraper seq 4 puis émettre seq 5 une seule fois
        await pub.publish(channel, dupPayload);
        await pub.publish(channel, dupPayload);

        const gotGapFill = await readUntil(reader, decoder, acc, (txt) => {
          const frames = parseSseFrames(txt);
          return frames.some((f) => f.data?.id === e4.id) && frames.some((f) => f.data?.id === e5.id);
        });
        assert.equal(gotGapFill, true);

        const activityFrames = parseSseFrames(acc.text).filter((f) => f.event === "CONTROL_CENTER_ACTIVITY");
        const idsInOrder = activityFrames.map((f) => f.data.id);
        assert.equal(idsInOrder.filter((id) => id === e5.id).length, 1);
        assert.ok(idsInOrder.indexOf(e4.id) < idsInOrder.indexOf(e5.id));
        assert.deepEqual(
          activityFrames.map((f) => Number(f.data.commitSeq)),
          [2, 3, 4, 5]
        );
      } finally {
        controller.abort();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("6.2 >200 événements manqués émet sync_required + snapshot resync ; curseur purgé émet CURSOR_EXPIRED_BY_RETENTION ; révocation live émet access_revoked", async () => {
      // Insérer 205 événements sur wsSse
      const bulkData = Array.from({ length: 205 }, (_, idx) => ({
        workspaceId: wsSse.id,
        userId: ownerA.id,
        actorType: "SYSTEM",
        category: "TICKET",
        action: AUDIT_ACTIONS.TICKET_NOTE_ADDED,
        entityType: "TICKET",
        entityId: `bulk-${idx}-${ts}`,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        broadcastStatus: "PUBLISHED",
        expiresAt: new Date(Date.now() + 365 * 86400 * 1000),
      }));
      await prisma.auditLog.createMany({ data: bulkData });
      await relayWorkspaceAuditEvents(wsSse.id, { skipPublish: true });

      const server = app.listen(0);
      const { port } = server.address();

      // 6.2.a Replay > 200 -> sync_required REPLAY_LIMIT_EXCEEDED + resync REST bornée
      const ctrl1 = new AbortController();
      const acc1 = { text: "" };
      try {
        const resp = await fetch(
          `http://127.0.0.1:${port}/api/workspaces/${wsSse.id}/control-center/stream`,
          {
            headers: { Cookie: authCookie(tokOwnerA), "Last-Event-ID": "1" },
            signal: ctrl1.signal,
          }
        );
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        const gotSync = await readUntil(reader, decoder, acc1, (t) =>
          parseSseFrames(t).some((f) => f.event === "sync_required" && f.data?.reason === "REPLAY_LIMIT_EXCEEDED")
        );
        assert.equal(gotSync, true);
        const syncFrame = parseSseFrames(acc1.text).find((f) => f.event === "sync_required");
        assert.ok(Number(syncFrame.data.latestCursor) >= 210);

        const resyncHttp = await request(app)
          .get(
            `/api/workspaces/${wsSse.id}/control-center/events?afterCommitSeq=1&beforeCommitSeq=${syncFrame.data.latestCursor}&limit=50`
          )
          .set("Cookie", authCookie(tokOwnerA));
        assert.equal(resyncHttp.status, 200);
        const evts = resyncHttp.body.events || resyncHttp.body.data?.events;
        assert.equal(evts.length, 50);
        assert.equal(evts[0].commitSeq, "2");
      } finally {
        ctrl1.abort();
      }

      // 6.2.b Curseur purgé -> CURSOR_EXPIRED_BY_RETENTION
      await prisma.auditLog.deleteMany({
        where: { workspaceId: wsSse.id, commitSeq: { lt: 10n } },
      });
      const ctrl2 = new AbortController();
      const acc2 = { text: "" };
      try {
        const resp2 = await fetch(
          `http://127.0.0.1:${port}/api/workspaces/${wsSse.id}/control-center/stream`,
          {
            headers: { Cookie: authCookie(tokOwnerA), "Last-Event-ID": "1" },
            signal: ctrl2.signal,
          }
        );
        const reader2 = resp2.body.getReader();
        const decoder2 = new TextDecoder();
        const gotExpired = await readUntil(reader2, decoder2, acc2, (t) =>
          parseSseFrames(t).some((f) => f.event === "sync_required" && f.data?.reason === "CURSOR_EXPIRED_BY_RETENTION")
        );
        assert.equal(gotExpired, true);
      } finally {
        ctrl2.abort();
      }

      // 6.2.c Révocation live de VIEW_TEAM_ACTIVITY -> access_revoked sur nouvel événement
      const ctrl3 = new AbortController();
      const acc3 = { text: "" };
      try {
        const resp3 = await fetch(
          `http://127.0.0.1:${port}/api/workspaces/${wsSse.id}/control-center/stream`,
          {
            headers: { Cookie: authCookie(tokManagerA) },
            signal: ctrl3.signal,
          }
        );
        const reader3 = resp3.body.getReader();
        const decoder3 = new TextDecoder();
        const gotConn = await readUntil(reader3, decoder3, acc3, (t) =>
          parseSseFrames(t).some((f) => f.event === "connected")
        );
        assert.equal(gotConn, true);

        // Révoquer la délégation de managerA sur wsSse pendant que SSE est ouvert
        await prisma.membership.update({
          where: { userId_workspaceId: { userId: managerA.id, workspaceId: wsSse.id } },
          data: { delegatedPermissions: [] },
        });

        // Émettre un nouvel événement vers Redis pour déclencher verifyLivePermission()
        const triggerEvt = await recordWorkspaceActivity(prisma, {
          workspaceId: wsSse.id,
          userId: ownerA.id,
          category: "TEAM",
          action: AUDIT_ACTIONS.TEAM_PERMISSION_REVOKED,
          entityType: "MEMBERSHIP",
          entityId: managerA.id,
          severity: "CRITICAL",
          retentionClass: "SENSITIVE",
          triggerRelay: false,
        });
        await relayWorkspaceAuditEvents(wsSse.id);

        const gotRevoked = await readUntil(reader3, decoder3, acc3, (t) =>
          parseSseFrames(t).some((f) => f.event === "access_revoked")
        );
        assert.equal(gotRevoked, true);
        assert.equal(
          parseSseFrames(acc3.text).some((f) => f.data?.id === triggerEvt.id),
          false
        );
      } finally {
        ctrl3.abort();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  describe("7. Corrections ciblées : targetEmail, Multi-flux SSE & Redis indisponible au handshake", () => {
    it("7.1 suspendWorkspaceMember / reactivateWorkspaceMember n'exposent pas targetEmail et le masquage non-OWNER protège aussi les lignes legacy", async () => {
      // Ajouter un agent temporaire sur wsRetention pour suspension/réactivation (avec abonnement actif)
      const tempAgent = await prisma.user.create({
        data: { email: `cc-temp-susp-${ts}@test.cg`, firstName: "Sébastien", lastName: "Nkouka", emailVerified: true },
      });
      createdUserIds.push(tempAgent.id);
      const mem = await prisma.membership.create({
        data: { workspaceId: wsRetention.id, userId: tempAgent.id, role: ROLES.AGENT, status: "ACTIVE" },
      });
      await prisma.subscription.upsert({
        where: { workspaceId: wsRetention.id },
        create: { workspaceId: wsRetention.id, plan: "ENTREPRISE", status: "ACTIVE" },
        update: { plan: "ENTREPRISE", status: "ACTIVE" },
      });

      await workspaceService.suspendWorkspaceMember(ownerA.id, {
        workspaceId: wsRetention.id,
        targetUserId: tempAgent.id,
        reason: "MANUAL_ADMIN",
      });
      await workspaceService.reactivateWorkspaceMember(ownerA.id, {
        workspaceId: wsRetention.id,
        targetUserId: tempAgent.id,
      });

      const createdLogs = await prisma.auditLog.findMany({
        where: {
          workspaceId: wsRetention.id,
          entityId: mem.id,
          action: { in: ["MEMBER_SUSPENDED", "MEMBER_REACTIVATED"] },
        },
      });
      assert.equal(createdLogs.length, 2);
      for (const row of createdLogs) {
        assert.equal(row.details?.targetEmail, undefined);
        assert.equal(row.details?.targetName, "Sébastien Nkouka");
      }

      // Insérer une ancienne ligne legacy contenant encore details.targetEmail pour vérifier la projection
      await prisma.auditLog.create({
        data: {
          workspaceId: wsRetention.id,
          userId: ownerA.id,
          action: "MEMBER_SUSPENDED",
          entityType: "MEMBERSHIP",
          entityId: `legacy-mem-${ts}`,
          severity: "WARNING",
          retentionClass: "SENSITIVE",
          broadcastStatus: "PUBLISHED",
          details: { targetUserId: tempAgent.id, targetEmail: "secret-legacy@test.cg", reason: "MANUAL_ADMIN" },
          expiresAt: new Date(Date.now() + 730 * 86400 * 1000),
        },
      });

      const mgrEvents = await request(app)
        .get(`/api/workspaces/${wsRetention.id}/control-center/events`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(mgrEvents.status, 200);
      const legacyForMgr = (mgrEvents.body.events || mgrEvents.body.data?.events).find(
        (e) => e.entityId === `legacy-mem-${ts}`
      );
      assert.ok(legacyForMgr);
      assert.equal(legacyForMgr.details?.targetEmail, undefined);

      const mgrAlerts = await request(app)
        .get(`/api/workspaces/${wsRetention.id}/control-center/alerts?includeAcknowledged=true`)
        .set("Cookie", authCookie(tokManagerA));
      assert.equal(mgrAlerts.status, 200);
      const legacyAlert = (mgrAlerts.body.data || mgrAlerts.body).historicalAlertEvents.find(
        (e) => e.entityId === `legacy-mem-${ts}`
      );
      assert.ok(legacyAlert);
      assert.equal(legacyAlert.details?.targetEmail, undefined);

      const projectedOwner = projectAuditEventForRole(
        { details: { targetEmail: "owner-ok@test.cg" }, ipAddress: "1.2.3.4" },
        ROLES.OWNER
      );
      assert.equal(projectedOwner.details.targetEmail, "owner-ok@test.cg");
    });

    it("7.2 Coexistence multi-workspaces SSE avec ref-counting et désinscription propre sans fuite", async () => {
      // S'assurer que managerA a accès à wsSse et wsA pour ce test
      await prisma.membership.update({
        where: { userId_workspaceId: { userId: managerA.id, workspaceId: wsSse.id } },
        data: { delegatedPermissions: [PERMISSIONS.VIEW_TEAM_ACTIVITY] },
      });

      const server = app.listen(0);
      const { port } = server.address();
      const cA1 = new AbortController();
      const cA2 = new AbortController();
      const cSse = new AbortController();

      const openSseAndWaitConnected = async (wsId, cookieTok, signal) => {
        const resp = await fetch(`http://127.0.0.1:${port}/api/workspaces/${wsId}/control-center/stream`, {
          headers: { Cookie: authCookie(cookieTok) },
          signal,
        });
        assert.equal(resp.status, 200);
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (let i = 0; i < 10; i++) {
          const r = await reader.read();
          if (r.done) break;
          buf += decoder.decode(r.value || new Uint8Array());
          if (buf.includes("event: connected")) break;
        }
        assert.ok(buf.includes("event: connected"));
        return { reader, decoder };
      };

      const chanA = getControlCenterChannel(wsA.id);
      const chanSse = getControlCenterChannel(wsSse.id);

      try {
        await Promise.all([
          openSseAndWaitConnected(wsA.id, tokOwnerA, cA1.signal),
          openSseAndWaitConnected(wsA.id, tokOwnerA, cA2.signal),
          openSseAndWaitConnected(wsSse.id, tokManagerA, cSse.signal),
        ]);

        const statsBoth = getControlCenterSubscriptionStats();
        assert.equal(statsBoth.subscriberMessageListeners, 1);
        assert.equal(statsBoth.channels[chanA], 2);
        assert.equal(statsBoth.channels[chanSse], 1);

        // Fermer un des deux flux wsA -> chanA doit passer à 1, chanSse reste intact à 1
        cA1.abort();
        await new Promise((r) => setTimeout(r, 80));
        const statsHalf = getControlCenterSubscriptionStats();
        assert.equal(statsHalf.channels[chanA], 1);
        assert.equal(statsHalf.channels[chanSse], 1);

        // Fermer le 2e flux wsA -> chanA retiré complètement, chanSse toujours actif
        cA2.abort();
        await new Promise((r) => setTimeout(r, 80));
        const statsOne = getControlCenterSubscriptionStats();
        assert.equal(statsOne.channels[chanA], undefined);
        assert.equal(statsOne.channels[chanSse], 1);

        // Fermer wsSse -> zéro canal actif
        cSse.abort();
        await new Promise((r) => setTimeout(r, 80));
        const statsEmpty = getControlCenterSubscriptionStats();
        assert.equal(statsEmpty.activeChannelCount, 0);
        assert.equal(statsEmpty.subscriberMessageListeners, 1);
      } finally {
        cA1.abort();
        cA2.abort();
        cSse.abort();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("7.3 Handshake SSE non bloquant en mode dégradé SQL si Redis est indisponible, puis reprise auto après reconnexion Redis", async () => {
      const sub = getControlCenterSubscriber();
      const origStatus = sub.status;
      const server = app.listen(0);
      const { port } = server.address();
      const ctrl = new AbortController();

      try {
        // Récupérer le dernier commitSeq actuel sur wsSse avant la panne simulée
        const beforeAgg = await prisma.auditLog.aggregate({
          where: { workspaceId: wsSse.id, commitSeq: { not: null } },
          _max: { commitSeq: true },
        });
        const resumeFromSeq = String(beforeAgg._max.commitSeq || 0n);

        // Simuler Redis indisponible au handshake SSE
        Object.defineProperty(sub, "status", { configurable: true, writable: true, value: "reconnecting" });

        const evtDuringOutage = await recordWorkspaceActivity(prisma, {
          workspaceId: wsSse.id,
          userId: ownerA.id,
          category: "TICKET",
          action: AUDIT_ACTIONS.TICKET_CREATED,
          entityType: "TICKET",
          entityId: `degraded-t-${ts}`,
          triggerRelay: false,
        });

        const resp = await fetch(
          `http://127.0.0.1:${port}/api/workspaces/${wsSse.id}/control-center/stream?lastEventId=${resumeFromSeq}`,
          {
            headers: { Cookie: authCookie(tokOwnerA) },
            signal: ctrl.signal,
          }
        );
        assert.equal(resp.status, 200);

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let acc = "";
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          if (acc.includes('"mode":"degraded_sql"') && acc.includes(evtDuringOutage.id)) break;
          const chunk = await Promise.race([
            reader.read().then((r) => (r.done ? "" : decoder.decode(r.value || new Uint8Array()))),
            new Promise((r) => setTimeout(() => r(""), 400)),
          ]);
          acc += chunk;
        }
        assert.ok(acc.includes('"mode":"degraded_sql"'));
        assert.ok(acc.includes(evtDuringOutage.id));

        // Simuler le retour de Redis : restore status = "ready" + émettre "ready"
        Object.defineProperty(sub, "status", { configurable: true, writable: true, value: origStatus || "ready" });
        sub.emit("ready");
        await new Promise((r) => setTimeout(r, 150));

        // Un nouvel événement publié sur Redis doit maintenant être reçu en temps réel
        const recoveredEvt = await recordWorkspaceActivity(prisma, {
          workspaceId: wsSse.id,
          userId: ownerA.id,
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_REPLY_SENT,
          entityType: "CONVERSATION",
          entityId: `recovered-c-${ts}`,
          triggerRelay: false,
        });
        await relayWorkspaceAuditEvents(wsSse.id);

        const deadline2 = Date.now() + 3000;
        while (Date.now() < deadline2) {
          if (acc.includes('"mode":"realtime_redis"') && acc.includes(recoveredEvt.id)) break;
          const chunk = await Promise.race([
            reader.read().then((r) => (r.done ? "" : decoder.decode(r.value || new Uint8Array()))),
            new Promise((r) => setTimeout(() => r(""), 300)),
          ]);
          acc += chunk;
        }
        assert.ok(acc.includes('"mode":"realtime_redis"'));
        assert.ok(acc.includes(recoveredEvt.id));
      } finally {
        Object.defineProperty(sub, "status", { configurable: true, writable: true, value: origStatus || "ready" });
        ctrl.abort();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  describe("8. Parcours complet Nginx SSE & Cycle métier réel bout en bout", () => {
    it("8.1 Flux SSE authentifié via reverse proxy Nginx reçoit en direct le cycle complet (Présence, Conversation, Réponse sans contenu, Assistance, Résolution, Logout) + filtres REST", async () => {
      // Vérifier si http://nginx est joignable depuis le conteneur backend
      let nginxReachable = false;
      try {
        const probe = await fetch("http://nginx/api/public/companies/categories");
        nginxReachable = probe.status < 500;
      } catch {
        nginxReachable = false;
      }
      assert.equal(nginxReachable, true, "Nginx doit être joignable sur http://nginx pour valider le parcours SSE complet");

      const ctrl = new AbortController();
      let acc = "";

      const sseResp = await fetch(
        `http://nginx/api/workspaces/${wsA.id}/control-center/stream`,
        {
          headers: { Cookie: authCookie(tokOwnerA), Accept: "text/event-stream" },
          signal: ctrl.signal,
        }
      );
      assert.equal(sseResp.status, 200);
      assert.match(sseResp.headers.get("content-type") || "", /text\/event-stream/i);
      assert.equal(sseResp.headers.get("x-accel-buffering"), "no");

      const reader = sseResp.body.getReader();
      const decoder = new TextDecoder();
      const waitForInAcc = async (predicate, timeoutMs = 6000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (predicate(acc)) return true;
          const chunk = await Promise.race([
            reader.read().then((r) => (r.done ? "" : decoder.decode(r.value || new Uint8Array()))),
            new Promise((r) => setTimeout(() => r(""), 250)),
          ]);
          acc += chunk;
        }
        return predicate(acc);
      };

      try {
        assert.equal(await waitForInAcc((t) => t.includes("event: connected")), true);

        // S'assurer qu'agentA est disponible, auto-assignable et connecté sur wsA
        const sAgentLive = await createSession(agentA.id, "PASSWORD");
        await prisma.agentProfile.update({
          where: { workspaceId_userId: { workspaceId: wsA.id, userId: agentA.id } },
          data: { availability: "AVAILABLE", autoAssignmentEnabled: true, maxCapacity: 10 },
        });

        // 1. Passage en ligne de agentA via Nginx
        const hbRes = await fetch(`http://nginx/api/workspaces/${wsA.id}/agent/presence/heartbeat`, {
          method: "POST",
          headers: { Cookie: authCookie(sAgentLive.sessionToken), "Content-Type": "application/json" },
          body: JSON.stringify({ tabId: "e2e-nginx-tab", idleMs: 0 }),
        });
        assert.equal(hbRes.status, 200);

        // 2. Client démarre une conversation publique via Nginx -> CONVERSATION_CREATED + CONVERSATION_ASSIGNED
        const pubRes = await fetch(`http://nginx/api/public/companies/${wsA.slug}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customerName: "Client E2E Nginx",
            message: "SECRET_CLIENT_MESSAGE_DO_NOT_AUDIT",
          }),
        });
        assert.equal(pubRes.ok, true);
        const pubData = await pubRes.json();
        const convId = pubData.conversationId || pubData.conversation?.id || pubData.data?.conversationId;
        assert.ok(convId);

        // 3. Agent répond à la conversation (avec contenu confidentiel) -> CONVERSATION_REPLY_SENT
        const replyRes = await fetch(
          `http://nginx/api/workspaces/${wsA.id}/agent/conversations/${convId}/messages`,
          {
            method: "POST",
            headers: { Cookie: authCookie(sAgentLive.sessionToken), "Content-Type": "application/json" },
            body: JSON.stringify({ content: "SECRET_AGENT_REPLY_DO_NOT_AUDIT" }),
          }
        );
        assert.equal(replyRes.ok, true);

        // 4. Agent demande assistance (avec note confidentielle) -> CONVERSATION_HELP_REQUESTED
        const helpRes = await fetch(
          `http://nginx/api/workspaces/${wsA.id}/agent/conversations/${convId}/assistance`,
          {
            method: "POST",
            headers: { Cookie: authCookie(sAgentLive.sessionToken), "Content-Type": "application/json" },
            body: JSON.stringify({ note: "SECRET_HELP_NOTE_DO_NOT_AUDIT" }),
          }
        );
        assert.equal(helpRes.status, 200);

        // 5. Agent résout la conversation -> CONVERSATION_STATUS_CHANGED
        const resRes = await fetch(
          `http://nginx/api/workspaces/${wsA.id}/agent/conversations/${convId}/status`,
          {
            method: "PATCH",
            headers: { Cookie: authCookie(sAgentLive.sessionToken), "Content-Type": "application/json" },
            body: JSON.stringify({ status: "RESOLVED" }),
          }
        );
        assert.equal(resRes.status, 200);

        // 6. Déconnexion explicite -> WORKSPACE_SESSION_ENDED + PRESENCE_OFFLINE_EXPLICIT
        const outRes = await fetch(`http://nginx/api/auth/logout`, {
          method: "POST",
          headers: { Cookie: authCookie(sAgentLive.sessionToken) },
        });
        assert.equal(outRes.status, 200);

        const expectedActions = [
          AUDIT_ACTIONS.PRESENCE_ONLINE,
          AUDIT_ACTIONS.CONVERSATION_CREATED,
          AUDIT_ACTIONS.CONVERSATION_ASSIGNED,
          AUDIT_ACTIONS.CONVERSATION_REPLY_SENT,
          AUDIT_ACTIONS.CONVERSATION_HELP_REQUESTED,
          AUDIT_ACTIONS.CONVERSATION_STATUS_CHANGED,
          AUDIT_ACTIONS.WORKSPACE_SESSION_ENDED,
          AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT,
        ];

        const allReceivedViaNginx = await waitForInAcc(
          (t) => expectedActions.every((act) => t.includes(`"${act}"`)),
          7000
        );
        assert.equal(allReceivedViaNginx, true);

        // Aucun texte confidentiel de message ou note ne doit apparaître dans le flux SSE Nginx
        assert.equal(acc.includes("SECRET_CLIENT_MESSAGE_DO_NOT_AUDIT"), false);
        assert.equal(acc.includes("SECRET_AGENT_REPLY_DO_NOT_AUDIT"), false);
        assert.equal(acc.includes("SECRET_HELP_NOTE_DO_NOT_AUDIT"), false);

        // Vérifier filtrage REST & pagination cursorCommitSeq à travers Nginx
        const filteredRest = await fetch(
          `http://nginx/api/workspaces/${wsA.id}/control-center/events?category=CONVERSATION&conversationId=${convId}&limit=2`,
          { headers: { Cookie: authCookie(tokOwnerA) } }
        );
        assert.equal(filteredRest.status, 200);
        const fJson = await filteredRest.json();
        const page1 = fJson.events || fJson.data?.events;
        assert.equal(page1.length, 2);
        assert.equal(fJson.hasMore, true);
        assert.ok(fJson.nextCursorCommitSeq);

        const page2Res = await fetch(
          `http://nginx/api/workspaces/${wsA.id}/control-center/events?category=CONVERSATION&conversationId=${convId}&limit=5&cursorCommitSeq=${fJson.nextCursorCommitSeq}`,
          { headers: { Cookie: authCookie(tokOwnerA) } }
        );
        assert.equal(page2Res.status, 200);
        const p2Json = await page2Res.json();
        const page2 = p2Json.events || p2Json.data?.events;
        assert.ok(page2.length >= 2);
        assert.ok(BigInt(page2[0].commitSeq) < BigInt(page1[1].commitSeq));
      } finally {
        ctrl.abort();
      }
    });
  });
});
