'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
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
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  ChevronDown,
  LogOut,
  Eye,
  RotateCcw,
} from 'lucide-react';
import { useWorkspace } from './WorkspaceContext';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { Logo } from '@/components/ui/Logo';
import { authApi } from '@/lib/api';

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
  const router = useRouter();
  const pathname = activePathOverride || currentPath;
  const prefersReducedMotion = useReducedMotion();

  const {
    currentWorkspace,
    user,
    userRole,
    actualRole,
    isActualAdminOrOwner,
    setUserRole,
    canViewTeamActivity,
    badges,
    sidebarCollapsed,
    setSidebarCollapsed,
    mobileSidebarOpen,
    setMobileSidebarOpen,
    setCommandPaletteOpen,
  } = useWorkspace();

  const [activeConvView, setActiveConvView] = useState<'classic' | 'pulse'>('classic');
  const [convSubmenuOpen, setConvSubmenuOpen] = useState(true);
  const [footerProfileOpen, setFooterProfileOpen] = useState(false);
  const footerProfileRef = useRef<HTMLDivElement>(null);

  const isAgent = userRole === 'AGENT';
  const canManageBilling = !isAgent && (userRole === 'OWNER' || userRole === 'ADMIN');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = window.localStorage.getItem('zalisk_sidebar_collapsed');
    if (saved === '1') setSidebarCollapsed(true);
  }, [setSidebarCollapsed]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncViewFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const view = params.get('view') === 'pulse' ? 'pulse' : 'classic';
      setActiveConvView(view);
    };
    syncViewFromUrl();

    const handleCustomViewChange = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: 'classic' | 'pulse' }>).detail;
      if (detail?.view === 'pulse' || detail?.view === 'classic') {
        setActiveConvView(detail.view);
      } else {
        syncViewFromUrl();
      }
    };

    window.addEventListener('popstate', syncViewFromUrl);
    window.addEventListener('zalisk:conversations-view-changed', handleCustomViewChange);
    return () => {
      window.removeEventListener('popstate', syncViewFromUrl);
      window.removeEventListener('zalisk:conversations-view-changed', handleCustomViewChange);
    };
  }, [pathname]);

  useEffect(() => {
    if (!footerProfileOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (footerProfileRef.current && !footerProfileRef.current.contains(e.target as Node)) {
        setFooterProfileOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFooterProfileOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [footerProfileOpen]);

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

  const handleSelectConversationSubView = (
    e: React.MouseEvent,
    targetView: 'classic' | 'pulse'
  ) => {
    e.preventDefault();
    const targetHref =
      targetView === 'pulse' ? '/app/conversations?view=pulse' : '/app/conversations';
    setActiveConvView(targetView);
    if (onNavigate) {
      onNavigate(targetHref);
    } else {
      router.push(targetHref);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('zalisk:conversations-view-changed', { detail: { view: targetView } })
        );
      }
    }
    setMobileSidebarOpen(false);
  };

  const handleLogout = async () => {
    setFooterProfileOpen(false);
    try {
      await authApi.logout();
    } catch {}
    router.push('/login');
  };

  const managementSections: NavSection[] = [
    {
      items: [
        { name: 'Conversations', href: '/app/conversations', icon: MessageSquare },
        { name: 'Demandes clients', href: '/app/tickets', icon: FolderKanban },
        { name: 'Clients', href: '/app/customers', icon: Users },
      ],
    },
    {
      title: 'Opérations',
      items: [
        ...(canViewTeamActivity
          ? [{ name: 'Centre de contrôle', href: '/app/control-center', icon: Radar }]
          : []),
        { name: 'Connaissances', href: '/app/knowledge', icon: BookOpen },
        { name: 'Automatisation', href: '/app/ai', icon: Cpu },
        { name: 'Statistiques', href: '/app/analytics', icon: BarChart3 },
      ],
    },
    {
      title: 'Organisation',
      items: [
        { name: 'Équipe & accès', href: '/app/agents', icon: UserCheck },
        { name: 'Nos agences', href: '/app/agencies', icon: Building2 },
        ...(canManageBilling
          ? [{ name: 'Facturation', href: '/app/billing', icon: CreditCard }]
          : []),
        { name: 'Paramètres', href: '/app/settings', icon: Settings },
      ],
    },
  ];

  const agentSections: NavSection[] = [
    {
      items: [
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

  const userDisplayName = user?.firstName
    ? `${user.firstName} ${user.lastName || ''}`.trim()
    : user?.email?.split('@')[0] || 'Utilisateur';

  const userInitials = (() => {
    if (user?.firstName && user?.lastName) {
      return `${user.firstName.charAt(0)}${user.lastName.charAt(0)}`.toUpperCase();
    }
    if (user?.firstName) return user.firstName.slice(0, 2).toUpperCase();
    return (user?.email?.slice(0, 2) || 'U').toUpperCase();
  })();

  const renderSidebarInner = (isMobileDrawer = false) => {
    const collapsed = !isMobileDrawer && sidebarCollapsed;

    return (
      <div className="flex flex-col h-full bg-white text-[#111827] select-none">
        {/* En-tête blanc pur aligné au pixel près avec la Topbar (h-12) */}
        <div
          className={`shrink-0 h-12 border-b border-[#EAEAE6] flex items-center ${
            collapsed ? 'px-2 justify-center' : 'px-3 justify-between gap-1'
          }`}
        >
          {!onNavigate ? (
            <WorkspaceSwitcher collapsed={collapsed} darkSurface={false} />
          ) : (
            <Link
              href="/app/conversations"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/app/conversations');
                setMobileSidebarOpen(false);
              }}
              className="flex items-center gap-2.5 px-1 py-1 min-w-0"
            >
              <div className="w-8 h-8 rounded-lg bg-[#0D1B3D] flex items-center justify-center shrink-0">
                <Logo isDark={true} size="sm" showText={false} className="scale-[0.78]" />
              </div>
              {!collapsed && (
                <span className="font-display text-[14.5px] font-semibold text-[#111827] truncate">
                  Zalisk
                </span>
              )}
            </Link>
          )}

          {!isMobileDrawer && !collapsed && !onNavigate && (
            <button
              type="button"
              onClick={toggleCollapse}
              title="Réduire la barre latérale"
              aria-label="Réduire la barre latérale"
              aria-expanded={true}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#9CA3AF] hover:text-[#111827] hover:bg-[#F4F4F5] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/15"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}

          {isMobileDrawer && (
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(false)}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#6B7280] hover:text-[#111827] hover:bg-[#F4F4F5] cursor-pointer shrink-0"
              aria-label="Fermer le menu"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Barre de recherche rapide façon Untitled UI / Alenn.design */}
        {!onNavigate && (
          <div className={`shrink-0 ${collapsed ? 'px-2 pt-2.5 pb-1' : 'px-3 pt-2.5 pb-1'}`}>
            <button
              type="button"
              onClick={() => {
                setCommandPaletteOpen(true);
                setMobileSidebarOpen(false);
              }}
              aria-label="Recherche rapide"
              className={`group relative w-full flex items-center rounded-lg bg-[#F7F7F8] hover:bg-[#F1F1F3] border border-[#E6E6E9] text-[#6B7280] hover:text-[#111827] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/15 ${
                collapsed ? 'h-9 w-9 mx-auto justify-center' : 'justify-between px-2.5 h-8 text-[12.5px]'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Search className="w-3.5 h-3.5 text-[#9CA3AF] group-hover:text-[#4B5563] shrink-0" />
                {!collapsed && <span className="truncate">Rechercher…</span>}
              </span>
              {!collapsed && (
                <kbd className="text-[10px] font-mono text-[#9CA3AF] bg-white px-1.5 py-0.5 rounded border border-[#E5E7EB] shrink-0">
                  ⌘K
                </kbd>
              )}
              {collapsed && (
                <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-full ml-2.5 px-2.5 py-1 rounded-md bg-[#111827] text-white text-[11.5px] font-medium whitespace-nowrap shadow-md z-50">
                  Rechercher (⌘K)
                </span>
              )}
            </button>
          </div>
        )}

        {/* Navigation épurée — zéro scrollbar visible (`no-scrollbar`) et tooltips jamais coupés en mode réduit */}
        <nav
          aria-label="Navigation principale"
          className={`flex-1 min-h-0 overscroll-contain py-2 ${
            collapsed
              ? 'px-2 space-y-2 overflow-visible'
              : 'px-3 space-y-2 overflow-y-auto no-scrollbar'
          }`}
        >
          {sections.map((section, sectionIdx) => (
            <div
              key={section.title || `section-${sectionIdx}`}
              className={sectionIdx > 0 ? 'pt-2 border-t border-[#F0F0EE]' : ''}
            >
              {section.title &&
                (!collapsed ? (
                  <p className="px-2 pb-1 text-[11px] font-medium text-[#9CA3AF]">
                    {section.title}
                  </p>
                ) : (
                  <span className="sr-only">{section.title}</span>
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
                  const showConvSubmenu =
                    isConversationsLink && active && !collapsed && convSubmenuOpen;

                  return (
                    <div key={item.href}>
                      <div className="relative flex items-center">
                        <Link
                          href={item.href}
                          onClick={(e) => {
                            if (onNavigate) {
                              e.preventDefault();
                              onNavigate(item.href);
                            } else if (isConversationsLink && pathname === '/app/conversations') {
                              e.preventDefault();
                              handleSelectConversationSubView(e, 'classic');
                              return;
                            }
                            setMobileSidebarOpen(false);
                          }}
                          className={`group relative flex-1 flex items-center text-[13px] rounded-lg transition-colors duration-100 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/15 ${
                            collapsed
                              ? 'justify-center h-9 w-9 mx-auto'
                              : 'gap-2.5 px-2.5 h-[31px]'
                          } ${
                            active
                              ? 'bg-[#F4F4F5] text-[#0D1B3D] font-semibold'
                              : 'text-[#374151] font-medium hover:bg-[#F9FAFB] hover:text-[#111827]'
                          }`}
                        >
                          <div className="relative shrink-0">
                            <Icon
                              strokeWidth={active ? 2 : 1.75}
                              className={`w-[16px] h-[16px] transition-colors ${
                                active
                                  ? 'text-[#0D1B3D]'
                                  : 'text-[#6B7280] group-hover:text-[#111827]'
                              }`}
                            />
                            {collapsed && unreadConvCount > 0 && (
                              <span
                                aria-hidden="true"
                                className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#16A34A] ring-2 ring-white"
                              />
                            )}
                            {collapsed && (ccAlertsCount > 0 || ccEventsCount > 0) && (
                              <span
                                aria-hidden="true"
                                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-white ${
                                  ccAlertsCount > 0 ? 'bg-amber-500' : 'bg-[#0D1B3D]'
                                }`}
                              />
                            )}
                          </div>

                          {!collapsed && <span className="truncate flex-1">{item.name}</span>}

                          {/* Compteur non lus style Alenn.design (carré vert net) */}
                          {!collapsed && unreadConvCount > 0 && (
                            <span
                              className="min-w-[19px] h-[18px] px-1.5 rounded-[5px] bg-[#16A34A] text-white text-[10.5px] font-semibold tabular-nums inline-flex items-center justify-center shrink-0"
                              title={`${unreadConvCount} conversation${unreadConvCount > 1 ? 's' : ''} non lue${unreadConvCount > 1 ? 's' : ''}`}
                            >
                              {unreadConvCount > 99 ? '99+' : unreadConvCount}
                            </span>
                          )}

                          {/* Alertes & événements Centre de contrôle */}
                          {!collapsed && (ccAlertsCount > 0 || ccEventsCount > 0) && (
                            <span className="inline-flex items-center gap-1 shrink-0">
                              {ccAlertsCount > 0 && (
                                <span
                                  className="min-w-[18px] h-[18px] px-1.5 rounded-[5px] bg-amber-100 text-amber-900 text-[10.5px] font-semibold tabular-nums inline-flex items-center justify-center"
                                  title={`${ccAlertsCount} alerte${ccAlertsCount > 1 ? 's' : ''}`}
                                >
                                  {ccAlertsCount > 99 ? '99+' : ccAlertsCount}
                                </span>
                              )}
                              {ccEventsCount > 0 && (
                                <span
                                  className="min-w-[18px] h-[18px] px-1.5 rounded-[5px] bg-[#EFEFF1] text-[#374151] text-[10.5px] font-semibold tabular-nums inline-flex items-center justify-center"
                                  title={`${ccEventsCount} nouvel${ccEventsCount > 1 ? 's' : ''} événement${ccEventsCount > 1 ? 's' : ''}`}
                                >
                                  {ccEventsCount > 99 ? '99+' : ccEventsCount}
                                </span>
                              )}
                            </span>
                          )}

                          {/* Chevron accordéon discret sur Conversations quand actif (style Untitled UI) */}
                          {isConversationsLink && active && !collapsed && (
                            <span
                              role="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setConvSubmenuOpen((v) => !v);
                              }}
                              aria-label="Déplier ou replier les vues Conversations"
                              className="p-0.5 rounded text-[#6B7280] hover:text-[#111827] shrink-0"
                            >
                              <ChevronDown
                                className={`w-3.5 h-3.5 transition-transform duration-150 ${
                                  convSubmenuOpen ? 'rotate-180' : ''
                                }`}
                              />
                            </span>
                          )}

                          {/* Tooltip flottant sombre façon Alenn.design en mode réduit */}
                          {collapsed && (
                            <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-full ml-2.5 px-2.5 py-1 rounded-md bg-[#111827] text-white text-[11.5px] font-medium whitespace-nowrap shadow-md z-50">
                              {item.name}
                              {isConversationsLink && unreadConvCount > 0
                                ? ` (${unreadConvCount})`
                                : ''}
                            </span>
                          )}
                        </Link>
                      </div>

                      {/* Sous-vues Boîte partagée / Vue Pulse façon Untitled UI (• item actif sur fond doux) */}
                      {showConvSubmenu && (
                        <div className="mt-0.5 pl-4 space-y-0.5">
                          <a
                            href="/app/conversations"
                            onClick={(e) => handleSelectConversationSubView(e, 'classic')}
                            className={`flex items-center gap-2 px-2.5 h-[28px] rounded-lg text-[12.5px] transition-colors ${
                              activeConvView === 'classic'
                                ? 'bg-[#F4F4F5] text-[#0D1B3D] font-semibold'
                                : 'text-[#6B7280] font-medium hover:text-[#111827] hover:bg-[#F9FAFB]'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                activeConvView === 'classic' ? 'bg-[#0D1B3D]' : 'bg-transparent'
                              }`}
                            />
                            <span className="truncate">Boîte partagée</span>
                          </a>
                          <a
                            href="/app/conversations?view=pulse"
                            onClick={(e) => handleSelectConversationSubView(e, 'pulse')}
                            className={`flex items-center gap-2 px-2.5 h-[28px] rounded-lg text-[12.5px] transition-colors ${
                              activeConvView === 'pulse'
                                ? 'bg-[#F4F4F5] text-[#0D1B3D] font-semibold'
                                : 'text-[#6B7280] font-medium hover:text-[#111827] hover:bg-[#F9FAFB]'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                activeConvView === 'pulse' ? 'bg-[#047857]' : 'bg-transparent'
                              }`}
                            />
                            <span className="truncate">Vue Pulse</span>
                          </a>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Pied minimaliste : Déplier (si compact) + Guichet public + Carte profil utilisateur */}
        <div
          className={`border-t border-[#F0F0EE] shrink-0 ${
            collapsed ? 'p-2 flex flex-col items-center gap-1.5' : 'px-3 py-2 space-y-1'
          }`}
        >
          {!isMobileDrawer && collapsed && !onNavigate && (
            <button
              type="button"
              onClick={toggleCollapse}
              aria-label="Déplier la barre latérale"
              aria-expanded={false}
              className="group relative w-9 h-8 rounded-lg flex items-center justify-center text-[#6B7280] hover:text-[#111827] hover:bg-[#F4F4F5] transition-colors cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
              <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-full ml-2.5 px-2.5 py-1 rounded-md bg-[#111827] text-white text-[11.5px] font-medium whitespace-nowrap shadow-md z-50">
                Déplier le menu
              </span>
            </button>
          )}

          {currentWorkspace?.slug && !isAgent && (
            <a
              href={`/entreprises/${currentWorkspace.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMobileSidebarOpen(false)}
              className={`group relative flex items-center rounded-lg text-[#4B5563] hover:text-[#111827] hover:bg-[#F4F4F5] transition-colors text-[12.5px] font-medium ${
                collapsed ? 'w-9 h-8 justify-center' : 'w-full justify-between px-2.5 h-[30px]'
              }`}
            >
              {!collapsed && <span className="truncate">Guichet public</span>}
              <ExternalLink className="w-3.5 h-3.5 text-[#9CA3AF] group-hover:text-[#111827] shrink-0" />
              {collapsed && (
                <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-full ml-2.5 px-2.5 py-1 rounded-md bg-[#111827] text-white text-[11.5px] font-medium whitespace-nowrap shadow-md z-50">
                  Guichet public
                </span>
              )}
            </a>
          )}

          {/* Profil utilisateur bas de sidebar façon Alenn.design */}
          {!onNavigate && (
            <div className="relative w-full" ref={footerProfileRef}>
              <button
                type="button"
                onClick={() => setFooterProfileOpen((prev) => !prev)}
                aria-expanded={footerProfileOpen}
                aria-label="Menu compte utilisateur"
                className={`group relative w-full flex items-center rounded-lg hover:bg-[#F4F4F5] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/15 ${
                  collapsed ? 'justify-center h-9 w-9 mx-auto' : 'gap-2.5 px-1.5 py-1.5 text-left'
                }`}
              >
                <div className="w-8 h-8 rounded-lg bg-[#0D1B3D] text-white text-[11.5px] font-semibold flex items-center justify-center shrink-0">
                  {userInitials}
                </div>
                {!collapsed && (
                  <>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] font-semibold text-[#111827] truncate leading-tight">
                        {userDisplayName}
                      </p>
                      <p className="text-[11px] text-[#6B7280] truncate leading-tight mt-0.5">
                        {user?.email || 'Compte Zalisk'}
                      </p>
                    </div>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[#9CA3AF] shrink-0 transition-transform duration-150 ${
                        footerProfileOpen ? 'rotate-180 text-[#111827]' : ''
                      }`}
                    />
                  </>
                )}
                {collapsed && (
                  <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-full ml-2.5 px-2.5 py-1 rounded-md bg-[#111827] text-white text-[11.5px] font-medium whitespace-nowrap shadow-md z-50">
                    {userDisplayName}
                  </span>
                )}
              </button>

              <AnimatePresence>
                {footerProfileOpen && (
                  <motion.div
                    key="sidebar-footer-profile-menu"
                    initial={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, y: 4, scale: 0.98 }
                    }
                    animate={
                      prefersReducedMotion
                        ? { opacity: 1 }
                        : { opacity: 1, y: 0, scale: 1 }
                    }
                    exit={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, y: 4, scale: 0.98 }
                    }
                    transition={{ duration: prefersReducedMotion ? 0.01 : 0.14 }}
                    className={`absolute z-50 w-60 rounded-xl bg-white border border-[#E5E7EB] shadow-[0_12px_32px_-8px_rgba(13,27,61,0.14),0_2px_6px_rgba(13,27,61,0.04)] text-[#111827] overflow-hidden divide-y divide-[#F0F0EE] ${
                      collapsed ? 'left-full bottom-0 ml-2.5' : 'bottom-full left-0 mb-2'
                    }`}
                  >
                    <div className="px-3 py-2.5 bg-[#FAFAFA]">
                      <p className="text-[12.5px] font-semibold text-[#111827] truncate">
                        {userDisplayName}
                      </p>
                      <p className="text-[11px] text-[#6B7280] truncate">{user?.email}</p>
                    </div>

                    {isActualAdminOrOwner && (
                      <div className="p-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setUserRole(userRole === 'AGENT' ? actualRole : 'AGENT');
                            setFooterProfileOpen(false);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-lg text-[12px] font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                            userRole === 'AGENT'
                              ? 'bg-[#ECFDF5] text-[#047857]'
                              : 'text-[#374151] hover:bg-[#F4F4F5] hover:text-[#111827]'
                          }`}
                        >
                          {userRole === 'AGENT' ? (
                            <>
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>Quitter la vue Agent</span>
                            </>
                          ) : (
                            <>
                              <Eye className="w-3.5 h-3.5 text-[#6B7280]" />
                              <span>Tester la vue Agent</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    <div className="p-1.5 space-y-0.5">
                      <Link
                        href="/app/agent/profile"
                        onClick={() => {
                          setFooterProfileOpen(false);
                          setMobileSidebarOpen(false);
                        }}
                        className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12.5px] font-medium text-[#374151] hover:text-[#111827] hover:bg-[#F4F4F5] transition-colors"
                      >
                        <UserCheck className="w-3.5 h-3.5 text-[#6B7280]" />
                        <span>Mon profil Agent SAV</span>
                      </Link>
                      {isActualAdminOrOwner && (
                        <Link
                          href="/app/settings"
                          onClick={() => {
                            setFooterProfileOpen(false);
                            setMobileSidebarOpen(false);
                          }}
                          className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12.5px] font-medium text-[#374151] hover:text-[#111827] hover:bg-[#F4F4F5] transition-colors"
                        >
                          <Settings className="w-3.5 h-3.5 text-[#6B7280]" />
                          <span>Paramètres du compte</span>
                        </Link>
                      )}
                    </div>

                    <div className="p-1.5">
                      <button
                        type="button"
                        onClick={handleLogout}
                        className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12.5px] font-medium text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Déconnexion</span>
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <aside
        className={`relative hidden md:flex shrink-0 h-full bg-white border-r border-[#EAEAE6] flex-col z-30 overflow-visible transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          sidebarCollapsed ? 'w-[64px]' : 'w-[244px]'
        }`}
      >
        {renderSidebarInner(false)}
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
              className="fixed inset-0 bg-[#0D1B3D]/35 backdrop-blur-[2px]"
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
                  : { type: 'spring', bounce: 0, duration: 0.3 }
              }
              className="relative w-[82vw] max-w-[280px] h-full bg-white border-r border-[#EAEAE6] shadow-2xl flex flex-col z-10"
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
