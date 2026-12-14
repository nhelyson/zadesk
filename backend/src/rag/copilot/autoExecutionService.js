import { prisma } from "../../lib/prisma.js";
import { env } from "../../config/env.js";
import { getRagDb } from "../../config/mongoRag.js";
import { cacheService } from "../../cache/cacheService.js";
import { logger } from "../../utils/logger.js";
import { invalidateWorkspaceDataCache } from "../../services/workspaceService.js";
import {
  assignConversation,
  runWithWorkspaceAssignmentLock,
} from "../../services/assignmentEngine.js";
import {
  PULSE_EVENT_TYPES,
  publishPublicChatEvent,
  publishPulseEvent,
} from "../../services/pulseEventService.js";
import {
  NOTIFICATION_TYPES,
  createAndDispatchNotification,
} from "../../services/notificationService.js";
import {
  AUDIT_ACTIONS,
  recordWorkspaceActivitySafe,
} from "../../services/activityAuditService.js";
import {
  DEFAULT_AI_AUTOMATION_CONFIG,
  getWorkspaceAiAutomationConfig,
} from "../../services/aiAutomationConfigService.js";
import {
  buildStructuredHandoffSummary,
  proposeHandoffToCandidate,
  recordAiConversationActivity,
} from "../../services/aiSupervisionService.js";
import {
  COPILOT_AUTONOMY_MODES,
  RAG_GENERATION_CONFIG,
  RAG_DECISION_STATUS,
} from "../ragConfig.js";
import { sanitizeClientFacingReply, validateCommercialAndFactualClaims } from "../groundingValidator.js";
import { detectExplicitHumanRequest, evaluateExecutionDirective } from "./autonomyPolicy.js";
import { copilotRepository } from "./copilotRepository.js";

export { detectExplicitHumanRequest };

const AI_SENDER_NAME = "Assistant Zalisk";

function normalizeForMatch(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strips serialized attachment / reply metadata comments from stored ConversationMessage content.
 */
export function stripMessageMetadataComments(rawContent) {
  return String(rawContent || "")
    .replace(/\n?<!--ZALISK_ATTACHMENTS:[\s\S]*?-->\s*/g, "")
    .replace(/\n?<!--ZALISK_REPLY:[\s\S]*?-->\s*/g, "")
    .trim();
}

/**
 * Builds a clean deterministic fallback Handoff Summary if Cloudflare Workers AI
 * is unavailable or times out — guaranteeing advisors ALWAYS receive an actionable brief.
 */
export function buildFallbackHandoffSummary({
  customerMessage = "",
  recentMessages = [],
  demandSummary = null,
  visionAttachments = [],
  handoffReasonLabel = "Relais conseiller requis",
}) {
  const customerTexts = [];
  for (const m of recentMessages || []) {
    if (String(m?.senderType || "").toUpperCase() === "CUSTOMER") {
      const clean = stripMessageMetadataComments(m?.content || m?.text || "");
      if (clean) customerTexts.push(clean);
    }
  }
  const latestClean = stripMessageMetadataComments(customerMessage);
  if (latestClean && !customerTexts.includes(latestClean)) {
    customerTexts.push(latestClean);
  }

  const firstDemand =
    customerTexts[0] ||
    demandSummary?.intentLabel ||
    "Demande client nécessitant une prise en charge humaine.";

  const collected = [];
  if (customerTexts.length > 1) {
    collected.push(`Précisions client : « ${customerTexts.slice(1).join(" / ").slice(0, 220)} »`);
  }
  if (Array.isArray(demandSummary?.keyPoints) && demandSummary.keyPoints.length > 0) {
    collected.push(...demandSummary.keyPoints.slice(0, 3));
  }
  for (const va of visionAttachments || []) {
    if (va?.summary) {
      collected.push(`Pièce jointe (${va.fileName || "fichier"}) : ${va.summary}`);
    }
  }

  const collectedLine =
    collected.length > 0
      ? [...new Set(collected)].slice(0, 4).join(" · ")
      : "Aucun élément complémentaire structuré collecté.";

  const recommendedAction =
    visionAttachments?.some((v) => v?.isPaymentDocument)
      ? "Vérifier la preuve de paiement dans le système comptable avant toute confirmation."
      : "Prendre le relais directement avec le client à partir des éléments ci-dessus.";

  return [
    `• Motif de la demande : ${firstDemand.slice(0, 180)}`,
    `• Problème rencontré : ${demandSummary?.intentLabel || handoffReasonLabel}`,
    `• Informations déjà communiquées : ${collectedLine.slice(0, 260)}`,
    `• Action humaine attendue : ${recommendedAction}`,
  ].join("\n");
}

/**
 * Generates a concise structured French Handoff Summary via Cloudflare Llama 3.3
 * combining the customer's initial issue, any Option A diagnostic reply, and attachments.
 */
export async function generateHandoffSummary(
  {
    customerMessage = "",
    recentMessages = [],
    demandSummary = null,
    visionAttachments = [],
    handoffReasonLabel = "Relais conseiller requis",
    customerName = "Client",
  },
  deps = {}
) {
  const accountId = deps.accountId ?? env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = deps.apiToken ?? env.CLOUDFLARE_API_TOKEN;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;

  if (typeof deps.generateHandoffSummaryFn === "function") {
    return deps.generateHandoffSummaryFn({
      customerMessage,
      recentMessages,
      demandSummary,
      visionAttachments,
      handoffReasonLabel,
      customerName,
    });
  }

  const fallback = buildFallbackHandoffSummary({
    customerMessage,
    recentMessages,
    demandSummary,
    visionAttachments,
    handoffReasonLabel,
  });

  if (!accountId || !apiToken || typeof fetchImpl !== "function") {
    return fallback;
  }

  const transcriptLines = [];
  for (const m of (recentMessages || []).slice(-8)) {
    const clean = stripMessageMetadataComments(m?.content || m?.text || "");
    if (!clean) continue;
    const roleLabel =
      m.senderType === "CUSTOMER"
        ? `Client (${customerName || "Client"})`
        : m.senderType === "AI"
          ? "Assistant IA"
          : "Conseiller";
    transcriptLines.push(`${roleLabel} : ${clean.slice(0, 280)}`);
  }
  const cleanLatest = stripMessageMetadataComments(customerMessage);
  if (cleanLatest && !transcriptLines.some((l) => l.includes(cleanLatest.slice(0, 80)))) {
    transcriptLines.push(`Client (${customerName || "Client"}) : ${cleanLatest.slice(0, 280)}`);
  }

  const attachmentLines = (visionAttachments || [])
    .slice(0, 3)
    .map(
      (va) =>
        `- ${va.fileName || "Pièce jointe"} (${va.documentType || "DOCUMENT"}) : ${va.summary || "Analysée"}`
    );

  const systemPrompt = [
    "Tu es un assistant interne pour une équipe de support client.",
    "Ta mission : rédiger un résumé de transfert ultra-concis, 100 % factuel et directement exploitable pour le conseiller humain qui reprend la conversation.",
    "Règles strictes :",
    "- Réponds uniquement en français, en exactement 4 puces courtes commençant par « • » :",
    "  • Motif de la demande : (1 phrase résumant l'objet principal de la demande du client)",
    "  • Problème rencontré : (blocage ou situation exacte signalée par le client)",
    "  • Informations déjà communiquées : (e-mail, référence, message d'erreur, pièce jointe ou détail fourni ; si rien, écris « Aucune information complémentaire fournie »)",
    "  • Action humaine attendue : (prochaine action concrète et immédiate attendue du conseiller)",
    "- N'invente JAMAIS de donnée absente de l'échange et ne suppose JAMAIS d'intention cachée.",
    "- Ne mentionne jamais de termes techniques internes comme RAG, OCR, PostgreSQL ou MongoDB.",
    "- Maximum 550 caractères au total, aucun titre markdown, aucun bloc de code.",
  ].join("\n");

  const userPrompt = [
    `Motif du transfert : ${handoffReasonLabel}`,
    demandSummary?.intentLabel ? `Intention détectée : ${demandSummary.intentLabel}` : null,
    attachmentLines.length > 0 ? `Pièces jointes analysées :\n${attachmentLines.join("\n")}` : null,
    `Historique récent :\n${transcriptLines.join("\n") || cleanLatest}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const model = RAG_GENERATION_CONFIG.model;
  const startedAt = Date.now();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 210,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      logger.warn(
        `[AI:Cloudflare] provider=cloudflare-workers-ai taskType=HANDOFF_SUMMARY model=${model} status=ERROR httpStatus=${response.status} fallback=DETERMINISTIC_INTERNAL_BRIEF`
      );
      if (typeof deps.onSummaryTrace === "function") {
        deps.onSummaryTrace({
          provider: "cloudflare-workers-ai",
          taskType: "HANDOFF_SUMMARY",
          model,
          status: "ERROR",
          generationOrigin: "DETERMINISTIC_FALLBACK",
          latencyMs: Date.now() - startedAt,
        });
      }
      return fallback;
    }

    const payload = await response.json().catch(() => null);
    const requestId =
      response.headers?.get?.("cf-ray") ||
      response.headers?.get?.("x-request-id") ||
      payload?.result?.id ||
      null;
    const rawUsage = payload?.result?.usage || null;
    const usage = rawUsage
      ? {
          promptTokens: Number(rawUsage.prompt_tokens ?? rawUsage.promptTokens ?? 0),
          completionTokens: Number(rawUsage.completion_tokens ?? rawUsage.completionTokens ?? 0),
          totalTokens: Number(rawUsage.total_tokens ?? rawUsage.totalTokens ?? 0),
        }
      : null;
    const text = String(
      payload?.result?.response ||
        payload?.result?.choices?.[0]?.message?.content ||
        ""
    ).trim();

    if (!text || text.length < 25) {
      if (typeof deps.onSummaryTrace === "function") {
        deps.onSummaryTrace({
          provider: "cloudflare-workers-ai",
          taskType: "HANDOFF_SUMMARY",
          model,
          status: "INVALID_OUTPUT",
          generationOrigin: "DETERMINISTIC_FALLBACK",
          latencyMs: Date.now() - startedAt,
          requestId,
        });
      }
      return fallback;
    }

    const latencyMs = Date.now() - startedAt;
    logger.info(
      `[AI:Cloudflare] provider=cloudflare-workers-ai taskType=HANDOFF_SUMMARY model=${model} status=SUCCESS latencyMs=${latencyMs} requestId=${requestId || "n/a"}${usage ? ` tokens=${usage.totalTokens}` : ""}`
    );
    if (typeof deps.onSummaryTrace === "function") {
      deps.onSummaryTrace({
        provider: "cloudflare-workers-ai",
        taskType: "HANDOFF_SUMMARY",
        model,
        status: "SUCCESS",
        generationOrigin: "CLOUDFLARE_AI",
        calledAt: new Date(startedAt).toISOString(),
        latencyMs,
        usage,
        requestId,
      });
    }

    return text.slice(0, 900);
  } catch (err) {
    logger.warn(`[AutoExec] Résumé transfert Cloudflare indisponible (fallback interne): ${err.message}`);
    if (typeof deps.onSummaryTrace === "function") {
      deps.onSummaryTrace({
        provider: "cloudflare-workers-ai",
        taskType: "HANDOFF_SUMMARY",
        model,
        status: "ERROR",
        generationOrigin: "DETERMINISTIC_FALLBACK",
        latencyMs: Date.now() - startedAt,
      });
    }
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

const WAIT_CHECK_REGEX =
  /\b(vous\s+etes\s+(la|toujours\s+la)|quelqu'?un|y\s+a\s+quelqu'?un|allo|bonjour\s*\?|combien\s+de\s+temps|longtemps|toujours\s+en\s+attente|c'?est\s+long|personne\s+ne\s+repond|on\s+m'?a\s+oublie)\b/i;

export function isWaitCheckMessage(text) {
  return WAIT_CHECK_REGEX.test(normalizeForMatch(text));
}

/**
 * Determines whether a conversation is strictly in the intermediate "Active Waiting Room" phase:
 * - AI initiated a handoff (HANDOFF_PROPOSED or WAITING_ASSIGNMENT)
 * - NO human has taken over yet (assignedAgentId === null, not MANUAL_PAUSE, not HUMAN_TAKEOVER)
 * - Waiting-room acknowledgments cap (< 3) not exceeded
 */
export function isActiveWaitingRoomEligible(conversation) {
  if (!conversation) return false;
  if (!conversation.aiPaused) return false;
  if (conversation.assignedAgentId) return false;
  if (conversation.status === "RESOLVED" || conversation.status === "CLOSED") return false;
  const pausedReason = String(conversation.aiPausedReason || "").toUpperCase();
  if (pausedReason === "HUMAN_TAKEOVER" || pausedReason === "MANUAL_PAUSE") return false;
  const sup =
    conversation.aiSupervisionState && typeof conversation.aiSupervisionState === "object"
      ? conversation.aiSupervisionState
      : null;
  if (!sup) return false;
  if (sup.supervisionStatus !== "HANDOFF_PROPOSED" && sup.supervisionStatus !== "WAITING_ASSIGNMENT") {
    return false;
  }
  const ackCount = Number(sup.handoff?.waitingRoomAckCount || 0);
  if (ackCount >= 3) return false;
  return true;
}

/**
 * Generates a warm, natural, contextualized 2-sentence French transition message via Cloudflare
 * so the handoff never feels like an abrupt robotic cutoff.
 * Strictly guarded against hallucinated promises, prices, or invented wait times.
 */
export async function generateWarmHandoffCustomerMessage(
  {
    customerMessage = "",
    handoffReasonLabel = "",
    hasCandidate = false,
    hasSensitiveAttachment = false,
    hasCustomerEmail = false,
    fallbackText = "",
  },
  deps = {}
) {
  const accountId = deps.accountId ?? env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = deps.apiToken ?? env.CLOUDFLARE_API_TOKEN;
  const fetchImpl = deps.fetchImpl || globalThis.fetch;

  if (typeof deps.generateWarmHandoffCustomerMessageFn === "function") {
    return deps.generateWarmHandoffCustomerMessageFn({
      customerMessage,
      handoffReasonLabel,
      hasCandidate,
      hasSensitiveAttachment,
      fallbackText,
    });
  }

  // Skip extra LLM call in unit tests with mocked handoff summary or missing Cloudflare credentials
  if (!accountId || !apiToken || typeof fetchImpl !== "function" || typeof deps.generateHandoffSummaryFn === "function") {
    return fallbackText;
  }

  const cleanMsg = stripMessageMetadataComments(customerMessage).slice(0, 320);
  const systemPrompt = [
    "Tu es Assistant Zalisk, un assistant support client chaleureux et naturel.",
    "Tu dois rédiger un court message de transition (2 phrases maximum, 240 caractères max) en français pour passer le relais à un conseiller humain sans coupure brusque.",
    "Règles strictes :",
    "- Phrase 1 : montre en quelques mots que tu as bien compris la demande précise du client.",
    hasCandidate
      ? hasCustomerEmail
        ? "- Phrase 2 : indique qu'un conseiller est sollicité pour reprendre l'échange et que le client peut ajouter une précision ou capture d'écran ici en attendant."
        : "- Phrase 2 : indique qu'un conseiller est sollicité et invite naturellement le client à indiquer son adresse e-mail s'il souhaite recevoir son numéro de dossier et son QR code de suivi par e-mail."
      : hasCustomerEmail
      ? "- Phrase 2 : indique honnêtement qu'aucun conseiller n'est connecté à l'instant, que sa demande est enregistrée en priorité et qu'il sera averti par e-mail."
      : "- Phrase 2 : indique honnêtement qu'aucun conseiller n'est connecté à l'instant, que sa demande est enregistrée en priorité et invite le client à laisser son adresse e-mail ici pour recevoir son suivi et son QR code.",
    hasSensitiveAttachment
      ? "- Ne confirme JAMAIS un paiement ni un remboursement."
      : null,
    "- N'invente JAMAIS de délai chiffré (pas de '5 minutes', '2 heures'), de prix, de garantie ou de promesse commerciale.",
    "- Aucun titre, aucune liste à puces, aucun guillemet autour du texte.",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    `Message du client : ${cleanMsg || "Demande d'assistance"}`,
    handoffReasonLabel ? `Contexte : ${handoffReasonLabel}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const model = RAG_GENERATION_CONFIG.model;
  const startedAt = Date.now();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.25,
        max_tokens: 120,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return fallbackText;
    const payload = await response.json().catch(() => null);
    const rawText = String(
      payload?.result?.response || payload?.result?.choices?.[0]?.message?.content || ""
    ).trim();
    const cleaned = sanitizeClientFacingReply(rawText);
    if (!cleaned || cleaned.length < 25 || cleaned.length > 380) return fallbackText;

    // Anti-hallucination check: never allow invented prices, guarantees, or time commitments
    const claimCheck = validateCommercialAndFactualClaims(cleaned, cleanMsg);
    if (!claimCheck.valid) return fallbackText;

    const requestId = response.headers?.get?.("cf-ray") || null;
    logger.info(
      `[AI:Cloudflare] provider=cloudflare-workers-ai taskType=WARM_HANDOFF_TRANSITION model=${model} status=SUCCESS latencyMs=${Date.now() - startedAt} requestId=${requestId || "n/a"}`
    );
    return cleaned;
  } catch {
    return fallbackText;
  } finally {
    clearTimeout(timer);
  }
}

function buildHandoffMetadata({
  explicitHumanRequest,
  hasSensitiveAttachment,
  insight,
  aiAutoReplyCount,
  maxConsecutiveAutoReplies,
  aiDiagnosticSent,
  customerMessage = "",
}) {
  if (explicitHumanRequest) {
    return {
      reasonCode: "EXPLICIT_HUMAN_REQUEST",
      reasonLabel: "Le client a explicitement demandé à parler à un conseiller humain.",
      customerMessage:
        "Bien sûr, je transmets immédiatement votre conversation à un conseiller de notre équipe avec le résumé de votre demande. Il revient vers vous dès que possible.",
    };
  }
  if (hasSensitiveAttachment || insight?.proposal?.kind === "HOLDING_DRAFT") {
    return {
      reasonCode: "SENSITIVE_VERIFICATION_REQUIRED",
      reasonLabel:
        insight?.decision?.reason ||
        "Demande sensible (paiement, remboursement ou réclamation) nécessitant une validation humaine.",
      customerMessage:
        "Merci pour votre message. Par sécurité, je transmets immédiatement votre dossier à un conseiller de notre équipe pour vérification. Il vous répond très vite.",
    };
  }
  if (aiDiagnosticSent) {
    const endedWithQuestion = String(customerMessage || "").trim().endsWith("?");
    return {
      reasonCode: "DIAGNOSTIC_COMPLETED_OPTION_A",
      reasonLabel:
        "Diagnostic initial collecté auprès du client ; relais conseiller requis pour la résolution.",
      customerMessage: endedWithQuestion
        ? "Je transmets immédiatement votre échange à un conseiller de notre équipe avec le résumé de votre demande. Il reprend la suite très rapidement."
        : "Merci pour ces précisions. Je transmets immédiatement votre dossier à un conseiller de notre équipe avec le résumé de notre échange. Il prend le relais très rapidement.",
    };
  }
  if (Number(aiAutoReplyCount || 0) >= Math.max(1, Number(maxConsecutiveAutoReplies) || 3)) {
    return {
      reasonCode: "MAX_AI_TURNS_REACHED",
      reasonLabel: "Plafond de réponses automatiques consécutives atteint — relais humain par sécurité.",
      customerMessage:
        "Afin de résoudre votre demande au plus vite, je passe le relais à un conseiller de notre équipe avec le résumé de notre échange. Il reprend la suite dès que possible.",
    };
  }
  return {
    reasonCode: insight?.decision?.reasonCode || "HUMAN_HANDOFF_REQUIRED",
    reasonLabel:
      insight?.decision?.reason ||
      "Intervention d'un conseiller requise pour traiter cette demande.",
    customerMessage:
      "Je transmets votre demande à un conseiller de notre équipe avec le résumé de notre échange afin qu'il vous accompagne au mieux. Il revient vers vous très vite.",
  };
}

function extractOneLinePreview(summaryText, fallback = "Un conseiller est requis sur cette conversation.") {
  const firstLine = String(summaryText || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[•\-\s]+/, "").trim())
    .find(Boolean);
  if (!firstLine) return fallback;
  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}…` : firstLine;
}

/**
 * Executes Controlled Automation (`CONTROLLED_AUTOMATION`) safely AFTER Copilot analysis.
 *
 * Strictly isolated from `copilotService.js` (which remains 100% analysis & proposal only).
 * Hard invariants:
 *  - NEVER sends anything when workspace `autonomyMode` is `COPILOT`.
 *  - NEVER sends anything when `conversation.aiPaused === true` (Human Takeover or manual pause).
 *  - NEVER confirms payments or sensitive actions automatically.
 *  - On Option A Turn 1: sends 1 safe diagnostic question (`GENERAL_DRAFT`) and sets `aiDiagnosticSent = true`.
 *  - On Option A Turn 2 (or any circuit breaker): pauses AI, posts an invisible internal Llama 3.3
 *    Handoff Summary note, assigns to a free available agent via `assignConversation`, informs the
 *    customer, and dispatches real-time Pulse + Notification + Web Push alerts.
 */
export async function executeControlledAutomation(
  {
    workspaceId,
    conversationId,
    messageId,
    customerMessage = "",
    recentMessages = [],
    insight = null,
    wsAiConfig = null,
  },
  deps = {}
) {
  const cleanWs = String(workspaceId || "").trim();
  const cleanConv = String(conversationId || "").trim();
  if (!cleanWs || !cleanConv || !insight) {
    return { executed: false, action: "MISSING_CONTEXT" };
  }

  const dbPrisma = deps.prisma || prisma;
  const repo = deps.copilotRepository || copilotRepository;
  const cache = deps.cacheService || cacheService;
  const assignFn = deps.assignConversationFn || assignConversation;
  const lockFn = deps.runWithAssignmentLockFn || runWithWorkspaceAssignmentLock;
  const pubPublicFn = deps.publishPublicChatEventFn || publishPublicChatEvent;
  const pubPulseFn = deps.publishPulseEventFn || publishPulseEvent;
  const notifyFn = deps.createAndDispatchNotificationFn || createAndDispatchNotification;
  const auditFn = deps.recordAuditFn || recordWorkspaceActivitySafe;
  const invalidateCacheFn = deps.invalidateWorkspaceDataCacheFn || invalidateWorkspaceDataCache;

  const effectiveConfig =
    wsAiConfig ||
    (await getWorkspaceAiAutomationConfig(cleanWs, { db: dbPrisma }).catch(
      () => DEFAULT_AI_AUTOMATION_CONFIG
    ));

  if (effectiveConfig?.autonomyMode !== COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION) {
    return { executed: false, action: "COPILOT_ONLY" };
  }

  const guards = effectiveConfig.automationGuards || DEFAULT_AI_AUTOMATION_CONFIG.automationGuards;

  // Global workspace-level suspension kill-switch
  if (guards.agentSuspended) {
    return { executed: false, action: "AGENT_SUSPENDED" };
  }

  // Idempotency guard 1: already processed inside MongoDB insight or BullMQ retry lock
  if (insight?.proposal?.autoSent || insight?.handoff?.triggered) {
    return { executed: false, action: "DUPLICATE_PREVENTED" };
  }

  // Atomic idempotency claim (token-owned Redis lock + PostgreSQL persistence guard below):
  // - Prevents concurrent duplicate sends for the same messageId across multiple workers.
  // - Releases ONLY our own lock token on transient failure so BullMQ retries are never blocked
  //   and another worker's active lock is never deleted.
  const dedupeCacheKey = messageId ? `zalisk:autoexec:done:${cleanWs}:${messageId}` : null;
  let dedupeLockToken = null;
  let acquiredDedupeKey = false;
  if (dedupeCacheKey && !deps.skipDedupeLock) {
    if (typeof cache.acquireLock === "function") {
      dedupeLockToken = await cache.acquireLock(dedupeCacheKey, 120_000).catch(() => null);
      if (!dedupeLockToken) {
        return { executed: false, action: "DUPLICATE_PREVENTED" };
      }
      acquiredDedupeKey = true;
    } else if (typeof cache.setNx === "function") {
      acquiredDedupeKey = await cache.setNx(dedupeCacheKey, "processing", 120).catch(() => true);
      if (!acquiredDedupeKey) {
        return { executed: false, action: "DUPLICATE_PREVENTED" };
      }
    } else {
      const alreadyDone = await cache.get(dedupeCacheKey).catch(() => null);
      if (alreadyDone) {
        return { executed: false, action: "DUPLICATE_PREVENTED" };
      }
      await cache.set(dedupeCacheKey, "processing", 120).catch(() => {});
      acquiredDedupeKey = true;
    }
  }

  const releaseDedupeOnAbortOrError = async () => {
    if (!dedupeCacheKey || !acquiredDedupeKey || deps.skipDedupeLock) return;
    if (dedupeLockToken && typeof cache.releaseLock === "function") {
      await cache.releaseLock(dedupeCacheKey, dedupeLockToken).catch(() => {});
    } else if (typeof cache.del === "function") {
      await cache.del(dedupeCacheKey).catch(() => {});
    }
  };
  const commitDedupeDone = async () => {
    if (dedupeCacheKey && !deps.skipDedupeLock && typeof cache.set === "function") {
      await cache.set(dedupeCacheKey, "done", 3600).catch(() => {});
    }
  };

  try {
  const conversation = await dbPrisma.conversation.findFirst({
    where: { id: cleanConv, workspaceId: cleanWs },
    select: {
      id: true,
      workspaceId: true,
      status: true,
      assignedAgentId: true,
      customerName: true,
      category: true,
      aiPaused: true,
      aiPausedReason: true,
      aiAutoReplyCount: true,
      aiClarificationCount: true,
      aiDiagnosticSent: true,
      aiSupervisionState: true,
    },
  });

  if (!conversation) {
    await releaseDedupeOnAbortOrError();
    return { executed: false, action: "CONVERSATION_NOT_FOUND" };
  }

  if (conversation.status === "RESOLVED" || conversation.status === "CLOSED") {
    await releaseDedupeOnAbortOrError();
    return { executed: false, action: "CONVERSATION_CLOSED" };
  }

  // Active Waiting Room (Phase 2 of 3):
  // If AI already handed off and NO human has accepted/taken over yet, stay helpful without solving:
  // acknowledge extra customer details, enrich the advisor brief, or answer simple grounded info.
  if (conversation.aiPaused) {
    if (!isActiveWaitingRoomEligible(conversation)) {
      await releaseDedupeOnAbortOrError();
      return { executed: false, action: "PAUSED_BY_HUMAN" };
    }

    const sup = conversation.aiSupervisionState || {};
    const handoffState = sup.handoff || {};
    const isProposed = sup.supervisionStatus === "HANDOFF_PROPOSED";
    const cleanCustomerAddition = stripMessageMetadataComments(customerMessage);
    const hasSensitiveWaitAttachment = Array.isArray(insight?.visionAttachments)
      ? insight.visionAttachments.some((v) => Boolean(v?.isPaymentDocument || v?.requiresHuman))
      : false;

    // Strict pre-send human takeover guard even in waiting room
    const freshWait = await dbPrisma.conversation.findFirst({
      where: { id: cleanConv, workspaceId: cleanWs },
      select: { assignedAgentId: true, aiPausedReason: true, status: true },
    });
    if (
      !freshWait ||
      freshWait.assignedAgentId ||
      freshWait.status === "RESOLVED" ||
      freshWait.status === "CLOSED" ||
      freshWait.aiPausedReason === "HUMAN_TAKEOVER" ||
      freshWait.aiPausedReason === "MANUAL_PAUSE"
    ) {
      await releaseDedupeOnAbortOrError();
      return { executed: false, action: "HUMAN_TOOK_OVER_DURING_GENERATION" };
    }

    if (typeof dbPrisma.conversationMessage?.findFirst === "function") {
      const anyHumanReply = await dbPrisma.conversationMessage
        .findFirst({
          where: { conversationId: cleanConv, senderType: "AGENT_REPLY", isInternalNote: false },
          select: { id: true },
        })
        .catch(() => null);
      if (anyHumanReply) {
        await releaseDedupeOnAbortOrError();
        return { executed: false, action: "HUMAN_TOOK_OVER_DURING_GENERATION" };
      }
    }

    const isWaitCheck = isWaitCheckMessage(cleanCustomerAddition);
    const canAnswerSimpleFactualWhileWaiting =
      !isWaitCheck &&
      !hasSensitiveWaitAttachment &&
      insight?.decision?.status === RAG_DECISION_STATUS.ANSWERED &&
      !insight?.decision?.requiresHuman &&
      (insight?.proposal?.isGroundedInDocs || insight?.proposal?.isGroundedInCompanyData) &&
      Boolean(insight?.proposal?.clientSafeText || insight?.proposal?.currentText);

    let waitingReplyText = "";
    let waitingAction = "WAITING_ROOM_ACK";

    if (canAnswerSimpleFactualWhileWaiting) {
      const cleanAnswer = sanitizeClientFacingReply(
        String(insight.proposal.clientSafeText || insight.proposal.currentText || "").trim()
      );
      waitingReplyText = `${cleanAnswer}\n\nVotre transfert vers un conseiller reste bien actif en parallèle pour la suite de votre demande.`;
      waitingAction = "WAITING_ROOM_FACTUAL_ANSWER";
    } else if (isWaitCheck) {
      waitingReplyText = isProposed
        ? "Je suis bien là. Votre demande est actuellement en cours de prise en charge par un conseiller de notre équipe, qui va rejoindre cet échange dès que possible."
        : "Je suis bien là. Aucun conseiller n'est connecté en direct à cet instant, mais votre dossier est enregistré en priorité. Vous pouvez laisser votre e-mail ci-dessous pour être averti dès la réponse.";
      waitingAction = "WAITING_ROOM_REASSURANCE";
    } else {
      waitingReplyText = isProposed
        ? "Bien noté, j'ai ajouté ces éléments à votre dossier pour le conseiller qui reprend votre conversation."
        : "Bien noté, j'ai ajouté ces éléments à votre dossier prioritaire afin que le conseiller dispose de tout le contexte dès son retour.";
      waitingAction = "WAITING_ROOM_DETAIL_CAPTURED";
    }

    // Persist waiting-room customer reply + update structured summary for advisor
    const waitReplyMsg = await dbPrisma.conversationMessage.create({
      data: {
        conversationId: cleanConv,
        senderId: null,
        senderType: "AI",
        senderName: AI_SENDER_NAME,
        content: waitingReplyText,
        isInternalNote: false,
      },
    });

    // If customer added real context (not just "vous êtes là ?"), append to advisor brief & post internal update note
    const nextAckCount = Number(handoffState.waitingRoomAckCount || 0) + 1;
    const prevSummary = handoffState.structuredSummary || null;
    const nextStatements = prevSummary
      ? [
          ...(Array.isArray(prevSummary.customerStatements) ? prevSummary.customerStatements : []),
          ...(cleanCustomerAddition && !isWaitCheck ? [cleanCustomerAddition.slice(0, 260)] : []),
        ].slice(-6)
      : undefined;

    const updatedSup = {
      ...sup,
      handoff: {
        ...handoffState,
        waitingRoomAckCount: nextAckCount,
        ...(prevSummary
          ? {
              structuredSummary: {
                ...prevSummary,
                customerStatements: nextStatements,
              },
            }
          : {}),
      },
    };

    await dbPrisma.conversation.update({
      where: { id: cleanConv },
      data: {
        lastMessageAt: new Date(),
        aiSupervisionState: updatedSup,
      },
    });

    if (cleanCustomerAddition && !isWaitCheck && waitingAction === "WAITING_ROOM_DETAIL_CAPTURED") {
      await dbPrisma.conversationMessage
        .create({
          data: {
            conversationId: cleanConv,
            senderId: null,
            senderType: "AI",
            senderName: AI_SENDER_NAME,
            content: `• Complément client pendant l'attente : ${cleanCustomerAddition.slice(0, 320)}`,
            isInternalNote: true,
          },
        })
        .catch(() => {});
    }

    await pubPublicFn(cleanConv, {
      type: "TYPING",
      isEnterpriseTyping: false,
      typingAgentName: null,
    }).catch(() => {});

    await pubPublicFn(cleanConv, {
      type: "MESSAGE_CREATED",
      messageId: waitReplyMsg.id,
      senderType: "AI",
      senderName: AI_SENDER_NAME,
      content: waitingReplyText,
      replyTo: null,
      attachments: [],
      createdAt: waitReplyMsg.createdAt,
    }).catch(() => {});

    await pubPulseFn(cleanWs, {
      type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
      conversationId: cleanConv,
      messageId: waitReplyMsg.id,
      senderType: "AI",
      senderName: AI_SENDER_NAME,
      content: waitingReplyText,
      contentPreview: waitingReplyText.slice(0, 120),
      isInternalNote: false,
      assignedAgentId: null,
      customerName: conversation.customerName,
      category: conversation.category || "Général",
    }).catch(() => {});

    await commitDedupeDone();
    await invalidateCacheFn(cleanWs).catch(() => {});

    return {
      executed: true,
      action: waitingAction,
      messageId: waitReplyMsg.id,
      waitingRoomAckCount: nextAckCount,
    };
  }

  const initialAssignedAgentId = conversation.assignedAgentId || null;
  const triggerMessageRecord =
    messageId && typeof dbPrisma.conversationMessage?.findFirst === "function"
      ? await dbPrisma.conversationMessage
          .findFirst({
            where: { id: String(messageId), conversationId: cleanConv },
            select: { id: true, createdAt: true },
          })
          .catch(() => null)
      : null;

  const explicitHumanRequest = detectExplicitHumanRequest(customerMessage);
  const isConversational = String(insight?.decision?.reasonCode || "").startsWith("CONVERSATIONAL_");
  const hasSensitiveAttachment = Array.isArray(insight?.visionAttachments)
    ? insight.visionAttachments.some((v) => Boolean(v?.isPaymentDocument || v?.requiresHuman))
    : false;

  const directive = evaluateExecutionDirective({
    requestedMode: effectiveConfig.autonomyMode,
    agentSuspended: Boolean(guards.agentSuspended),
    decisionStatus: insight?.decision?.status,
    requiresHuman: Boolean(insight?.decision?.requiresHuman),
    hasSensitiveAttachment,
    proposalKind: insight?.proposal?.kind || null,
    isGroundedInDocs: Boolean(insight?.proposal?.isGroundedInDocs),
    isGroundedInCompanyData: Boolean(insight?.proposal?.isGroundedInCompanyData),
    isConversational,
    aiPaused: Boolean(conversation.aiPaused),
    aiAutoReplyCount: Number(conversation.aiAutoReplyCount || 0),
    maxConsecutiveAutoReplies: guards.maxConsecutiveAutoReplies ?? 6,
    aiClarificationCount: Number(conversation.aiClarificationCount || 0),
    maxClarificationTurns: guards.maxClarificationTurns ?? 2,
    aiDiagnosticSent: Boolean(conversation.aiDiagnosticSent),
    autoSendDiagnosticOnMissingDocs: guards.autoSendDiagnosticOnMissingDocs !== false,
    autoSendClarifications: guards.autoSendClarifications !== false,
    explicitHumanRequest,
  });

  // Final authoritative pre-send verification covering:
  // - human pause / takeover / status closed
  // - mid-flight assignment change
  // - mid-flight workspace AI disable or suspension
  // - newer customer message arriving while this job was processing (stale/superseded response)
  // - human advisor reply posted after the triggering customer message
  const verifyStillAuthorizedToSend = async () => {
    const fresh = await dbPrisma.conversation.findFirst({
      where: { id: cleanConv, workspaceId: cleanWs },
      select: { aiPaused: true, aiPausedReason: true, status: true, assignedAgentId: true },
    });
    if (!fresh) {
      return { ok: false, action: "CONVERSATION_NOT_FOUND" };
    }
    if (fresh.status === "RESOLVED" || fresh.status === "CLOSED") {
      return { ok: false, action: "CONVERSATION_CLOSED" };
    }
    if (fresh.aiPaused) {
      return { ok: false, action: "HUMAN_TOOK_OVER_DURING_GENERATION" };
    }
    if ((fresh.assignedAgentId || null) !== initialAssignedAgentId) {
      return { ok: false, action: "ASSIGNMENT_CHANGED_DURING_GENERATION" };
    }

    // Re-check live workspace AI configuration if a config loader/DB is available
    const liveConfigFn = deps.getWorkspaceAiAutomationConfigFn || (wsAiConfig ? null : getWorkspaceAiAutomationConfig);
    if (typeof liveConfigFn === "function") {
      const freshConfig = await liveConfigFn(cleanWs, { db: dbPrisma }).catch(() => null);
      if (
        freshConfig &&
        (freshConfig.autonomyMode !== COPILOT_AUTONOMY_MODES.CONTROLLED_AUTOMATION ||
          freshConfig.automationGuards?.agentSuspended)
      ) {
        return { ok: false, action: "AI_DISABLED_DURING_GENERATION" };
      }
    }

    // Check if a newer CUSTOMER message or a human AGENT reply arrived after this messageId
    if (typeof dbPrisma.conversationMessage?.findFirst === "function") {
      const latestCustomer = await dbPrisma.conversationMessage
        .findFirst({
          where: { conversationId: cleanConv, senderType: "CUSTOMER", isInternalNote: false },
          orderBy: { createdAt: "desc" },
          select: { id: true, createdAt: true },
        })
        .catch(() => null);

      if (latestCustomer && messageId && String(latestCustomer.id) !== String(messageId)) {
        const triggerTime = triggerMessageRecord?.createdAt ? new Date(triggerMessageRecord.createdAt).getTime() : 0;
        const latestTime = latestCustomer.createdAt ? new Date(latestCustomer.createdAt).getTime() : 0;
        if (!triggerTime || latestTime >= triggerTime) {
          return { ok: false, action: "SUPERSEDED_BY_NEWER_MESSAGE" };
        }
      }

      if (triggerMessageRecord?.createdAt) {
        const newerHumanReply = await dbPrisma.conversationMessage
          .findFirst({
            where: {
              conversationId: cleanConv,
              senderType: "AGENT_REPLY",
              isInternalNote: false,
              createdAt: { gte: triggerMessageRecord.createdAt },
            },
            select: { id: true },
          })
          .catch(() => null);
        if (newerHumanReply) {
          return { ok: false, action: "HUMAN_TOOK_OVER_DURING_GENERATION" };
        }

        // PostgreSQL persistence-backed idempotency guard:
        // even if Redis was temporarily unavailable or a worker crashed AFTER persisting
        // the public AI message and BEFORE updating Redis/MongoDB, NEVER publish a second AI message!
        const existingAiPublicReply = await dbPrisma.conversationMessage
          .findFirst({
            where: {
              conversationId: cleanConv,
              senderType: "AI",
              isInternalNote: false,
              createdAt: { gte: triggerMessageRecord.createdAt },
            },
            select: { id: true },
          })
          .catch(() => null);
        if (existingAiPublicReply) {
          return { ok: false, action: "DUPLICATE_PREVENTED_BY_DB" };
        }
      }
    }

    return { ok: true, action: null };
  };

  const recordAbortAudit = async (abortAction) => {
    await auditFn(null, {
      workspaceId: cleanWs,
      actorType: "SYSTEM",
      category: "CONVERSATION",
      action: AUDIT_ACTIONS.COPILOT_AI_PAUSED_TOGGLED || "COPILOT_AUTO_EXECUTION_ABORTED",
      entityType: "CONVERSATION",
      entityId: cleanConv,
      severity: "INFO",
      source: "COPILOT_ENGINE",
      idempotencyKey: `copilot-auto-abort:${cleanWs}:${messageId || cleanConv}:${abortAction}`,
      details: {
        insightId: insight.insightId || null,
        messageId: messageId || null,
        abortReason: abortAction,
      },
    }).catch(() => {});
  };

  // Obtain MongoDB handle safely to update insight audit trail
  let mongoDb = deps.db || null;
  if (!mongoDb && !deps.skipMongoUpdate) {
    try {
      mongoDb = await getRagDb({ bypassFeatureFlag: true });
    } catch {
      mongoDb = null;
    }
  }

  // ── BRANCH A: SAFE AUTO-REPLY (Grounded Answer / Company Info / Greeting / Clarification) ──
  // Always strip internal citation markers ([S1], [Source 1]) before sending anything to the customer!
  const rawReplyText = String(insight?.proposal?.clientSafeText || insight?.proposal?.currentText || "").trim();
  const replyText = sanitizeClientFacingReply(rawReplyText);
  if (directive.canAutoSend && replyText) {
    // Re-check right before sending in case a human took over, AI was disabled, or a newer message arrived
    const authCheck = await verifyStillAuthorizedToSend();
    if (!authCheck.ok) {
      await releaseDedupeOnAbortOrError();
      await recordAbortAudit(authCheck.action);
      return { executed: false, action: authCheck.action };
    }

    const isClarificationOrDiagnostic =
      directive.executionAction === "AUTO_SEND_CLARIFICATION" ||
      directive.executionAction === "AUTO_SEND_DIAGNOSTIC";

    const createdMsg = await dbPrisma.conversationMessage.create({
      data: {
        conversationId: cleanConv,
        senderId: null,
        senderType: "AI",
        senderName: AI_SENDER_NAME,
        content: replyText,
        isInternalNote: false,
      },
    });

    const nextAutoReplyCount = Number(conversation.aiAutoReplyCount || 0) + 1;
    // Reset clarification counter when the agent delivers a verified ANSWER; increment on CLARIFY/DIAGNOSTIC
    const nextClarificationCount = isClarificationOrDiagnostic
      ? Number(conversation.aiClarificationCount || 0) + 1
      : 0;
    const nextDiagnosticSent = isClarificationOrDiagnostic ? true : false;

    await dbPrisma.conversation.update({
      where: { id: cleanConv },
      data: {
        lastMessageAt: new Date(),
        status: "WAITING_CUSTOMER",
        aiAutoReplyCount: nextAutoReplyCount,
        aiClarificationCount: nextClarificationCount,
        aiDiagnosticSent: nextDiagnosticSent,
      },
    });
    await commitDedupeDone();

    // Non-blocking AI supervision state + single informative start notification (never per message)
    await recordAiConversationActivity(
      {
        workspaceId: cleanWs,
        conversationId: cleanConv,
        customerName: conversation.customerName || "Client",
        aiAutoReplyCount: nextAutoReplyCount,
        isFirstReply: nextAutoReplyCount === 1,
        category: conversation.category || "Général",
        replyPreview: replyText.slice(0, 140),
      },
      {
        prisma: dbPrisma,
        publishPulseEventFn: pubPulseFn,
        createAndDispatchNotificationFn: notifyFn,
        recordAuditFn: auditFn,
      }
    ).catch(() => {});

    if (mongoDb && insight.insightId) {
      await repo
        .updateInsightById(mongoDb, cleanWs, cleanConv, insight.insightId, {
          autonomy: directive,
          "proposal.autoSent": true,
          "proposal.sentMessageId": createdMsg.id,
          "trace.sentAt": new Date().toISOString(),
        })
        .catch(() => {});
    }

    // Real-time push to open customer widget/portal
    await pubPublicFn(cleanConv, {
      type: "TYPING",
      isEnterpriseTyping: false,
      typingAgentName: null,
    }).catch(() => {});

    await pubPublicFn(cleanConv, {
      type: "MESSAGE_CREATED",
      messageId: createdMsg.id,
      senderType: "AI",
      senderName: AI_SENDER_NAME,
      content: replyText,
      replyTo: null,
      attachments: [],
      createdAt: createdMsg.createdAt,
    }).catch(() => {});

    // Real-time push to Workspace Conversations & Pulse
    await pubPulseFn(cleanWs, {
      type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
      conversationId: cleanConv,
      messageId: createdMsg.id,
      senderType: "AI",
      senderName: AI_SENDER_NAME,
      content: replyText,
      contentPreview: replyText.slice(0, 120),
      isInternalNote: false,
      assignedAgentId: conversation.assignedAgentId,
      customerName: conversation.customerName,
      category: conversation.category || "Général",
    }).catch(() => {});

    await auditFn(null, {
      workspaceId: cleanWs,
      actorType: "SYSTEM",
      category: "CONVERSATION",
      action: isClarificationOrDiagnostic
        ? AUDIT_ACTIONS.COPILOT_AUTO_CLARIFICATION_SENT
        : AUDIT_ACTIONS.COPILOT_AUTO_REPLY_SENT,
      entityType: "CONVERSATION",
      entityId: cleanConv,
      source: "COPILOT_ENGINE",
      idempotencyKey: `copilot-auto-send:${cleanWs}:${messageId || createdMsg.id}`,
      details: {
        insightId: insight.insightId || null,
        sentMessageId: createdMsg.id,
        executionAction: directive.executionAction,
        proposalKind: insight.proposal?.kind || null,
        aiAutoReplyCount: nextAutoReplyCount,
        aiClarificationCount: nextClarificationCount,
        aiDiagnosticSent: nextDiagnosticSent,
      },
    }).catch(() => {});

    await invalidateCacheFn(cleanWs).catch(() => {});

    return {
      executed: true,
      action: directive.executionAction,
      messageId: createdMsg.id,
      aiAutoReplyCount: nextAutoReplyCount,
      aiClarificationCount: nextClarificationCount,
      aiDiagnosticSent: nextDiagnosticSent,
    };
  }

  // ── BRANCH B: AUTOMATIC HANDOFF TO FREE HUMAN AGENT + STRUCTURED SUMMARY NOTE ──
  const handoffMeta = buildHandoffMetadata({
    explicitHumanRequest,
    hasSensitiveAttachment,
    insight,
    aiAutoReplyCount: conversation.aiAutoReplyCount,
    maxConsecutiveAutoReplies: guards.maxConsecutiveAutoReplies ?? 6,
    aiDiagnosticSent: conversation.aiDiagnosticSent,
    customerMessage,
  });

  const structuredBrief = buildStructuredHandoffSummary({
    customerMessage,
    recentMessages,
    demandSummary: insight.demandSummary,
    ragSources: insight.sources || insight.citations || [],
    companyFacts: insight.companyFacts || [],
    visionAttachments: insight.visionAttachments || [],
    handoffReasonCode: handoffMeta.reasonCode,
    handoffReasonLabel: handoffMeta.reasonLabel,
    aiHypotheses: insight.decision?.hypotheses || [],
  });

  const llmSummaryText = await generateHandoffSummary(
    {
      customerMessage,
      recentMessages,
      demandSummary: insight.demandSummary,
      visionAttachments: insight.visionAttachments || [],
      handoffReasonLabel: handoffMeta.reasonLabel,
      customerName: conversation.customerName,
    },
    deps
  );
  const summaryText = llmSummaryText || structuredBrief.formattedText;

  // Race-condition check: if a human took over, AI was disabled, or a newer message arrived, abort silently
  const handoffAuthCheck = await verifyStillAuthorizedToSend();
  if (!handoffAuthCheck.ok) {
    await releaseDedupeOnAbortOrError();
    await recordAbortAudit(handoffAuthCheck.action);
    return { executed: false, action: handoffAuthCheck.action };
  }

  // Clean body combining verified structured facts & LLM brief without duplicating UI card header
  const internalNoteContent = structuredBrief.formattedText.length > summaryText.length
    ? structuredBrief.formattedText
    : summaryText;

  // 1. Pause AI on this conversation so the human advisor has exclusive control
  await dbPrisma.conversation.update({
    where: { id: cleanConv },
    data: {
      aiPaused: true,
      aiPausedReason: handoffMeta.reasonCode,
      status: "WAITING_ASSIGNMENT",
      lastMessageAt: new Date(),
    },
  });

  // 2. Determine escalation role strictly honoring configured `escalationRules.targetRole`
  //    (MANAGER / ADMIN) — NEVER silently downgrades to AGENT.
  const escRules = effectiveConfig?.escalationRules || DEFAULT_AI_AUTOMATION_CONFIG.escalationRules;
  let escalationTargetRole = insight?.decision?.escalation?.targetRole || null;
  if (!escalationTargetRole) {
    if (hasSensitiveAttachment) {
      escalationTargetRole = escRules.paymentProof?.targetRole || "MANAGER";
    } else if (insight?.demandSummary?.signals?.financialDisputeDetected && escRules.financialDispute?.enabled) {
      escalationTargetRole = escRules.financialDispute?.targetRole || "MANAGER";
    } else if (insight?.demandSummary?.categoryKey === "refunds" && escRules.refundRequest?.enabled) {
      escalationTargetRole = escRules.refundRequest?.targetRole || "MANAGER";
    } else if (insight?.demandSummary?.signals?.sensitiveComplaintDetected && escRules.sensitiveComplaint?.enabled) {
      escalationTargetRole = escRules.sensitiveComplaint?.targetRole || "MANAGER";
    } else if (insight?.decision?.reasonCode === "CONTRADICTORY_SOURCES" && escRules.contradictorySources?.enabled) {
      escalationTargetRole = escRules.contradictorySources?.targetRole || "ADMIN";
    }
  }

  const isSensitiveHandoff = Boolean(
    hasSensitiveAttachment ||
      insight?.proposal?.kind === "HOLDING_DRAFT" ||
      insight?.demandSummary?.signals?.financialDisputeDetected ||
      insight?.demandSummary?.signals?.sensitiveComplaintDetected ||
      insight?.demandSummary?.categoryKey === "refunds" ||
      insight?.decision?.reasonCode === "CONTRADICTORY_SOURCES"
  );

  // 3. Persist invisible internal summary note FIRST (NEVER sent to customer!)
  const internalNoteMsg = await dbPrisma.conversationMessage.create({
    data: {
      conversationId: cleanConv,
      senderId: null,
      senderType: "AI",
      senderName: AI_SENDER_NAME,
      content: internalNoteContent,
      isInternalNote: true,
    },
  });

  const previewLine = extractOneLinePreview(summaryText, handoffMeta.reasonLabel);

  // 4. Coordinate with Balanced Assignment:
  //    - If a unit test explicitly injects `deps.assignConversationFn` (or `directAssignOnHandoff`),
  //      honor direct assignment for full backward compatibility.
  //    - Otherwise (production supervision flow), propose the handoff to the best balanced candidate
  //      ("agent pressenti") WITHOUT forcibly overwriting `assignedAgentId` before acceptance.
  let assignmentResult = null;
  let proposalResult = null;
  let targetAgentId = conversation.assignedAgentId || null;
  let targetAgentName = null;
  let proposedAgentId = null;
  let proposedAgentName = null;

  if (!targetAgentId) {
    if (typeof deps.assignConversationFn === "function" || deps.directAssignOnHandoff) {
      try {
        assignmentResult = await lockFn(cleanWs, null, async (tx) =>
          assignFn({
            conversationId: cleanConv,
            workspaceId: cleanWs,
            category: conversation.category,
            reason: "AI_HANDOFF_AUTO",
            targetRole: escalationTargetRole,
            tx,
          })
        );
        if (assignmentResult?.agentId) {
          targetAgentId = assignmentResult.agentId;
          targetAgentName = assignmentResult.agentName || null;
        }
      } catch (assignErr) {
        logger.warn(`[AutoExec] Échec assignation auto lors du relais IA (${cleanConv}): ${assignErr.message}`);
      }
    } else {
      try {
        proposalResult = await proposeHandoffToCandidate(
          {
            workspaceId: cleanWs,
            conversationId: cleanConv,
            category: conversation.category,
            targetRole: escalationTargetRole,
            reasonCode: handoffMeta.reasonCode,
            reasonLabel: handoffMeta.reasonLabel,
            summaryPreview: previewLine,
            structuredSummary: structuredBrief.structured,
            internalNoteMessageId: internalNoteMsg.id,
            customerName: conversation.customerName || "Client",
            isSensitive: isSensitiveHandoff,
            dedupeNonce: String(messageId || internalNoteMsg.id),
            source: "COPILOT_ENGINE",
          },
          {
            prisma: dbPrisma,
            runWithAssignmentLockFn: lockFn,
            publishPulseEventFn: pubPulseFn,
            createAndDispatchNotificationFn: notifyFn,
            recordAuditFn: auditFn,
            invalidateWorkspaceDataCacheFn: invalidateCacheFn,
          }
        );
        if (proposalResult?.outcome === "PROPOSED") {
          proposedAgentId = proposalResult.proposedAgentId;
          proposedAgentName = proposalResult.proposedAgentName;
        } else if (proposalResult?.outcome === "ALREADY_ASSIGNED") {
          targetAgentId = proposalResult.assignedAgentId;
        }
      } catch (propErr) {
        logger.warn(`[AutoExec] Échec proposition candidat relais IA (${cleanConv}): ${propErr.message}`);
        await auditFn(null, {
          workspaceId: cleanWs,
          actorType: "SYSTEM",
          category: "CONVERSATION",
          action: AUDIT_ACTIONS.AI_HANDOFF_ERROR,
          entityType: "CONVERSATION",
          entityId: cleanConv,
          severity: "CRITICAL",
          source: "COPILOT_ENGINE",
          details: {
            reasonCode: handoffMeta.reasonCode,
            error: String(propErr?.message || "UNKNOWN").slice(0, 180),
          },
        }).catch(() => {});
      }
    }
  }

  const hasHumanCandidateOrAssignee = Boolean(targetAgentId || proposedAgentId);
  const hasCustomerEmail = Boolean(conversation?.customerEmail);
  const fallbackPublicHandoffText = hasHumanCandidateOrAssignee
    ? hasCustomerEmail
      ? `${handoffMeta.customerMessage} Si vous avez une précision supplémentaire ou une capture d'écran, vous pouvez l'ajouter ici pendant qu'il rejoint l'échange.`
      : `${handoffMeta.customerMessage} Si vous souhaitez recevoir votre numéro de dossier, votre QR code et le suivi par e-mail, vous pouvez aussi m'indiquer votre adresse e-mail ici.`
    : hasCustomerEmail
    ? "Aucun conseiller n'est actuellement disponible en direct, mais votre demande et son résumé complet ont été enregistrés en priorité. Vous serez averti par e-mail dès qu'un conseiller vous répondra."
    : "Aucun conseiller n'est actuellement disponible en direct, mais votre demande et son résumé complet ont été enregistrés en priorité. Vous pouvez laisser votre adresse e-mail ici pour recevoir votre suivi de dossier et être averti dès qu'un conseiller répondra.";

  const publicHandoffText = await generateWarmHandoffCustomerMessage(
    {
      customerMessage,
      handoffReasonLabel: handoffMeta.reasonLabel,
      hasCandidate: hasHumanCandidateOrAssignee,
      hasSensitiveAttachment,
      hasCustomerEmail,
      fallbackText: fallbackPublicHandoffText,
    },
    deps
  );

  // 5. Persist honest polite customer handoff confirmation
  const customerHandoffMsg = await dbPrisma.conversationMessage.create({
    data: {
      conversationId: cleanConv,
      senderId: null,
      senderType: "AI",
      senderName: AI_SENDER_NAME,
      content: publicHandoffText,
      isInternalNote: false,
    },
  });

  // 6. Update Copilot insight in MongoDB
  if (mongoDb && insight.insightId) {
    await repo
      .updateInsightById(mongoDb, cleanWs, cleanConv, insight.insightId, {
        autonomy: directive,
        handoff: {
          triggered: true,
          reasonCode: handoffMeta.reasonCode,
          reasonLabel: handoffMeta.reasonLabel,
          internalNoteMessageId: internalNoteMsg.id,
          customerMessageId: customerHandoffMsg.id,
          assignedAgentId: targetAgentId,
          assignedAgentName: targetAgentName,
          proposedAgentId,
          proposedAgentName,
          structuredSummary: structuredBrief.structured,
          handedOffAt: new Date().toISOString(),
        },
      })
      .catch(() => {});
  }

  // 7. Real-time customer stream: ONLY the polite public handoff message (NEVER the internal note!)
  await pubPublicFn(cleanConv, {
    type: "TYPING",
    isEnterpriseTyping: false,
    typingAgentName: null,
  }).catch(() => {});

  await pubPublicFn(cleanConv, {
    type: "MESSAGE_CREATED",
    messageId: customerHandoffMsg.id,
    senderType: "AI",
    senderName: AI_SENDER_NAME,
    content: publicHandoffText,
    replyTo: null,
    attachments: [],
    createdAt: customerHandoffMsg.createdAt,
  }).catch(() => {});

  // 8. Real-time Workspace Pulse: internal note + public message + assignment/proposal update
  await pubPulseFn(cleanWs, {
    type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
    conversationId: cleanConv,
    messageId: internalNoteMsg.id,
    senderType: "AI",
    senderName: AI_SENDER_NAME,
    content: internalNoteContent,
    contentPreview: extractOneLinePreview(summaryText),
    isInternalNote: true,
    assignedAgentId: targetAgentId,
    customerName: conversation.customerName,
    category: conversation.category || "Général",
  }).catch(() => {});

  await pubPulseFn(cleanWs, {
    type: PULSE_EVENT_TYPES.MESSAGE_CREATED,
    conversationId: cleanConv,
    messageId: customerHandoffMsg.id,
    senderType: "AI",
    senderName: AI_SENDER_NAME,
    content: publicHandoffText,
    contentPreview: publicHandoffText.slice(0, 120),
    isInternalNote: false,
    assignedAgentId: targetAgentId,
    customerName: conversation.customerName,
    category: conversation.category || "Général",
  }).catch(() => {});

  if (assignmentResult?.assigned && targetAgentId) {
    await pubPulseFn(cleanWs, {
      type: PULSE_EVENT_TYPES.CONVERSATION_ASSIGNED,
      conversationId: cleanConv,
      customerName: conversation.customerName,
      category: conversation.category || "Général",
      assignedAgentId: targetAgentId,
      assignedAgentName: targetAgentName,
      reason: "AI_HANDOFF_AUTO",
    }).catch(() => {});
  }

  if (!proposalResult) {
    await pubPulseFn(cleanWs, {
      type: PULSE_EVENT_TYPES.CONVERSATION_UPDATED,
      conversationId: cleanConv,
      assignedAgentId: targetAgentId,
      aiPaused: true,
      aiPausedReason: handoffMeta.reasonCode,
      status: targetAgentId ? "ACTIVE" : "WAITING_ASSIGNMENT",
    }).catch(() => {});

    // Fallback direct notification path when `assignConversationFn` was directly invoked
    if (targetAgentId) {
      await notifyFn({
        workspaceId: cleanWs,
        userId: targetAgentId,
        type: NOTIFICATION_TYPES.CONVERSATION_ASSIGNED,
        category: "HUMAN_INTERVENTION",
        severity: "WARNING",
        title: `Relais IA · ${conversation.customerName || "Client"}`,
        body: previewLine,
        actorName: AI_SENDER_NAME,
        entityType: "CONVERSATION",
        entityId: cleanConv,
        conversationId: cleanConv,
        pulseNodeId: cleanConv,
        actionUrl: `/app/conversations?id=${encodeURIComponent(cleanConv)}`,
        requiresToast: true,
        dedupeKey: `ai-handoff:${cleanWs}:${cleanConv}:${messageId || internalNoteMsg.id}`,
        metadata: {
          reasonCode: handoffMeta.reasonCode,
          internalNoteMessageId: internalNoteMsg.id,
          roleStatus: "ASSIGNED",
        },
      }).catch(() => {});
    } else {
      const supervisorRoles =
        escalationTargetRole === "ADMIN" ? ["OWNER", "ADMIN"] : ["OWNER", "ADMIN", "MANAGER"];
      const supervisors = await dbPrisma.membership
        .findMany({
          where: {
            workspaceId: cleanWs,
            status: "ACTIVE",
            role: { in: supervisorRoles },
          },
          select: { userId: true },
          take: 10,
        })
        .catch(() => []);

      for (const sup of supervisors) {
        await notifyFn({
          workspaceId: cleanWs,
          userId: sup.userId,
          type: NOTIFICATION_TYPES.AI_HANDOFF_NO_CANDIDATE,
          category: "CRITICAL_ALERT",
          severity: "WARNING",
          title: `Relais IA en attente · ${conversation.customerName || "Client"}`,
          body: previewLine,
          actorName: AI_SENDER_NAME,
          entityType: "CONVERSATION",
          entityId: cleanConv,
          conversationId: cleanConv,
          pulseNodeId: cleanConv,
          actionUrl: `/app/conversations?id=${encodeURIComponent(cleanConv)}`,
          requiresToast: true,
          dedupeKey: `ai-handoff-unassigned:${cleanWs}:${cleanConv}:${sup.userId}:${messageId || internalNoteMsg.id}`,
          metadata: {
            reasonCode: handoffMeta.reasonCode,
            unassigned: true,
          },
        }).catch(() => {});
      }
    }
  }

  // 9. Operational metadata-only audit entry in Control Center
  await auditFn(null, {
    workspaceId: cleanWs,
    actorType: "SYSTEM",
    category: "CONVERSATION",
    action: AUDIT_ACTIONS.COPILOT_AUTO_ESCALATED_TO_HUMAN,
    entityType: "CONVERSATION",
    entityId: cleanConv,
    severity: hasHumanCandidateOrAssignee ? "INFO" : "WARNING",
    source: "COPILOT_ENGINE",
    idempotencyKey: `copilot-auto-handoff:${cleanWs}:${messageId || internalNoteMsg.id}`,
    details: {
      insightId: insight.insightId || null,
      reasonCode: handoffMeta.reasonCode,
      targetRole: escalationTargetRole,
      assignedAgentId: targetAgentId,
      proposedAgentId,
      proposedAgentName,
      unassignedQueue: !hasHumanCandidateOrAssignee,
      internalNoteMessageId: internalNoteMsg.id,
      customerMessageId: customerHandoffMsg.id,
    },
  }).catch(() => {});

  await commitDedupeDone();
  await invalidateCacheFn(cleanWs).catch(() => {});

  return {
    executed: true,
    action: "AUTO_HANDOFF_TO_HUMAN",
    reasonCode: handoffMeta.reasonCode,
    internalNoteMessageId: internalNoteMsg.id,
    customerMessageId: customerHandoffMsg.id,
    assignedAgentId: targetAgentId,
    assignedAgentName: targetAgentName,
    proposedAgentId,
    proposedAgentName,
    handoffOutcome: proposalResult?.outcome || (targetAgentId ? "ASSIGNED" : "WAITING_QUEUE"),
    structuredSummary: structuredBrief.structured,
    summaryText,
  };
  } catch (err) {
    await releaseDedupeOnAbortOrError();
    throw err;
  }
}
