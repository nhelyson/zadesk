'use client';

import React from 'react';
import {
  Search,
  RefreshCw,
  Mail,
  MessageSquare,
  X,
} from 'lucide-react';
import { AgentConversationItem } from '@/types/workspace';
import {
  getConversationPreview,
  getConversationLastTimestamp,
  formatRelativeTimeFr,
} from '@/components/pulse/pulseState';

export interface ConversationListPaneProps {
  conversations: AgentConversationItem[];
  activeConvId: string | null;
  loading: boolean;
  searchTerm: string;
  onSearchTermChange: (val: string) => void;
  filterStatus: string;
  onFilterStatusChange: (val: string) => void;
  convScope: 'default' | 'mine' | 'shared' | 'unassigned';
  onConvScopeChange: (val: 'default' | 'mine' | 'shared' | 'unassigned') => void;
  isSupervisor: boolean;
  rebalancing: boolean;
  onRebalanceQueue: () => void;
  getUnreadCount: (conv: AgentConversationItem) => number;
  onSelectConversation: (convId: string) => void;
  onMarkUnread?: (convId: string) => void;
  typingConversations: Record<string, { isTyping: boolean; customerName?: string }>;
  totalCountByFilter: {
    all: number;
    unread: number;
    active: number;
    waiting: number;
    resolved: number;
  };
}

function getAssignedAgentShortName(agent: AgentConversationItem['assignedAgent']): string | null {
  if (!agent) return null;
  const direct = [agent.firstName, agent.lastName].filter(Boolean).join(' ').trim();
  if (direct) return direct;
  if (agent.user) {
    const nested = [agent.user.firstName, agent.user.lastName].filter(Boolean).join(' ').trim();
    if (nested) return nested;
    return agent.user.email || null;
  }
  return agent.email || null;
}

function getCompactStatusMeta(status: string): { label: string; dotClass: string; textClass: string } {
  switch (status) {
    case 'WAITING_CUSTOMER':
      return { label: 'En attente', dotClass: 'bg-amber-500', textClass: 'text-amber-700' };
    case 'RESOLVED':
    case 'CLOSED':
      return { label: 'Résolue', dotClass: 'bg-slate-400', textClass: 'text-slate-500' };
    default:
      return { label: 'Active', dotClass: 'bg-emerald-500', textClass: 'text-slate-600' };
  }
}

export const ConversationListPane: React.FC<ConversationListPaneProps> = ({
  conversations,
  activeConvId,
  loading,
  searchTerm,
  onSearchTermChange,
  filterStatus,
  onFilterStatusChange,
  convScope,
  onConvScopeChange,
  isSupervisor,
  rebalancing,
  onRebalanceQueue,
  getUnreadCount,
  onSelectConversation,
  onMarkUnread,
  typingConversations,
  totalCountByFilter,
}) => {
  const statusFilters = [
    { id: 'ALL', label: 'Toutes', count: totalCountByFilter.all },
    { id: 'UNREAD', label: 'Non lues', count: totalCountByFilter.unread },
    { id: 'ACTIVE', label: 'Actives', count: totalCountByFilter.active },
    { id: 'WAITING_CUSTOMER', label: 'Attente', count: totalCountByFilter.waiting },
    { id: 'RESOLVED', label: 'Résolues', count: totalCountByFilter.resolved },
  ];

  const scopeItems = isSupervisor
    ? ([
        { id: 'default', label: 'Tout' },
        { id: 'mine', label: 'À moi' },
        { id: 'unassigned', label: 'File libre' },
        { id: 'shared', label: 'Partagées' },
      ] as const)
    : ([
        { id: 'default', label: 'Mes dossiers' },
        { id: 'shared', label: 'Partagées' },
      ] as const);

  return (
    <aside className="flex flex-col h-full min-h-0 bg-white border-r border-[#E5E4DF] select-none">
      {/* En-tête intégré : recherche + périmètre + filtres compacts */}
      <div className="px-3 pt-2.5 pb-2 border-b border-[#E5E4DF] space-y-2 shrink-0 bg-white">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => onSearchTermChange(e.target.value)}
              placeholder="Rechercher client, tél., #ticket…"
              aria-label="Rechercher une conversation"
              className="w-full h-8 pl-8 pr-7 bg-[#FAFAF8] border border-[#E5E4DF] rounded-lg text-xs text-[#0D1B3D] placeholder:text-slate-400 focus:outline-none focus:border-[#0D1B3D] focus:bg-white transition-colors"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => onSearchTermChange('')}
                aria-label="Effacer la recherche"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#0D1B3D] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {isSupervisor && (
            <button
              type="button"
              onClick={onRebalanceQueue}
              disabled={rebalancing}
              title="Rééquilibrer la file d'attente"
              aria-label="Rééquilibrer la file"
              className="h-8 w-8 shrink-0 rounded-lg border border-[#E5E4DF] bg-[#FAFAF8] hover:bg-[#F3F2EE] text-[#0D1B3D] flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rebalancing ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        {/* Périmètre de travail */}
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-[#E5E4DF]/70 pb-1.5">
          {scopeItems.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => onConvScopeChange(sc.id)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                convScope === sc.id
                  ? 'bg-[#0D1B3D] text-white font-semibold'
                  : 'text-slate-500 hover:text-[#0D1B3D] hover:bg-[#FAFAF8]'
              }`}
            >
              {sc.label}
            </button>
          ))}
        </div>

        {/* Filtres par statut (ligne sobre sans empilement) */}
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {statusFilters.map((st) => {
            const active = filterStatus === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => onFilterStatusChange(st.id)}
                className={`px-2 py-0.5 rounded-md text-[11px] whitespace-nowrap inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#F3F2EE] text-[#0D1B3D] font-semibold'
                    : 'text-slate-500 hover:text-[#0D1B3D] hover:bg-[#FAFAF8]'
                }`}
              >
                <span>{st.label}</span>
                {st.count > 0 && (
                  <span
                    className={`tabular-nums text-[10px] ${
                      st.id === 'UNREAD' && st.count > 0
                        ? 'px-1.5 rounded-full bg-[#22C55E] text-white font-bold'
                        : active
                        ? 'text-[#0D1B3D]'
                        : 'text-slate-400'
                    }`}
                  >
                    {st.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Liste continue des conversations */}
      <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#E5E4DF]/60 pb-16 md:pb-0">
        {loading && conversations.length === 0 ? (
          <div className="p-3 space-y-3">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="animate-pulse flex items-center gap-3 py-1.5">
                <div className="w-9 h-9 rounded-full bg-slate-200 shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3 bg-slate-200 rounded w-1/2" />
                  <div className="h-2.5 bg-slate-100 rounded w-4/5" />
                </div>
              </div>
            ))}
          </div>
        ) : conversations.length === 0 ? (
          <div className="py-16 px-4 text-center space-y-2">
            <div className="w-9 h-9 rounded-full bg-[#FAFAF8] border border-[#E5E4DF] text-slate-400 flex items-center justify-center mx-auto">
              <MessageSquare className="w-4 h-4" />
            </div>
            <p className="text-xs font-semibold text-[#0D1B3D]">Aucune conversation</p>
            <p className="text-[11px] text-slate-500">
              {searchTerm
                ? 'Aucun résultat pour cette recherche.'
                : 'Aucune discussion dans cette vue.'}
            </p>
          </div>
        ) : (
          conversations.map((conv) => {
            const isSelected = conv.id === activeConvId;
            const unread = getUnreadCount(conv);
            const isTyping = Boolean(typingConversations[conv.id]?.isTyping);
            const preview = getConversationPreview(conv);
            const lastTs = getConversationLastTimestamp(conv);
            const assigneeName = getAssignedAgentShortName(conv.assignedAgent);
            const ticketRef = conv.ticket?.reference || conv.tickets?.[0]?.reference;
            const statusMeta = getCompactStatusMeta(conv.status);
            const initial = (conv.customerName || 'C').charAt(0).toUpperCase();

            return (
              <div
                key={conv.id}
                onClick={() => onSelectConversation(conv.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectConversation(conv.id);
                  }
                }}
                className={`group relative px-3 py-2.5 flex items-start gap-2.5 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[#F3F2EE] border-l-[3px] border-l-[#0D1B3D]'
                    : unread > 0
                    ? 'bg-emerald-50/30 hover:bg-[#FAFAF8] border-l-[3px] border-l-[#22C55E]'
                    : 'bg-white hover:bg-[#FAFAF8] border-l-[3px] border-l-transparent'
                }`}
              >
                {/* Avatar compact */}
                <div className="relative shrink-0 mt-0.5">
                  <div
                    className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold ${
                      isSelected
                        ? 'bg-[#0D1B3D] text-white'
                        : unread > 0
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-[#F3F2EE] text-[#0D1B3D]'
                    }`}
                  >
                    {initial}
                  </div>
                  {isTyping ? (
                    <span
                      title="Le client écrit…"
                      className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-emerald-500 border-2 border-white"
                    />
                  ) : unread > 0 ? (
                    <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#22C55E] border-2 border-white" />
                  ) : null}
                </div>

                {/* Contenu dense 3 lignes */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[13px] truncate ${
                        unread > 0 || isSelected
                          ? 'font-bold text-[#0D1B3D]'
                          : 'font-semibold text-[#0D1B3D]'
                      }`}
                    >
                      {conv.customerName}
                    </span>
                    <span
                      className={`text-[10.5px] shrink-0 tabular-nums ${
                        unread > 0 ? 'text-emerald-700 font-semibold' : 'text-slate-400'
                      }`}
                    >
                      {lastTs ? formatRelativeTimeFr(lastTs) : ''}
                    </span>
                  </div>

                  {/* Dernier message ou frappe temps réel */}
                  <div className="flex items-center justify-between gap-2">
                    {isTyping ? (
                      <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5 truncate">
                        <span className="inline-flex gap-0.5" aria-hidden="true">
                          <span className="w-1 h-1 rounded-full bg-emerald-600 animate-bounce [animation-delay:-0.25s]" />
                          <span className="w-1 h-1 rounded-full bg-emerald-600 animate-bounce [animation-delay:-0.12s]" />
                          <span className="w-1 h-1 rounded-full bg-emerald-600 animate-bounce" />
                        </span>
                        <span>Le client écrit…</span>
                      </p>
                    ) : (
                      <p
                        className={`text-xs truncate ${
                          unread > 0 ? 'font-medium text-[#0D1B3D]' : 'text-slate-500'
                        }`}
                      >
                        {preview || 'Aucun message'}
                      </p>
                    )}

                    <div className="flex items-center gap-1 shrink-0">
                      {unread > 0 ? (
                        <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#22C55E] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                          {unread > 99 ? '99+' : unread}
                        </span>
                      ) : (
                        onMarkUnread && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onMarkUnread(conv.id);
                            }}
                            title="Marquer comme non lue"
                            aria-label="Marquer comme non lue"
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-slate-400 hover:text-[#0D1B3D] transition-opacity cursor-pointer"
                          >
                            <Mail className="w-3 h-3" />
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {/* Ligne méta sobre (sans empilement de badges) */}
                  <div className="flex items-center gap-2 text-[10.5px] text-slate-500 truncate pt-0.5">
                    <span className={`inline-flex items-center gap-1 shrink-0 ${statusMeta.textClass}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass}`} />
                      <span>{statusMeta.label}</span>
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className={`truncate ${assigneeName ? 'text-slate-500' : 'text-amber-700 font-medium'}`}>
                      {assigneeName || 'Non attribuée'}
                    </span>
                    {ticketRef && (
                      <>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono text-slate-500 shrink-0">{ticketRef}</span>
                      </>
                    )}
                    {conv.isShared && (
                      <>
                        <span className="text-slate-300">·</span>
                        <span className="text-indigo-600 font-medium shrink-0">Partagée</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
