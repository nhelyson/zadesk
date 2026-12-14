'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  Search,
  Copy,
  Check,
  BookOpen,
  Code2,
  Sparkles,
  FolderKanban,
  Building2,
  Radio,
  BarChart3,
  ShieldCheck,
  Terminal,
  GraduationCap,
  MessageCircle,
  Menu,
  X,
  ArrowLeft,
  ArrowRight,
  Sliders,
} from 'lucide-react';
import { Logo } from '@/components/ui/Logo';

interface DocAnchor {
  id: string;
  label: string;
  indent?: boolean;
}

interface DocPageDef {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  isChild?: boolean;
  anchors: DocAnchor[];
  keywords: string;
}

const DOC_PAGES: DocPageDef[] = [
  {
    id: 'guide-demarrage',
    group: 'Commencer',
    title: 'Guide de démarrage',
    subtitle:
      "Zalisk est la plateforme de service client conversationnel conçue pour les équipes modernes et l'IA. Ce guide vous aide à passer rapidement d'un nouvel espace de travail à votre premier échange client.",
    icon: GraduationCap,
    anchors: [
      { id: 'presentation', label: 'Présentation générale' },
      { id: 'creer-espace', label: 'Créer votre espace de travail' },
      { id: 'connecter-connaissances', label: 'Alimenter vos connaissances', indent: true },
      { id: 'ouvrir-guichet', label: 'Ouvrir votre guichet SAV', indent: true },
    ],
    keywords: 'demarrage debuter espace profil onboarding premier pas',
  },
  {
    id: 'concepts',
    group: 'Commencer',
    title: 'Concepts clés',
    subtitle:
      'Comprendre la différence entre une conversation, un ticket, un espace public et la supervision temps réel dans Zalisk.',
    icon: BookOpen,
    isChild: true,
    anchors: [
      { id: 'conversation-vs-ticket', label: 'Conversation vs Ticket' },
      { id: 'isolation-multitenant', label: 'Isolation par entreprise' },
      { id: 'roles-equipe', label: 'Rôles & permissions' },
    ],
    keywords: 'concepts conversation ticket roles owner admin manager agent',
  },
  {
    id: 'agent-ia',
    group: 'Service client & IA',
    title: 'Agent IA & Connaissances',
    subtitle:
      'Comment Zalisk combine vos données PostgreSQL, votre base documentaire RAG et la Vision pour répondre sans hallucination.',
    icon: Sparkles,
    anchors: [
      { id: 'sources-ia', label: 'Les 3 sources de vérité' },
      { id: 'copilote-vs-auto', label: 'Copilote vs Automatisation contrôlée' },
      { id: 'garde-fous', label: 'Garde-fous et transfert humain' },
    ],
    keywords: 'ia rag pdf docx url vision copilote automatisation cloudflare',
  },
  {
    id: 'tickets-portail',
    group: 'Service client & IA',
    title: 'Tickets, Portail & CSAT',
    subtitle:
      'Transformer une demande complexe en dossier suivi par e-mail, QR code, portail sécurisé et mesure de satisfaction client.',
    icon: FolderKanban,
    anchors: [
      { id: 'creation-ticket', label: 'Proposition IA et validation' },
      { id: 'portail-client', label: 'Portail client /suivi/[reference]' },
      { id: 'emails-csat', label: 'E-mails stylisés & note CSAT' },
    ],
    keywords: 'ticket suivi portail email resend csat satisfaction 1 5 etoiles',
  },
  {
    id: 'agences-qr',
    group: 'Opérations',
    title: 'Agences & QR Code',
    subtitle:
      'Assurer une continuité parfaite entre le support en ligne et la prise en charge physique dans vos établissements.',
    icon: Building2,
    anchors: [
      { id: 'parcours-agence', label: 'Du chat au comptoir' },
      { id: 'accueil-qr', label: 'Enregistrement par QR code' },
    ],
    keywords: 'agence etablissement physique qr code accueil arrivee',
  },
  {
    id: 'pulse-supervision',
    group: 'Opérations',
    title: 'Pulse & Supervision',
    subtitle:
      'Piloter conversations et tickets dans un espace spatial fluide, pensé pour les petits comme les très gros volumes.',
    icon: Radio,
    anchors: [
      { id: 'workspace-vs-agent', label: 'Pulse Workspace vs Espace Agent' },
      { id: 'haut-volume', label: 'Gestion des forts volumes' },
    ],
    keywords: 'pulse constellation drag drop grappes clustering macro zoom',
  },
  {
    id: 'analytics-roi',
    group: 'Opérations',
    title: 'Analytics ROI & Lacunes',
    subtitle:
      'Mesurer le taux de résolution IA autonome, la satisfaction CSAT, les temps de réponse et les questions non documentées.',
    icon: BarChart3,
    anchors: [
      { id: 'indicateurs-roi', label: 'Indicateurs dirigeants' },
      { id: 'lacunes-connaissances', label: 'Combler les lacunes IA' },
    ],
    keywords: 'analytics roi csat temps reponse lacunes connaissances',
  },
  {
    id: 'widget-web',
    group: 'Développeurs',
    title: 'Installer le Widget Web',
    subtitle:
      "Intégrez la bulle de chat Zalisk, l'agent IA et les cartes de tickets sur votre propre site en une seule ligne de code.",
    icon: Code2,
    anchors: [
      { id: 'installation-rapide', label: 'Installation en 1 ligne' },
      { id: 'attributs-html', label: 'Attributs HTML optionnels' },
      { id: 'fonctionnement-iframe', label: 'Isolation & transmission vers Zalisk' },
    ],
    keywords: 'widget script embed iframe html react nextjs wordpress shopify',
  },
  {
    id: 'sdk-javascript',
    group: 'Développeurs',
    title: 'SDK JavaScript',
    subtitle:
      'Pilotez programmatiquement le widget avec window.Zalisk et identifiez vos utilisateurs déjà connectés.',
    icon: Terminal,
    isChild: true,
    anchors: [
      { id: 'commandes-sdk', label: 'Commandes disponibles' },
      { id: 'identifier-client', label: 'Identifier un visiteur connecté' },
      { id: 'file-prechargement', label: 'File avant chargement async' },
    ],
    keywords: 'sdk javascript window zalisk identify open close toggle',
  },
  {
    id: 'securite-domaines',
    group: 'Développeurs',
    title: 'Sécurité & Domaines',
    subtitle:
      'Verrouiller les domaines autorisés, comprendre le cloisonnement multi-tenant et la protection des sessions publiques.',
    icon: ShieldCheck,
    isChild: true,
    anchors: [
      { id: 'liste-blanche', label: 'Liste blanche de domaines' },
      { id: 'jeton-session', label: 'Jetons de session & confidentialité' },
    ],
    keywords: 'securite domaines autorises cors iframe multi-tenant jeton',
  },
];

const GROUPS_ORDER = ['Commencer', 'Service client & IA', 'Opérations', 'Développeurs'];

function LinearCodeBlock({
  code,
  id,
  copiedId,
  onCopy,
  label,
}: {
  code: string;
  id: string;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  label?: string;
}) {
  return (
    <div className="my-4 rounded-xl border border-neutral-200/90 bg-[#F8F8F9] overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-neutral-200/70 bg-[#F3F3F5]/60">
        <span className="text-[11px] font-mono text-neutral-500">{label || 'code'}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-neutral-500 hover:text-neutral-900 transition-colors cursor-pointer"
        >
          {copiedId === id ? (
            <>
              <Check className="w-3.5 h-3.5 text-neutral-900" />
              <span className="text-neutral-900">Copié</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copier</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-4 text-[12.5px] font-mono leading-[1.65] text-neutral-800 overflow-x-auto">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function DocumentationPage() {
  const [activePageId, setActivePageId] = useState<string>('guide-demarrage');
  const [activeAnchorId, setActiveAnchorId] = useState<string>('presentation');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedPage, setCopiedPage] = useState(false);
  const [widgetTab, setWidgetTab] = useState<'html' | 'nextjs' | 'cms'>('html');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://zalisk.com';

  // Read hash on initial load (e.g. /docs#widget-web)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash.replace('#', '');
    if (hash && DOC_PAGES.some((p) => p.id === hash)) {
      setActivePageId(hash);
    }
  }, []);

  const currentPage = useMemo(
    () => DOC_PAGES.find((p) => p.id === activePageId) || DOC_PAGES[0],
    [activePageId]
  );

  const currentIndex = DOC_PAGES.findIndex((p) => p.id === currentPage.id);
  const prevPage = currentIndex > 0 ? DOC_PAGES[currentIndex - 1] : null;
  const nextPage = currentIndex < DOC_PAGES.length - 1 ? DOC_PAGES[currentIndex + 1] : null;

  useEffect(() => {
    if (currentPage.anchors.length > 0) {
      setActiveAnchorId(currentPage.anchors[0].id);
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [currentPage.id, currentPage.anchors]);

  // Keyboard shortcut Ctrl+K / Cmd+K for search modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchOpen]);

  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 30);
    } else {
      setSearchQuery('');
    }
  }, [searchOpen]);

  // Track active anchor on scroll
  useEffect(() => {
    const onScroll = () => {
      for (let i = currentPage.anchors.length - 1; i >= 0; i--) {
        const el = document.getElementById(currentPage.anchors[i].id);
        if (el && el.getBoundingClientRect().top <= 130) {
          setActiveAnchorId(currentPage.anchors[i].id);
          break;
        }
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [currentPage]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return DOC_PAGES;
    return DOC_PAGES.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.subtitle.toLowerCase().includes(q) ||
        p.group.toLowerCase().includes(q) ||
        p.keywords.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  const handleCopyCode = (id: string, text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleCopyPageMarkdown = () => {
    const md = `# ${currentPage.title}\n\n${currentPage.subtitle}\n\nURL: ${origin}/docs#${currentPage.id}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(md).catch(() => {});
    }
    setCopiedPage(true);
    setTimeout(() => setCopiedPage(false), 1800);
  };

  const selectPage = (id: string) => {
    setActivePageId(id);
    setMobileNavOpen(false);
    setSearchOpen(false);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#${id}`);
    }
  };

  const scrollToAnchor = (anchorId: string) => {
    setActiveAnchorId(anchorId);
    const el = document.getElementById(anchorId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const snippetHtml = `<script src="${origin}/widget.js" data-company="votre-slug" async></script>`;
  const snippetNextjs = `import Script from 'next/script';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>
        {children}
        <Script
          src="${origin}/widget.js"
          data-company="votre-slug"
          strategy="afterInteractive"
        />
      </body>
    </html>
  );
}`;
  const snippetCms = `<!-- WordPress (En-tête / Pied de page) ou Shopify (theme.liquid avant </body>) -->
<script src="${origin}/widget.js" data-company="votre-slug" async></script>`;

  const snippetSdk = `// Contrôler l'ouverture du widget
window.Zalisk?.('open');
window.Zalisk?.('close');
window.Zalisk?.('toggle');

// Pré-remplir le visiteur connecté (nom, e-mail, téléphone optionnel)
window.Zalisk?.('identify', {
  name: 'Claire Martin',
  email: 'claire.martin@exemple.com',
  phone: '+242 06 123 45 67',
});`;

  const snippetQueue = `<script>
  window.Zalisk = window.Zalisk || function () {
    (window.Zalisk.q = window.Zalisk.q || []).push(arguments);
  };
  window.Zalisk('identify', { name: 'Claire Martin', email: 'claire@exemple.com' });
</script>
<script src="${origin}/widget.js" data-company="votre-slug" async></script>`;

  return (
    <div className="min-h-screen bg-white text-neutral-900 flex">
      {/* 1. SIDEBAR GAUCHE FIXE (style Linear Docs) */}
      <aside
        className={`${
          mobileNavOpen
            ? 'fixed inset-y-0 left-0 z-50 w-[264px] bg-white shadow-2xl flex flex-col'
            : 'hidden'
        } lg:flex lg:sticky lg:top-0 lg:h-screen lg:w-[260px] shrink-0 flex-col border-r border-neutral-200/75 bg-white select-none`}
      >
        {/* Header sidebar */}
        <div className="h-14 px-4 flex items-center justify-between border-b border-neutral-200/70 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link href="/" className="flex items-center shrink-0" aria-label="Accueil Zalisk">
              <Logo size="sm" />
            </Link>
            <span className="text-[13.5px] font-medium text-neutral-500 truncate">Documents</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              title="Rechercher (Ctrl+K)"
              aria-label="Rechercher dans la documentation"
              className="w-7 h-7 rounded-md text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 flex items-center justify-center transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Fermer le menu"
              className="lg:hidden w-7 h-7 rounded-md text-neutral-400 hover:text-neutral-900 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation scrollable par groupes */}
        <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
          {GROUPS_ORDER.map((groupName) => {
            const pages = DOC_PAGES.filter((p) => p.group === groupName);
            return (
              <div key={groupName}>
                <p className="px-2.5 mb-2 text-[11.5px] font-medium text-neutral-400">
                  {groupName}
                </p>
                <ul className="space-y-0.5">
                  {pages.map((page) => {
                    const Icon = page.icon;
                    const active = page.id === currentPage.id;
                    if (page.isChild) {
                      return (
                        <li key={page.id} className="ml-[17px] pl-3.5 border-l border-neutral-200/90">
                          <button
                            type="button"
                            onClick={() => selectPage(page.id)}
                            className={`w-full text-left py-1.5 text-[13px] transition-colors cursor-pointer block ${
                              active
                                ? 'text-neutral-950 font-semibold'
                                : 'text-neutral-500 hover:text-neutral-900'
                            }`}
                          >
                            {page.title}
                          </button>
                        </li>
                      );
                    }
                    return (
                      <li key={page.id}>
                        <button
                          type="button"
                          onClick={() => selectPage(page.id)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-md text-[13px] flex items-center gap-2.5 transition-colors cursor-pointer ${
                            active
                              ? 'text-neutral-950 font-semibold'
                              : 'text-neutral-600 hover:text-neutral-950 hover:bg-neutral-50'
                          }`}
                        >
                          <Icon
                            className={`w-3.5 h-3.5 shrink-0 ${
                              active ? 'text-neutral-950' : 'text-neutral-400'
                            }`}
                          />
                          <span className="truncate">{page.title}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        {/* Pied de sidebar pinné (identique à la structure Linear) */}
        <div className="border-t border-neutral-200/70 px-3 py-3 space-y-0.5 shrink-0 bg-white">
          <button
            type="button"
            onClick={() => selectPage('guide-demarrage')}
            className={`w-full text-left px-2.5 py-1.5 rounded-md text-[12.5px] flex items-center gap-2.5 transition-colors cursor-pointer ${
              currentPage.group !== 'Développeurs'
                ? 'text-neutral-950 font-medium'
                : 'text-neutral-500 hover:text-neutral-900'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 text-neutral-400" />
            <span>Documents</span>
          </button>
          <button
            type="button"
            onClick={() => selectPage('widget-web')}
            className={`w-full text-left px-2.5 py-1.5 rounded-md text-[12.5px] flex items-center gap-2.5 transition-colors cursor-pointer ${
              currentPage.group === 'Développeurs'
                ? 'text-neutral-950 font-medium'
                : 'text-neutral-500 hover:text-neutral-900'
            }`}
          >
            <Terminal className="w-3.5 h-3.5 text-neutral-400" />
            <span>Développeurs</span>
          </button>
          <Link
            href="/app/settings?tab=widget"
            className="w-full text-left px-2.5 py-1.5 rounded-md text-[12.5px] text-neutral-500 hover:text-neutral-900 flex items-center gap-2.5 transition-colors"
          >
            <Sliders className="w-3.5 h-3.5 text-neutral-400" />
            <span>Configurer le Widget</span>
          </Link>
          <Link
            href="/entreprises"
            className="w-full text-left px-2.5 py-1.5 rounded-md text-[12.5px] text-neutral-500 hover:text-neutral-900 flex items-center gap-2.5 transition-colors"
          >
            <MessageCircle className="w-3.5 h-3.5 text-neutral-400" />
            <span>Contacter l&apos;assistance</span>
          </Link>
        </div>
      </aside>

      {/* Backdrop mobile */}
      {mobileNavOpen && (
        <div
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[1px] lg:hidden"
        />
      )}

      {/* 2. COLONNE PRINCIPALE (Topbar + Contenu + Sommaire droite) */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Topbar fine (56px) avec fil d'Ariane + Copier la page + S'inscrire */}
        <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-sm border-b border-neutral-200/70 px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0 text-[13px]">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Ouvrir le menu"
              className="lg:hidden p-1.5 -ml-1 rounded-md text-neutral-600 hover:bg-neutral-100 cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <span className="text-neutral-400 truncate">{currentPage.group}</span>
            <span className="text-neutral-300">/</span>
            <span className="text-neutral-900 font-medium truncate">{currentPage.title}</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyPageMarkdown}
              className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-neutral-200/90 text-[12px] font-medium text-neutral-600 hover:text-neutral-950 hover:bg-neutral-50 transition-colors cursor-pointer"
            >
              {copiedPage ? (
                <>
                  <Check className="w-3.5 h-3.5 text-neutral-900" />
                  <span className="text-neutral-900">Copié</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-neutral-400" />
                  <span>Copier la page</span>
                </>
              )}
            </button>

            <Link
              href="/register"
              className="h-8 px-3.5 rounded-full bg-neutral-950 hover:bg-[#0D1B3D] text-white text-[12.5px] font-medium inline-flex items-center transition-colors"
            >
              S&apos;inscrire
            </Link>
          </div>
        </header>

        {/* Corps 2 colonnes (Article centré + Sommaire droite) */}
        <div className="flex-1 flex justify-center px-5 sm:px-10 lg:px-14 py-12 gap-14">
          <article className="w-full max-w-[680px] min-w-0">
            {/* Titre & Intro */}
            <header className="space-y-3 mb-9">
              <h1 className="text-[30px] sm:text-[34px] font-semibold tracking-[-0.03em] text-neutral-950 leading-[1.15] font-display">
                {currentPage.title}
              </h1>
              <p className="text-[15.5px] text-neutral-500 leading-[1.65]">
                {currentPage.subtitle}
              </p>
            </header>

            {/* CONTENU PAR PAGE */}
            <div className="space-y-9 text-[14.5px] leading-[1.7] text-neutral-600">
              {currentPage.id === 'guide-demarrage' && (
                <>
                  {/* Visuel sobre façon Linear Library */}
                  <div className="rounded-2xl border border-neutral-200/80 bg-gradient-to-b from-[#FAFAFA] to-[#F2F2F4] p-7 sm:p-8">
                    <div className="flex items-center justify-between text-[12px] text-neutral-500 mb-6">
                      <span className="font-medium text-neutral-900">Zalisk Overview</span>
                      <span className="font-mono text-[11px]">Portail · Widget · IA · Pulse</span>
                    </div>
                    <div className="grid grid-cols-3 gap-3 text-center">
                      <div className="rounded-xl bg-white border border-neutral-200/80 p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                        <p className="text-[11px] font-mono text-neutral-400">01</p>
                        <p className="text-[13px] font-semibold text-neutral-900 mt-1">Client</p>
                        <p className="text-[11.5px] text-neutral-500 mt-0.5">Widget ou Portail SAV</p>
                      </div>
                      <div className="rounded-xl bg-white border border-neutral-200/80 p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                        <p className="text-[11px] font-mono text-neutral-400">02</p>
                        <p className="text-[13px] font-semibold text-neutral-900 mt-1">Agent IA</p>
                        <p className="text-[11.5px] text-neutral-500 mt-0.5">RAG, Vision &amp; Données</p>
                      </div>
                      <div className="rounded-xl bg-white border border-neutral-200/80 p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                        <p className="text-[11px] font-mono text-neutral-400">03</p>
                        <p className="text-[13px] font-semibold text-neutral-900 mt-1">Équipe &amp; Tickets</p>
                        <p className="text-[11.5px] text-neutral-500 mt-0.5">Pulse, Suivi &amp; Agence</p>
                      </div>
                    </div>
                  </div>

                  <section id="presentation" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Présentation générale
                    </h2>
                    <p>
                      Zalisk réunit votre guichet client public, un Widget Web intégrable en une ligne, un agent IA connecté à vos documents et données métier, la supervision spatiale{' '}
                      <strong className="font-medium text-neutral-900">Pulse</strong> et un suivi complet des tickets jusqu&apos;à la satisfaction client (CSAT).
                    </p>
                  </section>

                  <section id="creer-espace" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Créer votre espace de travail
                    </h2>
                    <p>
                      Depuis{' '}
                      <Link href="/register" className="text-neutral-950 underline underline-offset-4 decoration-neutral-300 hover:decoration-neutral-900">
                        la page d&apos;inscription
                      </Link>
                      , créez votre espace entreprise et renseignez vos coordonnées, horaires d&apos;ouverture et éventuelles agences physiques dans <strong>Paramètres</strong>.
                    </p>
                  </section>

                  <section id="connecter-connaissances" className="scroll-mt-20 space-y-2.5">
                    <h3 className="text-[16px] font-semibold text-neutral-900">
                      Alimenter vos connaissances
                    </h3>
                    <p>
                      Importez vos documents (PDF, DOCX, TXT) ou vos URLs dans l&apos;onglet <strong>Connaissances</strong>. L&apos;agent IA exploite immédiatement ces sources en plus de votre profil entreprise PostgreSQL.
                    </p>
                  </section>

                  <section id="ouvrir-guichet" className="scroll-mt-20 space-y-2.5">
                    <h3 className="text-[16px] font-semibold text-neutral-900">
                      Ouvrir votre guichet SAV
                    </h3>
                    <p>
                      Partagez votre lien public <code className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-800 text-[12.5px] font-mono">/entreprises/votre-slug</code> ou{' '}
                      <button
                        type="button"
                        onClick={() => selectPage('widget-web')}
                        className="text-neutral-950 underline underline-offset-4 decoration-neutral-300 hover:decoration-neutral-900 cursor-pointer"
                      >
                        installez le Widget Web
                      </button>{' '}
                      directement sur votre site existant.
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'concepts' && (
                <>
                  <section id="conversation-vs-ticket" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Conversation vs Ticket
                    </h2>
                    <p>
                      Une <strong>conversation</strong> est un échange continu entre un client et votre entreprise (demande d&apos;horaire, question produit, précision). Un <strong>ticket</strong> est un dossier opérationnel indépendant créé uniquement lorsqu&apos;une action ou un suivi est nécessaire (réclamation, panne, vérification paiement, passage en agence).
                    </p>
                    <p>
                      Une même conversation peut donner lieu à plusieurs tickets indépendants sans jamais perdre le fil de l&apos;échange.
                    </p>
                  </section>

                  <section id="isolation-multitenant" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Isolation par entreprise
                    </h2>
                    <p>
                      Chaque espace de travail est strictement cloisonné. Les documents RAG, conversations, tickets, notes internes et statistiques d&apos;une entreprise ne sont jamais visibles par un autre espace.
                    </p>
                  </section>

                  <section id="roles-equipe" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Rôles &amp; permissions
                    </h2>
                    <ul className="space-y-2 list-disc pl-5">
                      <li><strong className="text-neutral-900">OWNER / ADMIN</strong> : gestion complète du workspace, facturation, widget web, automatisation IA et délégations.</li>
                      <li><strong className="text-neutral-900">MANAGER</strong> : supervision globale dans Pulse, affectation des dossiers et accès aux Analytics ROI.</li>
                      <li><strong className="text-neutral-900">AGENT</strong> : traitement des conversations et tickets qui lui sont assignés ou partagés (<code className="font-mono text-[12px]">READ_ONLY</code> / <code className="font-mono text-[12px]">CONTRIBUTE</code>).</li>
                    </ul>
                  </section>
                </>
              )}

              {currentPage.id === 'agent-ia' && (
                <>
                  <section id="sources-ia" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Les 3 sources de vérité
                    </h2>
                    <ul className="space-y-2 list-disc pl-5">
                      <li><strong className="text-neutral-900">Données métier PostgreSQL</strong> : profil, horaires, agences actives et coordonnées officielles.</li>
                      <li><strong className="text-neutral-900">Base documentaire RAG</strong> : recherche hybride vectorielle et textuelle sur vos PDF, DOCX, TXT et URLs.</li>
                      <li><strong className="text-neutral-900">Analyse Vision</strong> : lecture des images et PDF envoyés par le client (les reçus de paiement ne sont jamais validés automatiquement sans contrôle humain).</li>
                    </ul>
                  </section>

                  <section id="copilote-vs-auto" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Copilote vs Automatisation contrôlée
                    </h2>
                    <p>
                      En mode <strong>Copilote</strong>, l&apos;IA rédige des réponses sourcées et propose des créations de tickets que le conseiller valide avant envoi. En mode <strong>Automatisation contrôlée</strong>, l&apos;IA répond directement aux questions documentées et passe immédiatement le relais à un conseiller dès qu&apos;une demande dépasse son périmètre.
                    </p>
                  </section>

                  <section id="garde-fous" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Garde-fous et transfert humain
                    </h2>
                    <p>
                      Un validateur anti-hallucination vérifie chaque affirmation commerciale (prix, délais, garanties, remises). En cas d&apos;absence de source ou de situation sensible, l&apos;IA interrompt son autonomie et transmet un résumé interne structuré au conseiller libre.
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'tickets-portail' && (
                <>
                  <section id="creation-ticket" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Proposition IA et validation
                    </h2>
                    <p>
                      Lorsque l&apos;IA détecte un problème nécessitant un suivi, elle prépare le titre, la description, la catégorie et la priorité. Un agent valide la création en un clic : une <strong>carte ticket vivante</strong> apparaît immédiatement dans la conversation du client.
                    </p>
                  </section>

                  <section id="portail-client" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Portail client <code className="font-mono text-[16px]">/suivi/[reference]</code>
                    </h2>
                    <p>
                      Sans créer de compte, le client accède à son dossier via un lien sécurisé par jeton. Il suit la progression, échange avec son conseiller, ajoute des pièces jointes, choisit une agence si besoin et consulte son QR code.
                    </p>
                  </section>

                  <section id="emails-csat" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      E-mails stylisés &amp; note CSAT
                    </h2>
                    <p>
                      À chaque étape clé (création, demande d&apos;information, résolution), un e-mail stylisé avec QR code intégré est envoyé via Resend. À la clôture, le client peut noter son expérience de 1 à 5 étoiles en un clic.
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'agences-qr' && (
                <>
                  <section id="parcours-agence" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Du chat au comptoir
                    </h2>
                    <p>
                      Pour les interventions physiques, le conseiller recommande un établissement. Le client peut conserver l&apos;agence proposée ou en sélectionner une autre parmi vos agences actives depuis son espace de suivi.
                    </p>
                  </section>
                  <section id="accueil-qr" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Enregistrement par QR code
                    </h2>
                    <p>
                      À son arrivée en agence, l&apos;équipe d&apos;accueil scanne le QR code ou saisit la référence du ticket pour enregistrer l&apos;arrivée et accéder immédiatement à tout l&apos;historique du dossier.
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'pulse-supervision' && (
                <>
                  <section id="workspace-vs-agent" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Pulse Workspace vs Espace Agent
                    </h2>
                    <p>
                      En <strong>Workspace</strong>, les superviseurs visualisent l&apos;activité collective, les agents disponibles, les urgences et peuvent attribuer une conversation par glisser-déposer. En <strong>Espace Agent</strong>, la constellation se recentre exclusivement sur les dossiers assignés et partagés avec le conseiller.
                    </p>
                  </section>
                  <section id="haut-volume" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Gestion des forts volumes
                    </h2>
                    <p>
                      Les dossiers résolus ou clôturés sont masqués par défaut (accessibles via <em>Terminés</em> ou la recherche). Au-delà des seuils de densité, Pulse regroupe automatiquement le surplus en grappes cliquables, place les conversations calmes (&gt;24h) en veille, bascule en points lumineux au dézoom macro et n&apos;affiche que la zone visible à l&apos;écran.
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'analytics-roi' && (
                <>
                  <section id="indicateurs-roi" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Indicateurs dirigeants
                    </h2>
                    <p>
                      Consultez sur 7, 30 ou 90 jours votre taux de résolution IA autonome, votre note CSAT moyenne, les temps de première réponse (IA vs Humain), la répartition Widget Web vs Portail public et la performance de chaque conseiller.
                    </p>
                  </section>
                  <section id="lacunes-connaissances" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Combler les lacunes IA
                    </h2>
                    <p>
                      Analytics identifie automatiquement les questions clients récurrentes où l&apos;IA a dû escalader faute de document. Cliquez sur <strong>Enrichir la base</strong> pour ajouter la réponse manquante et augmenter votre taux de résolution autonome.
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'widget-web' && (
                <>
                  <section id="installation-rapide" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Installation en 1 ligne
                    </h2>
                    <p>
                      Remplacez <code className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-800 text-[12.5px] font-mono">votre-slug</code> par l&apos;identifiant de votre entreprise (visible dans{' '}
                      <Link href="/app/settings?tab=widget" className="text-neutral-950 underline underline-offset-4 decoration-neutral-300 hover:decoration-neutral-900">
                        Paramètres → Widget Web
                      </Link>
                      ) et collez le code sur votre site :
                    </p>

                    {/* Onglets sobres façon Linear */}
                    <div className="flex items-center gap-5 border-b border-neutral-200/80 text-[12.5px] pt-1">
                      {(
                        [
                          { id: 'html', label: 'HTML' },
                          { id: 'nextjs', label: 'Next.js / React' },
                          { id: 'cms', label: 'WordPress / Shopify' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setWidgetTab(tab.id)}
                          className={`pb-2 border-b-[1.5px] transition-colors cursor-pointer ${
                            widgetTab === tab.id
                              ? 'border-neutral-950 text-neutral-950 font-medium'
                              : 'border-transparent text-neutral-400 hover:text-neutral-700'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <LinearCodeBlock
                      id={`widget-${widgetTab}`}
                      label={widgetTab === 'nextjs' ? 'app/layout.tsx' : 'index.html'}
                      code={
                        widgetTab === 'html'
                          ? snippetHtml
                          : widgetTab === 'nextjs'
                          ? snippetNextjs
                          : snippetCms
                      }
                      copiedId={copiedId}
                      onCopy={handleCopyCode}
                    />
                  </section>

                  <section id="attributs-html" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Attributs HTML optionnels
                    </h2>
                    <ul className="space-y-2 text-[13.5px] list-disc pl-5">
                      <li><code className="font-mono text-neutral-900">data-company</code> (obligatoire) — Slug public de votre espace Zalisk.</li>
                      <li><code className="font-mono text-neutral-900">data-position</code> — <code className="font-mono">&quot;right&quot;</code> ou <code className="font-mono">&quot;left&quot;</code> (surcharge la configuration du workspace).</li>
                      <li><code className="font-mono text-neutral-900">data-color</code> — Couleur hexadécimale d&apos;accent (ex. <code className="font-mono">&quot;#0D1B3D&quot;</code>).</li>
                    </ul>
                  </section>

                  <section id="fonctionnement-iframe" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Isolation &amp; transmission vers Zalisk
                    </h2>
                    <p>
                      Le script monte uniquement une bulle flottante et ouvre la conversation dans une <code className="font-mono text-[12.5px] text-neutral-800">&lt;iframe&gt;</code> isolée (<code className="font-mono text-[12.5px] text-neutral-800">/widget/[slug]</code>). Votre site hôte ne stocke aucune donnée : 100 % des échanges, réponses IA, pièces jointes et tickets remontent en temps réel dans votre espace Zalisk (canal <code className="font-mono text-[12.5px]">WEB_WIDGET</code>).
                    </p>
                  </section>
                </>
              )}

              {currentPage.id === 'sdk-javascript' && (
                <>
                  <section id="commandes-sdk" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Commandes disponibles
                    </h2>
                    <p>
                      Une fois <code className="font-mono text-[12.5px]">widget.js</code> chargé, l&apos;objet global <code className="font-mono text-[12.5px] text-neutral-900">window.Zalisk</code> permet de contrôler le widget depuis votre interface :
                    </p>
                    <LinearCodeBlock
                      id="sdk-main"
                      label="JavaScript"
                      code={snippetSdk}
                      copiedId={copiedId}
                      onCopy={handleCopyCode}
                    />
                  </section>

                  <section id="identifier-client" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Identifier un visiteur connecté
                    </h2>
                    <p>
                      Appeler <code className="font-mono text-[12.5px]">Zalisk(&apos;identify&apos;, &#123; name, email &#125;)</code> transmet de façon sécurisée le nom et l&apos;e-mail de votre utilisateur connecté au widget. Lorsqu&apos;un ticket est créé, l&apos;e-mail de suivi et le QR code partent immédiatement sans redemander ses coordonnées.
                    </p>
                  </section>

                  <section id="file-prechargement" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      File avant chargement asynchrone
                    </h2>
                    <p>
                      Si votre application appelle <code className="font-mono text-[12.5px]">identify</code> avant la fin du chargement asynchrone du script, utilisez cette amorce légère :
                    </p>
                    <LinearCodeBlock
                      id="sdk-queue"
                      label="HTML"
                      code={snippetQueue}
                      copiedId={copiedId}
                      onCopy={handleCopyCode}
                    />
                  </section>
                </>
              )}

              {currentPage.id === 'securite-domaines' && (
                <>
                  <section id="liste-blanche" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Liste blanche de domaines
                    </h2>
                    <p>
                      Par défaut, le widget fonctionne dès son installation afin de faciliter les tests et l&apos;intégration. Dès que vous renseignez au moins un domaine dans <strong>Paramètres → Widget Web</strong> (ex. <code className="font-mono text-[12.5px]">monsite.com</code> ou <code className="font-mono text-[12.5px]">*.monsite.com</code>), Zalisk valide strictement l&apos;origine côté serveur et rejette tout site non autorisé.
                    </p>
                  </section>

                  <section id="jeton-session" className="scroll-mt-20 space-y-3">
                    <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-neutral-950">
                      Jetons de session &amp; confidentialité
                    </h2>
                    <p>
                      Chaque conversation initiée depuis le widget reçoit un jeton cryptographique unique stocké dans l&apos;origine Zalisk. Aucune note interne, aucun dossier d&apos;un autre visiteur et aucune donnée d&apos;un autre workspace n&apos;est jamais accessible au site hôte.
                    </p>
                  </section>
                </>
              )}
            </div>

            {/* Navigation Précédent / Suivant sobre */}
            <footer className="mt-14 pt-6 border-t border-neutral-200/80 flex items-center justify-between gap-4">
              {prevPage ? (
                <button
                  type="button"
                  onClick={() => selectPage(prevPage.id)}
                  className="group text-left cursor-pointer"
                >
                  <span className="text-[11px] text-neutral-400 block">Précédent</span>
                  <span className="text-[13.5px] font-medium text-neutral-700 group-hover:text-neutral-950 inline-flex items-center gap-1.5 mt-0.5">
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>{prevPage.title}</span>
                  </span>
                </button>
              ) : (
                <div />
              )}

              {nextPage ? (
                <button
                  type="button"
                  onClick={() => selectPage(nextPage.id)}
                  className="group text-right cursor-pointer"
                >
                  <span className="text-[11px] text-neutral-400 block">Suivant</span>
                  <span className="text-[13.5px] font-medium text-neutral-700 group-hover:text-neutral-950 inline-flex items-center gap-1.5 mt-0.5">
                    <span>{nextPage.title}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </button>
              ) : (
                <div />
              )}
            </footer>
          </article>

          {/* 3. SOMMAIRE DROITE MINIMALISTE (style Linear) */}
          <aside className="hidden xl:block w-[210px] shrink-0">
            <div className="sticky top-24">
              <ul className="space-y-1.5 border-l border-neutral-200/75">
                {currentPage.anchors.map((a) => {
                  const active = activeAnchorId === a.id;
                  return (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => scrollToAnchor(a.id)}
                        className={`-ml-px block w-full text-left py-1 text-[12.5px] border-l-[1.5px] transition-colors cursor-pointer ${
                          a.indent ? 'pl-5' : 'pl-3.5'
                        } ${
                          active
                            ? 'border-neutral-950 text-neutral-950 font-medium'
                            : 'border-transparent text-neutral-400 hover:text-neutral-700'
                        }`}
                      >
                        {a.label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </aside>
        </div>
      </div>

      {/* MODALE DE RECHERCHE RAPIDE (Ctrl+K) */}
      {searchOpen && (
        <div
          onClick={() => setSearchOpen(false)}
          className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] flex items-start justify-center pt-[14vh] px-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-white border border-neutral-200 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center gap-2.5 px-4 h-12 border-b border-neutral-200/80">
              <Search className="w-4 h-4 text-neutral-400 shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher une page, le Widget, le SDK…"
                className="flex-1 text-[13.5px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none bg-transparent"
              />
              <kbd className="px-1.5 py-0.5 rounded bg-neutral-100 text-[10px] font-mono text-neutral-400">
                ESC
              </kbd>
            </div>
            <div className="max-h-72 overflow-y-auto p-2">
              {searchResults.length === 0 ? (
                <p className="py-8 text-center text-xs text-neutral-400">
                  Aucun résultat pour « {searchQuery} »
                </p>
              ) : (
                searchResults.map((p) => {
                  const Icon = p.icon;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectPage(p.id)}
                      className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-neutral-50 flex items-center gap-3 transition-colors cursor-pointer"
                    >
                      <Icon className="w-4 h-4 text-neutral-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-neutral-900 truncate">
                          {p.title}
                        </p>
                        <p className="text-[11.5px] text-neutral-400 truncate">{p.group}</p>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
