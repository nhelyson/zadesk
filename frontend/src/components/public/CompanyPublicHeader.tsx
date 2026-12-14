"use client";

import React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Building2,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";

export interface CompanyPublicHeaderProps {
  name: string;
  logoUrl?: string | null;
  category?: string | null;
  verified?: boolean;
  statusBadge?: {
    dotColor: string;
    textColor: string;
    label: string;
  } | null;
  humanAvailabilityText?: string | null;
  showContextPanel?: boolean;
  onToggleContextPanel?: () => void;
  onOpenDrawer?: () => void;
  isPreview?: boolean;
  backHref?: string;
}

export const CompanyPublicHeader: React.FC<CompanyPublicHeaderProps> = ({
  name,
  logoUrl,
  category,
  verified = false,
  statusBadge = null,
  humanAvailabilityText = null,
  showContextPanel = false,
  onToggleContextPanel,
  onOpenDrawer,
  isPreview = false,
  backHref = "/entreprises",
}) => {
  const displayName = name?.trim() || "Nom de l'entreprise";
  const initial = displayName.charAt(0).toUpperCase() || "E";

  return (
    <header
      className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-[#E5E4DF] px-3 sm:px-6 flex items-center shrink-0 transition-colors"
      style={{
        paddingLeft: isPreview ? "0.75rem" : "max(0.75rem, env(safe-area-inset-left, 0px))",
        paddingRight: isPreview ? "0.75rem" : "max(0.75rem, env(safe-area-inset-right, 0px))",
      }}
    >
      <div className={`w-full ${isPreview ? "" : "max-w-[1360px] mx-auto"} flex items-center justify-between gap-2 sm:gap-3`}>
        {/* Gauche : Retour annuaire + Identité entreprise */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          {!isPreview ? (
            <Link
              href={backHref}
              className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-lg text-slate-600 hover:text-[#0D1B3D] hover:bg-[#F5F4F0] border border-transparent hover:border-[#E5E4DF] transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
              title="Retour à l'annuaire des entreprises"
              aria-label="Retour à l'annuaire des entreprises"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="text-xs font-medium hidden md:inline">Annuaire</span>
            </Link>
          ) : (
            <div
              className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-400 bg-[#F5F4F0] shrink-0"
              title="Guichet SAV"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </div>
          )}

          <div className="h-5 w-px bg-[#E5E4DF] hidden sm:block shrink-0" />

          {/* Logo / Monogramme */}
          <div
            className={`${
              isPreview ? "w-8 h-8 text-xs" : "w-9 h-9 text-sm"
            } rounded-xl bg-white border border-[#E5E4DF] shadow-[0_1px_2px_rgba(13,27,61,0.05)] flex items-center justify-center overflow-hidden shrink-0`}
          >
            {logoUrl ? (
              <img
                src={logoUrl}
                alt={displayName}
                className="w-full h-full object-cover"
              />
            ) : (
              <div
                className="w-full h-full flex items-center justify-center font-bold"
                style={{
                  backgroundColor: "var(--company-primary, #0D1B3D)",
                  color: "var(--company-contrast, #FFFFFF)",
                }}
              >
                {initial}
              </div>
            )}
          </div>

          {/* Titre & Statut temps réel */}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <h1
                className={`${
                  isPreview ? "text-xs font-semibold" : "text-[14px] sm:text-[15px] font-semibold"
                } tracking-[-0.015em] text-[#0D1B3D] truncate ${
                  isPreview ? "max-w-[130px] sm:max-w-[170px]" : "max-w-[160px] sm:max-w-none"
                }`}
                title={displayName}
              >
                {displayName}
              </h1>
            </div>

            {statusBadge ? (
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusBadge.dotColor}`} />
                  <span className={`font-medium ${statusBadge.textColor}`}>
                    {statusBadge.label}
                  </span>
                </span>
                {!isPreview && humanAvailabilityText && (
                  <>
                    <span className="hidden md:inline text-slate-300">·</span>
                    <span className="hidden md:inline truncate text-slate-500" title={humanAvailabilityText}>
                      {humanAvailabilityText}
                    </span>
                  </>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
                <span className="truncate">{category || "Service Client"}</span>
              </div>
            )}
          </div>
        </div>

        {/* Droite : Actions panneau contextuel / tiroir mobile */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {!isPreview ? (
            <>
              {onToggleContextPanel && (
                <button
                  type="button"
                  onClick={onToggleContextPanel}
                  className={`hidden lg:inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] ${
                    showContextPanel
                      ? "bg-[#F5F4F0] border-[#D8D6CE] text-[#0D1B3D]"
                      : "bg-white border-[#E5E4DF] text-slate-600 hover:bg-[#FAFAF8] hover:text-[#0D1B3D]"
                  }`}
                  title={showContextPanel ? "Masquer la fiche entreprise" : "Afficher la fiche entreprise"}
                  aria-expanded={showContextPanel}
                >
                  {showContextPanel ? (
                    <>
                      <PanelRightClose className="w-3.5 h-3.5 text-slate-500" />
                      <span>Masquer la fiche</span>
                    </>
                  ) : (
                    <>
                      <PanelRightOpen className="w-3.5 h-3.5 text-slate-500" />
                      <span>Infos &amp; Agences</span>
                    </>
                  )}
                </button>
              )}

              {onOpenDrawer && (
                <button
                  type="button"
                  onClick={onOpenDrawer}
                  className="lg:hidden inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#FAFAF8] text-xs font-medium text-[#0D1B3D] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
                  aria-label="Ouvrir les informations, horaires et agences"
                >
                  <Building2 className="w-3.5 h-3.5 text-slate-500" />
                  <span className="hidden sm:inline">Infos &amp; Agences</span>
                  <span className="sm:hidden">Infos</span>
                </button>
              )}
            </>
          ) : (
            <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E5E4DF] bg-[#FAFAF8] text-[11px] font-medium text-slate-600">
              <Building2 className="w-3 h-3 text-slate-500" />
              <span>Infos SAV</span>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
