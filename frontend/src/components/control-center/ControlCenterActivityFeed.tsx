'use client';

import React from 'react';
import Link from 'next/link';
import {
  Search,
  Filter,
  ArrowUpRight,
  RotateCcw,
  Sparkles,
  User,
  Bot,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import {
  AuditCategory,
  AuditSeverity,
  ControlCenterEvent,
  ControlCenterEventsQuery,
  ControlCenterTeamMember,
} from '@/types/controlCenter';
import { AUDIT_CATEGORY_LABELS, formatAuditEvent } from '@/lib/controlCenterFormatter';

interface ControlCenterActivityFeedProps {
  events: ControlCenterEvent[];
  members: ControlCenterTeamMember[];
  filters: ControlCenterEventsQuery;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  isOwner: boolean;
  canNavigateObjects: boolean;
  pendingNewCount: number;
  freshEventIds: Set<string>;
  onChangeFilters: (next: ControlCenterEventsQuery) => void;
  onResetFilters: () => void;
  onLoadMore: () => void;
  onShowPendingNew: () => void;
}

const CATEGORIES: AuditCategory[] = [
  'CONVERSATION',
  'TICKET',
  'PRESENCE',
  'TEAM',
  'AUTH',
  'SECURITY',
  'SETTINGS',
  'BILLING',
];

function formatDateTime(iso: string) {
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(d);
  } catch {
    return iso;
  }
}

function getInitials(name: string | null) {
  if (!name) return 'SY';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export const ControlCenterActivityFeed: React.FC<ControlCenterActivityFeedProps> = ({
  events,
  members,
  filters,
  loading,
  loadingMore,
  hasMore,
  isOwner,
  canNavigateObjects,
  pendingNewCount,
  freshEventIds,
  onChangeFilters,
  onResetFilters,
  onLoadMore,
  onShowPendingNew,
}) => {
  const hasActiveFilter = Boolean(
    filters.q || filters.actorId || filters.category || filters.severity
  );

  return (
    <section className="zalisk-surface rounded-2xl overflow-hidden">
      {/* Barre de filtrage */}
      <div className="p-4 border-b border-[#0D1B3D]/8 bg-[#F8F7F3]/80 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filters.q || ''}
              onChange={(e) => onChangeFilters({ ...filters, q: e.target.value })}
              placeholder="Rechercher une action ou un identifiant d'objet…"
              className="w-full h-9 pl-8 pr-3 text-xs bg-white border border-[#0D1B3D]/10 rounded-xl text-[#0D1B3D] placeholder:text-slate-400 focus:outline-none focus:border-[#0D1B3D]/35 focus:ring-2 focus:ring-[#0D1B3D]/10 transition-all"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 mr-0.5">
              <Filter className="w-3.5 h-3.5" />
            </div>

            <select
              value={filters.actorId || ''}
              onChange={(e) => onChangeFilters({ ...filters, actorId: e.target.value })}
              className="h-9 px-2.5 text-xs bg-white border border-[#E5E4DF] rounded-lg text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
              aria-label="Filtrer par collaborateur"
            >
              <option value="">Tous les agents</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>

            <select
              value={filters.category || ''}
              onChange={(e) =>
                onChangeFilters({
                  ...filters,
                  category: e.target.value as AuditCategory | '',
                })
              }
              className="h-9 px-2.5 text-xs bg-white border border-[#E5E4DF] rounded-lg text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
              aria-label="Filtrer par catégorie"
            >
              <option value="">Toutes catégories</option>
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {AUDIT_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>

            <select
              value={filters.severity || ''}
              onChange={(e) =>
                onChangeFilters({
                  ...filters,
                  severity: e.target.value as AuditSeverity | '',
                })
              }
              className="h-9 px-2.5 text-xs bg-white border border-[#E5E4DF] rounded-lg text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
              aria-label="Filtrer par gravité"
            >
              <option value="">Toutes gravités</option>
              <option value="INFO">Info</option>
              <option value="WARNING">Attention (Warning)</option>
              <option value="CRITICAL">Critique (Critical)</option>
            </select>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={onResetFilters}
                className="h-9 px-2.5 text-xs font-medium text-slate-600 hover:text-[#0D1B3D] bg-white border border-[#E5E4DF] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Réinitialiser</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bannière nouvelles activités en attente (si filtré ou en attente d'insertion manuelle) */}
      {pendingNewCount > 0 && (
        <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between text-xs text-emerald-950">
          <div className="inline-flex items-center gap-2 font-medium">
            <Sparkles className="w-3.5 h-3.5 text-[#10B981]" />
            <span>
              {pendingNewCount} nouvelle{pendingNewCount > 1 ? 's' : ''} activité
              {pendingNewCount > 1 ? 's' : ''} reçue{pendingNewCount > 1 ? 's' : ''} en temps réel.
            </span>
          </div>
          <button
            type="button"
            onClick={onShowPendingNew}
            className="px-2.5 py-1 rounded-md bg-[#0D1B3D] text-white text-[11px] font-medium hover:bg-[#152C61] cursor-pointer"
          >
            Afficher maintenant
          </button>
        </div>
      )}

      {/* Liste chronologique ordonnée par commitSeq décroissant */}
      {loading && events.length === 0 ? (
        <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Chargement du fil d&apos;activité…</span>
        </div>
      ) : events.length === 0 ? (
        <div className="p-10 text-center space-y-1.5">
          <p className="text-sm font-medium text-[#0D1B3D]">
            Aucune activité enregistrée pour ces critères
          </p>
          <p className="text-xs text-slate-500">
            Les actions de votre équipe apparaîtront ici en direct dès leur validation.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[#0D1B3D]/6">
          {events.map((evt) => {
            const view = formatAuditEvent(evt, { canNavigateObjects });
            const isFresh = freshEventIds.has(evt.id);

            return (
              <li
                key={evt.id}
                className={`px-4 sm:px-5 py-3 transition-colors duration-700 hover:bg-[#F7F6F1] ${
                  isFresh ? 'bg-emerald-50/55' : 'bg-white'
                }`}
              >
                <div className="flex items-start gap-3">
                  {/* Avatar / icône acteur */}
                  <div
                    className={`w-7 h-7 rounded-full border flex items-center justify-center text-[10px] font-semibold shrink-0 mt-0.5 ${
                      evt.actorType === 'HUMAN'
                        ? 'bg-[#FAFAF8] border-[#E5E4DF] text-[#0D1B3D]'
                        : 'bg-slate-50 border-slate-200 text-slate-500'
                    }`}
                  >
                    {evt.actorType === 'HUMAN' ? (
                      evt.actorName ? (
                        getInitials(evt.actorName)
                      ) : (
                        <User className="w-3.5 h-3.5" />
                      )
                    ) : (
                      <Bot className="w-3.5 h-3.5" />
                    )}
                  </div>

                  {/* Corps principal */}
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[13px] text-[#0D1B3D] leading-snug">
                        {view.sentence}
                      </p>

                      <div className="flex items-center gap-2 shrink-0">
                        {evt.severity !== 'INFO' && (
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                              evt.severity === 'CRITICAL'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            <ShieldAlert className="w-2.5 h-2.5" />
                            {evt.severity}
                          </span>
                        )}
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          {formatDateTime(evt.createdAt)}
                        </span>
                      </div>
                    </div>

                    {/* Métadonnées contextuelles discrètes */}
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-500">
                      <span className="font-medium text-slate-600">
                        {AUDIT_CATEGORY_LABELS[evt.category] || evt.category}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span>{view.actionLabel}</span>

                      {view.objectLabel && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-700 font-medium">{view.objectLabel}</span>
                        </>
                      )}

                      {view.contextChips.map((chip, idx) => (
                        <span
                          key={`${evt.id}-chip-${idx}`}
                          className="px-1.5 py-0.5 rounded bg-[#F5F4F0] text-slate-600 text-[10px]"
                        >
                          {chip}
                        </span>
                      ))}

                      {isOwner && evt.ipAddress && (
                        <span className="font-mono text-[10px] text-slate-400">
                          IP {evt.ipAddress}
                          {evt.userAgent ? ` · ${evt.userAgent}` : ''}
                        </span>
                      )}

                      {evt.commitSeq && (
                        <span className="font-mono text-[10px] text-slate-400 ml-auto">
                          #{evt.commitSeq}
                        </span>
                      )}

                      {view.navigationHref && (
                        <Link
                          href={view.navigationHref}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0D1B3D] hover:text-[#10B981] transition-colors"
                        >
                          <span>{view.navigationLabel}</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Chargement progressif */}
      {hasMore && (
        <div className="p-3 border-t border-[#E5E4DF] bg-[#FAFAF8]/50 flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="px-4 h-8 rounded-lg bg-white border border-[#E5E4DF] hover:border-[#0D1B3D] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Charger les activités précédentes</span>
          </button>
        </div>
      )}
    </section>
  );
};
