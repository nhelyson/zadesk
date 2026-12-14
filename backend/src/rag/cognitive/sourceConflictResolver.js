/**
 * Strict Documentary Grounding & Source Conflict Resolver for Zalisk Cognitive Brain.
 *
 * Enforces:
 * 1. Strict multi-tenant isolation: any source from another workspace is rejected immediately.
 * 2. Documentary priority hierarchy: active validated version supersedes superseded/older versions
 *    of the same document group; verified PostgreSQL records have higher priority than stale docs
 *    when explicitly marked authoritative.
 * 3. Contradiction detection: when two valid sources of equal priority report conflicting facts
 *    (opening hours, prices, delays, percentages), the claim is SUSPENDED and routed to human validation.
 */

export const SOURCE_PRIORITY_TIERS = Object.freeze({
  ZALISK_SECURITY: 100,
  OFFICIAL_BUSINESS_RECORD: 80, // PostgreSQL verified workspace / establishment / ticket
  APPROVED_PROCEDURE_DOC: 60, // Validated RAG document
  GENERAL_DOC: 50,
  CLIENT_STATEMENT: 10, // Never treated as official enterprise fact
});

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractHourRanges(text) {
  const matches = new Set();
  const str = String(text || "");
  const regex = /(\d{1,2}\s*[h:]\s*\d{0,2}\s*(?:-|à|a|–|jusqu'à)\s*\d{1,2}\s*[h:]\s*\d{0,2})/gi;
  let m;
  while ((m = regex.exec(str)) !== null) {
    matches.add(m[1].toLowerCase().replace(/\s+/g, "").replace(/–|à|a|jusqu'a/g, "-"));
  }
  return Array.from(matches);
}

function extractPriceAmounts(text) {
  const matches = new Set();
  const str = String(text || "");
  const regex = /(\d[\d\s.,]*\s*(?:fcfa|xaf|xof|eur|€|\$|usd))/gi;
  let m;
  while ((m = regex.exec(str)) !== null) {
    matches.add(m[1].toLowerCase().replace(/\s+/g, ""));
  }
  return Array.from(matches);
}

function extractDayDelays(text) {
  const matches = new Set();
  const str = String(text || "");
  const regex = /(\d+\s*(?:jours?|heures?|semaines?|mois))/gi;
  let m;
  while ((m = regex.exec(str)) !== null) {
    matches.add(m[1].toLowerCase().replace(/\s+/g, ""));
  }
  return Array.from(matches);
}

function parseTimestamp(src) {
  const raw = src?.updatedAt || src?.approvedAt || src?.effectiveDate || src?.createdAt;
  if (!raw) return 0;
  const ts = new Date(raw).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * Filters sources strictly to the target workspace, drops superseded document versions
 * when a newer validated version of the same documentGroup/sourceId exists, and detects
 * unresolved contradictions on key facts (hours, prices, delays).
 */
export function resolveDocumentarySources({
  workspaceId,
  sources = [],
  topic = "general",
} = {}) {
  const cleanWs = String(workspaceId || "").trim();
  const rejectedCrossTenant = [];
  const supersededSources = [];
  const validPool = [];

  for (const raw of Array.isArray(sources) ? sources : []) {
    if (!raw || typeof raw !== "object") continue;

    // 1. Strict multi-tenant boundary check (Scenario 10)
    if (raw.workspaceId && String(raw.workspaceId).trim() !== cleanWs) {
      rejectedCrossTenant.push({
        sourceId: raw.sourceId || raw.id || "unknown",
        foreignWorkspaceId: String(raw.workspaceId),
        reason: "CROSS_TENANT_SOURCE_REJECTED",
      });
      continue;
    }

    // Drop explicitly archived / revoked / superseded sources
    const status = String(raw.status || "ACTIVE").toUpperCase();
    if (status === "ARCHIVED" || status === "REVOKED" || status === "SUPERSEDED" || raw.isActive === false) {
      supersededSources.push({
        sourceId: raw.sourceId || raw.id || "unknown",
        title: raw.title || null,
        version: raw.version ?? null,
        reason: `STATUS_${status}`,
      });
      continue;
    }

    validPool.push(raw);
  }

  // 2. Deduplicate versions of the same documentGroup / documentKey (Scenario 12: updated document)
  const groupedByDoc = new Map();
  const ungrouped = [];

  for (const src of validPool) {
    const groupKey = src.documentGroup || src.canonicalKey || src.sourceKey || null;
    if (!groupKey) {
      ungrouped.push(src);
      continue;
    }
    const existing = groupedByDoc.get(groupKey);
    if (!existing) {
      groupedByDoc.set(groupKey, src);
      continue;
    }

    const existingVer = Number(existing.version || 0);
    const nextVer = Number(src.version || 0);
    const existingTs = parseTimestamp(existing);
    const nextTs = parseTimestamp(src);

    const isNewer = nextVer > existingVer || (nextVer === existingVer && nextTs > existingTs);
    if (isNewer) {
      supersededSources.push({
        sourceId: existing.sourceId || existing.id || "unknown",
        title: existing.title || null,
        version: existing.version ?? null,
        reason: "SUPERSEDED_BY_NEWER_VERSION",
      });
      groupedByDoc.set(groupKey, src);
    } else {
      supersededSources.push({
        sourceId: src.sourceId || src.id || "unknown",
        title: src.title || null,
        version: src.version ?? null,
        reason: "SUPERSEDED_BY_NEWER_VERSION",
      });
    }
  }

  const applicableSources = [...groupedByDoc.values(), ...ungrouped];

  // 3. Detect contradictions across remaining active sources (Scenario 2)
  const conflicts = [];
  const checkFactAxis = (axisName, extractor) => {
    const entries = [];
    for (const src of applicableSources) {
      const vals = extractor(src.text || src.content || "");
      if (vals.length > 0) {
        entries.push({
          sourceId: src.sourceId || src.id || "unknown",
          title: src.title || "Source",
          priority: Number(src.priorityTier || SOURCE_PRIORITY_TIERS.APPROVED_PROCEDURE_DOC),
          version: Number(src.version || 1),
          timestamp: parseTimestamp(src),
          values: vals,
          normalizedSignature: vals.slice().sort().join("|"),
        });
      }
    }

    if (entries.length < 2) return;
    const distinctSignatures = new Set(entries.map((e) => e.normalizedSignature));
    if (distinctSignatures.size <= 1) return;

    // Can documentary priority rules cleanly resolve the conflict?
    const sorted = [...entries].sort(
      (a, b) => b.priority - a.priority || b.version - a.version || b.timestamp - a.timestamp
    );
    const top = sorted[0];
    const runnerUp = sorted[1];

    const resolvedByPriority =
      top.priority > runnerUp.priority ||
      (top.priority === runnerUp.priority &&
        top.version > runnerUp.version &&
        top.timestamp >= runnerUp.timestamp);

    conflicts.push({
      axis: axisName,
      topic,
      resolved: resolvedByPriority,
      winningSourceId: resolvedByPriority ? top.sourceId : null,
      resolutionRule: resolvedByPriority
        ? top.priority > runnerUp.priority
          ? "HIGHER_PRIORITY_TIER"
          : "NEWER_VALIDATED_VERSION"
        : null,
      conflictingSources: entries.map((e) => ({
        sourceId: e.sourceId,
        title: e.title,
        priority: e.priority,
        version: e.version,
        values: e.values,
      })),
    });
  };

  checkFactAxis("OPENING_HOURS", extractHourRanges);
  checkFactAxis("PRICING", extractPriceAmounts);
  checkFactAxis("DELIVERY_OR_POLICY_DELAY", extractDayDelays);

  const unresolvedConflicts = conflicts.filter((c) => !c.resolved);
  const winningIds = new Set(
    conflicts.filter((c) => c.resolved && c.winningSourceId).map((c) => c.winningSourceId)
  );
  const losingIds = new Set();
  for (const c of conflicts) {
    if (c.resolved && c.winningSourceId) {
      for (const s of c.conflictingSources) {
        if (s.sourceId !== c.winningSourceId && !winningIds.has(s.sourceId)) {
          losingIds.add(s.sourceId);
        }
      }
    }
  }

  const finalSources = applicableSources.filter(
    (s) => !losingIds.has(s.sourceId || s.id || "unknown")
  );

  return {
    workspaceId: cleanWs,
    applicableSources: finalSources,
    supersededSources,
    rejectedCrossTenant,
    conflicts,
    unresolvedConflicts,
    hasUnresolvedConflict: unresolvedConflicts.length > 0,
    suspendClaim: unresolvedConflicts.length > 0,
    requiresHumanValidation: unresolvedConflicts.length > 0,
    hasUsableEvidence: finalSources.length > 0 && unresolvedConflicts.length === 0,
    trace: {
      evaluatedAt: new Date().toISOString(),
      totalInputSources: Array.isArray(sources) ? sources.length : 0,
      applicableCount: finalSources.length,
      supersededCount: supersededSources.length,
      rejectedCrossTenantCount: rejectedCrossTenant.length,
      unresolvedConflictCount: unresolvedConflicts.length,
    },
  };
}

export function isClaimGroundedInResolvedSources(claimValue, resolvedResult) {
  if (!resolvedResult || resolvedResult.hasUnresolvedConflict || !resolvedResult.hasUsableEvidence) {
    return false;
  }
  const needle = normalizeText(claimValue);
  if (!needle) return false;
  return resolvedResult.applicableSources.some((src) =>
    normalizeText(src.text || src.content || "").includes(needle)
  );
}
