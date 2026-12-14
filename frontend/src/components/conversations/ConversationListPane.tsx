'use client';

import React from 'react';
import {
  Search,
  RefreshCw,
  Mail,
  MessageSquare,
  X,
  RotateCcw,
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
  convScope: 'default' | 'mine' | 'shared' | 'unassigned' | 'ai';
  onConvScopeChange: (val: 'default' | 'mine' | 'shared' | 'unassigned' | 'ai') => void;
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

function getInitials(name?: string | null): string {
  const clean = (name || 'Client').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function getCompactStatusMeta(status: string): { label: string; dotClass: string; textClass: string } {
  switch (status) {
    case 'WAITING_CUSTOMER':
      return { label: 'En attente', dotClass: 'bg-amber-500', textClass: 'text-[#713F12]' };
    case 'RESOLVED':
    case 'CLOSED':
      return { label: 'Résolue', dotClass: 'bg-[#9CA3AF]', textClass: 'text-[#6B7280]' };
    default:
      return { label: 'Ouverte', dotClass: 'bg-[#047857]', textClass: 'text-[#4B5563]' };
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
  const scopeItems = isSupervisor
    ? ([
        { id: 'default', label: 'Toutes' },
        { id: 'ai', label: 'IA' },
        { id: 'mine', label: 'À moi' },
        { id: 'unassigned', label: 'File libre' },
        { id: 'shared', label: 'Partagées' },
      ] as const)
    : ([
        { id: 'default', label: 'Mes dossiers' },
        { id: 'ai', label: 'IA' },
        { id: 'shared', label: 'Partagées' },
      ] as const);

  const hasActiveFilter = Boolean(
    searchTerm.trim() || filterStatus !== 'ALL' || convScope !== 'default'
  );

  return (
    <aside className="flex flex-col h-full min-h-0 bg-[#FBFBFA] border-r border-[#E5E5E0] select-none">
      {/* En-tête de filtre sobre (façon Stitch / Linear) */}
      <div className="p-3 border-b border-[#E5E5E0] space-y-2.5 shrink-0 bg-[#FBFBFA]">
        {/* Recherche locale dans les conversations + Rééquilibrage superviseur */}
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#6B7280] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => onSearchTermChange(e.target.value)}
              placeholder="Client, tél., #ticket…"
              aria-label="Filtrer les conversations"
              className="w-full h-8 pl-8 pr-7 bg-white border border-[#D1D1CA] rounded-md text-[12.5px] text-[#0D1B3D] placeholder:text-[#6B7280] focus:outline-none focus:border-[#0D1B3D] transition-colors"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => onSearchTermChange('')}
                aria-label="Effacer la recherche"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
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
              title="Rééquilibrer automatiquement la file d'attente"
              aria-label="Rééquilibrer la file"
              className="h-8 w-8 shrink-0 rounded-md border border-[#D1D1CA] bg-white hover:bg-[#F3F3EF] text-[#0D1B3D] flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rebalancing ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>

        {/* Sélecteur segmenté de périmètre */}
        <div
          role="tablist"
          aria-label="Périmètre des conversations"
          className="grid bg-[#F3F3EF] p-0.5 rounded-md border border-[#E5E5E0]"
          style={{ gridTemplateColumns: `repeat(${scopeItems.length}, minmax(0, 1fr))` }}
        >
          {scopeItems.map((sc) => {
            const active = convScope === sc.id;
            return (
              <button
                key={sc.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onConvScopeChange(sc.id)}
                className={`py-1 px-1.5 rounded text-[11.5px] truncate transition-colors cursor-pointer ${
                  active
                    ? 'bg-white text-[#0D1B3D] font-semibold shadow-[0_1px_1px_rgba(13,27,61,0.06)]'
                    : 'text-[#4B5563] font-medium hover:text-[#0D1B3D]'
                }`}
              >
                {sc.label}
              </button>
            );
          })}
        </div>

        {/* Filtre statut compact + raccourci Non lues si présentes */}
        <div className="flex items-center gap-1.5">
          <select
            value={filterStatus}
            onChange={(e) => onFilterStatusChange(e.target.value)}
            aria-label="Filtrer par statut"
            className="flex-1 h-7 px-2 rounded-md bg-white border border-[#D1D1CA] text-[12px] text-[#0D1B3D] font-medium focus:outline-none focus:border-[#0D1B3D] cursor-pointer"
          >
            <option value="ALL">Tous les statuts ({totalCountByFilter.all})</option>
            <option value="ACTIVE">Ouvertes ({totalCountByFilter.active})</option>
            <option value="UNREAD">Non lues ({totalCountByFilter.unread})</option>
            <option value="WAITING_CUSTOMER">En attente ({totalCountByFilter.waiting})</option>
            <option value="RESOLVED">Résolues ({totalCountByFilter.resolved})</option>
          </select>

          {totalCountByFilter.unread > 0 && (
            <button
              type="button"
              onClick={() =>
                onFilterStatusChange(filterStatus === 'UNREAD' ? 'ALL' : 'UNREAD')
              }
              title="Afficher uniquement les conversations non lues"
              className={`h-7 px-2 rounded-md border text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 tabular-nums ${
                filterStatus === 'UNREAD'
                  ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                  : 'bg-white text-[#0D1B3D] border-[#D1D1CA] hover:bg-[#F3F3EF]'
              }`}
            >
              <span>Non lues</span>
              <span
                className={`px-1 rounded text-[10px] font-semibold ${
                  filterStatus === 'UNREAD'
                    ? 'bg-white/20 text-white'
                    : 'bg-[#0D1B3D] text-white'
                }`}
              >
                {totalCountByFilter.unread}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Liste continue des conversations */}
      <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#E5E5E0] pb-16 md:pb-0">
        {loading && conversations.length === 0 ? (
          <div className="p-3 space-y-3 bg-white">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="animate-pulse flex items-center gap-3 py-1.5">
                <div className="w-8 h-8 rounded-md bg-[#F3F3EF] shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3 bg-[#F3F3EF] rounded w-1/2" />
                  <div className="h-2.5 bg-[#F3F3EF]/70 rounded w-4/5" />
                </div>
              </div>
            ))}
          </div>
        ) : conversations.length === 0 ? (
          <div className="py-14 px-5 text-center space-y-2.5">
            <div className="w-9 h-9 rounded-md bg-white border border-[#E5E5E0] text-[#6B7280] flex items-center justify-center mx-auto">
              <MessageSquare className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <p className="text-[13px] font-semibold text-[#0D1B3D]">
                Aucune conversation
              </p>
              <p className="text-[12px] text-[#6B7280] leading-relaxed">
                {searchTerm
                  ? 'Aucun échange ne correspond à cette recherche.'
                  : 'Aucune conversation ne correspond à ces filtres.'}
              </p>
            </div>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  onSearchTermChange('');
                  onFilterStatusChange('ALL');
                  onConvScopeChange('default');
                }}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-white border border-[#D1D1CA] hover:bg-[#F3F3EF] text-[11.5px] font-medium text-[#0D1B3D] transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Réinitialiser les filtres</span>
              </button>
            )}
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
            const initials = getInitials(conv.customerName);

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
                className={`group relative px-3.5 py-3 flex items-start gap-2.5 transition-colors cursor-pointer border-l-2 ${
                  isSelected
                    ? 'bg-[#EDF0F7] border-l-[#0D1B3D]'
                    : unread > 0
                    ? 'bg-white hover:bg-[#FAFAF8] border-l-[#0D1B3D]/45'
                    : 'bg-white hover:bg-[#FAFAF8] border-l-transparent'
                }`}
              >
                {/* Avatar carré arrondi façon Stitch + point non lu / frappe */}
                <div className="relative shrink-0 mt-0.5">
                  <div
                    className={`w-8 h-8 rounded-md flex items-center justify-center text-[11.5px] font-semibold tracking-tight ${
                      isSelected
                        ? 'bg-[#0D1B3D] text-white'
                        : unread > 0
                        ? 'bg-[#EDF0F7] text-[#0D1B3D] border border-[#0D1B3D]/15'
                        : 'bg-[#F3F3EF] text-[#0D1B3D] border border-[#E5E5E0]'
                    }`}
                  >
                    {initials}
                  </div>
                  {isTyping ? (
                    <span
                      title="Le client écrit…"
                      className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#047857] border-2 border-white"
                    />
                  ) : unread > 0 ? (
                    <span
                      aria-label="Conversation non lue"
                      className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#0D1B3D] border-2 border-white"
                    />
                  ) : null}
                </div>

                {/* Contenu dense et scannable */}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[13px] truncate leading-snug ${
                        unread > 0 || isSelected
                          ? 'font-semibold text-[#0D1B3D]'
                          : 'font-medium text-[#0D1B3D]'
                      }`}
                    >
                      {conv.customerName}
                    </span>
                    <span
                      className={`text-[11px] shrink-0 tabular-nums ${
                        unread > 0 ? 'text-[#0D1B3D] font-semibold' : 'text-[#6B7280]'
                      }`}
                    >
                      {lastTs ? formatRelativeTimeFr(lastTs) : ''}
                    </span>
                  </div>

                  {/* Aperçu du dernier message ou frappe temps réel */}
                  <div className="flex items-center justify-between gap-2">
                    {isTyping ? (
                      <p className="text-[12px] font-medium text-[#047857] flex items-center gap-1.5 truncate">
                        <span className="inline-flex gap-0.5" aria-hidden="true">
                          <span className="w-1 h-1 rounded-full bg-[#047857] animate-bounce [animation-delay:-0.25s]" />
                          <span className="w-1 h-1 rounded-full bg-[#047857] animate-bounce [animation-delay:-0.12s]" />
                          <span className="w-1 h-1 rounded-full bg-[#047857] animate-bounce" />
                        </span>
                        <span>Le client écrit…</span>
                      </p>
                    ) : (
                      <p
                        className={`text-[12px] truncate leading-snug ${
                          unread > 0 ? 'font-medium text-[#0D1B3D]' : 'text-[#4B5563]'
                        }`}
                      >
                        {preview || 'Aucun message'}
                      </p>
                    )}

                    <div className="flex items-center gap-1 shrink-0">
                      {unread > 0 ? (
                        <span className="min-w-[18px] h-[17px] px-1.5 rounded bg-[#0D1B3D] text-white text-[10px] font-semibold flex items-center justify-center tabular-nums">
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
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-[#6B7280] hover:text-[#0D1B3D] transition-opacity cursor-pointer"
                          >
                            <Mail className="w-3 h-3" />
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {/* Métadonnées discrètes (sans accumulation de pastilles) */}
                  <div className="flex items-center gap-1.5 text-[11px] text-[#6B7280] truncate pt-0.5">
                    {conv.aiSupervision?.state === 'HANDOFF_PROPOSED' ? (
                      <span className="inline-flex items-center gap-1 shrink-0 text-[#9A3412] font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                        <span>
                          {conv.aiSupervision.isProposedToMe
                            ? 'Reprise proposée'
                            : `Pressenti · ${conv.aiSupervision.proposedAgent?.name || 'Conseiller'}`}
                        </span>
                      </span>
                    ) : conv.aiSupervision?.state === 'AI_ACTIVE' ? (
                      <span className="inline-flex items-center gap-1 shrink-0 text-[#0D1B3D] font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#047857]" />
                        <span>IA active</span>
                      </span>
                    ) : conv.aiSupervision?.state === 'WAITING_ASSIGNMENT' ? (
                      <span className="inline-flex items-center gap-1 shrink-0 text-[#9A3412] font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-600" />
                        <span>En attente d’agent</span>
                      </span>
                    ) : conv.aiSupervision?.state === 'AI_PAUSED' ? (
                      <span className="inline-flex items-center gap-1 shrink-0 text-[#713F12] font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                        <span>IA interrompue</span>
                      </span>
                    ) : (
                      <span className={`inline-flex items-center gap-1 shrink-0 ${statusMeta.textClass}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass}`} />
                        <span>{statusMeta.label}</span>
                      </span>
                    )}
                    <span className="text-[#D1D1CA]">·</span>
                    <span
                      className={`truncate ${
                        assigneeName
                          ? 'text-[#6B7280]'
                          : conv.aiSupervision?.aiActive
                          ? 'text-[#4B5563]'
                          : 'text-[#713F12] font-medium'
                      }`}
                    >
                      {assigneeName ||
                        (conv.aiSupervision?.aiActive
                          ? 'Assistant IA'
                          : conv.aiSupervision?.proposedAgent?.name
                          ? `Candidat : ${conv.aiSupervision.proposedAgent.name}`
                          : 'Non assignée')}
                    </span>
                    {ticketRef && (
                      <>
                        <span className="text-[#D1D1CA]">·</span>
                        <span className="font-mono text-[#6B7280] shrink-0">{ticketRef}</span>
                      </>
                    )}
                    {conv.isShared && (
                      <>
                        <span className="text-[#D1D1CA]">·</span>
                        <span className="text-[#0D1B3D] font-medium shrink-0">Partagée</span>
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
