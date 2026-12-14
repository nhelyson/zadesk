"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Building2,
  CheckCheck,
  ChevronDown,
  Layers,
  MessageSquare,
  Play,
  Search,
} from "lucide-react";
import gsap from "gsap";
import { Logo } from "@/components/ui/Logo";

const HERO_SECTORS = [
  "Toutes",
  "Commerce et boutique",
  "Transport et livraison",
  "Alimentation et restauration",
  "Technologie et informatique",
];

export const Hero: React.FC = () => {
  const router = useRouter();
  const [companyQuery, setCompanyQuery] = useState("");
  const [selectedSector, setSelectedSector] = useState("Toutes");

  const sectionRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const subtitleRef = useRef<HTMLParagraphElement>(null);
  const searchBarRef = useRef<HTMLFormElement>(null);
  const lowerLeftRef = useRef<HTMLDivElement>(null);
  const portraitWrapRef = useRef<HTMLDivElement>(null);
  const orbLeftRef = useRef<HTMLDivElement>(null);
  const orbRightRef = useRef<HTMLDivElement>(null);
  const statsBracketRef = useRef<HTMLDivElement>(null);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    const trimmed = companyQuery.trim();
    if (trimmed) params.set("search", trimmed);
    if (selectedSector && selectedSector !== "Toutes") {
      params.set("category", selectedSector);
    }
    const qs = params.toString();
    router.push(qs ? `/entreprises?${qs}` : "/entreprises");
  };

  useEffect(() => {
    if (typeof window === "undefined" || !sectionRef.current) return;

    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (prefersReducedMotion) return;

    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: "power3.out" } });

      if (titleRef.current) {
        tl.fromTo(
          titleRef.current,
          { y: 26, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.75 }
        );
      }
      if (subtitleRef.current) {
        tl.fromTo(
          subtitleRef.current,
          { y: 18, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.65 },
          "-=0.5"
        );
      }
      if (searchBarRef.current) {
        tl.fromTo(
          searchBarRef.current,
          { y: 22, opacity: 0, scale: 0.98 },
          { y: 0, opacity: 1, scale: 1, duration: 0.7 },
          "-=0.45"
        );
      }
      if (lowerLeftRef.current) {
        tl.fromTo(
          lowerLeftRef.current,
          { y: 16, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.6 },
          "-=0.4"
        );
      }
      if (portraitWrapRef.current) {
        tl.fromTo(
          portraitWrapRef.current,
          { y: 28, opacity: 0, scale: 0.97 },
          { y: 0, opacity: 1, scale: 1, duration: 0.9 },
          0.12
        );
      }
      if (orbLeftRef.current && orbRightRef.current) {
        tl.fromTo(
          [orbLeftRef.current, orbRightRef.current],
          { scale: 0.6, opacity: 0 },
          {
            scale: 1,
            opacity: 1,
            duration: 0.65,
            stagger: 0.12,
            ease: "back.out(1.7)",
          },
          0.35
        );

        gsap.to(orbLeftRef.current, {
          y: -6,
          duration: 3.1,
          repeat: -1,
          yoyo: true,
          ease: "sine.inOut",
          delay: 1.0,
        });
        gsap.to(orbRightRef.current, {
          y: 6,
          duration: 3.5,
          repeat: -1,
          yoyo: true,
          ease: "sine.inOut",
          delay: 1.3,
        });
      }
      if (statsBracketRef.current) {
        tl.fromTo(
          statsBracketRef.current,
          { y: 14, opacity: 0 },
          { y: 0, opacity: 1, duration: 0.65 },
          0.45
        );
      }
    }, sectionRef);

    // Parallaxe très douce au curseur sur desktop
    const handleMouseMove = (e: MouseEvent) => {
      if (window.innerWidth < 1024 || !sectionRef.current) return;
      const rect = sectionRef.current.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;

      if (portraitWrapRef.current) {
        gsap.to(portraitWrapRef.current, {
          x: nx * 6,
          y: ny * 4,
          duration: 0.8,
          ease: "power2.out",
          overwrite: "auto",
        });
      }
      if (orbLeftRef.current) {
        gsap.to(orbLeftRef.current, {
          x: -nx * 9,
          duration: 0.7,
          ease: "power2.out",
          overwrite: "auto",
        });
      }
      if (orbRightRef.current) {
        gsap.to(orbRightRef.current, {
          x: nx * 9,
          duration: 0.7,
          ease: "power2.out",
          overwrite: "auto",
        });
      }
    };

    const el = sectionRef.current;
    el.addEventListener("mousemove", handleMouseMove);

    return () => {
      ctx.revert();
      el.removeEventListener("mousemove", handleMouseMove);
    };
  }, []);

  return (
    <section
      ref={sectionRef}
      data-nav-theme="light"
      className="relative w-full overflow-hidden bg-white text-[#0D1B3D] selection:bg-emerald-600 selection:text-white pt-24 pb-16 sm:pt-28 sm:pb-20 lg:pt-28 lg:pb-20 min-h-[92svh] flex items-center"
      style={{ WebkitTapHighlightColor: "transparent" }}
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 w-full relative z-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-4 items-center">
          {/* ============================================================ */}
          {/* COLONNE GAUCHE (7 cols) : TYPO DOUBLE GRAISSE + BARRE LIVE   */}
          {/* ============================================================ */}
          <div className="lg:col-span-7 relative z-30 text-left">
            {/* Titre moderne à contraste fin / gras (esprit Jobgio) */}
            <h1
              ref={titleRef}
              className="text-[clamp(2.55rem,5vw,4.55rem)] leading-[1.06] tracking-[-0.038em] text-[#0D1B3D] will-change-transform"
            >
              <span className="font-light">Votre </span>
              <span className="font-extrabold">service client</span>
              <span className="block mt-1">
                <span className="font-light">plus simple, </span>
                <span className="font-extrabold text-[#0D4635]">
                  plus humain
                </span>
              </span>
            </h1>

            <p
              ref={subtitleRef}
              className="mt-5 text-base sm:text-[17px] text-slate-500 font-normal leading-relaxed max-w-[490px] will-change-transform"
            >
              Trouvez une entreprise et écrivez-lui directement depuis votre navigateur, ou créez l&apos;espace de suivi de votre équipe.
            </p>

            {/* ========================================================== */}
            {/* BARRE FLOTTANTE FONCTIONNELLE QUI CHEVAUCHE LE PORTRAIT    */}
            {/* ========================================================== */}
            <form
              ref={searchBarRef}
              onSubmit={handleSearchSubmit}
              className="relative z-40 mt-8 sm:mt-10 w-full lg:w-[114%] xl:w-[116%] rounded-[26px] bg-white p-2.5 sm:p-3 shadow-[0_24px_65px_-16px_rgba(13,27,61,0.13),0_4px_18px_-6px_rgba(13,27,61,0.06)] border border-slate-100 will-change-transform"
            >
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-2.5">
                {/* Champ 1 : Recherche entreprise */}
                <label className="flex-1 rounded-[18px] border border-slate-100 bg-slate-50/55 focus-within:bg-white focus-within:border-emerald-500/45 px-4 py-2.5 flex items-center gap-3 transition-colors cursor-text min-w-0">
                  <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="block text-[11px] font-medium text-slate-400 leading-none mb-1">
                      Entreprise
                    </span>
                    <input
                      type="text"
                      value={companyQuery}
                      onChange={(e) => setCompanyQuery(e.target.value)}
                      placeholder="Nom ou service recherché"
                      className="w-full bg-transparent text-sm font-semibold text-[#0D1B3D] placeholder:text-slate-400 placeholder:font-normal outline-none truncate"
                    />
                  </div>
                </label>

                {/* Champ 2 : Secteur */}
                <label className="sm:w-[225px] rounded-[18px] border border-slate-100 bg-slate-50/55 focus-within:bg-white focus-within:border-emerald-500/45 px-4 py-2.5 flex items-center gap-3 transition-colors cursor-pointer shrink-0">
                  <Layers className="w-4 h-4 text-slate-400 shrink-0" />
                  <div className="min-w-0 flex-1 relative">
                    <span className="block text-[11px] font-medium text-slate-400 leading-none mb-1">
                      Secteur
                    </span>
                    <select
                      value={selectedSector}
                      onChange={(e) => setSelectedSector(e.target.value)}
                      aria-label="Choisir un secteur"
                      className="w-full appearance-none bg-transparent pr-5 text-sm font-semibold text-[#0D1B3D] outline-none cursor-pointer truncate"
                    >
                      {HERO_SECTORS.map((sector) => (
                        <option key={sector} value={sector}>
                          {sector === "Toutes" ? "Tous les secteurs" : sector}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none w-3.5 h-3.5 text-slate-400 absolute right-0 bottom-0.5" />
                  </div>
                </label>

                {/* Bouton carré arrondi #0D1B3D (signature Jobgio) */}
                <button
                  type="submit"
                  aria-label="Rechercher une entreprise sur Zalisk"
                  className="h-12 sm:h-[58px] sm:w-[58px] px-5 sm:px-0 rounded-[18px] bg-[#0D1B3D] hover:bg-[#15295B] active:scale-[0.97] text-white inline-flex items-center justify-center gap-2 transition-all shadow-[0_12px_26px_-8px_rgba(13,27,61,0.5)] cursor-pointer shrink-0"
                >
                  <Search className="w-5 h-5" />
                  <span className="sm:hidden text-sm font-semibold">
                    Rechercher
                  </span>
                </button>
              </div>
            </form>

            {/* ========================================================== */}
            {/* BLOC BAS GAUCHE EN ESCALIER : CRÉER ESPACE + DÉMO          */}
            {/* ========================================================== */}
            <div
              ref={lowerLeftRef}
              className="mt-9 sm:mt-11 flex flex-col items-start gap-3 will-change-transform"
            >
              <Link
                href="/register"
                className="group inline-flex items-center gap-3.5 rounded-2xl bg-slate-50/85 hover:bg-slate-100/90 border border-slate-100 px-3.5 py-2.5 pr-5 transition-all active:scale-[0.98]"
              >
                <span className="w-10 h-10 rounded-xl bg-[#0D1B3D] flex items-center justify-center shadow-sm shrink-0">
                  <Logo size="sm" isDark showText={false} className="scale-90" />
                </span>
                <div className="leading-tight">
                  <span className="block text-sm font-bold text-[#0D1B3D] group-hover:text-[#0D4635] transition-colors">
                    Créer mon espace entreprise
                  </span>
                  <span className="block text-xs text-slate-400 mt-0.5">
                    Mise en route rapide · Gratuit pour démarrer
                  </span>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#0D1B3D] group-hover:translate-x-0.5 transition-all ml-1 shrink-0" />
              </Link>

              <a
                href="#demo-option-a"
                className="group inline-flex items-center gap-2 px-3 py-1.5 text-sm font-semibold text-[#0D1B3D] hover:text-emerald-700 transition-colors"
              >
                <span>Comment ça marche</span>
                <Play className="w-3 h-3 fill-current transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </div>

          {/* ============================================================ */}
          {/* COLONNE DROITE (5 cols) : PORTRAIT FONDU SUR BLANC + ANNEAUX */}
          {/* ============================================================ */}
          <div className="lg:col-span-5 relative flex flex-col items-center lg:items-end">
            <div className="relative w-full max-w-[380px] lg:max-w-[430px] flex flex-col items-center">
              {/* Anneaux orbitaux ultra-fins presque imperceptibles (signature Jobgio) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-[52%] w-[300px] h-[300px] sm:w-[360px] sm:h-[360px] lg:w-[390px] lg:h-[390px] rounded-full border border-slate-200/75"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-[52%] w-[220px] h-[220px] sm:w-[265px] sm:h-[265px] lg:w-[290px] lg:h-[290px] rounded-full border border-slate-100"
              />

              {/* Orbe flottant gauche (#0D1B3D minimal) */}
              <div
                ref={orbLeftRef}
                aria-hidden="true"
                className="hidden sm:flex absolute top-[24%] left-2 lg:left-0 z-20 w-11 h-11 rounded-full bg-[#0D1B3D] text-white items-center justify-center shadow-[0_14px_28px_-8px_rgba(13,27,61,0.45)] will-change-transform"
              >
                <MessageSquare className="w-4 h-4 text-emerald-400" />
              </div>

              {/* Orbe flottant droit (blanc pur + accent émeraude) */}
              <div
                ref={orbRightRef}
                aria-hidden="true"
                className="hidden sm:flex absolute top-[28%] right-2 lg:right-0 z-20 w-11 h-11 rounded-full bg-white border border-slate-100 text-emerald-600 items-center justify-center shadow-[0_14px_30px_-10px_rgba(13,27,61,0.16)] will-change-transform"
              >
                <CheckCheck className="w-5 h-5" />
              </div>

              {/* Portrait détouré qui se fond doucement en blanc en bas */}
              <div
                ref={portraitWrapRef}
                className="relative z-10 w-[290px] sm:w-[345px] lg:w-[385px] overflow-hidden will-change-transform"
              >
                <img
                  src="/images/hero-african-contemporary-cutout.png"
                  alt="Entrepreneure souriante échangeant avec ses clients sur smartphone via Zalisk"
                  className="w-full h-auto object-contain select-none"
                  loading="eager"
                  decoding="async"
                  fetchPriority="high"
                />
                {/* Fondu progressif signature Jobgio dans le fond blanc pur */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-24 sm:h-28 bg-gradient-to-t from-white via-white/90 to-transparent"
                />
              </div>

              {/* ======================================================== */}
              {/* ACCOLADE ARCHITECTURALE BASSE (REPÈRES RÉELS ZALISK)     */}
              {/* ======================================================== */}
              <div
                ref={statsBracketRef}
                className="relative z-20 w-full max-w-[340px] -mt-5 pt-2 will-change-transform"
              >
                {/* Trait fin en T inversé avec repères carrés */}
                <div
                  aria-hidden="true"
                  className="relative flex flex-col items-center mb-4"
                >
                  <span className="w-3 h-[1px] bg-slate-300" />
                  <span className="w-[1px] h-6 bg-slate-300" />
                  <div className="relative w-full h-[1px] bg-slate-200 flex items-center justify-between px-4">
                    <span className="w-1.5 h-1.5 bg-[#0D1B3D] -mt-0.5" />
                    <span className="w-1.5 h-1.5 bg-emerald-600 -mt-0.5" />
                  </div>
                </div>

                {/* Deux repères factuels honnêtes (zéro faux chiffre) */}
                <div className="grid grid-cols-2 gap-6 text-center">
                  <div>
                    <p className="text-2xl sm:text-[1.75rem] font-light tracking-tight text-[#0D1B3D]">
                      0 compte
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      requis côté client
                    </p>
                  </div>
                  <div>
                    <p className="text-2xl sm:text-[1.75rem] font-light tracking-tight text-[#0D1B3D]">
                      Web &amp; App
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      installable en 1 clic
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
