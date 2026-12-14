import { Router } from "express";
import {
  listPublicCompanies,
  listPopularCompanies,
  listPublicCategories,
  getCompanyProfile,
  getPublicWidgetConfig,
  sendPublicChatMessage,
  getPublicChatMessages,
  getPublicChatAttachment,
  postPublicChatTyping,
  streamPublicChat,
  getPublicPushVapidKey,
  subscribePublicPush,
  unsubscribePublicPush,
  savePublicNotificationEmail,
} from "../controllers/publicCompanyController.js";
import {
  getPublicTicket,
  replyPublicTicket,
  selectAgencyPublicTicket,
  confirmResolutionPublicTicket,
  contestResolutionPublicTicket,
  getPublicTicketAttachment,
  ratePublicTicketSatisfaction,
  updateContactEmailPublicTicket,
  getPublicTicketQrPng,
} from "../controllers/publicTicketController.js";
import { publicDirectoryRateLimiter, publicTypingRateLimiter } from "../middleware/rateLimiter.js";

const router = Router();

// Ephemeral real-time endpoints mounted BEFORE the global public directory limiter
router.get("/companies/:slug/chat/:conversationId/stream", streamPublicChat);
router.post("/companies/:slug/chat/:conversationId/typing", publicTypingRateLimiter, postPublicChatTyping);

// Apply distributed public directory rate limiter to prevent scraping and cache exhaustion
router.use(publicDirectoryRateLimiter);

// Public routes - NO auth required
router.get("/companies/popular", listPopularCompanies);
router.get("/companies/categories", listPublicCategories);
router.get("/companies", listPublicCompanies);
router.get("/companies/:slug", getCompanyProfile);
router.get("/companies/:slug/widget-config", getPublicWidgetConfig);

// Real-time Public Customer SAV Chat endpoints
router.post("/companies/:slug/chat", sendPublicChatMessage);
router.get("/companies/:slug/chat/:conversationId", getPublicChatMessages);
router.get("/companies/:slug/chat/:conversationId/attachments/:fileName", getPublicChatAttachment);

// Offline / Background Web Push & Email Notifications for Public Portal Customers
router.get("/push/vapid-key", getPublicPushVapidKey);
router.post("/companies/:slug/chat/:conversationId/push-subscribe", subscribePublicPush);
router.delete("/companies/:slug/chat/:conversationId/push-subscribe", unsubscribePublicPush);
router.post("/companies/:slug/chat/:conversationId/notify-email", savePublicNotificationEmail);

// Passwordless Token-Gated Customer Ticket Tracking Space (Section 5 & 7)
router.get("/tickets/:reference", getPublicTicket);
router.post("/tickets/:reference/reply", replyPublicTicket);
router.patch("/tickets/:reference/agency", selectAgencyPublicTicket);
router.post("/tickets/:reference/confirm-resolution", confirmResolutionPublicTicket);
router.post("/tickets/:reference/contest-resolution", contestResolutionPublicTicket);
router.post("/tickets/:reference/satisfaction", ratePublicTicketSatisfaction);
router.patch("/tickets/:reference/contact-email", updateContactEmailPublicTicket);
router.get("/tickets/:reference/qr.png", getPublicTicketQrPng);
router.get("/tickets/:reference/attachments/:fileName", getPublicTicketAttachment);

export default router;
