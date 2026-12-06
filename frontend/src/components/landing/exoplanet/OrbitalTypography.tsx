"use client";

import React, { useEffect, useRef } from "react";
import { ExoplanetSector } from "./exoplanetData";

export interface OrbitalTypographyProps {
  sectors: ExoplanetSector[];
  activeSectorIndex: number;
  hoveredSectorIndex: number | null;
  scrollProgress: number;
  pointerRef: React.MutableRefObject<{ x: number; y: number }>;
  reducedMotion: boolean;
  onHoverSector: (index: number | null) => void;
  onSelectSector: (index: number) => void;
}

/**
 * Living Orbital Typography floating freely around the 3D miniature exoplanet.
 * Zero rectangular cards, zero borders, zero numbered blocks — pure sculptural
 * typography drifting gently along a calibrated 3D-projected ellipse.
 *
 * - Smoothly rotates orbital phase as the user scrolls so the active chapter
 *   glides into natural prominence.
 * - Hovering any title pauses its drift, draws it gently closer toward the
 *   planet rim, elevates its visual authority, and softens siblings for clarity.
 * - Direct DOM transform updates via requestAnimationFrame (zero React re-renders per frame).
 */
export const OrbitalTypography: React.FC<OrbitalTypographyProps> = ({
  sectors,
  activeSectorIndex,
  hoveredSectorIndex,
  scrollProgress,
  pointerRef,
  reducedMotion,
  onHoverSector,
  onSelectSector,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const activeRef = useRef(activeSectorIndex);
  const hoveredRef = useRef(hoveredSectorIndex);
  const scrollRef = useRef(scrollProgress);
  const reducedRef = useRef(reducedMotion);

  activeRef.current = activeSectorIndex;
  hoveredRef.current = hoveredSectorIndex;
  scrollRef.current = scrollProgress;
  reducedRef.current = reducedMotion;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const count = sectors.length;
    let rafId = 0;
    let lastTs = performance.now();
    let driftAngle = 0;
    let smoothedScrollAngle = 0;

    // Per-item hover pull [0..1] for silky interruptible approach toward planet rim
    const hoverPulls = new Float32Array(count);

    // Pause loop when stage is offscreen
    let isInView = true;
    const io = new IntersectionObserver(
      (entries) => {
        isInView = entries[0]?.isIntersecting ?? true;
      },
      { rootMargin: "120px 0px 120px 0px" }
    );
    io.observe(stage);

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (!isInView) {
        lastTs = now;
        return;
      }

      const dt = Math.min((now - lastTs) / 1000, 0.05);
      lastTs = now;

      const reduced = reducedRef.current;
      const hovered = hoveredRef.current;
      const active = activeRef.current;
      const focused = hovered !== null ? hovered : active;

      const rect = stage.getBoundingClientRect();
      const width = rect.width || 1280;
      const height = rect.height || 820;

      // Expansive elliptical orbit wrapping cleanly around the planet & crest-walking explorer
      const rx = Math.min(width * 0.405, Math.max(430, height * 0.56));
      const ry = Math.min(height * 0.34, 275);
      const centerShiftY = height * 0.03;

      // Slow meditative celestial drift — slows gently when user inspects a title
      if (!reduced) {
        const driftRate = hovered !== null ? 0.008 : 0.042;
        driftAngle += dt * driftRate;
      }

      // Scroll smoothly advances orbital phase so the current chapter glides forward
      const targetScrollAngle = -(scrollRef.current * Math.PI * 1.15);
      smoothedScrollAngle += (targetScrollAngle - smoothedScrollAngle) * (reduced ? 1 : 1 - Math.exp(-dt * 5.5));

      const tSec = now * 0.001;

      for (let i = 0; i < count; i++) {
        const el = itemRefs.current[i];
        if (!el) continue;

        const isHovered = hovered === i;
        const isFocused = focused === i;

        // Smoothly animate radial pull toward the planet rim on hover
        const targetPull = isHovered ? 1 : 0;
        const pullLerp = reduced ? 1 : 1 - Math.exp(-dt * 9.5);
        hoverPulls[i] += (targetPull - hoverPulls[i]) * pullLerp;
        const pull = hoverPulls[i];

        // Even 60° spacing around the ellipse, starting gracefully upper-left
        const baseTheta = (i / count) * Math.PI * 2 - Math.PI * 0.82;
        const theta = reduced ? baseTheta : baseTheta + driftAngle + smoothedScrollAngle;

        // Draw closer to the planet smoothly when hovered (~14% radial pull inward)
        // + subtle stereoscopic mouse parallax depth so titles float in the same 3D space as the planet
        const depth = Math.sin(theta + 0.5) * 0.5 + 0.5; // 0..1
        const radiusScale = 1 - pull * 0.14;
        const parallaxFactor = reduced ? 0 : (0.55 + depth * 0.95) * (1 - pull * 0.6);
        let x = Math.cos(theta) * rx * radiusScale + pointerRef.current.x * 16 * parallaxFactor;
        let y = Math.sin(theta) * ry * radiusScale + centerShiftY + pointerRef.current.y * 10 * parallaxFactor;

        // Delicate continuous organic float (kept ultra-calm for effortless legibility)
        if (!reduced) {
          const calm = 1 - pull * 0.65;
          x += Math.sin(tSec * 0.65 + i * 1.7) * 5.5 * calm;
          y += Math.cos(tSec * 0.85 + i * 1.3) * 6.5 * calm;
        }

        // Subtle spatial depth from vertical/horizontal orbital position
        const baseScale = isFocused ? 1.07 : 0.88 + depth * 0.08;
        const scale = baseScale + pull * 0.05;

        // Gentle 3D orbital perspective tilt — never extreme, always crisp & readable
        const tiltY = reduced ? 0 : -Math.cos(theta) * (7.5 * (1 - pull * 0.75));
        const tiltX = reduced ? 0 : Math.sin(theta) * (4.5 * (1 - pull * 0.75));
        const rollZ = reduced ? 0 : Math.sin(tSec * 0.45 + i * 2.1) * 1.4 * (1 - pull);

        // Clean opacity hierarchy: hovered title commands full focus, siblings recede calmly
        const opacity =
          hovered !== null
            ? isHovered
              ? 1
              : 0.24 + depth * 0.1
            : isFocused
            ? 1
            : 0.54 + depth * 0.22;

        el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) perspective(900px) rotateY(${tiltY.toFixed(
          2
        )}deg) rotateX(${tiltX.toFixed(2)}deg) rotateZ(${rollZ.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
        el.style.opacity = opacity.toFixed(3);
        el.style.zIndex = isHovered ? "35" : isFocused ? "28" : String(Math.round(12 + depth * 10));
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      io.disconnect();
    };
  }, [sectors.length, pointerRef]);

  const focusedIdx = hoveredSectorIndex !== null ? hoveredSectorIndex : activeSectorIndex;

  return (
    <div
      ref={stageRef}
      className="pointer-events-none absolute inset-0 hidden lg:flex items-center justify-center z-20"
      aria-label="Catégories de secteurs en orbite autour de l'exoplanète"
    >
      {sectors.map((sector, idx) => {
        const isFocused = focusedIdx === idx;
        const isHovered = hoveredSectorIndex === idx;

        return (
          <button
            key={sector.id}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            aria-pressed={isFocused}
            onMouseEnter={() => onHoverSector(idx)}
            onMouseLeave={() => onHoverSector(null)}
            onFocus={() => onHoverSector(idx)}
            onBlur={() => onHoverSector(null)}
            onClick={() => onSelectSector(idx)}
            className="pointer-events-auto absolute left-1/2 top-1/2 -ml-[144px] -mt-[28px] w-[288px] text-center group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/35 rounded-2xl py-2 px-3 transition-colors duration-200 will-change-transform"
          >
            {/* Bare living typography — zero card box, zero border, zero number */}
            <span
              className={`block font-sans tracking-[-0.028em] leading-[1.12] transition-colors duration-200 select-none ${
                isFocused
                  ? "text-[21px] xl:text-[24px] font-bold text-[#0D1B3D]"
                  : "text-[16px] xl:text-[18px] font-semibold text-[#0D1B3D]/72 group-hover:text-[#0D1B3D]"
              }`}
              style={{
                textShadow: isFocused
                  ? "0 2px 22px rgba(244, 243, 238, 0.98), 0 0 12px rgba(244, 243, 238, 0.96)"
                  : "0 1px 14px rgba(244, 243, 238, 0.92)",
              }}
            >
              {sector.title}
            </span>

            {/* Whisper-thin accent underline that glides open when active or hovered */}
            <span
              aria-hidden="true"
              className="block mx-auto mt-1.5 h-[2px] rounded-full transition-all duration-300 ease-out"
              style={{
                width: isHovered ? "48px" : isFocused ? "30px" : "0px",
                opacity: isFocused ? 1 : 0,
                backgroundColor: sector.accentHex,
              }}
            />

            {/* Direct inline editorial description reveal right under the hovered orbital title (zero box) */}
            <span
              className={`block overflow-hidden transition-all duration-300 ease-out ${
                isHovered ? "max-h-36 opacity-100 mt-2.5" : "max-h-0 opacity-0 mt-0"
              }`}
              style={{
                textShadow: "0 1px 16px rgba(244, 243, 238, 0.98), 0 0 8px rgba(244, 243, 238, 0.96)",
              }}
            >
              <span className="block text-[10px] font-mono uppercase tracking-[0.15em] font-semibold text-[#0D1B3D]/65 mb-1">
                {sector.badge}
              </span>
              <span className="block text-[13px] leading-snug font-medium text-[#0D1B3D]/88">
                {sector.desc}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
};

export default OrbitalTypography;
