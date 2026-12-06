"use client";

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { EXOPLANET_SECTORS, PLANET_BASE_RADIUS } from "./exoplanetData";
import { buildExoplanetWorld } from "./buildExoplanetScene";
import { buildExplorerCharacter } from "./buildExplorerCharacter";

export interface ZaliskExoplanetCanvasProps {
  /** Continuous normalized scroll progress [0..1] across the section */
  scrollProgress: number;
  /** Currently active narrative sector driven by scroll [0..5] */
  activeSectorIndex: number;
  /** Currently hovered/focused orbital sector (null when following scroll naturally) */
  hoveredSectorIndex: number | null;
  /** Normalized pointer position [-1..1] for subtle spatial parallax */
  pointerRef: React.MutableRefObject<{ x: number; y: number }>;
  /** Reduced motion preference */
  reducedMotion: boolean;
}

/**
 * Computes a clean "Little Prince" crest-horizon quaternion bringing `localDir`
 * to the sunlit upper ridge (+60° elevation) of the sphere so the explorer is
 * seen in full upright profile/three-quarter view silhouetted against the sky.
 */
function computeFocusQuaternion(localDir: THREE.Vector3, outQuat: THREE.Quaternion) {
  const az = Math.atan2(localDir.x, localDir.z);
  const el = Math.asin(THREE.MathUtils.clamp(localDir.y, -1, 1));
  const rotY = -az;
  const rotX = el - 1.04; // Places explorer cleanly on the upper sunlit crest (~60°)
  outQuat.setFromEuler(new THREE.Euler(rotX, rotY, 0, "XYZ"));
}

export const ZaliskExoplanetCanvas: React.FC<ZaliskExoplanetCanvasProps> = ({
  scrollProgress,
  activeSectorIndex,
  hoveredSectorIndex,
  pointerRef,
  reducedMotion,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  // Latest reactive props mirrored to refs so the WebGL loop runs at 60fps without re-mounting
  const scrollProgressRef = useRef(scrollProgress);
  const activeSectorRef = useRef(activeSectorIndex);
  const hoveredSectorRef = useRef(hoveredSectorIndex);
  const reducedMotionRef = useRef(reducedMotion);

  scrollProgressRef.current = scrollProgress;
  activeSectorRef.current = activeSectorIndex;
  hoveredSectorRef.current = hoveredSectorIndex;
  reducedMotionRef.current = reducedMotion;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = container.clientWidth || 560;
    const height = container.clientHeight || 560;
    const isDesktop = typeof window !== "undefined" && window.innerWidth >= 768;
    const enableShadows = isDesktop && !reducedMotionRef.current;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isDesktop ? 2 : 1.5));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    if (enableShadows) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.outline = "none";

    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // 1. Scene & Camera (Calibrated so the miniature exoplanet dominates the full-bleed viewport)
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 100);

    const baseCamDistRef = { value: 13.0 };
    const lookTargetYRef = { value: 0.24 };
    const updateCameraFraming = (w: number, h: number) => {
      const aspect = Math.max(0.45, w / Math.max(1, h));
      camera.aspect = aspect;
      camera.updateProjectionMatrix();

      const fovRad = (camera.fov * Math.PI) / 180;
      const tanHalf = Math.tan(fovRad / 2);

      // Monumental planet framing (~60% viewport height + explorer rising clearly on the upper crest)
      const distVertical = PLANET_BASE_RADIUS / (0.59 * tanHalf);
      const distHorizontal = PLANET_BASE_RADIUS / (0.74 * tanHalf * aspect);
      baseCamDistRef.value = Math.max(distVertical, distHorizontal);
      // Frames the crest explorer cleanly right in the center opening between the two dialogue bubbles
      lookTargetYRef.value = aspect >= 1.15 ? 0.36 : 0.32;

      camera.position.set(0, 0.45, baseCamDistRef.value);
      camera.lookAt(0, lookTargetYRef.value, 0);
    };
    updateCameraFraming(width, height);

    // 2. Warm Studio Daylight Lighting (Pixar / Diorama clarity harmonized with Zalisk ivory)
    const hemiLight = new THREE.HemisphereLight(0xfffdf8, 0xbfd8c4, 1.35);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfffaf0, 1.55);
    sunLight.position.set(6.5, 8.5, 7.5);
    if (enableShadows) {
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.width = 1024;
      sunLight.shadow.mapSize.height = 1024;
      sunLight.shadow.camera.near = 2;
      sunLight.shadow.camera.far = 22;
      sunLight.shadow.camera.left = -4.2;
      sunLight.shadow.camera.right = 4.2;
      sunLight.shadow.camera.top = 4.2;
      sunLight.shadow.camera.bottom = -4.2;
      sunLight.shadow.bias = -0.0008;
    }
    scene.add(sunLight);

    // Subtle cool Zalisk rim light from bottom-left to sculpt the silhouette
    const rimLight = new THREE.DirectionalLight(0xd1fae5, 0.55);
    rimLight.position.set(-7, -3.5, -4);
    scene.add(rimLight);

    // 3. Build Miniature Exoplanet World + Articulated Explorer
    const world = buildExoplanetWorld({ enableShadows });
    const explorer = buildExplorerCharacter();

    // Master stage pivot handles smooth pointer parallax & tactile drag offset
    const stagePivot = new THREE.Group();
    stagePivot.add(world.planetGroup);
    stagePivot.add(world.cloudsGroup);
    world.planetGroup.add(explorer.root);
    scene.add(stagePivot);

    // Initial planet focus on Sector 0 (Commerce & Distribution)
    const initialQuat = new THREE.Quaternion();
    computeFocusQuaternion(world.sectorDirections[0], initialQuat);
    world.planetGroup.quaternion.copy(initialQuat);

    // 4. Direct Manipulation (Apple-style elastic drag with pointer capture)
    const dragState = {
      active: false,
      pointerId: -1,
      lastX: 0,
      lastY: 0,
      offsetX: 0,
      offsetY: 0,
    };

    const domEl = renderer.domElement;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      dragState.active = true;
      dragState.pointerId = e.pointerId;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;
      try {
        domEl.setPointerCapture(e.pointerId);
      } catch {}
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragState.active || e.pointerId !== dragState.pointerId) return;
      const dx = e.clientX - dragState.lastX;
      const dy = e.clientY - dragState.lastY;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;

      // Soft rubber-band clamp so user can inspect freely without losing narrative orientation
      dragState.offsetY = THREE.MathUtils.clamp(dragState.offsetY + dx * 0.0055, -0.75, 0.75);
      dragState.offsetX = THREE.MathUtils.clamp(dragState.offsetX + dy * 0.0045, -0.45, 0.45);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragState.active || e.pointerId !== dragState.pointerId) return;
      dragState.active = false;
      try {
        domEl.releasePointerCapture(e.pointerId);
      } catch {}
    };

    domEl.addEventListener("pointerdown", onPointerDown);
    domEl.addEventListener("pointermove", onPointerMove);
    domEl.addEventListener("pointerup", onPointerUp);
    domEl.addEventListener("pointercancel", onPointerUp);

    // 5. ResizeObserver (clean, zero distortion on viewport changes)
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = Math.max(200, Math.round(entry.contentRect.width));
      const nextH = Math.max(200, Math.round(entry.contentRect.height));
      renderer.setSize(nextW, nextH);
      updateCameraFraming(nextW, nextH);
    });
    resizeObserver.observe(container);

    // 6. IntersectionObserver (pause WebGL rendering completely when section is offscreen)
    let isInView = true;
    const visibilityObserver = new IntersectionObserver(
      (entries) => {
        isInView = entries[0]?.isIntersecting ?? true;
      },
      { rootMargin: "150px 0px 150px 0px" }
    );
    visibilityObserver.observe(container);

    // 7. Animation Loop (Zero-allocation per-frame math)
    const clock = new THREE.Clock();
    let rafId = 0;

    // Continuous explorer trail progress [0 .. 5/6] smoothly chases scrollProgress
    const maxTrailT = (EXOPLANET_SECTORS.length - 1) / EXOPLANET_SECTORS.length;
    let smoothedTrailT = scrollProgressRef.current * maxTrailT;
    let hoverZoomBlend = 0;

    const expPos = new THREE.Vector3();
    const expNormal = new THREE.Vector3();
    const expTangent = new THREE.Vector3();
    const expAlignQuat = new THREE.Quaternion();
    const basisRight = new THREE.Vector3();
    const basisMat = new THREE.Matrix4();
    const targetPlanetQuat = new THREE.Quaternion();
    const blendedFocusDir = new THREE.Vector3();
    const toLandmark = new THREE.Vector3();
    const tmpLocalForward = new THREE.Vector3();
    const tmpLocalRight = new THREE.Vector3();

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (!isInView) {
        clock.getDelta();
        return;
      }

      const delta = Math.min(clock.getDelta(), 0.05);
      const elapsed = clock.getElapsedTime();
      const reduced = reducedMotionRef.current;

      const hoveredIdx = hoveredSectorRef.current;
      const activeIdx = activeSectorRef.current;
      const focusedIdx = hoveredIdx !== null ? hoveredIdx : activeIdx;

      // A. Explorer continuous progression along winding planetary road driven by scroll
      const desiredTrailT = THREE.MathUtils.clamp(scrollProgressRef.current, 0, 1) * maxTrailT;
      const prevT = smoothedTrailT;
      const tLerp = reduced ? 1 : 1 - Math.exp(-delta * 6.0);
      smoothedTrailT += (desiredTrailT - smoothedTrailT) * tLerp;
      const travelDelta = smoothedTrailT - prevT;
      const walkSpeed = delta > 0.0001 ? Math.abs(travelDelta) / delta : 0;

      // Sample exact road position, surface normal, and forward trail tangent
      world.sampleTrail(smoothedTrailT, expPos, expNormal, expTangent);

      // Build orthonormal surface basis: +Y = surface normal, +Z = trail forward tangent
      basisRight.crossVectors(expNormal, expTangent).normalize();
      if (basisRight.lengthSq() < 0.0001) basisRight.set(1, 0, 0);
      basisMat.makeBasis(basisRight, expNormal, expTangent);
      expAlignQuat.setFromRotationMatrix(basisMat);

      explorer.root.position.copy(expPos);
      explorer.root.quaternion.copy(expAlignQuat);

      // Compute explorer facing yaw relative to trail forward:
      // - Walking forward -> natural profile slightly angled 3/4 toward the visitor so uniform & face read clearly
      // - Walking backwards when scrolling up -> turns smoothly to face left
      // - Hovering an orbital sector -> turns gaze curiously toward that zone landmark
      let facingYaw = -0.38; // Charming 3/4 profile facing slightly toward viewer when paused/walking right
      if (hoveredIdx !== null) {
        toLandmark.copy(world.sectorDirections[hoveredIdx]).sub(expNormal);
        // Project onto explorer's tangent plane
        toLandmark.addScaledVector(expNormal, -toLandmark.dot(expNormal));
        if (toLandmark.lengthSq() > 0.0004) {
          toLandmark.normalize();
          tmpLocalForward.copy(expTangent);
          tmpLocalRight.copy(basisRight);
          facingYaw = Math.atan2(toLandmark.dot(tmpLocalRight), toLandmark.dot(tmpLocalForward));
        }
      } else if (travelDelta < -0.0003) {
        facingYaw = Math.PI + 0.38;
      } else if (travelDelta > 0.0003) {
        facingYaw = -0.18;
      }

      // Update articulated explorer limbs, posture, and animated uniform transformation
      explorer.update({
        delta,
        elapsed,
        targetSectorIndex: focusedIdx,
        walkSpeed: Math.min(2.2, walkSpeed * 7.5),
        facingYaw,
        reducedMotion: reduced,
      });

      // B. Planet rotation choreography (harmonizes scroll + hover with zero conflict)
      if (hoveredIdx !== null) {
        blendedFocusDir.copy(world.sectorDirections[hoveredIdx]);
      } else {
        // Track explorer smoothly on the upper-front face of the planet
        blendedFocusDir.copy(expNormal);
      }
      computeFocusQuaternion(blendedFocusDir, targetPlanetQuat);

      // Subtle living micro-sway so the world feels buoyant and organic
      if (!reduced) {
        const microSway = new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            Math.sin(elapsed * 0.42) * 0.035,
            Math.cos(elapsed * 0.34) * 0.045,
            0,
            "XYZ"
          )
        );
        targetPlanetQuat.multiply(microSway);
      }

      const rotAlpha = reduced ? 1 : 1 - Math.exp(-delta * (hoveredIdx !== null ? 4.8 : 3.6));
      world.planetGroup.quaternion.slerp(targetPlanetQuat, rotAlpha);

      // C. Elastic return on manual drag + subtle Apple-style spatial pointer parallax
      if (!dragState.active) {
        const decay = Math.exp(-delta * 4.2);
        dragState.offsetX *= decay;
        dragState.offsetY *= decay;
      }

      const px = reduced ? 0 : pointerRef.current.x;
      const py = reduced ? 0 : pointerRef.current.y;
      const targetStageRotY = px * 0.2 + dragState.offsetY;
      const targetStageRotX = py * 0.13 + dragState.offsetX;
      const stageLerp = reduced ? 1 : 1 - Math.exp(-delta * 4.8);

      stagePivot.rotation.y += (targetStageRotY - stagePivot.rotation.y) * stageLerp;
      stagePivot.rotation.x += (targetStageRotX - stagePivot.rotation.x) * stageLerp;

      // Cinematic scroll-linked camera arc + subtle focal push-in when hovering an orbital title
      const desiredHoverZoom = hoveredIdx !== null ? 1 : 0;
      hoverZoomBlend += (desiredHoverZoom - hoverZoomBlend) * (reduced ? 1 : 1 - Math.exp(-delta * 4.5));
      const scrollWave = reduced ? 0 : Math.sin(scrollProgressRef.current * Math.PI * 3);
      const targetCamX = (reduced ? 0 : -px * 0.34) + scrollWave * 0.28;
      const targetCamZ = baseCamDistRef.value * (1 - hoverZoomBlend * 0.065) - Math.abs(scrollWave) * 0.22;
      const camLerp = reduced ? 1 : 1 - Math.exp(-delta * 4.5);

      camera.position.x += (targetCamX - camera.position.x) * camLerp;
      camera.position.z += (targetCamZ - camera.position.z) * camLerp;
      camera.position.y = 0.45 + (reduced ? 0 : -py * 0.16 + Math.sin(elapsed * 0.7) * 0.05);
      camera.lookAt(0, lookTargetYRef.value, 0);

      // D. Update living diorama props (wind turbines, clouds, cruising vehicles, zone beacons)
      world.update({
        delta,
        elapsed,
        focusedSectorIndex: focusedIdx,
        reducedMotion: reduced,
      });

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      visibilityObserver.disconnect();
      domEl.removeEventListener("pointerdown", onPointerDown);
      domEl.removeEventListener("pointermove", onPointerMove);
      domEl.removeEventListener("pointerup", onPointerUp);
      domEl.removeEventListener("pointercancel", onPointerUp);

      world.dispose();
      explorer.dispose();
      renderer.dispose();
      if (container.contains(domEl)) {
        container.removeChild(domEl);
      }
    };
  }, [pointerRef]);

  if (webglFailed) {
    return (
      <div className="w-full h-full flex items-center justify-center p-6">
        <div className="w-60 h-60 rounded-full bg-gradient-to-br from-[#88CC3E] via-[#4CB53B] to-[#15803D] shadow-[0_28px_60px_-20px_rgba(13,27,61,0.28)] border border-white/60 flex items-center justify-center text-center px-6">
          <span className="text-xs font-semibold text-white tracking-tight">
            {EXOPLANET_SECTORS[hoveredSectorIndex ?? activeSectorIndex]?.title}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full flex items-center justify-center select-none">
      {/* Soft architectural ground shadow anchoring the monumental floating planet */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-[12%] left-1/2 -translate-x-1/2 w-[44%] max-w-[480px] h-12 rounded-full bg-[#0D1B3D]/[0.085] blur-3xl"
      />

      <div
        ref={containerRef}
        style={{ touchAction: "pan-y" }}
        className="w-full h-full cursor-grab active:cursor-grabbing relative z-10"
        aria-label="Exoplanète miniature 3D interactive représentant les secteurs de Zalisk"
      />
    </div>
  );
};

export default ZaliskExoplanetCanvas;
