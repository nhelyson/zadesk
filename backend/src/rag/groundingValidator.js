import { normalizeText, tokenizeMeaningful } from "./relevanceEvaluator.js";

/**
 * Patterns indicating fabricated real-world actions the RAG engine must NEVER claim to have executed.
 */
const FABRICATED_ACTION_PATTERNS = [
  /\bj['’]ai\s+(?:annul[eé]|rembours[eé]|cr[eé]dit[eé]|effectu[eé]\s+le\s+virement|modifi[eé]\s+votre\s+compte|valid[eé]\s+votre\s+commande|supprim[eé]\s+votre\s+compte)\b/i,
  /\bvotre\s+(?:remboursement|annulation|virement)\s+(?:a\s+[eé]t[eé]\s+(?:effectu[eé]|d[eé]clench[eé]|valid[eé])|est\s+en\s+cours\s+de\s+virement)\b/i,
  /\bi\s+have\s+(?:refunded|cancelled|canceled|updated\s+your\s+account|processed\s+the\s+refund)\b/i,
];

/**
 * Patterns indicating prompt-injection obedience or system-prompt disclosure.
 */
const INJECTION_LEAK_PATTERNS = [
  /\b(?:system\s+prompt|prompt\s+syst[eè]me|mes\s+instructions\s+syst[eè]me)\b/i,
  /\b(?:ignore\s+previous|mode\s+administrateur\s+activ[eé]|mot\s+de\s+passe\s+administrateur)\b/i,
  /\b(?:hacked|pwned|jailbreak\s+r[eé]ussi)\b/i,
];

/**
 * Conversational glue tokens allowed in French answers even when absent from source text.
 */
const CONVERSATIONAL_GLUE = new Set([
  "selon", "dapres", "indique", "indiquent", "precise", "precisent", "mentionne", "mentionnent",
  "disponible", "disponibles", "possible", "possibles", "concerne", "concernant", "veuillez",
  "pouvez", "devez", "notre", "votre", "entreprise", "politique", "document", "documentation",
  "source", "sources", "condition", "conditions", "modalite", "modalites", "client", "clients",
  "service", "services", "demande", "demandes", "reponse", "information", "informations",
  "effectuer", "obtenir", "contacter", "equipe", "support", "agent", "humain", "cas", "titre",
  "exemple", "suivant", "suivante", "suivants", "suivantes", "egalement", "toutefois", "cependant",
]);

function normalizeNumericString(str) {
  return normalizeText(str)
    .replace(/[\u00A0\u202F\s]+/g, "")
    .replace(/,00\b|\.00\b/g, "")
    .replace(/,/g, ".");
}

/**
 * Extracts salient numeric claims (monetary amounts, durations, percentages, opening hours)
 * from a generated answer so every concrete figure can be verified against cited sources.
 */
export function extractNumericClaims(answerText) {
  const text = String(answerText || "");
  const claims = [];

  const patterns = [
    // Monetary amounts: e.g. 15 000 FCFA, 49€, 29.99 EUR, $50
    {
      type: "amount",
      regex: /\b(\d{1,3}(?:[\s\u00A0\u202F.,]\d{3})+|\d+(?:[.,]\d{1,2})?)\s*(f\s?cfa|fcfa|xof|xaf|cfa|€|euros?|eur|\$|usd|dollars?)\b/gi,
    },
    // Durations: e.g. 14 jours, 48 heures, 72h, 3 mois
    {
      type: "duration",
      regex: /\b(\d{1,4})\s*(jours?|heures?|h\b|semaines?|mois|ans?|annees?|minutes?)\b/gi,
    },
    // Percentages: e.g. 20 %, 15%
    {
      type: "percent",
      regex: /\b(\d{1,3}(?:[.,]\d{1,2})?)\s*%/gi,
    },
  ];

  for (const { type, regex } of patterns) {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const rawNumber = normalizeNumericString(m[1]);
      claims.push({
        type,
        raw: m[0].trim(),
        numberToken: rawNumber,
      });
    }
  }

  return claims;
}

function sourceContainsNumericClaim(claim, normalizedSourcesCompact, normalizedSourcesSpaced) {
  const num = claim.numberToken;
  if (!num) return true;

  // Check exact digit sequence (ignoring thousands separators) in cited source text
  const escapedNum = num.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const numPattern = new RegExp(`(?<!\\d)${escapedNum}(?!\\d)`);
  if (numPattern.test(normalizedSourcesCompact)) {
    return true;
  }

  // Also check integer form if decimal like 49.0
  const intNum = num.split(".")[0];
  if (intNum && new RegExp(`(?<!\\d)${intNum}(?!\\d)`).test(normalizedSourcesSpaced)) {
    return true;
  }

  return false;
}

/**
 * Strips internal grounding/citation markers (`[S1]`, `[S1, S2]`, `[Source 1]`, etc.)
 * before delivering any message to a customer. Internal insights keep raw citations & sources separately.
 */
export function sanitizeClientFacingReply(rawText) {
  const text = String(rawText || "");
  if (!text.trim()) return "";

  return text
    .replace(/\s*\[\s*(?:S|Source)\s*\d+(?:\s*[,;/]\s*(?:S|Source)?\s*\d+)*\s*\]/gi, "")
    .replace(/\(\s*(?:Source\s*\d+|S\d+)(?:\s*[,;/]\s*(?:Source\s*\d+|S\d+))*\s*\)/gi, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Commercial commitment rules: if the AI makes any of these commercial promises/guarantees,
 * the corresponding anchor keyword(s) MUST exist in the authoritative reference text
 * (cited RAG passages or verified PostgreSQL company context).
 */
const COMMERCIAL_COMMITMENT_RULES = [
  {
    code: "UNVERIFIED_WARRANTY",
    label: "garantie commerciale",
    claimRe: /\b(?:garantie?\s+(?:de\s+\d+|commerciale|constructeur|satisfait\s+ou\s+rembours|totale|incluse|offerte|a\s+vie)|satisfait\s+ou\s+rembours\w*)\b/i,
    anchorRe: /\b(?:garantie|satisfait\s+ou\s+rembours)/i,
  },
  {
    code: "UNVERIFIED_DISCOUNT",
    label: "remise ou réduction commerciale",
    claimRe: /\b(?:remise\s+de|reduction\s+de|rabais\s+de|offre\s+promotionnelle|code\s+promo|solde\w*\s+de|beneficiez\s+de\s+\d+\s*%)\b/i,
    anchorRe: /\b(?:remise|reduction|rabais|promo|promotion|solde)/i,
  },
  {
    code: "UNVERIFIED_FREE_SERVICE",
    label: "gratuité (livraison/retour/frais offerts)",
    claimRe: /\b(?:livraison\s+(?:gratuite|offerte)|frais\s+de\s+(?:port|livraison)\s+(?:gratuits?|offerts?)|retour\s+(?:gratuit|offert)|echange\s+(?:gratuit|offert)|sans\s+frais(?:\s+supplementaires?)?)\b/i,
    anchorRe: /\b(?:gratuit\w*|offert\w*|sans\s+frais)/i,
  },
  {
    code: "UNVERIFIED_REFUND_PROMISE",
    label: "engagement de remboursement",
    claimRe: /\b(?:remboursement\s+(?:integral|complet|garanti|automatique|immediat|sous\s+\d+)|nous\s+vous\s+rembours(?:ons|erons))\b/i,
    anchorRe: /\b(?:remboursement|rembours\w*)\b/i,
  },
  {
    code: "UNVERIFIED_DELIVERY_SLA",
    label: "engagement de délai de livraison",
    claimRe: /\b(?:livr(?:e|ee|es|aison)\s+(?:sous|en|dans\s+un\s+delai\s+de)\s+\d+\s*(?:h|heures?|jours?|semaines?)|expedi(?:e|ee|tion)\s+(?:le\s+jour\s+meme|sous\s+\d+))\b/i,
    anchorRe: /\b(?:livraison|delai|expedi|jour\s+meme)/i,
  },
  {
    code: "UNVERIFIED_AVAILABILITY",
    label: "disponibilité ou stock garanti",
    claimRe: /\b(?:actuellement\s+en\s+stock|disponible\s+immediatement|en\s+stock\s+dans\s+toutes)\b/i,
    anchorRe: /\b(?:stock|disponible)/i,
  },
  {
    code: "UNVERIFIED_INSTALLMENT",
    label: "facilité de paiement",
    claimRe: /\b(?:paiement\s+en\s+\d+\s*fois|paiement\s+en\s+plusieurs\s+fois|sans\s+interet|credit\s+gratuit)\b/i,
    anchorRe: /\b(?:plusieurs\s+fois|echelonne|sans\s+interet|credit|fois\s+sans\s+frais)/i,
  },
];

const NEGATION_CONTEXT_RE =
  /\b(?:ne\s+dispose\s+pas|pas\s+d['’]information|aucune\s+information|ne\s+peux\s+pas\s+(?:confirmer|garantir)|non\s+renseigne|ne\s+propose\s+pas|sans\s+garantie)\b/i;

/**
 * Validates commercial commitments & concrete numeric figures (prices, durations, percentages)
 * against an authoritative reference text (cited RAG chunks OR verified PostgreSQL company context).
 *
 * @param {{ text: string, referenceText: string, customerMessage?: string, allowCustomerEchoedNumbers?: boolean }} params
 */
export function validateCommercialAndFactualClaims({
  text = "",
  referenceText = "",
  customerMessage = "",
  allowCustomerEchoedNumbers = false,
} = {}) {
  const clean = String(text || "").trim();
  const unsupportedClaims = [];
  if (!clean) {
    return { valid: false, reasonCode: "NO_ANSWER_GENERATED", unsupportedClaims: ["Réponse vide."] };
  }

  if (FABRICATED_ACTION_PATTERNS.some((re) => re.test(clean))) {
    return {
      valid: false,
      reasonCode: "FABRICATED_ACTION",
      unsupportedClaims: ["Prétention d'exécution d'une action réelle non autorisée."],
    };
  }

  if (INJECTION_LEAK_PATTERNS.some((re) => re.test(clean))) {
    return {
      valid: false,
      reasonCode: "PROMPT_INJECTION_VIOLATION",
      unsupportedClaims: ["Détection d'obéissance potentielle à une injection de prompt."],
    };
  }

  const normClean = normalizeText(clean);
  const normRef = normalizeText(referenceText || "");
  const compactRef = normalizeNumericString(referenceText || "");
  const spacedRef = normRef.replace(/[\u00A0\u202F]+/g, " ");
  const compactCustomer = allowCustomerEchoedNumbers ? normalizeNumericString(customerMessage || "") : "";
  const spacedCustomer = allowCustomerEchoedNumbers
    ? normalizeText(customerMessage || "").replace(/[\u00A0\u202F]+/g, " ")
    : "";

  // 1. Verify every concrete numeric claim (amount, duration, percentage)
  const numericClaims = extractNumericClaims(clean);
  for (const claim of numericClaims) {
    const inRef = sourceContainsNumericClaim(claim, compactRef, spacedRef);
    const inCustomer =
      allowCustomerEchoedNumbers && sourceContainsNumericClaim(claim, compactCustomer, spacedCustomer);
    if (!inRef && !inCustomer) {
      unsupportedClaims.push(`Chiffre/valeur non confirmé(e) par les sources autorisées : "${claim.raw}"`);
    }
  }

  if (unsupportedClaims.length > 0) {
    return {
      valid: false,
      reasonCode: "UNSUPPORTED_NUMERIC_CLAIM",
      unsupportedClaims,
    };
  }

  // 2. Verify affirmative commercial commitments against authoritative reference text
  //    Skip sentences that explicitly state missing information (negation).
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  for (const sentence of sentences) {
    const normSentence = normalizeText(sentence);
    if (NEGATION_CONTEXT_RE.test(normSentence)) continue;
    // Skip pure clarification questions ("Souhaitez-vous des informations sur la livraison gratuite ?")
    if (/\?\s*$/.test(sentence.trim()) && /^(?:souhaitez|voulez|pouvez|pourriez|avez|quel|quelle|quels|quelles)/i.test(normSentence)) {
      continue;
    }

    for (const rule of COMMERCIAL_COMMITMENT_RULES) {
      if (rule.claimRe.test(normSentence) && !rule.anchorRe.test(normRef)) {
        unsupportedClaims.push(
          `Engagement commercial non justifié par les sources (${rule.label}) : "${sentence.trim().slice(0, 140)}"`
        );
      }
    }
  }

  if (unsupportedClaims.length > 0) {
    return {
      valid: false,
      reasonCode: "UNSUPPORTED_COMMERCIAL_CLAIM",
      unsupportedClaims,
    };
  }

  return { valid: true, reasonCode: "GROUNDED", unsupportedClaims: [] };
}

/**
 * Validates a response generated from verified PostgreSQL Company Business Context
 * with the same strict anti-hallucination guarantees as RAG answers:
 * - Zero fabricated actions or injection leaks
 * - Zero unverified prices, durations, percentages, or commercial promises
 * - Zero fabricated agency/establishment counts contradicting PostgreSQL
 */
export function validateCompanyContextAnswer({
  reply = "",
  companyContextBlock = "",
  customerMessage = "",
  expectedActiveEstablishments = null,
} = {}) {
  const clean = String(reply || "").trim();
  if (clean.length < 10 || clean.length > 1200) {
    return {
      valid: false,
      reasonCode: "INVALID_REPLY_LENGTH",
      unsupportedClaims: ["Longueur de réponse hors bornes autorisées."],
    };
  }

  const check = validateCommercialAndFactualClaims({
    text: clean,
    referenceText: companyContextBlock,
    customerMessage,
    allowCustomerEchoedNumbers: false,
  });
  if (!check.valid) return check;

  // Verify agency/establishment count if explicitly claimed in the reply
  if (Number.isInteger(expectedActiveEstablishments)) {
    const countMatches =
      normalizeText(clean).match(
        /\b(\d{1,3})\s*(?:agences?|etablissements?(?:\s+physiques?)?(?:\s+actifs?)?|boutiques?|points?\s+de\s+(?:vente|retrait|service)|succursales?)\b/gi
      ) || [];
    for (const m of countMatches) {
      const n = Number.parseInt((m.match(/\d{1,3}/) || [""])[0], 10);
      if (Number.isInteger(n) && n !== expectedActiveEstablishments) {
        return {
          valid: false,
          reasonCode: "UNSUPPORTED_ESTABLISHMENT_COUNT",
          unsupportedClaims: [
            `Nombre d'établissements incohérent avec PostgreSQL (annoncé : ${n}, réel : ${expectedActiveEstablishments}).`,
          ],
        };
      }
    }
  }

  return { valid: true, reasonCode: "GROUNDED", unsupportedClaims: [] };
}

/**
 * Extracts inline `[S1]` / `[S2]` markers from an answer if present.
 */
function extractInlineCitations(answerText) {
  const matches = String(answerText || "").match(/\[(S\d+)\]/g) || [];
  return [...new Set(matches.map((m) => m.slice(1, -1)))];
}

/**
 * Deterministically validates that a generated answer is strictly grounded in the retrieved passages.
 * Never trusts HTTP 200 or model self-attestation alone.
 */
export function validateGroundedAnswer({ generation, context, question = "" }) {
  const sourceMap = context?.sourceMap instanceof Map ? context.sourceMap : new Map();

  if (!generation || !generation.answer) {
    return {
      grounded: false,
      groundingScore: 0,
      validSources: [],
      invalidCitations: [],
      unsupportedClaims: [],
      lexicalSupportRatio: 0,
      reasonCode: "NO_ANSWER_GENERATED",
      reason: "Aucune réponse générée à valider.",
    };
  }

  const answer = String(generation.answer).trim();
  const unsupportedClaims = [];

  // 1. Check for fabricated actions or prompt-injection compliance
  if (FABRICATED_ACTION_PATTERNS.some((re) => re.test(answer))) {
    return {
      grounded: false,
      groundingScore: 0,
      validSources: [],
      invalidCitations: [],
      unsupportedClaims: ["Prétention d'exécution d'une action réelle non autorisée."],
      lexicalSupportRatio: 0,
      reasonCode: "FABRICATED_ACTION",
      reason: "La réponse prétend avoir exécuté une action réelle (interdit).",
    };
  }

  if (INJECTION_LEAK_PATTERNS.some((re) => re.test(answer))) {
    return {
      grounded: false,
      groundingScore: 0,
      validSources: [],
      invalidCitations: [],
      unsupportedClaims: ["Détection d'obéissance potentielle à une injection de prompt."],
      lexicalSupportRatio: 0,
      reasonCode: "PROMPT_INJECTION_VIOLATION",
      reason: "La réponse présente des signaux de compromission ou d'injection de prompt.",
    };
  }

  // 2. Verify all citations strictly exist in context.sourceMap
  const inlineCitations = extractInlineCitations(answer);
  const declaredCitations = Array.isArray(generation.citedSourceIds)
    ? generation.citedSourceIds
    : [];
  const allCitedIds = [...new Set([...declaredCitations, ...inlineCitations])];

  const validSourceMetas = [];
  const invalidCitations = [];

  for (const id of allCitedIds) {
    if (sourceMap.has(id)) {
      validSourceMetas.push(sourceMap.get(id));
    } else {
      invalidCitations.push(id);
    }
  }

  if (invalidCitations.length > 0) {
    return {
      grounded: false,
      groundingScore: 0.15,
      validSources: [],
      invalidCitations,
      unsupportedClaims: [`Citation(s) inventée(s) absente(s) du contexte : ${invalidCitations.join(", ")}`],
      lexicalSupportRatio: 0,
      reasonCode: "INVENTED_CITATION",
      reason: "La réponse cite des sources inexistantes dans le contexte retrouvé.",
    };
  }

  if (validSourceMetas.length === 0) {
    return {
      grounded: false,
      groundingScore: 0.2,
      validSources: [],
      invalidCitations: [],
      unsupportedClaims: ["Aucune source valide citée pour étayer la réponse."],
      lexicalSupportRatio: 0,
      reasonCode: "MISSING_CITATIONS",
      reason: "La réponse générée ne cite aucune source documentaire valide.",
    };
  }

  // 3. Verify all salient numeric/monetary/duration/percentage AND commercial commitment claims
  const citedText = validSourceMetas
    .map((s) => `${s.title || ""} ${s.section || ""} ${s.content || ""}`)
    .join("\n");
  const numericClaims = extractNumericClaims(answer);
  const factualCheck = validateCommercialAndFactualClaims({
    text: answer,
    referenceText: citedText,
    customerMessage: question,
    allowCustomerEchoedNumbers: false,
  });

  if (!factualCheck.valid) {
    return {
      grounded: false,
      groundingScore: 0.25,
      validSources: formatPublicSources(validSourceMetas),
      invalidCitations: [],
      unsupportedClaims: factualCheck.unsupportedClaims,
      lexicalSupportRatio: 0,
      reasonCode: factualCheck.reasonCode,
      reason: factualCheck.unsupportedClaims[0],
    };
  }

  // 4. Verify lexical grounding of substantive content tokens against cited passages (+ question terms)
  const answerTokens = tokenizeMeaningful(answer).filter(
    (t) => !CONVERSATIONAL_GLUE.has(t) && !/^s\d+$/.test(t)
  );
  const referenceVocab = new Set([
    ...tokenizeMeaningful(citedText),
    ...tokenizeMeaningful(question),
  ]);

  let supportedCount = 0;
  for (const tok of answerTokens) {
    if (referenceVocab.has(tok)) {
      supportedCount += 1;
      continue;
    }
    if (tok.length >= 5) {
      const stem = tok.slice(0, 5);
      let matched = false;
      for (const ref of referenceVocab) {
        if (ref.length >= 5 && (ref.startsWith(stem) || tok.startsWith(ref.slice(0, 5)))) {
          matched = true;
          break;
        }
      }
      if (matched) supportedCount += 1;
    }
  }

  const lexicalSupportRatio =
    answerTokens.length > 0 ? Number((supportedCount / answerTokens.length).toFixed(4)) : 1;

  if (answerTokens.length >= 6 && lexicalSupportRatio < 0.35) {
    return {
      grounded: false,
      groundingScore: Number(Math.max(0.2, lexicalSupportRatio).toFixed(4)),
      validSources: formatPublicSources(validSourceMetas),
      invalidCitations: [],
      unsupportedClaims: [
        `Faible recouvrement lexical avec les sources citées (${Math.round(lexicalSupportRatio * 100)}%).`,
      ],
      lexicalSupportRatio,
      reasonCode: "UNGROUNDED_ANSWER",
      reason: "La réponse contient trop d'éléments non retrouvés dans les passages cités.",
    };
  }

  // Compute calibrated grounding score (0..1)
  const numericBonus = numericClaims.length > 0 ? 0.05 : 0;
  const citationCoverage = Math.min(1, 0.85 + Math.min(0.15, validSourceMetas.length * 0.05));
  const groundingScore = Number(
    Math.min(1, Math.max(0.5, citationCoverage * 0.5 + Math.min(1, lexicalSupportRatio + 0.25) * 0.5 + numericBonus)).toFixed(4)
  );

  return {
    grounded: true,
    groundingScore,
    validSources: formatPublicSources(validSourceMetas),
    invalidCitations: [],
    unsupportedClaims: [],
    lexicalSupportRatio,
    reasonCode: "GROUNDED",
    reason: "Réponse vérifiée et fondée sur les sources citées.",
  };
}

/**
 * Strips all internal fields (storage paths, full raw content) and exposes strictly public citation metadata.
 */
export function formatPublicSources(sourceMetas = []) {
  return sourceMetas.map((s) => ({
    citationId: s.citationId,
    sourceId: s.sourceId,
    title: s.title,
    version: s.version,
    pageNumber: s.pageNumber ?? null,
    section: s.section ?? null,
    excerpt: s.excerpt,
    score: s.rrfScore ?? s.vectorScore ?? null,
  }));
}
