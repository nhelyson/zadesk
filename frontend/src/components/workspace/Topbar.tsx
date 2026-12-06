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
  '/app': "Vue d'ensemble",
  '/app/onboarding': 'Configuration',
  '/app/conversations': 'Conversations',
  '/app/tickets': 'Demandes clients',
  '/app/customers': 'Clients',
  '/app/agents': 'Équipe & accès',
  '/app/agencies': 'Nos agences',
  '/app/ai': 'Automatisation',
  '/app/knowledge': 'Base de connaissances',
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
  } = useWorkspace();

  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();

  const [pushSupported, setPushSupported] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushDenied, setPushDenied] = useState(false);

  const canManageBilling = userRole === 'OWNER' || userRole === 'ADMIN';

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
          const status = await agentApi.getPushStatus(currentWorkspace.id, existing.endpoint).catch(() => null);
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

  const handleLogout = async () => {
    try {
      await authApi.logout();
    } catch {}
    router.push('/login');
  };

  return (
    <header
      className="h-[52px] zalisk-chrome-glass md:rounded-tl-[22px] px-3.5 sm:px-6 md:pl-6 flex items-center justify-between sticky top-0 z-20 select-none shrink-0"
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
    >
      {/* Gauche : Hamburger mobile + Titre optique */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(true)}
          className="md:hidden w-9 h-9 -ml-1 flex items-center justify-center text-slate-600 hover:text-[#0D1B3D] rounded-xl hover:bg-white/80 active:scale-95 transition-all cursor-pointer touch-manipulation shrink-0"
          aria-label="Ouvrir le menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-[15px] sm:text-[16px] font-bold tracking-[-0.022em] text-[#0D1B3D] truncate">
            {title}
          </h1>
          <span className="hidden sm:inline text-xs text-[#0D1B3D]/20">/</span>
          <span className="hidden sm:inline text-xs font-medium text-slate-500 truncate">
            {currentWorkspace?.name || 'Zalisk'}
          </span>
        </div>
      </div>

      {/* Droite : Notifications globales + Alertes bureau + Recherche rapide ⌘K + Menu utilisateur vitré */}
      <div className="flex items-center gap-2 shrink-0">
        {currentWorkspace?.id && <NotificationCenter />}

        {pushSupported && currentWorkspace?.id && (
          <button
            type="button"
            onClick={handleToggleAgentPush}
            disabled={pushLoading}
            className={`relative h-8 px-2.5 rounded-xl border transition-all active:scale-[0.97] flex items-center gap-1.5 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30 ${
              pushSubscribed
                ? 'bg-white/90 border-[#0D1B3D]/10 text-[#0D1B3D] shadow-[0_1px_2px_rgba(13,27,61,0.05)] hover:bg-white'
                : pushDenied
                ? 'bg-white/50 border-[#0D1B3D]/8 text-slate-400'
                : 'bg-white/65 border-[#0D1B3D]/8 text-slate-600 hover:text-[#0D1B3D] hover:bg-white'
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
              <BellOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            ) : pushSubscribed ? (
              <BellRing className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
            ) : (
              <Bell className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            )}
            <span className="hidden xl:inline text-xs font-medium">
              {pushDenied ? 'Bloquées' : pushSubscribed ? 'Alertes ON' : 'Alertes'}
            </span>
            {pushSubscribed && (
              <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="h-8 px-2.5 rounded-xl bg-white/75 border border-[#0D1B3D]/9 text-slate-500 hover:text-[#0D1B3D] hover:bg-white hover:border-[#0D1B3D]/16 shadow-[0_1px_2px_rgba(13,27,61,0.04)] active:scale-[0.97] transition-all flex items-center gap-2 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30"
          title="Recherche rapide (Ctrl+K)"
          aria-label="Recherche rapide"
        >
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="hidden lg:inline text-xs font-medium text-slate-500">
            Rechercher…
          </span>
          <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-medium text-slate-500 bg-[#F4F3EE] border border-[#0D1B3D]/8 rounded-md">
            ⌘K
          </kbd>
        </button>

        <div className="relative" ref={profileRef}>
          <button
            type="button"
            onClick={() => setProfileOpen(!profileOpen)}
            className="flex items-center gap-2 pl-1.5 pr-2.5 h-8 rounded-xl bg-white/80 border border-[#0D1B3D]/9 hover:bg-white hover:border-[#0D1B3D]/16 shadow-[0_1px_2px_rgba(13,27,61,0.04)] active:scale-[0.97] transition-all text-left cursor-pointer touch-manipulation shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30"
            aria-label="Menu profil utilisateur"
            aria-expanded={profileOpen}
          >
            <div className="relative shrink-0">
              <div className="w-5 h-5 rounded-full bg-[#0D1B3D] flex items-center justify-center text-white font-bold text-[10px]">
                {user?.firstName?.charAt(0)?.toUpperCase() ||
                  user?.email?.charAt(0)?.toUpperCase() ||
                  'U'}
              </div>
              <span className="absolute -bottom-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-[#22C55E] ring-1 ring-white" />
            </div>
            <span className="hidden sm:inline text-xs font-semibold text-[#0D1B3D] truncate max-w-[110px]">
              {user?.firstName || user?.email?.split('@')[0] || 'Profil'}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-400 hidden sm:block transition-transform duration-200 ${
                profileOpen ? 'rotate-180 text-[#0D1B3D]' : ''
              }`}
            />
          </button>

          <AnimatePresence>
            {profileOpen && (
              <motion.div
                key="topbar-profile-popover"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.95, y: -4 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: -3 }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { type: 'spring', bounce: 0, duration: 0.24 }
                }
                className="fixed inset-x-3 top-[60px] max-w-xs mx-auto sm:max-w-none sm:mx-0 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-64 origin-top-right rounded-2xl zalisk-popover-glass z-50 overflow-hidden divide-y divide-[#0D1B3D]/8"
              >
              <div className="p-3.5 bg-[#FAFAF8]">
                <p className="text-xs font-bold text-[#0D1B3D] truncate">
                  {user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : 'Utilisateur'}
                </p>
                <p className="text-[11px] text-slate-500 truncate">{user?.email}</p>
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-500">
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
                    className={`w-full px-3 min-h-[38px] rounded-lg text-xs font-medium transition-colors cursor-pointer flex items-center justify-center gap-2 ${
                      userRole === 'AGENT'
                        ? 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100/70'
                        : 'bg-[#FAFAF8] border border-[#E5E4DF] text-slate-700 hover:text-[#0D1B3D]'
                    }`}
                  >
                    {userRole === 'AGENT' ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Quitter la vue Agent</span>
                      </>
                    ) : (
                      <>
                        <Eye className="w-3.5 h-3.5 text-slate-400" />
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
                  className="flex items-center gap-2.5 px-2.5 min-h-[38px] rounded-lg text-xs font-medium text-slate-700 hover:text-[#0D1B3D] hover:bg-[#FAFAF8] transition-colors"
                >
                  <UserCheck className="w-4 h-4 text-slate-400" />
                  <span>Mon profil Agent SAV</span>
                </Link>
                {canManageBilling && (
                  <Link
                    href="/app/billing"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2.5 px-2.5 min-h-[38px] rounded-lg text-xs font-medium text-slate-700 hover:text-[#0D1B3D] hover:bg-[#FAFAF8] transition-colors"
                  >
                    <CreditCard className="w-4 h-4 text-slate-400" />
                    <span>Abonnement & Facturation</span>
                  </Link>
                )}
                {isActualAdminOrOwner && (
                  <Link
                    href="/app/settings"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center gap-2.5 px-2.5 min-h-[38px] rounded-lg text-xs font-medium text-slate-700 hover:text-[#0D1B3D] hover:bg-[#FAFAF8] transition-colors"
                  >
                    <ShieldCheck className="w-4 h-4 text-slate-400" />
                    <span>Paramètres</span>
                  </Link>
                )}
                {currentWorkspace?.slug && (
                  <a
                    href={`/entreprises/${currentWorkspace.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setProfileOpen(false)}
                    className="flex items-center justify-between px-2.5 min-h-[38px] rounded-lg text-xs font-medium text-[#0D1B3D] hover:bg-[#FAFAF8] transition-colors"
                  >
                    <span>Guichet client public</span>
                    <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                  </a>
                )}
              </div>

              <div className="p-1.5">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full flex items-center gap-2.5 px-2.5 min-h-[38px] rounded-xl text-xs font-medium text-rose-600 hover:bg-rose-50 transition-colors text-left cursor-pointer"
                >
                  <LogOut className="w-4 h-4 text-rose-600" />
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
