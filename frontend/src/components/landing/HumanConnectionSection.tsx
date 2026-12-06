"use client";

import React, { useCallback, useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Logo } from "@/components/ui/Logo";

export const HumanConnectionSection: React.FC = () => {
  const sectionRef = useRef<HTMLElement>(null);
  const tileARef = useRef<HTMLElement>(null);
  const tileBRef = useRef<HTMLElement>(null);
  const tileCRef = useRef<HTMLElement>(null);
  const tileDRef = useRef<HTMLElement>(null);
  const tileERef = useRef<HTMLElement>(null);

  const imgARef = useRef<HTMLImageElement>(null);
  const imgDRef = useRef<HTMLImageElement>(null);
  const imgERef = useRef<HTMLImageElement>(null);
  const maskDRef = useRef<HTMLDivElement>(null);

  const svgThreadRef = useRef<SVGPathElement>(null);
  const ringOuterRef = useRef<SVGGElement>(null);
  const ringInnerRef = useRef<SVGGElement>(null);

  // Subtle Linear-style pointer spotlight on dark monolith tiles (zero React re-renders)
  const handleSpotlightMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    e.currentTarget.style.setProperty("--mx", `${x.toFixed(0)}px`);
    e.currentTarget.style.setProperty("--my", `${y.toFixed(0)}px`);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !sectionRef.current) return;
    gsap.registerPlugin(ScrollTrigger);

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const ctx = gsap.context(() => {
      // 1. Continuous SVG Conversation Thread Draw inside Midnight Navy Monolith
      if (svgThreadRef.current && tileBRef.current) {
        const len = svgThreadRef.current.getTotalLength();
        gsap.set(svgThreadRef.current, { strokeDasharray: len, strokeDashoffset: len });
        gsap.to(svgThreadRef.current, {
          strokeDashoffset: 0,
          ease: "none",
          scrollTrigger: {
            trigger: tileBRef.current,
            start: "top 90%",
            end: "bottom 35%",
            scrub: 0.65,
          },
        });
      }

      // 2. Opposing Kinetic Synchronization Rings inside Deep Emerald Tile
      if (ringOuterRef.current && ringInnerRef.current && tileCRef.current) {
        gsap.fromTo(
          ringOuterRef.current,
          { rotation: -120, transformOrigin: "50% 50%" },
          {
            rotation: 45,
            ease: "none",
            scrollTrigger: {
              trigger: tileCRef.current,
              start: "top bottom",
              end: "bottom top",
              scrub: 0.75,
            },
          }
        );
        gsap.fromTo(
          ringInnerRef.current,
          { rotation: 140, transformOrigin: "50% 50%" },
          {
            rotation: -35,
            ease: "none",
            scrollTrigger: {
              trigger: tileCRef.current,
              start: "top bottom",
              end: "bottom top",
              scrub: 0.75,
            },
          }
        );
      }

      // 3. Pronounced Living-Window Cinema Zoom + Travel on all 3 Real DSLR Photos
      [imgARef.current, imgDRef.current, imgERef.current].forEach((img, idx) => {
        if (!img || !img.parentElement) return;
        gsap.fromTo(
          img,
          { scale: idx === 1 ? 1.28 : 1.22, yPercent: -9 },
          {
            scale: 1.02,
            yPercent: 9,
            ease: "none",
            scrollTrigger: {
              trigger: img.parentElement,
              start: "top bottom",
              end: "bottom top",
              scrub: 0.8,
            },
          }
        );
      });

      // 4. Desktop Pronounced 3D Spatial Convergence & Apple Clip-Path Expansion
      const mm = gsap.matchMedia();
      mm.add("(min-width: 1024px)", () => {
        // Tile A (Vertical Cathedral Arch): bold 3D rise into crisp plane
        if (tileARef.current) {
          gsap.fromTo(
            tileARef.current,
            { y: 115, rotateX: 9, scale: 0.92, opacity: 0.55 },
            {
              y: 0,
              rotateX: 0,
              scale: 1,
              opacity: 1,
              ease: "none",
              scrollTrigger: {
                trigger: sectionRef.current,
                start: "top 94%",
                end: "top 24%",
                scrub: 0.8,
              },
            }
          );
        }

        // Tile B (Midnight Navy Monolith): diagonal 3D slide-in from right
        if (tileBRef.current) {
          gsap.fromTo(
            tileBRef.current,
            { y: 85, x: 52, rotateX: 8, scale: 0.93, opacity: 0.55 },
            {
              y: 0,
              x: 0,
              rotateX: 0,
              scale: 1,
              opacity: 1,
              ease: "none",
              scrollTrigger: {
                trigger: sectionRef.current,
                start: "top 92%",
                end: "top 26%",
                scrub: 0.85,
              },
            }
          );
        }

        // Tile C (Deep Emerald Kinetic): pronounced vertical convergence
        if (tileCRef.current) {
          gsap.fromTo(
            tileCRef.current,
            { y: 125, rotateX: 10, scale: 0.88, opacity: 0.5 },
            {
              y: 0,
              rotateX: 0,
              scale: 1,
              opacity: 1,
              ease: "none",
              scrollTrigger: {
                trigger: tileCRef.current,
                start: "top 98%",
                end: "top 44%",
                scrub: 0.85,
              },
            }
          );
        }

        // Tile D (Customer Smile Photo): 3D convergence + dramatic Apple clip-path shutter opening
        if (tileDRef.current) {
          gsap.fromTo(
            tileDRef.current,
            { y: 145, x: 38, scale: 0.9, opacity: 0.5 },
            {
              y: 0,
              x: 0,
              scale: 1,
              opacity: 1,
              ease: "none",
              scrollTrigger: {
                trigger: tileDRef.current,
                start: "top 100%",
                end: "top 44%",
                scrub: 0.9,
              },
            }
          );
        }

        if (maskDRef.current) {
          gsap.fromTo(
            maskDRef.current,
            { clipPath: "inset(14% 6% 14% 6% round 40px)" },
            {
              clipPath: "inset(0% 0% 0% 0% round 28px)",
              ease: "none",
              scrollTrigger: {
                trigger: tileDRef.current,
                start: "top 96%",
                end: "top 40%",
                scrub: 0.85,
              },
            }
          );
        }

        // Tile E (Wide Panoramic Hybrid): Signature Apple horizontal clip-path expansion
        if (tileERef.current) {
          gsap.fromTo(
            tileERef.current,
            {
              clipPath: "inset(0% 8% 0% 8% round 48px)",
              y: 80,
              scale: 0.94,
              opacity: 0.72,
            },
            {
              clipPath: "inset(0% 0% 0% 0% round 28px)",
              y: 0,
              scale: 1,
              opacity: 1,
              ease: "none",
              scrollTrigger: {
                trigger: tileERef.current,
                start: "top 98%",
                end: "top 38%",
                scrub: 0.75,
              },
            }
          );
        }
      });

      // 5. Crisp Mobile Scroll Reveals (< 1024px)
      mm.add("(max-width: 1023px)", () => {
        [
          tileARef.current,
          tileBRef.current,
          tileCRef.current,
          tileDRef.current,
          tileERef.current,
        ].forEach((tile) => {
          if (!tile) return;
          gsap.fromTo(
            tile,
            { y: 44, scale: 0.95, opacity: 0 },
            {
              y: 0,
              scale: 1,
              opacity: 1,
              duration: 0.7,
              ease: "power3.out",
              scrollTrigger: {
                trigger: tile,
                start: "top 88%",
                once: true,
              },
            }
          );
        });
      });
    }, sectionRef);

    return () => ctx.revert();
  }, []);

  return (
    <section
      ref={sectionRef}
      id="human-connection"
      data-nav-theme="light"
      aria-labelledby="human-connection-sr-heading"
      className="relative w-full text-[#0D1B3D] py-16 sm:py-24 lg:py-32 overflow-hidden"
      style={{
        background:
          "linear-gradient(180deg, #FFFFFF 0%, #F4F3EE 12%, #F4F3EE 88%, #FFFFFF 100%)",
      }}
    >
      {/* Semantic heading only — zero heavy headline above the sculptural Bento */}
      <h2 id="human-connection-sr-heading" className="sr-only">
        La technologie s&apos;efface. La relation reste.
      </h2>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 [perspective:1400px]">
        {/* =================================================================
            SCULPTURAL ASYMMETRIC BENTO GRID (12 cols)
            True non-rectangular silhouettes (cathedral arch, notched curves,
            deep emerald + midnight navy + porcelain contrast), zero fake chat
            badges, pronounced 3D + clip-path + SVG scroll choreography.
            ================================================================= */}
        <div className="grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[auto_auto_auto] gap-4 sm:gap-5 lg:gap-6">
          {/* ===============================================================
              TILE A — SCULPTURAL VERTICAL ARCH PHOTO (5 cols × 2 rows)
              Cathedral arch top (rounded-t-[170px]) breaks the box grid cleanly
              =============================================================== */}
          <article
            ref={tileARef}
            className="group relative lg:col-span-5 lg:row-span-2 min-h-[440px] sm:min-h-[520px] lg:min-h-[600px] rounded-[32px] rounded-t-[150px] sm:rounded-t-[190px] overflow-hidden bg-stone-900 border border-[#0D1B3D]/[0.08] shadow-[0_32px_74px_-28px_rgba(13,27,61,0.28)] will-change-transform"
          >
            <img
              ref={imgARef}
              src="/images/bento-advisor-real.jpg"
              alt="Conseillère attentive répondant à un client depuis son espace de travail lumineux"
              className="absolute inset-0 w-full h-full object-cover object-top will-change-transform"
              loading="eager"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0D1B3D]/92 via-[#0D1B3D]/22 to-transparent"
            />

            <div className="absolute inset-x-0 bottom-0 p-7 sm:p-9 text-white space-y-2.5">
              <h3 className="text-2xl sm:text-[1.65rem] font-extrabold tracking-[-0.03em] leading-[1.12]">
                Chaque client a un nom, pas un numéro de ticket.
              </h3>
              <p className="text-sm text-white/78 leading-relaxed max-w-md">
                Retrouvez son historique, ses échanges précédents et son contexte dès le premier message.
              </p>
            </div>
          </article>

          {/* ===============================================================
              TILE B — MIDNIGHT NAVY KINETIC MONOLITH (7 cols × 1 row)
              Interactive pointer spotlight + scroll-drawn luminous SVG thread
              =============================================================== */}
          <article
            ref={tileBRef}
            onPointerMove={handleSpotlightMove}
            style={
              {
                "--mx": "75%",
                "--my": "30%",
              } as React.CSSProperties
            }
            className="group relative lg:col-span-7 rounded-[28px] lg:rounded-tr-[68px] lg:rounded-bl-[56px] bg-gradient-to-br from-[#0F214A] via-[#0D1B3D] to-[#081228] text-white p-8 sm:p-10 lg:p-11 border border-white/[0.1] shadow-[0_30px_70px_-24px_rgba(13,27,61,0.5),inset_0_1px_0_rgba(255,255,255,0.14)] overflow-hidden flex flex-col justify-between gap-7 will-change-transform"
          >
            {/* Interactive Linear-style cursor spotlight */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500"
              style={{
                background:
                  "radial-gradient(420px circle at var(--mx) var(--my), rgba(34, 197, 94, 0.16), transparent 65%)",
              }}
            />

            <div className="relative z-10 flex items-start justify-between gap-4">
              <div className="max-w-xl space-y-3">
                <h3 className="text-[1.85rem] sm:text-4xl xl:text-[2.6rem] font-black tracking-[-0.04em] leading-[0.98]">
                  La technologie s&apos;efface.
                  <span className="block text-white/45 font-semibold mt-0.5">
                    La relation reste.
                  </span>
                </h3>
                <p className="text-sm sm:text-[15.5px] text-white/72 leading-relaxed max-w-lg">
                  Demandes d&apos;assistance, questions et messages directs réunis dans un seul fil continu, calme et lisible.
                </p>
              </div>
              <Logo isDark size="sm" showText={false} className="opacity-90 shrink-0 hidden sm:block" />
            </div>

            {/* Scroll-drawn luminous continuous SVG conversation thread */}
            <div className="relative z-10 pt-2">
              <svg
                viewBox="0 0 640 76"
                fill="none"
                className="w-full h-14 sm:h-16 overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="zalisk-bento-thread" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#22C55E" stopOpacity="0.25" />
                    <stop offset="45%" stopColor="#22C55E" stopOpacity="1" />
                    <stop offset="100%" stopColor="#2DD4BF" stopOpacity="1" />
                  </linearGradient>
                </defs>
                {/* Faint structural guide rail */}
                <path
                  d="M 4 54 C 110 54, 130 14, 235 28 C 330 41, 375 66, 470 30 C 535 5, 585 20, 636 16"
                  stroke="rgba(255,255,255,0.1)"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                {/* Active scroll-drawn glowing thread */}
                <path
                  ref={svgThreadRef}
                  d="M 4 54 C 110 54, 130 14, 235 28 C 330 41, 375 66, 470 30 C 535 5, 585 20, 636 16"
                  stroke="url(#zalisk-bento-thread)"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                />
                <circle cx="235" cy="28" r="4.5" fill="#22C55E" />
                <circle cx="470" cy="30" r="4.5" fill="#2DD4BF" />
                <circle cx="636" cy="16" r="5.5" fill="#FAF9F6" />
              </svg>
            </div>
          </article>

          {/* ===============================================================
              TILE C — DEEP BOTANICAL EMERALD KINETIC TILE (3 cols × 1 row)
              Strong Zalisk emerald anchor with opposing scroll-driven rings
              =============================================================== */}
          <article
            ref={tileCRef}
            onPointerMove={handleSpotlightMove}
            style={
              {
                "--mx": "50%",
                "--my": "50%",
              } as React.CSSProperties
            }
            className="group relative lg:col-span-3 min-h-[260px] sm:min-h-[290px] rounded-[28px] lg:rounded-tl-[60px] bg-gradient-to-br from-[#0D4635] via-[#0A3729] to-[#07261D] text-white border border-emerald-400/15 shadow-[0_24px_56px_-22px_rgba(7,38,29,0.45),inset_0_1px_0_rgba(255,255,255,0.12)] p-6 sm:p-7 flex flex-col justify-between overflow-hidden will-change-transform"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500"
              style={{
                background:
                  "radial-gradient(280px circle at var(--mx) var(--my), rgba(52, 211, 153, 0.2), transparent 65%)",
              }}
            />

            {/* Opposing Scroll-Rotated Kinetic Synchronization Rings */}
            <div className="relative z-10 flex items-center justify-center py-2" aria-hidden="true">
              <svg viewBox="0 0 120 120" className="w-24 h-24 overflow-visible">
                <g ref={ringOuterRef}>
                  <circle
                    cx="60"
                    cy="60"
                    r="46"
                    fill="none"
                    stroke="rgba(255,255,255,0.22)"
                    strokeWidth="1.5"
                    strokeDasharray="18 10"
                  />
                  <circle cx="60" cy="14" r="4" fill="#34D399" />
                </g>
                <g ref={ringInnerRef}>
                  <circle
                    cx="60"
                    cy="60"
                    r="28"
                    fill="none"
                    stroke="rgba(52,211,153,0.65)"
                    strokeWidth="2"
                    strokeDasharray="44 18"
                  />
                  <circle cx="88" cy="60" r="3.5" fill="#FAF9F6" />
                </g>
                <circle cx="60" cy="60" r="6" fill="#22C55E" />
              </svg>
            </div>

            <div className="relative z-10 space-y-1.5">
              <h3 className="text-[18px] font-bold tracking-[-0.025em] leading-snug">
                Relais d&apos;équipe sans rupture.
              </h3>
              <p className="text-[13px] text-emerald-100/75 leading-relaxed">
                Tout l&apos;historique suit d&apos;un conseiller à l&apos;autre.
              </p>
            </div>
          </article>

          {/* ===============================================================
              TILE D — SHUTTER-REVEAL CUSTOMER PHOTO (4 cols × 1 row)
              Asymmetric 72px swept corner + dramatic Apple clip-path reveal
              =============================================================== */}
          <article
            ref={tileDRef}
            className="relative lg:col-span-4 min-h-[260px] sm:min-h-[290px] will-change-transform"
          >
            <div
              ref={maskDRef}
              className="relative w-full h-full min-h-[260px] sm:min-h-[290px] rounded-[28px] lg:rounded-br-[72px] overflow-hidden bg-stone-900 border border-[#0D1B3D]/[0.08] shadow-[0_24px_56px_-24px_rgba(13,27,61,0.22)] will-change-transform"
            >
              <img
                ref={imgDRef}
                src="/images/bento-customer-smile-real.jpg"
                alt="Cliente souriante devant son ordinateur portable après avoir reçu une réponse claire"
                className="absolute inset-0 w-full h-full object-cover object-center will-change-transform"
                loading="lazy"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/84 via-slate-950/18 to-transparent"
              />

              <div className="absolute inset-x-0 bottom-0 p-6 text-white">
                <h3 className="text-lg sm:text-[19px] font-bold tracking-[-0.024em] leading-snug">
                  Répondre vite est bien. Répondre juste fidélise.
                </h3>
              </div>
            </div>
          </article>

          {/* ===============================================================
              TILE E — APPLE EXPANDING PANORAMIC HYBRID TILE (12 cols)
              Expands horizontally via clip-path on scroll + sculpted inner arch photo
              =============================================================== */}
          <article
            ref={tileERef}
            className="group relative lg:col-span-12 rounded-[28px] lg:rounded-tl-[56px] lg:rounded-br-[68px] bg-white border border-[#0D1B3D]/[0.08] shadow-[0_28px_68px_-28px_rgba(13,27,61,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] overflow-hidden grid grid-cols-1 lg:grid-cols-12 will-change-transform"
          >
            {/* Left Copy Block (5 cols) */}
            <div className="lg:col-span-5 p-8 sm:p-10 lg:p-12 flex flex-col justify-between gap-7">
              <div className="space-y-3.5">
                <h3 className="text-2xl sm:text-[1.9rem] font-extrabold text-[#0D1B3D] tracking-[-0.032em] leading-[1.08]">
                  Personne ne répète son histoire.
                </h3>
                <p className="text-sm sm:text-[15.5px] text-slate-600 leading-relaxed">
                  Votre équipe travaille sur le même fil partagé : quand un collègue prend le relais, le client retrouve immédiatement une écoute fluide et suivie.
                </p>
              </div>

              <div>
                <Link
                  href="/register"
                  className="group/cta inline-flex items-center gap-2.5 text-sm font-semibold text-[#0D1B3D] hover:text-emerald-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30 rounded-md"
                >
                  <span>Créer votre espace Zalisk</span>
                  <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover/cta:translate-x-1.5" />
                </Link>
              </div>
            </div>

            {/* Right Real Team Photo with bold sculpted 84px inner curve (7 cols) */}
            <div className="lg:col-span-7 relative min-h-[280px] sm:min-h-[340px] lg:min-h-[360px] lg:m-3 lg:rounded-[24px] lg:rounded-tl-[88px] lg:rounded-br-[56px] overflow-hidden bg-stone-900">
              <img
                ref={imgERef}
                src="/images/bento-team-handoff-real.jpg"
                alt="Trois collaboratrices souriantes échangeant ensemble avec téléphone et ordinateur dans un bureau lumineux"
                className="absolute inset-0 w-full h-full object-cover object-top will-change-transform"
                loading="lazy"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0D1B3D]/28 via-transparent to-transparent"
              />
            </div>
          </article>
        </div>
      </div>
    </section>
  );
};

export default HumanConnectionSection;
