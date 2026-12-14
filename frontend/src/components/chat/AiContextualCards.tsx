'use client';

import React, { useMemo } from 'react';
import { MapPin, Clock, Phone, Navigation } from 'lucide-react';

export interface ContextualAgencyItem {
  id: string;
  name: string;
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  openingHours?: string | null;
  type?: string | null;
}

interface AiContextualCardsProps {
  lastAiText: string;
  lastCustomerText?: string;
  establishments?: ContextualAgencyItem[];
  onQuickPrompt?: (prompt: string) => void;
  disabled?: boolean;
  compact?: boolean;
}

const AGENCY_INTENT_REGEX =
  /\b(agence|agences|établissement|etablissement|succursale|bureau|bureaux|adresse|adresses|localis|situé|situe|où\s+êtes|ou\s+etes|horaire|horaires|ouvert|ouverture|point\s+de\s+vente|boutique|clinique)\b/i;

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Renders structured business cards (matching agencies ranked by mentioned city/district,
 * with direct Google Maps route link & phone link) and 2-3 clickable quick follow-up chips
 * under the latest AI response.
 */
export const AiContextualCards: React.FC<AiContextualCardsProps> = ({
  lastAiText,
  lastCustomerText = '',
  establishments = [],
  onQuickPrompt,
  disabled = false,
  compact = false,
}) => {
  const combinedText = `${lastCustomerText} ${lastAiText}`;
  const showAgencies =
    establishments.length > 0 && AGENCY_INTENT_REGEX.test(combinedText);

  const rankedAgencies = useMemo(() => {
    if (!showAgencies) return [];
    const normQuery = normalizeForMatch(combinedText);
    const scored = establishments.map((est) => {
      let score = 0;
      const normCity = normalizeForMatch(est.city || '');
      const normAddr = normalizeForMatch(est.address || '');
      const normName = normalizeForMatch(est.name || '');
      if (normCity && normCity.length >= 3 && normQuery.includes(normCity)) score += 3;
      if (normName && normName.length >= 3 && normQuery.includes(normName)) score += 4;
      const addrWords = normAddr.split(/[\s,.-]+/).filter((w) => w.length >= 4);
      for (const w of addrWords) {
        if (normQuery.includes(w)) score += 2;
      }
      return { est, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, compact ? 2 : 3).map((s) => s.est);
  }, [showAgencies, establishments, combinedText, compact]);

  const suggestions = useMemo(() => {
    const chips: string[] = [];
    const normAi = normalizeForMatch(lastAiText);

    // Avoid showing suggestions if AI just announced a human handoff
    if (/(transmets|conseiller|relais|prise en charge)/i.test(normAi)) {
      return [];
    }

    if (showAgencies) {
      chips.push('Quels sont vos horaires d’ouverture ?');
      chips.push('Parler à un conseiller');
    } else {
      if (establishments.length > 0) {
        chips.push('Voir vos agences et adresses');
      }
      if (!/horaire|ouvert/.test(normAi)) {
        chips.push('Quels sont vos horaires ?');
      }
      chips.push('Parler à un conseiller');
    }

    return chips.slice(0, 3);
  }, [lastAiText, showAgencies, establishments.length]);

  if (!showAgencies && suggestions.length === 0) return null;

  return (
    <div className="mt-2.5 space-y-2.5">
      {/* Mini-cartes d'agences */}
      {rankedAgencies.length > 0 && (
        <div
          className={`grid gap-2 ${
            compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'
          }`}
        >
          {rankedAgencies.map((est) => {
            const fullQuery = [est.name, est.address, est.city].filter(Boolean).join(', ');
            const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
              fullQuery
            )}`;
            return (
              <div
                key={est.id}
                className="rounded-xl bg-[#FAFAF8] border border-[#E5E4DF] p-3 text-left space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[12.5px] font-semibold text-[#0D1B3D] leading-snug">
                    {est.name}
                  </p>
                  <a
                    href={mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Ouvrir l'itinéraire dans Google Maps"
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-[#E5E4DF] hover:border-[#0D1B3D] text-[10.5px] font-medium text-[#0D1B3D] transition-colors"
                  >
                    <Navigation className="w-2.5 h-2.5" />
                    <span>Itinéraire</span>
                  </a>
                </div>

                {(est.address || est.city) && (
                  <p className="text-[11.5px] text-slate-600 flex items-start gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span>{[est.address, est.city].filter(Boolean).join(' · ')}</span>
                  </p>
                )}

                {est.openingHours && (
                  <p className="text-[11px] text-slate-500 flex items-start gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span>{est.openingHours}</span>
                  </p>
                )}

                {est.phone && (
                  <a
                    href={`tel:${est.phone.replace(/\s+/g, '')}`}
                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#0D1B3D] hover:underline pt-0.5"
                  >
                    <Phone className="w-3 h-3 text-slate-400" />
                    <span>{est.phone}</span>
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Suggestions rapides cliquables */}
      {onQuickPrompt && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((label) => (
            <button
              key={label}
              type="button"
              disabled={disabled}
              onClick={() => onQuickPrompt(label)}
              className="px-2.5 py-1 rounded-full bg-white border border-[#E5E4DF] hover:border-[#0D1B3D] hover:bg-[#FAFAF8] text-[11.5px] font-medium text-[#0D1B3D] transition-colors disabled:opacity-50 cursor-pointer"
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
