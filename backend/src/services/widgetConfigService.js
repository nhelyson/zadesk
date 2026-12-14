import { prisma } from "../lib/prisma.js";
import cacheService from "../cache/cacheService.js";

export const DEFAULT_WIDGET_CONFIG = Object.freeze({
  enabled: true,
  position: "right", // "right" | "left"
  accentColor: "#0D1B3D",
  welcomeMessage: "Bonjour ! Comment pouvons-nous vous aider aujourd'hui ?",
  launcherLabel: "Besoin d'aide ?",
  allowedDomains: [],
  allowLocalhost: true,
  showBranding: true,
});

function sanitizeHexColor(val, fallback) {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  return fallback;
}

function sanitizeDomains(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    let d = raw.trim().toLowerCase();
    if (!d) continue;
    d = d.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (!d || d.length > 180) continue;
    if (!/^(\*\.)?[a-z0-9.-]+$/.test(d)) continue;
    if (!seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
    if (out.length >= 25) break;
  }
  return out;
}

export function normalizeWidgetConfig(workspace) {
  const palette =
    workspace?.brandPalette && typeof workspace.brandPalette === "object"
      ? workspace.brandPalette
      : {};
  const stored =
    palette.webWidget && typeof palette.webWidget === "object"
      ? palette.webWidget
      : {};

  const fallbackColor = sanitizeHexColor(
    workspace?.brandColor,
    DEFAULT_WIDGET_CONFIG.accentColor
  );

  return {
    enabled:
      typeof stored.enabled === "boolean"
        ? stored.enabled
        : DEFAULT_WIDGET_CONFIG.enabled,
    position: stored.position === "left" ? "left" : "right",
    accentColor: sanitizeHexColor(stored.accentColor, fallbackColor),
    welcomeMessage:
      typeof stored.welcomeMessage === "string" && stored.welcomeMessage.trim()
        ? stored.welcomeMessage.trim().slice(0, 220)
        : DEFAULT_WIDGET_CONFIG.welcomeMessage,
    launcherLabel:
      typeof stored.launcherLabel === "string" && stored.launcherLabel.trim()
        ? stored.launcherLabel.trim().slice(0, 48)
        : DEFAULT_WIDGET_CONFIG.launcherLabel,
    allowedDomains: sanitizeDomains(stored.allowedDomains),
    allowLocalhost:
      typeof stored.allowLocalhost === "boolean"
        ? stored.allowLocalhost
        : DEFAULT_WIDGET_CONFIG.allowLocalhost,
    showBranding:
      typeof stored.showBranding === "boolean"
        ? stored.showBranding
        : DEFAULT_WIDGET_CONFIG.showBranding,
  };
}

export function extractHostnameFromHeader(originOrReferer) {
  if (!originOrReferer || typeof originOrReferer !== "string") return null;
  try {
    const parsed = new URL(originOrReferer);
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isOriginAllowedByWidget(config, originOrReferer) {
  const allowed = Array.isArray(config?.allowedDomains) ? config.allowedDomains : [];
  if (allowed.length === 0) return true;

  const host = extractHostnameFromHeader(originOrReferer);
  if (!host) return true; // Direct navigation / non-browser client

  if (
    config.allowLocalhost !== false &&
    (host === "localhost" || host === "127.0.0.1" || host === "::1")
  ) {
    return true;
  }

  for (const rule of allowed) {
    if (rule.startsWith("*.")) {
      const base = rule.slice(2);
      if (host === base || host.endsWith(`.${base}`)) return true;
    } else if (host === rule || host === `www.${rule}` || `www.${host}` === rule) {
      return true;
    }
  }
  return false;
}

export async function getWorkspaceWidgetConfig(workspaceId) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      id: true,
      name: true,
      slug: true,
      brandColor: true,
      brandPalette: true,
      isPublic: true,
    },
  });
  if (!workspace) {
    const err = new Error("Espace introuvable.");
    err.status = 404;
    throw err;
  }

  return {
    workspaceId: workspace.id,
    companyName: workspace.name,
    slug: workspace.slug,
    isPublic: workspace.isPublic,
    config: normalizeWidgetConfig(workspace),
  };
}

export async function updateWorkspaceWidgetConfig(workspaceId, patch = {}) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      id: true,
      name: true,
      slug: true,
      brandColor: true,
      brandPalette: true,
      isPublic: true,
    },
  });
  if (!workspace) {
    const err = new Error("Espace introuvable.");
    err.status = 404;
    throw err;
  }

  const current = normalizeWidgetConfig(workspace);
  const nextWidget = {
    enabled:
      typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    position:
      patch.position === "left" || patch.position === "right"
        ? patch.position
        : current.position,
    accentColor:
      patch.accentColor !== undefined
        ? sanitizeHexColor(patch.accentColor, current.accentColor)
        : current.accentColor,
    welcomeMessage:
      typeof patch.welcomeMessage === "string"
        ? patch.welcomeMessage.trim().slice(0, 220) || DEFAULT_WIDGET_CONFIG.welcomeMessage
        : current.welcomeMessage,
    launcherLabel:
      typeof patch.launcherLabel === "string"
        ? patch.launcherLabel.trim().slice(0, 48) || DEFAULT_WIDGET_CONFIG.launcherLabel
        : current.launcherLabel,
    allowedDomains:
      patch.allowedDomains !== undefined
        ? sanitizeDomains(patch.allowedDomains)
        : current.allowedDomains,
    allowLocalhost:
      typeof patch.allowLocalhost === "boolean"
        ? patch.allowLocalhost
        : current.allowLocalhost,
    showBranding:
      typeof patch.showBranding === "boolean"
        ? patch.showBranding
        : current.showBranding,
  };

  const existingPalette =
    workspace.brandPalette && typeof workspace.brandPalette === "object"
      ? { ...workspace.brandPalette }
      : {};

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: {
      brandPalette: {
        ...existingPalette,
        webWidget: nextWidget,
      },
    },
  });

  await cacheService.del(`public:company:${workspace.slug}`).catch(() => {});

  return {
    workspaceId: workspace.id,
    companyName: workspace.name,
    slug: workspace.slug,
    isPublic: workspace.isPublic,
    config: nextWidget,
  };
}
