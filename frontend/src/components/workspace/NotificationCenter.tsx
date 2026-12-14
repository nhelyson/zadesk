'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Bell,
  Bot,
  Check,
  CheckCheck,
  Hand,
  MessageSquare,
  Layers,
  FolderKanban,
  Radar,
  LifeBuoy,
  Share2,
  UserCheck,
  ShieldAlert,
  Inbox,
  Loader2,
  X,
} from 'lucide-react';
import { useWorkspace } from './WorkspaceContext';
import { agentApi } from '@/lib/api';
import { formatRelativeTimeFr } from '@/components/pulse/pulseState';
import type { WorkspaceNotificationItem } from '@/types/notifications';

function getNotificationIcon(item: WorkspaceNotificationItem) {
  if (item.category === 'CRITICAL_ALERT' || item.severity === 'CRITICAL') {
    return <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />;
  }
  if (item.category === 'CONTROL_CENTER') {
    return <Radar className="w-3.5 h-3.5 text-[#0D1B3D]" />;
  }
  if (item.category === 'AI_ACTIVITY') {
    return <Bot className="w-3.5 h-3.5 text-[#0D1B3D]" />;
  }
  if (item.category === 'TICKET') {
    return <FolderKanban className="w-3.5 h-3.5 text-[#0D1B3D]" />;
  }
  switch (item.type) {
    case 'AI_HANDOFF_PROPOSED':
    case 'AI_HANDOFF_REQUIRED':
    case 'AI_HUMAN_REQUESTED':
      return <Hand className="w-3.5 h-3.5 text-amber-600" />;
    case 'AI_HANDOFF_ACCEPTED':
    case 'AI_HUMAN_TAKEOVER':
      return <UserCheck className="w-3.5 h-3.5 text-[#15803D]" />;
    case 'AI_HANDOFF_DECLINED':
    case 'AI_HANDOFF_NO_CANDIDATE':
    case 'AI_WAITING_ASSIGNMENT':
      return <Inbox className="w-3.5 h-3.5 text-amber-600" />;
    case 'CONVERSATION_HELP_REQUESTED':
      return <LifeBuoy className="w-3.5 h-3.5 text-amber-600" />;
    case 'CONVERSATION_SHARED':
    case 'CONVERSATION_SHARE_REVOKED':
      return <Share2 className="w-3.5 h-3.5 text-[#0D1B3D]" />;
    case 'CONVERSATION_ASSIGNED':
    case 'CONVERSATION_REASSIGNED':
      return <UserCheck className="w-3.5 h-3.5 text-[#15803D]" />;
    case 'CONVERSATION_UNASSIGNED':
      return <Inbox className="w-3.5 h-3.5 text-amber-600" />;
    default:
      return <MessageSquare className="w-3.5 h-3.5 text-[#0D1B3D]" />;
  }
}

function getTypeLabel(item: WorkspaceNotificationItem): string {
  switch (item.type) {
    case 'AI_CONVERSATION_STARTED':
      return 'Activité IA · Démarrée';
    case 'AI_CONVERSATION_COMPLETED':
      return 'Activité IA · Terminée';
    case 'AI_HUMAN_REQUESTED':
      return 'Intervention · Client';
    case 'AI_HANDOFF_REQUIRED':
      return 'Intervention requise';
    case 'AI_HANDOFF_PROPOSED':
      return 'Pressenti · Reprise';
    case 'AI_HANDOFF_ACCEPTED':
      return 'Reprise acceptée';
    case 'AI_HANDOFF_DECLINED':
      return 'Reprise déclinée';
    case 'AI_WAITING_ASSIGNMENT':
      return 'File d’attente IA';
    case 'AI_HUMAN_TAKEOVER':
      return 'Reprise manuelle';
    case 'AI_SENSITIVE_ALERT':
      return 'Alerte sensible';
    case 'AI_HANDOFF_NO_CANDIDATE':
      return 'Alerte · Aucun candidat';
    case 'AI_HANDOFF_ERROR':
      return 'Alerte · Erreur transfert';
    case 'CONVERSATION_CREATED':
      return 'Pulse · Nouvelle conv.';
    case 'CONVERSATION_ASSIGNED':
      return 'Attribution';
    case 'CONVERSATION_REASSIGNED':
      return 'Transfert';
    case 'CONVERSATION_UNASSIGNED':
      return 'File d’attente';
    case 'CONVERSATION_SHARED':
      return 'Partage';
    case 'CONVERSATION_SHARE_REVOKED':
      return 'Partage retiré';
    case 'CONVERSATION_HELP_REQUESTED':
      return 'Assistance';
    case 'CONVERSATION_MESSAGE':
      return item.metadata?.isInternalNote ? 'Note interne' : 'Message';
    case 'TICKET_ASSIGNED':
    case 'TICKET_REASSIGNED':
    case 'TICKET_SHARED':
      return 'Demande client';
    case 'CONTROL_CENTER_ALERT':
      return 'Alerte supervision';
    case 'CONTROL_CENTER_EVENT':
      return 'Centre de contrôle';
    default:
      return 'Activité';
  }
}

export const NotificationCenter: React.FC = () => {
  const router = useRouter();
  const prefersReducedMotion = useReducedMotion();
  const {
    currentWorkspace,
    notifications,
    unreadNotificationsCount,
    notificationsLoading,
    notificationsHasMore,
    refreshNotifications,
    loadMoreNotifications,
    markNotificationRead,
    markAllNotificationsRead,
  } = useWorkspace();

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'intervention' | 'alerts' | 'ai'>('all');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [handledProposalIds, setHandledProposalIds] = useState<Record<string, 'accepted' | 'declined'>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const visibleItems = useMemo(() => {
    if (filter === 'unread') {
      return notifications.filter((n) => !n.isRead);
    }
    if (filter === 'intervention') {
      return notifications.filter(
        (n) =>
          n.category === 'HUMAN_INTERVENTION' ||
          n.type === 'CONVERSATION_HELP_REQUESTED' ||
          n.type === 'CONVERSATION_UNASSIGNED'
      );
    }
    if (filter === 'alerts') {
      return notifications.filter(
        (n) =>
          n.category === 'CRITICAL_ALERT' ||
          n.severity === 'CRITICAL' ||
          n.type === 'CONTROL_CENTER_ALERT'
      );
    }
    if (filter === 'ai') {
      return notifications.filter(
        (n) => n.category === 'AI_ACTIVITY' || String(n.type || '').startsWith('AI_')
      );
    }
    return notifications;
  }, [notifications, filter]);

  const handleProposalDecision = async (
    item: WorkspaceNotificationItem,
    decision: 'accept' | 'decline'
  ) => {
    if (!currentWorkspace?.id || !item.conversationId || actionBusyId) return;
    setActionBusyId(item.id);
    setActionError(null);
    try {
      if (decision === 'accept') {
        await agentApi.acceptHandoffProposal(currentWorkspace.id, item.conversationId);
        setHandledProposalIds((prev) => ({ ...prev, [item.id]: 'accepted' }));
        if (!item.isRead) void markNotificationRead(item.id);
        setOpen(false);
        router.push(`/app/conversations?id=${encodeURIComponent(item.conversationId)}`);
      } else {
        await agentApi.declineHandoffProposal(currentWorkspace.id, item.conversationId);
        setHandledProposalIds((prev) => ({ ...prev, [item.id]: 'declined' }));
        if (!item.isRead) void markNotificationRead(item.id);
      }
      void refreshNotifications();
    } catch (err: any) {
      setActionError(err?.message || 'Action impossible sur cette proposition.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      // Actualise la liste sans marquer automatiquement les notifications comme lues
      void refreshNotifications();
    }
  };

  const handleOpenNotification = async (item: WorkspaceNotificationItem, openPulse = false) => {
    setOpen(false);
    if (!item.isRead) {
      void markNotificationRead(item.id);
    }
    if (openPulse && item.pulseNodeId) {
      router.push(`/app/conversations?view=pulse&id=${encodeURIComponent(item.pulseNodeId)}`);
      return;
    }
    if (item.actionUrl) {
      router.push(item.actionUrl);
    }
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={handleToggle}
        className={`relative h-8 px-2.5 rounded-xl border transition-all active:scale-[0.97] flex items-center gap-1.5 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30 ${
          open
            ? 'bg-white border-[#0D1B3D]/20 text-[#0D1B3D] shadow-[0_1px_3px_rgba(13,27,61,0.08)]'
            : 'bg-white/75 border-[#0D1B3D]/9 text-slate-600 hover:text-[#0D1B3D] hover:bg-white'
        }`}
        aria-label={`Centre de notifications${
          unreadNotificationsCount > 0 ? ` (${unreadNotificationsCount} non lues)` : ''
        }`}
        aria-expanded={open}
        title="Notifications"
      >
        <Bell className="w-3.5 h-3.5 shrink-0" />
        {unreadNotificationsCount > 0 && (
          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#0D1B3D] text-white text-[10px] font-bold tabular-nums inline-flex items-center justify-center leading-none">
            {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            key="notification-center-popover"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: -6 }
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
                : { type: 'spring', bounce: 0, duration: 0.24 }
            }
            className="fixed inset-x-3 top-[60px] max-w-md mx-auto sm:max-w-none sm:mx-0 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[392px] origin-top-right rounded-2xl zalisk-popover-glass z-50 overflow-hidden flex flex-col max-h-[76dvh]"
          >
            {/* En-tête compact */}
            <div className="px-4 py-3 border-b border-[#0D1B3D]/8 bg-white/80 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13.5px] font-bold tracking-[-0.015em] text-[#0D1B3D]">
                  Notifications
                </span>
                {unreadNotificationsCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-[#F4F3EE] border border-[#0D1B3D]/8 text-[10.5px] font-semibold text-[#0D1B3D] tabular-nums">
                    {unreadNotificationsCount} non lue{unreadNotificationsCount > 1 ? 's' : ''}
                  </span>
                )}
              </div>

              {unreadNotificationsCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllNotificationsRead()}
                  className="text-[11px] font-semibold text-slate-500 hover:text-[#0D1B3D] inline-flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>Tout lire</span>
                </button>
              )}
            </div>

            {/* Filtres par catégorie opérationnelle */}
            <div className="px-3.5 py-2 border-b border-[#0D1B3D]/6 bg-[#F8F7F3]/75 flex items-center gap-1 overflow-x-auto shrink-0">
              {(
                [
                  { id: 'all', label: 'Toutes' },
                  { id: 'unread', label: 'Non lues' },
                  { id: 'intervention', label: 'Relais' },
                  { id: 'alerts', label: 'Alertes' },
                  { id: 'ai', label: 'IA' },
                ] as const
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`px-2 h-6 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-[#0D1B3D] border border-[#0D1B3D]/10 shadow-[0_1px_2px_rgba(13,27,61,0.06)]'
                        : 'text-slate-500 hover:text-[#0D1B3D]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {actionError && (
              <div className="px-4 py-2 bg-rose-50 border-b border-rose-200/70 text-[11px] text-rose-700 flex items-center justify-between gap-2 shrink-0">
                <span className="truncate">{actionError}</span>
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="text-rose-500 hover:text-rose-800 cursor-pointer"
                  aria-label="Fermer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}

            {/* Liste chronologique */}
            <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#0D1B3D]/6">
              {notificationsLoading && visibleItems.length === 0 ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-[#0D1B3D]" />
                  <span>Chargement…</span>
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="py-10 px-6 text-center space-y-1.5">
                  <div className="w-9 h-9 rounded-xl bg-[#F4F3EE] border border-[#0D1B3D]/8 text-slate-400 flex items-center justify-center mx-auto">
                    <Bell className="w-4 h-4" />
                  </div>
                  <p className="text-xs font-semibold text-[#0D1B3D]">
                    {filter === 'unread' ? 'Tout est à jour' : 'Aucune notification'}
                  </p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    {filter === 'unread'
                      ? 'Vous n’avez aucune notification non lue pour le moment.'
                      : 'Les activités importantes (Conversations, Pulse, Demandes, Centre de contrôle) apparaîtront ici en direct.'}
                  </p>
                </div>
              ) : (
                visibleItems.map((item) => (
                  <div
                    key={item.id}
                    className={`group px-4 py-3 transition-colors flex items-start gap-2.5 ${
                      item.isRead
                        ? 'bg-white/60 hover:bg-[#F7F6F1]'
                        : 'bg-[#0D1B3D]/[0.03] hover:bg-[#0D1B3D]/[0.055]'
                    }`}
                  >
                    <div
                      className={`w-7 h-7 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${
                        item.severity === 'CRITICAL'
                          ? 'bg-rose-50 border-rose-200'
                          : item.severity === 'WARNING'
                          ? 'bg-amber-50 border-amber-200'
                          : 'bg-white border-[#0D1B3D]/9'
                      }`}
                    >
                      {getNotificationIcon(item)}
                    </div>

                    <div className="flex-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenNotification(item, false)}
                        className="w-full text-left cursor-pointer focus:outline-none"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-slate-400 truncate">
                            {getTypeLabel(item)}
                            {item.actorName ? ` · ${item.actorName}` : ''}
                          </span>
                          <span className="text-[10.5px] text-slate-400 whitespace-nowrap tabular-nums shrink-0">
                            {formatRelativeTimeFr(item.createdAt)}
                          </span>
                        </div>

                        <p
                          className={`text-[12.5px] leading-snug mt-0.5 truncate ${
                            item.isRead ? 'font-medium text-slate-700' : 'font-bold text-[#0D1B3D]'
                          }`}
                        >
                          {item.title}
                        </p>

                        {item.body && (
                          <p className="text-[11.5px] text-slate-500 line-clamp-2 mt-0.5 leading-relaxed">
                            {item.body}
                          </p>
                        )}
                      </button>

                      {/* Actions contextuelles : Accepter/Refuser proposition + Ouvrir + Pulse + Marquer comme lue */}
                      <div className="flex items-center justify-between gap-2 mt-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {item.type === 'AI_HANDOFF_PROPOSED' &&
                            item.conversationId &&
                            !handledProposalIds[item.id] && (
                              <>
                                <button
                                  type="button"
                                  disabled={actionBusyId === item.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleProposalDecision(item, 'accept');
                                  }}
                                  className="px-2.5 h-6 rounded-md bg-[#0D1B3D] hover:bg-[#162854] text-white text-[10.5px] font-semibold cursor-pointer transition-colors disabled:opacity-50"
                                >
                                  Accepter
                                </button>
                                <button
                                  type="button"
                                  disabled={actionBusyId === item.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleProposalDecision(item, 'decline');
                                  }}
                                  className="px-2 h-6 rounded-md bg-white border border-[#0D1B3D]/15 hover:border-[#0D1B3D]/30 text-[10.5px] font-semibold text-slate-600 hover:text-[#0D1B3D] cursor-pointer transition-colors disabled:opacity-50"
                                >
                                  Refuser
                                </button>
                              </>
                            )}
                          {handledProposalIds[item.id] && (
                            <span className="text-[10.5px] font-semibold text-[#047857]">
                              {handledProposalIds[item.id] === 'accepted' ? 'Reprise acceptée' : 'Proposition déclinée'}
                            </span>
                          )}
                          {item.actionUrl && (
                            <button
                              type="button"
                              onClick={() => void handleOpenNotification(item, false)}
                              className="px-2 h-6 rounded-md bg-white border border-[#0D1B3D]/10 hover:border-[#0D1B3D]/25 text-[10.5px] font-semibold text-[#0D1B3D] cursor-pointer transition-colors"
                            >
                              Consulter
                            </button>
                          )}
                          {item.pulseNodeId && (
                            <button
                              type="button"
                              onClick={() => void handleOpenNotification(item, true)}
                              className="px-2 h-6 rounded-md bg-[#F4F3EE] hover:bg-[#EAE8E1] border border-[#0D1B3D]/8 text-[10.5px] font-semibold text-[#0D1B3D] inline-flex items-center gap-1 cursor-pointer transition-colors"
                            >
                              <Layers className="w-2.5 h-2.5" />
                              <span>Pulse</span>
                            </button>
                          )}
                        </div>

                        {!item.isRead && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void markNotificationRead(item.id);
                            }}
                            title="Marquer comme lue"
                            aria-label="Marquer comme lue"
                            className="inline-flex items-center gap-1 px-2 h-6 rounded-md text-[10.5px] font-medium text-slate-500 hover:text-[#0D1B3D] hover:bg-white cursor-pointer transition-colors"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]" />
                            <Check className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}

              {notificationsHasMore && filter === 'all' && (
                <div className="p-2.5 text-center bg-[#F8F7F3]/70">
                  <button
                    type="button"
                    onClick={() => void loadMoreNotifications()}
                    className="text-[11px] font-semibold text-[#0D1B3D] hover:underline cursor-pointer"
                  >
                    Charger plus de notifications
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
