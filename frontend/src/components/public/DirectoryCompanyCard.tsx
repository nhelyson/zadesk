"use client";

import React from "react";
import Link from "next/link";
import { PublicCompany } from "@/types/public";
import {
  MapPin,
  ArrowRight,
  Building2,
  Store,
  UtensilsCrossed,
  Truck,
  Laptop,
} from "lucide-react";

interface DirectoryCompanyCardProps {
  company: PublicCompany;
  index?: number;
}

const SECTOR_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  "Alimentation et restauration": UtensilsCrossed,
  "Transport et livraison": Truck,
  "Commerce et boutique": Store,
  "Technologie et informatique": Laptop,
  "Autre": Building2,
};

export function DirectoryCompanyCard({ company }: DirectoryCompanyCardProps) {
  const displayName = (company.name || "Entreprise")
    .replace(/\bSAV\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  const initial = displayName.charAt(0).toUpperCase() || "E";
  const locationText = [company.city, company.country].filter(Boolean).join(", ");
  const categoryName = company.category || "Autre";
  const SectorIcon = SECTOR_ICONS[categoryName] || Building2;
  const hasLogo = Boolean(company.logoUrl);

  return (
    <article
      data-company-id={company.id}
      className="group relative bg-white rounded-2xl border border-[#E5E4DF] hover:border-[#0D1B3D]/30 p-5 transition-all duration-200 shadow-[0_1px_2px_rgba(13,27,61,0.03)] hover:shadow-[0_6px_18px_rgba(13,27,61,0.06)] flex flex-col justify-between overflow-hidden focus-within:ring-2 focus-within:ring-[#0D1B3D]"
    >
      <div className="space-y-3.5">
        {/* En-tête Logo ou Monogramme + Secteur */}
        {hasLogo ? (
          <Link
            href={`/entreprises/${company.slug}`}
            className="w-full aspect-[16/9] rounded-xl bg-[#FAFAF8] border border-[#ECEBE6] flex items-center justify-center p-5 group-hover:bg-[#F5F4F0] transition-colors focus:outline-none"
            tabIndex={-1}
            aria-hidden="true"
          >
            <img
              src={company.logoUrl!}
              alt={`Logo ${displayName}`}
              className="w-full h-full object-contain"
              loading="lazy"
            />
          </Link>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#0D1B3D] text-white flex items-center justify-center font-semibold text-base select-none shrink-0">
              {initial}
            </div>
          </div>
        )}

        {/* Métadonnées Secteur & Localisation */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <SectorIcon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>{categoryName}</span>
            </span>
          </div>

          <h3 className="text-[16px] font-semibold text-[#0D1B3D] group-hover:text-[#152C61] transition-colors tracking-[-0.015em] leading-snug">
            <Link
              href={`/entreprises/${company.slug}`}
              className="hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] rounded-sm"
            >
              {displayName}
            </Link>
          </h3>

          {locationText && (
            <div className="flex items-center gap-1.5 text-xs text-slate-600 font-medium">
              <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="truncate">{locationText}</span>
            </div>
          )}

          {company.description ? (
            <p className="text-xs sm:text-[13px] text-slate-600 line-clamp-2 leading-relaxed">
              {company.description}
            </p>
          ) : (
            <p className="text-xs text-slate-500 leading-relaxed">
              Service client disponible en ligne{company.city ? ` à ${company.city}` : ""}.
            </p>
          )}
        </div>
      </div>

      {/* Action */}
      <div className="pt-3.5 mt-4 border-t border-[#ECEBE6] flex items-center justify-between">
        <span className="text-[11.5px] text-slate-500 font-medium">Service client en ligne</span>
        <Link
          href={`/entreprises/${company.slug}`}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D1B3D] group-hover:text-[#152C61] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] rounded-md px-1"
        >
          <span>Ouvrir le guichet</span>
          <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
        </Link>
      </div>
    </article>
  );
}
