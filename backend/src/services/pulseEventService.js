import Redis from "ioredis";
import { EventEmitter } from "events";
import { logger } from "../utils/logger.js";
import { ROLES, PERMISSIONS, hasWorkspacePermission } from "../security/permissions.js";
import { prisma } from "../lib/prisma.js";

const REDIS_URL = process.env.REDIS_URL || "redis://redis:6379";

export const PULSE_EVENT_TYPES = {
  MESSAGE_CREATED: "PULSE_MESSAGE_CREATED",
  CONVERSATION_CREATED: "PULSE_CONVERSATION_CREATED",
  CONVERSATION_UPDATED: "PULSE_CONVERSATION_UPDATED",
  CONVERSATION_READ: "PULSE_CONVERSATION_READ",
  CONVERSATION_ASSIGNED: "CONVERSATION_ASSIGNED",
  CONVERSATION_REASSIGNED: "CONVERSATION_REASSIGNED",
  CONVERSATION_SHARED: "CONVERSATION_SHARED",
  CONVERSATION_UNASSIGNED: "CONVERSATION_UNASSIGNED",
  HELP_REQUESTED: "HELP_REQUESTED",
  CONVERSATION_TYPING: "CONVERSATION_TYPING",
  NOTIFICATION_CREATED: "NOTIFICATION_CREATED",
  NOTIFICATION_READ: "NOTIFICATION_READ",
  NOTIFICATION_READ_ALL: "NOTIFICATION_READ_ALL",
  CONVERSATION_READ_UPDATED: "CONVERSATION_READ_UPDATED",
  CONTROL_CENTER_BADGE_UPDATED: "CONTROL_CENTER_BADGE_UPDATED",
  AI_SUPERVISION_UPDATED: "AI_SUPERVISION_UPDATED",
  AI_HANDOFF_PROPOSED: "AI_HANDOFF_PROPOSED",
  AI_HANDOFF_ACCEPTED: "AI_HANDOFF_ACCEPTED",
  AI_HANDOFF_DECLINED: "AI_HANDOFF_DECLINED",
  AI_HUMAN_TAKEOVER: "AI_HUMAN_TAKEOVER",
  TICKET_CREATED: "TICKET_CREATED",
  TICKET_UPDATED: "TICKET_UPDATED",
  TICKET_STATUS_CHANGED: "TICKET_STATUS_CHANGED",
  TICKET_PRIORITY_CHANGED: "TICKET_PRIORITY_CHANGED",
  TICKET_ASSIGNED: "TICKET_ASSIGNED",
  TICKET_REASSIGNED: "TICKET_REASSIGNED",
  TICKET_SHARED: "TICKET_SHARED",
};

// Singleton Redis clients for pub/sub
let publisherClient = null;
let subscriberClient = null;
let publicSubscriberClient = null;
const localPublicChatEmitter = new EventEmitter();
localPublicChatEmitter.setMaxListeners(0);
const publicChatChannelSubscribers = new Map();

function getPublicSubscriber() {
  if (!publicSubscriberClient) {
    publicSubscriberClient = new Redis(REDIS_URL, {
      connectionName: "zadesk:public-chat-subscriber",
      lazyConnect: false,
      maxRetriesPerRequest: null,
    });
    publicSubscriberClient.on("error", (err) => {
      logger.warn(`[Pulse:Redis:PublicSubscriber] Erreur: ${err.message}`);
    });
    publicSubscriberClient.on("message", (channel, message) => {
      localPublicChatEmitter.emit(channel, message);
    });
  }
  return publicSubscriberClient;
}

function getPublisher() {
  if (!publisherClient) {
    publisherClient = new Redis(REDIS_URL, {
      connectionName: "zadesk:pulse-publisher",
      lazyConnect: false,
      maxRetriesPerRequest: 3,
    });
    publisherClient.on("error", (err) => {
      logger.warn(`[Pulse:Redis:Publisher] Erreur: ${err.message}`);
    });
  }
  return publisherClient;
}

function getSubscriber() {
  if (!subscriberClient) {
    subscriberClient = new Redis(REDIS_URL, {
      connectionName: "zadesk:pulse-subscriber",
      lazyConnect: false,
      maxRetriesPerRequest: null,
    });
    subscriberClient.on("error", (err) => {
      logger.warn(`[Pulse:Redis:Subscriber] Erreur: ${err.message}`);
    });
  }
  return subscriberClient;
}

// In-memory ring buffer of recent events per workspace (max 50 events)
const workspaceEventBuffers = new Map();
const MAX_RING_BUFFER = 50;
let eventSeq = 0;

function appendToRingBuffer(workspaceId, event) {
  if (!workspaceEventBuffers.has(workspaceId)) {
    workspaceEventBuffers.set(workspaceId, []);
  }
  const buffer = workspaceEventBuffers.get(workspaceId);
  buffer.push(event);
  if (buffer.length > MAX_RING_BUFFER) {
    buffer.shift();
  }
}

export function getReplayEvents(workspaceId, lastEventId) {
  if (!lastEventId || !workspaceEventBuffers.has(workspaceId)) return [];
  const buffer = workspaceEventBuffers.get(workspaceId);
  const lastIndex = buffer.findIndex((e) => e.id === lastEventId);
  if (lastIndex === -1) return [];
  return buffer.slice(lastIndex + 1);
}

/**
 * Publish a real-time event to the Pulse channel
 * @param {string} workspaceId 
 * @param {Object} eventData 
 */
export async function publishPulseEvent(workspaceId, eventData) {
  if (!workspaceId || !eventData?.type) {
    return;
  }

  const timestamp = new Date().toISOString();
  eventSeq = (eventSeq + 1) % 1000000;
  const eventId = `pulse-${Date.now()}-${eventSeq}`;

  const payload = {
    id: eventId,
    workspaceId,
    timestamp,
    ...eventData,
  };

  // 1. Enregistrer dans le tampon circulaire local pour reconnexion rapide
  appendToRingBuffer(workspaceId, payload);

  // 2. Diffuser sur Redis Pub/Sub pour tous les nœuds de workers/backend
  try {
    const pub = getPublisher();
    const channel = `zadesk:pulse:${workspaceId}`;
    await pub.publish(channel, JSON.stringify(payload));
  } catch (err) {
    logger.warn(`[Pulse:Publish] Échec publication Redis: ${err.message}`);
  }

  return payload;
}

/**
 * Diffusion temps réel d'un signal éphémère de saisie (jamais stocké dans le buffer de replay ni en DB).
 */
export async function publishPulseTypingEvent(
  workspaceId,
  { conversationId, actorType, actorId = null, actorName = null, isTyping = false, assignedAgentId = null }
) {
  if (!workspaceId || !conversationId) return null;
  const payload = {
    id: `typing-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type: PULSE_EVENT_TYPES.CONVERSATION_TYPING,
    workspaceId,
    conversationId,
    actorType,
    actorId,
    actorName,
    isTyping: Boolean(isTyping),
    assignedAgentId: assignedAgentId || null,
    timestamp: new Date().toISOString(),
  };

  try {
    const pub = getPublisher();
    const channel = `zadesk:pulse:${workspaceId}`;
    await pub.publish(channel, JSON.stringify(payload));
  } catch (err) {
    logger.warn(`[Pulse:Typing] Échec publication Redis: ${err.message}`);
  }

  return payload;
}

/**
 * Diffuse un événement temps réel (message agent ou saisie) au flux public SSE d'une conversation client.
 */
export async function publishPublicChatEvent(conversationId, eventData) {
  if (!conversationId || !eventData?.type) return null;
  const payload = {
    id: `pub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    conversationId,
    timestamp: new Date().toISOString(),
    ...eventData,
  };
  const channel = `zadesk:public-chat:${conversationId}`;
  const serialized = JSON.stringify(payload);

  try {
    const pub = getPublisher();
    // Allow "wait" / "connecting" / "connect" / "ready" (ioredis queues publish cleanly during initial cold-start in workers)
    if (pub && pub.status !== "end" && pub.status !== "close") {
      await pub.publish(channel, serialized);
      return payload;
    }
  } catch {}

  localPublicChatEmitter.emit(channel, serialized);
  return payload;
}

/**
 * Handler SSE public temps réel pour la page conversationnelle client (/api/public/companies/:slug/chat/:conversationId/stream).
 */
export async function streamPublicChatEvents(
  req,
  res,
  { conversationId, initialTyping = null, initialHandoffStatus = null }
) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  res.write(`: connected at ${new Date().toISOString()}\n\n`);
  res.write(
    `event: connected\ndata: ${JSON.stringify({
      connected: true,
      conversationId,
      typing: initialTyping || { isEnterpriseTyping: false, typingAgentName: null },
      handoffStatus: initialHandoffStatus || null,
      serverTime: new Date().toISOString(),
    })}\n\n`
  );

  const channel = `zadesk:public-chat:${conversationId}`;
  let isClosed = false;

  const forwardRaw = (rawMessage) => {
    if (isClosed || res.writableEnded) return;
    try {
      const parsed = JSON.parse(rawMessage);
      if (!parsed || parsed.conversationId !== conversationId) return;
      res.write(`id: ${parsed.id}\nevent: ${parsed.type}\ndata: ${JSON.stringify(parsed)}\n\n`);
    } catch {}
  };

  let set = publicChatChannelSubscribers.get(channel);
  const isFirst = !set || set.size === 0;
  if (!set) {
    set = new Set();
    publicChatChannelSubscribers.set(channel, set);
  }
  set.add(forwardRaw);
  localPublicChatEmitter.on(channel, forwardRaw);

  const sub = getPublicSubscriber();
  if (isFirst && (sub.status === "ready" || sub.status === "connecting" || sub.status === "connect")) {
    sub.subscribe(channel).catch(() => {});
  }

  const heartbeatTimer = setInterval(() => {
    if (!isClosed && !res.writableEnded) {
      res.write(`: ping\n\n`);
    }
  }, 15000);

  req.on("close", () => {
    isClosed = true;
    clearInterval(heartbeatTimer);
    localPublicChatEmitter.removeListener(channel, forwardRaw);
    const chanSet = publicChatChannelSubscribers.get(channel);
    if (chanSet) {
      chanSet.delete(forwardRaw);
      if (chanSet.size === 0) {
        publicChatChannelSubscribers.delete(channel);
        if (publicSubscriberClient && publicSubscriberClient.status === "ready") {
          publicSubscriberClient.unsubscribe(channel).catch(() => {});
        }
      }
    }
  });
}

/**
 * Helper to publish a new message event in Pulse
 */
export async function publishPulseMessageEvent(workspaceId, {
  conversationId,
  messageId,
  senderType,
  senderName,
  content,
  isInternalNote = false,
  assignedAgentId = null,
  customerName = "Client",
  category = "Général",
}) {
  const contentPreview = content.length > 120 ? `${content.slice(0, 117)}...` : content;

  return publishPulseEvent(workspaceId, {
    type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
    conversationId,
    messageId,
    senderType,
    senderName,
    contentPreview,
    isInternalNote: Boolean(isInternalNote),
    assignedAgentId,
    customerName,
    category,
    isClientMessage: senderType === "CUSTOMER",
  });
}

/**
 * Helper to publish a conversation creation or assignment update
 */
export async function publishPulseConversationEvent(workspaceId, {
  type = PULSE_EVENT_TYPES.CONVERSATION_CREATED,
  conversationId,
  customerName,
  customerPhone = null,
  status,
  priority = "MEDIUM",
  category = "Général",
  assignedAgentId = null,
  assignedAgentName = null,
}) {
  return publishPulseEvent(workspaceId, {
    type,
    conversationId,
    customerName,
    customerPhone,
    status,
    priority,
    category,
    assignedAgentId,
    assignedAgentName,
  });
}

/**
 * Helper to publish a ticket lifecycle event in Pulse (Workspace + authorized Agents)
 */
export async function publishPulseTicketEvent(workspaceId, {
  type = PULSE_EVENT_TYPES.TICKET_UPDATED,
  ticketId,
  reference = null,
  title = null,
  description = null,
  category = null,
  status = null,
  priority = null,
  customerName = null,
  customerPhone = null,
  customerEmail = null,
  assignedAgentId = null,
  assignedAgentName = null,
  previousAgentId = null,
  conversationId = null,
  slaDueAt = null,
  createdAt = null,
  updatedAt = null,
  resolvedAt = null,
  closedAt = null,
  sharedAgentId = null,
  accessLevel = null,
}) {
  if (!workspaceId || !ticketId) return null;
  return publishPulseEvent(workspaceId, {
    type,
    ticketId,
    reference,
    title,
    description,
    category,
    status,
    priority,
    customerName,
    customerPhone,
    customerEmail,
    assignedAgentId: assignedAgentId || null,
    assignedAgentName: assignedAgentName || null,
    previousAgentId: previousAgentId || null,
    conversationId: conversationId || null,
    slaDueAt: slaDueAt || null,
    createdAt: createdAt || null,
    updatedAt: updatedAt || null,
    resolvedAt: resolvedAt || null,
    closedAt: closedAt || null,
    sharedAgentId: sharedAgentId || null,
    accessLevel: accessLevel || null,
  });
}

/**
 * SSE Stream Handler for real-time Pulse constellation updates
 */
export async function streamPulseEvents(req, res) {
  const { workspaceId } = req.params;
  const userId = req.user.id;
  const userRole = req.currentMembership?.role || "AGENT";
  const lastEventId = req.headers["last-event-id"] || req.query.lastEventId;

  // Set SSE HTTP response headers (X-Accel-Buffering: no is crucial for Nginx)
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  res.write(`: connected at ${new Date().toISOString()}\n\n`);

  // Initial handshake event
  res.write(`event: connected\ndata: ${JSON.stringify({
    connected: true,
    workspaceId,
    userId,
    userRole,
    serverTime: new Date().toISOString(),
  })}\n\n`);

  // Replay missed events if client reconnected with Last-Event-ID
  if (lastEventId) {
    const missed = getReplayEvents(workspaceId, lastEventId);
    for (const evt of missed) {
      if (await isAgentAuthorizedForPulseEvent(workspaceId, userId, userRole, evt)) {
        res.write(`id: ${evt.id}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
      }
    }
  }

  // Subscribe to Redis channel for this workspace
  const channel = `zadesk:pulse:${workspaceId}`;
  const sub = getSubscriber();
  let isClosed = false;

  const onMessage = async (chan, message) => {
    if (chan !== channel || isClosed) return;
    try {
      const event = JSON.parse(message);
      const allowed = await isAgentAuthorizedForPulseEvent(workspaceId, userId, userRole, event);
      if (allowed && !isClosed && !res.writableEnded) {
        res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
    } catch (err) {
      logger.warn(`[Pulse:SSE] Erreur formatage message: ${err.message}`);
    }
  };

  // Register Redis listener
  sub.subscribe(channel).catch((e) => {
    logger.warn(`[Pulse:SSE] Échec souscription canal ${channel}: ${e.message}`);
  });
  sub.on("message", onMessage);

  // Keepalive heartbeat ping every 15s to keep connection open through reverse proxies
  const heartbeatTimer = setInterval(() => {
    if (!isClosed && !res.writableEnded) {
      res.write(`: ping\n\n`);
    }
  }, 15000);

  // Clean cleanup on disconnect
  req.on("close", () => {
    isClosed = true;
    clearInterval(heartbeatTimer);
    sub.removeListener("message", onMessage);
    // Unsubscribe from channel if no other local listeners exist
    if (sub.listenerCount("message") === 0) {
      sub.unsubscribe(channel).catch(() => {});
    }
    logger.info(`[Pulse:SSE] Connexion fermée pour agent ${userId} sur workspace ${workspaceId}`);
  });
}

/**
 * Live PostgreSQL authorization check for SSE delivery.
 * Enforces active membership, strict RBAC, non-expired ConversationShare grants,
 * and ensures AGENTs never receive unassigned or unauthorized conversation events.
 */
export async function isAgentAuthorizedForPulseEvent(workspaceId, userId, userRole, event) {
  if (!event || !userId) return false;

  // Vérifier que l'adhésion est toujours ACTIVE (bloque immédiatement un membre suspendu)
  const membership = await prisma.membership.findUnique({
    where: { userId_workspaceId: { userId, workspaceId } },
    select: { status: true, role: true, delegatedPermissions: true },
  });
  if (!membership || membership.status !== "ACTIVE") {
    return false;
  }

  // Isolation stricte par utilisateur : les événements privés (notifications, état de lecture)
  // ne sont JAMAIS livrés à un autre utilisateur, même OWNER.
  if (event.targetUserId) {
    if (event.targetUserId !== userId) {
      return false;
    }
    if (
      event.requiresControlCenterPerm &&
      !hasWorkspacePermission(membership, PERMISSIONS.VIEW_TEAM_ACTIVITY)
    ) {
      return false;
    }
    return true;
  }

  // Événements globaux réservés au Centre de contrôle (pastille temps réel)
  if (event.requiresControlCenterPerm) {
    return hasWorkspacePermission(membership, PERMISSIONS.VIEW_TEAM_ACTIVITY);
  }

  const effectiveRole = membership.role || userRole;
  if ([ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(effectiveRole)) {
    return true;
  }

  const now = new Date();

  // Ticket events: strictly enforce Ticket RBAC (assigned agent or active TicketShare only).
  // Unassigned tickets (PENDING_ASSIGNMENT) and colleagues' tickets are NEVER delivered to AGENTs.
  const isTicketEvent =
    Boolean(event.ticketId) &&
    [
      PULSE_EVENT_TYPES.TICKET_CREATED,
      PULSE_EVENT_TYPES.TICKET_UPDATED,
      PULSE_EVENT_TYPES.TICKET_STATUS_CHANGED,
      PULSE_EVENT_TYPES.TICKET_PRIORITY_CHANGED,
      PULSE_EVENT_TYPES.TICKET_ASSIGNED,
      PULSE_EVENT_TYPES.TICKET_REASSIGNED,
      PULSE_EVENT_TYPES.TICKET_SHARED,
    ].includes(event.type);

  if (isTicketEvent) {
    const authorizedTicket = await prisma.ticket.findFirst({
      where: {
        id: event.ticketId,
        workspaceId,
      },
      select: {
        id: true,
        assignedAgentId: true,
        shares: {
          where: {
            agentId: userId,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (!authorizedTicket) return false;
    if (authorizedTicket.assignedAgentId === userId) return true;
    if ((authorizedTicket.shares || []).length > 0) return true;
    return false;
  }

  if (!event.conversationId) {
    return false;
  }

  const authorizedConv = await prisma.conversation.findFirst({
    where: {
      id: event.conversationId,
      workspaceId,
    },
    select: {
      id: true,
      assignedAgentId: true,
      aiPaused: true,
      aiAutoReplyCount: true,
      aiSupervisionState: true,
      shares: {
        where: {
          agentId: userId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        select: { id: true },
        take: 1,
      },
    },
  });

  if (!authorizedConv) return false;
  if (authorizedConv.assignedAgentId === userId) return true;
  if ((authorizedConv.shares || []).length > 0) return true;

  const supState =
    authorizedConv.aiSupervisionState && typeof authorizedConv.aiSupervisionState === "object"
      ? authorizedConv.aiSupervisionState
      : null;
  const proposedAgentId =
    supState?.handoff?.status === "PENDING" ? supState.handoff.proposedAgentId : null;
  if (proposedAgentId && proposedAgentId === userId && !authorizedConv.assignedAgentId) {
    return true;
  }

  // Authorized read-only AI supervision for agents with explicit AI_CONVERSATIONS_VIEW delegation
  const isAiManaged =
    !authorizedConv.assignedAgentId &&
    (supState?.supervisionStatus === "AI_ACTIVE" ||
      (!authorizedConv.aiPaused && Number(authorizedConv.aiAutoReplyCount || 0) > 0));
  if (isAiManaged && hasWorkspacePermission(membership, PERMISSIONS.AI_CONVERSATIONS_VIEW)) {
    return true;
  }

  return false;
}

/**
 * Filter: verify if an agent has permission to see an event (aligned strictly with REST rules)
 */
export function canAgentViewEvent(event, userId, userRole, sharedConvIds) {
  // Supervisors, admins, and owners can view all workspace activity
  if ([ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(userRole)) {
    return true;
  }

  // If assigned directly to this agent
  if (event?.assignedAgentId && event.assignedAgentId === userId) {
    return true;
  }

  // If conversation is in the agent's shared conversations
  if (event?.conversationId && sharedConvIds && sharedConvIds.has(event.conversationId)) {
    return true;
  }

  return false;
}

