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
  html = null,
  attachments = null,
  replyTo = null,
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
        ...(html ? { html } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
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

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatEmailAddressLine(address, city) {
  const a = String(address || "").trim();
  const c = String(city || "").trim();
  if (!a) return c;
  if (!c || a.toLowerCase().includes(c.toLowerCase())) return a;
  return `${a}, ${c}`;
}

/**
 * Sends a rich, SaaS-grade HTML + plain-text customer ticket email via Resend
 * with structured ticket card, inline CID QR code PNG, agency block, and optional 1-click CSAT rating bar.
 */
export async function sendTicketCustomerEmail({
  to,
  subject,
  companyName = "Service Client",
  companySupportEmail = null,
  companySupportPhone = null,
  companyOpeningHours = null,
  customerName = "",
  eventHeadline,
  introText,
  ticketReference,
  ticketTitle,
  statusLabel,
  handlingModeLabel,
  openedAtLabel = null,
  highlightLabel = null,
  highlightText = null,
  deadlineText = null,
  agency = null,
  trackingUrl = null,
  ctaLabel = "Suivre mon dossier",
  qrPngBuffer = null,
  showCsatBlock = false,
  plainTextLines = [],
}) {
  if (!to || !subject) {
    return { success: false, status: 400, temporary: false, error: "Paramètres email ticket incomplets." };
  }

  const safeCompany = escapeHtml(companyName);
  const safeGreeting = escapeHtml(customerName ? `Bonjour ${customerName},` : "Bonjour,");
  const initials = escapeHtml(
    String(companyName || "Z")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase())
      .join("") || "Z"
  );

  const hasQr = Boolean(qrPngBuffer && Buffer.isBuffer(qrPngBuffer) && qrPngBuffer.length > 0);
  const attachments = hasQr
    ? [
        {
          filename: `qr-${String(ticketReference || "dossier").replace(/[^a-zA-Z0-9_-]/g, "")}.png`,
          content: qrPngBuffer.toString("base64"),
          content_id: "ticket-qr",
        },
      ]
    : [];

  const agencyAddress = agency ? formatEmailAddressLine(agency.address, agency.city) : "";
  const agencyBlockHtml = agency
    ? `
      <tr>
        <td style="padding:16px 0 0 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF8;border:1px solid #E5E4DF;border-radius:10px;">
            <tr>
              <td style="padding:16px 18px;">
                <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#6B7280;margin-bottom:4px;">Agence prévue</div>
                <div style="font-size:14px;font-weight:700;color:#0D1B3D;margin-bottom:4px;">${escapeHtml(agency.name)}</div>
                ${agencyAddress ? `<div style="font-size:13px;color:#4B5563;line-height:1.5;">${escapeHtml(agencyAddress)}</div>` : ""}
                ${agency.openingHours ? `<div style="font-size:12px;color:#6B7280;margin-top:4px;">Horaires : ${escapeHtml(agency.openingHours)}</div>` : ""}
                ${agency.phone ? `<div style="font-size:12px;color:#4B5563;margin-top:2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">Tél. ${escapeHtml(agency.phone)}</div>` : ""}
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : "";

  const highlightBlockHtml = highlightText
    ? `
      <tr>
        <td style="padding:16px 0 0 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF8;border-left:3px solid #0D1B3D;border-top:1px solid #E5E4DF;border-right:1px solid #E5E4DF;border-bottom:1px solid #E5E4DF;border-radius:8px;">
            <tr>
              <td style="padding:14px 16px;">
                ${highlightLabel ? `<div style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#6B7280;margin-bottom:6px;">${escapeHtml(highlightLabel)}</div>` : ""}
                <div style="font-size:14px;color:#0D1B3D;line-height:1.55;white-space:pre-line;">${escapeHtml(highlightText)}</div>
                ${deadlineText ? `<div style="font-size:12px;color:#4B5563;margin-top:10px;">Sans retour de votre part, clôture automatique prévue le <strong style="color:#0D1B3D;">${escapeHtml(deadlineText)}</strong>.</div>` : ""}
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : "";

  const qrBlockHtml = hasQr
    ? `
      <tr>
        <td style="padding:20px 0 0 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px dashed #D8D6CE;">
            <tr>
              <td align="center" style="padding:20px 16px 4px 16px;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#6B7280;margin-bottom:10px;">Pass QR d'accueil &amp; référence dossier</div>
                <div style="display:inline-block;padding:10px;background-color:#FFFFFF;border:1px solid #E5E4DF;border-radius:12px;">
                  <img src="cid:ticket-qr" width="144" height="144" alt="QR code du dossier ${escapeHtml(ticketReference)}" style="display:block;width:144px;height:144px;border:0;" />
                </div>
                <div style="margin-top:10px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;font-weight:700;color:#0D1B3D;letter-spacing:0.04em;">${escapeHtml(ticketReference)}</div>
                <div style="margin-top:4px;font-size:12px;color:#6B7280;line-height:1.45;max-width:380px;">Présentez ce QR code ou votre référence en agence ou en ligne pour reprendre votre dossier sans tout réexpliquer.</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : "";

  const buildRateUrl = (score) => {
    if (!trackingUrl) return "#";
    const sep = trackingUrl.includes("?") ? "&" : "?";
    return `${trackingUrl}${sep}rate=${score}#satisfaction`;
  };

  const csatBlockHtml =
    showCsatBlock && trackingUrl
      ? `
      <tr>
        <td style="padding:22px 0 0 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF8;border:1px solid #D8D6CE;border-radius:12px;">
            <tr>
              <td align="center" style="padding:20px 18px;">
                <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#6B7280;margin-bottom:6px;">Votre avis compte</div>
                <div style="font-size:15px;font-weight:700;color:#0D1B3D;margin-bottom:6px;">Comment évaluez-vous la prise en charge ?</div>
                <div style="font-size:12px;color:#6B7280;margin-bottom:14px;">Cliquez sur une note (1 clic suffit — aucun compte requis)</div>
                <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto;">
                  <tr>
                    ${[1, 2, 3, 4, 5]
                      .map(
                        (n) => `
                      <td style="padding:0 4px;">
                        <a href="${escapeHtml(buildRateUrl(n))}" style="display:inline-block;width:42px;height:42px;line-height:42px;text-align:center;border-radius:10px;background-color:#FFFFFF;border:1px solid #D8D6CE;color:#0D1B3D;font-size:15px;font-weight:700;text-decoration:none;">${n}</a>
                      </td>`
                      )
                      .join("")}
                  </tr>
                </table>
                <table role="presentation" width="250" cellpadding="0" cellspacing="0" style="margin:8px auto 0 auto;">
                  <tr>
                    <td align="left" style="font-size:11px;color:#6B7280;">Insatisfait</td>
                    <td align="right" style="font-size:11px;color:#6B7280;">Très satisfait</td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
      : "";

  const ctaBlockHtml = trackingUrl
    ? `
      <tr>
        <td align="center" style="padding:24px 0 4px 0;">
          <a href="${escapeHtml(trackingUrl)}" style="display:inline-block;background-color:#0D1B3D;color:#FFFFFF;font-size:14px;font-weight:600;text-decoration:none;padding:12px 26px;border-radius:10px;">${escapeHtml(ctaLabel)}</a>
        </td>
      </tr>`
    : "";

  const contactBits = [
    companySupportPhone ? `Tél. ${escapeHtml(companySupportPhone)}` : null,
    companySupportEmail ? escapeHtml(companySupportEmail) : null,
    companyOpeningHours ? escapeHtml(companyOpeningHours) : null,
  ].filter(Boolean);

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F4F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0D1B3D;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F4F0;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E5E4DF;border-radius:14px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="padding:20px 26px;border-bottom:1px solid #ECEBE6;background-color:#FFFFFF;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td width="40" valign="middle">
                    <div style="width:36px;height:36px;line-height:36px;text-align:center;border-radius:9px;background-color:#0D1B3D;color:#FFFFFF;font-size:13px;font-weight:700;">${initials}</div>
                  </td>
                  <td valign="middle" style="padding-left:12px;">
                    <div style="font-size:15px;font-weight:700;color:#0D1B3D;line-height:1.2;">${safeCompany}</div>
                    <div style="font-size:12px;color:#6B7280;margin-top:2px;">Espace de suivi client</div>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;padding:4px 10px;border-radius:6px;background-color:#F5F4F0;border:1px solid #E5E4DF;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;font-weight:700;color:#0D1B3D;">${escapeHtml(ticketReference)}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:26px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size:14px;color:#4B5563;padding-bottom:6px;">${safeGreeting}</td>
                </tr>
                <tr>
                  <td style="font-size:20px;font-weight:700;color:#0D1B3D;line-height:1.3;padding-bottom:10px;">${escapeHtml(eventHeadline)}</td>
                </tr>
                <tr>
                  <td style="font-size:14px;color:#374151;line-height:1.6;padding-bottom:18px;">${escapeHtml(introText)}</td>
                </tr>

                <!-- Ticket Summary Card -->
                <tr>
                  <td>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FAFAF8;border:1px solid #E5E4DF;border-radius:10px;">
                      <tr>
                        <td style="padding:16px 18px;">
                          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                            <tr>
                              <td valign="top">
                                <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#6B7280;margin-bottom:4px;">Objet du dossier</div>
                                <div style="font-size:15px;font-weight:700;color:#0D1B3D;line-height:1.35;">${escapeHtml(ticketTitle)}</div>
                              </td>
                              <td align="right" valign="top" style="padding-left:12px;white-space:nowrap;">
                                <span style="display:inline-block;padding:4px 10px;border-radius:6px;background-color:#0D1B3D;color:#FFFFFF;font-size:11px;font-weight:600;">${escapeHtml(statusLabel)}</span>
                              </td>
                            </tr>
                          </table>
                          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;padding-top:12px;border-top:1px solid #ECEBE6;">
                            <tr>
                              <td style="font-size:12px;color:#6B7280;">
                                Mode : <strong style="color:#0D1B3D;">${escapeHtml(handlingModeLabel)}</strong>
                                ${openedAtLabel ? ` &nbsp;·&nbsp; Ouvert le <strong style="color:#0D1B3D;">${escapeHtml(openedAtLabel)}</strong>` : ""}
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                ${highlightBlockHtml}
                ${agencyBlockHtml}
                ${csatBlockHtml}
                ${ctaBlockHtml}
                ${qrBlockHtml}
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:18px 26px;background-color:#FAFAF8;border-top:1px solid #ECEBE6;font-size:12px;color:#6B7280;line-height:1.5;">
              <div style="font-weight:600;color:#0D1B3D;margin-bottom:2px;">${safeCompany}</div>
              ${contactBits.length > 0 ? `<div>${contactBits.join(" · ")}</div>` : ""}
              <div style="margin-top:6px;font-size:11px;color:#9CA3AF;">Lien personnel sécurisé · Aucune création de compte requise · Propulsé par Zalisk</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textBody = [
    customerName ? `Bonjour ${customerName},` : "Bonjour,",
    "",
    eventHeadline,
    introText,
    "",
    `Référence : ${ticketReference}`,
    `Objet : ${ticketTitle}`,
    `Statut : ${statusLabel}`,
    `Mode de traitement : ${handlingModeLabel}`,
    ...(plainTextLines || []),
    ...(trackingUrl ? ["", `${ctaLabel} : ${trackingUrl}`] : []),
    ...(showCsatBlock && trackingUrl
      ? ["", `Évaluer la prise en charge (1 à 5) : ${trackingUrl}#satisfaction`]
      : []),
    "",
    `— ${companyName}`,
  ]
    .filter((l) => l !== null && l !== undefined)
    .join("\n");

  return dispatchTransactionalEmail({
    to,
    subject,
    text: textBody,
    html,
    attachments,
    replyTo: companySupportEmail || undefined,
    logTag: "TicketCustomerEmail",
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
