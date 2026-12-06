import crypto from "crypto";
import { prisma } from "../lib/prisma.js";
import { SESSION_DURATION_MS, COOKIE_NAME } from "../config/constants.js";
import { env } from "../config/env.js";
import {
  consumeSessionActiveWorkspaces,
  recordSessionWorkspaceAccess,
  hashSessionToken,
} from "./presenceService.js";
import {
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
  AUDIT_ACTIONS,
} from "./activityAuditService.js";
import { cacheService } from "../cache/cacheService.js";

/**
 * Generate a cryptographically secure session token
 */
export function generateSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Create a new session in database
 * @param {string} userId
 * @param {string|null} [authMethod=null] - PASSWORD | OTP | GOOGLE
 * @returns {Promise<{ sessionToken: string, expiresAt: Date }>}
 */
export async function createSession(userId, authMethod = null) {
  const sessionToken = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  await prisma.session.create({
    data: {
      userId,
      sessionToken,
      authMethod: authMethod || null,
      expiresAt,
    },
  });

  return { sessionToken, expiresAt };
}

/**
 * Record WORKSPACE_SESSION_STARTED once per (sessionToken, workspaceId) when user actually enters a workspace.
 * Also propagates any SECURITY_UNRECOGNIZED_DEVICE flag set during login into the active workspace.
 */
export async function ensureWorkspaceSessionStartedAudit({
  workspaceId,
  userId,
  sessionToken,
  ipAddress = null,
  userAgent = null,
}) {
  if (!workspaceId || !userId || !sessionToken) return;
  const sessionHash = hashSessionToken(sessionToken);

  await recordSessionWorkspaceAccess(sessionToken, workspaceId);

  const alreadyRecordedKey = `audit:ws_sess_started:${sessionHash}:${workspaceId}`;
  const cached = await cacheService.get(alreadyRecordedKey).catch(() => null);
  if (cached) return;

  const session = await prisma.session
    .findUnique({
      where: { sessionToken },
      select: { id: true, authMethod: true },
    })
    .catch(() => null);

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId,
    actorType: "HUMAN",
    category: "AUTH",
    action: AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED,
    entityType: "SESSION",
    entityId: session?.id || sessionHash,
    severity: "INFO",
    retentionClass: "SENSITIVE",
    source: "WEB_APP",
    details: {
      authMethod: session?.authMethod || "SESSION",
      sessionHashPrefix: sessionHash.slice(0, 12),
    },
    ipAddress,
    userAgent,
    idempotencyKey: `ws-sess-start:${sessionHash}:${workspaceId}`,
  });

  const unrecKey = `auth:unrecognized_pending:${userId}`;
  const unrecFlag = await cacheService.get(unrecKey).catch(() => null);
  if (unrecFlag) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId,
      actorType: "SYSTEM",
      category: "SECURITY",
      action: AUDIT_ACTIONS.SECURITY_UNRECOGNIZED_DEVICE,
      entityType: "SESSION",
      entityId: session?.id || sessionHash,
      severity: "WARNING",
      retentionClass: "SENSITIVE",
      source: "LOGIN_SECURITY",
      details: {
        isFirstLogin: Boolean(unrecFlag.isFirstLogin),
        deviceLabel: unrecFlag.deviceLabel || null,
      },
      ipAddress: unrecFlag.ipAddress || ipAddress,
      userAgent,
      idempotencyKey: `unrec-dev:${sessionHash}:${workspaceId}`,
    });
    await cacheService.del(unrecKey).catch(() => {});
  }

  await cacheService.set(alreadyRecordedKey, true, 7 * 24 * 3600).catch(() => {});
}

/**
 * Validate a session token and return user if active
 * @param {string} sessionToken
 * @returns {Promise<Object|null>}
 */
export async function validateSession(sessionToken) {
  if (!sessionToken) return null;

  const session = await prisma.session.findUnique({
    where: { sessionToken },
    include: {
      user: {
        include: {
          memberships: {
            include: {
              workspace: true,
            },
          },
        },
      },
    },
  });

  if (!session) return null;

  // Check if session has expired
  if (session.expiresAt.getTime() < Date.now()) {
    await expireAndAuditSession(session).catch(() => {
      prisma.session.deleteMany({ where: { id: session.id } }).catch(() => {});
    });
    return null;
  }

  return session.user;
}

/**
 * Delete an expired session and log AUTH_SESSION_EXPIRED strictly on workspaces
 * where this session had actually been active.
 */
export async function expireAndAuditSession(session) {
  if (!session?.id) return { deleted: false };
  const activeWsIds = await consumeSessionActiveWorkspaces(session.sessionToken);

  const deleted = await prisma.$transaction(async (tx) => {
    const delRes = await tx.session.deleteMany({ where: { id: session.id } });
    if (delRes.count === 0) return [];

    if (activeWsIds.length > 0 && session.userId) {
      const memberships = await tx.membership.findMany({
        where: {
          userId: session.userId,
          workspaceId: { in: activeWsIds },
          status: "ACTIVE",
        },
        select: { workspaceId: true },
      });

      for (const m of memberships) {
        await recordWorkspaceActivitySafe(tx, {
          workspaceId: m.workspaceId,
          userId: session.userId,
          actorType: "SYSTEM",
          category: "AUTH",
          action: AUDIT_ACTIONS.AUTH_SESSION_EXPIRED,
          entityType: "SESSION",
          entityId: session.id,
          severity: "INFO",
          retentionClass: "OPERATIONAL",
          source: "SESSION_EXPIRATION",
          details: { expiredAt: session.expiresAt?.toISOString?.() || null },
          idempotencyKey: `sess-exp:${session.id}:${m.workspaceId}`,
          triggerRelay: false,
        });
      }
      return memberships.map((m) => m.workspaceId);
    }
    return [];
  });

  for (const wsId of deleted) {
    triggerAuditRelayAsync(wsId);
  }
  return { deleted: true, auditedWorkspaces: deleted };
}

/**
 * Revoke/delete a session by token
 * @param {string} sessionToken 
 */
export async function revokeSession(sessionToken) {
  if (!sessionToken) return;

  try {
    await prisma.session.deleteMany({
      where: { sessionToken },
    });
  } catch (err) {
    // Ignore error if session was already deleted
  }
}

/**
 * Determine if cookie should have secure flag
 */
function isSecureCookie() {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  // If running over plain HTTP (local, docker, or staging IP), do not set secure flag so browser accepts cookie
  if (env.FRONTEND_URL.startsWith("http://")) {
    return false;
  }
  return env.IS_PROD;
}

/**
 * Set session cookie on Express response
 */
export function setSessionCookie(res, sessionToken, expiresAt) {
  const secure = isSecureCookie();
  res.cookie(COOKIE_NAME, sessionToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    expires: expiresAt || new Date(Date.now() + SESSION_DURATION_MS),
    path: "/",
  });
}

/**
 * Clear session cookie on Express response
 */
export function clearSessionCookie(res) {
  const secure = isSecureCookie();
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
  });
}
