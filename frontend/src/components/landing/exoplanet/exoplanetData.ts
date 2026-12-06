export type ExplorerOutfitKey =
  | "commerce"
  | "sante"
  | "education"
  | "logistique"
  | "services"
  | "import";

export interface ExplorerOutfitConfig {
  key: ExplorerOutfitKey;
  label: string;
  /** Primary jacket / coat / vest color */
  coatHex: number;
  /** Accent lapel / sash / collar color */
  accentHex: number;
  /** Trousers color */
  pantsHex: number;
  /** Boots / shoes color */
  bootsHex: number;
  /** Hat / headgear color */
  hatHex: number;
  /** Prop accent color */
  propHex: number;
  /** Emissive transformation ring tint */
  ringHex: number;
}

export interface SectorDialogue {
  /** Real operational context (city/hub + activity) */
  context: string;
  /** Concrete customer request */
  clientMessage: string;
  /** Team role handling the request inside Zalisk */
  teamRole: string;
  /** Concrete resolution / organization delivered via Zalisk */
  teamResponse: string;
}

export interface ExoplanetSector {
  id: ExplorerOutfitKey;
  title: string;
  desc: string;
  badge: string;
  metrics: string;
  /** Live two-step Client <-> Zalisk dialogue illustrating the real product role */
  dialogue: SectorDialogue;
  /** Planetary coordinates (degrees) along the miniature exploration circuit */
  lat: number;
  lng: number;
  /** Accent color harmonized with Zalisk palette */
  accentHex: string;
  outfit: ExplorerOutfitConfig;
}

/**
 * Données réelles conservées intégralement depuis la section Zalisk existante.
 * Facilement modifiables sans toucher à la géométrie 3D.
 */
export const EXOPLANET_SECTORS: ExoplanetSector[] = [
  {
    id: "commerce",
    title: "Commerce & Distribution",
    desc: "Suivi des commandes, gestion des retours d'articles et réclamations de livraison multi-boutiques.",
    badge: "Boutiques & Points de Vente",
    metrics: "Brazzaville • Pointe-Noire • Kinshasa • Douala",
    dialogue: {
      context: "Boutique · Brazzaville",
      clientMessage: "Ma commande #482 est-elle arrivée au point de retrait ?",
      teamRole: "Équipe SAV",
      teamResponse: "Colis confirmé en boutique · Créneau de retrait envoyé.",
    },
    lat: 16,
    lng: 0,
    accentHex: "#16A34A",
    outfit: {
      key: "commerce",
      label: "Tenue Boutique",
      coatHex: 0x16a34a, // Emerald merchant vest
      accentHex: 0xfaf9f6, // Crisp white apron front
      pantsHex: 0x1e293b,
      bootsHex: 0x7c4a2d,
      hatHex: 0x15803d, // Visor cap
      propHex: 0xd97706, // Kraft parcel / satchel
      ringHex: 0x22c55e,
    },
  },
  {
    id: "sante",
    title: "Santé & Cliniques",
    desc: "Prise de rendez-vous, suivi patient confidentiel et renseignements administratifs sécurisés.",
    badge: "Télémédecine & Centres Médicaux",
    metrics: "Douala • Yaoundé • Abidjan • Brazzaville",
    dialogue: {
      context: "Clinique · Douala",
      clientMessage: "Puis-je déplacer mon rendez-vous de suivi à demain 15h ?",
      teamRole: "Secrétariat médical",
      teamResponse: "Nouveau créneau validé · Suivi patient mis à jour.",
    },
    lat: -10,
    lng: 60,
    accentHex: "#0D9488",
    outfit: {
      key: "sante",
      label: "Tenue Clinique",
      coatHex: 0xf8fafc, // Crisp clinical white coat
      accentHex: 0x0d9488, // Teal medical collar & stethoscope
      pantsHex: 0x0f766e,
      bootsHex: 0x334155,
      hatHex: 0x14b8a6, // Clinical headband / badge
      propHex: 0x0d9488, // Medical tablet
      ringHex: 0x14b8a6,
    },
  },
  {
    id: "education",
    title: "Éducation & Écoles",
    desc: "Orientation des étudiants, relations avec les parents et inscriptions dématérialisées.",
    badge: "Campus & Relations Familles",
    metrics: "Brazzaville • Kinshasa • Abidjan • Dakar",
    dialogue: {
      context: "Campus · Abidjan",
      clientMessage: "Quelles pièces faut-il déposer pour finaliser l'inscription ?",
      teamRole: "Scolarité",
      teamResponse: "Liste transmise · Dossier dématérialisé ouvert.",
    },
    lat: 22,
    lng: 120,
    accentHex: "#152C61",
    outfit: {
      key: "education",
      label: "Tenue Campus",
      coatHex: 0x152c61, // Zalisk deep academic navy
      accentHex: 0xf59e0b, // Warm ochre scholar scarf/trim
      pantsHex: 0x334155,
      bootsHex: 0x5c3a21,
      hatHex: 0x0d1b3d, // Academic mortarboard
      propHex: 0xea580c, // Open textbook
      ringHex: 0xf59e0b,
    },
  },
  {
    id: "logistique",
    title: "Logistique & Livraison",
    desc: "Mises à jour des courses, localisation des colis et notification temps réel du fret.",
    badge: "Traçabilité & Flottes Temps Réel",
    metrics: "Pointe-Noire • Brazzaville • Kinshasa • N'Djamena",
    dialogue: {
      context: "Fret · Pointe-Noire → Kinshasa",
      clientMessage: "Où se trouve le colis expédié ce matin vers Kinshasa ?",
      teamRole: "Dispatch logistique",
      teamResponse: "Localisé au dépôt · Livraison en cours, client notifié.",
    },
    lat: -16,
    lng: 180,
    accentHex: "#D97706",
    outfit: {
      key: "logistique",
      label: "Tenue Logistique",
      coatHex: 0xf59e0b, // High-visibility amber logistics vest
      accentHex: 0x0d1b3d, // Navy utility straps
      pantsHex: 0x0f172a,
      bootsHex: 0x1e293b,
      hatHex: 0xd97706, // Safety helmet
      propHex: 0x22c55e, // Handheld parcel scanner
      ringHex: 0xf59e0b,
    },
  },
  {
    id: "services",
    title: "Services & Conseils",
    desc: "Gestion rigoureuse des dossiers clients, relances automatiques et mémoire d'entreprise.",
    badge: "Cabinets, Experts & PME",
    metrics: "Abidjan • Douala • Brazzaville • Paris",
    dialogue: {
      context: "Cabinet · Abidjan",
      clientMessage: "Pouvez-vous me faire un point sur l'avancement du dossier ?",
      teamRole: "Conseiller dédié",
      teamResponse: "Historique retrouvé · Synthèse et prochaine étape envoyées.",
    },
    lat: 18,
    lng: 240,
    accentHex: "#0D1B3D",
    outfit: {
      key: "services",
      label: "Tenue Conseil",
      coatHex: 0x0d1b3d, // Signature Zalisk Midnight Navy blazer
      accentHex: 0x22c55e, // Emerald tie / lapel pocket
      pantsHex: 0x09132b,
      bootsHex: 0x111827,
      hatHex: 0x0d1b3d, // Sleek minimal hair (hat retracted)
      propHex: 0x78350f, // Leather briefcase
      ringHex: 0x22c55e,
    },
  },
  {
    id: "import",
    title: "Import & Grossistes",
    desc: "Demandes de devis volumineux, disponibilité des stocks et gestion des comptes pros.",
    badge: "Corridors & Approvisionnement Pro",
    metrics: "Pointe-Noire • Douala • Brazzaville • Abidjan",
    dialogue: {
      context: "Port · Pointe-Noire",
      clientMessage: "Ce lot est-il disponible pour un devis pro cette semaine ?",
      teamRole: "Compte Pro",
      teamResponse: "Stock vérifié au port · Devis volumineux transmis.",
    },
    lat: -12,
    lng: 300,
    accentHex: "#0284C7",
    outfit: {
      key: "import",
      label: "Tenue Maritime",
      coatHex: 0x1e3a8a, // Maritime port officer jacket
      accentHex: 0xfbbf24, // Gold maritime epaulettes
      pantsHex: 0x0d1b3d,
      bootsHex: 0x0f172a,
      hatHex: 0xf8fafc, // Peaked maritime cap
      propHex: 0x38bdf8, // Manifest clipboard
      ringHex: 0x38bdf8,
    },
  },
];

export const PLANET_BASE_RADIUS = 2.45;

/**
 * Deterministic multi-octave relief function on the unit sphere.
 * Used identically by terrain vertices, buildings, trees, road, and explorer feet
 * so every single object sits flush on the sculpted miniature ground.
 */
export function sampleTerrainElevation(nx: number, ny: number, nz: number): number {
  const wave1 = Math.sin(nx * 3.1 + ny * 2.3) * Math.cos(nz * 2.9 - nx * 1.4);
  const wave2 = Math.sin(ny * 5.2 - nz * 4.1) * Math.cos(nx * 4.6 + ny * 1.8) * 0.45;
  const wave3 = Math.cos((nx + ny + nz) * 7.5) * 0.16;
  // Gentle rolling hills inspired by the miniature diorama reference
  return (wave1 * 0.065 + wave2 * 0.042 + wave3 * 0.018);
}

export function getTerrainRadius(nx: number, ny: number, nz: number): number {
  return PLANET_BASE_RADIUS + sampleTerrainElevation(nx, ny, nz);
}

/**
 * Convert spherical coordinates (lat, lng in degrees) to a normalized direction vector.
 */
export function latLngToUnitVector(lat: number, lng: number): [number, number, number] {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = (lng * Math.PI) / 180;
  const x = Math.sin(phi) * Math.sin(theta);
  const y = Math.cos(phi);
  const z = Math.sin(phi) * Math.cos(theta);
  return [x, y, z];
}
