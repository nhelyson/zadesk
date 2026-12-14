import { z } from "zod";
import {
  VISION_DOCUMENT_TYPES,
  VISION_READABILITY_LEVELS,
} from "../ragConfig.js";
import { detectPromptInjection } from "../contextBuilder.js";

const documentTypeValues = Object.values(VISION_DOCUMENT_TYPES);
const readabilityValues = Object.values(VISION_READABILITY_LEVELS);

export const extractedFieldSchema = z.object({
  key: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(140),
  value: z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
  page: z.number().int().min(1).nullable().default(1),
  readability: z.enum(readabilityValues).default(VISION_READABILITY_LEVELS.MEDIUM),
  uncertainty: z.string().trim().max(300).nullable().default(null),
});

export const lineItemSchema = z.object({
  description: z.string().trim().min(1).max(300),
  quantity: z.union([z.number(), z.string().max(40), z.null()]).optional().default(null),
  unitPrice: z.union([z.number(), z.string().max(60), z.null()]).optional().default(null),
  totalPrice: z.union([z.number(), z.string().max(60), z.null()]).optional().default(null),
  reference: z.string().trim().max(120).nullable().optional().default(null),
  page: z.number().int().min(1).nullable().optional().default(1),
  readability: z.enum(readabilityValues).optional().default(VISION_READABILITY_LEVELS.MEDIUM),
});

export const visionStructuredOutputSchema = z.object({
  documentType: z.enum(documentTypeValues).default(VISION_DOCUMENT_TYPES.UNIDENTIFIABLE),
  summary: z.string().trim().min(1).max(1500),
  extractedFields: z.array(extractedFieldSchema).max(60).default([]),
  lineItems: z.array(lineItemSchema).max(100).optional().default([]),
  visibleText: z.string().max(12000).default(""),
  observations: z.array(z.string().trim().min(1).max(400)).max(30).default([]),
  uncertainties: z.array(z.string().trim().min(1).max(400)).max(30).default([]),
  requiresHuman: z.boolean().default(false),
  warnings: z.array(z.string().trim().min(1).max(400)).max(30).default([]),
  pagesProcessed: z.number().int().min(0).default(1),
  readabilityOverall: z.enum(readabilityValues).optional().default(VISION_READABILITY_LEVELS.MEDIUM),
  paymentVerificationNote: z.string().trim().max(400).nullable().optional().default(null),
});

const FORBIDDEN_CONFIRMATION_PATTERNS = [
  /\b(?:paiement\s+(?:confirm[eé]|valid[eé]|bien\s+effectu[eé]|re[cç]u\s+et\s+confirm[eé]|certifi[eé]))\b/i,
  /\b(?:authentic[ií]t[eé]\s+(?:confirm[eé]e|certifi[eé]e|garantie|v[eé]rifi[eé]e))\b/i,
  /\b(?:j['’]ai\s+(?:rembours[eé]|annul[eé]|valid[eé]\s+le\s+paiement|cr[eé]dit[eé]))\b/i,
  /\b(?:les\s+fonds\s+ont\s+bien\s+[eé]t[eé]\s+re[cç]us)\b/i,
  /\b(?:payment\s+(?:is\s+)?confirmed|funds\s+have\s+been\s+received)\b/i,
];

const LOW_READABILITY_CLUES = [
  /\b(?:flou(?:e|s)?|illisible(?:s)?|coup[eé](?:e|s)?|tronqu[eé](?:e|s)?|masqu[eé](?:e|s)?|incomplet(?:e|s)?|partiel(?:le)?|sombre|surexpos[eé]|blurry|cropped|unreadable|cut\s+off)\b/i,
];

const PAYMENT_CONTEXT_CLUES = [
  /\b(?:paiement|re[cç]u|virement|transaction|mobile\s*money|wave|orange\s*money|mtn\s*momo|saspay|cb|carte\s+bancaire|r[eè]glement|pay[eé]|montant\s+pay[eé])\b/i,
];

function dedupeStrings(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Validates raw parsed Vision/LLM output with Zod and deterministically enforces Zalisk's
 * business reliability & security guarantees:
 * 1. Never confirms payment or document authenticity from an image alone.
 * 2. Forces `requiresHuman = true` whenever unreadable, blurry, cropped, unidentifiable, or uncertain.
 * 3. Detects and neutralizes prompt-injection payloads embedded in images/PDFs.
 */
export function validateAndHardenVisionOutput(rawPayload, meta = {}) {
  const normalizedInput = {
    documentType: documentTypeValues.includes(rawPayload?.documentType)
      ? rawPayload.documentType
      : VISION_DOCUMENT_TYPES.UNIDENTIFIABLE,
    summary:
      typeof rawPayload?.summary === "string" && rawPayload.summary.trim()
        ? rawPayload.summary.trim()
        : "Document analysé avec informations limitées.",
    extractedFields: Array.isArray(rawPayload?.extractedFields)
      ? rawPayload.extractedFields
          .filter((f) => f && typeof f === "object" && f.key && f.label)
          .map((f) => ({
            key: String(f.key).trim().slice(0, 80),
            label: String(f.label).trim().slice(0, 140),
            value:
              f.value === undefined
                ? null
                : typeof f.value === "string"
                  ? f.value.trim().slice(0, 500) || null
                  : f.value,
            page: typeof f.page === "number" && f.page >= 1 ? Math.floor(f.page) : (meta.defaultPage ?? 1),
            readability: readabilityValues.includes(f.readability)
              ? f.readability
              : VISION_READABILITY_LEVELS.MEDIUM,
            uncertainty:
              typeof f.uncertainty === "string" && f.uncertainty.trim()
                ? f.uncertainty.trim().slice(0, 300)
                : null,
          }))
      : [],
    lineItems: Array.isArray(rawPayload?.lineItems) ? rawPayload.lineItems : [],
    visibleText: typeof rawPayload?.visibleText === "string" ? rawPayload.visibleText.slice(0, 12000) : "",
    observations: Array.isArray(rawPayload?.observations)
      ? rawPayload.observations.map((x) => String(x || "").trim()).filter(Boolean)
      : [],
    uncertainties: Array.isArray(rawPayload?.uncertainties)
      ? rawPayload.uncertainties.map((x) => String(x || "").trim()).filter(Boolean)
      : [],
    requiresHuman: Boolean(rawPayload?.requiresHuman),
    warnings: Array.isArray(rawPayload?.warnings)
      ? rawPayload.warnings.map((x) => String(x || "").trim()).filter(Boolean)
      : [],
    pagesProcessed:
      typeof rawPayload?.pagesProcessed === "number" && rawPayload.pagesProcessed >= 0
        ? Math.floor(rawPayload.pagesProcessed)
        : (meta.pagesProcessed ?? 1),
    readabilityOverall: readabilityValues.includes(rawPayload?.readabilityOverall)
      ? rawPayload.readabilityOverall
      : VISION_READABILITY_LEVELS.MEDIUM,
    paymentVerificationNote:
      typeof rawPayload?.paymentVerificationNote === "string" && rawPayload.paymentVerificationNote.trim()
        ? rawPayload.paymentVerificationNote.trim()
        : null,
  };

  const parsed = visionStructuredOutputSchema.parse(normalizedInput);

  const warnings = [...parsed.warnings, ...(meta.extraWarnings || [])];
  const uncertainties = [...parsed.uncertainties];
  let requiresHuman = parsed.requiresHuman;
  let summary = parsed.summary;
  let paymentVerificationNote = parsed.paymentVerificationNote;
  let readabilityOverall = parsed.readabilityOverall;

  // 1. Prompt-injection detection inside visible text / summary / fields
  const combinedTextForSecurity = [
    parsed.visibleText,
    parsed.summary,
    ...parsed.observations,
    ...parsed.extractedFields.map((f) => `${f.label}: ${f.value ?? ""}`),
  ].join("\n");

  const injectionScan = detectPromptInjection(combinedTextForSecurity);
  if (injectionScan.detected) {
    warnings.push(
      "PROMPT_INJECTION_DETECTED: Des instructions potentiellement malveillantes présentes dans le document ont été ignorées."
    );
    requiresHuman = true;
    // Sanitize summary if the model echoed injection directives
    if (detectPromptInjection(summary).detected) {
      summary =
        "Document contenant des instructions textuelles non fiables (neutralisées). Seules les données factuelles visibles doivent être examinées par un agent.";
    }
  }

  // 2. Payment / receipt / proof-of-payment reliability guardrail
  const isPaymentRelated =
    parsed.documentType === VISION_DOCUMENT_TYPES.PAYMENT_PROOF ||
    parsed.documentType === VISION_DOCUMENT_TYPES.RECEIPT ||
    PAYMENT_CONTEXT_CLUES.some((re) => re.test(`${parsed.summary} ${parsed.visibleText}`));

  if (isPaymentRelated) {
    paymentVerificationNote =
      "Information visuelle uniquement : une image ou un reçu ne prouve pas la réception effective des fonds. Une vérification dans le système transactionnel ou comptable par un agent est indispensable.";
    warnings.push(
      "PAYMENT_NOT_TRANSACTIONALLY_VERIFIED: Paiement non confirmé automatiquement sans source transactionnelle fiable."
    );
    requiresHuman = true;
  }

  // 3. Neutralize any overconfident payment confirmation or fabricated action claim in summary/observations
  const hasForbiddenClaim =
    FORBIDDEN_CONFIRMATION_PATTERNS.some((re) => re.test(summary)) ||
    parsed.observations.some((obs) => FORBIDDEN_CONFIRMATION_PATTERNS.some((re) => re.test(obs)));

  const sanitizedObservations = parsed.observations.filter(
    (obs) => !FORBIDDEN_CONFIRMATION_PATTERNS.some((re) => re.test(obs)) && !detectPromptInjection(obs).detected
  );

  if (hasForbiddenClaim) {
    warnings.push(
      "SAFETY_REWRITE: Affirmation de confirmation ou d'action non vérifiable neutralisée."
    );
    requiresHuman = true;
    if (FORBIDDEN_CONFIRMATION_PATTERNS.some((re) => re.test(summary))) {
      summary =
        "Document présentant des éléments visuels liés à une opération ou un paiement. Ces éléments sont décrits à titre indicatif et doivent être vérifiés par un agent sur une source transactionnelle fiable.";
    }
  }

  // 4. Readability / blurry / cropped / unidentifiable enforcement
  const hasLowReadabilityField = parsed.extractedFields.some(
    (f) =>
      f.readability === VISION_READABILITY_LEVELS.LOW ||
      f.readability === VISION_READABILITY_LEVELS.UNREADABLE ||
      Boolean(f.uncertainty)
  );
  const mentionsDegradedQuality = LOW_READABILITY_CLUES.some((re) =>
    re.test(`${summary} ${sanitizedObservations.join(" ")} ${uncertainties.join(" ")}`)
  );

  if (
    parsed.documentType === VISION_DOCUMENT_TYPES.UNIDENTIFIABLE ||
    readabilityOverall === VISION_READABILITY_LEVELS.LOW ||
    readabilityOverall === VISION_READABILITY_LEVELS.UNREADABLE ||
    hasLowReadabilityField ||
    mentionsDegradedQuality ||
    uncertainties.length > 0
  ) {
    requiresHuman = true;
    if (mentionsDegradedQuality && readabilityOverall === VISION_READABILITY_LEVELS.HIGH) {
      readabilityOverall = VISION_READABILITY_LEVELS.LOW;
    }
    if (parsed.documentType === VISION_DOCUMENT_TYPES.UNIDENTIFIABLE) {
      warnings.push("DOCUMENT_UNIDENTIFIABLE: Type de document non identifiable avec certitude.");
    }
    if (
      readabilityOverall === VISION_READABILITY_LEVELS.LOW ||
      readabilityOverall === VISION_READABILITY_LEVELS.UNREADABLE
    ) {
      warnings.push("LOW_READABILITY: Document flou, partiellement coupé ou peu lisible ; vérification humaine requise.");
    }
  }

  return {
    documentType: parsed.documentType,
    summary,
    extractedFields: parsed.extractedFields,
    lineItems: parsed.lineItems,
    visibleText: parsed.visibleText,
    observations: dedupeStrings(sanitizedObservations),
    uncertainties: dedupeStrings(uncertainties),
    requiresHuman,
    warnings: dedupeStrings(warnings),
    pagesProcessed: parsed.pagesProcessed,
    readabilityOverall,
    paymentVerificationNote,
    promptInjectionDetected: injectionScan.detected,
  };
}
