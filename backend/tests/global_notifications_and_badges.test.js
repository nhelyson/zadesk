import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma.js";
import { ROLES, PERMISSIONS } from "../src/security/permissions.js";
import {
  NOTIFICATION_TYPES,
  createAndDispatchNotification,
  notifyConversationEvent,
  listUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  computeConversationUnreadMapForUser,
  markConversationReadForUser,
  markConversationUnreadForUser,
  getControlCenterBadgeForUser,
  markControlCenterEventsSeen,
  getWorkspaceBadgesSummary,
} from "../src/services/notificationService.js";
import {
  isAgentAuthorizedForPulseEvent,
  PULSE_EVENT_TYPES,
} from "../src/services/pulseEventService.js";
import { acknowledgeControlCenterAlert } from "../src/services/controlCenterService.js";
import { recordWorkspaceActivitySafe } from "../src/services/activityAuditService.js";
import { relayWorkspaceAuditEvents } from "../src/services/auditRelayService.js";

const runTag = `notif_test_${Date.now()}`;
let workspace;
let ownerUser;
let adminNoPermUser;
let managerDelegatedUser;
let agentA;
let agentB;
let convA;
let emptyConv;

test.before(async () => {
  ownerUser = await prisma.user.create({
    data: {
      email: `${runTag}_owner@zalisk.test`,
      firstName: "Owner",
      lastName: "Test",
      passwordHash: "hash",
      emailVerified: true,
    },
  });
  adminNoPermUser = await prisma.user.create({
    data: {
      email: `${runTag}_admin@zalisk.test`,
      firstName: "Admin",
      lastName: "NoDeleg",
      passwordHash: "hash",
      emailVerified: true,
    },
  });
  managerDelegatedUser = await prisma.user.create({
    data: {
      email: `${runTag}_mgr@zalisk.test`,
      firstName: "Manager",
      lastName: "Deleg",
      passwordHash: "hash",
      emailVerified: true,
    },
  });
  agentA = await prisma.user.create({
    data: {
      email: `${runTag}_agenta@zalisk.test`,
      firstName: "Agent",
      lastName: "Alpha",
      passwordHash: "hash",
      emailVerified: true,
    },
  });
  agentB = await prisma.user.create({
    data: {
      email: `${runTag}_agentb@zalisk.test`,
      firstName: "Agent",
      lastName: "Beta",
      passwordHash: "hash",
      emailVerified: true,
    },
  });

  workspace = await prisma.workspace.create({
    data: {
      name: `Workspace ${runTag}`,
      slug: runTag,
      isPublic: true,
      memberships: {
        create: [
          { userId: ownerUser.id, role: ROLES.OWNER, status: "ACTIVE" },
          { userId: adminNoPermUser.id, role: ROLES.ADMIN, status: "ACTIVE", delegatedPermissions: [] },
          {
            userId: managerDelegatedUser.id,
            role: ROLES.MANAGER,
            status: "ACTIVE",
            delegatedPermissions: [PERMISSIONS.VIEW_TEAM_ACTIVITY],
          },
          { userId: agentA.id, role: ROLES.AGENT, status: "ACTIVE" },
          { userId: agentB.id, role: ROLES.AGENT, status: "ACTIVE" },
        ],
      },
    },
  });

  convA = await prisma.conversation.create({
    data: {
      workspaceId: workspace.id,
      assignedAgentId: agentA.id,
      customerName: "Client Alpha",
      status: "ACTIVE",
    },
  });

  emptyConv = await prisma.conversation.create({
    data: {
      workspaceId: workspace.id,
      assignedAgentId: agentA.id,
      customerName: "Client Vide",
      status: "ACTIVE",
    },
  });
});

test.after(async () => {
  if (workspace?.id) {
    await prisma.workspace.delete({ where: { id: workspace.id } }).catch(() => {});
  }
  const userIds = [ownerUser?.id, adminNoPermUser?.id, managerDelegatedUser?.id, agentA?.id, agentB?.id].filter(Boolean);
  if (userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
  }
});

test("1. Notification persistence, PostgreSQL deduplication, and explicit read rules", async () => {
  const dedupeKey = `dedupe-${runTag}-1`;
  const n1 = await createAndDispatchNotification({
    workspaceId: workspace.id,
    userId: agentA.id,
    type: NOTIFICATION_TYPES.CONVERSATION_ASSIGNED,
    category: "PULSE",
    title: "Conversation attribuée : Client Alpha",
    body: "Nouveau dossier assigné",
    conversationId: convA.id,
    pulseNodeId: convA.id,
    actionUrl: `/app/conversations?id=${convA.id}`,
    requiresToast: true,
    dedupeKey,
  });
  assert.ok(n1?.id, "First notification should persist");
  assert.equal(n1.isRead, false);

  // Duplicate dedupeKey must NOT create a second row
  const nDup = await createAndDispatchNotification({
    workspaceId: workspace.id,
    userId: agentA.id,
    type: NOTIFICATION_TYPES.CONVERSATION_ASSIGNED,
    category: "PULSE",
    title: "Duplicate should be ignored",
    dedupeKey,
  });
  assert.equal(nDup, null, "Duplicate notification must be deduplicated");

  const list1 = await listUserNotifications(workspace.id, agentA.id);
  assert.equal(list1.unreadCount, 1);
  assert.equal(list1.notifications.length, 1);
  assert.equal(list1.notifications[0].pulseNodeId, convA.id);

  // Agent B must NEVER see Agent A's notification
  const listB = await listUserNotifications(workspace.id, agentB.id);
  assert.equal(listB.unreadCount, 0);
  assert.equal(listB.notifications.length, 0);

  // Explicit mark as read persists in DB
  const readRes = await markNotificationRead(workspace.id, agentA.id, n1.id);
  assert.equal(readRes.unreadCount, 0);
  assert.equal(readRes.notification.isRead, true);

  // Re-reading from DB confirms persistence across reloads
  const listAfter = await listUserNotifications(workspace.id, agentA.id);
  assert.equal(listAfter.unreadCount, 0);
  assert.equal(listAfter.notifications[0].isRead, true);
});

test("2. Strict SSE & Control Center permission isolation", async () => {
  // Private NOTIFICATION_CREATED targeted to agentA must NOT be delivered to OWNER or agentB
  const privateEvt = {
    type: PULSE_EVENT_TYPES.NOTIFICATION_CREATED,
    targetUserId: agentA.id,
    notification: { id: "n-1", userId: agentA.id },
  };
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, agentA.id, ROLES.AGENT, privateEvt), true);
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, agentB.id, ROLES.AGENT, privateEvt), false);
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, ownerUser.id, ROLES.OWNER, privateEvt), false);

  // CONTROL_CENTER_BADGE_UPDATED requires VIEW_TEAM_ACTIVITY
  const ccEvt = {
    type: PULSE_EVENT_TYPES.CONTROL_CENTER_BADGE_UPDATED,
    requiresControlCenterPerm: true,
  };
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, ownerUser.id, ROLES.OWNER, ccEvt), true);
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, managerDelegatedUser.id, ROLES.MANAGER, ccEvt), true);
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, adminNoPermUser.id, ROLES.ADMIN, ccEvt), false);
  assert.equal(await isAgentAuthorizedForPulseEvent(workspace.id, agentA.id, ROLES.AGENT, ccEvt), false);

  // Persisting a CONTROL_CENTER notification for non-delegated ADMIN must be rejected silently
  const blocked = await createAndDispatchNotification({
    workspaceId: workspace.id,
    userId: adminNoPermUser.id,
    type: NOTIFICATION_TYPES.CONTROL_CENTER_ALERT,
    category: "CONTROL_CENTER",
    severity: "CRITICAL",
    title: "Should not persist for unauthorized admin",
  });
  assert.equal(blocked, null);
});

test("3. Conversations unread badge: excludes empty conversations, excludes own replies, respects shares & isolation", async () => {
  // Initially 0 messages -> emptyConv and convA MUST NOT count as unread
  const initialA = await computeConversationUnreadMapForUser(workspace.id, agentA.id, ROLES.AGENT);
  assert.equal(initialA.unreadConversationsCount, 0, "Empty conversations must not count as unread");

  // Agent A sends a reply themselves -> MUST NOT count as unread for Agent A
  await prisma.conversationMessage.create({
    data: {
      conversationId: convA.id,
      senderId: agentA.id,
      senderType: "AGENT_REPLY",
      senderName: "Agent Alpha",
      content: "Bonjour, comment puis-je aider ?",
      isInternalNote: false,
    },
  });
  const afterSelfReply = await computeConversationUnreadMapForUser(workspace.id, agentA.id, ROLES.AGENT);
  assert.equal(afterSelfReply.unreadConversationsCount, 0, "Own replies must never count as unread");

  // Customer sends a message on convA -> Agent A gets 1 unread conversation; Agent B gets 0 (strict isolation)
  const custMsg = await prisma.conversationMessage.create({
    data: {
      conversationId: convA.id,
      senderType: "CUSTOMER",
      senderName: "Client Alpha",
      content: "J'ai un problème sur ma commande",
      isInternalNote: false,
    },
  });
  const afterCustA = await computeConversationUnreadMapForUser(workspace.id, agentA.id, ROLES.AGENT);
  const afterCustB = await computeConversationUnreadMapForUser(workspace.id, agentB.id, ROLES.AGENT);
  assert.equal(afterCustA.unreadConversationsCount, 1);
  assert.equal(afterCustB.unreadConversationsCount, 0, "Unrelated Agent B must not see convA unread");

  // Share convA with Agent B -> Agent B now sees 1 unread conversation
  await prisma.conversationShare.create({
    data: {
      conversationId: convA.id,
      agentId: agentB.id,
      sharedById: ownerUser.id,
      accessLevel: "CONTRIBUTE",
    },
  });
  const afterShareB = await computeConversationUnreadMapForUser(workspace.id, agentB.id, ROLES.AGENT);
  assert.equal(afterShareB.unreadConversationsCount, 1, "Shared agent must see unread conversation");

  // Agent A explicitly reads convA -> Agent A drops to 0, Agent B stays at 1
  const readResA = await markConversationReadForUser(workspace.id, agentA.id, ROLES.AGENT, convA.id, {
    lastReadMessageId: custMsg.id,
  });
  assert.equal(readResA.unreadConversationsCount, 0);
  const stillUnreadB = await computeConversationUnreadMapForUser(workspace.id, agentB.id, ROLES.AGENT);
  assert.equal(stillUnreadB.unreadConversationsCount, 1);

  // Explicit mark unread sets Agent A back to 1
  const unreadResA = await markConversationUnreadForUser(workspace.id, agentA.id, ROLES.AGENT, convA.id);
  assert.equal(unreadResA.unreadConversationsCount, 1);

  // Revoke share -> Agent B drops back to 0 immediately
  await prisma.conversationShare.deleteMany({ where: { conversationId: convA.id, agentId: agentB.id } });
  const afterRevokeB = await computeConversationUnreadMapForUser(workspace.id, agentB.id, ROLES.AGENT);
  assert.equal(afterRevokeB.unreadConversationsCount, 0);
});

test("4. Control Center badge: distinguishes unseen events vs unacknowledged alerts, never auto-acknowledges on view", async () => {
  // Record a WARNING security alert and relay to assign commitSeq
  const auditRow = await recordWorkspaceActivitySafe(prisma, {
    workspaceId: workspace.id,
    userId: agentA.id,
    actorType: "HUMAN",
    category: "SECURITY",
    action: "SECURITY_UNRECOGNIZED_DEVICE",
    entityType: "USER",
    entityId: agentA.id,
    severity: "WARNING",
    retentionClass: "SENSITIVE",
    source: "WEB_APP",
    triggerRelay: false,
  });
  assert.ok(auditRow?.id);
  await relayWorkspaceAuditEvents(workspace.id, { skipPublish: true });

  const ownerMembership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId: ownerUser.id, workspaceId: workspace.id } },
  });
  const adminMembership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId: adminNoPermUser.id, workspaceId: workspace.id } },
  });

  // Unauthorized admin gets allowed: false and 0s
  const adminBadge = await getControlCenterBadgeForUser(workspace.id, adminNoPermUser.id, adminMembership);
  assert.equal(adminBadge.allowed, false);
  assert.equal(adminBadge.unseenEventsCount, 0);
  assert.equal(adminBadge.unacknowledgedAlertsCount, 0);

  // Owner sees unseen event AND unacknowledged alert
  const ownerBadgeBefore = await getControlCenterBadgeForUser(workspace.id, ownerUser.id, ownerMembership);
  assert.equal(ownerBadgeBefore.allowed, true);
  assert.ok(ownerBadgeBefore.unseenEventsCount >= 1);
  assert.ok(ownerBadgeBefore.unacknowledgedAlertsCount >= 1);

  // Viewing Control Center advances seen cursor ONLY -> unseenEventsCount = 0, alert MUST remain unacknowledged!
  const ownerBadgeAfterSeen = await markControlCenterEventsSeen(
    workspace.id,
    ownerUser.id,
    ownerMembership,
    ownerBadgeBefore.latestCommitSeq
  );
  assert.equal(ownerBadgeAfterSeen.unseenEventsCount, 0, "Seen events counter must reset");
  assert.ok(
    ownerBadgeAfterSeen.unacknowledgedAlertsCount >= 1,
    "Opening Control Center must NEVER auto-acknowledge alerts"
  );

  // Explicit acknowledge clears the alert
  await acknowledgeControlCenterAlert({
    workspaceId: workspace.id,
    auditLogId: auditRow.id,
    actingUserId: ownerUser.id,
    note: "Vérifié",
  });
  const ownerBadgeAfterAck = await getControlCenterBadgeForUser(workspace.id, ownerUser.id, ownerMembership);
  assert.equal(ownerBadgeAfterAck.unacknowledgedAlertsCount, ownerBadgeAfterSeen.unacknowledgedAlertsCount - 1);

  // Unified badges endpoint summary works end-to-end
  const summary = await getWorkspaceBadgesSummary(workspace.id, ownerUser.id);
  assert.equal(summary.controlCenter.allowed, true);
  assert.equal(typeof summary.unreadNotificationsCount, "number");
  assert.equal(typeof summary.unreadConversationsCount, "number");

  // markAllNotificationsRead clears unread notifications for user cleanly
  await notifyConversationEvent(workspace.id, {
    eventType: NOTIFICATION_TYPES.CONVERSATION_HELP_REQUESTED,
    conversation: convA,
    actorUserId: agentA.id,
    actorName: "Agent Alpha",
    preview: "Besoin d'aide superviseur",
    messageId: `help-${runTag}`,
  });
  const beforeAll = await listUserNotifications(workspace.id, ownerUser.id);
  assert.ok(beforeAll.unreadCount >= 1);
  await markAllNotificationsRead(workspace.id, ownerUser.id);
  const afterAll = await listUserNotifications(workspace.id, ownerUser.id);
  assert.equal(afterAll.unreadCount, 0);
});
