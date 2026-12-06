import { 
  registerUser, 
  loginUser, 
  finalizeAuthWithOtp, 
  resendAuthOtp, 
  authenticateWithGoogle, 
  logoutUser,
  AuthError,
  NEUTRAL_AUTH_ERROR_MESSAGE
} from "../services/authService.js";
import { setSessionCookie, clearSessionCookie } from "../services/sessionService.js";
import {
  validateLoginBotGuards,
  assertAccountNotLocked,
  recordLoginFailure,
  clearLoginFailures,
  notifyIfUnrecognizedLogin,
} from "../services/loginSecurityService.js";
import { formatPublicUser, successResponse } from "../utils/response.js";
import { env } from "../config/env.js";
import {
  revokeSessionPresence,
  consumeSessionActiveWorkspaces,
  getUserPresence,
  hashSessionToken,
} from "../services/presenceService.js";
import { recordWorkspaceActivitySafe, AUDIT_ACTIONS } from "../services/activityAuditService.js";
import { prisma } from "../lib/prisma.js";
import { logger } from "../utils/logger.js";

/**
 * Register step 1: Validate input, create unverified user, send OTP
 */
export async function register(req, res, next) {
  try {
    const { firstName, lastName, email, password } = req.body;
    const result = await registerUser({
      firstName,
      lastName,
      email,
      password,
    });

    const isLocal = env.FRONTEND_URL.includes("localhost") || env.FRONTEND_URL.includes("127.0.0.1");
    let message = "Compte pré-créé. Un code de vérification à 6 chiffres a été envoyé à votre adresse email.";
    if (result.devCode && isLocal) {
      message = `Service d'email indisponible en local. Utilisez ce code OTP de test : ${result.devCode}`;
    }

    return successResponse(
      res,
      {
        requiresOtp: true,
        tempToken: result.tempToken,
        email: result.email,
        purpose: result.purpose,
        message,
        devCode: isLocal ? result.devCode : undefined,
      },
      200
    );
  } catch (error) {
    next(error);
  }
}

/**
 * Login: Zero-CAPTCHA bot guards, per-account brute-force lockout, direct session,
 * and non-blocking Version B alert email on new device or new IP.
 * (Turnstile intentionally kept disabled on /login to prevent verification loops.)
 */
export async function login(req, res, next) {
  const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
  const { email, password, website, formLoadedAt } = req.body;

  try {
    validateLoginBotGuards({ website, formLoadedAt });
    await assertAccountNotLocked(email);

    const { user, sessionToken, expiresAt } = await loginUser({
      email,
      password,
    });

    await clearLoginFailures({ clientIp, email });
    setSessionCookie(res, sessionToken, expiresAt);

    // Fire-and-forget security notification on unrecognized device/IP (never blocks sign-in)
    void notifyIfUnrecognizedLogin({
      user,
      ipAddress: clientIp,
      userAgent: req.headers["user-agent"],
    });

    const hasWorkspace = Boolean(user.memberships && user.memberships.length > 0);
    const redirectTo = hasWorkspace ? "/app" : "/app/onboarding";

    return successResponse(res, {
      message: "Connexion réussie.",
      user: formatPublicUser(user),
      hasWorkspace,
      redirectTo,
    });
  } catch (error) {
    if (
      error instanceof AuthError &&
      (error.code === "BOT_DETECTED" ||
        error.code === "BOT_TIMING" ||
        error.code === "ACCOUNT_TEMPORARILY_LOCKED")
    ) {
      return next(error);
    }

    await recordLoginFailure({ clientIp, email }).catch(() => {});
    return next(error);
  }
}

/**
 * Step 2: Verify OTP and establish definitive session
 */
export async function verifyOtp(req, res, next) {
  try {
    const { tempToken, otp, purpose } = req.body;
    const { user, sessionToken, expiresAt } = await finalizeAuthWithOtp({
      tempToken,
      otp,
      purpose,
    });

    // Set definitive HttpOnly session cookie
    setSessionCookie(res, sessionToken, expiresAt);

    const hasWorkspace = Boolean(user.memberships && user.memberships.length > 0);
    const redirectTo = hasWorkspace ? "/app" : "/app/onboarding";

    return successResponse(res, {
      message: "Authentification réussie.",
      user: formatPublicUser(user),
      hasWorkspace,
      redirectTo,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Resend OTP code
 */
export async function resendOtp(req, res, next) {
  try {
    const { tempToken, purpose } = req.body;
    const result = await resendAuthOtp({
      tempToken,
      purpose,
    });

    const isLocal = env.FRONTEND_URL.includes("localhost") || env.FRONTEND_URL.includes("127.0.0.1");
    let message = "Un nouveau code de vérification a été envoyé par email.";
    if (result.devCode && isLocal) {
      message = `Service d'email indisponible en local. Utilisez ce nouveau code OTP de test : ${result.devCode}`;
    }

    return successResponse(res, {
      message,
      tempToken: result.tempToken,
      expiresAt: result.expiresAt,
      devCode: isLocal ? result.devCode : undefined,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Google OAuth Direct Login/Register
 */
export async function googleAuth(req, res, next) {
  try {
    let { credential, mode } = req.body;

    // Protection anti-désynchronisation SPA : si la requête provient de /login, forcer mode = "login"
    const referer = req.headers.referer || "";
    if (referer.includes("/login")) {
      mode = "login";
    } else if (referer.includes("/register")) {
      mode = "register";
    }

    const { user, sessionToken, expiresAt, isNewUser } = await authenticateWithGoogle(credential, mode);

    setSessionCookie(res, sessionToken, expiresAt);

    if (!isNewUser) {
      void notifyIfUnrecognizedLogin({
        user,
        ipAddress: req.ip || req.socket?.remoteAddress || "unknown",
        userAgent: req.headers["user-agent"],
      });
    }

    const hasWorkspace = Boolean(user.memberships && user.memberships.length > 0);
    const redirectTo = hasWorkspace ? "/app" : "/app/onboarding";

    return successResponse(
      res,
      {
        message: isNewUser
          ? "Compte créé avec succès via Google."
          : "Connexion réussie via Google.",
        user: formatPublicUser(user),
        isNewUser,
        hasWorkspace,
        redirectTo,
      },
      isNewUser ? 201 : 200
    );
  } catch (error) {
    if (error instanceof AuthError && (error.code === "ACCOUNT_ALREADY_EXISTS" || error.code === "USER_NOT_FOUND")) {
      return res.status(409).json({
        success: false,
        message: NEUTRAL_AUTH_ERROR_MESSAGE,
        ...(process.env.NODE_ENV === "test" && error.code ? { code: error.code } : {}),
      });
    }
    next(error);
  }
}

/**
 * Logout
 */
export async function logout(req, res, next) {
  try {
    const sessionToken = req.sessionToken;
    const userId = req.user?.id || null;
    if (sessionToken) {
      const [_, presenceRevokeRes, activeWsIds] = await Promise.all([
        logoutUser(sessionToken),
        revokeSessionPresence(sessionToken).catch(() => ({ affectedWorkspaces: [] })),
        consumeSessionActiveWorkspaces(sessionToken).catch(() => []),
      ]);

      const wsIdsToAudit = new Set([
        ...(activeWsIds || []),
        ...((presenceRevokeRes?.affectedWorkspaces || []).map((w) => w.workspaceId)),
      ]);

      if (userId && wsIdsToAudit.size > 0) {
        const clientIp = req.ip || req.socket?.remoteAddress || null;
        const userAgent = req.headers["user-agent"] || null;
        const sessionHash = hashSessionToken(sessionToken);
        const activeMemberships = await prisma.membership
          .findMany({
            where: { userId, workspaceId: { in: Array.from(wsIdsToAudit) }, status: "ACTIVE" },
            select: { workspaceId: true },
          })
          .catch(() => []);

        for (const m of activeMemberships) {
          await recordWorkspaceActivitySafe(prisma, {
            workspaceId: m.workspaceId,
            userId,
            actorType: "HUMAN",
            category: "AUTH",
            action: AUDIT_ACTIONS.WORKSPACE_SESSION_ENDED,
            entityType: "SESSION",
            entityId: sessionHash,
            severity: "INFO",
            retentionClass: "OPERATIONAL",
            source: "WEB_APP",
            ipAddress: clientIp,
            userAgent,
            idempotencyKey: `ws-sess-end:${sessionHash}:${m.workspaceId}`,
          });

          const hadPresence = (presenceRevokeRes?.affectedWorkspaces || []).some(
            (w) => w.workspaceId === m.workspaceId
          );
          if (hadPresence) {
            const remaining = await getUserPresence({ workspaceId: m.workspaceId, userId }).catch(() => null);
            if (remaining?.state === "OFFLINE") {
              await recordWorkspaceActivitySafe(prisma, {
                workspaceId: m.workspaceId,
                userId,
                actorType: "HUMAN",
                category: "PRESENCE",
                action: AUDIT_ACTIONS.PRESENCE_OFFLINE_EXPLICIT,
                entityType: "AGENT_PROFILE",
                entityId: `${m.workspaceId}:${userId}`,
                severity: "INFO",
                retentionClass: "OPERATIONAL",
                source: "WEB_APP",
                previousValue: { state: "ONLINE" },
                newValue: { state: "OFFLINE" },
                details: { reason: "EXPLICIT_LOGOUT" },
              });
            }
          }
        }
      }
    }

    clearSessionCookie(res);

    return successResponse(res, {
      message: "Déconnexion réussie.",
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Get current session user profile
 */
export async function me(req, res, next) {
  try {
    if (!req.user) {
      return res.status(200).json({
        authenticated: false,
      });
    }

    const hasWorkspace = Boolean(req.user.memberships && req.user.memberships.length > 0);
    const redirectTo = hasWorkspace ? "/app" : "/app/onboarding";

    return res.status(200).json({
      authenticated: true,
      user: formatPublicUser(req.user),
      hasWorkspace,
      redirectTo,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Public Google Client ID endpoint
 */
export async function getGoogleConfig(req, res) {
  return res.status(200).json({
    clientId: env.GOOGLE_CLIENT_ID || "",
  });
}

/**
 * Public Cloudflare Turnstile Site Key endpoint (safe, no secret)
 */
export async function getTurnstileConfig(req, res) {
  return res.status(200).json({
    siteKey: env.TURNSTILE_SITE_KEY || "",
  });
}

