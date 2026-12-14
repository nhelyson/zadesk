"use client";

import React, { useEffect, useRef } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUp,
  Building2,
  CheckCheck,
  CheckCircle2,
  FileText,
  Lock,
  Plus,
  User,
} from "lucide-react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Iphone15Pro } from "@/components/ui/Iphone15Pro";
import { CompanyPublicHeader } from "@/components/public/CompanyPublicHeader";

export const ProductShowcaseOptionA: React.FC = () => {
  const sectionRef = useRef<HTMLElement>(null);
  const pinStageRef = useRef<HTMLDivElement>(null);
  const headlineRef = useRef<HTMLDivElement>(null);
  const backdropCardRef = useRef<HTMLDivElement>(null);
  const hillsRef = useRef<SVGSVGElement>(null);
  const phoneWrapRef = useRef<HTMLDivElement>(null);
  const pillLeftRef = useRef<HTMLDivElement>(null);
  const pillRightRef = useRef<HTMLDivElement>(null);
  const cardLeftTopRef = useRef<HTMLDivElement>(null);
  const cardLeftBottomRef = useRef<HTMLDivElement>(null);
  const statusStackRef = useRef<HTMLDivElement>(null);
  const cardRightRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    gsap.registerPlugin(ScrollTrigger);

    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (prefersReducedMotion || !sectionRef.current) return;

    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();

      // ================================================================
      // DESKTOP (>= 1024px) : ZOOM CENTRÉ ICONIQUE + PARALLAXE DES CARTES
      // ================================================================
      mm.add("(min-width: 1024px)", () => {
        if (!pinStageRef.current || !phoneWrapRef.current) return;

        const tl = gsap.timeline({
          scrollTrigger: {
            trigger: pinStageRef.current,
            start: "top top",
            end: "+=580",
            pin: true,
            pinSpacing: true,
            scrub: 0.7,
            anticipatePin: 1,
            invalidateOnRefresh: true,
          },
        });

        // 1. iPhone centré : léger angle de départ -> droit, sculptural, plein champ
        tl.fromTo(
          phoneWrapRef.current,
          {
            scale: 0.86,
            rotateZ: -6,
            y: 28,
          },
          {
            scale: 1.07,
            rotateZ: 0,
            y: -6,
            ease: "power2.out",
          },
          0
        );

        // 2. Grand titre qui respire doucement vers le haut (reste toujours lisible)
        if (headlineRef.current) {
          tl.fromTo(
            headlineRef.current,
            { y: 0, scale: 1 },
            { y: -18, scale: 0.97, ease: "none" },
            0
          );
        }

        // 3. Panneau lumineux arrondi + relief vert en parallaxe douce
        if (backdropCardRef.current) {
          tl.fromTo(
            backdropCardRef.current,
            { scale: 0.96, y: 12 },
            { scale: 1, y: -4, ease: "none" },
            0
          );
        }

        if (hillsRef.current) {
          tl.fromTo(
            hillsRef.current,
            { y: 16, scale: 1.04 },
            { y: -10, scale: 1, ease: "none" },
            0
          );
        }

        // 4. Pilules filaires symétriques qui s'ouvrent légèrement autour du téléphone
        if (pillLeftRef.current) {
          tl.fromTo(
            pillLeftRef.current,
            { x: 18, opacity: 0.7 },
            { x: -10, opacity: 1, ease: "power2.out" },
            0
          );
        }
        if (pillRightRef.current) {
          tl.fromTo(
            pillRightRef.current,
            { x: -18, opacity: 0.7 },
            { x: 10, opacity: 1, ease: "power2.out" },
            0
          );
        }

        // 5. Cartes flottantes satellites en parallaxe 2.5D (style easybusy)
        if (cardLeftTopRef.current) {
          tl.fromTo(
            cardLeftTopRef.current,
            { x: 24, y: 24, opacity: 0.65 },
            { x: -12, y: -10, opacity: 1, ease: "power2.out" },
            0.05
          );
        }
        if (cardLeftBottomRef.current) {
          tl.fromTo(
            cardLeftBottomRef.current,
            { x: 32, y: 36, opacity: 0.7 },
            { x: -14, y: -6, opacity: 1, ease: "power2.out" },
            0.08
          );
        }
        if (statusStackRef.current) {
          tl.fromTo(
            statusStackRef.current,
            { x: -28, opacity: 0.55 },
            { x: 8, opacity: 1, ease: "power2.out" },
            0.06
          );
        }
        if (cardRightRef.current) {
          tl.fromTo(
            cardRightRef.current,
            { x: -30, y: 30, opacity: 0.65 },
            { x: 12, y: -8, opacity: 1, ease: "power2.out" },
            0.1
          );
        }
      });

      // ================================================================
      // MOBILE / TABLET (< 1024px) : ZOOM FLUIDE AU SCROLL SANS PIN
      // ================================================================
      mm.add("(max-width: 1023px)", () => {
        if (!phoneWrapRef.current) return;

        gsap.fromTo(
          phoneWrapRef.current,
          { scale: 0.92, rotateZ: -3, y: 22 },
          {
            scale: 1.03,
            rotateZ: 0,
            y: 0,
            ease: "none",
            scrollTrigger: {
              trigger: phoneWrapRef.current,
              start: "top 85%",
              end: "center 45%",
              scrub: 0.75,
            },
          }
        );
      });
    }, sectionRef);

    return () => ctx.revert();
  }, []);

  const previewBrandStyle = {
    "--company-primary": "#0D1B3D",
    "--company-contrast": "#FFFFFF",
    "--company-surface": "#FFFFFF",
    "--company-surface-border": "rgba(0,0,0,0.08)",
    "--company-text": "#1D1D1F",
  } as React.CSSProperties;

  return (
    <section
      ref={sectionRef}
      id="demo-option-a"
      data-nav-theme="light"
      aria-label="Aperçu du portail client Zalisk"
      className="relative w-full bg-white text-[#0D1B3D]"
    >
      {/* Zone épinglée sur desktop */}
      <div
        ref={pinStageRef}
        className="relative w-full lg:min-h-screen lg:flex lg:flex-col lg:justify-center py-14 sm:py-18 lg:py-8 overflow-hidden"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 w-full relative z-10">
          {/* ============================================================== */}
          {/* LAYER 1 : TITRE MONUMENTAL PLEIN-CHAMP (STYLE EASYBUSY)        */}
          {/* ============================================================== */}
          <div
            ref={headlineRef}
            className="relative z-10 text-center select-none pb-4 sm:pb-6 lg:pb-3 will-change-transform"
          >
            <h2 className="text-[clamp(2.35rem,5.5vw,5.4rem)] font-black tracking-[-0.048em] leading-[0.92] text-[#0D1B3D] uppercase">
              Votre client écrit
              <span className="block text-slate-400 font-medium">
                Votre équipe répond
              </span>
            </h2>
          </div>

          {/* ============================================================== */}
          {/* LAYER 1.5 : REPÈRES FILAIRES SYMÉTRIQUES (GAUCHE / DROITE)     */}
          {/* ============================================================== */}
          <div className="hidden lg:grid grid-cols-12 items-center mb-3 relative z-30">
            {/* Gauche */}
            <div
              ref={pillLeftRef}
              className="col-span-4 flex items-center justify-between pr-6 will-change-transform"
            >
              <span className="text-xs font-medium text-slate-500 tracking-tight">
                Guichet public
              </span>
              <div className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white border border-[#0D1B3D]/25 text-xs font-semibold text-[#0D1B3D] shadow-[0_6px_20px_-10px_rgba(13,27,61,0.18)]">
                <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Sans inscription client</span>
              </div>
            </div>

            {/* Espace réservé à la tête de l'iPhone centré */}
            <div className="col-span-4" aria-hidden="true" />

            {/* Droite */}
            <div
              ref={pillRightRef}
              className="col-span-4 flex items-center justify-between pl-6 will-change-transform"
            >
              <div className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white border border-[#0D1B3D]/25 text-xs font-semibold text-[#0D1B3D] shadow-[0_6px_20px_-10px_rgba(13,27,61,0.18)]">
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span>Réponse équipe en direct</span>
              </div>
              <span className="text-xs font-medium text-slate-500 tracking-tight">
                Espace Zalisk
              </span>
            </div>
          </div>

          {/* ============================================================== */}
          {/* LAYER 2–4 : PANNEAU LUMINEUX + CARTES FLOTTANTES + IPHONE      */}
          {/* ============================================================== */}
          <div className="relative z-20 lg:mt-2">
            {/* GRAND PANNEAU PAYSAGE LUMINEUX ET DOUX (INSPIRÉ EASYBUSY) */}
            <div
              ref={backdropCardRef}
              className="absolute inset-x-0 top-6 bottom-6 sm:top-8 sm:bottom-8 lg:top-6 lg:bottom-4 rounded-[32px] sm:rounded-[44px] lg:rounded-[48px] overflow-hidden shadow-[0_28px_70px_-30px_rgba(13,27,61,0.2)] border border-slate-200/70 will-change-transform"
              style={{
                background:
                  "linear-gradient(180deg, #E2E9F2 0%, #EAF0F6 48%, #E4EDE8 100%)",
              }}
            >
              {/* Halo solaire doux en haut au centre */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background:
                    "radial-gradient(640px circle at 50% 18%, rgba(255,255,255,0.82), transparent 68%)",
                }}
              />

              {/* Relief paysager organique vert velouté en bas (ADN Zalisk + esprit easybusy) */}
              <svg
                ref={hillsRef}
                viewBox="0 0 1200 300"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0 left-0 w-full h-[54%] will-change-transform"
              >
                <defs>
                  <linearGradient id="zalisk-hill-back" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#86B984" stopOpacity="0.65" />
                    <stop offset="100%" stopColor="#4F8A5B" stopOpacity="0.88" />
                  </linearGradient>
                  <linearGradient id="zalisk-hill-mid" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#5D9E58" />
                    <stop offset="55%" stopColor="#3B7A47" />
                    <stop offset="100%" stopColor="#1F5638" />
                  </linearGradient>
                  <linearGradient id="zalisk-hill-front" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#6DB35B" />
                    <stop offset="52%" stopColor="#2F7143" />
                    <stop offset="100%" stopColor="#16452E" />
                  </linearGradient>
                </defs>

                {/* Plan lointain brumeux */}
                <path
                  d="M0 170 C 160 120, 310 140, 470 165 C 660 195, 860 110, 1040 130 C 1120 138, 1170 155, 1200 165 L 1200 300 L 0 300 Z"
                  fill="url(#zalisk-hill-back)"
                />
                {/* Plan intermédiaire velouté */}
                <path
                  d="M0 205 C 140 150, 290 155, 430 198 C 610 250, 790 152, 990 120 C 1095 104, 1160 122, 1200 140 L 1200 300 L 0 300 Z"
                  fill="url(#zalisk-hill-mid)"
                />
                {/* Avant-plan lumineux */}
                <path
                  d="M0 225 C 125 188, 250 228, 390 255 C 570 288, 780 232, 975 180 C 1085 152, 1155 170, 1200 192 L 1200 300 L 0 300 Z"
                  fill="url(#zalisk-hill-front)"
                />
              </svg>

              {/* Micro-libellé architectural discret en haut à gauche du cadre */}
              <div className="hidden lg:flex items-center gap-2 absolute top-6 left-8 text-[11px] font-semibold tracking-wide text-[#0D1B3D]/55 select-none">
                <span>Portail Client Zalisk</span>
              </div>
            </div>

            {/* GRILLE DE COMPOSITION : CARTES GAUCHE | IPHONE CENTRÉ | CARTES DROITE */}
            <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 items-center px-4 sm:px-8 lg:px-10 py-6 lg:py-0 lg:min-h-[430px]">
              {/* ========================================================== */}
              {/* COLONNE GAUCHE : 2 CARTES SATELLITES ÉPURÉES               */}
              {/* ========================================================== */}
              <div className="hidden lg:flex lg:col-span-4 flex-col justify-between h-[370px] pr-4 relative">
                {/* Carte verre dépoli haut-droite (proche du téléphone) */}
                <div
                  ref={cardLeftTopRef}
                  className="self-end w-[196px] rounded-[24px] bg-white/55 backdrop-blur-md border border-white/75 p-4 shadow-[0_18px_40px_-18px_rgba(13,27,61,0.18)] will-change-transform"
                >
                  <div className="flex items-center gap-2.5 mb-3">
                    <span className="w-8 h-8 rounded-full bg-[#0D1B3D] text-white text-xs font-bold flex items-center justify-center shrink-0">
                      CS
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0D1B3D] truncate">
                        Clinique Ste-Marie
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        Ouvert · 10:12
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-1.5 w-8 rounded-full bg-emerald-500" />
                    <span className="h-1.5 w-4 rounded-full bg-[#0D1B3D]/25" />
                  </div>
                </div>

                {/* Carte blanche épurée bas-gauche (style carte "Layouts" easybusy) */}
                <div
                  ref={cardLeftBottomRef}
                  className="self-start w-[212px] rounded-[24px] bg-white p-5 shadow-[0_24px_50px_-16px_rgba(13,27,61,0.22)] border border-slate-100 will-change-transform"
                >
                  <p className="text-sm font-bold text-[#0D1B3D] tracking-tight">
                    Reçu_104.pdf
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Pièce jointe · 420 Ko
                  </p>

                  <div className="mt-7 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-7 rounded-full bg-[#0D1B3D]" />
                      <span className="h-1.5 w-4 rounded-full bg-emerald-500" />
                    </div>
                    <span className="w-8 h-8 rounded-full bg-emerald-50 border border-emerald-200/80 text-emerald-700 flex items-center justify-center">
                      <FileText className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              </div>

              {/* ========================================================== */}
              {/* COLONNE CENTRALE : IPHONE 15 PRO VECTORIEL + ÉCRAN RÉEL    */}
              {/* ========================================================== */}
              <div className="lg:col-span-4 flex flex-col items-center justify-center relative z-30 lg:-my-12">
                <div ref={phoneWrapRef} className="will-change-transform">
                  <Iphone15Pro className="w-[248px] sm:w-[274px] lg:w-[272px]">
                    <div
                      style={previewBrandStyle}
                      className="w-full h-full flex flex-col bg-[#F5F5F7] text-[#1D1D1F] antialiased"
                    >
                      {/* Barre d'état iOS calibrée sous le Dynamic Island */}
                      <div className="bg-white/95 px-7 pt-4 pb-2.5 flex items-center justify-between text-[13px] font-semibold text-[#1D1D1F] shrink-0">
                        <span className="tracking-tight">09:41</span>
                        <div className="flex items-center gap-1.5" aria-hidden="true">
                          <span className="flex items-end gap-[2px] h-3">
                            <i className="w-[2.5px] h-1.5 bg-[#1D1D1F] rounded-[0.5px]" />
                            <i className="w-[2.5px] h-2 bg-[#1D1D1F] rounded-[0.5px]" />
                            <i className="w-[2.5px] h-2.5 bg-[#1D1D1F] rounded-[0.5px]" />
                            <i className="w-[2.5px] h-3 bg-[#1D1D1F] rounded-[0.5px]" />
                          </span>
                          <span className="w-6 h-3 rounded-[4px] border border-[#1D1D1F]/65 p-[1.5px] flex items-center">
                            <i className="w-full h-full bg-[#1D1D1F] rounded-[1.5px]" />
                          </span>
                        </div>
                      </div>

                      {/* Vrai composant CompanyPublicHeader */}
                      <CompanyPublicHeader
                        name="Clinique Ste-Marie"
                        category="Santé & Consultations"
                        verified={true}
                        statusBadge={{
                          dotColor: "bg-emerald-500",
                          textColor: "text-emerald-700",
                          label: "Ouvert maintenant",
                        }}
                        isPreview={true}
                      />

                      {/* Fil de discussion fidèle à CompanyConversationalView */}
                      <div className="flex-1 overflow-hidden px-4 py-4 space-y-4">
                        {/* Message d'accueil conseiller */}
                        <div className="flex flex-col items-start">
                          <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] font-medium text-slate-600">
                            <span className="flex items-center gap-1 text-[#1D1D1F] font-semibold">
                              <Building2 className="w-3.5 h-3.5 text-slate-500" />
                              <span>Service Client • Clinique Ste-Marie</span>
                            </span>
                            <span className="text-black/20">•</span>
                            <span className="font-mono text-[11px] text-slate-500">
                              10:12
                            </span>
                          </div>
                          <div
                            className="max-w-[85%] px-4 py-3 text-sm leading-relaxed rounded-[20px] rounded-bl-[4px] border shadow-sm bg-white text-[#1D1D1F]"
                            style={{
                              borderColor: "rgba(0,0,0,0.08)",
                              borderLeftWidth: "3.5px",
                              borderLeftColor: "#0D1B3D",
                            }}
                          >
                            <p>
                              Bonjour ! Décrivez votre demande ou joignez un justificatif, un conseiller vous répond directement ici.
                            </p>
                          </div>
                        </div>

                        {/* Message client avec PDF */}
                        <div className="flex flex-col items-end">
                          <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] font-medium text-slate-600">
                            <span className="flex items-center gap-1 text-slate-600">
                              <User className="w-3 h-3 text-slate-500" />
                              <span>Vous</span>
                            </span>
                            <span className="text-black/20">•</span>
                            <span className="font-mono text-[11px] text-slate-500">
                              10:14
                            </span>
                          </div>
                          <div className="max-w-[84%] px-4 py-3 text-sm leading-relaxed rounded-[20px] rounded-br-[4px] shadow-sm bg-[#0D1B3D] text-white space-y-2.5">
                            <p>
                              Bonjour, j&apos;ai déposé mon dossier d&apos;analyse ce matin. À quelle heure puis-je passer ?
                            </p>
                            <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium border bg-white/15 border-white/25">
                              <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 bg-white/20">
                                <FileText className="w-3.5 h-3.5" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-semibold">Reçu_104.pdf</p>
                                <p className="text-[11px] opacity-80">420 Ko</p>
                              </div>
                            </div>
                            <div className="flex items-center justify-end gap-1 text-[11px] opacity-80">
                              <CheckCheck className="w-3.5 h-3.5" />
                            </div>
                          </div>
                        </div>

                        {/* Réponse directe conseiller */}
                        <div className="flex flex-col items-start">
                          <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] font-medium text-slate-600">
                            <span className="flex items-center gap-1 text-[#1D1D1F] font-semibold">
                              <Building2 className="w-3.5 h-3.5 text-slate-500" />
                              <span>Nadège • Accueil</span>
                            </span>
                            <span className="text-black/20">•</span>
                            <span className="font-mono text-[11px] text-slate-500">
                              10:16
                            </span>
                          </div>
                          <div
                            className="max-w-[85%] px-4 py-3 text-sm leading-relaxed rounded-[20px] rounded-bl-[4px] border shadow-sm bg-white text-[#1D1D1F]"
                            style={{
                              borderColor: "rgba(0,0,0,0.08)",
                              borderLeftWidth: "3.5px",
                              borderLeftColor: "#0D1B3D",
                            }}
                          >
                            <p>
                              Bonjour ! Vos résultats sont prêts et disponibles dès 14h30 au guichet 2.
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Bandeau d'alerte + compositeur réel */}
                      <div className="bg-gradient-to-t from-[#F5F5F7] via-[#F5F5F7] to-transparent px-4 pt-2 pb-6 space-y-2.5 shrink-0">
                        <div className="rounded-2xl bg-white/95 border border-black/[0.08] px-3.5 py-2 shadow-sm text-xs flex items-center gap-2 text-emerald-800 font-medium">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="truncate">
                            Alertes activées : notification instantanée
                          </span>
                        </div>

                        <div className="rounded-[24px] bg-white border border-black/[0.08] px-3 py-2 flex items-center gap-2.5 shadow-sm">
                          <span className="w-8 h-8 rounded-full bg-black/[0.05] text-slate-600 flex items-center justify-center shrink-0">
                            <Plus className="w-4 h-4" />
                          </span>
                          <span className="flex-1 text-sm text-slate-400 truncate">
                            Écrivez votre message...
                          </span>
                          <span className="w-8 h-8 rounded-full bg-[#0D1B3D] text-white flex items-center justify-center shrink-0">
                            <ArrowUp className="w-4 h-4" />
                          </span>
                        </div>
                      </div>
                    </div>
                  </Iphone15Pro>
                </div>

                {/* Pilules propres sur mobile/tablette */}
                <div className="flex lg:hidden flex-wrap items-center justify-center gap-2.5 mt-5">
                  <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white border border-[#0D1B3D]/20 text-xs font-semibold text-[#0D1B3D] shadow-sm">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    Sans inscription client
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white border border-[#0D1B3D]/20 text-xs font-semibold text-[#0D1B3D] shadow-sm">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    Réponse équipe en direct
                  </span>
                </div>
              </div>

              {/* ========================================================== */}
              {/* COLONNE DROITE : PILE DE STATUTS + CARTE ÉQUIPE FLOTTANTE  */}
              {/* ========================================================== */}
              <div className="hidden lg:flex lg:col-span-4 items-center justify-between pl-2 h-[370px] relative">
                {/* Pile verticale de statuts qui dépasse du côté droit de l'iPhone (style Done/Check easybusy) */}
                <div
                  ref={statusStackRef}
                  className="rounded-[24px] bg-white/85 backdrop-blur-md border border-white/90 p-3.5 shadow-[0_18px_38px_-16px_rgba(13,27,61,0.18)] flex flex-col gap-3 -ml-4 will-change-transform"
                >
                  <span className="px-3.5 py-1.5 rounded-full bg-emerald-500 text-white text-[11px] font-bold text-center shadow-sm">
                    Reçu
                  </span>
                  <span className="px-3.5 py-1.5 rounded-full bg-emerald-600 text-white text-[11px] font-bold text-center shadow-sm">
                    Assigné
                  </span>
                  <span className="px-3.5 py-1.5 rounded-full bg-[#0D1B3D] text-white text-[11px] font-bold text-center shadow-sm">
                    Répondu
                  </span>
                </div>

                {/* Carte blanche épurée droite (style carte "Concept" easybusy) */}
                <div
                  ref={cardRightRef}
                  className="w-[214px] rounded-[24px] bg-white p-5 shadow-[0_24px_50px_-16px_rgba(13,27,61,0.22)] border border-slate-100 will-change-transform"
                >
                  <p className="text-sm font-bold text-[#0D1B3D] tracking-tight">
                    Suivi équipe
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Nadège · Guichet 2
                  </p>

                  <div className="mt-7 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-6 rounded-full bg-[#0D1B3D]" />
                      <span className="h-1.5 w-6 rounded-full bg-emerald-500" />
                    </div>
                    <span className="w-8 h-8 rounded-full bg-[#0D1B3D] text-white text-xs font-bold flex items-center justify-center">
                      N
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* ============================================================== */}
          {/* SYNTHÈSE ÉDITORIALE BASSE (ÉPURÉE ET FIDÈLE À L'ORIGINALE)     */}
          {/* ============================================================== */}
          <div className="mt-8 sm:mt-10 lg:mt-14 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-12 items-end">
            <div className="lg:col-span-6">
              <p className="text-lg sm:text-xl font-extrabold text-[#0D1B3D] tracking-tight leading-snug">
                Le client garde un fil clair dans son navigateur.
                <span className="block text-slate-500 font-semibold">
                  Votre équipe collabore dans Zalisk.
                </span>
              </p>
            </div>

            <div className="lg:col-span-6 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-md">
                Pièces jointes, responsable désigné, partage contrôlé et notes internes confidentielles restent synchronisés sur chaque dossier.
              </p>

              <Link
                href="/entreprises"
                className="inline-flex items-center gap-2 text-xs sm:text-sm font-bold text-[#0D1B3D] hover:text-emerald-800 transition-colors shrink-0 whitespace-nowrap group"
              >
                <span>Voir un portail public</span>
                <ArrowRight className="w-4 h-4 transition-transform duration-300 group-hover:translate-x-1" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
