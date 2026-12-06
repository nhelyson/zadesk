"use client";

import React, { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Search,
  LayoutDashboard,
  MessageSquare,
  Ticket,
  Users,
  UserCheck,
  Building2,
  Cpu,
  BookOpen,
  MessageCircle,
  BarChart3,
  Settings,
  CreditCard,
  PlusCircle,
  ShieldCheck,
  Radar,
  X,
  ArrowRight,
} from "lucide-react";
import { useWorkspace } from "./WorkspaceContext";

interface CommandItem {
  id: string;
  category: "Navigation" | "Actions Rapides" | "Support & IA";
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  path?: string;
  action?: () => void;
}

export const CommandPalette = () => {
  const { commandPaletteOpen, setCommandPaletteOpen, userRole, canViewTeamActivity } = useWorkspace();
  const isAgent = userRole === "AGENT";
  const canManageBilling = !isAgent && (userRole === "OWNER" || userRole === "ADMIN");
  const canManageChannels = !isAgent && (userRole === "OWNER" || userRole === "ADMIN");
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (commandPaletteOpen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
      return () => {
        document.body.style.overflow = originalOverflow;
      };
    }
  }, [commandPaletteOpen]);

  const items: CommandItem[] = [
    // Navigation commune / adaptée au rôle
    {
      id: "nav-dash",
      category: "Navigation",
      title: "Vue d'ensemble",
      subtitle: "Métriques clés et demandes en cours",
      icon: <LayoutDashboard className="w-4 h-4 text-[#0D1B3D]" />,
      path: "/app",
    },
    {
      id: "nav-conv",
      category: "Navigation",
      title: isAgent ? "Mes conversations" : "Conversations",
      subtitle: isAgent ? "Échanges SAV qui vous sont confiés" : "Demandes issues de votre page publique",
      icon: <MessageSquare className="w-4 h-4 text-[#0D1B3D]" />,
      path: "/app/conversations",
    },
    {
      id: "nav-tck",
      category: "Navigation",
      title: isAgent ? "Dossiers assignés" : "Demandes clients",
      subtitle: "Continuité de service et suivi SAV",
      icon: <Ticket className="w-4 h-4 text-[#0D1B3D]" />,
      path: "/app/tickets",
    },
    {
      id: "nav-cust",
      category: "Navigation",
      title: "Clients",
      subtitle: "Fiches clients et historique unifié",
      icon: <Users className="w-4 h-4 text-[#0D1B3D]" />,
      path: "/app/customers",
    },
    ...(isAgent
      ? [
          {
            id: "nav-agent-profile",
            category: "Navigation" as const,
            title: "Mon profil Agent",
            subtitle: "Disponibilité, présence et notifications",
            icon: <ShieldCheck className="w-4 h-4 text-[#0D1B3D]" />,
            path: "/app/agent/profile",
          },
        ]
      : [
          {
            id: "nav-agents",
            category: "Navigation" as const,
            title: "Équipe & accès",
            subtitle: "Présence, disponibilité et compétences SAV",
            icon: <UserCheck className="w-4 h-4 text-[#0D1B3D]" />,
            path: "/app/agents",
          },
          {
            id: "nav-agencies",
            category: "Navigation" as const,
            title: "Nos agences",
            subtitle: "Boutiques, agences physiques et comptoirs SAV",
            icon: <Building2 className="w-4 h-4 text-[#0D1B3D]" />,
            path: "/app/agencies",
          },
          {
            id: "nav-kb",
            category: "Navigation" as const,
            title: "Base de connaissances",
            subtitle: "Articles FAQ, garanties et procédures",
            icon: <BookOpen className="w-4 h-4 text-[#0D1B3D]" />,
            path: "/app/knowledge",
          },
          {
            id: "nav-ai",
            category: "Navigation" as const,
            title: "Automatisation",
            subtitle: "Règles d'autonomie et d'escalade",
            icon: <Cpu className="w-4 h-4 text-[#0D1B3D]" />,
            path: "/app/ai",
          },
          {
            id: "nav-stats",
            category: "Navigation" as const,
            title: "Statistiques",
            subtitle: "Performances et motifs de réclamations",
            icon: <BarChart3 className="w-4 h-4 text-[#0D1B3D]" />,
            path: "/app/analytics",
          },
          ...(canViewTeamActivity
            ? [
                {
                  id: "nav-control-center",
                  category: "Navigation" as const,
                  title: "Centre de contrôle",
                  subtitle: "Supervision temps réel, équipe et alertes",
                  icon: <Radar className="w-4 h-4 text-[#0D1B3D]" />,
                  path: "/app/control-center",
                },
              ]
            : []),
          {
            id: "nav-settings",
            category: "Navigation" as const,
            title: "Paramètres",
            subtitle: "Coordonnées, horaires et profil",
            icon: <Settings className="w-4 h-4 text-slate-600" />,
            path: "/app/settings",
          },
        ]),
    ...(canManageChannels
      ? [
          {
            id: "nav-wa",
            category: "Navigation" as const,
            title: "Canal WhatsApp",
            subtitle: "Paramètres de synchronisation Meta",
            icon: <MessageCircle className="w-4 h-4 text-emerald-500" />,
            path: "/app/whatsapp",
          },
        ]
      : []),
    ...(canManageBilling
      ? [
          {
            id: "nav-billing",
            category: "Navigation" as const,
            title: "Abonnement & Facturation",
            subtitle: "Forfaits, quotas et renouvellement SasPay",
            icon: <CreditCard className="w-4 h-4 text-indigo-600" />,
            path: "/app/billing",
          },
        ]
      : []),

    // Actions Rapides
    ...(!isAgent
      ? [
          {
            id: "act-create-ws",
            category: "Actions Rapides" as const,
            title: "Créer un nouvel Espace de travail",
            subtitle: "Configurer une nouvelle entreprise ou filiale",
            icon: <PlusCircle className="w-4 h-4 text-emerald-600" />,
            action: () => {
              setCommandPaletteOpen(false);
              router.push("/app/onboarding");
            },
          },
        ]
      : []),
  ];

  const filteredItems = items.filter(
    (item) =>
      item.title.toLowerCase().includes(query.toLowerCase()) ||
      (item.subtitle && item.subtitle.toLowerCase().includes(query.toLowerCase())) ||
      item.category.toLowerCase().includes(query.toLowerCase())
  );

  const handleSelect = (item: CommandItem) => {
    setCommandPaletteOpen(false);
    if (item.action) {
      item.action();
    } else if (item.path) {
      router.push(item.path);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (filteredItems.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % filteredItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
    } else if (e.key === "Enter" && filteredItems[selectedIndex]) {
      e.preventDefault();
      handleSelect(filteredItems[selectedIndex]);
    }
  };

  return (
    <AnimatePresence>
      {commandPaletteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[10000] flex items-start justify-center px-3 sm:px-4"
          style={{ paddingTop: 'max(3rem, calc(env(safe-area-inset-top, 0px) + 1.5rem))' }}
        >
          <motion.div
            key="cmd-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.16 }}
            onClick={() => setCommandPaletteOpen(false)}
            aria-hidden="true"
            className="fixed inset-0 bg-[#0D1B3D]/32 backdrop-blur-[5px]"
          />
          <motion.div
            key="cmd-dialog"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: -8 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, scale: 1, y: 0 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.97, y: -4 }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { type: 'spring', bounce: 0, duration: 0.26 }
            }
            className="relative z-10 w-full max-w-xl max-h-[85dvh] flex flex-col rounded-2xl zalisk-popover-glass overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
          >
            {/* Search Header */}
            <div className="relative flex items-center px-4 border-b border-[#0D1B3D]/8 bg-white/60">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIndex(0);
                }}
                placeholder="Aller à une vue, un client ou une action… (Entrée)"
                className="w-full h-13 py-3.5 pl-3 pr-10 text-sm text-[#0D1B3D] placeholder:text-slate-400 bg-transparent focus:outline-none"
              />
              <button
                onClick={() => setCommandPaletteOpen(false)}
                className="w-7 h-7 flex items-center justify-center text-slate-400 hover:text-[#0D1B3D] hover:bg-[#F4F3EE] rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Results List */}
            <div className="max-h-80 overflow-y-auto overscroll-contain p-2 space-y-0.5">
              {filteredItems.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  Aucun résultat pour &ldquo;{query}&rdquo;.
                </div>
              ) : (
                filteredItems.map((item, idx) => {
                  const isSelected = idx === selectedIndex;
                  return (
                    <button
                      key={item.id}
                      onClick={() => handleSelect(item)}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition-colors active:scale-[0.99] cursor-pointer ${
                        isSelected
                          ? "bg-[#0D1B3D]/[0.06] text-[#0D1B3D]"
                          : "hover:bg-[#F4F3EE]/70 text-slate-700"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
                            isSelected
                              ? "bg-white border-[#0D1B3D]/14 shadow-[0_1px_3px_rgba(13,27,61,0.08)]"
                              : "bg-[#F8F7F3] border-[#0D1B3D]/7"
                          }`}
                        >
                          {item.icon}
                        </div>
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold truncate">{item.title}</p>
                          {item.subtitle && (
                            <p className="text-[11px] text-slate-500 truncate">{item.subtitle}</p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[10px] font-medium text-slate-400 px-2 py-0.5 rounded-full bg-white/80 border border-[#0D1B3D]/7">
                          {item.category}
                        </span>
                        {isSelected && <ArrowRight className="w-3.5 h-3.5 text-[#0D1B3D]" />}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Footer shortcuts hint */}
            <div className="px-4 py-2.5 bg-[#F8F7F3]/90 border-t border-[#0D1B3D]/8 flex items-center justify-between text-[11px] text-slate-500">
              <div className="flex items-center gap-2.5">
                <span>
                  Naviguer :{" "}
                  <kbd className="px-1.5 py-0.5 bg-white border border-[#0D1B3D]/10 rounded-md font-mono text-[10px]">
                    ↑
                  </kbd>{" "}
                  <kbd className="px-1.5 py-0.5 bg-white border border-[#0D1B3D]/10 rounded-md font-mono text-[10px]">
                    ↓
                  </kbd>
                </span>
                <span>
                  Valider :{" "}
                  <kbd className="px-1.5 py-0.5 bg-white border border-[#0D1B3D]/10 rounded-md font-mono text-[10px]">
                    Entrée
                  </kbd>
                </span>
              </div>
              <div>
                <kbd className="px-1.5 py-0.5 bg-white border border-[#0D1B3D]/10 rounded-md font-mono text-[10px]">
                  Échap
                </kbd>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default CommandPalette;

