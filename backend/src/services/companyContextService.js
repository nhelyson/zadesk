import { prisma } from "../lib/prisma.js";
import { cacheService } from "../cache/cacheService.js";
import { detectPromptInjection } from "../rag/contextBuilder.js";
import { logger } from "../utils/logger.js";

const CONTEXT_CACHE_TTL_SEC = 60;

const ESTABLISHMENT_TYPE_LABELS = Object.freeze({
  HEADQUARTERS: "Siège social",
  BRANCH: "Agence",
  STORE: "Boutique",
  POINT_OF_SALE: "Point de vente",
  SERVICE_POINT: "Point de service SAV",
  PICKUP_POINT: "Point de retrait",
  TECH_CENTER: "Centre technique",
  OTHER: "Établissement",
});

const DAY_LABELS_FR = Object.freeze({
  monday: "Lundi",
  tuesday: "Mardi",
  wednesday: "Mercredi",
  thursday: "Jeudi",
  friday: "Vendredi",
  saturday: "Samedi",
  sunday: "Dimanche",
  lundi: "Lundi",
  mardi: "Mardi",
  mercredi: "Mercredi",
  jeudi: "Jeudi",
  vendredi: "Vendredi",
  samedi: "Samedi",
  dimanche: "Dimanche",
});

export function getCompanyContextCacheKey(workspaceId) {
  return `zalisk:company_context:${String(workspaceId || "").trim()}`;
}

export async function invalidateCompanyBusinessContext(workspaceId, { cache = cacheService } = {}) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) return;
  await cache.del(getCompanyContextCacheKey(cleanWs)).catch(() => {});
}

function sanitizeSafeText(raw, maxLen = 300) {
  const text = String(raw || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (detectPromptInjection(text).detected) return null;
  return text.slice(0, maxLen);
}

/**
 * Formats structured `businessHours` JSON (array or keyed object) into a compact French string.
 */
export function formatBusinessHoursReadable(openingHoursText, businessHoursJson) {
  const cleanStr = sanitizeSafeText(openingHoursText, 240);
  if (cleanStr) return cleanStr;
  if (!businessHoursJson || typeof businessHoursJson !== "object") return null;

  const lines = [];
  if (Array.isArray(businessHoursJson)) {
    for (const item of businessHoursJson.slice(0, 7)) {
      if (!item || typeof item !== "object") continue;
      const dayKey = String(item.day || item.label || "").toLowerCase();
      const dayLabel = DAY_LABELS_FR[dayKey] || sanitizeSafeText(item.day || item.label, 24);
      if (!dayLabel) continue;
      if (item.closed || item.isOpen === false || item.enabled === false) {
        lines.push(`${dayLabel} : fermé`);
      } else if (item.open && item.close) {
        lines.push(`${dayLabel} : ${item.open}–${item.close}`);
      } else if (item.hours) {
        lines.push(`${dayLabel} : ${sanitizeSafeText(item.hours, 40)}`);
      }
    }
  } else {
    for (const [k, v] of Object.entries(businessHoursJson)) {
      const dayLabel = DAY_LABELS_FR[k.toLowerCase()] || sanitizeSafeText(k, 24);
      if (!dayLabel || !v) continue;
      if (typeof v === "string") {
        const cleanV = sanitizeSafeText(v, 40);
        if (cleanV) lines.push(`${dayLabel} : ${cleanV}`);
      } else if (typeof v === "object") {
        if (v.closed || v.isOpen === false || v.enabled === false) {
          lines.push(`${dayLabel} : fermé`);
        } else if (v.open && v.close) {
          lines.push(`${dayLabel} : ${v.open}–${v.close}`);
        } else if (v.start && v.end) {
          lines.push(`${dayLabel} : ${v.start}–${v.end}`);
        }
      }
    }
  }

  return lines.length > 0 ? lines.join(" ; ").slice(0, 320) : null;
}

function normalizeStringArray(raw, maxItems = 12, maxLen = 80) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const val =
      typeof item === "string"
        ? sanitizeSafeText(item, maxLen)
        : item && typeof item === "object"
          ? sanitizeSafeText(item.name || item.label || item.title, maxLen)
          : null;
    if (val) out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeCannedResponses(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const title = sanitizeSafeText(item.title, 80);
    const content = sanitizeSafeText(item.content, 280);
    const category = sanitizeSafeText(item.category, 40) || "Général";
    if (!title || !content) continue;
    out.push({ title, category, content });
    if (out.length >= 10) break;
  }
  return out;
}

/**
 * Builds the compact, 100% factual, prompt-injection-safe French business context block
 * injected into the Zalisk Conversational Agent prompt.
 */
export function buildCompanyContextPromptBlock(ctx) {
  if (!ctx?.profile?.name) return "";

  const p = ctx.profile;
  const lines = ["=== DONNÉES MÉTIER VÉRIFIÉES DE L'ENTREPRISE (POSTGRESQL) ==="];
  lines.push(`Nom de l'entreprise : ${p.name}`);
  if (p.category) lines.push(`Secteur / catégorie : ${p.category}`);
  if (p.description) lines.push(`Présentation officielle : ${p.description}`);

  const mainLocation = [p.address, p.city, p.country].filter(Boolean).join(", ");
  if (mainLocation) {
    lines.push(`Adresse principale (profil entreprise) : ${mainLocation}`);
  }
  if (p.openingHours) {
    lines.push(`Horaires généraux : ${p.openingHours}`);
  }
  const contacts = [];
  if (p.supportPhone) contacts.push(`Tél : ${p.supportPhone}`);
  if (p.supportEmail) contacts.push(`E-mail : ${p.supportEmail}`);
  if (p.website) contacts.push(`Site web : ${p.website}`);
  if (contacts.length > 0) {
    lines.push(`Contacts officiels : ${contacts.join(" | ")}`);
  }
  if (Array.isArray(p.supportCategories) && p.supportCategories.length > 0) {
    lines.push(`Domaines d'assistance / services : ${p.supportCategories.join(", ")}`);
  }

  const activeCount = Number(ctx.establishments?.activeCount || 0);
  lines.push("");
  lines.push(`=== AGENCES ET ÉTABLISSEMENTS PHYSIQUES ACTIFS (EXACT : ${activeCount}) ===`);
  if (activeCount === 0) {
    lines.push(
      "Aucune agence ou établissement physique secondaire actif n'est actuellement enregistré dans l'annuaire de l'entreprise."
    );
  } else {
    for (const est of ctx.establishments.items) {
      const parts = [
        `- ${est.name} (${est.typeLabel}${est.isMain ? ", établissement principal" : ""})`,
      ];
      const loc = [est.address, est.city, est.country].filter(Boolean).join(", ");
      if (loc) parts.push(`Adresse : ${loc}`);
      if (est.addressDetails) parts.push(`Repère : ${est.addressDetails}`);
      if (est.phone) parts.push(`Tél : ${est.phone}`);
      if (est.email) parts.push(`E-mail : ${est.email}`);
      if (est.openingHours) parts.push(`Horaires : ${est.openingHours}`);
      if (Array.isArray(est.services) && est.services.length > 0) {
        parts.push(`Services : ${est.services.join(", ")}`);
      }
      if (est.practicalInfo) parts.push(`Infos pratiques : ${est.practicalInfo}`);
      lines.push(parts.join(" | "));
    }
  }

  if (Array.isArray(ctx.cannedResponses) && ctx.cannedResponses.length > 0) {
    lines.push("");
    lines.push("=== RÉPONSES TYPES VALIDÉES PAR L'ENTREPRISE ===");
    for (const cr of ctx.cannedResponses.slice(0, 8)) {
      lines.push(`- [${cr.category}] ${cr.title} : ${cr.content}`);
    }
  }

  return lines.join("\n").slice(0, 4200);
}

/**
 * Loads the complete verified business context for a single workspace directly from PostgreSQL
 * (source of truth), with a short Redis cache (60s) strictly scoped to `workspaceId`.
 *
 * Guarantees:
 * - Strict multi-tenant isolation (`where: { id: workspaceId }` & `where: { workspaceId, isActive: true }`).
 * - Counts ONLY active establishments (`isActive: true`, and `isPublic: true` for public/client replies).
 * - Never exposes private customer data, secrets, or internal agent notes.
 * - Never fabricates missing fields.
 */
export async function getCompanyBusinessContext(
  workspaceId,
  { db = prisma, cache = cacheService, bypassCache = false, publicOnlyEstablishments = true } = {}
) {
  const cleanWs = String(workspaceId || "").trim();
  if (!cleanWs) {
    return null;
  }

  const cacheKey = getCompanyContextCacheKey(cleanWs);
  if (!bypassCache && db === prisma && publicOnlyEstablishments) {
    const cached = await cache.get(cacheKey).catch(() => null);
    if (cached && cached.workspaceId === cleanWs && cached.profile?.name) {
      return cached;
    }
  }

  try {
    const [workspace, rawEstablishments] = await Promise.all([
      db.workspace.findUnique({
        where: { id: cleanWs },
        select: {
          id: true,
          name: true,
          slug: true,
          description: true,
          category: true,
          website: true,
          supportPhone: true,
          supportEmail: true,
          address: true,
          city: true,
          country: true,
          openingHours: true,
          businessHours: true,
          supportCategories: true,
          cannedResponses: true,
        },
      }),
      db.establishment.findMany({
        where: {
          workspaceId: cleanWs,
          isActive: true,
          ...(publicOnlyEstablishments ? { isPublic: true } : {}),
        },
        orderBy: [{ isMain: "desc" }, { name: "asc" }],
        take: 30,
        select: {
          id: true,
          name: true,
          type: true,
          description: true,
          isMain: true,
          isActive: true,
          isPublic: true,
          address: true,
          city: true,
          country: true,
          addressDetails: true,
          phone: true,
          email: true,
          openingHours: true,
          businessHours: true,
          services: true,
          practicalInfo: true,
        },
      }),
    ]);

    if (!workspace) return null;

    const profile = {
      name: sanitizeSafeText(workspace.name, 120) || "Entreprise",
      slug: workspace.slug || null,
      description: sanitizeSafeText(workspace.description, 500),
      category: sanitizeSafeText(workspace.category, 80),
      address: sanitizeSafeText(workspace.address, 180),
      city: sanitizeSafeText(workspace.city, 80),
      country: sanitizeSafeText(workspace.country, 80),
      openingHours: formatBusinessHoursReadable(workspace.openingHours, workspace.businessHours),
      website: sanitizeSafeText(workspace.website, 160),
      supportPhone: sanitizeSafeText(workspace.supportPhone, 60),
      supportEmail: sanitizeSafeText(workspace.supportEmail, 120),
      supportCategories: normalizeStringArray(workspace.supportCategories, 12, 60),
    };

    const items = (rawEstablishments || [])
      .filter((e) => e && e.isActive !== false)
      .map((e) => ({
        id: e.id,
        name: sanitizeSafeText(e.name, 100) || "Agence",
        type: e.type || "BRANCH",
        typeLabel: ESTABLISHMENT_TYPE_LABELS[e.type] || "Agence",
        isMain: Boolean(e.isMain),
        description: sanitizeSafeText(e.description, 220),
        address: sanitizeSafeText(e.address, 180),
        city: sanitizeSafeText(e.city, 80),
        country: sanitizeSafeText(e.country, 80),
        addressDetails: sanitizeSafeText(e.addressDetails, 140),
        phone: sanitizeSafeText(e.phone, 60),
        email: sanitizeSafeText(e.email, 120),
        openingHours: formatBusinessHoursReadable(e.openingHours, e.businessHours),
        services: normalizeStringArray(e.services, 10, 60),
        practicalInfo: sanitizeSafeText(e.practicalInfo, 180),
      }));

    const context = {
      workspaceId: cleanWs,
      loadedAt: new Date().toISOString(),
      profile,
      establishments: {
        activeCount: items.length,
        items,
      },
      cannedResponses: normalizeCannedResponses(workspace.cannedResponses),
      promptBlock: "",
    };

    context.promptBlock = buildCompanyContextPromptBlock(context);

    if (db === prisma && publicOnlyEstablishments) {
      await cache.set(cacheKey, context, CONTEXT_CACHE_TTL_SEC).catch(() => {});
    }

    return context;
  } catch (err) {
    logger.warn(`[CompanyContext] Impossible de charger le contexte PostgreSQL (${cleanWs}): ${err.message}`);
    return null;
  }
}
