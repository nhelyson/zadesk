import { RAG_POLICY_DEFAULTS, RAG_RELEVANCE_TIER } from "./ragConfig.js";

const FRENCH_STOPWORDS = new Set([
  "le", "la", "les", "de", "du", "des", "un", "une", "au", "aux", "en", "et", "ou", "ni",
  "est", "sont", "etre", "suis", "etes", "sommes", "etait", "sera", "avoir", "avez", "avons",
  "ont", "ai", "as", "il", "elle", "ils", "elles", "on", "nous", "vous", "je", "tu", "me",
  "te", "se", "ce", "cet", "cette", "ces", "ca", "cela", "celui", "celle", "mon", "ma", "mes",
  "ton", "ta", "tes", "son", "sa", "ses", "notre", "nos", "votre", "vos", "leur", "leurs",
  "que", "qui", "quoi", "dont", "quel", "quelle", "quels", "quelles", "quand", "comment",
  "pourquoi", "ou", "combien", "pour", "par", "dans", "sur", "sous", "avec", "sans", "chez",
  "vers", "entre", "plus", "moins", "tres", "bien", "tout", "tous", "toute", "toutes", "pas",
  "ne", "non", "oui", "si", "mais", "donc", "car", "comme", "aussi", "alors", "puis", "peut",
  "peux", "pouvez", "faut", "faire", "fait", "bonjour", "salut", "merci", "svp", "sil", "plait",
  "the", "is", "are", "for", "with", "what", "how", "can", "you", "your", "our", "from", "that",
]);

const PRICING_QUERY_PATTERNS = [
  /\btarif(?:s|aire|aires)?\b/i,
  /\bprix\b/i,
  /\bco[uû]t(?:s|e|ent)?\b/i,
  /\bcombien\b/i,
  /\bfrais\b/i,
  /\bmontant(?:s)?\b/i,
  /\babonnement(?:s)?\b/i,
  /\bfactur(?:e|ation|er)\b/i,
  /\bdevis\b/i,
  /\bpay(?:er|ant|ement)\b/i,
  /\b(?:fcfa|xof|xaf|cfa|euros?|eur|usd|dollars?)\b/i,
  /\bprice|pricing|cost|fee|fees\b/i,
];

const PRICING_EVIDENCE_PATTERNS = [
  /\b\d[\d\s.,]*\s*(?:f\s?cfa|fcfa|xof|xaf|cfa|€|euros?|eur|\$|usd|dollars?|dh|mad|tnd|gbp|£)\b/i,
  /(?:€|\$|£)\s*\d[\d\s.,]*/i,
  /\b\d[\d\s.,]*\s*(?:\/\s*(?:mois|an|annee|jour|heure|utilisateur|agent|siege))\b/i,
  /\b(?:gratuit(?:e|s)?|offert(?:e|s)?|sans\s+frais|aucun\s+frais|0\s*(?:fcfa|€|eur|usd))\b/i,
];

const VAGUE_QUERY_PATTERNS = [
  /^(?:c['’]?est\s+combien|combien\s+ca\s+coute|quel(?:s)?\s+(?:est|sont)\s+(?:le|les)\s+(?:tarifs?|prix|conditions?|offres?|services?|produits?))[\s?!.]*$/i,
  /^(?:comment\s+(?:ca|cela)\s+marche|comment\s+faire|des?\s+infos?|plus\s+d['’]?infos?|pouvez[- ]vous\s+m['’]?aider|j['’]?ai\s+un\s+probleme)[\s?!.]*$/i,
  /^(?:quelles?\s+sont\s+les\s+(?:modalites|regles|options|delais?))[\s?!.]*$/i,
];

export function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function tokenizeMeaningful(text) {
  const normalized = normalizeText(text);
  const raw = normalized.match(/[a-z0-9]{2,}/g) || [];
  return [...new Set(raw.filter((w) => !FRENCH_STOPWORDS.has(w)))];
}

function levenshteinBounded(a, b, maxDist = 1) {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev = curr;
  }
  return prev[b.length];
}

function tokenMatchesVocabulary(queryToken, docTokens) {
  if (docTokens.has(queryToken)) return true;
  if (queryToken.length < 4) return false;
  const maxEdit = queryToken.length >= 6 ? 2 : 1;
  for (const dt of docTokens) {
    if (dt.length < 4) continue;
    // French plural/inflection prefix match (e.g. rembourser / remboursement / remboursemnt)
    if (dt.startsWith(queryToken.slice(0, 5)) || queryToken.startsWith(dt.slice(0, 5))) {
      return true;
    }
    if (levenshteinBounded(queryToken, dt, maxEdit) <= maxEdit) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether the question asks about pricing/costs and whether retrieved passages provide numeric pricing evidence.
 */
export function evaluatePricingCoverage(question, passages) {
  const normalizedQ = normalizeText(question);
  const asksPricing = PRICING_QUERY_PATTERNS.some((re) => re.test(normalizedQ));
  if (!asksPricing) {
    return { asksPricing: false, hasPricingEvidence: true, missingPricing: false };
  }

  const combined = passages.map((p) => `${p.title || ""} ${p.section || ""} ${p.content || ""}`).join("\n");
  const hasPricingEvidence = PRICING_EVIDENCE_PATTERNS.some((re) => re.test(combined));

  return {
    asksPricing: true,
    hasPricingEvidence,
    missingPricing: !hasPricingEvidence,
  };
}

const GENERIC_DURATION_CONTEXT_TOKENS = new Set([
  "delai", "delais", "duree", "durees", "temps", "periode", "periodes",
  "jour", "jours", "heure", "heures", "semaine", "semaines", "mois", "an", "ans", "annee", "annees",
  "ouvres", "ouvrees", "calendaires", "maximum", "minimum", "limite", "avant", "apres", "sous", "avance",
  "faut", "peut", "doit", "client", "clients", "commande", "produit", "service",
]);

/**
 * Deterministic contradiction detector across distinct retrieved passages/sources.
 * Only flags conflicting durations across distinct sources when their local windows share
 * at least one SPECIFIC domain/subject token (e.g. remboursement, annulation, livraison, garantie)
 * relevant to the user's question — preventing false positives across unrelated policies.
 */
export function detectContradictions(passages, queryTokens = []) {
  if (!Array.isArray(passages) || passages.length < 2) {
    return { hasContradiction: false, details: [], conflictingSourceIds: [] };
  }

  // Filter query tokens down to specific domain terms (excluding generic words like "delai"/"duree")
  const specificQueryTokens = queryTokens.filter(
    (qt) => qt.length >= 4 && !GENERIC_DURATION_CONTEXT_TOKENS.has(qt)
  );

  // If the question has no specific domain terms (e.g. ultra-vague "C'est combien ?"),
  // do not manufacture contradictions across unrelated policies.
  if (specificQueryTokens.length === 0) {
    return { hasContradiction: false, details: [], conflictingSourceIds: [] };
  }

  const topPassages = passages.slice(0, 5);
  const details = [];
  const conflictingSources = new Set();

  // Track duration occurrences per (unit, specificDomainToken) -> Map<value, Set<sourceId>>
  const durationByTopic = new Map();
  const durationRegex = /\b(\d{1,3})\s*(jours?|heures?|h\b|semaines?|mois)\b/gi;

  // Polarity signals
  const positiveRefund = /\b(remboursement\s+(?:integral|complet|possible|garanti|accepte)|remboursable|rembourse\s+sous)\b/i;
  const negativeRefund = /\b(aucun\s+remboursement|non\s+remboursable|pas\s+de\s+remboursement|ni\s+repris\s+ni\s+echange|jamais\s+rembourse)\b/i;

  const positiveFree = /\b(livraison\s+gratuite|frais\s+de\s+livraison\s+offerts?|sans\s+frais\s+de\s+livraison)\b/i;
  const negativeFree = /\b(livraison\s+payante|frais\s+de\s+livraison\s+(?:de|a\s+partir\s+de)\s+\d+)\b/i;

  const refundPosSources = new Set();
  const refundNegSources = new Set();
  const shipPosSources = new Set();
  const shipNegSources = new Set();

  const relevantPassages = topPassages.filter((p) => {
    const pTokens = new Set(tokenizeMeaningful(`${p.title || ""} ${p.section || ""} ${p.content || ""}`));
    return specificQueryTokens.some((qt) => tokenMatchesVocabulary(qt, pTokens));
  });

  if (relevantPassages.length < 2) {
    return { hasContradiction: false, details: [], conflictingSourceIds: [] };
  }

  for (const p of relevantPassages) {
    const rawContent = String(p.content || "");
    const norm = normalizeText(rawContent);
    const sid = p.sourceId || p.title || `chunk_${p.chunkIndex}`;

    // Inspect sentence-by-sentence so durations from one section/clause never bleed into another topic
    const sentences = norm.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
    for (const sentence of sentences) {
      const sentenceTokens = new Set(tokenizeMeaningful(sentence));
      const matchedSpecificTopics = specificQueryTokens.filter((qt) =>
        tokenMatchesVocabulary(qt, sentenceTokens)
      );
      if (matchedSpecificTopics.length === 0) continue;

      let m;
      durationRegex.lastIndex = 0;
      while ((m = durationRegex.exec(sentence)) !== null) {
        const value = Number.parseInt(m[1], 10);
        let unit = m[2];
        if (unit.startsWith("jour")) unit = "jours";
        else if (unit.startsWith("heure") || unit === "h") unit = "heures";
        else if (unit.startsWith("semaine")) unit = "semaines";
        else if (unit.startsWith("mois")) unit = "mois";

        for (const topic of matchedSpecificTopics) {
          const topicKey = `${unit}::${topic}`;
          if (!durationByTopic.has(topicKey)) durationByTopic.set(topicKey, new Map());
          const byVal = durationByTopic.get(topicKey);
          if (!byVal.has(value)) byVal.set(value, new Set());
          byVal.get(value).add(sid);
        }
      }
    }

    if (positiveRefund.test(norm) && !negativeRefund.test(norm)) refundPosSources.add(sid);
    if (negativeRefund.test(norm)) refundNegSources.add(sid);

    if (positiveFree.test(norm) && !negativeFree.test(norm)) shipPosSources.add(sid);
    if (negativeFree.test(norm)) shipNegSources.add(sid);
  }

  // Flag conflicting durations across DISTINCT sources sharing the SAME specific domain topic & unit
  const reportedUnits = new Set();
  for (const [topicKey, byVal] of durationByTopic.entries()) {
    const [unit] = topicKey.split("::");
    const distinctValues = [...byVal.keys()];
    if (distinctValues.length >= 2) {
      const allSourcesForTopic = new Set();
      for (const sSet of byVal.values()) {
        for (const s of sSet) allSourcesForTopic.add(s);
      }
      if (allSourcesForTopic.size >= 2 && !reportedUnits.has(unit)) {
        reportedUnits.add(unit);
        details.push(
          `Délais contradictoires détectés entre plusieurs sources (${distinctValues.sort((a, b) => a - b).join(" vs ")} ${unit}).`
        );
        for (const s of allSourcesForTopic) conflictingSources.add(s);
      }
    }
  }

  // Flag direct policy polarity conflicts across distinct sources (only if query touches refund/shipping)
  const asksRefund = specificQueryTokens.some((t) => t.startsWith("rembours") || t.startsWith("retour"));
  if (asksRefund && refundPosSources.size > 0 && refundNegSources.size > 0) {
    const combined = new Set([...refundPosSources, ...refundNegSources]);
    if (combined.size >= 2) {
      details.push("Contradiction entre sources sur l'éligibilité au remboursement.");
      for (const s of combined) conflictingSources.add(s);
    }
  }

  const asksShipping = specificQueryTokens.some((t) => t.startsWith("livrais") || t.startsWith("expedi"));
  if (asksShipping && shipPosSources.size > 0 && shipNegSources.size > 0) {
    const combined = new Set([...shipPosSources, ...shipNegSources]);
    if (combined.size >= 2) {
      details.push("Contradiction entre sources sur la gratuité ou facturation de la livraison.");
      for (const s of combined) conflictingSources.add(s);
    }
  }

  return {
    hasContradiction: details.length > 0,
    details,
    conflictingSourceIds: [...conflictingSources],
  };
}

/**
 * Detects whether a user question is too vague or ambiguous relative to retrieved passages
 * and therefore warrants a targeted clarification question instead of guessing.
 */
export function detectAmbiguity(question, passages, queryTokens) {
  const normQ = normalizeText(question).trim();

  // Explicit ultra-vague phrasing
  if (VAGUE_QUERY_PATTERNS.some((re) => re.test(normQ))) {
    return {
      isAmbiguous: true,
      clarificationHint:
        "Pouvez-vous préciser le produit, le service ou la situation exacte concernée par votre demande ?",
    };
  }

  // Very short underspecified query (e.g. "tarif ?", "délai ?", "conditions ?") when multiple distinct sources/sections match
  if (queryTokens.length <= 1 && passages.length >= 2) {
    const distinctTopics = [...new Set(passages.map((p) => p.section || p.title).filter(Boolean))].slice(0, 3);
    if (distinctTopics.length >= 2) {
      return {
        isAmbiguous: true,
        clarificationHint: `Votre question peut concerner plusieurs sujets (${distinctTopics.join(", ")}). Lequel souhaitez-vous préciser ?`,
      };
    }
  }

  return { isAmbiguous: false, clarificationHint: null };
}

/**
 * Deterministic relevance & sufficiency evaluator (zero additional LLM call).
 * Separates raw vector similarity, lexical coverage, hybrid consensus, missing facts, ambiguity, and contradictions.
 */
export function evaluateRetrievalRelevance(question, passages = [], options = {}) {
  const minVectorHigh = options.minVectorScoreForHigh ?? RAG_POLICY_DEFAULTS.minVectorScoreForHigh;
  const minVectorPartial = options.minVectorScoreForPartial ?? RAG_POLICY_DEFAULTS.minVectorScoreForPartial;

  const queryTokens = tokenizeMeaningful(question);

  if (!Array.isArray(passages) || passages.length === 0) {
    return {
      tier: RAG_RELEVANCE_TIER.NONE,
      retrievalScore: 0,
      bestVectorScore: 0,
      bestTextScore: 0,
      lexicalCoverage: 0,
      hybridOverlapCount: 0,
      isSufficient: false,
      isAmbiguous: false,
      clarificationHint: null,
      missingPricing: false,
      contradiction: { hasContradiction: false, details: [], conflictingSourceIds: [] },
      reasons: ["Aucun passage pertinent trouvé dans la base documentaire active."],
    };
  }

  const bestVectorScore = Math.max(0, ...passages.map((p) => Number(p.vectorScore || 0)));
  const bestTextScore = Math.max(0, ...passages.map((p) => Number(p.textScore || 0)));
  const hybridOverlapCount = passages.filter(
    (p) => Array.isArray(p.matchedBy) && p.matchedBy.includes("vector") && p.matchedBy.includes("text")
  ).length;

  // Compute typo-tolerant lexical coverage against top 3 passages
  const topContent = passages
    .slice(0, 3)
    .map((p) => `${p.title || ""} ${p.section || ""} ${p.content || ""}`)
    .join(" ");
  const docTokens = new Set(tokenizeMeaningful(topContent));

  const matchedTokens = queryTokens.filter((qt) => tokenMatchesVocabulary(qt, docTokens));
  const lexicalCoverage =
    queryTokens.length > 0 ? Number((matchedTokens.length / queryTokens.length).toFixed(4)) : 0;

  const pricingCheck = evaluatePricingCoverage(question, passages);
  const contradiction = detectContradictions(passages, queryTokens);
  const ambiguity = detectAmbiguity(question, passages, queryTokens);

  // Calibrated deterministic retrieval score in [0, 1]
  // Note: MongoDB cosine vectorSearchScore is (1 + cos)/2 in [0, 1]; typical unrelated French text sits ~0.55–0.65,
  // strong matches sit ~0.75–0.92.
  const vecComponent = Math.max(0, Math.min(1, (bestVectorScore - 0.5) / 0.42));
  const textSignal = bestTextScore > 0 ? Math.min(1, 0.45 + Math.log1p(bestTextScore) / 4) : 0;
  const hybridBonus = hybridOverlapCount > 0 ? 0.08 : 0;

  let retrievalScore = Number(
    Math.max(
      0,
      Math.min(1, vecComponent * 0.52 + lexicalCoverage * 0.34 + textSignal * 0.14 + hybridBonus)
    ).toFixed(4)
  );

  const reasons = [];
  let tier = RAG_RELEVANCE_TIER.WEAK;

  const hasZeroSemanticAndLexical =
    bestVectorScore < 0.58 && lexicalCoverage < 0.15 && bestTextScore === 0;

  if (ambiguity.isAmbiguous) {
    tier = RAG_RELEVANCE_TIER.PARTIALLY_RELEVANT;
    retrievalScore = Math.min(Math.max(retrievalScore, 0.45), 0.68);
    reasons.push("Question trop générale ou ambiguë vis-à-vis des documents disponibles.");
  } else if (hasZeroSemanticAndLexical) {
    tier = RAG_RELEVANCE_TIER.NONE;
    retrievalScore = Math.min(retrievalScore, 0.2);
    reasons.push("Similarité vectorielle et recouvrement lexical insuffisants.");
  } else if (pricingCheck.missingPricing) {
    tier = RAG_RELEVANCE_TIER.WEAK;
    retrievalScore = Math.min(retrievalScore, 0.45);
    reasons.push("Question tarifaire sans montant ni condition tarifaire trouvée dans les sources.");
  } else if (contradiction.hasContradiction) {
    tier = RAG_RELEVANCE_TIER.PARTIALLY_RELEVANT;
    retrievalScore = Math.min(retrievalScore, 0.62);
    reasons.push(...contradiction.details);
  } else if (
    (bestVectorScore >= minVectorHigh && (lexicalCoverage >= 0.35 || bestTextScore > 0)) ||
    (bestVectorScore >= minVectorPartial && lexicalCoverage >= 0.6 && hybridOverlapCount >= 1) ||
    (bestVectorScore === 0 && bestTextScore >= 1.5 && lexicalCoverage >= 0.6)
  ) {
    tier = RAG_RELEVANCE_TIER.VERY_RELEVANT;
    reasons.push("Passages fortement pertinents confirmés par recherche hybride.");
  } else if (
    bestVectorScore >= minVectorPartial ||
    (bestTextScore > 0 && lexicalCoverage >= 0.35)
  ) {
    tier = RAG_RELEVANCE_TIER.PARTIALLY_RELEVANT;
    reasons.push("Passages partiellement pertinents ; couverture incomplète.");
  } else {
    tier = RAG_RELEVANCE_TIER.WEAK;
    reasons.push("Pertinence faible des passages retrouvés.");
  }

  const isSufficient =
    (tier === RAG_RELEVANCE_TIER.VERY_RELEVANT || tier === RAG_RELEVANCE_TIER.PARTIALLY_RELEVANT) &&
    !pricingCheck.missingPricing &&
    !contradiction.hasContradiction &&
    !ambiguity.isAmbiguous;

  return {
    tier,
    retrievalScore,
    bestVectorScore: Number(bestVectorScore.toFixed(4)),
    bestTextScore: Number(bestTextScore.toFixed(4)),
    lexicalCoverage,
    hybridOverlapCount,
    isSufficient,
    isAmbiguous: ambiguity.isAmbiguous,
    clarificationHint: ambiguity.clarificationHint,
    missingPricing: pricingCheck.missingPricing,
    contradiction,
    reasons,
  };
}
