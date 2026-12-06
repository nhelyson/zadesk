import { Router } from "express";
import * as controlCenterController from "../controllers/controlCenterController.js";
import { requireWorkspacePermission, requireWorkspaceRole } from "../middleware/requireAuth.js";
import { PERMISSIONS, ROLES } from "../security/permissions.js";

const router = Router({ mergeParams: true });

// Tous les endpoints du Centre de contrôle exigent VIEW_TEAM_ACTIVITY (OWNER d'office, ADMIN/MANAGER sur délégation explicite du OWNER)
router.use(requireWorkspacePermission(PERMISSIONS.VIEW_TEAM_ACTIVITY));

router.get("/events", controlCenterController.getEvents);
router.get("/team-status", controlCenterController.getTeamStatus);
router.get("/alerts", controlCenterController.getAlerts);
router.post("/alerts/:auditLogId/acknowledge", controlCenterController.acknowledgeAlert);
router.post("/mark-seen", controlCenterController.markSeen);
router.get("/stream", controlCenterController.streamEvents);
router.get("/retention", controlCenterController.getRetention);
router.patch("/retention", requireWorkspaceRole([ROLES.OWNER]), controlCenterController.updateRetention);

export default router;
