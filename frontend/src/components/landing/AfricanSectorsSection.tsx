"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { EXOPLANET_SECTORS } from "./exoplanet/exoplanetData";
import { ZaliskExoplanetCanvas } from "./exoplanet/ZaliskExoplanetCanvas";
import { OrbitalTypography } from "./exoplanet/OrbitalTypography";

if (typeof window !== "undefined") {
  gsap.registerPlugin(ScrollTrigger);
}

export const AfricanSectorsSection: React.FC = () => {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const trackRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const [isDesktop, setIsDesktop] = useState<boolean | null>(null);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [activeSector, setActiveSector] = useState(0);
  const [hoveredSector, setHoveredSector] = useState<number | null>(null);

  // Detect desktop breakpoint cleanly so desktop uses GSAP ScrollTrigger narrative track
  // and mobile/tablet gets a crisp, thumb-friendly interactive 3D exploration flow
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Desktop GSAP ScrollTrigger: continuously drives explorer journey, outfit evolutions,
  // planet rotation and orbital typography phase across the sticky stage
  useEffect(() => {
    if (!isDesktop || !trackRef.current) return;

    const sectorCount = EXOPLANET_SECTORS.length;
    const st = ScrollTrigger.create({
      trigger: trackRef.current,
      start: "top top",
      end: "bottom bottom",
      scrub: true,
      onUpdate: (self) => {
        const p = Math.max(0, Math.min(1, self.progress));
        setScrollProgress(p);
        const idx = Math.min(sectorCount - 1, Math.floor(p * sectorCount));
        setActiveSector((prev) => (prev === idx ? prev : idx));
      },
    });

    return () => {
      st.kill();
    };
  }, [isDesktop]);

  // Subtle spatial pointer parallax inside the sticky stage
  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    pointerRef.current.x = Math.max(-1, Math.min(1, nx));
    pointerRef.current.y = Math.max(-1, Math.min(1, ny));
  }, []);

  const handlePointerLeave = useCallback(() => {
    pointerRef.current.x = 0;
    pointerRef.current.y = 0;
    setHoveredSector(null);
  }, []);

  // Clicking an orbital title or progress step advances the narrative cleanly
  const handleSelectSector = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(EXOPLANET_SECTORS.length - 1, index));

      if (isDesktop && trackRef.current) {
        const trackRect = trackRef.current.getBoundingClientRect();
        const trackTop = window.scrollY + trackRect.top;
        const scrollable = Math.max(1, trackRef.current.offsetHeight - window.innerHeight);
        // Center target scroll neatly inside that sector's chapter band
        const targetProgress =
          EXOPLANET_SECTORS.length > 1
            ? (clamped + 0.35) / EXOPLANET_SECTORS.length
            : 0;
        const clampedProgress =
          clamped === 0
            ? 0.02
            : clamped === EXOPLANET_SECTORS.length - 1
            ? 0.98
            : Math.min(0.98, Math.max(0.02, targetProgress));

        window.scrollTo({
          top: trackTop + scrollable * clampedProgress,
          behavior: prefersReducedMotion ? "auto" : "smooth",
        });
      } else {
        setActiveSector(clamped);
        setScrollProgress(
          EXOPLANET_SECTORS.length > 1 ? clamped / (EXOPLANET_SECTORS.length - 1) : 0
        );
      }
    },
    [isDesktop, prefersReducedMotion]
  );

  const displayIndex = hoveredSector !== null ? hoveredSector : activeSector;
  const currentSector = EXOPLANET_SECTORS[displayIndex] ?? EXOPLANET_SECTORS[0];

  return (
    <section
      id="secteurs"
      data-nav-theme="light"
      aria-labelledby="secteurs-heading"
      className="scroll-mt-16 pt-12 pb-16 lg:py-0 relative"
      style={{
        background:
          "linear-gradient(180deg, #FFFFFF 0%, #F4F3EE 18%, #F4F3EE 82%, #FFFFFF 100%)",
      }}
    >
      {/* Semantic SEO & screen-reader heading */}
      <h2 id="secteurs-heading" className="sr-only">
        Secteurs &amp; Corridors — Chaque métier a ses demandes clients. Zalisk les organise toutes.
      </h2>

      {/* =====================================================================
          DESKTOP IMMERSIVE COUTURE ZALISK STAGE (lg+)
          Seamless white-to-ivory canvas matching Zalisk's brand DNA, architectural
          diorama planet, explorer in profile on the upper crest with a real client
          request speech bubble, living orbital typography, and zero slider box.
          ===================================================================== */}
      <div
        ref={trackRef}
        className="hidden lg:block relative w-full h-[340vh]"
      >
        <div
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          className="sticky top-0 h-[100dvh] w-full overflow-hidden"
        >
          {/* Subtle Zalisk architectural radial depth glow behind the planet */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(680px circle at 50% 45%, rgba(34, 197, 94, 0.055), rgba(13, 27, 61, 0.028) 46%, transparent 72%)",
            }}
          />

          {/* Single crisp Zalisk editorial anchor line — frames the purpose in 1 second without eyebrow badge */}
          <div className="pointer-events-none absolute top-[76px] inset-x-0 z-30 flex flex-col items-center text-center px-6">
            <p className="text-[14.5px] xl:text-[15.5px] font-semibold tracking-[-0.015em] text-[#0D1B3D]/85">
              Chaque métier a ses demandes clients. Zalisk les organise toutes.
            </p>
          </div>

          {/* Spatial Dialogue Arc flanking the crest explorer:
              Left = Frosted Client Request | Center = Open sky window + delicate conversational arc | Right = Midnight Navy Zalisk Reply */}
          <div className="pointer-events-none absolute top-[122px] xl:top-[132px] inset-x-0 z-30 flex justify-center px-6">
            <div className="relative w-full max-w-[780px] xl:max-w-[840px] flex items-start justify-between gap-24 xl:gap-36">
              {/* Delicate curved dashed exchange arc connecting Client bubble -> Explorer -> Zalisk reply */}
              <svg
                aria-hidden="true"
                viewBox="0 0 840 120"
                fill="none"
                className="pointer-events-none absolute inset-x-0 top-4 w-full h-24 opacity-50"
              >
                <path
                  d="M 275 44 Q 420 112 565 62"
                  stroke="#0D1B3D"
                  strokeOpacity="0.16"
                  strokeWidth="1.25"
                  strokeDasharray="4 6"
                  strokeLinecap="round"
                />
                <circle cx="420" cy="83" r="3" fill="#22C55E" fillOpacity="0.55" />
              </svg>

              {/* Left Bubble: Customer Demand */}
              <div className="w-[270px] xl:w-[296px] shrink-0">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={`client-${currentSector.id}`}
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -10, y: 5 }}
                    animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, x: 0, y: 0 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -6, y: -4 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.14 }
                        : { type: "spring", bounce: 0, duration: 0.34 }
                    }
                    className="rounded-2xl rounded-br-sm bg-white/92 backdrop-blur-xl border border-[#0D1B3D]/[0.09] shadow-[0_14px_34px_-16px_rgba(13,27,61,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] px-4 py-3 text-left"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[10px] font-mono font-bold uppercase tracking-[0.13em] text-[#0D1B3D]/55">
                        Client
                      </span>
                      <span className="text-[10px] font-medium text-[#0D1B3D]/48 truncate">
                        {currentSector.dialogue.context}
                      </span>
                    </div>
                    <p className="text-[12.5px] xl:text-[13px] font-medium text-[#0D1B3D] leading-snug tracking-[-0.01em]">
                      « {currentSector.dialogue.clientMessage} »
                    </p>
                  </motion.div>
                </AnimatePresence>
              </div>

              {/* Right Bubble: Organized Zalisk Team Response (stepped down subtly for conversational rhythm) */}
              <div className="w-[270px] xl:w-[296px] shrink-0 mt-6">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={`reply-${currentSector.id}`}
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: 10, y: 6 }}
                    animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, x: 0, y: 0 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: 6, y: -4 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.14 }
                        : { type: "spring", bounce: 0, duration: 0.36, delay: 0.06 }
                    }
                    className="rounded-2xl rounded-bl-sm bg-[#0D1B3D] border border-white/10 shadow-[0_18px_38px_-16px_rgba(13,27,61,0.42),inset_0_1px_0_rgba(255,255,255,0.14)] px-4 py-3 text-left"
                  >
                    <div className="flex items-center gap-1.5 mb-1">
                      <span
                        aria-hidden="true"
                        className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0"
                      />
                      <span className="text-[10px] font-mono font-semibold uppercase tracking-[0.13em] text-emerald-300/95 truncate">
                        {currentSector.dialogue.teamRole} · Zalisk
                      </span>
                    </div>
                    <p className="text-[12.5px] xl:text-[13px] font-medium text-white/95 leading-snug tracking-[-0.008em]">
                      {currentSector.dialogue.teamResponse}
                    </p>
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </div>

          {/* FULL-BLEED 3D Miniature Exoplanet & Crest-Walking Explorer */}
          <div className="absolute inset-0 z-10 w-full h-full">
            {isDesktop === true && (
              <ZaliskExoplanetCanvas
                scrollProgress={scrollProgress}
                activeSectorIndex={activeSector}
                hoveredSectorIndex={hoveredSector}
                pointerRef={pointerRef}
                reducedMotion={prefersReducedMotion}
              />
            )}
          </div>

          {/* Floating Living Orbital Category Titles (description unfolds directly underneath on hover) */}
          <OrbitalTypography
            sectors={EXOPLANET_SECTORS}
            activeSectorIndex={activeSector}
            hoveredSectorIndex={hoveredSector}
            scrollProgress={scrollProgress}
            pointerRef={pointerRef}
            reducedMotion={prefersReducedMotion}
            onHoverSector={setHoveredSector}
            onSelectSector={handleSelectSector}
          />

          {/* Frameless, stationary cinema subtitle during scroll (zero box, zero border, zero slider dots).
              Fades out softly when hovering an orbital title so description never duplicates. */}
          <div
            className="pointer-events-none absolute bottom-7 inset-x-0 z-30 flex justify-center px-6 transition-opacity duration-300"
            style={{ opacity: hoveredSector !== null ? 0 : 1 }}
          >
            <div className="w-full max-w-xl text-center min-h-[48px] flex flex-col items-center justify-center">
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentSector.id}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: prefersReducedMotion ? 0.12 : 0.28, ease: "easeOut" }}
                  className="space-y-1"
                  style={{
                    textShadow: "0 1px 14px rgba(244, 243, 238, 0.96)",
                  }}
                >
                  <p className="text-[10.5px] font-mono uppercase tracking-[0.16em] font-semibold text-[#0D1B3D]/55">
                    {currentSector.badge}
                  </p>
                  <p className="text-[14.5px] xl:text-[15.5px] font-medium text-[#0D1B3D]/85 leading-snug">
                    {currentSector.desc}
                  </p>
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          MOBILE & TABLET RESPONSIVE STAGE (< lg)
          Couture Zalisk white-ivory backdrop, anchor line + client request bubble
          above the crest explorer, bare typographic selector and frameless subtitle.
          ===================================================================== */}
      <div className="lg:hidden mx-auto max-w-3xl px-4 sm:px-6 space-y-4">
        <div className="text-center">
          <p className="text-sm sm:text-[15px] font-semibold tracking-[-0.015em] text-[#0D1B3D]/85 max-w-md mx-auto">
            Chaque métier a ses demandes clients. Zalisk les organise toutes.
          </p>
        </div>

        {/* Mobile staggered Client <-> Zalisk dialogue pair */}
        <div className="max-w-md mx-auto min-h-[124px] flex flex-col justify-center">
          <AnimatePresence mode="wait">
            <motion.div
              key={`mob-dlg-${currentSector.id}`}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={{ duration: 0.22 }}
              className="flex flex-col gap-2"
            >
              <div className="self-start max-w-[88%] rounded-2xl rounded-bl-sm bg-white/95 border border-[#0D1B3D]/[0.09] shadow-sm px-3.5 py-2.5 text-left">
                <div className="flex items-center gap-2 text-[9.5px] font-mono uppercase tracking-[0.12em] text-[#0D1B3D]/50 mb-0.5">
                  <span className="font-bold">Client</span>
                  <span>·</span>
                  <span className="truncate">{currentSector.dialogue.context}</span>
                </div>
                <p className="text-xs font-medium text-[#0D1B3D] leading-snug">
                  « {currentSector.dialogue.clientMessage} »
                </p>
              </div>

              <div className="self-end max-w-[88%] rounded-2xl rounded-br-sm bg-[#0D1B3D] text-white shadow-md px-3.5 py-2.5 text-left">
                <div className="flex items-center gap-1.5 text-[9.5px] font-mono uppercase tracking-[0.12em] text-emerald-300/95 font-semibold mb-0.5">
                  <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
                  <span className="truncate">{currentSector.dialogue.teamRole} · Zalisk</span>
                </div>
                <p className="text-xs font-medium text-white/95 leading-snug">
                  {currentSector.dialogue.teamResponse}
                </p>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="relative w-full h-[380px] sm:h-[470px] flex items-center justify-center">
          {isDesktop === false && (
            <ZaliskExoplanetCanvas
              scrollProgress={scrollProgress}
              activeSectorIndex={activeSector}
              hoveredSectorIndex={null}
              pointerRef={pointerRef}
              reducedMotion={prefersReducedMotion}
            />
          )}
        </div>

        {/* Bare Typographic Orbital Arc Strip (Zero rectangular card frames) */}
        <div
          className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2.5"
          role="tablist"
          aria-label="Choisir un secteur sur l'exoplanète"
        >
          {EXOPLANET_SECTORS.map((sec, idx) => {
            const isActive = activeSector === idx;
            return (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleSelectSector(idx)}
                className={`relative py-1 text-sm sm:text-[15px] tracking-[-0.02em] transition-all duration-200 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30 rounded-md ${
                  isActive
                    ? "font-bold text-[#0D1B3D] scale-[1.03]"
                    : "font-medium text-[#0D1B3D]/50 hover:text-[#0D1B3D]/80"
                }`}
              >
                <span>{sec.title}</span>
                <span
                  aria-hidden="true"
                  className="block mx-auto mt-1 h-[2px] rounded-full transition-all duration-300"
                  style={{
                    width: isActive ? "100%" : "0%",
                    opacity: isActive ? 1 : 0,
                    backgroundColor: sec.accentHex,
                  }}
                />
              </button>
            );
          })}
        </div>

        {/* Smooth Mobile Description Reveal */}
        <div className="min-h-[124px] text-center max-w-lg mx-auto px-2">
          <AnimatePresence mode="wait">
            <motion.div
              key={currentSector.id}
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0.16 }
                  : { type: "spring", bounce: 0, duration: 0.28 }
              }
              className="space-y-2"
            >
              <span className="block text-[11px] font-mono uppercase tracking-[0.15em] text-[#0D1B3D]/65 font-semibold">
                {currentSector.badge}
              </span>
              <p className="text-sm sm:text-[15px] text-[#0D1B3D]/82 leading-relaxed">
                {currentSector.desc}
              </p>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
};

export default AfricanSectorsSection;
