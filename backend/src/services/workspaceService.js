import crypto from "crypto";
import { prisma } from "../lib/prisma.js";
import { ROLES } from "../config/constants.js";
import { getDefaultAutoAssignmentForRole, hasWorkspacePermission, PERMISSIONS } from "../security/permissions.js";
import {
  recordWorkspaceActivitySafe,
  triggerAuditRelayAsync,
  AUDIT_ACTIONS,
} from "./activityAuditService.js";
import { cacheService } from "../cache/cacheService.js";
import { invalidateCompanyBusinessContext } from "./companyContextService.js";
import { invalidateWorkspaceAiCache } from "../rag/copilot/copilotResponseCache.js";
import { normalizeCompanyName, normalizeCountryName } from "../utils/validation.js";
import { dispatchInvitationEmailJob, NOTIFICATION_JOB_TYPES } from "../jobs/notificationJobs.js";
import { createOutboxEvent, dispatchOutboxEvents } from "../outbox/outboxDispatcher.js";
import { QUEUE_NAMES } from "../queues/queueManager.js";
import { logger } from "../utils/logger.js";
import { listEstablishments } from "./establishmentService.js";
import {
  getWorkspacePresenceMap,
  clearUserPresence,
  normalizeAvailability,
  PRESENCE_STATES,
} from "./presenceService.js";
import {
  getWorkspaceActivePlan,
  OFFICIAL_PLANS,
  prepareLegacyWorkspaceDecouverteSubscription,
  createUpgradeIntent,
} from "./commercialService.js";

/**
 * Generate a clean URL slug from name
 */
export function generateSlug(name) {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 50);
}

/**
 * List all workspaces for a given user with role
 */
export async function listUserWorkspaces(userId) {
  const cacheKey = `user:${userId}:workspaces`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      let memberships = await prisma.membership.findMany({
        where: { userId },
        include: {
          workspace: true,
        },
        orderBy: {
          createdAt: "desc",
        },
      });

      // Return user workspaces with roles and effective delegated permissions
      return memberships.map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        slug: m.workspace.slug,
        role: m.role,
        delegatedPermissions: Array.isArray(m.delegatedPermissions) ? m.delegatedPermissions : [],
        effectivePermissions: {
          canViewTeamActivity: hasWorkspacePermission(m, PERMISSIONS.VIEW_TEAM_ACTIVITY),
          canDelegateTeamActivity: m.role === ROLES.OWNER && m.status === "ACTIVE",
        },
        createdAt: m.workspace.createdAt,
      }));
    },
    60 // 1 minute TTL
  );
}

/**
 * Create a new workspace and assign user as OWNER
 */
export async function createWorkspaceForUser(userId, data = {}) {
  const {
    name,
    slug,
    hasExistingSav,
    category,
    description,
    logoUrl,
    coverUrl,
    website,
    supportPhone,
    supportEmail,
    supportWhatsApp,
    address,
    city,
    country,
    openingHours,
    supportCategories,
    initialAgents,
  } = data;

  const baseName = (name || "Mon Entreprise SAV").trim();
  const normalizedName = normalizeCompanyName(baseName);
  const finalCountry = normalizeCountryName(country);

  // Requirement: Ensure user does not already own an active workspace
  const existingOwnership = await prisma.membership.findFirst({
    where: {
      userId,
      role: ROLES.OWNER,
    },
    include: {
      workspace: true,
    },
  });

  if (existingOwnership) {
    const error = new Error(
      `Vous possédez déjà un espace actif (« ${existingOwnership.workspace.name} »). La création d'un second espace n'est pas autorisée.`
    );
    error.statusCode = 403;
    error.code = "WORKSPACE_ALREADY_EXISTS";
    throw error;
  }

  // Strict Uniqueness Check on (normalizedName, country)
  const nameCollision = await prisma.workspace.findFirst({
    where: {
      normalizedName,
      country: {
        equals: finalCountry,
        mode: "insensitive",
      },
    },
  });

  if (nameCollision) {
    const error = new Error(
      `Une entreprise nommée « ${nameCollision.name} » est déjà enregistrée pour ce pays (${finalCountry}). Veuillez choisir un nom distinct.`
    );
    error.statusCode = 409;
    error.code = "NAME_ALREADY_TAKEN";
    throw error;
  }

  let finalSlug = slug ? generateSlug(slug) : generateSlug(baseName);
  if (!finalSlug || finalSlug.trim().length === 0) {
    finalSlug = `sav-${Date.now().toString(36)}`;
  }

  // Check slug collision
  let existing = await prisma.workspace.findUnique({ where: { slug: finalSlug } });
  let count = 1;
  const originalSlug = finalSlug;
  while (existing) {
    finalSlug = `${originalSlug}-${count++}`;
    existing = await prisma.workspace.findUnique({ where: { slug: finalSlug } });
  }

  const result = await prisma.$transaction(async (tx) => {
    // 1. Lock the user row to serialize concurrent workspace creation for this user
    await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`;

    // 2. Re-verify existing ownership inside transaction
    const doubleCheck = await tx.membership.findFirst({
      where: {
        userId,
        role: ROLES.OWNER,
      },
    });

    if (doubleCheck) {
      const error = new Error(
        "Vous possédez déjà un espace actif. La création simultanée d'un second espace n'est pas autorisée."
      );
      error.statusCode = 403;
      error.code = "WORKSPACE_ALREADY_EXISTS";
      throw error;
    }

    const workspace = await tx.workspace.create({
      data: {
        name: baseName,
        normalizedName,
        slug: finalSlug,
        hasExistingSav: Boolean(hasExistingSav),
        category: category || "Commerce et boutique",
        description: description || null,
        logoUrl: logoUrl || null,
        coverUrl: coverUrl || null,
        website: website || null,
        supportPhone: supportPhone || null,
        supportEmail: supportEmail || null,
        supportWhatsApp: supportWhatsApp || null,
        address: address || null,
        city: city || "Brazzaville",
        country: finalCountry,
        openingHours: openingHours || null,
        supportCategories: supportCategories
          ? (typeof supportCategories === "string" ? JSON.parse(supportCategories) : supportCategories)
          : ["Information", "Commande", "Réclamation", "Autre demande"],
        verified: true,
        isPublic: true,
      },
    });

    const membership = await tx.membership.create({
      data: {
        userId,
        workspaceId: workspace.id,
        role: ROLES.OWNER,
      },
    });

    // Create default AgentProfile for the creator (OWNER starts opted-out from auto-assignment)
    await tx.agentProfile.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: workspace.id,
          userId,
        },
      },
      update: {},
      create: {
        userId,
        workspaceId: workspace.id,
        availability: "AVAILABLE",
        maxCapacity: 10,
        autoAssignmentEnabled: getDefaultAutoAssignmentForRole(ROLES.OWNER),
        title: "Propriétaire",
      },
    });

    // Extract any selected commercial plan from creation payload or draft
    const existingDraft = await tx.onboardingDraft.findUnique({
      where: { userId },
    });
    const draftPlan = (data.selectedPlan || existingDraft?.data?.selectedPlan || "DECOUVERTE").toString().toUpperCase();

    // Invite initial agents if supplied (enforcing commercial limits at creation)
    if (Array.isArray(initialAgents) && initialAgents.length > 0) {
      const maxExtraAllowed = draftPlan === "STARTER" ? 1 : draftPlan === "PRO" ? 4 : draftPlan === "ENTREPRISE" ? 998 : 0;
      if (initialAgents.length > maxExtraAllowed) {
        const err = new Error(
          `La formule ${draftPlan || "DECOUVERTE"} ne permet pas d'inviter ${initialAgents.length} collaborateur(s) initialement (limite : ${maxExtraAllowed} invitation(s)).`
        );
        err.status = 403;
        err.code = "PLAN_LIMIT_EXCEEDED";
        throw err;
      }

      for (const agent of initialAgents) {
        if (agent.email && agent.email.trim()) {
          const invToken = crypto.randomBytes(32).toString("hex");
          const invExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          await tx.workspaceInvitation.create({
            data: {
              workspaceId: workspace.id,
              invitedById: userId,
              email: agent.email.toLowerCase().trim(),
              role: (agent.role || ROLES.AGENT).toUpperCase(),
              token: invToken,
              expiresAt: invExpires,
            },
          });
        }
      }
    }

    // 1. Initialiser systématiquement la souscription canonique DECOUVERTE active par défaut
    try {
      await prepareLegacyWorkspaceDecouverteSubscription(workspace.id, { tx });
    } catch (subErr) {
      logger.warn(`[WorkspaceService] Notice initialisation souscription DECOUVERTE: ${subErr.message}`);
    }

    // 2. Traitement du forfait commercial sélectionné
    if (draftPlan && draftPlan !== "DECOUVERTE") {
      const priceXaf = OFFICIAL_PLANS[draftPlan]?.priceXaf || 0;
      
      // Enregistrement formel de l'intention d'upgrade dans PostgreSQL (SubscriptionIntent & PaymentAttempt)
      try {
        await createUpgradeIntent(userId, {
          workspaceId: workspace.id,
          targetPlanId: draftPlan,
          tx,
        });
      } catch (intentErr) {
        logger.warn(`[WorkspaceService] Notice enregistrement SubscriptionIntent pour ${draftPlan}: ${intentErr.message}`);
      }

      // Persistance de l'état d'onboarding (Étape 5 = Récapitulatif commercial & SasPay)
      const currentDraftData = (existingDraft?.data && typeof existingDraft.data === "object")
        ? existingDraft.data
        : {};

      await tx.onboardingDraft.upsert({
        where: { userId },
        update: {
          step: 5,
          data: {
            ...currentDraftData,
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            workspaceSlug: workspace.slug,
            selectedPlan: draftPlan,
            status: "WORKSPACE_CREATED",
            commercialIntent: {
              planId: draftPlan,
              workspaceId: workspace.id,
              workspaceName: workspace.name,
              priceXaf,
              currency: "XAF",
              status: "PENDING",
              createdAt: new Date().toISOString(),
            },
          },
        },
        create: {
          userId,
          step: 5,
          data: {
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            workspaceSlug: workspace.slug,
            selectedPlan: draftPlan,
            status: "WORKSPACE_CREATED",
            commercialIntent: {
              planId: draftPlan,
              workspaceId: workspace.id,
              workspaceName: workspace.name,
              priceXaf,
              currency: "XAF",
              status: "PENDING",
              createdAt: new Date().toISOString(),
            },
          },
        },
      });
    } else {
      // Forfait Découverte : onboarding terminé avec succès, nettoyage du brouillon temporaire
      await tx.onboardingDraft.deleteMany({
        where: { userId },
      });
    }

    return { workspace, membership };
  });

  // Invalidate user workspaces cache & public directory cache
  await cacheService.del(`user:${userId}:workspaces`);
  await cacheService.delByPrefix("public:companies:*");
  await cacheService.del("public:companies:categories");
  await cacheService.del("public:companies:popular");

  return result;
}

/**
 * Update an existing workspace
 */
export async function updateWorkspace(workspaceId, userId, updateData, auditContext = {}) {
  // Check authorization (OWNER or ADMIN)
  const membership = await prisma.membership.findFirst({
    where: {
      userId,
      workspaceId,
      role: { in: [ROLES.OWNER, ROLES.ADMIN] },
    },
  });

  if (!membership) {
    throw new Error("Vous n'avez pas les droits nécessaires pour modifier cet espace de travail.");
  }

  const {
    name,
    category,
    description,
    logoUrl,
    coverUrl,
    website,
    supportPhone,
    supportEmail,
    supportWhatsApp,
    address,
    city,
    country,
    openingHours,
    supportCategories,
    isPublic,
    brandColor,
    brandPalette,
    cannedResponses,
    businessHours,
  } = updateData;

  const dataToUpdate = {};
  if (name !== undefined) {
    dataToUpdate.name = name.trim();
    dataToUpdate.normalizedName = name.trim().toLowerCase();
  }
  if (category !== undefined) dataToUpdate.category = category;
  if (description !== undefined) dataToUpdate.description = description;
  if (logoUrl !== undefined) dataToUpdate.logoUrl = logoUrl;
  if (coverUrl !== undefined) dataToUpdate.coverUrl = coverUrl;
  if (website !== undefined) dataToUpdate.website = website;
  if (supportPhone !== undefined) dataToUpdate.supportPhone = supportPhone;
  if (supportEmail !== undefined) dataToUpdate.supportEmail = supportEmail;
  if (supportWhatsApp !== undefined) dataToUpdate.supportWhatsApp = supportWhatsApp;
  if (address !== undefined) dataToUpdate.address = address;
  if (city !== undefined) dataToUpdate.city = city;
  if (country !== undefined) dataToUpdate.country = country;
  if (openingHours !== undefined) dataToUpdate.openingHours = openingHours;
  if (isPublic !== undefined) dataToUpdate.isPublic = isPublic;
  if (brandColor !== undefined) dataToUpdate.brandColor = brandColor;
  if (brandPalette !== undefined) dataToUpdate.brandPalette = brandPalette;
  if (cannedResponses !== undefined) dataToUpdate.cannedResponses = cannedResponses;
  if (businessHours !== undefined) dataToUpdate.businessHours = businessHours;
  if (supportCategories !== undefined) {
    dataToUpdate.supportCategories = typeof supportCategories === "string"
      ? JSON.parse(supportCategories)
      : supportCategories;
  }

  // Get current workspace fields before update to compute non-binary diff & invalidate caches
  const existing = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      slug: true,
      name: true,
      category: true,
      website: true,
      supportPhone: true,
      supportEmail: true,
      supportWhatsApp: true,
      address: true,
      city: true,
      country: true,
      openingHours: true,
      isPublic: true,
      brandColor: true,
    },
  });

  const updated = await prisma.workspace.update({
    where: { id: workspaceId },
    data: dataToUpdate,
  });

  if (existing) {
    const prevDiff = {};
    const nextDiff = {};
    const trackedFields = [
      "name",
      "slug",
      "category",
      "website",
      "supportPhone",
      "supportEmail",
      "supportWhatsApp",
      "address",
      "city",
      "country",
      "openingHours",
      "isPublic",
      "brandColor",
    ];
    for (const f of trackedFields) {
      if (dataToUpdate[f] !== undefined && existing[f] !== updated[f]) {
        prevDiff[f] = existing[f];
        nextDiff[f] = updated[f];
      }
    }
    const updatedKeys = Object.keys(dataToUpdate).filter((k) => k !== "normalizedName");
    if (Object.keys(nextDiff).length > 0 || updatedKeys.length > 0) {
      await recordWorkspaceActivitySafe(prisma, {
        workspaceId,
        userId,
        actorType: "HUMAN",
        category: "SETTINGS",
        action: AUDIT_ACTIONS.WORKSPACE_SETTINGS_UPDATED,
        entityType: "WORKSPACE",
        entityId: workspaceId,
        severity: "WARNING",
        retentionClass: "SENSITIVE",
        source: "WEB_APP",
        previousValue: Object.keys(prevDiff).length > 0 ? prevDiff : null,
        newValue: Object.keys(nextDiff).length > 0 ? nextDiff : null,
        details: {
          updatedFields: updatedKeys,
          logoUpdated: logoUrl !== undefined,
          coverUpdated: coverUrl !== undefined,
        },
        ipAddress: auditContext?.ipAddress || null,
        userAgent: auditContext?.userAgent || null,
      });
    }
  }

  // Invalidate caches with strictly normalized keys matching public query routes
  await cacheService.del(`workspace:${workspaceId}`);
  if (existing?.slug && existing.slug.toLowerCase().trim() !== updated.slug.toLowerCase().trim()) {
    const oldSlugNorm = existing.slug.toLowerCase().trim();
    await cacheService.del(`workspace:${existing.slug}`);
    await cacheService.del(`workspace:${oldSlugNorm}`);
    await cacheService.del(`public:company:${oldSlugNorm}`);
  }
  const currentSlugNorm = updated.slug.toLowerCase().trim();
  await cacheService.del(`workspace:${updated.slug}`);
  await cacheService.del(`workspace:${currentSlugNorm}`);
  await cacheService.del(`public:company:${currentSlugNorm}`);
  await cacheService.delByPrefix("public:companies:*");
  await cacheService.del("public:companies:popular");
  await cacheService.del("public:companies:categories");
  await invalidateCompanyBusinessContext(workspaceId);
  await invalidateWorkspaceAiCache(workspaceId).catch(() => {});

  return updated;
}

/**
 * Get workspace details by ID or Slug
 */
export async function getWorkspaceById(workspaceId) {
  const cacheKey = `workspace:${workspaceId}`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      const workspace = await prisma.workspace.findFirst({
        where: {
          OR: [{ id: workspaceId }, { slug: workspaceId }],
        },
        include: {
          memberships: {
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  avatarUrl: true,
                },
              },
            },
          },
        },
      });

      if (!workspace) return null;

      return {
        ...workspace,
        lastAuditSeq:
          workspace.lastAuditSeq !== undefined && workspace.lastAuditSeq !== null
            ? String(workspace.lastAuditSeq)
            : "0",
      };
    },
    900 // 15 minutes TTL
  );
}

/**
 * Standard cache key for live SAV Operational Dashboard statistics
 */
export const getDashboardStatsCacheKey = (workspaceId) => `workspace:${workspaceId}:dashboard`;

/**
 * Invalide immédiatement les caches opérationnels chauds lors d'une mutation (tickets, conversations, clients)
 */
export async function invalidateWorkspaceDataCache(workspaceId) {
  if (!workspaceId) return;
  try {
    await Promise.all([
      cacheService.del(`workspace:${workspaceId}:dashboard`),
      cacheService.del(`workspace:${workspaceId}:analytics`),
      cacheService.del(`workspace:${workspaceId}:analytics:7d`),
      cacheService.del(`workspace:${workspaceId}:analytics:30d`),
      cacheService.del(`workspace:${workspaceId}:analytics:90d`),
      cacheService.del(`workspace:${workspaceId}:tickets`),
      cacheService.del(`workspace:${workspaceId}:conversations`),
      cacheService.del(`workspace:${workspaceId}:customers`),
    ]);
  } catch (err) {
    console.warn(`[Cache] Échec d'invalidation du workspace ${workspaceId}:`, err.message);
  }
}

/**
 * Get live SAV Operational Dashboard statistics
 */
export async function getWorkspaceDashboardStats(workspaceId) {
  const cacheKey = getDashboardStatsCacheKey(workspaceId);

  return cacheService.wrap(
    cacheKey,
    async () => {
      // Real database aggregates from PostgreSQL
      const [
        activeConversationsCount,
        waitingAgentCount,
        openTicketsCount,
        totalTicketsCount,
        ticketCountsByStatus,
        realConversations,
        recentTickets,
        recentActivitiesRaw,
      ] = await Promise.all([
        prisma.conversation.count({
          where: { workspaceId, status: "ACTIVE" },
        }),
        prisma.conversation.count({
          where: { workspaceId, status: "ACTIVE", assignedAgentId: null },
        }),
        prisma.ticket.count({
          where: {
            workspaceId,
            status: { in: ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"] },
          },
        }),
        prisma.ticket.count({
          where: { workspaceId },
        }),
        prisma.ticket.groupBy({
          by: ["status"],
          where: { workspaceId },
          _count: { id: true },
        }),
        prisma.conversation.findMany({
          where: { workspaceId, status: "ACTIVE" },
          orderBy: [{ priority: "desc" }, { lastMessageAt: "desc" }],
          take: 6,
          include: {
            messages: {
              take: 1,
              orderBy: { createdAt: "desc" },
              select: { content: true, createdAt: true },
            },
          },
        }),
        prisma.ticket.findMany({
          where: { workspaceId },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: {
            id: true,
            reference: true,
            title: true,
            status: true,
            category: true,
            createdAt: true,
          },
        }),
        prisma.ticketActivity.findMany({
          where: { ticket: { workspaceId } },
          orderBy: { createdAt: "desc" },
          take: 6,
          include: {
            ticket: {
              select: {
                id: true,
                reference: true,
                title: true,
              },
            },
          },
        }),
      ]);

      const ticketBreakdown = {
        OPEN: 0,
        IN_PROGRESS: 0,
        WAITING_CUSTOMER: 0,
        RESOLVED: 0,
        CLOSED: 0,
      };
      ticketCountsByStatus.forEach((g) => {
        if (g.status && ticketBreakdown[g.status] !== undefined) {
          ticketBreakdown[g.status] = g._count.id;
        }
      });

      const priorityQueue = realConversations.map((c) => ({
        id: c.id,
        customerName: c.customerName || "Client Zadesk",
        phone: c.customerPhone || null,
        channel: c.channel || "PORTAL",
        lastMessage: c.messages[0]?.content || "Conversation initiée",
        category: c.category || "Général",
        urgency: c.priority || "MEDIUM",
        status: c.assignedAgentId ? "ASSIGNED" : "WAITING_AGENT",
        timeAgo: c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "Récemment",
        unreadCount: 0,
      }));

      // Fusionner les activités réelles (affectations, résolutions, créations)
      const recentActivity = recentActivitiesRaw.length > 0
        ? recentActivitiesRaw.map((a) => {
            const typeLabel =
              a.type === "ASSIGNMENT"
                ? "Affectation"
                : a.type === "RESOLUTION"
                ? "Résolution"
                : a.type === "STATUS_CHANGE"
                ? "Changement statut"
                : "Note dossier";
            return {
              id: a.id,
              type: a.type,
              title: `${typeLabel} • ${a.ticket?.reference || "SAV"}`,
              description: a.content || a.ticket?.title || "Mise à jour du dossier",
              timestamp: new Date(a.createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
            };
          })
        : recentTickets.map((t) => ({
            id: `act-${t.id}`,
            type: "TICKET_EVENT",
            title: `Dossier créé • ${t.reference}`,
            description: `${t.title} (${t.status})`,
            timestamp: new Date(t.createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
          }));

      return {
        overview: {
          activeConversations: activeConversationsCount,
          waitingAgent: waitingAgentCount,
          openTickets: openTicketsCount,
          totalTickets: totalTicketsCount,
          ticketBreakdown,
          aiResolutionRate: null, // Moteur IA en préparation (non simulé)
          avgResolutionTimeMinutes: null, // Données insuffisantes pour un calcul de durée moyen
          customerSatisfactionScore: null, // Enquête CSAT en préparation
        },
        priorityQueue,
        recentActivity,
        volumeTrend: [], // Tendance horaire dynamique (vide sans historique suffisant)
      };
    },
    60 // 60s TTL for live dashboard
  );
}

/**
 * Get Workspace Conversations (Inbox — restricted to supervision roles)
 */
export async function getWorkspaceConversations(workspaceId, { userRole = null } = {}) {
  if (userRole && ![ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER].includes(userRole)) {
    const err = new Error("Permissions insuffisantes pour consulter toutes les conversations de l'entreprise.");
    err.status = 403;
    throw err;
  }

  const cacheKey = `workspace:${workspaceId}:conversations`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      const conversations = await prisma.conversation.findMany({
        where: { workspaceId },
        orderBy: [{ lastMessageAt: "desc" }],
        include: {
          messages: {
            orderBy: { createdAt: "asc" },
            take: 20,
          },
          assignedAgent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });

      return conversations.map((c) => {
        const publicOrLatestMsg = [...c.messages].reverse().find((m) => !m.isInternalNote) || c.messages[c.messages.length - 1];
        const assignedName = c.assignedAgent
          ? [c.assignedAgent.firstName, c.assignedAgent.lastName].filter(Boolean).join(" ") || c.assignedAgent.email
          : "Non assigné";

        return {
          id: c.id,
          customerName: c.customerName || "Visiteur web",
          phone: c.customerPhone || null,
          avatar: (c.customerName || "V")[0].toUpperCase(),
          channel: c.channel || "PORTAL",
          lastMessage: publicOrLatestMsg?.content || "Conversation initiée",
          lastMessageTime: publicOrLatestMsg
            ? new Date(publicOrLatestMsg.createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
            : "",
          status: c.status,
          priority: c.priority,
          assignedAgent: assignedName,
          unread: 0,
          category: c.category || "Général",
          messages: c.messages.map((m) => ({
            id: m.id,
            sender: m.senderType === "CUSTOMER" ? "customer" : "agent",
            senderType: m.senderType,
            isInternalNote: Boolean(m.isInternalNote),
            text: m.content,
            time: new Date(m.createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
          })),
        };
      });
    },
    60
  );
}

/**
 * Get Workspace Continuous Tickets
 */
export async function getWorkspaceTickets(workspaceId) {
  const cacheKey = `workspace:${workspaceId}:tickets`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      const now = new Date();
      const tickets = await prisma.ticket.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        include: {
          assignedAgent: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          conversation: {
            select: { id: true, status: true, customerName: true },
          },
          recommendedEstablishment: {
            select: { id: true, name: true, city: true },
          },
          selectedEstablishment: {
            select: { id: true, name: true, city: true },
          },
          agencyEstablishment: {
            select: { id: true, name: true, city: true },
          },
          shares: {
            where: {
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
            select: { agentId: true, accessLevel: true },
          },
          activities: {
            orderBy: { createdAt: "desc" },
            take: 5,
          },
        },
      });

      return tickets.map((t) => {
        const agentName = t.assignedAgent
          ? [t.assignedAgent.firstName, t.assignedAgent.lastName].filter(Boolean).join(" ") || t.assignedAgent.email
          : "Non assigné";

        return {
          id: t.reference,
          ticketId: t.id,
          reference: t.reference,
          title: t.title,
          description: t.description || "",
          customerName: t.customerName,
          customerPhone: t.customerPhone,
          customerEmail: t.customerEmail || null,
          subject: t.title,
          category: t.category || "Général",
          priority: t.priority,
          status: t.status,
          handlingMode: t.handlingMode || "REMOTE",
          sourceOrigin: t.sourceOrigin || "MANUAL",
          agencyArrivedAt: t.agencyArrivedAt ? t.agencyArrivedAt.toISOString() : null,
          recommendedEstablishment: t.recommendedEstablishment || null,
          selectedEstablishment: t.selectedEstablishment || null,
          agencyEstablishment: t.agencyEstablishment || null,
          resolutionSummary: t.resolutionSummary || null,
          autoCloseAt: t.autoCloseAt ? t.autoCloseAt.toISOString() : null,
          reopenCount: Number(t.reopenCount || 0),
          assignedAgent: agentName,
          assignedAgentId: t.assignedAgentId || null,
          assignedAgentInfo: t.assignedAgent
            ? {
                id: t.assignedAgent.id,
                firstName: t.assignedAgent.firstName,
                lastName: t.assignedAgent.lastName,
                email: t.assignedAgent.email,
              }
            : null,
          conversationId: t.conversationId || null,
          conversation: t.conversation
            ? {
                id: t.conversation.id,
                status: t.conversation.status,
                customerName: t.conversation.customerName,
              }
            : null,
          shares: Array.isArray(t.shares) ? t.shares : [],
          slaDueAt: t.slaDueAt ? t.slaDueAt.toISOString() : null,
          resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString() : null,
          closedAt: t.closedAt ? t.closedAt.toISOString() : null,
          createdAtIso: t.createdAt.toISOString(),
          updatedAtIso: t.updatedAt.toISOString(),
          aiSummary: t.description,
          createdAt: new Date(t.createdAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric" }),
          updatedAt: new Date(t.updatedAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" }),
          history: t.activities.map((a) => ({
            date: new Date(a.createdAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" }),
            author: "Système",
            text: a.description || a.action,
          })),
        };
      });
    },
    60
  );
}

/**
 * Get Workspace Customers Directory
 */
export async function getWorkspaceCustomers(workspaceId) {
  const cacheKey = `workspace:${workspaceId}:customers`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      // Aggregate real customer interactions from conversations and tickets
      const conversations = await prisma.conversation.findMany({
        where: { workspaceId },
        select: {
          id: true,
          customerName: true,
          customerPhone: true,
          customerEmail: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: "desc" },
      });

      const customerMap = new Map();

      for (const c of conversations) {
        const key = c.customerPhone || c.customerEmail || c.customerName;
        if (!key) continue;

        if (!customerMap.has(key)) {
          customerMap.set(key, {
            id: `cust-${c.id}`,
            name: c.customerName || "Visiteur web",
            phone: c.customerPhone || null,
            email: c.customerEmail || null,
            conversationsCount: 1,
            ticketsCount: 0,
            lastInteraction: new Date(c.updatedAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" }),
            status: "ACTIVE",
            tags: ["Web"],
          });
        } else {
          const existing = customerMap.get(key);
          existing.conversationsCount++;
        }
      }

      return Array.from(customerMap.values());
    },
    120
  );
}

/**
 * Get Workspace Agents (Real dynamic team members, profiles, active skills & live Redis presence)
 */
export async function getWorkspaceAgents(workspaceId) {
  const cacheKey = `workspace:${workspaceId}:agents`;

  const baseAgents = await cacheService.wrap(
    cacheKey,
    async () => {
      // 1. Query all members of this workspace
      const members = await prisma.membership.findMany({
        where: { workspaceId },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              avatarUrl: true,
            },
          },
        },
        orderBy: { createdAt: "asc" },
      });

      if (!members || members.length === 0) {
        return [];
      }

      const userIds = members.map((m) => m.userId);

      // 2. Query agent profiles with active validated skills
      const profiles = await prisma.agentProfile.findMany({
        where: {
          workspaceId,
          userId: { in: userIds },
        },
        include: {
          skills: {
            include: {
              skill: true,
            },
          },
        },
      });

      // 3. Compute real-time open conversations, active tickets, and resolved tickets today (strictly decoupled)
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);

      const [openConversationsByAgent, activeTicketsByAgent, resolvedTodayByAgent] = await Promise.all([
        prisma.conversation.groupBy({
          by: ["assignedAgentId"],
          where: {
            workspaceId,
            assignedAgentId: { in: userIds },
            status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
          },
          _count: { id: true },
        }),
        prisma.ticket.groupBy({
          by: ["assignedAgentId"],
          where: {
            workspaceId,
            assignedAgentId: { in: userIds },
            status: { in: ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"] },
          },
          _count: { id: true },
        }),
        prisma.ticket.groupBy({
          by: ["assignedAgentId"],
          where: {
            workspaceId,
            assignedAgentId: { in: userIds },
            status: { in: ["RESOLVED", "CLOSED"] },
            updatedAt: { gte: startOfDay },
          },
          _count: { id: true },
        }),
      ]);

      const activeConvsMap = new Map(openConversationsByAgent.map((c) => [c.assignedAgentId, c._count.id]));
      const activeTicketsMap = new Map(activeTicketsByAgent.map((t) => [t.assignedAgentId, t._count.id]));
      const resolvedMap = new Map(resolvedTodayByAgent.map((t) => [t.assignedAgentId, t._count.id]));

      // 4. Map and auto-create missing profiles (availability separate from presence, role-based auto-assignment opt-in)
      const agents = await Promise.all(
        members.map(async (m) => {
          let profile = profiles.find((p) => p.userId === m.userId);
          if (!profile) {
            profile = await prisma.agentProfile.upsert({
              where: { workspaceId_userId: { workspaceId, userId: m.userId } },
              create: {
                workspaceId,
                userId: m.userId,
                availability: "AVAILABLE",
                maxCapacity: 10,
                autoAssignmentEnabled: getDefaultAutoAssignmentForRole(m.role),
                title:
                  m.role === "OWNER"
                    ? "Propriétaire"
                    : m.role === "MANAGER"
                    ? "Superviseur SAV"
                    : m.role === "ADMIN"
                    ? "Responsable SAV"
                    : "Conseiller SAV",
              },
              update: {},
              include: {
                skills: {
                  include: { skill: true },
                },
              },
            });
          }

          const activeConversations = activeConvsMap.get(m.userId) || 0;
          const activeTickets = activeTicketsMap.get(m.userId) || 0;
          const resolvedToday = resolvedMap.get(m.userId) || 0;
          const activeSkillLinks = (profile.skills || []).filter(
            (s) => s.skill && s.skill.isActive !== false
          );
          const skillNames = activeSkillLinks.map((s) => s.skill.name);
          const normalizedAvailability = normalizeAvailability(profile.availability);
          const defaultAutoAssign = getDefaultAutoAssignmentForRole(m.role);

          return {
            id: m.user.id,
            membershipId: m.id,
            profileId: profile.id,
            hasAgentProfile: true,
            firstName: m.user.firstName,
            lastName: m.user.lastName,
            name:
              `${m.user.firstName || ""} ${m.user.lastName || ""}`.trim() ||
              m.user.email.split("@")[0],
            email: m.user.email,
            avatarUrl: m.user.avatarUrl,
            phone: profile.phone || "",
            title: profile.title || "Conseiller SAV",
            role: m.role,
            accountStatus: m.status || "ACTIVE", // ACTIVE, SUSPENDED, ARCHIVED
            availability: normalizedAvailability, // AVAILABLE, BUSY, DND
            status: normalizedAvailability, // Legacy alias kept strictly as availability
            maxCapacity: profile.maxCapacity || 10,
            autoAssignmentEnabled:
              typeof profile.autoAssignmentEnabled === "boolean"
                ? profile.autoAssignmentEnabled
                : defaultAutoAssign,
            lastAssignedAt: profile.lastAssignedAt || null,
            specialties: skillNames, // Empty array when company configures no skills
            skills: activeSkillLinks.map((s) => ({
              id: s.skill.id,
              name: s.skill.name,
              description: s.skill.description,
              isActive: s.skill.isActive,
              validatedAt: s.validatedAt,
            })),
            activeConversations,
            activeTickets,
            activeChats: activeConversations,
            resolvedToday,
            joinedAt: m.createdAt,
          };
        })
      );

      return agents;
    },
    15 // DB team structure cached for 15s
  );

  // Overlay fresh real-time presence from Redis outside the DB cache
  const userIds = baseAgents.map((a) => a.id);
  const presenceMap = await getWorkspacePresenceMap({ workspaceId, userIds });

  return baseAgents.map((agent) => {
    const isAccountBlocked = agent.accountStatus !== "ACTIVE";
    const pInfo = isAccountBlocked
      ? {
          state: PRESENCE_STATES.OFFLINE,
          activeSessions: 0,
          lastHeartbeatAt: null,
          lastActivityAt: null,
        }
      : presenceMap.get(agent.id) || {
          state: PRESENCE_STATES.OFFLINE,
          activeSessions: 0,
          lastHeartbeatAt: null,
          lastActivityAt: null,
        };

    return {
      ...agent,
      presence: pInfo.state,
      presenceInfo: pInfo,
    };
  });
}

/**
 * Get Workspace Physical Agencies / Establishments (Backward-compatible wrapper)
 */
export async function getWorkspaceAgencies(workspaceId) {
  return listEstablishments(workspaceId);
}

/**
 * Get AI Autonomy & Escalation Configuration
 */
export async function getWorkspaceAiConfig(workspaceId) {
  const cacheKey = `workspace:${workspaceId}:ai-config`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      return {
        autonomyMode: "SEMI_AUTONOMOUS", // ASSISTED, SEMI_AUTONOMOUS, FULL_AUTONOMOUS
        language: "fr",
        tone: "PROFESSIONAL_EMPATHETIC",
        knowledgeBaseSources: ["FAQ Produits", "Politiques Retours", "Mobile Money", "Horaires Agences"],
        escalationTriggers: {
          frustrationKeywords: true,
          claimAmountThreshold: 50000, // XAF
          unresolvedAfterMessages: 4,
          explicitAgentRequest: true,
        },
        stats: {
          totalHandledThisMonth: 1248,
          resolvedWithoutHuman: 978,
          accuracyRate: 98.2,
        },
      };
    },
    600
  );
}

/**
 * Get Workspace Knowledge Base
 */
export async function getWorkspaceKnowledge(workspaceId) {
  const cacheKey = `workspace:${workspaceId}:knowledge`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      return [
        {
          id: "kb-1",
          category: "Produits & Matériel",
          title: "Procédure d'échange standard sous garantie 14 jours",
          summary: "Guide pour tester et remplacer un terminal défectueux en agence physique sans frais client.",
          updatedAt: "Il y a 2 jours",
          status: "INDEXED", // INDEXED, DRAFT, OUTDATED
          readsCount: 420,
        },
        {
          id: "kb-2",
          category: "Paiements & Mobile Money",
          title: "Vérification des transactions MTN et Airtel Money",
          summary: "Format des identifiants de transaction, délais de compensation et réclamations bancaires.",
          updatedAt: "Il y a 5 jours",
          status: "INDEXED",
          readsCount: 685,
        },
        {
          id: "kb-3",
          category: "Agences & Horaires",
          title: "Coordonnées et adresses des points relais au Congo",
          summary: "Liste complète des adresses à Brazzaville et Pointe-Noire avec numéros directs des responsables.",
          updatedAt: "01 Sept. 2026",
          status: "INDEXED",
          readsCount: 1120,
        },
        {
          id: "kb-4",
          category: "FAQ Générale",
          title: "Comment suivre l'avancement d'un dossier de SAV ?",
          summary: "Instructions simples données aux clients pour consulter l'état de leur ticket par WhatsApp.",
          updatedAt: "28 Août 2026",
          status: "INDEXED",
          readsCount: 310,
        },
      ];
    },
    600
  );
}


/**
 * Get Workspace Business Analytics (ROI, IA, CSAT, FRT, Canaux & Lacunes Connaissances)
 */
export async function getWorkspaceAnalytics(workspaceId, options = {}) {
  const rawDays = Number.parseInt(String(options?.days ?? 30), 10);
  const periodDays = [7, 30, 90].includes(rawDays) ? rawDays : 30;
  const cacheKey = `workspace:${workspaceId}:analytics:${periodDays}d`;

  return cacheService.wrap(
    cacheKey,
    async () => {
      const now = Date.now();
      const periodStart = new Date(now - periodDays * 24 * 60 * 60 * 1000);
      const prevPeriodStart = new Date(now - periodDays * 2 * 24 * 60 * 60 * 1000);

      const [
        conversations,
        prevConversationsCount,
        tickets,
        prevTicketsCount,
        activeMembers,
      ] = await Promise.all([
        prisma.conversation.findMany({
          where: { workspaceId, createdAt: { gte: periodStart } },
          select: {
            id: true,
            channel: true,
            status: true,
            assignedAgentId: true,
            aiPaused: true,
            aiPausedReason: true,
            aiAutoReplyCount: true,
            aiSupervisionState: true,
            createdAt: true,
            messages: {
              select: {
                senderType: true,
                content: true,
                createdAt: true,
              },
              orderBy: { createdAt: "asc" },
              take: 25,
            },
          },
          orderBy: { createdAt: "desc" },
          take: 1500,
        }),
        prisma.conversation.count({
          where: {
            workspaceId,
            createdAt: { gte: prevPeriodStart, lt: periodStart },
          },
        }),
        prisma.ticket.findMany({
          where: { workspaceId, createdAt: { gte: periodStart } },
          select: {
            id: true,
            reference: true,
            status: true,
            category: true,
            assignedAgentId: true,
            customerName: true,
            createdAt: true,
            resolvedAt: true,
            closedAt: true,
            metadata: true,
          },
          orderBy: { createdAt: "desc" },
          take: 1500,
        }),
        prisma.ticket.count({
          where: {
            workspaceId,
            createdAt: { gte: prevPeriodStart, lt: periodStart },
          },
        }),
        prisma.membership.findMany({
          where: { workspaceId },
          include: {
            user: {
              select: { id: true, firstName: true, lastName: true, email: true },
            },
          },
        }),
      ]);

      const totalRequests = conversations.length;
      const escalatedTickets = tickets.length;
      const resolvedTickets = tickets.filter(
        (t) => t.status === "RESOLVED" || t.status === "CLOSED"
      ).length;

      // 1. ROI IA & Temps de première réponse (IA vs Humain)
      let aiAutonomousCount = 0;
      let aiAssistedCount = 0;
      let escalatedConvCount = 0;
      const aiFrtSeconds = [];
      const humanFrtSeconds = [];
      const channelMap = new Map();
      const knowledgeGapCandidates = [];

      for (const conv of conversations) {
        const ch = (conv.channel || "PORTAL").toUpperCase();
        channelMap.set(ch, (channelMap.get(ch) || 0) + 1);

        const msgs = conv.messages || [];
        const firstCustomerMsg = msgs.find((m) => m.senderType === "CUSTOMER");
        const firstAiMsg = msgs.find((m) => m.senderType === "AI");
        const firstAgentMsg = msgs.find((m) => m.senderType === "AGENT_REPLY");

        const hasAi = Boolean(firstAiMsg) || (conv.aiAutoReplyCount || 0) > 0;
        const hasHuman = Boolean(firstAgentMsg);
        const isEscalated =
          Boolean(conv.aiPaused) ||
          Boolean(conv.assignedAgentId) ||
          hasHuman ||
          conv.aiSupervisionState?.status === "ESCALATED";

        if (hasAi) aiAssistedCount += 1;
        if (hasAi && !hasHuman && !conv.aiPaused) {
          aiAutonomousCount += 1;
        }
        if (isEscalated) {
          escalatedConvCount += 1;
        }

        if (firstCustomerMsg) {
          const customerTs = new Date(firstCustomerMsg.createdAt).getTime();
          if (firstAiMsg) {
            const diffSec = Math.max(
              0,
              Math.round((new Date(firstAiMsg.createdAt).getTime() - customerTs) / 1000)
            );
            if (diffSec <= 3600) aiFrtSeconds.push(diffSec);
          }
          if (firstAgentMsg) {
            const diffSec = Math.max(
              0,
              Math.round((new Date(firstAgentMsg.createdAt).getTime() - customerTs) / 1000)
            );
            if (diffSec <= 7 * 24 * 3600) humanFrtSeconds.push(diffSec);
          }
        }

        // Détecter les lacunes de connaissances (escalades IA avec motif documentaire ou info manquante)
        const reasonText = String(
          conv.aiPausedReason ||
            conv.aiSupervisionState?.reason ||
            conv.aiSupervisionState?.escalationReason ||
            ""
        ).trim();
        const isKnowledgeGap =
          Boolean(reasonText) &&
          /(connaissance|document|rag|insufficient|no_evidence|missing|absent|inconnu|non couvert|clarif|escalad|humain)/i.test(
            reasonText
          );
        if (isKnowledgeGap && firstCustomerMsg?.content) {
          const cleanQuestion = firstCustomerMsg.content.trim().slice(0, 180);
          if (cleanQuestion.length >= 6) {
            knowledgeGapCandidates.push({
              question: cleanQuestion,
              reason: reasonText.slice(0, 120),
              conversationId: conv.id,
              createdAt: conv.createdAt,
            });
          }
        }
      }

      // Regrouper les lacunes de connaissances similaires (normalisation légère)
      const gapMap = new Map();
      for (const item of knowledgeGapCandidates) {
        const key = item.question
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 72);
        if (!key) continue;
        const existing = gapMap.get(key);
        if (existing) {
          existing.count += 1;
          if (new Date(item.createdAt) > new Date(existing.lastSeenAt)) {
            existing.lastSeenAt = item.createdAt;
            existing.conversationId = item.conversationId;
          }
        } else {
          gapMap.set(key, {
            question: item.question,
            reason: item.reason,
            count: 1,
            lastSeenAt: item.createdAt,
            conversationId: item.conversationId,
          });
        }
      }
      const knowledgeGaps = Array.from(gapMap.values())
        .sort((a, b) => b.count - a.count || new Date(b.lastSeenAt) - new Date(a.lastSeenAt))
        .slice(0, 6);

      // 2. CSAT & Temps moyen de résolution des tickets
      const csatDist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      const recentFeedback = [];
      const resolutionMinutesAll = [];
      const agentStatsMap = new Map();
      const categoryCounts = new Map();

      for (const ticket of tickets) {
        if (ticket.category) {
          categoryCounts.set(ticket.category, (categoryCounts.get(ticket.category) || 0) + 1);
        }

        const resolvedTs = ticket.resolvedAt || ticket.closedAt;
        let resMin = null;
        if (resolvedTs && (ticket.status === "RESOLVED" || ticket.status === "CLOSED")) {
          const diffMin = Math.max(
            1,
            Math.round((new Date(resolvedTs).getTime() - new Date(ticket.createdAt).getTime()) / 60000)
          );
          if (diffMin <= 60 * 24 * 60) {
            resMin = diffMin;
            resolutionMinutesAll.push(diffMin);
          }
        }

        const meta =
          ticket.metadata && typeof ticket.metadata === "object" ? ticket.metadata : {};
        const csat =
          meta.customerSatisfaction && typeof meta.customerSatisfaction === "object"
            ? meta.customerSatisfaction
            : null;
        const score = Number(csat?.score);
        const hasValidScore = Number.isInteger(score) && score >= 1 && score <= 5;
        if (hasValidScore) {
          csatDist[score] += 1;
          recentFeedback.push({
            ticketReference: ticket.reference,
            score,
            comment: typeof csat.comment === "string" && csat.comment.trim() ? csat.comment.trim() : null,
            ratedAt: csat.ratedAt || ticket.resolvedAt || ticket.createdAt,
            customerName: ticket.customerName || "Client",
          });
        }

        if (ticket.assignedAgentId) {
          const st = agentStatsMap.get(ticket.assignedAgentId) || {
            handled: 0,
            resolved: 0,
            resMinutes: [],
            csatScores: [],
          };
          st.handled += 1;
          if (ticket.status === "RESOLVED" || ticket.status === "CLOSED") {
            st.resolved += 1;
          }
          if (resMin !== null) st.resMinutes.push(resMin);
          if (hasValidScore) st.csatScores.push(score);
          agentStatsMap.set(ticket.assignedAgentId, st);
        }
      }

      const totalCsatResponses =
        csatDist[1] + csatDist[2] + csatDist[3] + csatDist[4] + csatDist[5];
      const csatSum =
        csatDist[1] * 1 +
        csatDist[2] * 2 +
        csatDist[3] * 3 +
        csatDist[4] * 4 +
        csatDist[5] * 5;
      const avgCsatScore =
        totalCsatResponses > 0 ? Number((csatSum / totalCsatResponses).toFixed(2)) : null;
      const satisfiedCount = csatDist[4] + csatDist[5];
      const satisfiedRate =
        totalCsatResponses > 0 ? Math.round((satisfiedCount / totalCsatResponses) * 100) : null;

      const csatDistribution = [5, 4, 3, 2, 1].map((score) => ({
        score,
        count: csatDist[score],
        pct: totalCsatResponses > 0 ? Math.round((csatDist[score] / totalCsatResponses) * 100) : 0,
      }));

      recentFeedback.sort((a, b) => new Date(b.ratedAt).getTime() - new Date(a.ratedAt).getTime());

      const avg = (arr) =>
        arr.length > 0 ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : null;
      const avgFirstResponseAiSec = avg(aiFrtSeconds);
      const avgFirstResponseHumanSec = avg(humanFrtSeconds);
      const avgTicketResolutionMin = avg(resolutionMinutesAll);

      const aiAutonomousRate =
        totalRequests > 0 ? Math.round((aiAutonomousCount / totalRequests) * 100) : null;
      const escalationRate =
        totalRequests > 0 ? Math.round((escalatedConvCount / totalRequests) * 100) : null;
      const conversationsDeltaPct =
        prevConversationsCount > 0
          ? Math.round(((totalRequests - prevConversationsCount) / prevConversationsCount) * 100)
          : null;
      const ticketsDeltaPct =
        prevTicketsCount > 0
          ? Math.round(((escalatedTickets - prevTicketsCount) / prevTicketsCount) * 100)
          : null;

      const channelLabels = {
        WEB_WIDGET: "Widget Web",
        PORTAL: "Portail public",
        WHATSAPP: "WhatsApp",
        EMAIL: "E-mail",
      };
      const channels = Array.from(channelMap.entries())
        .map(([channel, count]) => ({
          channel,
          label: channelLabels[channel] || channel,
          count,
          percentage: totalRequests > 0 ? Math.round((count / totalRequests) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count);

      const totalCategorized = Array.from(categoryCounts.values()).reduce((s, v) => s + v, 0);
      const topIssues = Array.from(categoryCounts.entries())
        .map(([category, count]) => ({
          category,
          count,
          percentage: totalCategorized > 0 ? Math.round((count / totalCategorized) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count);

      const formatDurationMin = (min) => {
        if (min === null) return null;
        if (min < 60) return `${min} min`;
        const h = Math.floor(min / 60);
        const rem = min % 60;
        return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
      };

      const agentPerformance = activeMembers.map((m) => {
        const st = agentStatsMap.get(m.userId) || {
          handled: 0,
          resolved: 0,
          resMinutes: [],
          csatScores: [],
        };
        const avgRes = avg(st.resMinutes);
        const avgAgentCsat =
          st.csatScores.length > 0
            ? `${(
                st.csatScores.reduce((s, v) => s + v, 0) / st.csatScores.length
              ).toFixed(1)}/5`
            : null;
        const name =
          [m.user?.firstName, m.user?.lastName].filter(Boolean).join(" ") ||
          m.user?.email ||
          "Agent";
        return {
          agentId: m.userId,
          name,
          role: m.role,
          handled: st.handled,
          resolved: st.resolved,
          avgTime: formatDurationMin(avgRes),
          satisfaction: avgAgentCsat,
        };
      });

      const periodLabel =
        periodDays === 7
          ? "7 derniers jours"
          : periodDays === 90
          ? "90 derniers jours"
          : "30 derniers jours";

      return {
        period: periodLabel,
        periodDays,
        kpis: [
          {
            label: "Total Demandes",
            value: String(totalRequests),
            change:
              conversationsDeltaPct !== null
                ? `${conversationsDeltaPct >= 0 ? "+" : ""}${conversationsDeltaPct}%`
                : null,
          },
          {
            label: "Résolues par IA",
            value:
              aiAutonomousRate !== null
                ? `${aiAutonomousRate}% (${aiAutonomousCount})`
                : "0%",
            change: null,
          },
          {
            label: "Tickets Créés",
            value: String(escalatedTickets),
            change:
              ticketsDeltaPct !== null
                ? `${ticketsDeltaPct >= 0 ? "+" : ""}${ticketsDeltaPct}%`
                : null,
          },
          {
            label: "Tickets Résolus",
            value: String(resolvedTickets),
            change: null,
          },
        ],
        roi: {
          totalConversations: totalRequests,
          prevPeriodConversations: prevConversationsCount,
          conversationsDeltaPct,
          aiAutonomousCount,
          aiAutonomousRate,
          aiAssistedCount,
          escalatedConvCount,
          escalationRate,
          avgFirstResponseAiSec,
          avgFirstResponseHumanSec,
          avgTicketResolutionMin,
          ticketsCreated: escalatedTickets,
          ticketsResolved: resolvedTickets,
        },
        csat: {
          avgScore: avgCsatScore,
          satisfiedRate,
          totalResponses: totalCsatResponses,
          distribution: csatDistribution,
          recentFeedback: recentFeedback.slice(0, 6),
        },
        channels,
        knowledgeGaps,
        topIssues,
        agentPerformance,
      };
    },
    180
  );
}

/**
 * Create a team invitation for a workspace
 */
export async function createWorkspaceInvitation(workspaceId, invitedById, { email, role = ROLES.AGENT }) {
  if (!email || !email.trim()) {
    const err = new Error("L'adresse e-mail est obligatoire.");
    err.status = 400;
    throw err;
  }

  const normalizedEmail = email.toLowerCase().trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(normalizedEmail)) {
    const err = new Error("L'adresse e-mail saisie n'est pas valide.");
    err.status = 400;
    throw err;
  }

  const normalizedRole = (role || "AGENT").toUpperCase();
  const allowedRoles = [ROLES.ADMIN, ROLES.MANAGER, ROLES.AGENT];
  if (!allowedRoles.includes(normalizedRole)) {
    const err = new Error("Rôle d'invitation non autorisé.");
    err.status = 400;
    throw err;
  }

  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

  const invitation = await prisma.$transaction(async (tx) => {
    // 1. Uniform lock order: Lock workspace row FIRST
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${workspaceId} FOR UPDATE`;

    // 2. Verify if user is already an active member of this workspace
    const existingMember = await tx.membership.findFirst({
      where: {
        workspaceId,
        user: { email: normalizedEmail },
      },
    });

    if (existingMember) {
      const err = new Error("Cet utilisateur est déjà membre de cet espace de travail.");
      err.status = 400;
      throw err;
    }

    // 3. Handle duplicate pending invitations cleanly inside transaction
    const existingPending = await tx.workspaceInvitation.findFirst({
      where: {
        workspaceId,
        email: normalizedEmail,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    // 4. Verify workspace active plan limits on agents / seats atomically inside transaction
    const activePlan = await getWorkspaceActivePlan(workspaceId);
    const currentMembersCount = await tx.membership.count({
      where: {
        workspaceId,
        status: "ACTIVE",
      },
    });
    const pendingInvitesCount = await tx.workspaceInvitation.count({
      where: {
        workspaceId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        ...(existingPending ? { id: { not: existingPending.id } } : {}),
      },
    });

    if (currentMembersCount + pendingInvitesCount >= activePlan.maxAgents) {
      const err = new Error(
        `La formule ${activePlan.name} est limitée à ${activePlan.maxAgents} collaborateur(s) au total (${currentMembersCount} actif(s), ${pendingInvitesCount} invitation(s) en attente). Veuillez faire évoluer votre formule vers un forfait supérieur pour ajouter des agents.`
      );
      err.status = 403;
      err.code = "PLAN_LIMIT_EXCEEDED";
      err.details = {
        currentPlan: activePlan.id,
        maxAgents: activePlan.maxAgents,
        currentMembersCount,
        pendingInvitesCount,
      };
      throw err;
    }

    let inv;
    if (existingPending) {
      // Refresh token, update role/expiration and dispatch email via Zavu
      inv = await tx.workspaceInvitation.update({
        where: { id: existingPending.id },
        data: {
          role: normalizedRole,
          token,
          expiresAt,
          invitedById,
          dispatchStatus: "PENDING",
        },
        include: {
          workspace: {
            select: { id: true, name: true, slug: true },
          },
          invitedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
    } else {
      inv = await tx.workspaceInvitation.create({
        data: {
          workspaceId,
          invitedById,
          email: normalizedEmail,
          role: normalizedRole,
          token,
          expiresAt,
          dispatchStatus: "PENDING",
        },
        include: {
          workspace: {
            select: { id: true, name: true, slug: true },
          },
          invitedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
    }

    const deterministicJobId = `invite-email-${inv.id}-${Date.now()}`;
    await createOutboxEvent(tx, {
      workspaceId,
      eventType: "INVITATION_CREATED",
      queueName: QUEUE_NAMES.NOTIFICATIONS,
      jobName: NOTIFICATION_JOB_TYPES.INVITATION_EMAIL,
      payload: {
        workspaceId,
        invitationId: inv.id,
        email: inv.email,
        role: inv.role,
        invitedById,
      },
      jobId: deterministicJobId,
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: invitedById,
      actorType: "HUMAN",
      category: "TEAM",
      action: AUDIT_ACTIONS.TEAM_INVITATION_CREATED,
      entityType: "WORKSPACE_INVITATION",
      entityId: inv.id,
      severity: "INFO",
      retentionClass: "SENSITIVE",
      source: "WEB_APP",
      newValue: { role: inv.role, isRefresh: Boolean(existingPending) },
      details: { role: inv.role, isRefresh: Boolean(existingPending) },
      triggerRelay: false,
    });

    return inv;
  });

  triggerAuditRelayAsync(workspaceId);

  // Asynchronously dispatch invitation through Outbox
  dispatchOutboxEvents().catch((e) => logger.warn(`[OutboxDispatcher] Déclenchement automatique différé: ${e.message}`));

  return invitation;
}

/**
 * Get invitation details by secure token
 */
export async function getInvitationByToken(token) {
  if (!token || typeof token !== "string") {
    const err = new Error("Jeton d'invitation manquant ou invalide.");
    err.status = 400;
    throw err;
  }

  const invitation = await prisma.workspaceInvitation.findUnique({
    where: { token },
    include: {
      workspace: {
        select: { id: true, name: true, slug: true, logoUrl: true },
      },
      invitedBy: {
        select: { id: true, firstName: true, lastName: true },
      },
    },
  });

  if (!invitation) {
    const err = new Error("Invitation introuvable ou lien expiré.");
    err.status = 404;
    throw err;
  }

  if (invitation.revokedAt) {
    const err = new Error("Cette invitation a été révoquée par l'administrateur.");
    err.status = 410;
    throw err;
  }

  if (invitation.acceptedAt) {
    const err = new Error("Cette invitation a déjà été acceptée.");
    err.status = 409;
    throw err;
  }

  if (new Date() > new Date(invitation.expiresAt)) {
    const err = new Error("Cette invitation a expiré.");
    err.status = 410;
    throw err;
  }

  return invitation;
}

/**
 * Accept an invitation and link user to workspace membership
 */
export async function acceptWorkspaceInvitation(token, userId) {
  const invitation = await getInvitationByToken(token);

  // 1. Fetch authenticated user and verify email matching strictly
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, firstName: true, lastName: true },
  });

  if (!user) {
    const err = new Error("Utilisateur authentifié introuvable.");
    err.status = 401;
    throw err;
  }

  if (user.email.toLowerCase().trim() !== invitation.email.toLowerCase().trim()) {
    const err = new Error(
      `Cette invitation est réservée à l'adresse e-mail ${invitation.email}. Vous êtes actuellement connecté avec ${user.email}.`
    );
    err.status = 403;
    throw err;
  }

  // 2. Perform atomic transaction to avoid race conditions or duplicate joins
  const result = await prisma.$transaction(async (tx) => {
    // Uniform lock order: Lock workspace row FIRST to eliminate race conditions
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${invitation.workspaceId} FOR UPDATE`;

    // Re-lock / re-fetch invitation inside transaction
    const inv = await tx.workspaceInvitation.findUnique({
      where: { id: invitation.id },
    });

    if (!inv || inv.acceptedAt || inv.revokedAt || new Date() > new Date(inv.expiresAt)) {
      const err = new Error("L'invitation n'est plus valide ou a déjà été acceptée/révoquée.");
      err.status = 400;
      throw err;
    }

    // Check if membership already exists
    let membership = await tx.membership.findUnique({
      where: {
        userId_workspaceId: {
          userId,
          workspaceId: inv.workspaceId,
        },
      },
    });

    if (!membership) {
      // Re-verify seat quota inside atomic transaction to prevent concurrent overages
      const activePlan = await getWorkspaceActivePlan(inv.workspaceId);
      const activeMembersCount = await tx.membership.count({
        where: {
          workspaceId: inv.workspaceId,
          status: "ACTIVE",
        },
      });

      if (activeMembersCount >= activePlan.maxAgents) {
        const err = new Error(
          `L'espace de travail a atteint son quota maximum de ${activePlan.maxAgents} collaborateur(s) autorisé(s) par sa formule ${activePlan.name}. L'administrateur doit faire évoluer le forfait pour valider de nouveaux accès.`
        );
        err.status = 403;
        err.code = "PLAN_LIMIT_EXCEEDED";
        err.details = {
          currentPlan: activePlan.id,
          maxAgents: activePlan.maxAgents,
          activeMembersCount,
        };
        throw err;
      }

      membership = await tx.membership.create({
        data: {
          userId,
          workspaceId: inv.workspaceId,
          role: inv.role,
        },
      });
    }

    // Mark invitation as accepted
    await tx.workspaceInvitation.update({
      where: { id: inv.id },
      data: { acceptedAt: new Date() },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId: inv.workspaceId,
      userId,
      actorType: "HUMAN",
      category: "TEAM",
      action: AUDIT_ACTIONS.TEAM_INVITATION_ACCEPTED,
      entityType: "WORKSPACE_INVITATION",
      entityId: inv.id,
      severity: "INFO",
      retentionClass: "SENSITIVE",
      source: "WEB_APP",
      newValue: { role: inv.role, membershipStatus: "ACTIVE" },
      details: { role: inv.role },
      triggerRelay: false,
    });

    // If role is SAV-related, ensure AgentProfile is initialized with role-aware opt-in default
    if (["AGENT", "MANAGER", "ADMIN"].includes(inv.role)) {
      await tx.agentProfile.upsert({
        where: {
          workspaceId_userId: {
            workspaceId: inv.workspaceId,
            userId,
          },
        },
        create: {
          workspaceId: inv.workspaceId,
          userId,
          availability: "AVAILABLE",
          maxCapacity: 10,
          autoAssignmentEnabled: getDefaultAutoAssignmentForRole(inv.role),
          title:
            inv.role === "MANAGER"
              ? "Superviseur SAV"
              : inv.role === "ADMIN"
              ? "Responsable SAV"
              : "Conseiller SAV",
        },
        update: {},
      });
    }

    return { membership, workspace: invitation.workspace };
  });

  // Invalidate cache
  triggerAuditRelayAsync(invitation.workspaceId);
  await cacheService.del(`user:${userId}:workspaces`);
  await cacheService.del(`workspace:${invitation.workspaceId}:agents`);
  await cacheService.del(`workspace:${invitation.workspaceId}:team`);

  return result;
}

/**
 * List all invitations for a workspace with real lifecycle status
 */
export async function listWorkspaceInvitations(workspaceId) {
  const invitations = await prisma.workspaceInvitation.findMany({
    where: { workspaceId },
    include: {
      invitedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const now = new Date();

  return invitations.map((inv) => {
    let status = "PENDING";
    if (inv.acceptedAt) {
      status = "ACCEPTED";
    } else if (inv.revokedAt) {
      status = "REVOKED";
    } else if (now > new Date(inv.expiresAt)) {
      status = "EXPIRED";
    }

    return {
      id: inv.id,
      email: inv.email,
      role: inv.role,
      token: inv.token,
      expiresAt: inv.expiresAt,
      createdAt: inv.createdAt,
      acceptedAt: inv.acceptedAt,
      revokedAt: inv.revokedAt,
      status, // 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED'
      dispatchStatus: inv.dispatchStatus,
      invitedBy: inv.invitedBy,
    };
  });
}

/**
 * Cancel / Revoke a pending invitation
 */
export async function cancelWorkspaceInvitation(workspaceId, invitationId, actingUserId = null) {
  const res = await prisma.$transaction(async (tx) => {
    // Uniform lock order: Lock workspace row FIRST
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${workspaceId} FOR UPDATE`;

    const invitation = await tx.workspaceInvitation.findFirst({
      where: {
        id: invitationId,
        workspaceId,
      },
    });

    if (!invitation) {
      const err = new Error("Invitation introuvable.");
      err.status = 404;
      throw err;
    }

    if (invitation.acceptedAt) {
      const err = new Error("Impossible de révoquer une invitation déjà acceptée.");
      err.status = 400;
      throw err;
    }

    await tx.workspaceInvitation.update({
      where: { id: invitationId },
      data: { revokedAt: new Date() },
    });

    await recordWorkspaceActivitySafe(tx, {
      workspaceId,
      userId: actingUserId || null,
      actorType: actingUserId ? "HUMAN" : "SYSTEM",
      category: "TEAM",
      action: AUDIT_ACTIONS.TEAM_INVITATION_REVOKED,
      entityType: "WORKSPACE_INVITATION",
      entityId: invitationId,
      severity: "WARNING",
      retentionClass: "SENSITIVE",
      source: "WEB_APP",
      details: { role: invitation.role },
      triggerRelay: false,
    });

    return { success: true };
  });

  triggerAuditRelayAsync(workspaceId);
  return res;
}

/**
 * Get workspace skills (strictly tenant-isolated; optional — returns [] if none configured)
 */
export async function getWorkspaceSkills(workspaceId, { includeInactive = false } = {}) {
  return prisma.skill.findMany({
    where: {
      workspaceId,
      ...(includeInactive ? {} : { isActive: true }),
    },
    include: {
      _count: {
        select: { agents: true },
      },
    },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
  });
}

/**
 * Create a new custom skill in a workspace
 */
export async function createWorkspaceSkill(workspaceId, { name, description } = {}, actingUserId = null) {
  if (!name || !name.trim()) {
    const err = new Error("Le nom de la compétence est requis.");
    err.status = 400;
    throw err;
  }

  const trimmedName = name.trim();
  const existing = await prisma.skill.findFirst({
    where: {
      workspaceId,
      name: { equals: trimmedName, mode: "insensitive" },
    },
  });

  if (existing) {
    const err = new Error("Une compétence avec ce nom existe déjà dans cet espace.");
    err.status = 409;
    throw err;
  }

  const skill = await prisma.skill.create({
    data: {
      workspaceId,
      name: trimmedName,
      description: description ? description.trim() : null,
      isActive: true,
    },
    include: {
      _count: { select: { agents: true } },
    },
  });

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId: actingUserId,
    actorType: actingUserId ? "HUMAN" : "SYSTEM",
    category: "TEAM",
    action: AUDIT_ACTIONS.SKILL_CREATED,
    entityType: "SKILL",
    entityId: skill.id,
    severity: "INFO",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    newValue: { name: skill.name, isActive: true },
  });

  await cacheService.del(`workspace:${workspaceId}:agents`);
  return skill;
}

/**
 * Update or deactivate/reactivate a skill inside its owning workspace
 */
export async function updateWorkspaceSkill(workspaceId, skillId, { name, description, isActive } = {}, actingUserId = null) {
  const existing = await prisma.skill.findFirst({
    where: { id: skillId, workspaceId },
  });

  if (!existing) {
    const err = new Error("Compétence introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  const updateData = {};
  if (typeof name === "string") {
    const trimmed = name.trim();
    if (!trimmed) {
      const err = new Error("Le nom de la compétence ne peut pas être vide.");
      err.status = 400;
      throw err;
    }
    const conflict = await prisma.skill.findFirst({
      where: {
        workspaceId,
        id: { not: skillId },
        name: { equals: trimmed, mode: "insensitive" },
      },
    });
    if (conflict) {
      const err = new Error("Une autre compétence porte déjà ce nom.");
      err.status = 409;
      throw err;
    }
    updateData.name = trimmed;
  }

  if (description !== undefined) {
    updateData.description = typeof description === "string" && description.trim() ? description.trim() : null;
  }

  if (typeof isActive === "boolean") {
    updateData.isActive = isActive;
  }

  const updated = await prisma.skill.update({
    where: { id: skillId },
    data: updateData,
    include: {
      _count: { select: { agents: true } },
    },
  });

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId: actingUserId,
    actorType: actingUserId ? "HUMAN" : "SYSTEM",
    category: "TEAM",
    action: AUDIT_ACTIONS.SKILL_UPDATED,
    entityType: "SKILL",
    entityId: skillId,
    severity: "INFO",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    previousValue: { name: existing.name, isActive: existing.isActive },
    newValue: { name: updated.name, isActive: updated.isActive },
  });

  await cacheService.del(`workspace:${workspaceId}:agents`);
  return updated;
}

/**
 * Assign an active workspace skill to a member of the same workspace
 */
export async function assignAgentSkill(workspaceId, agentUserId, skillId, validatedById) {
  const [skill, membership] = await Promise.all([
    prisma.skill.findFirst({
      where: { id: skillId, workspaceId },
    }),
    prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: agentUserId, workspaceId } },
    }),
  ]);

  if (!skill) {
    const err = new Error("Compétence introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  if (!skill.isActive) {
    const err = new Error("Impossible d'attribuer une compétence désactivée.");
    err.status = 400;
    throw err;
  }

  if (!membership) {
    const err = new Error("Collaborateur introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  let profile = await prisma.agentProfile.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: agentUserId } },
  });

  if (!profile) {
    profile = await prisma.agentProfile.create({
      data: {
        workspaceId,
        userId: agentUserId,
        availability: "AVAILABLE",
        maxCapacity: 10,
        autoAssignmentEnabled: getDefaultAutoAssignmentForRole(membership.role),
      },
    });
  }

  const agentSkill = await prisma.agentSkill.upsert({
    where: {
      agentProfileId_skillId: {
        agentProfileId: profile.id,
        skillId,
      },
    },
    create: {
      agentProfileId: profile.id,
      skillId,
      validatedById,
      validatedAt: new Date(),
    },
    update: {
      validatedById,
      validatedAt: new Date(),
    },
    include: {
      skill: true,
    },
  });

  await recordWorkspaceActivitySafe(prisma, {
    workspaceId,
    userId: validatedById || null,
    actorType: validatedById ? "HUMAN" : "SYSTEM",
    category: "TEAM",
    action: AUDIT_ACTIONS.SKILL_ASSIGNED,
    entityType: "AGENT_PROFILE",
    entityId: profile.id,
    severity: "INFO",
    retentionClass: "OPERATIONAL",
    source: "WEB_APP",
    newValue: { targetUserId: agentUserId, skillId, skillName: skill.name },
  });

  await cacheService.del(`workspace:${workspaceId}:agents`);
  return agentSkill;
}

/**
 * Remove a skill from an agent
 */
export async function removeAgentSkill(workspaceId, agentUserId, skillId, actingUserId = null) {
  const profile = await prisma.agentProfile.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: agentUserId } },
  });

  if (profile) {
    const delRes = await prisma.agentSkill.deleteMany({
      where: {
        agentProfileId: profile.id,
        skillId,
      },
    });
    if (delRes.count > 0) {
      await recordWorkspaceActivitySafe(prisma, {
        workspaceId,
        userId: actingUserId,
        actorType: actingUserId ? "HUMAN" : "SYSTEM",
        category: "TEAM",
        action: AUDIT_ACTIONS.SKILL_REMOVED,
        entityType: "AGENT_PROFILE",
        entityId: profile.id,
        severity: "INFO",
        retentionClass: "OPERATIONAL",
        source: "WEB_APP",
        previousValue: { targetUserId: agentUserId, skillId },
      });
    }
  }

  await cacheService.del(`workspace:${workspaceId}:agents`);
  return { success: true };
}

/**
 * Update agent operational settings (capacity, auto-assign, title, phone).
 * STRICT RULE: Managers CANNOT override presence or another advisor's availability.
 */
export async function updateAgentStatus(workspaceId, agentUserId, data = {}, actingUserId = null) {
  if (data.presence !== undefined) {
    const err = new Error(
      "La présence est détectée automatiquement par Zalisk et ne peut pas être modifiée manuellement."
    );
    err.status = 403;
    throw err;
  }

  if (data.availability !== undefined && (!actingUserId || actingUserId !== agentUserId)) {
    const err = new Error(
      "La disponibilité ne peut être modifiée que par le conseiller lui-même depuis son espace personnel."
    );
    err.status = 403;
    throw err;
  }

  const [actingMembership, targetMembership] = await Promise.all([
    actingUserId
      ? prisma.membership.findUnique({
          where: { userId_workspaceId: { userId: actingUserId, workspaceId } },
          select: { role: true, status: true },
        })
      : null,
    prisma.membership.findUnique({
      where: { userId_workspaceId: { userId: agentUserId, workspaceId } },
      select: { role: true, status: true },
    }),
  ]);

  if (!targetMembership) {
    const err = new Error("Collaborateur introuvable dans cet espace de travail.");
    err.status = 404;
    throw err;
  }

  if (typeof data.autoAssignmentEnabled === "boolean" && actingUserId && actingUserId !== agentUserId) {
    const actingRole = actingMembership?.role;
    const targetRole = targetMembership.role;
    if (actingRole === "MANAGER" && ["OWNER", "ADMIN"].includes(targetRole)) {
      const err = new Error(
        "Un manager ne peut pas modifier la participation d'un administrateur ou du propriétaire."
      );
      err.status = 403;
      throw err;
    }
    if (actingRole === "ADMIN" && targetRole === "OWNER") {
      const err = new Error(
        "Seul le propriétaire peut modifier sa propre participation à l'attribution automatique."
      );
      err.status = 403;
      throw err;
    }
  }

  const updateData = {};
  if (data.availability !== undefined) {
    if (!["AVAILABLE", "BUSY", "DND"].includes(data.availability)) {
      const err = new Error("Disponibilité invalide (AVAILABLE, BUSY ou DND attendu).");
      err.status = 400;
      throw err;
    }
    updateData.availability = data.availability;
  }
  if (typeof data.maxCapacity === "number" && data.maxCapacity >= 1 && data.maxCapacity <= 30) {
    updateData.maxCapacity = Math.round(data.maxCapacity);
  }
  if (typeof data.autoAssignmentEnabled === "boolean") {
    updateData.autoAssignmentEnabled = data.autoAssignmentEnabled;
  }
  if (typeof data.title === "string") {
    updateData.title = data.title.trim();
  }
  if (typeof data.phone === "string") {
    updateData.phone = data.phone.trim();
  }

  const existingProfile = await prisma.agentProfile.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: agentUserId } },
    select: { availability: true, maxCapacity: true, autoAssignmentEnabled: true },
  });

  const profile = await prisma.agentProfile.upsert({
    where: { workspaceId_userId: { workspaceId, userId: agentUserId } },
    create: {
      workspaceId,
      userId: agentUserId,
      availability: "AVAILABLE",
      maxCapacity: 10,
      autoAssignmentEnabled: getDefaultAutoAssignmentForRole(targetMembership.role),
      ...updateData,
    },
    update: updateData,
  });

  if (data.availability !== undefined && existingProfile?.availability !== profile.availability) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId: actingUserId || agentUserId,
      actorType: "HUMAN",
      category: "PRESENCE",
      action: AUDIT_ACTIONS.AGENT_AVAILABILITY_CHANGED,
      entityType: "AGENT_PROFILE",
      entityId: profile.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { availability: existingProfile?.availability || "AVAILABLE" },
      newValue: { availability: profile.availability },
      details: { targetUserId: agentUserId },
    });
  }
  if (typeof data.maxCapacity === "number" && existingProfile?.maxCapacity !== profile.maxCapacity) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId: actingUserId || null,
      actorType: actingUserId ? "HUMAN" : "SYSTEM",
      category: "TEAM",
      action: AUDIT_ACTIONS.AGENT_CAPACITY_CHANGED,
      entityType: "AGENT_PROFILE",
      entityId: profile.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: { maxCapacity: existingProfile?.maxCapacity ?? 10 },
      newValue: { maxCapacity: profile.maxCapacity },
      details: { targetUserId: agentUserId },
    });
  }
  if (
    typeof data.autoAssignmentEnabled === "boolean" &&
    existingProfile?.autoAssignmentEnabled !== profile.autoAssignmentEnabled
  ) {
    await recordWorkspaceActivitySafe(prisma, {
      workspaceId,
      userId: actingUserId || null,
      actorType: actingUserId ? "HUMAN" : "SYSTEM",
      category: "TEAM",
      action: AUDIT_ACTIONS.AGENT_AUTO_ASSIGN_TOGGLED,
      entityType: "AGENT_PROFILE",
      entityId: profile.id,
      severity: "INFO",
      retentionClass: "OPERATIONAL",
      source: "WEB_APP",
      previousValue: {
        autoAssignmentEnabled:
          existingProfile?.autoAssignmentEnabled ?? getDefaultAutoAssignmentForRole(targetMembership.role),
      },
      newValue: { autoAssignmentEnabled: profile.autoAssignmentEnabled },
      details: { targetUserId: agentUserId },
    });
  }

  await cacheService.del(`workspace:${workspaceId}:agents`);

  if (data.autoAssignmentEnabled === true || typeof data.maxCapacity === "number") {
    import("./agentService.js")
      .then((mod) => mod.triggerWorkspaceQueueRebalance(workspaceId))
      .catch(() => {});
  }

  return profile;
}

/**
 * Suspend a workspace member (Reversible Suspension, Phase D.1).
 * INVARIANTS:
 * - Owner can NEVER be suspended.
 * - Non-destructive: member history, ticket assignments and profile remain 100% intact.
 * - Suspended member cannot access workspace endpoints (enforced in requireWorkspaceRole).
 * - Suspended member is released from active seat quota count.
 */
export async function suspendWorkspaceMember(actingUserId, { workspaceId, targetUserId, reason = "ADMIN_SUSPENSION" }) {
  return await prisma.$transaction(async (tx) => {
    // 1. Lock workspace
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${workspaceId} FOR UPDATE`;

    // 2. Verify acting user permissions (OWNER or ADMIN)
    const actingMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: actingUserId, workspaceId } },
    });
    if (!actingMembership || !["OWNER", "ADMIN"].includes(actingMembership.role)) {
      const err = new Error("Seul le propriétaire ou un administrateur peut suspendre un collaborateur.");
      err.statusCode = 403;
      throw err;
    }

    // 3. Fetch target membership
    const targetMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: targetUserId, workspaceId } },
      include: { user: true },
    });
    if (!targetMembership) {
      const err = new Error("Collaborateur introuvable dans cet espace.");
      err.statusCode = 404;
      throw err;
    }

    // 4. Absolute Invariant: Owner can NEVER be suspended
    if (targetMembership.role === "OWNER") {
      const err = new Error("Le propriétaire de l'espace (OWNER) ne peut jamais être suspendu.");
      err.statusCode = 400;
      throw err;
    }

    if (targetMembership.status === "SUSPENDED") {
      return { success: true, message: "Le collaborateur est déjà suspendu.", membership: targetMembership };
    }

    const updated = await tx.membership.update({
      where: { id: targetMembership.id },
      data: {
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspendedReason: reason,
      },
      include: { user: true },
    });

    // Révoquer immédiatement les partages actifs du membre suspendu sur cet espace
    await Promise.all([
      tx.conversationShare.deleteMany({
        where: {
          agentId: targetUserId,
          conversation: { workspaceId },
        },
      }),
      tx.ticketShare.deleteMany({
        where: {
          agentId: targetUserId,
          ticket: { workspaceId },
        },
      }),
    ]);

    // Remettre les conversations encore ouvertes du membre suspendu dans la file non attribuée avec traçabilité
    const openAssignedConversations = await tx.conversation.findMany({
      where: {
        workspaceId,
        assignedAgentId: targetUserId,
        status: { in: ["ACTIVE", "WAITING_CUSTOMER"] },
      },
      select: { id: true, customerName: true, category: true, status: true },
    });

    if (openAssignedConversations.length > 0) {
      await tx.conversation.updateMany({
        where: { id: { in: openAssignedConversations.map((c) => c.id) } },
        data: { assignedAgentId: null },
      });

      await tx.conversationAssignment.createMany({
        data: openAssignedConversations.map((c) => ({
          conversationId: c.id,
          previousAgentId: targetUserId,
          newAgentId: null,
          assignedById: actingUserId,
          reason: "MEMBER_SUSPENDED",
        })),
      });

      for (const c of openAssignedConversations) {
        await recordWorkspaceActivitySafe(tx, {
          workspaceId,
          userId: actingUserId,
          actorType: "SYSTEM",
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.CONVERSATION_REASSIGNED,
          entityType: "CONVERSATION",
          entityId: c.id,
          severity: "WARNING",
          retentionClass: "OPERATIONAL",
          source: "MEMBER_SUSPENDED",
          previousValue: { assignedAgentId: targetUserId },
          newValue: { assignedAgentId: null },
          details: { customerName: c.customerName, reason: "MEMBER_SUSPENDED" },
          triggerRelay: false,
        });
      }
    }

    await tx.auditLog.create({
      data: {
        workspaceId,
        userId: actingUserId,
        action: "MEMBER_SUSPENDED",
        entityType: "MEMBERSHIP",
        entityId: targetMembership.id,
        details: {
          targetUserId,
          targetName:
            [targetMembership.user?.firstName, targetMembership.user?.lastName].filter(Boolean).join(" ").trim() ||
            "Collaborateur",
          reason,
          suspendedAt: updated.suspendedAt,
        },
      },
    });

    return { success: true, message: "Collaborateur suspendu avec succès.", membership: updated };
  }).then(async (res) => {
    triggerAuditRelayAsync(workspaceId);
    // Nettoyer présence Redis et caches workspace hors transaction
    await clearUserPresence({ workspaceId, userId: targetUserId }).catch(() => {});
    await cacheService.del(`workspace:${workspaceId}:agents`).catch(() => {});
    await invalidateWorkspaceDataCache(workspaceId).catch(() => {});
    return res;
  });
}

/**
 * Reactivate a suspended workspace member.
 * INVARIANTS:
 * - Checks active seat quota under row-level lock against active commercial plan.
 * - If quota is exceeded, rejects with PLAN_LIMIT_EXCEEDED (requires plan upgrade or seat clearance).
 */
export async function reactivateWorkspaceMember(actingUserId, { workspaceId, targetUserId }) {
  return await prisma.$transaction(async (tx) => {
    // 1. Lock workspace
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${workspaceId} FOR UPDATE`;

    // 2. Verify acting user permissions
    const actingMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: actingUserId, workspaceId } },
    });
    if (!actingMembership || !["OWNER", "ADMIN"].includes(actingMembership.role)) {
      const err = new Error("Seul le propriétaire ou un administrateur peut réactiver un collaborateur.");
      err.statusCode = 403;
      throw err;
    }

    // 3. Fetch target membership
    const targetMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: targetUserId, workspaceId } },
      include: { user: true },
    });
    if (!targetMembership) {
      const err = new Error("Collaborateur introuvable dans cet espace.");
      err.statusCode = 404;
      throw err;
    }

    if (targetMembership.status === "ACTIVE") {
      return { success: true, message: "Le collaborateur est déjà actif.", membership: targetMembership };
    }

    // 4. Verify seat quota under lock
    const activePlan = await getWorkspaceActivePlan(workspaceId);
    const activeMembersCount = await tx.membership.count({
      where: { workspaceId, status: "ACTIVE" },
    });
    const pendingInvitesCount = await tx.workspaceInvitation.count({
      where: {
        workspaceId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    if (activeMembersCount + pendingInvitesCount >= activePlan.maxAgents) {
      const err = new Error(
        `Impossible de réactiver ce collaborateur : la formule ${activePlan.name} est limitée à ${activePlan.maxAgents} collaborateur(s). Veuillez faire évoluer votre offre ou libérer un accès actif.`
      );
      err.statusCode = 403;
      err.code = "PLAN_LIMIT_EXCEEDED";
      throw err;
    }

    const updated = await tx.membership.update({
      where: { id: targetMembership.id },
      data: {
        status: "ACTIVE",
        suspendedAt: null,
        suspendedReason: null,
      },
      include: { user: true },
    });

    await tx.auditLog.create({
      data: {
        workspaceId,
        userId: actingUserId,
        action: "MEMBER_REACTIVATED",
        entityType: "MEMBERSHIP",
        entityId: targetMembership.id,
        details: {
          targetUserId,
          targetName:
            [targetMembership.user?.firstName, targetMembership.user?.lastName].filter(Boolean).join(" ").trim() ||
            "Collaborateur",
          reactivatedAt: new Date().toISOString(),
        },
      },
    });

    await cacheService.del(`workspace:${workspaceId}:agents`);
    return { success: true, message: "Collaborateur réactivé avec succès.", membership: updated };
  }).then((res) => {
    triggerAuditRelayAsync(workspaceId);
    return res;
  });
}

/**
 * Reactivate members who were suspended exclusively due to a commercial downgrade.
 * INVARIANTS (Requirement 3):
 * - NEVER reactivates members who were suspended manually by an admin (suspendedReason !== "COMMERCIAL_DOWNGRADE").
 * - Verifies available seat quota under row-level lock against active plan.
 * - Non-destructive and audited in AuditLog.
 */
export async function reactivateCommercialSuspensions(actingUserId, { workspaceId, maxToReactivate = null }, externalTx = null) {
  const executeReactivation = async (tx) => {
    // 1. Lock workspace
    await tx.$queryRaw`SELECT id FROM "workspaces" WHERE id = ${workspaceId} FOR UPDATE`;

    // 2. Verify acting user permissions (OWNER or ADMIN)
    const actingMembership = await tx.membership.findUnique({
      where: { userId_workspaceId: { userId: actingUserId, workspaceId } },
    });
    if (!actingMembership || !["OWNER", "ADMIN"].includes(actingMembership.role)) {
      const err = new Error("Seul le propriétaire ou un administrateur peut réactiver les collaborateurs.");
      err.statusCode = 403;
      throw err;
    }

    // 3. Compute available seats under lock
    const activePlan = await getWorkspaceActivePlan(workspaceId, { tx });
    const activeCount = await tx.membership.count({
      where: { workspaceId, status: "ACTIVE" },
    });
    const pendingCount = await tx.workspaceInvitation.count({
      where: {
        workspaceId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
    });

    const availableSeats = Math.max(0, activePlan.maxAgents - (activeCount + pendingCount));
    if (availableSeats <= 0) {
      return {
        success: false,
        reactivatedCount: 0,
        message: `Aucun siège disponible dans la formule active ${activePlan.name} (${activePlan.maxAgents} max).`,
        reactivatedMembers: [],
      };
    }

    // 4. Fetch ONLY members suspended for COMMERCIAL_DOWNGRADE
    // Members suspended for MANUAL_ADMIN or other reasons are STRICTLY excluded!
    const commercialSuspended = await tx.membership.findMany({
      where: {
        workspaceId,
        status: "SUSPENDED",
        suspendedReason: "COMMERCIAL_DOWNGRADE",
      },
      include: { user: true },
      orderBy: { createdAt: "asc" },
    });

    const manualSuspendedCount = await tx.membership.count({
      where: {
        workspaceId,
        status: "SUSPENDED",
        suspendedReason: { not: "COMMERCIAL_DOWNGRADE" },
      },
    });

    const limit = maxToReactivate ? Math.min(availableSeats, maxToReactivate) : availableSeats;
    const candidatesToReactivate = commercialSuspended.slice(0, limit);

    const reactivated = [];
    for (const mem of candidatesToReactivate) {
      const updated = await tx.membership.update({
        where: { id: mem.id },
        data: {
          status: "ACTIVE",
          suspendedAt: null,
          suspendedReason: null,
        },
        include: { user: true },
      });

      await tx.auditLog.create({
        data: {
          workspaceId,
          userId: actingUserId,
          action: "MEMBER_COMMERCIAL_REACTIVATED",
          entityType: "MEMBERSHIP",
          entityId: mem.id,
          details: {
            targetUserId: mem.userId,
            targetName:
              [mem.user?.firstName, mem.user?.lastName].filter(Boolean).join(" ").trim() || "Collaborateur",
            previousReason: "COMMERCIAL_DOWNGRADE",
            reactivatedAt: new Date().toISOString(),
          },
        },
      });

      reactivated.push(updated);
    }

    await cacheService.del(`workspace:${workspaceId}:agents`);

    return {
      success: true,
      reactivatedCount: reactivated.length,
      reactivatedMembers: reactivated,
      manualSuspendedUnchanged: manualSuspendedCount,
      remainingCommercialSuspended: commercialSuspended.length - reactivated.length,
      message: `${reactivated.length} collaborateur(s) réactivé(s) avec succès. ${manualSuspendedCount} collaborateur(s) suspendu(s) manuellement sont restés inchangés.`,
    };
  };

  if (externalTx) {
    return await executeReactivation(externalTx);
  }
  const res = await prisma.$transaction(executeReactivation);
  if (res?.reactivatedCount > 0) {
    triggerAuditRelayAsync(workspaceId);
  }
  return res;
}




