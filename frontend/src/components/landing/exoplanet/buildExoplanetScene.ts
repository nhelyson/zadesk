import * as THREE from "three";
import {
  EXOPLANET_SECTORS,
  PLANET_BASE_RADIUS,
  getTerrainRadius,
  latLngToUnitVector,
  sampleTerrainElevation,
} from "./exoplanetData";

export interface ExoplanetWorld {
  planetGroup: THREE.Group;
  cloudsGroup: THREE.Group;
  /** Sample surface point (in planetGroup local space) along the continuous exploration trail t in [0, 1] */
  sampleTrail: (t: number, outPos: THREE.Vector3, outNormal: THREE.Vector3, outTangent: THREE.Vector3) => void;
  /** Unit direction vector of each sector landmark (in planetGroup local space) */
  sectorDirections: THREE.Vector3[];
  /** Per-frame update for wind turbines, clouds, ambient vehicles, and active zone highlights */
  update: (params: {
    delta: number;
    elapsed: number;
    focusedSectorIndex: number;
    reducedMotion: boolean;
  }) => void;
  dispose: () => void;
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Helper: position and align any 3D object flush onto the sculpted planet surface.
 */
function placeOnSurface(
  obj: THREE.Object3D,
  dir: THREE.Vector3,
  altitudeOffset = 0,
  spinYaw = 0
) {
  const n = dir.clone().normalize();
  const r = getTerrainRadius(n.x, n.y, n.z) + altitudeOffset;
  obj.position.copy(n).multiplyScalar(r);
  const alignQuat = new THREE.Quaternion().setFromUnitVectors(UP, n);
  if (spinYaw !== 0) {
    const yawQuat = new THREE.Quaternion().setFromAxisAngle(UP, spinYaw);
    alignQuat.multiply(yawQuat);
  }
  obj.quaternion.copy(alignQuat);
}

/**
 * Compute shortest angular distance on unit sphere between two unit vectors.
 */
function angularDist(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1));
}

export function buildExoplanetWorld(options: { enableShadows: boolean }): ExoplanetWorld {
  const { enableShadows } = options;
  const planetGroup = new THREE.Group();
  planetGroup.name = "zalisk-exoplanet";

  const cloudsGroup = new THREE.Group();
  cloudsGroup.name = "zalisk-exoplanet-clouds";

  const sectorDirections = EXOPLANET_SECTORS.map((s) => {
    const [x, y, z] = latLngToUnitVector(s.lat, s.lng);
    return new THREE.Vector3(x, y, z).normalize();
  });

  // ---------------------------------------------------------------------------
  // 1. CONTINUOUS WINDING EXPLORATION TRAIL (Closed Catmull-Rom on the sphere)
  // ---------------------------------------------------------------------------
  const trailControlPoints: THREE.Vector3[] = [];
  for (let i = 0; i < sectorDirections.length; i++) {
    const curr = sectorDirections[i];
    const next = sectorDirections[(i + 1) % sectorDirections.length];

    // Sector stop point directly on trail
    const rCurr = getTerrainRadius(curr.x, curr.y, curr.z) + 0.014;
    trailControlPoints.push(curr.clone().multiplyScalar(rCurr));

    // Organic curved waypoint between two sectors so the road meanders like Reference 2
    const mid = curr.clone().add(next).normalize();
    const perp = new THREE.Vector3().crossVectors(curr, next).normalize();
    const swaySign = i % 2 === 0 ? 1 : -1;
    mid.addScaledVector(perp, 0.14 * swaySign).normalize();
    const rMid = getTerrainRadius(mid.x, mid.y, mid.z) + 0.014;
    trailControlPoints.push(mid.clone().multiplyScalar(rMid));
  }

  const trailCurve = new THREE.CatmullRomCurve3(trailControlPoints, true, "centripetal", 0.5);

  // Sample dense points along trail for road avoidance during tree/flower scattering
  const roadSamples: THREE.Vector3[] = [];
  const ROAD_SAMPLE_COUNT = 160;
  for (let i = 0; i < ROAD_SAMPLE_COUNT; i++) {
    roadSamples.push(trailCurve.getPointAt(i / ROAD_SAMPLE_COUNT).normalize());
  }

  // Build sculpted sandstone road ribbon hugging the terrain surface
  const roadPoints: THREE.Vector3[] = [];
  const ROAD_SEGMENTS = 220;
  for (let i = 0; i < ROAD_SEGMENTS; i++) {
    const dir = trailCurve.getPointAt(i / ROAD_SEGMENTS).normalize();
    const r = getTerrainRadius(dir.x, dir.y, dir.z) + 0.008;
    roadPoints.push(dir.multiplyScalar(r));
  }
  const roadCurveExact = new THREE.CatmullRomCurve3(roadPoints, true);
  const roadGeo = new THREE.TubeGeometry(roadCurveExact, 240, 0.058, 7, true);
  const roadMat = new THREE.MeshStandardMaterial({
    color: 0xefece4, // Architectural warm stone pathway matching Zalisk ivory
    roughness: 0.9,
    metalness: 0.02,
  });
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = enableShadows;
  // Slightly flatten road along normal visually by embedding inner half inside terrain
  planetGroup.add(roadMesh);

  // ---------------------------------------------------------------------------
  // 2. SCULPTED RELIEF TERRAIN SPHERE WITH LUSH BIOME VERTEX COLORS
  // ---------------------------------------------------------------------------
  const terrainGeo = new THREE.IcosahedronGeometry(PLANET_BASE_RADIUS, 36);
  const posAttr = terrainGeo.attributes.position;
  const vertexCount = posAttr.count;
  const colors = new Float32Array(vertexCount * 3);

  const vTmp = new THREE.Vector3();
  const cTmp = new THREE.Color();

  // Refined Zalisk architectural diorama palette (botanical sage/emerald, warm stone, teal cove)
  const meadowBright = new THREE.Color(0x72b982);
  const meadowMid = new THREE.Color(0x3a9462);
  const meadowDeep = new THREE.Color(0x1f6b47);
  const sandWarm = new THREE.Color(0xeae4d7);
  const coveWater = new THREE.Color(0x14b8a6);
  const portDir = sectorDirections[5]; // Import & Grossistes coastal lagoon

  for (let i = 0; i < vertexCount; i++) {
    vTmp.fromBufferAttribute(posAttr, i).normalize();
    const elev = sampleTerrainElevation(vTmp.x, vTmp.y, vTmp.z);
    let r = PLANET_BASE_RADIUS + elev;

    // Carve a charming shallow turquoise coastal cove beside the Maritime Port zone
    const distPort = angularDist(vTmp, portDir);
    let isCove = false;
    if (distPort < 0.42 && vTmp.y < portDir.y - 0.04) {
      const coveFactor = 1 - THREE.MathUtils.smoothstep(distPort, 0.14, 0.42);
      if (coveFactor > 0.25) {
        r -= coveFactor * 0.055;
        isCove = true;
      }
    }

    posAttr.setXYZ(i, vTmp.x * r, vTmp.y * r, vTmp.z * r);

    // Compute lush vertex color based on elevation & subtle warm sunlight variation
    const hNorm = THREE.MathUtils.clamp((elev + 0.1) / 0.2, 0, 1);
    if (isCove) {
      cTmp.copy(coveWater).lerp(meadowMid, 0.15);
    } else {
      cTmp.copy(meadowDeep).lerp(meadowMid, THREE.MathUtils.smoothstep(hNorm, 0.15, 0.65));
      cTmp.lerp(meadowBright, THREE.MathUtils.smoothstep(hNorm, 0.55, 0.98) * 0.85);
      // Warm sunlit limestone accent on gentle ridges
      if (hNorm > 0.86) {
        cTmp.lerp(sandWarm, (hNorm - 0.86) * 1.4);
      }
    }

    colors[i * 3] = cTmp.r;
    colors[i * 3 + 1] = cTmp.g;
    colors[i * 3 + 2] = cTmp.b;
  }

  terrainGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.02,
    flatShading: false,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = enableShadows;
  planetGroup.add(terrainMesh);

  // Subtle shimmering turquoise water lens nestled inside the Import cove
  const waterGeo = new THREE.SphereGeometry(PLANET_BASE_RADIUS - 0.018, 28, 28);
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    emissive: 0x0d9488,
    emissiveIntensity: 0.18,
    roughness: 0.22,
    metalness: 0.15,
  });
  const waterCore = new THREE.Mesh(waterGeo, waterMat);
  planetGroup.add(waterCore);

  // Delicate photographic Fresnel atmospheric rim hugging the planet silhouette
  // Separates the sculpted miniature world cleanly from the warm Zalisk ivory backdrop
  const atmosphereGeo = new THREE.SphereGeometry(PLANET_BASE_RADIUS * 1.075, 40, 40);
  const atmosphereMat = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vNormal;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vNormal;
      void main() {
        float rim = pow(clamp(0.74 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 2.8);
        vec3 col = mix(vec3(0.84, 0.94, 0.90), vec3(0.13, 0.77, 0.45), rim * 0.65);
        gl_FragColor = vec4(col, rim * 0.28);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
  });
  const atmosphereHalo = new THREE.Mesh(atmosphereGeo, atmosphereMat);
  planetGroup.add(atmosphereHalo);

  // ---------------------------------------------------------------------------
  // 3. SIX MINIATURE BUILT BIOME LANDMARKS (Adapted to Zalisk Identity)
  // ---------------------------------------------------------------------------
  const landmarksGroup = new THREE.Group();
  planetGroup.add(landmarksGroup);

  const matWhite = new THREE.MeshStandardMaterial({ color: 0xfaf9f6, roughness: 0.55 });
  const matCream = new THREE.MeshStandardMaterial({ color: 0xf1ece1, roughness: 0.62 });
  const matNavy = new THREE.MeshStandardMaterial({ color: 0x0d1b3d, roughness: 0.45, metalness: 0.12 });
  const matNavySoft = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.5 });
  const matEmerald = new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.5 });
  const matTeal = new THREE.MeshStandardMaterial({ color: 0x0d9488, roughness: 0.45 });
  const matAmber = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 });
  const matTerracotta = new THREE.MeshStandardMaterial({ color: 0xc2410c, roughness: 0.65 });
  const matGlass = new THREE.MeshStandardMaterial({
    color: 0xbae6fd,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.15,
    roughness: 0.18,
    metalness: 0.4,
  });
  const matSlate = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.65 });
  const matWood = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.8 });

  // Offset helper: place landmark slightly beside the road so the explorer walks right past it
  const offsetDirection = (base: THREE.Vector3, latDelta: number, lngDelta: number) => {
    const right = new THREE.Vector3().crossVectors(UP, base);
    if (right.lengthSq() < 0.001) right.set(1, 0, 0);
    right.normalize();
    const north = new THREE.Vector3().crossVectors(base, right).normalize();
    return base
      .clone()
      .addScaledVector(north, latDelta)
      .addScaledVector(right, lngDelta)
      .normalize();
  };

  // --- ZONE 0: Commerce & Distribution (Boutiques, awnings & mini market stalls) ---
  {
    const dir = offsetDirection(sectorDirections[0], 0.12, 0.14);
    const zone = new THREE.Group();

    const shop1 = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.2), matCream);
    shop1.position.set(0, 0.11, 0);
    shop1.castShadow = enableShadows;
    const roof1 = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.04, 0.22), matEmerald);
    roof1.position.set(0, 0.23, 0);
    const awning1 = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.025, 0.08), matAmber);
    awning1.position.set(0, 0.13, 0.12);
    awning1.rotation.x = 0.35;
    const win1 = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.08, 0.02), matGlass);
    win1.position.set(0, 0.07, 0.1);

    const shop2 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.17, 0.17), matWhite);
    shop2.position.set(0.22, 0.085, 0.03);
    shop2.castShadow = enableShadows;
    const roof2 = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.035, 0.19), matTerracotta);
    roof2.position.set(0.22, 0.18, 0.03);

    // Market stall canopy
    const stallBase = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.06, 0.09), matWood);
    stallBase.position.set(-0.2, 0.03, 0.08);
    const stallTop = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.02, 0.11), matEmerald);
    stallTop.position.set(-0.2, 0.11, 0.08);
    stallTop.rotation.x = 0.12;

    zone.add(shop1, roof1, awning1, win1, shop2, roof2, stallBase, stallTop);
    placeOnSurface(zone, dir, -0.012, 0.4);
    landmarksGroup.add(zone);
  }

  // --- ZONE 1: Santé & Cliniques (Crisp white medical center + emerald cross) ---
  {
    const dir = offsetDirection(sectorDirections[1], -0.11, 0.14);
    const zone = new THREE.Group();

    const mainWing = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.22, 0.22), matWhite);
    mainWing.position.set(0, 0.11, 0);
    mainWing.castShadow = enableShadows;
    const roofTrim = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.24), matTeal);
    roofTrim.position.set(0, 0.23, 0);
    const glassStrip = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.055, 0.23), matGlass);
    glassStrip.position.set(0, 0.13, 0);

    // Roof helipad / emblem plinth with emerald cross
    const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.028, 0.12), matEmerald);
    crossV.position.set(0, 0.258, 0);
    const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.028, 0.04), matEmerald);
    crossH.position.set(0, 0.258, 0);

    const sideWing = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.15, 0.18), matCream);
    sideWing.position.set(-0.22, 0.075, 0.02);
    sideWing.castShadow = enableShadows;

    zone.add(mainWing, roofTrim, glassStrip, crossV, crossH, sideWing);
    placeOnSurface(zone, dir, -0.012, -0.35);
    landmarksGroup.add(zone);
  }

  // --- ZONE 2: Éducation & Écoles (Warm campus hall + clock tower) ---
  {
    const dir = offsetDirection(sectorDirections[2], 0.12, -0.14);
    const zone = new THREE.Group();

    const hall = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.17, 0.19), matCream);
    hall.position.set(0, 0.085, 0);
    hall.castShadow = enableShadows;
    const hallRoof = new THREE.Mesh(new THREE.ConeGeometry(0.23, 0.11, 4), matTerracotta);
    hallRoof.position.set(0, 0.22, 0);
    hallRoof.rotation.y = Math.PI / 4;
    hallRoof.scale.set(1.2, 1, 0.8);

    // Scholar clock tower
    const tower = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.34, 0.11), matWhite);
    tower.position.set(-0.18, 0.17, 0.04);
    tower.castShadow = enableShadows;
    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.088, 0.12, 4), matNavy);
    spire.position.set(-0.18, 0.4, 0.04);
    spire.rotation.y = Math.PI / 4;
    const clockFace = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.015, 14), matAmber);
    clockFace.rotation.x = Math.PI / 2;
    clockFace.position.set(-0.18, 0.28, 0.098);

    zone.add(hall, hallRoof, tower, spire, clockFace);
    placeOnSurface(zone, dir, -0.014, 0.25);
    landmarksGroup.add(zone);
  }

  // --- ZONE 3: Logistique & Livraison (Depot + 3 Animated Wind Turbines echoing Ref 2!) ---
  const turbineRotors: THREE.Group[] = [];
  {
    const dir = offsetDirection(sectorDirections[3], -0.12, -0.14);
    const zone = new THREE.Group();

    const depot = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.22), matWhite);
    depot.position.set(0, 0.08, 0);
    depot.castShadow = enableShadows;
    const depotRoof = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.24), matNavy);
    depotRoof.position.set(0, 0.17, 0);
    const bay1 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, 0.02), matAmber);
    bay1.position.set(-0.07, 0.045, 0.112);
    const bay2 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, 0.02), matEmerald);
    bay2.position.set(0.07, 0.045, 0.112);

    // Stacked parcels
    const crate1 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.06), matAmber);
    crate1.position.set(0.22, 0.03, 0.06);
    const crate2 = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), matWood);
    crate2.position.set(0.22, 0.085, 0.06);

    zone.add(depot, depotRoof, bay1, bay2, crate1, crate2);
    placeOnSurface(zone, dir, -0.012, 0.6);
    landmarksGroup.add(zone);

    // 3 signature miniature white wind turbines perched on adjacent hillside (just like Reference 2)
    const turbineOffsets: [number, number][] = [
      [0.14, 0.12],
      [0.24, 0.02],
      [0.18, -0.12],
    ];
    turbineOffsets.forEach(([dLat, dLng], tIdx) => {
      const tDir = offsetDirection(sectorDirections[3], dLat, dLng);
      const tGroup = new THREE.Group();
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.018, 0.36, 10), matWhite);
      mast.position.y = 0.18;
      mast.castShadow = enableShadows;
      const nacelle = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.028, 0.055), matWhite);
      nacelle.position.set(0, 0.36, 0.008);

      const rotor = new THREE.Group();
      rotor.position.set(0, 0.36, 0.038);
      for (let b = 0; b < 3; b++) {
        const bladePivot = new THREE.Group();
        bladePivot.rotation.z = (b * Math.PI * 2) / 3;
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.14, 0.006), matWhite);
        blade.position.y = 0.07;
        bladePivot.add(blade);
        rotor.add(bladePivot);
      }
      rotor.rotation.z = tIdx * 0.9;
      turbineRotors.push(rotor);

      tGroup.add(mast, nacelle, rotor);
      placeOnSurface(tGroup, tDir, -0.01, tIdx * 0.45);
      landmarksGroup.add(tGroup);
    });
  }

  // --- ZONE 4: Services & Conseils (Zalisk Midnight Navy & Glass City Skyline Cluster) ---
  {
    const dir = offsetDirection(sectorDirections[4], 0.11, 0.15);
    const zone = new THREE.Group();

    const towers: { x: number; z: number; w: number; h: number; d: number; mat: THREE.Material }[] = [
      { x: 0, z: 0, w: 0.16, h: 0.42, d: 0.16, mat: matNavy },
      { x: -0.16, z: 0.05, w: 0.13, h: 0.31, d: 0.13, mat: matWhite },
      { x: 0.16, z: -0.03, w: 0.14, h: 0.35, d: 0.14, mat: matNavySoft },
      { x: -0.06, z: -0.15, w: 0.12, h: 0.25, d: 0.12, mat: matCream },
      { x: 0.12, z: 0.14, w: 0.11, h: 0.21, d: 0.11, mat: matTeal },
    ];

    towers.forEach((t, idx) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(t.w, t.h, t.d), t.mat);
      b.position.set(t.x, t.h / 2, t.z);
      b.castShadow = enableShadows;
      zone.add(b);

      // Subtle architectural glass bands
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(t.w + 0.008, 0.025, t.d + 0.008),
        idx === 0 ? matEmerald : matGlass
      );
      band.position.set(t.x, t.h * 0.72, t.z);
      zone.add(band);
    });

    placeOnSurface(zone, dir, -0.018, -0.25);
    landmarksGroup.add(zone);
  }

  // --- ZONE 5: Import & Grossistes (Maritime Quay, Gantry Crane, Containers & Vessel) ---
  {
    const dir = offsetDirection(sectorDirections[5], -0.08, 0.15);
    const zone = new THREE.Group();

    // Quay slab
    const quay = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.05, 0.24), matSlate);
    quay.position.set(0, 0.025, 0);
    zone.add(quay);

    // Colorful stacked shipping containers
    const containerSpecs: { x: number; y: number; z: number; mat: THREE.Material }[] = [
      { x: -0.11, y: 0.085, z: -0.04, mat: matEmerald },
      { x: -0.11, y: 0.085, z: 0.05, mat: matAmber },
      { x: -0.11, y: 0.15, z: 0.0, mat: matNavy },
      { x: 0.04, y: 0.085, z: -0.04, mat: matTerracotta },
    ];
    containerSpecs.forEach((c) => {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.06, 0.07), c.mat);
      box.position.set(c.x, c.y, c.z);
      box.castShadow = enableShadows;
      zone.add(box);
    });

    // Miniature maritime crane
    const leg1 = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.26, 0.022), matAmber);
    leg1.position.set(0.14, 0.15, -0.06);
    const leg2 = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.26, 0.022), matAmber);
    leg2.position.set(0.14, 0.15, 0.06);
    const boom = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.024, 0.04), matAmber);
    boom.position.set(0.18, 0.28, 0);
    zone.add(leg1, leg2, boom);

    // Tiny cargo vessel floating just off the quay
    const hull = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.045, 0.08), matNavy);
    hull.position.set(0.27, 0.02, 0.03);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.055, 0.06), matWhite);
    cabin.position.set(0.32, 0.065, 0.03);
    const deckContainer = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 0.055), matEmerald);
    deckContainer.position.set(0.24, 0.055, 0.03);
    zone.add(hull, cabin, deckContainer);

    placeOnSurface(zone, dir, -0.02, 0.3);
    landmarksGroup.add(zone);
  }

  // ---------------------------------------------------------------------------
  // 4. INTERACTIVE SUBTLE GROUND ZONE RINGS (Highlight active/hovered sector)
  // ---------------------------------------------------------------------------
  const zoneBeacons: { ring: THREE.Mesh; mat: THREE.MeshBasicMaterial; baseColor: THREE.Color }[] = [];
  EXOPLANET_SECTORS.forEach((sec, idx) => {
    const dir = sectorDirections[idx];
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(sec.accentHex),
      transparent: true,
      opacity: idx === 0 ? 0.65 : 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.13, 0.175, 28), mat);
    ring.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group();
    holder.add(ring);
    placeOnSurface(holder, dir, 0.022);
    planetGroup.add(holder);
    zoneBeacons.push({ ring, mat, baseColor: new THREE.Color(sec.accentHex) });
  });

  // ---------------------------------------------------------------------------
  // 5. INSTANCED LUSH MINIATURE TREES & WILDFLOWERS (High FPS, Reference 2 feel)
  // ---------------------------------------------------------------------------
  const treeDirs: { dir: THREE.Vector3; scale: number; variant: number }[] = [];
  const CANDIDATE_TREES = 230;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < CANDIDATE_TREES; i++) {
    const y = 1 - (i / (CANDIDATE_TREES - 1)) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    const dir = new THREE.Vector3(Math.cos(theta) * radiusAtY, y, Math.sin(theta) * radiusAtY).normalize();

    // Keep clear of coastal water cove
    if (angularDist(dir, portDir) < 0.44 && dir.y < portDir.y - 0.02) continue;

    // Keep clear of all 6 landmark centers
    let blocked = false;
    for (let s = 0; s < sectorDirections.length; s++) {
      if (angularDist(dir, sectorDirections[s]) < 0.34) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    // Keep clear of the winding road so explorer & vehicles pass cleanly
    for (let r = 0; r < roadSamples.length; r += 2) {
      if (angularDist(dir, roadSamples[r]) < 0.125) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    const hash = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
    treeDirs.push({
      dir,
      scale: 0.72 + hash * 0.65,
      variant: i % 3,
    });
  }

  // Instanced Trunks & Sculpted Multi-lobe Puffy Canopies
  const trunkGeo = new THREE.CylinderGeometry(0.018, 0.028, 0.12, 7);
  trunkGeo.translate(0, 0.06, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x7c4a2d, roughness: 0.9 });
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeDirs.length);
  trunkInst.castShadow = enableShadows;

  const crownGeo = new THREE.IcosahedronGeometry(0.095, 1);
  crownGeo.translate(0, 0.175, 0);
  const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75 });
  const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, treeDirs.length);
  crownInst.castShadow = enableShadows;

  const crownTopGeo = new THREE.IcosahedronGeometry(0.065, 1);
  crownTopGeo.translate(0.025, 0.24, 0.015);
  const crownTopInst = new THREE.InstancedMesh(crownTopGeo, crownMat, treeDirs.length);

  const treePalette = [
    new THREE.Color(0x166534),
    new THREE.Color(0x1e7d47),
    new THREE.Color(0x36a267),
  ];

  const dummy = new THREE.Object3D();
  treeDirs.forEach((item, idx) => {
    placeOnSurface(dummy, item.dir, -0.012, idx * 1.17);
    dummy.scale.setScalar(item.scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(idx, dummy.matrix);
    crownInst.setMatrixAt(idx, dummy.matrix);
    crownTopInst.setMatrixAt(idx, dummy.matrix);

    const col = treePalette[item.variant];
    crownInst.setColorAt(idx, col);
    crownTopInst.setColorAt(idx, col.clone().offsetHSL(0.01, 0.03, 0.07));
  });

  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  crownTopInst.instanceMatrix.needsUpdate = true;
  if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
  if (crownTopInst.instanceColor) crownTopInst.instanceColor.needsUpdate = true;
  planetGroup.add(trunkInst, crownInst, crownTopInst);

  // Instanced Wildflowers sprinkling the sunny meadows (echoing Reference 2)
  const flowerDirs: { dir: THREE.Vector3; color: THREE.Color; scale: number }[] = [];
  const flowerPalette = [
    new THREE.Color(0xfaf9f6), // Architectural ivory
    new THREE.Color(0xfcd34d), // Soft warm gold
    new THREE.Color(0x34d399), // Zalisk emerald light
    new THREE.Color(0x2dd4bf), // Zalisk teal soft
    new THREE.Color(0xfb923c), // Warm terracotta touch
  ];

  const FLOWER_CANDIDATES = 240;
  for (let i = 0; i < FLOWER_CANDIDATES; i++) {
    const y = 1 - ((i + 0.5) / FLOWER_CANDIDATES) * 2;
    const rad = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * (i + 77);
    const dir = new THREE.Vector3(Math.cos(theta) * rad, y, Math.sin(theta) * rad).normalize();

    if (angularDist(dir, portDir) < 0.44 && dir.y < portDir.y - 0.02) continue;

    let onRoad = false;
    for (let r = 0; r < roadSamples.length; r += 3) {
      if (angularDist(dir, roadSamples[r]) < 0.085) {
        onRoad = true;
        break;
      }
    }
    if (onRoad) continue;

    flowerDirs.push({
      dir,
      color: flowerPalette[i % flowerPalette.length],
      scale: 0.75 + (i % 5) * 0.12,
    });
  }

  const flowerGeo = new THREE.SphereGeometry(0.024, 7, 7);
  flowerGeo.scale(1, 0.55, 1);
  const flowerMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
  const flowerInst = new THREE.InstancedMesh(flowerGeo, flowerMat, flowerDirs.length);
  flowerDirs.forEach((f, idx) => {
    placeOnSurface(dummy, f.dir, 0.004, idx);
    dummy.scale.setScalar(f.scale);
    dummy.updateMatrix();
    flowerInst.setMatrixAt(idx, dummy.matrix);
    flowerInst.setColorAt(idx, f.color);
  });
  flowerInst.instanceMatrix.needsUpdate = true;
  if (flowerInst.instanceColor) flowerInst.instanceColor.needsUpdate = true;
  planetGroup.add(flowerInst);

  // ---------------------------------------------------------------------------
  // 6. MINIATURE CRUISING VEHICLES ALONG THE ROAD (Living diorama touch)
  // ---------------------------------------------------------------------------
  const makeMiniVehicle = (bodyColor: number, cabColor: number) => {
    const g = new THREE.Group();
    const cargo = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, 0.072, 0.14),
      new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.45 })
    );
    cargo.position.set(0, 0.052, -0.02);
    cargo.castShadow = enableShadows;
    const cab = new THREE.Mesh(
      new THREE.BoxGeometry(0.07, 0.055, 0.065),
      new THREE.MeshStandardMaterial({ color: cabColor, roughness: 0.4 })
    );
    cab.position.set(0, 0.044, 0.075);
    g.add(cargo, cab);
    return g;
  };

  const vehicles = [
    { mesh: makeMiniVehicle(0xfaf9f6, 0x16a34a), t: 0.24, speed: 0.0115 },
    { mesh: makeMiniVehicle(0xf59e0b, 0x0d1b3d), t: 0.58, speed: 0.0085 },
    { mesh: makeMiniVehicle(0x0d9488, 0xfaf9f6), t: 0.86, speed: 0.0098 },
  ];
  vehicles.forEach((v) => planetGroup.add(v.mesh));

  // ---------------------------------------------------------------------------
  // 6b. DELICATE 3D ATMOSPHERIC DEPTH MOTES & SOARING MINIATURE BIRDS
  // Adds gentle stereoscopic parallax depth around the planet without clutter
  // ---------------------------------------------------------------------------
  const MOTE_COUNT = 54;
  const motePositions = new Float32Array(MOTE_COUNT * 3);
  const moteColors = new Float32Array(MOTE_COUNT * 3);
  const motePalette = [
    new THREE.Color(0x22c55e),
    new THREE.Color(0x14b8a6),
    new THREE.Color(0x0d1b3d),
    new THREE.Color(0xd97706),
  ];
  for (let i = 0; i < MOTE_COUNT; i++) {
    const u = (i + 0.5) / MOTE_COUNT;
    const phi = Math.acos(1 - 2 * u);
    const theta = goldenAngle * (i + 19);
    const r = PLANET_BASE_RADIUS * (1.28 + ((i * 37) % 10) * 0.055);
    motePositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    motePositions[i * 3 + 1] = r * Math.cos(phi);
    motePositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    const mc = motePalette[i % motePalette.length];
    moteColors[i * 3] = mc.r;
    moteColors[i * 3 + 1] = mc.g;
    moteColors[i * 3 + 2] = mc.b;
  }
  const motesGeo = new THREE.BufferGeometry();
  motesGeo.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
  motesGeo.setAttribute("color", new THREE.BufferAttribute(moteColors, 3));
  const motesMat = new THREE.PointsMaterial({
    size: 0.055,
    vertexColors: true,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const motesPoints = new THREE.Points(motesGeo, motesMat);
  cloudsGroup.add(motesPoints);

  // Three tiny graceful gliding birds circling calmly above the meadows
  const birdMat = new THREE.MeshBasicMaterial({
    color: 0x0d1b3d,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.58,
  });
  const birds: { group: THREE.Group; wingL: THREE.Mesh; wingR: THREE.Mesh; phase: number; radius: number; elev: number; speed: number }[] = [];
  const wingGeo = new THREE.BoxGeometry(0.055, 0.005, 0.018);
  wingGeo.translate(0.026, 0, 0);

  for (let b = 0; b < 3; b++) {
    const bg = new THREE.Group();
    const wL = new THREE.Mesh(wingGeo, birdMat);
    wL.scale.x = -1;
    const wR = new THREE.Mesh(wingGeo, birdMat);
    bg.add(wL, wR);
    cloudsGroup.add(bg);
    birds.push({
      group: bg,
      wingL: wL,
      wingR: wR,
      phase: b * 2.1,
      radius: PLANET_BASE_RADIUS * (1.16 + b * 0.045),
      elev: 0.75 + b * 0.38,
      speed: 0.24 + b * 0.04,
    });
  }

  // ---------------------------------------------------------------------------
  // 7. FLOATING SCULPTED PUFFY CLOUDS IN ORBIT (Signature Reference 2 silhouette)
  // ---------------------------------------------------------------------------
  const cloudMat = new THREE.MeshStandardMaterial({
    color: 0xe6edf4, // Subtle cool porcelain cloud so puffy volume reads crisply against warm ivory canvas
    roughness: 0.88,
    metalness: 0.02,
  });

  const cloudsData: {
    group: THREE.Group;
    orbitRadius: number;
    baseAngle: number;
    elevation: number;
    speed: number;
    bobPhase: number;
  }[] = [];

  const cloudConfigs = [
    { angle: 0.35, elev: 1.15, dist: 3.22, speed: 0.045, scale: 0.95 },
    { angle: 1.55, elev: 1.65, dist: 3.15, speed: 0.036, scale: 0.8 },
    { angle: 2.65, elev: 0.6, dist: 3.32, speed: 0.042, scale: 1.05 },
    { angle: 3.75, elev: -1.1, dist: 3.2, speed: 0.038, scale: 0.88 },
    { angle: 4.85, elev: -0.5, dist: 3.35, speed: 0.048, scale: 0.92 },
    { angle: 5.7, elev: 1.45, dist: 3.18, speed: 0.032, scale: 0.76 },
  ];

  const puffGeo = new THREE.SphereGeometry(0.14, 14, 12);
  cloudConfigs.forEach((cfg, idx) => {
    const cg = new THREE.Group();
    const p1 = new THREE.Mesh(puffGeo, cloudMat);
    const p2 = new THREE.Mesh(puffGeo, cloudMat);
    p2.position.set(0.12, -0.02, 0.02);
    p2.scale.setScalar(0.76);
    const p3 = new THREE.Mesh(puffGeo, cloudMat);
    p3.position.set(-0.12, -0.03, -0.01);
    p3.scale.setScalar(0.72);
    const p4 = new THREE.Mesh(puffGeo, cloudMat);
    p4.position.set(0.02, 0.06, -0.02);
    p4.scale.setScalar(0.68);
    cg.add(p1, p2, p3, p4);
    cg.scale.setScalar(cfg.scale);
    cloudsGroup.add(cg);

    cloudsData.push({
      group: cg,
      orbitRadius: cfg.dist,
      baseAngle: cfg.angle,
      elevation: cfg.elev,
      speed: cfg.speed,
      bobPhase: idx * 1.3,
    });
  });

  // ---------------------------------------------------------------------------
  // 8. TRAIL SAMPLER & PER-FRAME UPDATE
  // ---------------------------------------------------------------------------
  const tmpNext = new THREE.Vector3();
  const sampleTrail: ExoplanetWorld["sampleTrail"] = (t, outPos, outNormal, outTangent) => {
    const u = ((t % 1) + 1) % 1;
    const rawPos = roadCurveExact.getPointAt(u);
    outNormal.copy(rawPos).normalize();
    const r = getTerrainRadius(outNormal.x, outNormal.y, outNormal.z) + 0.014;
    outPos.copy(outNormal).multiplyScalar(r);

    const uNext = (u + 0.005) % 1;
    tmpNext.copy(roadCurveExact.getPointAt(uNext)).normalize();
    // Project forward direction onto tangent plane
    outTangent.copy(tmpNext).sub(outNormal);
    outTangent.addScaledVector(outNormal, -outTangent.dot(outNormal)).normalize();
  };

  const vehPos = new THREE.Vector3();
  const vehNorm = new THREE.Vector3();
  const vehTan = new THREE.Vector3();
  const vehLookMat = new THREE.Matrix4();
  const vehRight = new THREE.Vector3();

  const update: ExoplanetWorld["update"] = ({ delta, elapsed, focusedSectorIndex, reducedMotion }) => {
    const dt = Math.min(delta, 0.05);

    // 1. Spin miniature wind turbine blades smoothly
    if (!reducedMotion) {
      turbineRotors.forEach((rotor, idx) => {
        rotor.rotation.z -= dt * (1.85 + idx * 0.25);
      });
    }

    // 2. Orbit puffy clouds, gentle atmospheric motes & soaring birds around planet
    cloudsData.forEach((c) => {
      const angle = c.baseAngle + (reducedMotion ? 0 : elapsed * c.speed);
      const bob = reducedMotion ? 0 : Math.sin(elapsed * 0.8 + c.bobPhase) * 0.08;
      const horiz = Math.sqrt(Math.max(0.2, c.orbitRadius * c.orbitRadius - c.elevation * c.elevation));
      c.group.position.set(Math.cos(angle) * horiz, c.elevation + bob, Math.sin(angle) * horiz);
      c.group.lookAt(0, 0, 0);
    });

    if (!reducedMotion) {
      motesPoints.rotation.y = elapsed * 0.028;
      motesPoints.rotation.x = Math.sin(elapsed * 0.18) * 0.06;
    }

    birds.forEach((bird) => {
      const ang = bird.phase + (reducedMotion ? 0 : elapsed * bird.speed);
      const bob = reducedMotion ? 0 : Math.sin(elapsed * 1.9 + bird.phase) * 0.045;
      const horiz = Math.sqrt(Math.max(0.2, bird.radius * bird.radius - bird.elev * bird.elev));
      const bx = Math.cos(ang) * horiz;
      const bz = Math.sin(ang) * horiz;
      bird.group.position.set(bx, bird.elev + bob, bz);
      // Face tangent flight direction
      bird.group.rotation.y = -ang;
      const flap = reducedMotion ? 0.18 : Math.sin(elapsed * 6.5 + bird.phase) * 0.38;
      bird.wingL.rotation.z = -flap;
      bird.wingR.rotation.z = flap;
    });

    // 3. Advance miniature delivery vehicles smoothly on the winding road
    vehicles.forEach((v) => {
      if (!reducedMotion) {
        v.t = (v.t + dt * v.speed) % 1;
      }
      sampleTrail(v.t, vehPos, vehNorm, vehTan);
      v.mesh.position.copy(vehPos).addScaledVector(vehNorm, 0.008);
      vehRight.crossVectors(vehNorm, vehTan).normalize();
      vehLookMat.makeBasis(vehRight, vehNorm, vehTan);
      v.mesh.quaternion.setFromRotationMatrix(vehLookMat);
    });

    // 4. Gently illuminate active / hovered sector ground beacon
    zoneBeacons.forEach((b, idx) => {
      const isFocused = idx === focusedSectorIndex;
      const targetOpacity = isFocused ? 0.68 : 0.16;
      b.mat.opacity += (targetOpacity - b.mat.opacity) * (reducedMotion ? 1 : Math.min(1, dt * 6));
      const pulse = isFocused && !reducedMotion ? 1 + Math.sin(elapsed * 3.0) * 0.08 : 1;
      b.ring.scale.setScalar(isFocused ? 1.18 * pulse : 0.9);
    });
  };

  const dispose = () => {
    const disposeGroup = (grp: THREE.Group) => {
      grp.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
    };
    disposeGroup(planetGroup);
    disposeGroup(cloudsGroup);
  };

  return {
    planetGroup,
    cloudsGroup,
    sampleTrail,
    sectorDirections,
    update,
    dispose,
  };
}
