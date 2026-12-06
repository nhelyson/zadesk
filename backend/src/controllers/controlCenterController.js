import { sendSuccess, sendError } from "../utils/response.js";
import * as controlCenterService from "../services/controlCenterService.js";
import { getWorkspaceRetentionConfig } from "../services/activityAuditService.js";
import { streamControlCenterEvents } from "../services/controlCenterStreamService.js";
import { markControlCenterEventsSeen } from "../services/notificationService.js";

function getReqCtx(req) {
  return {
    workspaceId: req.currentWorkspaceId || req.params.workspaceId,
    userId: req.user.id,
    userRole: req.currentMembership?.role || "AGENT",
    ipAddress: req.ip || req.socket?.remoteAddress || null,
    userAgent: req.headers["user-agent"] || null,
  };
}

export async function getEvents(req, res, next) {
  try {
    const { workspaceId, userRole } = getReqCtx(req);
    const result = await controlCenterService.queryControlCenterEvents(workspaceId, userRole, req.query);
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getTeamStatus(req, res, next) {
  try {
    const { workspaceId } = getReqCtx(req);
    const result = await controlCenterService.getControlCenterTeamStatus(workspaceId);
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getAlerts(req, res, next) {
  try {
    const { workspaceId, userRole } = getReqCtx(req);
    const result = await controlCenterService.getControlCenterAlerts(workspaceId, userRole, req.query);
    return sendSuccess(res, result);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function acknowledgeAlert(req, res, next) {
  try {
    const { workspaceId, userId, ipAddress, userAgent } = getReqCtx(req);
    const { auditLogId } = req.params;
    const { note } = req.body || {};
    const acknowledgement = await controlCenterService.acknowledgeControlCenterAlert({
      workspaceId,
      auditLogId,
      actingUserId: userId,
      note,
      ipAddress,
      userAgent,
    });
    return sendSuccess(res, { acknowledgement }, "Alerte acquittée.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function streamEvents(req, res, next) {
  try {
    await streamControlCenterEvents(req, res);
  } catch (error) {
    next(error);
  }
}

export async function getRetention(req, res, next) {
  try {
    const { workspaceId } = getReqCtx(req);
    const retention = await getWorkspaceRetentionConfig(workspaceId);
    return sendSuccess(res, { retention });
  } catch (error) {
    next(error);
  }
}

export async function updateRetention(req, res, next) {
  try {
    const { workspaceId, userId, ipAddress, userAgent } = getReqCtx(req);
    const { operationalDays, sensitiveDays } = req.body || {};
    const retention = await controlCenterService.updateWorkspaceRetentionPolicy({
      workspaceId,
      actingUserId: userId,
      operationalDays,
      sensitiveDays,
      ipAddress,
      userAgent,
    });
    return sendSuccess(res, { retention }, "Politique de rétention mise à jour.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function markSeen(req, res, next) {
  try {
    const { workspaceId, userId } = getReqCtx(req);
    const { upToCommitSeq } = req.body || {};
    const badge = await markControlCenterEventsSeen(
      workspaceId,
      userId,
      req.currentMembership,
      upToCommitSeq || null
    );
    return sendSuccess(res, { badge });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function listDelegations(req, res, next) {
  try {
    const { workspaceId } = getReqCtx(req);
    const members = await controlCenterService.listDelegatableMembers(workspaceId);
    return sendSuccess(res, { members });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function updateMemberDelegation(req, res, next) {
  try {
    const { workspaceId, userId, ipAddress, userAgent } = getReqCtx(req);
    const { targetUserId } = req.params;
    const { viewTeamActivity } = req.body || {};
    const member = await controlCenterService.updateMemberTeamActivityDelegation({
      workspaceId,
      actingUserId: userId,
      targetUserId,
      viewTeamActivity,
      ipAddress,
      userAgent,
    });
    return sendSuccess(res, { member }, "Délégation mise à jour avec succès.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}
