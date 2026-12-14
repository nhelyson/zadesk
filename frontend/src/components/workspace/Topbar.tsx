'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Menu,
  Search,
  LogOut,
  ChevronDown,
  ExternalLink,
  ShieldCheck,
  UserCheck,
  CreditCard,
  Eye,
  RotateCcw,
  Bell,
  BellRing,
  BellOff,
  MessageSquare,
  Layers,
  RefreshCw,
} from 'lucide-react';
import { useWorkspace } from './WorkspaceContext';
import { NotificationCenter } from './NotificationCenter';
import { authApi, agentApi } from '@/lib/api';
import {
  isWebPushSupported,
  getExistingPushSubscription,
  subscribeBrowserToPush,
  unsubscribeBrowserFromPush,
} from '@/lib/pushClient';

const routeTitleMap: Record<string, string> = {
  '/app': 'Conversations',
  '/app/onboarding': 'Configuration',
  '/app/conversations': 'Conversations',
  '/app/tickets': 'Demandes clients',
  '/app/customers': 'Clients',
  '/app/agents': 'Équipe & accès',
  '/app/agencies': 'Nos agences',
  '/app/ai': 'Automatisation',
  '/app/knowledge': 'Connaissances',
  '/app/whatsapp': 'Canal WhatsApp',
  '/app/control-center': 'Centre de contrôle',
  '/app/analytics': 'Statistiques',
  '/app/billing': 'Abonnement & Facturation',
  '/app/settings': 'Paramètres',
  '/app/agent/profile': 'Mon profil Agent',
  '/app/design-system': 'Design System',
};

export interface TopbarProps {
  activePathOverride?: string;
  onNavigate?: (href: string) => void;
}

export const Topbar: React.FC<TopbarProps> = ({ activePathOverride }) => {
  const currentPath = usePathname();
  const pathname = activePathOverride || currentPath;
  const router = useRouter();
  const {
    currentWorkspace,
    user,
    userRole,
    actualRole,
    isActualAdminOrOwner,
    setUserRole,
    setMobileSidebarOpen,
    setCommandPaletteOpen,
    sseStatus,
    badges,
    isMobileConversationThread,
  } = useWorkspace();

  const isConversationsRoute =
    pathname === '/app/conversations' || pathname?.startsWith('/app/conversations/');

  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();

  const [convViewMode, setConvViewMode] = useState<'classic' | 'pulse'>('classic');
  const [convStats, setConvStats] = useState<{
    openCount: number;
    unassignedCount: number;
    unreadCount: number;
  }>({ openCount: 0, unassignedCount: 0, unreadCount: 0 });

  const [pushSupported, setPushSupported] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushDenied, setPushDenied] = useState(false);

  const canManageBilling = userRole === 'OWNER' || userRole === 'ADMIN';
  const isAgentMode = userRole === 'AGENT';

  // Synchronise Messagerie / Pulse et compteurs uniquement sur la route Conversations (barre unique)
  useEffect(() => {
    if (!isConversationsRoute || typeof window === 'undefined') return;
    const syncFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      setConvViewMode(params.get('view') === 'pulse' ? 'pulse' : 'classic');
    };
    syncFromUrl();

    const onViewChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: 'classic' | 'pulse' }>).detail;
      if (detail?.view === 'pulse' || detail?.view === 'classic') {
        setConvViewMode(detail.view);
      } else {
        syncFromUrl();
      }
    };

    const onStatsUpdated = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          openCount?: number;
          unassignedCount?: number;
          unreadCount?: number;
        }>
      ).detail;
      if (!detail) return;
      setConvStats({
        openCount: Number(detail.openCount || 0),
        unassignedCount: Number(detail.unassignedCount || 0),
        unreadCount: Number(detail.unreadCount || 0),
      });
    };

    window.addEventListener('popstate', syncFromUrl);
    window.addEventListener('zalisk:conversations-view-changed', onViewChanged);
    window.addEventListener('zalisk:conversations-stats', onStatsUpdated);
    return () => {
      window.removeEventListener('popstate', syncFromUrl);
      window.removeEventListener('zalisk:conversations-view-changed', onViewChanged);
      window.removeEventListener('zalisk:conversations-stats', onStatsUpdated);
    };
  }, [isConversationsRoute]);

  const handleSwitchConversationsMode = (nextMode: 'classic' | 'pulse') => {
    setConvViewMode(nextMode);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (nextMode === 'pulse') {
        url.searchParams.set('view', 'pulse');
      } else {
        url.searchParams.delete('view');
      }
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      window.dispatchEvent(
        new CustomEvent('zalisk:conversations-view-changed', { detail: { view: nextMode } })
      );
    }
  };

  const handleTriggerConversationsRefresh = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('zalisk:conversations-refresh'));
    }
  };

  useEffect(() => {
    let active = true;
    if (!isWebPushSupported() || !currentWorkspace?.id) return;
    setPushSupported(true);
    setPushDenied(typeof Notification !== 'undefined' && Notification.permission === 'denied');

    (async () => {
      try {
        const existing = await getExistingPushSubscription();
        if (!active) return;
        if (existing) {
          const status = await agentApi
            .getPushStatus(currentWorkspace.id, existing.endpoint)
            .catch(() => null);
          if (active) setPushSubscribed(Boolean(status?.subscribed));
        } else if (active) {
          setPushSubscribed(false);
        }
      } catch {}
    })();

    return () => {
      active = false;
    };
  }, [currentWorkspace?.id]);

  const handleToggleAgentPush = async () => {
    if (!currentWorkspace?.id || pushLoading || !pushSupported) return;
    setPushLoading(true);
    try {
      if (pushSubscribed) {
        const endpoint = await unsubscribeBrowserFromPush();
        await agentApi.unsubscribePush(currentWorkspace.id, endpoint || undefined);
        setPushSubscribed(false);
      } else {
        const vapidKey = await agentApi.getPushVapidKey(currentWorkspace.id);
        if (!vapidKey) return;
        const { subscription, permission } = await subscribeBrowserToPush(vapidKey);
        if (permission === 'denied') {
          setPushDenied(true);
          return;
        }
        if (subscription) {
          await agentApi.subscribePush(currentWorkspace.id, subscription);
          setPushSubscribed(true);
          setPushDenied(false);
        }
      }
    } catch (err) {
      console.error('Push toggle error:', err);
    } finally {
      setPushLoading(false);
    }
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setProfileOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setProfileOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  const title = routeTitleMap[pathname] || 'Espace Entreprise';
  const displayedUnread = Math.max(convStats.unreadCount, badges.unreadConversationsCount || 0);

  const handleLogout = async () => {
    try {
      await authApi.logout();
    } catch {}
    router.push('/login');
  };

  return (
    <header
      className={`h-12 bg-[#FBFBFA] border-b border-[#E5E5E0] px-3.5 sm:px-5 items-center justify-between gap-3 sticky top-0 z-20 select-none shrink-0 ${
        isConversationsRoute && isMobileConversationThread && convViewMode === 'classic'
          ? 'hidden md:flex'
          : 'flex'
      }`}
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
    >
      {/* Gauche : Hamburger mobile + Switch unifié Messagerie/Pulse (sur Conversations) OU Titre (autres pages) */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(true)}
          className="md:hidden w-8 h-8 -ml-1 flex items-center justify-center text-[#4B5563] hover:text-[#0D1B3D] rounded-md hover:bg-[#F3F3EF] active:scale-95 transition-colors cursor-pointer touch-manipulation shrink-0"
          aria-label="Ouvrir le menu"
        >
          <Menu className="w-4 h-4" />
        </button>

        {isConversationsRoute ? (
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Switch unique Messagerie / Pulse intégré dans la navbar (supprime la double barre) */}
            <div
              role="tablist"
              aria-label="Mode d'affichage des conversations"
              className="inline-flex items-center p-0.5 rounded-lg bg-[#F3F3EF] border border-[#E5E5E0] shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={convViewMode === 'classic'}
                onClick={() => handleSwitchConversationsMode('classic')}
                className={`px-2.5 h-7 rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  convViewMode === 'classic'
                    ? 'bg-[#0D1B3D] text-white'
                    : 'text-[#4B5563] hover:text-[#0D1B3D]'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Messagerie</span>
                {displayedUnread > 0 && (
                  <span
                    className={`px-1.5 rounded text-[10px] font-semibold tabular-nums ${
                      convViewMode === 'classic'
                        ? 'bg-white/20 text-white'
                        : 'bg-[#0D1B3D] text-white'
                    }`}
                  >
                    {displayedUnread > 99 ? '99+' : displayedUnread}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={convViewMode === 'pulse'}
                onClick={() => handleSwitchConversationsMode('pulse')}
                className={`px-2.5 h-7 rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  convViewMode === 'pulse'
                    ? 'bg-[#0D1B3D] text-white'
                    : 'text-[#4B5563] hover:text-[#0D1B3D]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Pulse</span>
              </button>
            </div>

            {/* Contexte discret + volume réel */}
            <div className="hidden lg:flex items-center gap-2 text-[12px] text-[#6B7280] tabular-nums truncate">
              <span>
                {isAgentMode ? 'Espace Agent' : 'Workspace'}
              </span>
              <span className="text-[#D1D1CA]">·</span>
              <span>
                {convStats.openCount} ouverte{convStats.openCount > 1 ? 's' : ''}
              </span>
              {!isAgentMode && convStats.unassignedCount > 0 && (
                <>
                  <span className="text-[#D1D1CA]">·</span>
                  <span className="text-[#92400E] font-medium">
                    {convStats.unassignedCount} non assignée
                    {convStats.unassignedCount > 1 ? 's' : ''}
                  </span>
                </>
              )}
            </div>

            {currentWorkspace?.id && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 ${
                  sseStatus === 'connected'
                    ? 'bg-[#ECFDF5] border-[#D1FAE5] text-[#047857]'
                    : sseStatus === 'connecting'
                    ? 'bg-[#F3F3EF] border-[#E5E5E0] text-[#4B5563]'
                    : 'bg-[#FEFCE8] border-[#E5DFB0] text-[#713F12]'
                }`}
                title={
                  sseStatus === 'connected'
                    ? 'Synchronisation temps réel active'
                    : sseStatus === 'connecting'
                    ? 'Connexion au flux temps réel en cours'
                    : 'Flux temps réel en reconnexion'
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    sseStatus === 'connected'
                      ? 'bg-[#047857]'
                      : sseStatus === 'connecting'
                      ? 'bg-[#6B7280]'
                      : 'bg-amber-600'
                  }`}
                />
                <span className="hidden xl:inline">
                  {sseStatus === 'connected'
                    ? 'En direct'
                    : sseStatus === 'connecting'
                    ? 'Connexion…'
                    : 'Reconnexion'}
                </span>
              </span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="font-display text-[16px] font-semibold tracking-[-0.015em] text-[#0D1B3D] truncate">
              {title}
            </h1>

            {currentWorkspace?.id && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-md border shrink-0 ${
                  sseStatus === 'connected'
                    ? 'bg-[#ECFDF5] border-[#D1FAE5] text-[#047857]'
                    : sseStatus === 'connecting'
                    ? 'bg-[#F3F3EF] border-[#E5E5E0] text-[#4B5563]'
                    : 'bg-[#FEFCE8] border-[#E5DFB0] text-[#713F12]'
                }`}
                title={
                  sseStatus === 'connected'
                    ? 'Synchronisation temps réel active'
                    : sseStatus === 'connecting'
                    ? 'Connexion au flux temps réel en cours'
                    : 'Flux temps réel en reconnexion'
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    sseStatus === 'connected'
                      ? 'bg-[#047857]'
                      : sseStatus === 'connecting'
                      ? 'bg-[#6B7280]'
                      : 'bg-amber-600'
                  }`}
                />
                <span>
                  {sseStatus === 'connected'
                    ? 'En direct'
                    : sseStatus === 'connecting'
                    ? 'Connexion…'
                    : 'Reconnexion'}
                </span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Droite : Actualiser (sur Conversations) + Recherche globale + Notifications + Alertes bureau + Compte */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {isConversationsRoute && (
          <button
            type="button"
            onClick={handleTriggerConversationsRefresh}
            title="Actualiser les conversations"
            aria-label="Actualiser les conversations"
            className="h-8 w-8 rounded-md border border-[#E5E5E0] bg-white text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="h-8 px-2.5 lg:w-56 xl:w-68 rounded-md bg-white border border-[#D1D1CA] hover:border-[#0D1B3D]/50 text-[#4B5563] hover:text-[#0D1B3D] transition-colors flex items-center justify-between gap-2 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/20"
          title="Rechercher dans Zalisk (Ctrl+K)"
          aria-label="Rechercher dans Zalisk"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Search className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
            <span className="hidden lg:inline text-[12px] text-[#6B7280] truncate">
              Rechercher dans Zalisk…
            </span>
          </span>
          <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono text-[#6B7280] bg-[#FAFAF8] border border-[#E5E5E0] rounded shrink-0">
            Ctrl + K
          </kbd>
        </button>

        {currentWorkspace?.id && <NotificationCenter />}

        {pushSupported && currentWorkspace?.id && (
          <button
            type="button"
            onClick={handleToggleAgentPush}
            disabled={pushLoading}
            className={`relative h-8 px-2 rounded-md border transition-colors flex items-center gap-1.5 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/20 ${
              pushSubscribed
                ? 'bg-white border-[#D1D1CA] text-[#0D1B3D] hover:bg-[#F3F3EF]'
                : pushDenied
                ? 'bg-[#FAFAF8] border-[#E5E5E0] text-[#9CA3AF]'
                : 'bg-white border-[#E5E5E0] text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F3F3EF]'
            }`}
            title={
              pushDenied
                ? 'Notifications bloquées dans les paramètres du navigateur'
                : pushSubscribed
                ? 'Alertes bureau actives (même hors application) — cliquer pour désactiver'
                : 'Activer les alertes bureau pour recevoir les messages même hors de Zalisk'
            }
            aria-label="Activer ou désactiver les alertes bureau"
          >
            {pushDenied ? (
              <BellOff className="w-3.5 h-3.5 text-[#9CA3AF] shrink-0" />
            ) : pushSubscribed ? (
              <BellRing className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
            ) : (
              <Bell className="w-3.5 h-3.5 text-[#4B5563] shrink-0" />
            )}
            <span className="hidden 2xl:inline text-[11.5px] font-medium">
              {pushDenied ? 'Bloquées' : 'Alertes'}
            </span>
            {pushSubscribed && (
              <span className="w-1.5 h-1.5 rounded-full bg-[#047857] shrink-0" />
            )}
          </button>
        )}

        <div className="relative" ref={profileRef}>
          <button
            type="button"
            onClick={() => setProfileOpen(!profileOpen)}
            className="flex items-center gap-1.5 pl-1 pr-2 h-8 rounded-md bg-white border border-[#E5E5E0] hover:border-[#D1D1CA] hover:bg-[#F3F3EF] transition-colors text-left cursor-pointer touch-manipulation shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/20"
            aria-label="Menu profil utilisateur"
            aria-expanded={profileOpen}
          >
            <div className="w-5 h-5 rounded bg-[#0D1B3D] flex items-center justify-center text-white font-semibold text-[10px] shrink-0">
              {user?.firstName?.charAt(0)?.toUpperCase() ||
                user?.email?.charAt(0)?.toUpperCase() ||
                'U'}
            </div>
            <span className="hidden sm:inline text-[12px] font-medium text-[#0D1B3D] truncate max-w-[105px]">
              {user?.firstName || user?.email?.split('@')[0] || 'Profil'}
            </span>
            <ChevronDown
              className={`w-3 h-3 text-[#6B7280] hidden sm:block transition-transform duration-150 ${
                profileOpen ? 'rotate-180 text-[#0D1B3D]' : ''
              }`}
            />
          </button>

          <AnimatePresence>
            {profileOpen && (
              <motion.div
                key="topbar-profile-popover"
                initial={
                  prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -3 }
                }
                animate={
                  prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -2 }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { type: 'spring', bounce: 0, duration: 0.16 }
                }
                className="fixed inset-x-3 top-[54px] max-w-xs mx-auto sm:max-w-none sm:mx-0 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-1.5 sm:w-64 origin-top-right rounded-lg bg-white border border-[#E5E5E0] shadow-lg z-50 overflow-hidden divide-y divide-[#E5E5E0]"
              >
                <div className="p-3 bg-[#FAFAF8]">
                  <p className="text-xs font-semibold text-[#0D1B3D] truncate">
                    {user?.firstName
                      ? `${user.firstName} ${user.lastName || ''}`.trim()
                      : 'Utilisateur'}
                  </p>
                  <p className="text-[11px] text-[#4B5563] truncate">{user?.email}</p>
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#6B7280]">
                    <span className="font-semibold text-[#0D1B3D] uppercase">{userRole}</span>
                    <span>·</span>
                    <span className="truncate">{currentWorkspace?.name}</span>
                  </div>
                </div>

                {isActualAdminOrOwner && (
                  <div className="p-1.5 bg-white">
                    <button
                      type="button"
                      onClick={() => {
                        setUserRole(userRole === 'AGENT' ? actualRole : 'AGENT');
                        setProfileOpen(false);
                      }}
                      className={`w-full px-2.5 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer flex items-center justify-center gap-2 ${
                        userRole === 'AGENT'
                          ? 'bg-[#FEFCE8] text-[#713F12] border border-[#E5DFB0] hover:bg-amber-100/70'
                          : 'bg-[#FAFAF8] border border-[#E5E5E0] text-[#0D1B3D] hover:bg-[#F3F3EF]'
                      }`}
                    >
                      {userRole === 'AGENT' ? (
                        <>
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Quitter la vue Agent</span>
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5 text-[#4B5563]" />
                          <span>Tester la vue Agent</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                <div className="p-1.5 space-y-0.5">
                  <Link
                    href="/app/agent/profile"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium text-[#0D1B3D] hover:bg-[#F3F3EF] transition-colors"
                  >
                    <UserCheck className="w-3.5 h-3.5 text-[#4B5563]" />
                    <span>Mon profil Agent SAV</span>
                  </Link>
                  {canManageBilling && (
                    <Link
                      href="/app/billing"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium text-[#0D1B3D] hover:bg-[#F3F3EF] transition-colors"
                    >
                      <CreditCard className="w-3.5 h-3.5 text-[#4B5563]" />
                      <span>Abonnement & Facturation</span>
                    </Link>
                  )}
                  {isActualAdminOrOwner && (
                    <Link
                      href="/app/settings"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium text-[#0D1B3D] hover:bg-[#F3F3EF] transition-colors"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-[#4B5563]" />
                      <span>Paramètres</span>
                    </Link>
                  )}
                  {currentWorkspace?.slug && (
                    <a
                      href={`/entreprises/${currentWorkspace.slug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center justify-between px-2.5 py-2 rounded-md text-xs font-medium text-[#0D1B3D] hover:bg-[#F3F3EF] transition-colors"
                    >
                      <span>Guichet client public</span>
                      <ExternalLink className="w-3.5 h-3.5 text-[#6B7280]" />
                    </a>
                  )}
                </div>

                <div className="p-1.5">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-xs font-medium text-rose-700 hover:bg-rose-50 transition-colors text-left cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 text-rose-600" />
                    <span>Déconnexion</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </header>
  );
};

export default Topbar;
