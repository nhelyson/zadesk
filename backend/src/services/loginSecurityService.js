import crypto from "crypto";
import { cacheService } from "../cache/cacheService.js";
import { sendLoginAlertEmail } from "./zavuService.js";
import { AuthError } from "./authService.js";
import { logger } from "../utils/logger.js";
import { prisma } from "../lib/prisma.js";
import { recordWorkspaceActivitySafe, AUDIT_ACTIONS } from "./activityAuditService.js";

const MAX_ACCOUNT_FAILED_ATTEMPTS = 5;
const FAILED_WINDOW_SECONDS = 900; // 15 minutes
const LOCKOUT_DURATIONS_SECONDS = [300, 900]; // 5 min, then 15 min on repeat failures
const KNOWN_DEVICE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const MAX_KNOWN_DEVICES = 20;
const MIN_HUMAN_SUBMIT_MS = 400;

function hashEmail(email) {
  return crypto.createHash("sha256").update(String(email || "").toLowerCase().trim()).digest("hex");
}

function normalizeIp(rawIp) {
  if (!rawIp || typeof rawIp !== "string") return "unknown";
  return rawIp.replace(/^::ffff:/, "").trim() || "unknown";
}

/**
 * Produces a concise human-readable device/browser label from User-Agent.
 */
export function parseDeviceLabel(userAgent) {
  const ua = typeof userAgent === "string" ? userAgent : "";
  if (!ua) return "Appareil non identifié";

  let browser = "Navigateur web";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";

  let os = "";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  return os ? `${browser} sur ${os}` : browser;
}

/**
 * Validates zero-CAPTCHA anti-bot fields submitted with the login form.
 */
export function validateLoginBotGuards({ website, formLoadedAt }) {
  if (typeof website === "string" && website.trim().length > 0) {
    logger.warn("[AUTH:BOT] Honeypot triggered on /api/auth/login");
    throw new AuthError("Requête invalide.", 400, "BOT_DETECTED");
  }

  if (formLoadedAt !== undefined && formLoadedAt !== null) {
    const loadedTs = Number(formLoadedAt);
    if (Number.isFinite(loadedTs)) {
      const elapsedMs = Date.now() - loadedTs;
      if (elapsedMs >= 0 && elapsedMs < MIN_HUMAN_SUBMIT_MS) {
        logger.warn(`[AUTH:BOT] Instant login form submit rejected (${elapsedMs}ms)`);
        throw new AuthError(
          "Veuillez patienter un instant avant de soumettre le formulaire.",
          400,
          "BOT_TIMING"
        );
      }
    }
  }
}

/**
 * Blocks distributed brute-force attempts per account emailHash before hitting bcrypt/DB.
 */
export async function assertAccountNotLocked(email) {
  const emailHash = hashEmail(email);
  const lockEntry = await cacheService.get(`auth:account_lock:${emailHash}`);
  if (lockEntry && lockEntry.lockUntil && lockEntry.lockUntil > Date.now()) {
    const remainingMinutes = Math.max(1, Math.ceil((lockEntry.lockUntil - Date.now()) / 60000));
    throw new AuthError(
      `Trop de tentatives échouées sur ce compte. Veuillez réessayer dans ${remainingMinutes} minute${remainingMinutes > 1 ? "s" : ""}.`,
      429,
      "ACCOUNT_TEMPORARILY_LOCKED"
    );
  }
}

/**
 * Increments IP-scoped and account-scoped failure counters and applies progressive lockout.
 */
export async function recordLoginFailure({ clientIp, email }) {
  const emailHash = hashEmail(email);
  const ipKey = `auth:failed_logins:${normalizeIp(clientIp)}:${emailHash}`;
  const accountKey = `auth:account_failed:${emailHash}`;
  const levelKey = `auth:account_lock_level:${emailHash}`;

  const nextIpCount = ((await cacheService.get(ipKey)) || 0) + 1;
  await cacheService.set(ipKey, nextIpCount, FAILED_WINDOW_SECONDS);

  const nextAccountCount = ((await cacheService.get(accountKey)) || 0) + 1;
  await cacheService.set(accountKey, nextAccountCount, FAILED_WINDOW_SECONDS);

  if (nextAccountCount >= MAX_ACCOUNT_FAILED_ATTEMPTS) {
    const lockLevel = (await cacheService.get(levelKey)) || 0;
    const durationIdx = Math.min(lockLevel, LOCKOUT_DURATIONS_SECONDS.length - 1);
    const lockSeconds = LOCKOUT_DURATIONS_SECONDS[durationIdx];

    await cacheService.set(
      `auth:account_lock:${emailHash}`,
      { lockUntil: Date.now() + lockSeconds * 1000 },
      lockSeconds
    );
    await cacheService.set(levelKey, lockLevel + 1, FAILED_WINDOW_SECONDS * 2);
    await cacheService.del(accountKey);

    logger.warn(`[AUTH:LOCKOUT] Temporary lockout (${lockSeconds}s) applied for account hash ${emailHash.slice(0, 8)}`);

    // Audit critical brute-force lockout for active memberships without exposing other workspaces
    try {
      const normalizedEmail = String(email || "").toLowerCase().trim();
      const targetUser = normalizedEmail
        ? await prisma.user.findUnique({
            where: { email: normalizedEmail },
            select: {
              id: true,
              memberships: {
                where: { status: "ACTIVE" },
                select: { workspaceId: true },
              },
            },
          })
        : null;

      if (targetUser && targetUser.memberships.length > 0) {
        const cleanIp = normalizeIp(clientIp);
        const minuteBucket = Math.floor(Date.now() / 60000);
        for (const m of targetUser.memberships) {
          await recordWorkspaceActivitySafe(prisma, {
            workspaceId: m.workspaceId,
            userId: targetUser.id,
            actorType: "SYSTEM",
            category: "SECURITY",
            action: AUDIT_ACTIONS.SECURITY_LOGIN_LOCKOUT,
            entityType: "USER",
            entityId: targetUser.id,
            severity: "CRITICAL",
            retentionClass: "SENSITIVE",
            source: "LOGIN_SECURITY",
            details: { lockSeconds, reason: "BRUTE_FORCE_THRESHOLD" },
            ipAddress: cleanIp,
            idempotencyKey: `lockout:${targetUser.id}:${m.workspaceId}:${minuteBucket}`,
          });
        }
      }
    } catch {}
  }
}

/**
 * Resets failure and lockout tracking once credentials are verified.
 */
export async function clearLoginFailures({ clientIp, email }) {
  const emailHash = hashEmail(email);
  await Promise.all([
    cacheService.del(`auth:failed_logins:${normalizeIp(clientIp)}:${emailHash}`),
    cacheService.del(`auth:account_failed:${emailHash}`),
    cacheService.del(`auth:account_lock:${emailHash}`),
    cacheService.del(`auth:account_lock_level:${emailHash}`),
  ]).catch(() => {});
}

/**
 * Version B — Non-blocking login security alert on first or unrecognized device/IP.
 * Never rejects or slows down login even when email quota (HTTP 429) is reached.
 */
export async function notifyIfUnrecognizedLogin({ user, ipAddress, userAgent }) {
  try {
    if (!user?.id || !user?.email) return;

    const cleanIp = normalizeIp(ipAddress);
    const deviceLabel = parseDeviceLabel(userAgent);
    const fingerprint = crypto
      .createHash("sha256")
      .update(`${cleanIp}|${deviceLabel}`)
      .digest("hex");

    const devicesKey = `auth:known_devices:${user.id}`;
    const existing = await cacheService.get(devicesKey);
    const knownDevices = Array.isArray(existing) ? existing : [];

    if (knownDevices.includes(fingerprint)) {
      return;
    }

    const isFirstLogin = knownDevices.length === 0;
    const updatedDevices = [fingerprint, ...knownDevices].slice(0, MAX_KNOWN_DEVICES);
    await cacheService.set(devicesKey, updatedDevices, KNOWN_DEVICE_TTL_SECONDS);

    // Flag pending unrecognized device alert so it is audited once the user enters an active workspace
    await cacheService
      .set(
        `auth:unrecognized_pending:${user.id}`,
        {
          isFirstLogin,
          deviceLabel,
          ipAddress: cleanIp,
          detectedAt: new Date().toISOString(),
        },
        3600
      )
      .catch(() => {});

    const result = await sendLoginAlertEmail({
      to: user.email,
      firstName: user.firstName || "",
      ipAddress: cleanIp,
      deviceLabel,
      isFirstLogin,
      loginAt: new Date(),
    });

    if (!result?.success) {
      logger.warn(
        `[AUTH:ALERT] Security login alert skipped/failed (${result?.status || "unknown"}): ${result?.error || ""}`
      );
    }
  } catch (err) {
    logger.warn(`[AUTH:ALERT] Non-blocking login alert error: ${err.message}`);
  }
}
