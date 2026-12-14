import { Router } from "express";
import * as agentController from "../controllers/agentController.js";
import { requireAuth, requireWorkspaceRole } from "../middleware/requireAuth.js";

const router = Router({ mergeParams: true });

// Require authentication and active workspace membership
router.use(requireAuth);
router.use(requireWorkspaceRole(["OWNER", "ADMIN", "MANAGER", "AGENT"]));

// 1. Dashboard
router.get("/dashboard", agentController.getDashboard);

// 2. Tickets
router.get("/tickets", agentController.getMyTickets);
router.get("/tickets/assigned", agentController.getMyTickets);
router.get("/tickets/shared", agentController.getSharedTickets);
router.get("/tickets/history", agentController.getTicketHistory);
router.get("/tickets/:ticketId", agentController.getTicket);
router.post("/tickets", agentController.createTicket);
router.patch("/tickets/:ticketId", agentController.updateTicket);
router.post("/tickets/:ticketId/resend-email", agentController.resendTicketEmail);
router.post("/tickets/:ticketId/share", agentController.shareTicket);
router.delete("/tickets/:ticketId/shares/:agentId", agentController.revokeTicketShare);
router.post("/tickets/:ticketId/attach-message", agentController.attachMessageToTicket);
router.post("/tickets/:ticketId/reassign", agentController.reassignTicket);

// 2b. Agency Reception Desk (authenticated workspace members, strict workspace isolation)
router.get("/reception/lookup", agentController.lookupReceptionTicket);
router.get("/reception/visits", agentController.listReceptionVisits);
router.post("/reception/:ticketId/check-in", agentController.checkInReceptionTicket);

// 2c. Workspace Ticket Lifecycle Configuration (auto-close delay & agency selection)
router.get("/ticket-config", agentController.getWorkspaceTicketConfig);
router.patch("/ticket-config", agentController.updateWorkspaceTicketConfig);

// 3. Conversations (Centralized assignment, sharing, reassignment, assistance & ticket link)
router.get("/conversations", agentController.getConversations);
router.post("/conversations", agentController.createConversation);
router.post("/conversations/rebalance", agentController.rebalanceConversations);
router.get("/conversations/:conversationId", agentController.getConversation);
router.patch("/conversations/:conversationId/status", agentController.updateConversationStatus);
router.patch("/conversations/:conversationId/ai-pause", agentController.toggleConversationAiPause);
router.post("/conversations/:conversationId/takeover", agentController.takeOverConversation);
router.post("/conversations/:conversationId/handoff/propose", agentController.proposeConversationHandoff);
router.post("/conversations/:conversationId/handoff/accept", agentController.acceptConversationHandoff);
router.post("/conversations/:conversationId/handoff/decline", agentController.declineConversationHandoff);
router.post("/conversations/:conversationId/ticket", agentController.linkConversationTicket);
router.post("/conversations/:conversationId/reassign", agentController.reassignConversation);
router.get("/conversations/:conversationId/assignments", agentController.getConversationAssignments);
router.get("/conversations/:conversationId/shares", agentController.listConversationShares);
router.post("/conversations/:conversationId/share", agentController.shareConversation);
router.delete("/conversations/:conversationId/share/:agentId", agentController.revokeConversationShare);
router.post("/conversations/:conversationId/assistance", agentController.requestConversationAssistance);
router.get("/conversations/:conversationId/attachments/:fileName", agentController.getConversationAttachment);
router.get("/conversations/:conversationId/attachment-analyses", agentController.getConversationAttachmentAnalyses);
router.post("/conversations/:conversationId/attachments/:fileName/analyze", agentController.triggerConversationAttachmentAnalysis);
router.get("/conversations/:conversationId/copilot", agentController.getConversationCopilotState);
router.post("/conversations/:conversationId/copilot/analyze", agentController.triggerConversationCopilotAnalysis);
router.post("/conversations/:conversationId/copilot/:insightId/reformulate", agentController.reformulateConversationCopilotProposal);
router.post("/conversations/:conversationId/copilot/:insightId/track", agentController.trackConversationCopilotProposal);
router.post("/conversations/:conversationId/messages", agentController.sendConversationMessage);
router.post("/conversations/:conversationId/typing", agentController.postConversationTyping);
router.post("/conversations/:conversationId/read", agentController.markConversationRead);
router.post("/conversations/:conversationId/unread", agentController.markConversationUnread);
router.post("/conversations/:conversationId/customer-messages", agentController.receiveCustomerMessage);

// 4. Real-time Pulse Constellation Stream (SSE) & Global Notifications / Badges
router.get("/pulse/stream", agentController.streamPulse);
router.get("/badges", agentController.getWorkspaceBadges);
router.get("/notifications", agentController.getNotifications);
router.post("/notifications/read-all", agentController.markAllNotificationsRead);
router.post("/notifications/:notificationId/read", agentController.markNotificationRead);

// 4b. Background Web Push Subscriptions for Agents
router.get("/push/vapid-key", agentController.getPushVapidKey);
router.get("/push/status", agentController.getPushStatus);
router.post("/push/subscribe", agentController.subscribePush);
router.delete("/push/subscribe", agentController.unsubscribePush);

// 5. Profile & Team
router.get("/profile", agentController.getProfile);
router.patch("/profile", agentController.updateProfile);
router.get("/team", agentController.listTeamMembers);

// 6. Real-Time Automatic Advisor Presence (Heartbeat & Leave)
router.get("/presence", agentController.getMyPresence);
router.post("/presence/heartbeat", agentController.heartbeatPresence);
router.post("/presence/leave", agentController.leavePresenceController);

export default router;
