import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";
import { ROLES, PERMISSIONS, hasWorkspacePermission } from "../security/permissions.js";
import {
  getControlCenterChannel,
  subscribeControlCenterChannel,
  unsubscribeControlCenterChannel,
  registerControlCenterReconnectHook,
  registerControlCenterDisconnectHook,
  relayWorkspaceAuditEvents,
  serializeAuditEvent,
  projectAuditEventForRole,
} from "./auditRelayService.js";

const MAX_REPLAY_EVENTS = 200;
const MAX_SSE_QUEUE_SIZE = 1000;
const RECONCILIATION_INTERVAL_MS = 12000;
const DEGRADED_RECONCILIATION_INTERVAL_MS = 4000;

/**
 * SSE Stream Handler for the Control Center (`/api/workspaces/:workspaceId/control-center/stream`).
 *
 * Implements:
 * 1. Early Redis Pub/Sub subscription + BUFFERING before SQL replay
 * 2. PostgreSQL commitSeq replay with retention cursor expiration detection
 * 3. Single-file sequential async queue per connection (zero concurrent callback reordering)
 * 4. Periodic SQL reconciliation + Redis reconnect reconciliation
 * 5. Live PostgreSQL permission re-verification (immediate revocation on suspension or permission removal)
 */
export async function streamControlCenterEvents(req, res) {
  const { workspaceId } = req.params;
  const userId = req.user.id;
  const rawLastEventId = req.headers["last-event-id"] || req.query.lastEventId;

  let parsedLastSeq = null;
  if (rawLastEventId !== undefined && rawLastEventId !== null && String(rawLastEventId).trim() !== "") {
    const trimmed = String(rawLastEventId).trim();
    if (!/^\d+$/.test(trimmed)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_LAST_EVENT_ID",
        message: "Le curseur Last-Event-ID doit être un entier positif.",
      });
    }
    parsedLastSeq = BigInt(trimmed);
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  res.write(`: connected at ${new Date().toISOString()}\n\n`);

  const connState = {
    phase: "BUFFERING", // "BUFFERING" | "LIVE"
    highWatermarkSeq: parsedLastSeq ?? 0n,
    incomingQueue: [],
    isDraining: false,
    isClosed: false,
    redisDegraded: false,
    role: req.currentMembership?.role || ROLES.AGENT,
  };

  const channel = getControlCenterChannel(workspaceId);

  let heartbeatTimer = null;
  let reconcileTimer = null;
  let unregisterReconnectHook = null;
  let unregisterDisconnectHook = null;

  const cleanup = () => {
    if (connState.isClosed) return;
    connState.isClosed = true;
    connState.incomingQueue.length = 0;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (reconcileTimer) clearInterval(reconcileTimer);
    if (unregisterReconnectHook) unregisterReconnectHook();
    if (unregisterDisconnectHook) unregisterDisconnectHook();
    unsubscribeControlCenterChannel(channel, onRedisMessage);
    if (!res.writableEnded) {
      res.end();
    }
    logger.info(`[ControlCenter:SSE] Flux fermé pour utilisateur ${userId} sur workspace ${workspaceId}`);
  };

  const writeSseEvent = (eventName, dataObj, idStr = null) => {
    if (connState.isClosed || res.writableEnded) return false;
    let frame = "";
    if (idStr !== null && idStr !== undefined) {
      frame += `id: ${idStr}\n`;
    }
    frame += `event: ${eventName}\ndata: ${JSON.stringify(dataObj)}\n\n`;
    res.write(frame);
    return true;
  };

  const verifyLivePermission = async () => {
    const membership = await prisma.membership.findUnique({
      where: { userId_workspaceId: { userId, workspaceId } },
      select: { role: true, status: true, delegatedPermissions: true },
    });
    if (!membership || !hasWorkspacePermission(membership, PERMISSIONS.VIEW_TEAM_ACTIVITY)) {
      return { allowed: false, role: membership?.role || null };
    }
    connState.role = membership.role;
    return { allowed: true, role: membership.role };
  };

  const emitAuthorizedEvent = async (serializedEvt) => {
    const perm = await verifyLivePermission();
    if (!perm.allowed) {
      writeSseEvent("access_revoked", {
        reason: "PERMISSION_REVOKED_OR_SUSPENDED",
        timestamp: new Date().toISOString(),
      });
      cleanup();
      return false;
    }

    const projected = projectAuditEventForRole(serializedEvt, perm.role);
    const seqVal = BigInt(projected.commitSeq);
    writeSseEvent("CONTROL_CENTER_ACTIVITY", projected, String(seqVal));
    connState.highWatermarkSeq = seqVal;
    return true;
  };

  const reconcileMissedFromPostgres = async ({ upToExclusiveSeq = null } = {}) => {
    if (connState.isClosed || res.writableEnded) return true;

    await relayWorkspaceAuditEvents(workspaceId, { skipPublish: true });

    const where = {
      workspaceId,
      commitSeq: {
        not: null,
        gt: connState.highWatermarkSeq,
        ...(upToExclusiveSeq !== null ? { lt: upToExclusiveSeq } : {}),
      },
    };

    const rows = await prisma.auditLog.findMany({
      where,
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true } },
        acknowledgement: true,
      },
      orderBy: { commitSeq: "asc" },
      take: MAX_REPLAY_EVENTS + 1,
    });

    if (rows.length > MAX_REPLAY_EVENTS) {
      const latestAgg = await prisma.auditLog.aggregate({
        where: { workspaceId, commitSeq: { not: null } },
        _max: { commitSeq: true },
      });
      const latestSeq = latestAgg._max.commitSeq ? BigInt(latestAgg._max.commitSeq) : connState.highWatermarkSeq;
      writeSseEvent("sync_required", {
        reason: "REPLAY_LIMIT_EXCEEDED",
        fromSeq: String(connState.highWatermarkSeq),
        latestCursor: String(latestSeq),
        maxReplayEvents: MAX_REPLAY_EVENTS,
      });
      connState.highWatermarkSeq = latestSeq;
      return true;
    }

    for (const row of rows) {
      if (connState.isClosed) return false;
      const serialized = serializeAuditEvent(row, { includeTechnicalIp: true });
      const ok = await emitAuthorizedEvent(serialized);
      if (!ok) return false;
    }
    return true;
  };

  const processSingleEventSequentially = async (evt) => {
    if (connState.isClosed || !evt?.commitSeq) return;
    const s = BigInt(evt.commitSeq);

    // Monotonic cursor deduplication
    if (s <= connState.highWatermarkSeq) {
      return;
    }

    // Gap fill from PostgreSQL if Redis delivered out of order or missed an earlier commitSeq
    if (s > connState.highWatermarkSeq + 1n) {
      const ok = await reconcileMissedFromPostgres({ upToExclusiveSeq: s });
      if (!ok || connState.isClosed) return;
      if (s <= connState.highWatermarkSeq) {
        return;
      }
    }

    const serialized =
      evt.id && evt.action && evt.createdAt
        ? evt
        : serializeAuditEvent(
            await prisma.auditLog.findUnique({
              where: { id: evt.id },
              include: {
                user: { select: { id: true, firstName: true, lastName: true, email: true } },
                acknowledgement: true,
              },
            }),
            { includeTechnicalIp: true }
          );

    if (!serialized || !serialized.commitSeq) return;
    await emitAuthorizedEvent(serialized);
  };

  const drainIncomingQueue = async () => {
    if (connState.isDraining || connState.isClosed) return;
    connState.isDraining = true;

    try {
      while (connState.incomingQueue.length > 0 && !connState.isClosed && !res.writableEnded) {
        if (connState.incomingQueue.length > 1) {
          connState.incomingQueue.sort((a, b) => {
            const sa = BigInt(a.commitSeq);
            const sb = BigInt(b.commitSeq);
            return sa < sb ? -1 : sa > sb ? 1 : 0;
          });
        }

        const item = connState.incomingQueue.shift();
        if (item?.__reconcile) {
          await reconcileMissedFromPostgres();
        } else if (item) {
          await processSingleEventSequentially(item);
        }
      }
    } catch (err) {
      logger.warn(`[ControlCenter:SSE] Erreur traitement séquentiel (${workspaceId}): ${err.message}`);
      cleanup();
    } finally {
      connState.isDraining = false;
      if (connState.phase === "LIVE" && connState.incomingQueue.length > 0 && !connState.isClosed && !res.writableEnded) {
        void drainIncomingQueue();
      }
    }
  };

  const enqueueReconciliation = () => {
    if (connState.isClosed) return;
    if (connState.incomingQueue.length >= MAX_SSE_QUEUE_SIZE) return;
    connState.incomingQueue.push({ __reconcile: true, commitSeq: String(connState.highWatermarkSeq) });
    if (connState.phase === "LIVE" && !connState.isDraining) {
      void drainIncomingQueue();
    }
  };

  // Synchronous Redis listener (zero await inside)
  const onRedisMessage = (rawMessage) => {
    if (connState.isClosed) return;
    try {
      const parsed = JSON.parse(rawMessage);
      if (!parsed || parsed.workspaceId !== workspaceId || !parsed.commitSeq) return;

      if (connState.incomingQueue.length >= MAX_SSE_QUEUE_SIZE) {
        writeSseEvent("sync_required", {
          reason: "STREAM_BACKPRESSURE_OVERFLOW",
          fromSeq: String(connState.highWatermarkSeq),
          latestCursor: String(connState.highWatermarkSeq),
        });
        cleanup();
        return;
      }

      connState.incomingQueue.push(parsed);
      if (connState.phase === "LIVE" && !connState.isDraining) {
        void drainIncomingQueue();
      }
    } catch (err) {
      logger.warn(`[ControlCenter:SSE] Message Redis malformé: ${err.message}`);
    }
  };

  req.on("close", cleanup);
  res.on("error", cleanup);

  const scheduleReconciliationTimer = () => {
    if (connState.isClosed || res.writableEnded) return;
    if (reconcileTimer) clearInterval(reconcileTimer);
    const intervalMs = connState.redisDegraded
      ? DEGRADED_RECONCILIATION_INTERVAL_MS
      : RECONCILIATION_INTERVAL_MS;
    reconcileTimer = setInterval(async () => {
      if (connState.isClosed || res.writableEnded) return;
      try {
        const perm = await verifyLivePermission();
        if (!perm.allowed) {
          writeSseEvent("access_revoked", {
            reason: "PERMISSION_REVOKED_OR_SUSPENDED",
            timestamp: new Date().toISOString(),
          });
          cleanup();
          return;
        }
        enqueueReconciliation();
      } catch {}
    }, intervalMs);
  };

  try {
    // PHASE 1: Subscribe to Redis FIRST while in BUFFERING phase (non-blocking SQL degraded fallback if down)
    const subStatus = await subscribeControlCenterChannel(channel, onRedisMessage, { timeoutMs: 1200 });
    connState.redisDegraded = !subStatus.subscribed;

    unregisterReconnectHook = registerControlCenterReconnectHook(() => {
      if (connState.isClosed || res.writableEnded) return;
      const wasDegraded = connState.redisDegraded;
      connState.redisDegraded = false;
      if (wasDegraded) {
        scheduleReconciliationTimer();
        writeSseEvent("stream_status", {
          mode: "realtime_redis",
          redisAvailable: true,
          timestamp: new Date().toISOString(),
        });
      }
      enqueueReconciliation();
    });

    unregisterDisconnectHook = registerControlCenterDisconnectHook(() => {
      if (connState.isClosed || res.writableEnded) return;
      if (!connState.redisDegraded) {
        connState.redisDegraded = true;
        scheduleReconciliationTimer();
        writeSseEvent("stream_status", {
          mode: "degraded_sql",
          redisAvailable: false,
          timestamp: new Date().toISOString(),
        });
      }
    });

    // PHASE 2: Finalize pending commits & execute SQL replay (or read latest cursor)
    await relayWorkspaceAuditEvents(workspaceId, { skipPublish: true });

    const statsAgg = await prisma.auditLog.aggregate({
      where: { workspaceId, commitSeq: { not: null } },
      _min: { commitSeq: true },
      _max: { commitSeq: true },
    });

    const minAvailableSeq = statsAgg._min.commitSeq ? BigInt(statsAgg._min.commitSeq) : 0n;
    const maxAvailableSeq = statsAgg._max.commitSeq ? BigInt(statsAgg._max.commitSeq) : 0n;

    if (parsedLastSeq !== null) {
      // Retention-aware cursor check: detect if events after parsedLastSeq were purged
      if (minAvailableSeq > 0n && parsedLastSeq + 1n < minAvailableSeq) {
        writeSseEvent("sync_required", {
          reason: "CURSOR_EXPIRED_BY_RETENTION",
          fromSeq: String(parsedLastSeq),
          minAvailableCommitSeq: String(minAvailableSeq),
          latestCursor: String(maxAvailableSeq),
        });
        connState.highWatermarkSeq = maxAvailableSeq;
      } else {
        const ok = await reconcileMissedFromPostgres();
        if (!ok || connState.isClosed) return;
      }
    } else {
      connState.highWatermarkSeq = maxAvailableSeq;
    }

    writeSseEvent("connected", {
      connected: true,
      workspaceId,
      userId,
      role: connState.role,
      mode: connState.redisDegraded ? "degraded_sql" : "realtime_redis",
      redisAvailable: !connState.redisDegraded,
      cursor: String(connState.highWatermarkSeq),
      serverTime: new Date().toISOString(),
    });

    // PHASE 3: Iteratively drain buffered events until buffer is synchronously empty, then switch to LIVE
    while (connState.incomingQueue.length > 0 && !connState.isClosed && !res.writableEnded) {
      connState.incomingQueue.sort((a, b) => {
        const sa = BigInt(a.commitSeq);
        const sb = BigInt(b.commitSeq);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
      const bufferedItem = connState.incomingQueue.shift();
      if (bufferedItem?.__reconcile) {
        await reconcileMissedFromPostgres();
      } else if (bufferedItem) {
        await processSingleEventSequentially(bufferedItem);
      }
    }

    if (connState.isClosed || res.writableEnded) return;

    // Atomic synchronous flip to LIVE when buffer is empty in the current event-loop tick
    connState.phase = "LIVE";

    // Keepalive ping every 15s + periodic SQL reconciliation & live permission check
    heartbeatTimer = setInterval(() => {
      if (!connState.isClosed && !res.writableEnded) {
        res.write(`: ping\n\n`);
      }
    }, 15000);

    scheduleReconciliationTimer();
  } catch (err) {
    logger.warn(`[ControlCenter:SSE] Erreur d'initialisation flux (${workspaceId}): ${err.message}`);
    cleanup();
  }
}
