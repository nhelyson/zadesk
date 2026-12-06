import Redis from "ioredis";
import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";
import { ROLES } from "../security/permissions.js";

const REDIS_URL = process.env.REDIS_URL || "redis://redis:6379";

let controlCenterPub = null;
let controlCenterSub = null;
const reconnectHooks = new Set();
const disconnectHooks = new Set();
const channelSubscribers = new Map(); // channel -> Set<Function(rawMessage)>
const localWorkspaceRelayMutex = new Map();
let subscriberHadDisconnect = false;
let hadDegradedSubscription = false;

export function getControlCenterChannel(workspaceId) {
  return `zadesk:control-center:${workspaceId}`;
}

export function getControlCenterPublisher() {
  if (!controlCenterPub) {
    controlCenterPub = new Redis(REDIS_URL, {
      connectionName: "zadesk:control-center-pub",
      lazyConnect: false,
      maxRetriesPerRequest: 2,
    });
    controlCenterPub.on("error", (err) => {
      logger.warn(`[ControlCenter:Redis:Pub] Erreur: ${err.message}`);
    });
  }
  return controlCenterPub;
}

export function getControlCenterSubscriber() {
  if (!controlCenterSub) {
    controlCenterSub = new Redis(REDIS_URL, {
      connectionName: "zadesk:control-center-sub",
      lazyConnect: false,
      maxRetriesPerRequest: null,
    });
    controlCenterSub.setMaxListeners?.(32);

    controlCenterSub.on("message", (chan, rawMessage) => {
      const listeners = channelSubscribers.get(chan);
      if (!listeners || listeners.size === 0) return;
      for (const fn of [...listeners]) {
        try {
          fn(rawMessage);
        } catch {}
      }
    });

    const handleDisconnect = () => {
      subscriberHadDisconnect = true;
      for (const cb of disconnectHooks) {
        try {
          cb();
        } catch {}
      }
    };

    controlCenterSub.on("error", (err) => {
      handleDisconnect();
      logger.warn(`[ControlCenter:Redis:Sub] Erreur: ${err.message}`);
    });
    controlCenterSub.on("close", () => {
      handleDisconnect();
    });
    controlCenterSub.on("ready", async () => {
      const channelsToRestore = Array.from(channelSubscribers.keys());
      if (channelsToRestore.length > 0 && (subscriberHadDisconnect || hadDegradedSubscription)) {
        try {
          await controlCenterSub.subscribe(...channelsToRestore);
        } catch {}
      }
      if (subscriberHadDisconnect || hadDegradedSubscription) {
        subscriberHadDisconnect = false;
        hadDegradedSubscription = false;
        logger.info("[ControlCenter:Redis:Sub] Reconnexion Redis détectée — déclenchement réconciliation SQL SSE");
        for (const cb of reconnectHooks) {
          try {
            cb();
          } catch {}
        }
      }
    });
  }
  return controlCenterSub;
}

export function registerControlCenterReconnectHook(cb) {
  reconnectHooks.add(cb);
  return () => reconnectHooks.delete(cb);
}

export function registerControlCenterDisconnectHook(cb) {
  disconnectHooks.add(cb);
  return () => disconnectHooks.delete(cb);
}

/**
 * Subscribe a handler to a workspace control-center Redis channel with shared ref-counting
 * and non-blocking SQL degraded fallback when Redis is unavailable.
 */
export async function subscribeControlCenterChannel(channel, onMessage, { timeoutMs = 1200 } = {}) {
  let set = channelSubscribers.get(channel);
  const isFirstForChannel = !set || set.size === 0;
  if (!set) {
    set = new Set();
    channelSubscribers.set(channel, set);
  }
  set.add(onMessage);

  const sub = getControlCenterSubscriber();
  if (sub.status !== "ready" && sub.status !== "connecting" && sub.status !== "connect") {
    hadDegradedSubscription = true;
    return { subscribed: false, degraded: true };
  }

  try {
    if (sub.status === "ready") {
      if (isFirstForChannel) {
        await Promise.race([
          sub.subscribe(channel),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Redis subscribe timeout")), timeoutMs)),
        ]);
      }
      return { subscribed: true, degraded: false };
    }

    // If still connecting on cold start, wait briefly up to timeoutMs for ready+subscribe
    await Promise.race([
      (async () => {
        if (sub.status !== "ready") {
          await new Promise((resolve, reject) => {
            const onReady = () => {
              cleanupWait();
              resolve();
            };
            const onErr = (e) => {
              cleanupWait();
              reject(e);
            };
            const cleanupWait = () => {
              sub.removeListener("ready", onReady);
              sub.removeListener("error", onErr);
            };
            sub.once("ready", onReady);
            sub.once("error", onErr);
          });
        }
        await sub.subscribe(channel);
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Redis connect timeout")), timeoutMs)),
    ]);
    return { subscribed: true, degraded: false };
  } catch {
    hadDegradedSubscription = true;
    return { subscribed: false, degraded: true };
  }
}

/**
 * Unsubscribe a handler from a channel; unsubscribes from Redis ONLY when the last listener
 * on this specific channel detaches (never affects other workspaces or active streams).
 */
export function unsubscribeControlCenterChannel(channel, onMessage) {
  const set = channelSubscribers.get(channel);
  if (!set) return;
  set.delete(onMessage);
  if (set.size === 0) {
    channelSubscribers.delete(channel);
    if (controlCenterSub && controlCenterSub.status === "ready") {
      controlCenterSub.unsubscribe(channel).catch(() => {});
    }
  }
}

export function getControlCenterSubscriptionStats() {
  const channels = {};
  for (const [chan, set] of channelSubscribers.entries()) {
    channels[chan] = set.size;
  }
  return {
    activeChannelCount: channelSubscribers.size,
    channels,
    subscriberMessageListeners: controlCenterSub ? controlCenterSub.listenerCount("message") : 0,
    subscriberStatus: controlCenterSub?.status || "uninitialized",
  };
}

/**
 * Serialize a raw or Prisma AuditLog row cleanly (handles BigInt seq/commitSeq).
 */
export function serializeAuditEvent(row, { actor = null, includeTechnicalIp = false } = {}) {
  if (!row) return null;
  const resolvedUser = row.user || actor || null;
  const actorName = resolvedUser
    ? [resolvedUser.firstName, resolvedUser.lastName].filter(Boolean).join(" ").trim() ||
      resolvedUser.email ||
      null
    : null;

  return {
    id: row.id,
    seq: row.seq !== undefined && row.seq !== null ? String(row.seq) : null,
    commitSeq: row.commitSeq !== undefined && row.commitSeq !== null ? String(row.commitSeq) : null,
    workspaceId: row.workspaceId,
    userId: row.userId || null,
    actorName,
    actorEmail: includeTechnicalIp && resolvedUser?.email ? resolvedUser.email : null,
    actorType: row.actorType || "HUMAN",
    category: row.category || "SYSTEM",
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    severity: row.severity || "INFO",
    retentionClass: row.retentionClass || "OPERATIONAL",
    source: row.source || null,
    previousValue: row.previousValue ?? null,
    newValue: row.newValue ?? null,
    details: row.details ?? null,
    ipAddress: includeTechnicalIp ? row.ipAddress || null : null,
    userAgent: includeTechnicalIp ? row.userAgent || null : null,
    acknowledged: Boolean(row.acknowledgement),
    acknowledgement: row.acknowledgement
      ? {
          id: row.acknowledgement.id,
          acknowledgedById: row.acknowledgement.acknowledgedById,
          note: row.acknowledgement.note,
          acknowledgedAt: row.acknowledgement.acknowledgedAt,
        }
      : null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
  };
}

const NON_OWNER_HIDDEN_EMAIL_KEYS = new Set([
  "targetemail",
  "recipientemail",
  "actoremail",
  "email",
]);

function maskNonOwnerPiiFields(value, depth = 0) {
  if (value === null || value === undefined || depth > 4) return value;
  if (Array.isArray(value)) {
    return value.map((item) => maskNonOwnerPiiFields(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (NON_OWNER_HIDDEN_EMAIL_KEYS.has(k.toLowerCase())) {
        continue;
      }
      out[k] = maskNonOwnerPiiFields(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Enforce role-based projection before writing to HTTP or SSE response.
 */
export function projectAuditEventForRole(serializedEvent, role) {
  if (!serializedEvent) return null;
  if (role === ROLES.OWNER) {
    return serializedEvent;
  }
  return {
    ...serializedEvent,
    previousValue: maskNonOwnerPiiFields(serializedEvent.previousValue),
    newValue: maskNonOwnerPiiFields(serializedEvent.newValue),
    details: maskNonOwnerPiiFields(serializedEvent.details),
    ipAddress: null,
    userAgent: null,
    actorEmail: null,
  };
}

/**
 * Assign contiguous per-workspace commitSeq to committed rows where commitSeq IS NULL.
 * Uses pg_advisory_xact_lock('audit_seq:' || workspaceId) strictly post-commit.
 */
export async function assignCommitSeqForWorkspace(workspaceId) {
  if (!workspaceId) return 0;

  return prisma.$transaction(
    async (tx) => {
      const lockKey = `audit_seq:${workspaceId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      const wsRows = await tx.$queryRaw`
        SELECT "lastAuditSeq" FROM "workspaces" WHERE "id" = ${workspaceId} FOR UPDATE
      `;
      if (!wsRows || wsRows.length === 0) return 0;

      const baseSeq = BigInt(wsRows[0].lastAuditSeq || 0);
      const baseSeqStr = baseSeq.toString();

      const updatedRows = await tx.$queryRaw`
        WITH pending AS (
          SELECT
            "id",
            ROW_NUMBER() OVER (ORDER BY "createdAt" ASC, "seq" ASC, "id" ASC) AS rn
          FROM "audit_logs"
          WHERE "workspaceId" = ${workspaceId}
            AND "commitSeq" IS NULL
        )
        UPDATE "audit_logs" al
        SET "commitSeq" = CAST(${baseSeqStr} AS BIGINT) + pending.rn
        FROM pending
        WHERE al."id" = pending."id"
          AND al."commitSeq" IS NULL
        RETURNING al."commitSeq"
      `;

      if (!updatedRows || updatedRows.length === 0) {
        return 0;
      }

      let maxSeq = baseSeq;
      for (const r of updatedRows) {
        const val = BigInt(r.commitSeq);
        if (val > maxSeq) maxSeq = val;
      }

      const maxSeqStr = maxSeq.toString();
      await tx.$executeRaw`
        UPDATE "workspaces"
        SET "lastAuditSeq" = CAST(${maxSeqStr} AS BIGINT)
        WHERE "id" = ${workspaceId}
      `;

      return updatedRows.length;
    },
    { timeout: 10000 }
  );
}

/**
 * Durable relay: finalize commitSeq (post-commit) and publish PENDING AuditLog rows to Redis Pub/Sub.
 * Only marks rows PUBLISHED after Redis acknowledges PUBLISH.
 * Survives crashes between business commit, commitSeq assignment, and Redis broadcast.
 */
export async function relayWorkspaceAuditEvents(workspaceId, { skipPublish = false, batchSize = 100 } = {}) {
  if (!workspaceId) return { finalized: 0, published: 0 };

  if (localWorkspaceRelayMutex.has(workspaceId)) {
    try {
      await localWorkspaceRelayMutex.get(workspaceId);
    } catch {}
  }

  const run = (async () => {
    const finalized = await assignCommitSeqForWorkspace(workspaceId);
    if (skipPublish) {
      return { finalized, published: 0 };
    }

    const pendingRows = await prisma.auditLog.findMany({
      where: {
        workspaceId,
        commitSeq: { not: null },
        broadcastStatus: "PENDING",
      },
      include: {
        user: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        acknowledgement: true,
      },
      orderBy: { commitSeq: "asc" },
      take: Math.min(Math.max(1, batchSize), 200),
    });

    if (!pendingRows || pendingRows.length === 0) {
      return { finalized, published: 0 };
    }

    const pub = getControlCenterPublisher();
    const channel = getControlCenterChannel(workspaceId);
    const publishedIds = [];

    for (const row of pendingRows) {
      try {
        if (pub.status !== "ready" && pub.status !== "connecting" && pub.status !== "connect") {
          throw new Error(`Redis publisher unavailable (${pub.status})`);
        }
        const payload = serializeAuditEvent(row, { includeTechnicalIp: true });
        await Promise.race([
          pub.publish(channel, JSON.stringify(payload)),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Redis publish timeout")), 1500)),
        ]);
        publishedIds.push(row.id);
      } catch (err) {
        await prisma.auditLog
          .update({
            where: { id: row.id },
            data: {
              broadcastAttempts: { increment: 1 },
              lastBroadcastError: String(err.message || "Redis publish error").slice(0, 240),
            },
          })
          .catch(() => {});
        logger.warn(`[ControlCenter:Relay] Échec publication Redis sur ${row.id}: ${err.message}`);
        break;
      }
    }

    if (publishedIds.length > 0) {
      await prisma.auditLog.updateMany({
        where: {
          id: { in: publishedIds },
          broadcastStatus: "PENDING",
        },
        data: {
          broadcastStatus: "PUBLISHED",
          broadcastedAt: new Date(),
          lastBroadcastError: null,
        },
      });

      // Alimenter les notifications globales & la pastille Centre de contrôle (sans bloquer le relay)
      const publishedRows = pendingRows.filter((r) => publishedIds.includes(r.id));
      import("./notificationService.js")
        .then(async ({ notifyControlCenterAuditEvent }) => {
          for (const row of publishedRows) {
            await notifyControlCenterAuditEvent(workspaceId, row).catch(() => {});
          }
        })
        .catch(() => {});
    }

    return { finalized, published: publishedIds.length };
  })();

  localWorkspaceRelayMutex.set(workspaceId, run);
  try {
    return await run;
  } finally {
    if (localWorkspaceRelayMutex.get(workspaceId) === run) {
      localWorkspaceRelayMutex.delete(workspaceId);
    }
  }
}

/**
 * Scan the partial index audit_logs_pending_relay_idx across all workspaces and relay pending rows.
 */
export async function relayAllPendingAuditEvents({ maxWorkspaces = 50 } = {}) {
  const pendingWorkspaces = await prisma.$queryRaw`
    SELECT DISTINCT "workspaceId"
    FROM "audit_logs"
    WHERE "commitSeq" IS NULL OR "broadcastStatus" = 'PENDING'
    LIMIT ${Math.max(1, Math.min(200, maxWorkspaces))}
  `;

  if (!pendingWorkspaces || pendingWorkspaces.length === 0) {
    return { workspacesProcessed: 0, finalized: 0, published: 0 };
  }

  let totalFinalized = 0;
  let totalPublished = 0;

  for (const row of pendingWorkspaces) {
    try {
      const res = await relayWorkspaceAuditEvents(row.workspaceId);
      totalFinalized += res.finalized;
      totalPublished += res.published;
    } catch (err) {
      logger.warn(`[ControlCenter:Relay] Erreur relais workspace ${row.workspaceId}: ${err.message}`);
    }
  }

  return {
    workspacesProcessed: pendingWorkspaces.length,
    finalized: totalFinalized,
    published: totalPublished,
  };
}
