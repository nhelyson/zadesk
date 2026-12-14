import { sendSuccess, sendError } from "../utils/response.js";
import {
  getPublicTicketTracking,
  postPublicTicketReply,
  selectPublicTicketAgency,
  confirmPublicTicketResolution,
  contestPublicTicketResolution,
  getPublicTicketAttachmentFile,
  submitPublicTicketSatisfaction,
  updatePublicTicketContactEmail,
  getPublicTicketQrPngBuffer,
} from "../services/ticketLifecycleService.js";

function extractToken(req) {
  return req.headers["x-ticket-token"] || req.query?.t || req.query?.token || null;
}

export async function getPublicTicket(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const ticket = await getPublicTicketTracking(reference, token);
    return sendSuccess(res, { ticket });
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function replyPublicTicket(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { content, attachments } = req.body || {};
    const ticket = await postPublicTicketReply(reference, token, { content, attachments });
    return sendSuccess(res, { ticket }, "Message transmis avec succès.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function selectAgencyPublicTicket(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { establishmentId } = req.body || {};
    const ticket = await selectPublicTicketAgency(reference, token, { establishmentId });
    return sendSuccess(res, { ticket }, "Agence sélectionnée avec succès.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function confirmResolutionPublicTicket(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { feedback } = req.body || {};
    const ticket = await confirmPublicTicketResolution(reference, token, { feedback });
    return sendSuccess(res, { ticket }, "Résolution confirmée. Votre dossier est désormais clôturé.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function contestResolutionPublicTicket(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { reason } = req.body || {};
    const ticket = await contestPublicTicketResolution(reference, token, { reason });
    return sendSuccess(res, { ticket }, "Contestation enregistrée. Votre dossier a été rouvert.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getPublicTicketAttachment(req, res, next) {
  try {
    const { reference, fileName } = req.params;
    const token = extractToken(req);
    const filePath = await getPublicTicketAttachmentFile(reference, token, fileName);
    return res.sendFile(filePath);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function ratePublicTicketSatisfaction(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { score, tags, comment, source } = req.body || {};
    const ticket = await submitPublicTicketSatisfaction(reference, token, {
      score,
      tags,
      comment,
      source,
    });
    return sendSuccess(res, { ticket }, "Merci pour votre évaluation.");
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function updateContactEmailPublicTicket(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { email } = req.body || {};
    const ticket = await updatePublicTicketContactEmail(reference, token, { email });
    return sendSuccess(
      res,
      { ticket },
      "Adresse e-mail enregistrée. Votre fiche dossier et votre QR code viennent d'être envoyés."
    );
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}

export async function getPublicTicketQrPng(req, res, next) {
  try {
    const { reference } = req.params;
    const token = extractToken(req);
    const { buffer } = await getPublicTicketQrPngBuffer(reference, token);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "private, max-age=300");
    return res.send(buffer);
  } catch (error) {
    if (error.status) return sendError(res, error.message, error.status);
    next(error);
  }
}
