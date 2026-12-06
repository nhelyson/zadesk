import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

/**
 * Erreur spécifique levée lors d'un dépassement de quota (HTTP 429).
 */
export class RateLimitError extends Error {
  constructor(message = "Quota Zavu atteint", retryAfterMs = 60000) {
    super(message);
    this.name = "RateLimitError";
    this.status = 429;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Extrait et parse le délai de réessai depuis l'en-tête HTTP Retry-After.
 * @param {Response} response
 * @returns {number} Délai en millisecondes
 */
export function parseRetryAfter(response) {
  const header = response?.headers?.get?.("retry-after");
  if (!header) return 60000;
  const parsedSeconds = parseInt(header, 10);
  if (!isNaN(parsedSeconds) && parsedSeconds > 0) {
    return parsedSeconds * 1000;
  }
  const parsedDate = Date.parse(header);
  if (!isNaN(parsedDate) && parsedDate > Date.now()) {
    return parsedDate - Date.now();
  }
  return 60000;
}

/**
 * Mask email for secure logging (e.g. jo***@domain.com)
 */
export function maskEmail(email) {
  if (!email || typeof email !== "string") return "***";
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const maskedLocal = local.length <= 2 ? local : `${local.slice(0, 2)}***`;
  return `${maskedLocal}@${domain}`;
}

/**
 * Détecte les adresses email factices ou réservées aux tests (.local, .test, etc.)
 * afin d'éviter d'envoyer de faux rebonds vers notre fournisseur de production.
 */
function isBlockedTestRecipient(email) {
  if (!email || typeof email !== "string") return true;
  const domain = email.toLowerCase().trim().split("@")[1] || "";
  if (!domain || !domain.includes(".")) return true;
  if (
    domain.endsWith(".local") ||
    domain.endsWith(".test") ||
    domain.endsWith(".invalid") ||
    domain.endsWith(".example") ||
    domain === "example.com" ||
    domain.endsWith("zadesk-test.com") ||
    domain.endsWith("zalisk-test.com") ||
    domain.endsWith("test.zadesk.com")
  ) {
    return true;
  }
  return false;
}

/**
 * Expédie un email transactionnel via Resend (prioritaire si RESEND_API_KEY est défini)
 * ou Zavu en repli. Gère aussi les simulations déterministes en NODE_ENV=test.
 */
async function dispatchTransactionalEmail({
  to,
  subject,
  text,
  logTag = "EMAIL",
  allowSimulations = [],
  testSuccessData = { simulated: true },
}) {
  if (process.env.NODE_ENV === "test") {
    if (allowSimulations.includes(429) && to.includes("simulate-429")) {
      const retryAfterMs = logTag === "Invitation" ? 45000 : 30000;
      return {
        success: false,
        status: 429,
        temporary: true,
        retryAfterMs,
        error: "Quota Zavu atteint (Simulation HTTP 429)",
      };
    }
    if (allowSimulations.includes(500) && to.includes("simulate-500")) {
      return {
        success: false,
        status: 500,
        temporary: true,
        error: "Erreur serveur Zavu (Simulation HTTP 500)",
      };
    }
    if (allowSimulations.includes(400) && to.includes("simulate-400")) {
      return {
        success: false,
        status: 400,
        temporary: false,
        error: "Requête invalide Zavu (Simulation HTTP 400)",
      };
    }
    logger.info(`[EMAIL:TEST] Envoi ${logTag} simulé en suite de test (${maskEmail(to)})`);
    return {
      success: true,
      status: 200,
      data: testSuccessData,
    };
  }

  if (isBlockedTestRecipient(to)) {
    logger.warn(`[EMAIL:GUARD] Envoi externe bloqué pour adresse de test/locale (${maskEmail(to)})`);
    return {
      success: false,
      status: 400,
      temporary: false,
      error: "Adresse email de test ou locale non routable.",
    };
  }

  const useResend = Boolean(env.RESEND_API_KEY);
  const useZavu = Boolean(env.ZAVUDEV_API_KEY);

  if (!useResend && !useZavu) {
    logger.warn("[EMAIL] Aucun fournisseur email configuré (RESEND_API_KEY / ZAVUDEV_API_KEY absents)");
    return {
      success: false,
      status: 500,
      temporary: true,
      error: "Service d'envoi d'email non configuré.",
    };
  }

  const providerName = useResend ? "RESEND" : "ZAVU";
  const url = useResend ? "https://api.resend.com/emails" : "https://api.zavu.dev/v1/messages";
  const headers = useResend
    ? {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
      }
    : {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.ZAVUDEV_API_KEY}`,
        "Zavu-Sender": env.ZAVU_SENDER_ID || "kd7a0za0kdsrc381rvnfp3nszd8ds0c6",
      };

  const payload = useResend
    ? {
        from: env.EMAIL_FROM || "Zalisk <noreply@backup-sev.online>",
        to: [to],
        subject,
        text,
      }
    : {
        to,
        channel: "email",
        subject,
        text,
      };

  logger.info(`[${providerName}] Dispatching ${logTag} to ${maskEmail(to)}`);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    logger.info(`[${providerName}] ${logTag} response status: ${response.status}`);

    const isSuccess = response.ok || response.status === 200 || response.status === 201 || response.status === 202;

    if (!isSuccess) {
      const errorJson = await response.json().catch(() => ({}));
      const errorMsg = errorJson.message || errorJson.error || `HTTP ${response.status}`;
      logger.error(`[${providerName}] ${logTag} failed (HTTP ${response.status}): ${errorMsg}`);

      if (response.status === 429) {
        const retryAfterMs = parseRetryAfter(response);
        logger.warn(`[${providerName}:QUOTA] Quota atteint (HTTP 429). Retry-After: ${retryAfterMs}ms`);
        return {
          success: false,
          status: 429,
          temporary: true,
          retryAfterMs,
          error: "Quota d'envoi atteint (HTTP 429)",
        };
      }

      return {
        success: false,
        status: response.status,
        temporary: response.status >= 500,
        error: `Erreur du service d'email (${errorMsg})`,
      };
    }

    const result = await response.json().catch(() => ({}));
    logger.info(`[${providerName}] ${logTag} accepted successfully`);
    return {
      success: true,
      status: response.status,
      data: result,
    };
  } catch (error) {
    logger.error(`[${providerName}] Network error during ${logTag}: ${error.message}`);
    return {
      success: false,
      status: 500,
      temporary: true,
      error: "Erreur de connexion avec le service d'envoi d'email.",
    };
  }
}

/**
 * Send an OTP verification email
 */
export async function sendOtpEmail({ to, otpCode, purpose = "LOGIN", firstName = "" }) {
  if (!to || !otpCode) {
    throw new Error("L'adresse email et le code OTP sont obligatoires pour l'envoi.");
  }

  const expirationMinutes = env.OTP_EXPIRATION_MINUTES || 15;
  const greeting = firstName ? `Bonjour ${firstName},` : "Bonjour,";

  let subject = "Votre code de vérification Zalisk";
  if (purpose === "REGISTRATION") {
    subject = "Confirmez votre inscription sur Zalisk";
  } else if (purpose === "PASSWORD_RESET") {
    subject = "Réinitialisation de votre mot de passe Zalisk";
  }

  const textBody = `${greeting}\n\nVotre code de vérification Zalisk est :\n\n${otpCode}\n\nCe code expire dans ${expirationMinutes} minutes.\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez simplement cet email.\n\nL'équipe Zalisk\nhttps://zalisk.com`;

  logger.info(`[OTP] Sending email to ${maskEmail(to)} (${purpose})`);

  return dispatchTransactionalEmail({
    to,
    subject,
    text: textBody,
    logTag: "OTP",
    allowSimulations: [429],
    testSuccessData: { simulated: true, devCode: otpCode },
  });
}

/**
 * Send a Workspace invitation email
 */
export async function sendInvitationEmail({
  to,
  inviterName = "Un administrateur",
  workspaceName = "Zalisk",
  inviteLink,
  role = "AGENT",
}) {
  if (!to || !inviteLink) {
    throw new Error("L'adresse email et le lien d'invitation sont obligatoires.");
  }

  const subject = `Invitation à rejoindre l'espace « ${workspaceName} » sur Zalisk`;
  const textBody = `Bonjour,\n\n${inviterName} vous invite à rejoindre l'espace « ${workspaceName} » sur Zalisk en tant que ${role}.\n\nPour accepter cette invitation et configurer votre accès, veuillez cliquer sur le lien suivant :\n\n${inviteLink}\n\nCe lien est sécurisé et valable pour une durée limitée.\n\nSi vous ne vous attendiez pas à cette invitation, vous pouvez ignorer cet email.\n\nL'équipe Zalisk\nhttps://zalisk.com`;

  logger.info(`[Invitation] Sending email to ${maskEmail(to)} for workspace "${workspaceName}"`);

  return dispatchTransactionalEmail({
    to,
    subject,
    text: textBody,
    logTag: "Invitation",
    allowSimulations: [429, 500, 400],
  });
}

/**
 * Send a conversation alert email (customer reply or agent incoming message fallback)
 */
export async function sendNotificationAlertEmail({
  to,
  subject,
  heading,
  body,
  ctaLabel = "Ouvrir la conversation",
  ctaUrl,
  workspaceName = "Zalisk",
}) {
  if (!to || !subject || !body) {
    return { success: false, status: 400, temporary: false, error: "Paramètres email incomplets." };
  }

  const textLines = [
    heading || subject,
    "",
    body,
    "",
    ctaUrl ? `${ctaLabel} : ${ctaUrl}` : "",
    "",
    `— ${workspaceName} via Zalisk`,
  ].filter((line) => line !== undefined);

  return dispatchTransactionalEmail({
    to,
    subject,
    text: textLines.join("\n"),
    logTag: "NotificationAlert",
  });
}

/**
 * Send a security alert email on unrecognized login (new device / new IP).
 * Non-blocking: HTTP 429 / missing API key / network errors never prevent sign-in.
 */
export async function sendLoginAlertEmail({
  to,
  firstName = "",
  ipAddress = "Inconnue",
  deviceLabel = "Navigateur web",
  isFirstLogin = false,
  loginAt = new Date(),
}) {
  if (!to) {
    return { success: false, status: 400, temporary: false, error: "Adresse email manquante." };
  }

  const greeting = firstName ? `Bonjour ${firstName},` : "Bonjour,";
  const formattedDate = loginAt.toLocaleString("fr-FR", {
    dateStyle: "long",
    timeStyle: "short",
  });

  const subject = isFirstLogin
    ? "Première connexion à votre compte Zalisk"
    : "Nouvelle connexion détectée sur votre compte Zalisk";

  const intro = isFirstLogin
    ? "Une première connexion à votre compte Zalisk vient d'être effectuée."
    : "Une connexion depuis un nouvel appareil ou une nouvelle adresse IP vient d'être détectée sur votre compte Zalisk.";

  const resetUrl = `${env.FRONTEND_URL.replace(/\/$/, "")}/forgot-password`;
  const textBody = [
    greeting,
    "",
    intro,
    "",
    `Date et heure : ${formattedDate}`,
    `Appareil : ${deviceLabel}`,
    `Adresse IP : ${ipAddress}`,
    "",
    `S'il s'agissait bien de vous, aucune action n'est requise.`,
    `Sinon, sécurisez immédiatement votre compte en changeant votre mot de passe : ${resetUrl}`,
    "",
    "L'équipe Zalisk",
  ].join("\n");

  return sendNotificationAlertEmail({
    to,
    subject,
    heading: subject,
    body: textBody,
    workspaceName: "Sécurité Zalisk",
  });
}
