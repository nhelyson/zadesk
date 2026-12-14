"use client";

import React from "react";
import { Building2, Clock, MapPin } from "lucide-react";

export interface CompanyHeroCardProps {
  name: string;
  logoUrl?: string | null;
  category?: string | null;
  city?: string | null;
  country?: string | null;
  description?: string | null;
  isCompact?: boolean;
  verified?: boolean;
  availabilityText?: string | null;
  establishmentsCount?: number;
}

export const CompanyHeroCard: React.FC<CompanyHeroCardProps> = ({
  name,
  logoUrl,
  category,
  city,
  country,
  description,
  isCompact = false,
  verified = false,
  availabilityText = null,
  establishmentsCount = 0,
}) => {
  const displayName = name?.trim() || "Nom de l'entreprise";
  const displayCategory = category?.trim() || "Service client";
  const locationText = [city, country].filter(Boolean).join(", ");
  const initial = displayName.charAt(0).toUpperCase() || "E";

  return (
    <div
      className={`${
        isCompact ? "px-4 py-4 rounded-xl" : "px-5 py-6 sm:px-6 sm:py-7 rounded-2xl"
      } bg-white border border-[#E5E4DF] shadow-[0_1px_3px_rgba(13,27,61,0.03)] text-center`}
    >
      <div className="flex flex-col items-center max-w-lg mx-auto">
        {/* Monogramme / Logo */}
        <div
          className={`${
            isCompact ? "w-10 h-10 rounded-xl text-sm" : "w-12 h-12 rounded-2xl text-base"
          } flex items-center justify-center shrink-0 overflow-hidden border border-[#E5E4DF] shadow-[0_2px_6px_rgba(13,27,61,0.06)] mb-3`}
          style={{
            backgroundColor: logoUrl ? "#FFFFFF" : "var(--company-primary, #0D1B3D)",
            color: "var(--company-contrast, #FFFFFF)",
          }}
        >
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={displayName}
              className="w-full h-full object-cover"
            />
          ) : (
            <span className="font-bold">{initial}</span>
          )}
        </div>

        <h2 className={`${isCompact ? "text-sm" : "text-[16px] sm:text-[17px]"} font-semibold tracking-[-0.015em] text-[#0D1B3D]`}>
          Assistance {displayName}
        </h2>

        <p className={`${isCompact ? "text-xs" : "text-[13px]"} text-slate-500 leading-relaxed mt-1.5 max-w-md`}>
          {description || (
            <>
              Posez vos questions sur nos services, nos agences ou vos dossiers. Notre assistant et nos conseillers vous répondent en direct ici.
            </>
          )}
        </p>

        {/* Barre de repères factuels sobres */}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11.5px] text-slate-500">
          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F5F4F0] border border-[#E5E4DF] font-medium text-[#0D1B3D]">
            {displayCategory}
          </span>

          {locationText && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
              <span>{locationText}</span>
            </span>
          )}

          {establishmentsCount > 0 && (
            <span className="inline-flex items-center gap-1">
              <Building2 className="w-3 h-3 text-slate-400 shrink-0" />
              <span>
                {establishmentsCount} agence{establishmentsCount > 1 ? "s" : ""}
              </span>
            </span>
          )}

          {availabilityText && (
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3 h-3 text-slate-400 shrink-0" />
              <span>{availabilityText}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
