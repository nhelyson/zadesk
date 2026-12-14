import { Router } from "express";
import {
  listWorkspaces,
  createWorkspace,
  updateWorkspace,
  getWorkspace,
  getDashboard,
  getConversations,
  getTickets,
  getCustomers,
  getAgents,
  getAgencies,
  getAiConfig,
  updateAiConfig,
  getKnowledge,
  getAnalytics,
  getWidgetConfig,
  updateWidgetConfig,
  createInvitation,
  getInvitation,
  acceptInvitation,
  listInvitations,
  cancelInvitation,
  getSkills,
  createSkill,
  updateSkill,
  assignSkillToAgent,
  removeSkillFromAgent,
  updateAgentProfileStatus,
} from "../controllers/workspaceController.js";
import {
  getDraftController,
  saveDraftController,
  checkNameController,
} from "../controllers/onboardingController.js";
import {
  getWhatsApp,
  connectWhatsApp,
  disconnectWhatsApp,
} from "../controllers/whatsappController.js";
import {
  getEstablishments,
  getEstablishment,
  createEstablishment,
  updateEstablishment,
  deleteEstablishment,
} from "../controllers/establishmentController.js";
import { requireAuth, requireWorkspaceRole } from "../middleware/requireAuth.js";
import { checkNameRateLimiter, invitationRateLimiter } from "../middleware/rateLimiter.js";
import agentRoutes from "./agentRoutes.js";
import controlCenterRoutes from "./controlCenterRoutes.js";
import knowledgeRoutes from "./knowledgeRoutes.js";
import * as controlCenterController from "../controllers/controlCenterController.js";
import { queueManager } from "../queues/queueManager.js";

const router = Router();

// Public routes (No auth needed, protected against brute-force and enumeration)
router.get("/invitations/:token", invitationRateLimiter, getInvitation);
router.get("/check-name", checkNameRateLimiter, checkNameController);

// All following routes require a valid user session
router.use(requireAuth);

// 1. User Onboarding Draft
router.get("/onboarding/draft", getDraftController);
router.put("/onboarding/draft", saveDraftController);

// 2. Base Workspace Management (Global list and creation)
router.get("/", listWorkspaces);
router.post("/", createWorkspace);
router.post("/invitations/:token/accept", acceptInvitation);

// 3. Strict Multi-Tenant Boundary: All /:workspaceId routes REQUIRE verified membership
router.use("/:workspaceId", requireWorkspaceRole());

// Base workspace entity operations
router.get("/:workspaceId", getWorkspace);
router.patch("/:workspaceId", requireWorkspaceRole(["OWNER", "ADMIN"]), updateWorkspace);

// Operational Dashboard, Inboxes & Customer Records
router.get("/:workspaceId/dashboard", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), getDashboard);
router.get("/:workspaceId/conversations", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), getConversations);
router.get("/:workspaceId/tickets", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), getTickets);
router.get("/:workspaceId/customers", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), getCustomers);

// Dedicated Agent Space Router (Dashboard, Assigned/Shared Tickets, Conversations, Profile)
router.use("/:workspaceId/agent", agentRoutes);

// Control Center Router (Supervision temps réel, alertes, équipe, rétention — VIEW_TEAM_ACTIVITY)
router.use("/:workspaceId/control-center", controlCenterRoutes);

// Délégation des permissions Centre de contrôle (strictement réservé au OWNER)
router.get(
  "/:workspaceId/permissions/delegations",
  requireWorkspaceRole(["OWNER"]),
  controlCenterController.listDelegations
);
router.put(
  "/:workspaceId/members/:targetUserId/permissions",
  requireWorkspaceRole(["OWNER"]),
  controlCenterController.updateMemberDelegation
);
router.patch(
  "/:workspaceId/members/:targetUserId/permissions",
  requireWorkspaceRole(["OWNER"]),
  controlCenterController.updateMemberDelegation
);

// Team Invitations
router.get("/:workspaceId/invitations", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), listInvitations);
router.post("/:workspaceId/invitations", requireWorkspaceRole(["OWNER", "ADMIN"]), createInvitation);
router.delete("/:workspaceId/invitations/:invitationId", requireWorkspaceRole(["OWNER", "ADMIN"]), cancelInvitation);

// Agents & Skills Management
router.get("/:workspaceId/agents", getAgents);
router.patch("/:workspaceId/agents/:agentId/status", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), updateAgentProfileStatus);
router.post("/:workspaceId/agents/:agentId/skills", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), assignSkillToAgent);
router.delete("/:workspaceId/agents/:agentId/skills/:skillId", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), removeSkillFromAgent);

router.get("/:workspaceId/skills", getSkills);
router.post("/:workspaceId/skills", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), createSkill);
router.patch("/:workspaceId/skills/:skillId", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), updateSkill);

// Physical Establishments & SAV Branches
router.get("/:workspaceId/establishments", getEstablishments);
router.get("/:workspaceId/establishments/:establishmentId", getEstablishment);
router.post("/:workspaceId/establishments", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), createEstablishment);
router.patch("/:workspaceId/establishments/:establishmentId", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), updateEstablishment);
router.delete("/:workspaceId/establishments/:establishmentId", requireWorkspaceRole(["OWNER", "ADMIN"]), deleteEstablishment);

// Backward-compatible alias for legacy agency route
router.get("/:workspaceId/agencies", getEstablishments);
router.get("/:workspaceId/ai-config", getAiConfig);
router.put(
  "/:workspaceId/ai-config",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  updateAiConfig
);
router.patch(
  "/:workspaceId/ai-config",
  requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]),
  updateAiConfig
);
router.get("/:workspaceId/knowledge", getKnowledge);
router.use("/:workspaceId/knowledge", knowledgeRoutes);
router.get("/:workspaceId/analytics", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), getAnalytics);
router.get("/:workspaceId/widget-config", requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER"]), getWidgetConfig);
router.patch("/:workspaceId/widget-config", requireWorkspaceRole(["OWNER", "ADMIN"]), updateWidgetConfig);

// BullMQ Multi-tenant Queue Observability
router.get("/:workspaceId/queues/metrics", requireWorkspaceRole(["OWNER", "ADMIN"]), async (req, res, next) => {
  try {
    const metrics = await queueManager.getAllQueueMetrics();
    res.json({ success: true, queues: metrics });
  } catch (err) {
    next(err);
  }
});

// WhatsApp Business Channel Management
router.get("/:workspaceId/whatsapp", getWhatsApp);
router.post(
  "/:workspaceId/whatsapp/connect",
  requireWorkspaceRole(["OWNER", "ADMIN"]),
  connectWhatsApp
);
router.post(
  "/:workspaceId/whatsapp/disconnect",
  requireWorkspaceRole(["OWNER", "ADMIN"]),
  disconnectWhatsApp
);

export default router;
