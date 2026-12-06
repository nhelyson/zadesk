'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  LayoutDashboard,
  MessageSquare,
  FolderKanban,
  Users,
  UserCheck,
  Building2,
  Cpu,
  BookOpen,
  BarChart3,
  Settings,
  CreditCard,
  X,
  ShieldCheck,
  ExternalLink,
  Radar,
  ChevronLeft,
} from 'lucide-react';
import { useWorkspace } from './WorkspaceContext';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { Logo } from '@/components/ui/Logo';

interface NavItem {
  name: string;
  href: string;
  icon: React.ElementType;
  exact?: boolean;
}

interface NavSection {
  title?: string;
  items: NavItem[];
}

export interface SidebarProps {
  activePathOverride?: string;
  onNavigate?: (href: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ activePathOverride, onNavigate }) => {
  const currentPath = usePathname();
  const pathname = activePathOverride || currentPath;
  const prefersReducedMotion = useReducedMotion();

  const {
    currentWorkspace,
    userRole,
    canViewTeamActivity,
    badges,
    sidebarCollapsed,
    setSidebarCollapsed,
    mobileSidebarOpen,
    setMobileSidebarOpen,
  } = useWorkspace();

  const isAgent = userRole === 'AGENT';
  const canManageBilling = !isAgent && (userRole === 'OWNER' || userRole === 'ADMIN');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = window.localStorage.getItem('zalisk_sidebar_collapsed');
    if (saved === '1') setSidebarCollapsed(true);
  }, [setSidebarCollapsed]);

  const toggleCollapse = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('zalisk_sidebar_collapsed', next ? '1' : '0');
    }
  };

  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileSidebarOpen, setMobileSidebarOpen]);

  const managementSections: NavSection[] = [
    {
      items: [
        { name: "Vue d'ensemble", href: '/app', icon: LayoutDashboard, exact: true },
        { name: 'Conversations', href: '/app/conversations', icon: MessageSquare },
        { name: 'Demandes clients', href: '/app/tickets', icon: FolderKanban },
        { name: 'Clients', href: '/app/customers', icon: Users },
        ...(canViewTeamActivity
          ? [{ name: 'Centre de contrôle', href: '/app/control-center', icon: Radar }]
          : []),
      ],
    },
    {
      title: 'Organisation',
      items: [
        { name: 'Équipe & accès', href: '/app/agents', icon: UserCheck },
        { name: 'Nos agences', href: '/app/agencies', icon: Building2 },
        { name: 'Statistiques', href: '/app/analytics', icon: BarChart3 },
      ],
    },
    {
      title: 'Workspace',
      items: [
        { name: 'Paramètres', href: '/app/settings', icon: Settings },
        ...(canManageBilling
          ? [{ name: 'Facturation', href: '/app/billing', icon: CreditCard }]
          : []),
        { name: 'Connaissances', href: '/app/knowledge', icon: BookOpen },
        { name: 'Automatisation', href: '/app/ai', icon: Cpu },
      ],
    },
  ];

  const agentSections: NavSection[] = [
    {
      items: [
        { name: "Vue d'ensemble", href: '/app', icon: LayoutDashboard, exact: true },
        { name: 'Conversations', href: '/app/conversations', icon: MessageSquare },
        { name: 'Mes demandes', href: '/app/tickets', icon: FolderKanban },
        { name: 'Clients', href: '/app/customers', icon: Users },
      ],
    },
    {
      title: 'Compte',
      items: [{ name: 'Mon profil Agent', href: '/app/agent/profile', icon: ShieldCheck }],
    },
  ];

  const sections = isAgent ? agentSections : managementSections;

  const isActive = (item: NavItem) => {
    if (item.exact) return pathname === item.href;
    return pathname === item.href || pathname?.startsWith(item.href + '/');
  };

  const renderSidebarInner = (isMobileDrawer = false) => {
    const collapsed = !isMobileDrawer && sidebarCollapsed;

    return (
      <div className="flex flex-col h-full text-[#0D1B3D] select-none">
        {/* En-tête aligné sur l'axe optique de la Topbar — Logo + Sélecteur d'espace fusionnés */}
        <div
          className={`shrink-0 flex items-center ${
            isMobileDrawer
              ? 'h-[52px] border-b border-[#0D1B3D]/[0.07]'
              : 'h-[60px] pt-2'
          } ${collapsed ? 'px-2 justify-center' : 'px-3 justify-between gap-1.5'}`}
        >
          {!onNavigate ? (
            <WorkspaceSwitcher collapsed={collapsed} darkSurface={false} />
          ) : (
            <Link
              href="/app"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/app');
                setMobileSidebarOpen(false);
              }}
              className="flex items-center gap-2.5 px-1.5 min-w-0"
            >
              <Logo isDark={false} size="sm" showText={!collapsed} />
            </Link>
          )}

          {isMobileDrawer && (
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(false)}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#0D1B3D]/55 hover:text-[#0D1B3D] hover:bg-[#0D1B3D]/[0.06] cursor-pointer shrink-0"
              aria-label="Fermer le menu"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Navigation principale épurée (zéro badge décoratif, uniquement des compteurs réels) */}
        <nav
          aria-label="Navigation principale"
          className={`flex-1 overflow-y-auto overscroll-contain py-3 space-y-5 ${
            collapsed ? 'px-2' : 'px-2.5'
          }`}
        >
          {sections.map((section, sectionIdx) => (
            <div key={section.title || `section-${sectionIdx}`} className="space-y-0.5">
              {section.title &&
                (!collapsed ? (
                  <div className="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#0D1B3D]/42">
                    {section.title}
                  </div>
                ) : (
                  <div className="h-px bg-[#0D1B3D]/[0.08] mx-2 my-2" />
                ))}

              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item);
                  const isConversationsLink = item.href === '/app/conversations';
                  const isControlCenterLink = item.href === '/app/control-center';
                  const unreadConvCount = isConversationsLink ? badges.unreadConversationsCount : 0;
                  const ccAlertsCount =
                    isControlCenterLink && badges.controlCenter.allowed
                      ? badges.controlCenter.unacknowledgedAlertsCount
                      : 0;
                  const ccEventsCount =
                    isControlCenterLink && badges.controlCenter.allowed
                      ? badges.controlCenter.unseenEventsCount
                      : 0;

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      title={
                        collapsed
                          ? isControlCenterLink && (ccAlertsCount > 0 || ccEventsCount > 0)
                            ? `${item.name} (${ccAlertsCount} alerte(s), ${ccEventsCount} nouveau(x))`
                            : isConversationsLink && unreadConvCount > 0
                            ? `${item.name} (${unreadConvCount} non lue(s))`
                            : item.name
                          : undefined
                      }
                      onClick={(e) => {
                        if (onNavigate) {
                          e.preventDefault();
                          onNavigate(item.href);
                        }
                        setMobileSidebarOpen(false);
                      }}
                      className={`relative group flex items-center rounded-xl text-[13px] transition-colors duration-150 active:scale-[0.98] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/25 ${
                        collapsed
                          ? 'justify-center h-9 w-9 mx-auto'
                          : 'gap-2.5 px-2.5 min-h-[35px]'
                      } ${
                        active
                          ? 'text-[#0D1B3D] font-semibold'
                          : 'text-[#0D1B3D]/68 font-medium hover:bg-[#0D1B3D]/[0.048] hover:text-[#0D1B3D]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId={
                            isMobileDrawer
                              ? 'zalisk-sidebar-active-pill-mobile'
                              : 'zalisk-sidebar-active-pill'
                          }
                          transition={
                            prefersReducedMotion
                              ? { duration: 0.01 }
                              : { type: 'spring', bounce: 0, duration: 0.3 }
                          }
                          aria-hidden="true"
                          className="absolute inset-0 rounded-xl bg-white border border-[#0D1B3D]/[0.075] shadow-[0_1px_2px_rgba(13,27,61,0.06)]"
                        />
                      )}

                      <div className="relative z-10 shrink-0">
                        <Icon
                          className={`w-4 h-4 transition-colors ${
                            active ? 'text-[#0D1B3D]' : 'text-[#0D1B3D]/46 group-hover:text-[#0D1B3D]/85'
                          }`}
                        />
                        {collapsed && unreadConvCount > 0 && (
                          <span
                            aria-hidden="true"
                            className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-[#16A34A] ring-2 ring-[#F1F0EA]"
                          />
                        )}
                        {collapsed && (ccAlertsCount > 0 || ccEventsCount > 0) && (
                          <span
                            aria-hidden="true"
                            className={`absolute -top-1 -right-1 w-2 h-2 rounded-full ring-2 ring-[#F1F0EA] ${
                              ccAlertsCount > 0 ? 'bg-amber-500' : 'bg-[#0D1B3D]/55'
                            }`}
                          />
                        )}
                      </div>

                      {!collapsed && <span className="relative z-10 truncate flex-1">{item.name}</span>}

                      {/* Compteur réel Conversations non lues */}
                      {!collapsed && unreadConvCount > 0 && (
                        <span
                          className="relative z-10 min-w-[20px] h-[18px] px-1.5 rounded-full bg-[#16A34A] text-white text-[10px] font-bold tabular-nums inline-flex items-center justify-center shrink-0"
                          title={`${unreadConvCount} conversation${unreadConvCount > 1 ? 's' : ''} non lue${unreadConvCount > 1 ? 's' : ''}`}
                        >
                          {unreadConvCount > 99 ? '99+' : unreadConvCount}
                        </span>
                      )}

                      {/* Indicateurs réels Centre de contrôle : Alertes (ambre) vs Nouveaux événements */}
                      {!collapsed && (ccAlertsCount > 0 || ccEventsCount > 0) && (
                        <span className="relative z-10 inline-flex items-center gap-1 shrink-0">
                          {ccAlertsCount > 0 && (
                            <span
                              className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-amber-500 text-white text-[10px] font-bold tabular-nums inline-flex items-center justify-center"
                              title={`${ccAlertsCount} alerte${ccAlertsCount > 1 ? 's' : ''} nécessitant une intervention`}
                            >
                              {ccAlertsCount > 99 ? '99+' : ccAlertsCount}
                            </span>
                          )}
                          {ccEventsCount > 0 && (
                            <span
                              className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#0D1B3D]/[0.09] text-[#0D1B3D] text-[10px] font-semibold tabular-nums inline-flex items-center justify-center"
                              title={`${ccEventsCount} nouvel${ccEventsCount > 1 ? 's' : ''} événement${ccEventsCount > 1 ? 's' : ''} de supervision`}
                            >
                              {ccEventsCount > 99 ? '99+' : ccEventsCount}
                            </span>
                          )}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Pied minimaliste : uniquement le lien fonctionnel Guichet public */}
        {currentWorkspace?.slug && !isAgent && (
          <div className={`border-t border-[#0D1B3D]/[0.07] shrink-0 ${collapsed ? 'p-2 flex justify-center' : 'px-2.5 py-2.5'}`}>
            <a
              href={`/entreprises/${currentWorkspace.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              title="Ouvrir le guichet client public"
              onClick={() => setMobileSidebarOpen(false)}
              className={`flex items-center rounded-xl text-[#0D1B3D]/62 hover:text-[#0D1B3D] hover:bg-[#0D1B3D]/[0.05] transition-colors text-xs font-medium ${
                collapsed ? 'w-9 h-9 justify-center' : 'w-full justify-between px-2.5 h-8'
              }`}
            >
              {!collapsed && <span className="truncate">Guichet public</span>}
              <ExternalLink className="w-3.5 h-3.5 text-[#0D1B3D]/42 shrink-0" />
            </a>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <aside
        className={`relative hidden md:flex shrink-0 h-full zalisk-sidebar-alabaster flex-col z-30 overflow-visible transition-[width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          sidebarCollapsed ? 'w-[64px]' : 'w-[236px]'
        }`}
      >
        {renderSidebarInner(false)}

        {/* Bouton rétractable circulaire à cheval sur la jonction Topbar/Sidebar (dégage la courbe supérieure) */}
        {!onNavigate && (
          <button
            type="button"
            onClick={toggleCollapse}
            title={sidebarCollapsed ? 'Déplier la barre latérale' : 'Réduire la barre latérale'}
            aria-label={sidebarCollapsed ? 'Déplier la barre latérale' : 'Réduire la barre latérale'}
            aria-expanded={!sidebarCollapsed}
            className="absolute top-[46px] -right-3.5 z-40 w-7 h-7 rounded-full bg-white text-[#0D1B3D]/70 hover:text-[#0D1B3D] border border-[#0D1B3D]/[0.12] shadow-[0_2px_8px_rgba(13,27,61,0.10)] hover:bg-[#FAF9F6] hover:border-[#0D1B3D]/25 hover:scale-105 active:scale-95 transition-all flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30"
          >
            <ChevronLeft
              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                sidebarCollapsed ? 'rotate-180' : ''
              }`}
            />
          </button>
        )}
      </aside>

      <AnimatePresence>
        {mobileSidebarOpen && (
          <div
            className="fixed inset-0 z-50 md:hidden flex"
            role="dialog"
            aria-modal="true"
            aria-label="Menu de navigation"
          >
            <motion.div
              key="mobile-sidebar-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.2 }}
              className="fixed inset-0 bg-[#060B18]/45 backdrop-blur-[3px]"
              onClick={() => setMobileSidebarOpen(false)}
            />
            <motion.aside
              key="mobile-sidebar-sheet"
              initial={prefersReducedMotion ? { opacity: 0 } : { x: '-100%' }}
              animate={prefersReducedMotion ? { opacity: 1 } : { x: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { x: '-100%' }}
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : { type: 'spring', bounce: 0, duration: 0.32 }
              }
              className="relative w-[82vw] max-w-[280px] h-full zalisk-sidebar-alabaster border-r border-[#0D1B3D]/[0.09] shadow-2xl flex flex-col z-10"
              style={{
                paddingTop: 'env(safe-area-inset-top, 0px)',
                paddingBottom: 'env(safe-area-inset-bottom, 0px)',
              }}
            >
              {renderSidebarInner(true)}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};

export default Sidebar;
