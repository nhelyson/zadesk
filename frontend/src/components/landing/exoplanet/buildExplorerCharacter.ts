import * as THREE from "three";
import { EXOPLANET_SECTORS, ExplorerOutfitKey } from "./exoplanetData";

export interface ExplorerController {
  root: THREE.Group;
  /**
   * Smoothly drives walking gait, posture, gaze yaw, and animated uniform transformation.
   */
  update: (params: {
    delta: number;
    elapsed: number;
    targetSectorIndex: number;
    walkSpeed: number;
    facingYaw: number;
    reducedMotion: boolean;
  }) => void;
  dispose: () => void;
}

/**
 * Builds an articulated stylized miniature explorer standing at y=0 (feet flush on surface).
 * Features smooth PBR color morphing + animated scale/rotation accessory transitions
 * + subtle transformation shimmer ring so outfit evolutions are clearly visible and fluid.
 */
export function buildExplorerCharacter(): ExplorerController {
  const root = new THREE.Group();
  root.name = "zalisk-explorer";

  // Inner pivot lets the character turn smoothly along the surface normal (local Y)
  const yawPivot = new THREE.Group();
  root.add(yawPivot);

  // Bounce / posture container
  const bodyRig = new THREE.Group();
  yawPivot.add(bodyRig);

  const initialOutfit = EXOPLANET_SECTORS[0].outfit;

  // Shared animated materials (lerped smoothly across sectors)
  const coatMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(initialOutfit.coatHex),
    roughness: 0.55,
    metalness: 0.06,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(initialOutfit.accentHex),
    roughness: 0.45,
    metalness: 0.08,
  });
  const pantsMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(initialOutfit.pantsHex),
    roughness: 0.65,
    metalness: 0.04,
  });
  const bootsMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(initialOutfit.bootsHex),
    roughness: 0.7,
    metalness: 0.08,
  });
  const hatMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(initialOutfit.hatHex),
    roughness: 0.5,
    metalness: 0.06,
  });
  const propMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(initialOutfit.propHex),
    roughness: 0.42,
    metalness: 0.12,
  });

  // Consistent identity materials (unchanged across all 6 stages)
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0x8d5524, // Warm rich skin tone
    roughness: 0.58,
    metalness: 0.02,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: 0x17171d,
    roughness: 0.8,
  });
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x0b1020 });
  const shirtMat = new THREE.MeshStandardMaterial({
    color: 0xfaf9f6,
    roughness: 0.6,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.25,
    metalness: 0.65,
  });

  // ---------------------------------------------------------------------------
  // LEGS (Articulated from hip at y = 0.20)
  // ---------------------------------------------------------------------------
  const makeLeg = (side: -1 | 1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.058, 0.2, 0);

    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.095, 6, 10), pantsMat);
    thigh.position.y = -0.075;
    thigh.castShadow = true;
    hip.add(thigh);

    const boot = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.052, 0.105), bootsMat);
    boot.position.set(0, -0.172, 0.018);
    boot.castShadow = true;
    hip.add(boot);

    return hip;
  };

  const leftLeg = makeLeg(-1);
  const rightLeg = makeLeg(1);
  bodyRig.add(leftLeg, rightLeg);

  // ---------------------------------------------------------------------------
  // TORSO & UNIFORM OVERLAYS
  // ---------------------------------------------------------------------------
  const torsoGroup = new THREE.Group();
  torsoGroup.position.set(0, 0.34, 0);
  bodyRig.add(torsoGroup);

  // Main jacket / coat torso
  const torsoMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.088, 0.105, 0.24, 14),
    coatMat
  );
  torsoMesh.castShadow = true;
  torsoGroup.add(torsoMesh);

  // Crisp inner shirt V-panel
  const shirtPanel = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.16, 0.025), shirtMat);
  shirtPanel.position.set(0, 0.02, 0.086);
  torsoGroup.add(shirtPanel);

  // Waist belt
  const beltMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.106, 0.108, 0.026, 14),
    bootsMat
  );
  beltMesh.position.y = -0.095;
  torsoGroup.add(beltMesh);

  // Explorer backpack (always worn, subtly tinted with accent)
  const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.175, 0.08), accentMat);
  backpack.position.set(0, 0.01, -0.11);
  backpack.castShadow = true;
  torsoGroup.add(backpack);

  const backpackFlap = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.045, 0.088), coatMat);
  backpackFlap.position.set(0, 0.08, -0.11);
  torsoGroup.add(backpackFlap);

  // --- Uniform-specific chest/shoulder attachments (animated scale 0 <-> 1) ---
  const uniformTorsoSlots: Record<ExplorerOutfitKey, THREE.Group> = {
    commerce: new THREE.Group(),
    sante: new THREE.Group(),
    education: new THREE.Group(),
    logistique: new THREE.Group(),
    services: new THREE.Group(),
    import: new THREE.Group(),
  };

  // 1. Commerce: crisp apron front + pocket
  {
    const apron = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.21, 0.022), accentMat);
    apron.position.set(0, -0.02, 0.096);
    const pocket = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.052, 0.018), coatMat);
    pocket.position.set(0, -0.06, 0.11);
    uniformTorsoSlots.commerce.add(apron, pocket);
  }

  // 2. Santé: curved teal stethoscope around neck + white coat lower skirt
  {
    const stethCurve = new THREE.TorusGeometry(0.078, 0.013, 8, 20, Math.PI * 1.15);
    const steth = new THREE.Mesh(stethCurve, accentMat);
    steth.position.set(0, 0.08, 0.055);
    steth.rotation.set(Math.PI * 0.48, 0, Math.PI * 0.92);
    const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.012, 12), metalMat);
    bell.position.set(0.045, 0.0, 0.104);
    bell.rotation.x = Math.PI / 2;
    const coatSkirt = new THREE.Mesh(
      new THREE.CylinderGeometry(0.108, 0.122, 0.11, 14, 1, true),
      coatMat
    );
    coatSkirt.position.y = -0.14;
    uniformTorsoSlots.sante.add(steth, bell, coatSkirt);
  }

  // 3. Éducation: warm ochre scholar scarf draped over shoulders
  {
    const scarfRing = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.022, 8, 18), accentMat);
    scarfRing.position.set(0, 0.105, 0.005);
    scarfRing.rotation.x = Math.PI / 2;
    const scarfTail = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.14, 0.022), accentMat);
    scarfTail.position.set(0.052, 0.02, 0.098);
    uniformTorsoSlots.education.add(scarfRing, scarfTail);
  }

  // 4. Logistique: reflective high-vis horizontal stripes + safety harness
  {
    const stripe1 = new THREE.Mesh(
      new THREE.CylinderGeometry(0.106, 0.108, 0.024, 14),
      shirtMat
    );
    stripe1.position.y = -0.02;
    const stripe2 = new THREE.Mesh(
      new THREE.CylinderGeometry(0.098, 0.101, 0.024, 14),
      shirtMat
    );
    stripe2.position.y = 0.045;
    uniformTorsoSlots.logistique.add(stripe1, stripe2);
  }

  // 5. Services & Conseils: emerald tie + tailored lapel accents
  {
    const tie = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.135, 0.018), accentMat);
    tie.position.set(0, 0.01, 0.098);
    const knot = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.03, 0.024), accentMat);
    knot.position.set(0, 0.08, 0.1);
    uniformTorsoSlots.services.add(tie, knot);
  }

  // 6. Import & Grossistes: gold maritime epaulettes on both shoulders
  {
    const epL = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.024, 0.052), accentMat);
    epL.position.set(-0.095, 0.115, 0);
    epL.rotation.z = 0.18;
    const epR = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.024, 0.052), accentMat);
    epR.position.set(0.095, 0.115, 0);
    epR.rotation.z = -0.18;
    uniformTorsoSlots.import.add(epL, epR);
  }

  Object.values(uniformTorsoSlots).forEach((grp, idx) => {
    grp.scale.setScalar(idx === 0 ? 1 : 0.001);
    grp.visible = idx === 0;
    torsoGroup.add(grp);
  });

  // ---------------------------------------------------------------------------
  // ARMS + HANDHELD PROP SLOT
  // ---------------------------------------------------------------------------
  const makeArm = (side: -1 | 1) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.122, 0.085, 0);

    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.11, 6, 10), coatMat);
    sleeve.position.y = -0.075;
    sleeve.castShadow = true;
    shoulder.add(sleeve);

    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 10), skinMat);
    hand.position.y = -0.155;
    shoulder.add(hand);

    return shoulder;
  };

  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);
  torsoGroup.add(leftArm, rightArm);

  // Handheld props attached to right hand (scale-morphed per sector)
  const propAnchor = new THREE.Group();
  propAnchor.position.set(0, -0.17, 0.05);
  rightArm.add(propAnchor);

  const propSlots: Record<ExplorerOutfitKey, THREE.Group> = {
    commerce: new THREE.Group(),
    sante: new THREE.Group(),
    education: new THREE.Group(),
    logistique: new THREE.Group(),
    services: new THREE.Group(),
    import: new THREE.Group(),
  };

  // Commerce: kraft delivery parcel box
  {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.082, 0.095), propMat);
    const tape = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.018, 0.028), shirtMat);
    tape.position.y = 0.035;
    propSlots.commerce.add(box, tape);
  }
  // Santé: sleek medical tablet
  {
    const tablet = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.12, 0.014), propMat);
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.098, 0.016), shirtMat);
    propSlots.sante.add(tablet, screen);
  }
  // Éducation: hardcover book
  {
    const book = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.115, 0.028), propMat);
    const pages = new THREE.Mesh(new THREE.BoxGeometry(0.084, 0.105, 0.022), shirtMat);
    pages.position.x = 0.008;
    propSlots.education.add(book, pages);
  }
  // Logistique: handheld parcel scanner
  {
    const scanner = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.092, 0.034), bootsMat);
    const beam = new THREE.Mesh(
      new THREE.BoxGeometry(0.034, 0.024, 0.014),
      new THREE.MeshBasicMaterial({ color: 0x22c55e })
    );
    beam.position.set(0, 0.03, 0.02);
    propSlots.logistique.add(scanner, beam);
  }
  // Services: executive briefcase
  {
    const caseMesh = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.11, 0.155), propMat);
    caseMesh.position.y = -0.04;
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.006, 6, 12, Math.PI), metalMat);
    handle.position.y = 0.018;
    handle.rotation.y = Math.PI / 2;
    propSlots.services.add(caseMesh, handle);
  }
  // Import: shipping manifest clipboard
  {
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.125, 0.012), propMat);
    const sheet = new THREE.Mesh(new THREE.BoxGeometry(0.076, 0.1, 0.014), shirtMat);
    const clip = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.018, 0.022), metalMat);
    clip.position.y = 0.055;
    propSlots.import.add(board, sheet, clip);
  }

  Object.values(propSlots).forEach((grp, idx) => {
    grp.scale.setScalar(idx === 0 ? 1 : 0.001);
    grp.visible = idx === 0;
    propAnchor.add(grp);
  });

  // ---------------------------------------------------------------------------
  // HEAD, FACE & HEADGEAR MORPH SLOTS
  // ---------------------------------------------------------------------------
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.215, 0);
  torsoGroup.add(headGroup);

  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.112, 18, 16), skinMat);
  headMesh.castShadow = true;
  headGroup.add(headMesh);

  // Consistent hair cap
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.116, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  hairCap.position.y = 0.008;
  hairCap.rotation.x = -0.18;
  headGroup.add(hairCap);

  // Expressive eyes
  const eyeGeo = new THREE.SphereGeometry(0.014, 8, 8);
  const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
  leftEye.position.set(-0.038, 0.008, 0.1);
  const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
  rightEye.position.set(0.038, 0.008, 0.1);
  headGroup.add(leftEye, rightEye);

  // Headgear per sector (animated pop-in / pop-out)
  const hatSlots: Record<ExplorerOutfitKey, THREE.Group> = {
    commerce: new THREE.Group(),
    sante: new THREE.Group(),
    education: new THREE.Group(),
    logistique: new THREE.Group(),
    services: new THREE.Group(),
    import: new THREE.Group(),
  };

  // Commerce: visor cap
  {
    const crown = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.48),
      hatMat
    );
    crown.position.y = 0.025;
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.016, 14, 1, false, -0.7, 1.4), hatMat);
    brim.position.set(0, 0.038, 0.068);
    hatSlots.commerce.add(crown, brim);
  }
  // Santé: crisp medical head mirror / headband
  {
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.012, 8, 20), hatMat);
    band.rotation.x = Math.PI / 2;
    band.position.y = 0.05;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 14), metalMat);
    disc.rotation.x = Math.PI / 2;
    disc.position.set(0, 0.055, 0.122);
    hatSlots.sante.add(band, disc);
  }
  // Éducation: scholar mortarboard with gold tassel
  {
    const capBase = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.108, 0.045, 14), hatMat);
    capBase.position.y = 0.095;
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.016, 0.24), hatMat);
    board.position.y = 0.122;
    board.rotation.y = Math.PI / 4;
    const tassel = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.014, 0.075, 8), accentMat);
    tassel.position.set(0.115, 0.088, 0.04);
    hatSlots.education.add(capBase, board, tassel);
  }
  // Logistique: safety helmet
  {
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(0.128, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.54),
      hatMat
    );
    dome.position.y = 0.032;
    const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.038, 0.24), hatMat);
    ridge.position.y = 0.148;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.138, 0.145, 0.016, 18), hatMat);
    rim.position.y = 0.035;
    hatSlots.logistique.add(dome, ridge, rim);
  }
  // Services: sleek glasses (no heavy hat — crisp executive silhouette)
  {
    const frameL = new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.005, 6, 14), bootsMat);
    frameL.position.set(-0.038, 0.008, 0.112);
    const frameR = new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.005, 6, 14), bootsMat);
    frameR.position.set(0.038, 0.008, 0.112);
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.006, 0.006), bootsMat);
    bridge.position.set(0, 0.012, 0.112);
    hatSlots.services.add(frameL, frameR, bridge);
  }
  // Import: peaked maritime captain cap
  {
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.105, 0.068, 16), hatMat);
    top.position.y = 0.105;
    const navyBand = new THREE.Mesh(new THREE.CylinderGeometry(0.108, 0.11, 0.03, 16), pantsMat);
    navyBand.position.y = 0.072;
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.014, 0.085), bootsMat);
    visor.position.set(0, 0.056, 0.102);
    visor.rotation.x = 0.18;
    hatSlots.import.add(top, navyBand, visor);
  }

  Object.values(hatSlots).forEach((grp, idx) => {
    grp.scale.setScalar(idx === 0 ? 1 : 0.001);
    grp.visible = idx === 0;
    headGroup.add(grp);
  });

  // ---------------------------------------------------------------------------
  // SUBTLE GROUND TRANSFORMATION SHIMMER RING (pulses smoothly on outfit change)
  // ---------------------------------------------------------------------------
  const ringMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(initialOutfit.ringHex),
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const morphRing = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.27, 32), ringMat);
  morphRing.rotation.x = -Math.PI / 2;
  morphRing.position.y = 0.025;
  root.add(morphRing);

  // Subtle ground contact shadow disc so the explorer always feels grounded
  const contactShadowMat = new THREE.MeshBasicMaterial({
    color: 0x0d1b3d,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  const contactShadow = new THREE.Mesh(new THREE.CircleGeometry(0.17, 20), contactShadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.012;
  root.add(contactShadow);

  // Heroic diorama scale so explorer gait, postures & outfit transitions read clearly at a glance
  root.scale.setScalar(1.12);

  // ---------------------------------------------------------------------------
  // INTERNAL ANIMATION STATE
  // ---------------------------------------------------------------------------
  let currentSectorIdx = 0;
  let morphPulse = 0; // 1 -> 0 ring expansion when uniform changes
  let stridePhase = 0;
  let smoothedYaw = 0;

  // Per-sector weight (0..1) for smooth animated cross-morph of hats, chest gear & props
  const slotWeights: Record<ExplorerOutfitKey, number> = {
    commerce: 1,
    sante: 0,
    education: 0,
    logistique: 0,
    services: 0,
    import: 0,
  };

  // Pre-allocated target colors to avoid GC allocations in animation loop
  const targetCoat = new THREE.Color();
  const targetAccent = new THREE.Color();
  const targetPants = new THREE.Color();
  const targetBoots = new THREE.Color();
  const targetHat = new THREE.Color();
  const targetProp = new THREE.Color();
  const targetRing = new THREE.Color();

  const update: ExplorerController["update"] = ({
    delta,
    elapsed,
    targetSectorIndex,
    walkSpeed,
    facingYaw,
    reducedMotion,
  }) => {
    const clampedIdx = Math.max(0, Math.min(EXOPLANET_SECTORS.length - 1, targetSectorIndex));
    const outfit = EXOPLANET_SECTORS[clampedIdx].outfit;

    if (clampedIdx !== currentSectorIdx) {
      currentSectorIdx = clampedIdx;
      morphPulse = 1;
    }

    const dt = Math.min(delta, 0.05);
    const colorLerp = reducedMotion ? 1 : 1 - Math.exp(-dt * 6.5);

    // 1. Smoothly interpolate outfit PBR material colors
    targetCoat.setHex(outfit.coatHex);
    targetAccent.setHex(outfit.accentHex);
    targetPants.setHex(outfit.pantsHex);
    targetBoots.setHex(outfit.bootsHex);
    targetHat.setHex(outfit.hatHex);
    targetProp.setHex(outfit.propHex);
    targetRing.setHex(outfit.ringHex);

    coatMat.color.lerp(targetCoat, colorLerp);
    accentMat.color.lerp(targetAccent, colorLerp);
    pantsMat.color.lerp(targetPants, colorLerp);
    bootsMat.color.lerp(targetBoots, colorLerp);
    hatMat.color.lerp(targetHat, colorLerp);
    propMat.color.lerp(targetProp, colorLerp);
    ringMat.color.lerp(targetRing, colorLerp);

    // 2. Smoothly scale-morph uniform slots (accessories, hats & handheld props)
    const slotLerp = reducedMotion ? 1 : 1 - Math.exp(-dt * 9.0);
    (Object.keys(slotWeights) as ExplorerOutfitKey[]).forEach((key) => {
      const targetW = key === outfit.key ? 1 : 0;
      slotWeights[key] += (targetW - slotWeights[key]) * slotLerp;
      const w = slotWeights[key];

      const isVisible = w > 0.015;
      // Subtle spring-like lift on entry without aggressive bounce
      const easedScale = isVisible ? Math.max(0.001, w) : 0.001;

      const torsoSlot = uniformTorsoSlots[key];
      torsoSlot.visible = isVisible;
      torsoSlot.scale.setScalar(easedScale);

      const hatSlot = hatSlots[key];
      hatSlot.visible = isVisible;
      hatSlot.scale.setScalar(easedScale);
      hatSlot.position.y = (1 - w) * 0.08;
      hatSlot.rotation.y = (1 - w) * 0.65;

      const propSlot = propSlots[key];
      propSlot.visible = isVisible;
      propSlot.scale.setScalar(easedScale);
      propSlot.rotation.z = (1 - w) * -0.5;
    });

    // 3. Transformation ring feedback when crossing into a new sector uniform
    if (morphPulse > 0.005) {
      morphPulse = reducedMotion ? 0 : Math.max(0, morphPulse - dt * 1.45);
      const progress = 1 - morphPulse;
      const ringScale = 0.75 + progress * 1.65;
      morphRing.scale.setScalar(ringScale);
      morphRing.position.y = 0.025 + progress * 0.24;
      ringMat.opacity = Math.sin(progress * Math.PI) * 0.55;
      morphRing.visible = true;
    } else {
      morphRing.visible = false;
      ringMat.opacity = 0;
    }

    // 4. Shortest-angle smooth yaw orientation
    let diff = facingYaw - smoothedYaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    smoothedYaw += diff * (reducedMotion ? 1 : 1 - Math.exp(-dt * 8));
    yawPivot.rotation.y = smoothedYaw;

    // 5. Walking cycle + expressive sector postures
    const activity = Math.min(1, walkSpeed * 1.35);
    if (!reducedMotion) {
      stridePhase += dt * (2.6 + activity * 9.5);
    }

    const walkSwing = reducedMotion ? 0 : Math.sin(stridePhase) * 0.55 * Math.max(0.18, activity);
    const bounce = reducedMotion ? 0 : Math.abs(Math.sin(stridePhase)) * 0.028 * Math.max(0.15, activity);

    leftLeg.rotation.x = walkSwing;
    rightLeg.rotation.x = -walkSwing;

    // Distinct right-arm posture depending on current sector + walking state
    const idleFactor = 1 - activity;
    const inspectPose =
      clampedIdx === 0
        ? -0.55 // Presenting / holding parcel
        : clampedIdx === 1
        ? -0.78 // Consulting medical tablet
        : clampedIdx === 2
        ? -0.68 // Reading open book
        : clampedIdx === 3
        ? -0.92 // Scanning freight parcel
        : clampedIdx === 4
        ? -0.22 // Carrying executive briefcase
        : -0.72; // Checking maritime manifest

    const gentleWave = reducedMotion ? 0 : Math.sin(elapsed * 2.2) * 0.07 * idleFactor;
    leftArm.rotation.x = -walkSwing * 0.85 + gentleWave;
    rightArm.rotation.x = THREE.MathUtils.lerp(inspectPose + gentleWave, walkSwing * 0.8, activity * 0.65);
    rightArm.rotation.z = -0.1 - idleFactor * 0.12;

    // Subtle body bounce, curious forward lean & head scan
    bodyRig.position.y = bounce;
    torsoGroup.rotation.x = 0.05 + activity * 0.09;
    torsoGroup.rotation.y = reducedMotion ? 0 : Math.sin(stridePhase) * 0.08 * activity;
    headGroup.rotation.y = reducedMotion ? 0 : Math.sin(elapsed * 1.15) * 0.24 * idleFactor;
    headGroup.rotation.x = reducedMotion ? 0 : Math.sin(elapsed * 0.85) * 0.06;
  };

  const dispose = () => {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
  };

  return { root, update, dispose };
}
