import { prisma } from "../lib/prisma.js";
import { cacheService } from "../cache/cacheService.js";
import { logger } from "../utils/logger.js";
import { parseDeviceLabel } from "./loginSecurityService.js";
import { relayWorkspaceAuditEvents } from "./auditRelayService.js";

export const DEFAULT_RETENTION_CONFIG = {
  operationalDays: 365,
  sensitiveDays: 730,
};

export const AUDIT_ACTIONS = {
  // AUTH & SECURITY
  WORKSPACE_SESSION_STARTED: "WORKSPACE_SESSION_STARTED",
  WORKSPACE_SESSION_ENDED: "WORKSPACE_SESSION_ENDED",
  AUTH_SESSION_EXPIRED: "AUTH_SESSION_EXPIRED",
  SECURITY_LOGIN_LOCKOUT: "SECURITY_LOGIN_LOCKOUT",
  SECURITY_UNRECOGNIZED_DEVICE: "SECURITY_UNRECOGNIZED_DEVICE",
  TEAM_PERMISSION_GRANTED: "TEAM_PERMISSION_GRANTED",
  TEAM_PERMISSION_REVOKED: "TEAM_PERMISSION_REVOKED",
  AUDIT_ALERT_ACKNOWLEDGED: "AUDIT_ALERT_ACKNOWLEDGED",

  // PRESENCE & AVAILABILITY
  PRESENCE_ONLINE: "PRESENCE_ONLINE",
  PRESENCE_AWAY: "PRESENCE_AWAY",
  PRESENCE_OFFLINE_EXPLICIT: "PRESENCE_OFFLINE_EXPLICIT",
  PRESENCE_OFFLINE_TIMEOUT: "PRESENCE_OFFLINE_TIMEOUT",
  AGENT_AVAILABILITY_CHANGED: "AGENT_AVAILABILITY_CHANGED",

  // CONVERSATIONS
  CONVERSATION_CREATED: "CONVERSATION_CREATED",
  CONVERSATION_ASSIGNED: "CONVERSATION_ASSIGNED",
  CONVERSATION_UNASSIGNED_QUEUE: "CONVERSATION_UNASSIGNED_QUEUE",
  CONVERSATION_REASSIGNED: "CONVERSATION_REASSIGNED",
  CONVERSATION_REPLY_SENT: "CONVERSATION_REPLY_SENT",
  CONVERSATION_INTERNAL_NOTE_ADDED: "CONVERSATION_INTERNAL_NOTE_ADDED",
  CONVERSATION_STATUS_CHANGED: "CONVERSATION_STATUS_CHANGED",
  CONVERSATION_SHARED: "CONVERSATION_SHARED",
  CONVERSATION_SHARE_REVOKED: "CONVERSATION_SHARE_REVOKED",
  CONVERSATION_SHARE_EXPIRED: "CONVERSATION_SHARE_EXPIRED",
  CONVERSATION_HELP_REQUESTED: "CONVERSATION_HELP_REQUESTED",

  // COPILOT IA (TRAÇABILITÉ OPÉRATIONNELLE SANS CONTENU SENSIBLE)
  COPILOT_ANALYSIS_COMPLETED: "COPILOT_ANALYSIS_COMPLETED",
  COPILOT_PROPOSAL_GENERATED: "COPILOT_PROPOSAL_GENERATED",
  COPILOT_PROPOSAL_EDITED: "COPILOT_PROPOSAL_EDITED",
  COPILOT_PROPOSAL_USED: "COPILOT_PROPOSAL_USED",
  COPILOT_HUMAN_HANDOFF: "COPILOT_HUMAN_HANDOFF",
  COPILOT_AUTO_REPLY_SENT: "COPILOT_AUTO_REPLY_SENT",
  COPILOT_AUTO_CLARIFICATION_SENT: "COPILOT_AUTO_CLARIFICATION_SENT",
  COPILOT_AUTO_ESCALATED_TO_HUMAN: "COPILOT_AUTO_ESCALATED_TO_HUMAN",
  COPILOT_AI_PAUSED_TOGGLED: "COPILOT_AI_PAUSED_TOGGLED",
  COPILOT_SECURITY_BLOCKED: "COPILOT_SECURITY_BLOCKED",

  // SUPERVISION IA & COORDINATION AGENTS
  AI_CONVERSATION_STARTED: "AI_CONVERSATION_STARTED",
  AI_CONVERSATION_COMPLETED: "AI_CONVERSATION_COMPLETED",
  AI_HANDOFF_PROPOSED: "AI_HANDOFF_PROPOSED",
  AI_HANDOFF_ACCEPTED: "AI_HANDOFF_ACCEPTED",
  AI_HANDOFF_DECLINED: "AI_HANDOFF_DECLINED",
  AI_HANDOFF_NO_CANDIDATE: "AI_HANDOFF_NO_CANDIDATE",
  AI_HANDOFF_ERROR: "AI_HANDOFF_ERROR",
  AI_HUMAN_TAKEOVER: "AI_HUMAN_TAKEOVER",

  // TICKETS
  TICKET_CREATED: "TICKET_CREATED",
  TICKET_ASSIGNED: "TICKET_ASSIGNED",
  TICKET_REASSIGNED: "TICKET_REASSIGNED",
  TICKET_STATUS_CHANGED: "TICKET_STATUS_CHANGED",
  TICKET_PRIORITY_CHANGED: "TICKET_PRIORITY_CHANGED",
  TICKET_NOTE_ADDED: "TICKET_NOTE_ADDED",
  TICKET_SHARED: "TICKET_SHARED",
  TICKET_SHARE_REVOKED: "TICKET_SHARE_REVOKED",
  TICKET_SHARE_EXPIRED: "TICKET_SHARE_EXPIRED",
  TICKET_CONVERSATION_LINKED: "TICKET_CONVERSATION_LINKED",
  TICKET_HANDLING_MODE_CHANGED: "TICKET_HANDLING_MODE_CHANGED",
  TICKET_AGENCY_SELECTED: "TICKET_AGENCY_SELECTED",
  TICKET_AGENCY_ARRIVED: "TICKET_AGENCY_ARRIVED",
  TICKET_CUSTOMER_REPLIED: "TICKET_CUSTOMER_REPLIED",
  TICKET_RESOLUTION_CONFIRMED: "TICKET_RESOLUTION_CONFIRMED",
  TICKET_REOPENED: "TICKET_REOPENED",
  TICKET_AUTO_CLOSED: "TICKET_AUTO_CLOSED",
  TICKET_CONFIG_UPDATED: "TICKET_CONFIG_UPDATED",

  // TEAM & SKILLS
  TEAM_INVITATION_CREATED: "TEAM_INVITATION_CREATED",
  TEAM_INVITATION_ACCEPTED: "TEAM_INVITATION_ACCEPTED",
  TEAM_INVITATION_REVOKED: "TEAM_INVITATION_REVOKED",
  MEMBER_SUSPENDED: "MEMBER_SUSPENDED",
  MEMBER_REACTIVATED: "MEMBER_REACTIVATED",
  MEMBER_COMMERCIAL_REACTIVATED: "MEMBER_COMMERCIAL_REACTIVATED",
  SKILL_CREATED: "SKILL_CREATED",
  SKILL_UPDATED: "SKILL_UPDATED",
  SKILL_ASSIGNED: "SKILL_ASSIGNED",
  SKILL_REMOVED: "SKILL_REMOVED",
  AGENT_CAPACITY_CHANGED: "AGENT_CAPACITY_CHANGED",
  AGENT_AUTO_ASSIGN_TOGGLED: "AGENT_AUTO_ASSIGN_TOGGLED",

  // SETTINGS & BILLING
  WORKSPACE_SETTINGS_UPDATED: "WORKSPACE_SETTINGS_UPDATED",
  ESTABLISHMENT_CREATED: "ESTABLISHMENT_CREATED",
  ESTABLISHMENT_UPDATED: "ESTABLISHMENT_UPDATED",
  ESTABLISHMENT_DELETED: "ESTABLISHMENT_DELETED",
  SUBSCRIPTION_UPGRADED: "SUBSCRIPTION_UPGRADED",
  AUDIT_RETENTION_UPDATED: "AUDIT_RETENTION_UPDATED",
};

const SENSITIVE_CATEGORIES = new Set(["SECURITY", "SETTINGS", "BILLING"]);
const SENSITIVE_ACTIONS = new Set([
  AUDIT_ACTIONS.WORKSPACE_SESSION_STARTED,
  AUDIT_ACTIONS.TEAM_INVITATION_CREATED,
  AUDIT_ACTIONS.TEAM_INVITATION_ACCEPTED,
  AUDIT_ACTIONS.TEAM_INVITATION_REVOKED,
  AUDIT_ACTIONS.MEMBER_SUSPENDED,
  AUDIT_ACTIONS.MEMBER_REACTIVATED,
  AUDIT_ACTIONS.MEMBER_COMMERCIAL_REACTIVATED,
  AUDIT_ACTIONS.TEAM_PERMISSION_GRANTED,
  AUDIT_ACTIONS.TEAM_PERMISSION_REVOKED,
  AUDIT_ACTIONS.AUDIT_ALERT_ACKNOWLEDGED,
  "INVITATION_EMAIL_DISPATCHED",
  "INVITATION_EMAIL_DISPATCHED_POST_ACCEPTANCE",
]);

const FORBIDDEN_AUDIT_KEYS = new Set([
  "content",
  "contentpreview",
  "message",
  "messages",
  "text",
  "body",
  "html",
  "note",
  "notes",
  "description",
  "attachment",
  "attachments",
  "password",
  "passwordhash",
  "token",
  "sessiontoken",
  "temptoken",
  "publictokenhash",
  "accesstoken",
  "refreshtoken",
  "secret",
  "apikey",
  "otp",
  "otphash",
  "credential",
  "rawpayload",
  "rawbody",
  "rawbodytext",
  "rawheaders",
  "p256dh",
  "auth",
  "signature",
  "financialproof",
]);

export function normalizeIpAddress(rawIp) {
  if (!rawIp || typeof rawIp !== "string") return null;
  const cleaned = rawIp.replace(/^::ffff:/, "").trim();
  return cleaned ? cleaned.slice(0, 64) : null;
}

export function formatDeviceLabel(userAgent) {
  if (!userAgent || typeof userAgent !== "string") return null;
  return parseDeviceLabel(userAgent).slice(0, 120);
}

/**
 * Recursive sanitizer blocking confidential message content, notes, secrets, tokens and base64 blobs.
 */
export function sanitizeAuditPayload(value, depth = 0) {
  if (value === undefined || value === null) return null;
  if (depth > 4) return null;

  if (typeof value === "string") {
    if (/^data:[^;]+;base64,/i.test(value)) {
      return "[REDACTED_BINARY]";
    }
    return value.length > 250 ? `${value.slice(0, 247)}...` : value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeAuditPayload(item, depth + 1));
  }

  if (typeof value === "object") {
    const cleanObj = {};
    for (const [k, v] of Object.entries(value)) {
      const lowerKey = k.toLowerCase();
      if (FORBIDDEN_AUDIT_KEYS.has(lowerKey)) {
        logger.warn(`[AuditPrivacy] Clé sensible "${k}" filtrée avant insertion AuditLog.`);
        continue;
      }
      if (v !== undefined) {
        cleanObj[k] = sanitizeAuditPayload(v, depth + 1);
      }
    }
    return cleanObj;
  }

  return null;
}

export function resolveRetentionClass({ category, action, retentionClass = null }) {
  if (retentionClass === "OPERATIONAL" || retentionClass === "SENSITIVE") {
    return retentionClass;
  }
  if (SENSITIVE_CATEGORIES.has(category) || SENSITIVE_ACTIONS.has(action)) {
    return "SENSITIVE";
  }
  return "OPERATIONAL";
}

export async function getWorkspaceRetentionConfig(workspaceId, { db = prisma } = {}) {
  if (!workspaceId) return { ...DEFAULT_RETENTION_CONFIG };

  const cacheKey = `workspace:${workspaceId}:audit_retention`;
  if (db === prisma) {
    const cached = await cacheService.get(cacheKey).catch(() => null);
    if (cached && typeof cached.operationalDays === "number" && typeof cached.sensitiveDays === "number") {
      return cached;
    }
  }

  const ws = db?.workspace?.findUnique
    ? await db.workspace
        .findUnique({
          where: { id: workspaceId },
          select: { auditRetentionConfig: true },
        })
        .catch(() => null)
    : null;

  const raw = ws?.auditRetentionConfig && typeof ws.auditRetentionConfig === "object"
    ? ws.auditRetentionConfig
    : {};

  const operationalDays = Math.min(
    3650,
    Math.max(30, Number(raw.operationalDays) || DEFAULT_RETENTION_CONFIG.operationalDays)
  );
  const sensitiveDays = Math.min(
    3650,
    Math.max(operationalDays, Number(raw.sensitiveDays) || DEFAULT_RETENTION_CONFIG.sensitiveDays)
  );

  const normalized = { operationalDays, sensitiveDays };
  if (db === prisma) {
    await cacheService.set(cacheKey, normalized, 300).catch(() => {});
  }
  return normalized;
}

export function computeAuditExpiresAt(retentionClass, config, now = new Date()) {
  const days =
    retentionClass === "SENSITIVE"
      ? config?.sensitiveDays || DEFAULT_RETENTION_CONFIG.sensitiveDays
      : config?.operationalDays || DEFAULT_RETENTION_CONFIG.operationalDays;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

/**
 * Record an operational or sensitive event in the unified AuditLog.
 * Supports running inside an active Prisma transaction `tx` or standalone `prisma`.
 * When `tx === prisma` (standalone), automatically triggers the durable relay post-commit.
 */
export async function recordWorkspaceActivity(
  txOrPrisma,
  {
    workspaceId,
    userId = null,
    actorType = "HUMAN",
    category = "SYSTEM",
    action,
    entityType,
    entityId,
    severity = "INFO",
    retentionClass = null,
    source = "WEB_APP",
    previousValue = null,
    newValue = null,
    details = null,
    ipAddress = null,
    userAgent = null,
    idempotencyKey = null,
    triggerRelay = true,
  }
) {
  const db = txOrPrisma || prisma;
  if (!workspaceId || !action || !entityType || !entityId) {
    return null;
  }

  const effectiveRetentionClass = resolveRetentionClass({ category, action, retentionClass });
  const retentionCfg = await getWorkspaceRetentionConfig(workspaceId, { db });
  const now = new Date();
  const expiresAt = computeAuditExpiresAt(effectiveRetentionClass, retentionCfg, now);

  const collectTechnicalContext =
    effectiveRetentionClass === "SENSITIVE" || category === "AUTH" || category === "SECURITY";

  const cleanPrevious = sanitizeAuditPayload(previousValue);
  const cleanNew = sanitizeAuditPayload(newValue);
  const cleanDetails = sanitizeAuditPayload(details);

  try {
    const created = await db.auditLog.create({
      data: {
        workspaceId,
        userId: userId || null,
        actorType,
        category,
        action,
        entityType,
        entityId: String(entityId),
        severity,
        retentionClass: effectiveRetentionClass,
        source,
        previousValue: cleanPrevious,
        newValue: cleanNew,
        details: cleanDetails,
        ipAddress: collectTechnicalContext ? normalizeIpAddress(ipAddress) : null,
        userAgent: collectTechnicalContext ? formatDeviceLabel(userAgent) : null,
        idempotencyKey: idempotencyKey ? String(idempotencyKey).slice(0, 180) : null,
        broadcastStatus: "PENDING",
        expiresAt,
        createdAt: now,
      },
    });

    if (triggerRelay && db === prisma) {
      void relayWorkspaceAuditEvents(workspaceId).catch((err) => {
        logger.warn(`[AuditActivity] Relais différé workspace ${workspaceId}: ${err.message}`);
      });
    }

    return created;
  } catch (err) {
    // P2002 on (workspaceId, idempotencyKey): idempotent deduplication
    if (err?.code === "P2002" && idempotencyKey) {
      return null;
    }
    throw err;
  }
}

/**
 * Helper to trigger the durable relay safely after a Prisma $transaction commits.
 */
export function triggerAuditRelayAsync(workspaceId) {
  if (!workspaceId) return;
  void relayWorkspaceAuditEvents(workspaceId).catch((err) => {
    logger.warn(`[AuditActivity] Relais post-tx différé (${workspaceId}): ${err.message}`);
  });
}

/**
 * Safe non-blocking activity logger for standalone hooks where a failure must not break main flow.
 */
export async function recordWorkspaceActivitySafe(txOrPrisma, payload) {
  try {
    return await recordWorkspaceActivity(txOrPrisma, payload);
  } catch (err) {
    logger.warn(`[AuditActivity] Échec journalisation ${payload?.action}: ${err.message}`);
    return null;
  }
}
