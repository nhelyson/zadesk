'use client';

import React from 'react';
import { ControlCenterTeamMember } from '@/types/controlCenter';
import { Loader2, UserCheck } from 'lucide-react';

export type TeamStatusFilter = 'ALL' | 'ONLINE' | 'UNAVAILABLE' | 'OFFLINE';

interface ControlCenterTeamViewProps {
  members: ControlCenterTeamMember[];
  filter: TeamStatusFilter;
  loading: boolean;
  onChangeFilter: (next: TeamStatusFilter) => void;
}

const ROLE_LABELS: Record<string, string> = {
  OWNER: 'Propriétaire',
  ADMIN: 'Admin',
  MANAGER: 'Responsable SAV',
  AGENT: 'Agent SAV',
};

const PRESENCE_LABELS: Record<string, { label: string; dotClass: string; textClass: string }> = {
  ONLINE: { label: 'En ligne', dotClass: 'bg-[#22C55E]', textClass: 'text-emerald-700' },
  AWAY: { label: 'Absent', dotClass: 'bg-amber-400', textClass: 'text-amber-700' },
  OFFLINE: { label: 'Hors ligne', dotClass: 'bg-slate-300', textClass: 'text-slate-500' },
};

const AVAILABILITY_LABELS: Record<string, { label: string; pillClass: string }> = {
  AVAILABLE: { label: 'Disponible', pillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  BUSY: { label: 'Occupé', pillClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  DND: { label: 'Indisponible', pillClass: 'bg-slate-100 text-slate-700 border-slate-200' },
};

function formatShortTime(iso?: string | null) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '—';
  }
}

export const ControlCenterTeamView: React.FC<ControlCenterTeamViewProps> = ({
  members,
  filter,
  loading,
  onChangeFilter,
}) => {
  const counts = {
    ALL: members.length,
    ONLINE: members.filter((m) => m.presence === 'ONLINE').length,
    UNAVAILABLE: members.filter((m) => m.availability !== 'AVAILABLE' || m.presence === 'AWAY').length,
    OFFLINE: members.filter((m) => m.presence === 'OFFLINE').length,
  };

  const filteredMembers = members.filter((m) => {
    if (filter === 'ONLINE') return m.presence === 'ONLINE';
    if (filter === 'UNAVAILABLE') return m.availability !== 'AVAILABLE' || m.presence === 'AWAY';
    if (filter === 'OFFLINE') return m.presence === 'OFFLINE';
    return true;
  });

  const tabs: Array<{ key: TeamStatusFilter; label: string; count: number }> = [
    { key: 'ALL', label: 'Tous', count: counts.ALL },
    { key: 'ONLINE', label: 'En ligne', count: counts.ONLINE },
    { key: 'UNAVAILABLE', label: 'Indisponibles', count: counts.UNAVAILABLE },
    { key: 'OFFLINE', label: 'Hors ligne', count: counts.OFFLINE },
  ];

  return (
    <section className="bg-white border border-[#E5E4DF] rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]/60 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {tabs.map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onChangeFilter(tab.key)}
                className={`px-3 h-8 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                    : 'bg-white text-slate-600 border-[#E5E4DF] hover:text-[#0D1B3D]'
                }`}
              >
                <span>{tab.label}</span>
                <span className={`text-[10px] font-mono ${active ? 'text-slate-300' : 'text-slate-400'}`}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <p className="text-[11px] text-slate-500">
          Présence (connexion) et disponibilité (réception de conversations) sont dissociées.
        </p>
      </div>

      {loading && members.length === 0 ? (
        <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Chargement de l&apos;équipe…</span>
        </div>
      ) : filteredMembers.length === 0 ? (
        <div className="p-10 text-center space-y-1.5">
          <UserCheck className="w-6 h-6 text-slate-300 mx-auto" />
          <p className="text-sm font-medium text-[#0D1B3D]">Aucun collaborateur dans cette vue</p>
          <p className="text-xs text-slate-500">Ajustez le filtre pour voir l&apos;ensemble de l&apos;organisation.</p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E5E4DF] text-[11px] font-semibold text-slate-500 bg-[#FAFAF8]/40">
                <th className="py-2.5 px-4">Collaborateur</th>
                <th className="py-2.5 px-4">Présence</th>
                <th className="py-2.5 px-4">Disponibilité routage</th>
                <th className="py-2.5 px-4">Charge / Capacité</th>
                <th className="py-2.5 px-4">Activité récente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEEE9] text-xs">
              {filteredMembers.map((m) => {
                const pres = PRESENCE_LABELS[m.presence] || PRESENCE_LABELS.OFFLINE;
                const avail = AVAILABILITY_LABELS[m.availability] || AVAILABILITY_LABELS.DND;
                const ratio = m.maxCapacity > 0 ? Math.min(100, Math.round((m.activeConversations / m.maxCapacity) * 100)) : 0;

                return (
                  <tr key={m.id} className="hover:bg-[#FAFAF8] transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-full bg-[#F4F3EF] border border-[#E5E4DF] text-[#0D1B3D] text-[10px] font-semibold flex items-center justify-center shrink-0">
                          {m.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="font-medium text-[#0D1B3D] flex items-center gap-1.5">
                            <span className="truncate">{m.name}</span>
                            {m.accountStatus !== 'ACTIVE' && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                                {m.accountStatus === 'SUSPENDED' ? 'Suspendu' : 'Archivé'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {ROLE_LABELS[m.role] || m.role}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <div className="inline-flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${pres.dotClass}`} />
                        <span className={`font-medium ${pres.textClass}`}>{pres.label}</span>
                      </div>
                      {m.presenceInfo?.activeSessions ? (
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          {m.presenceInfo.activeSessions} onglet(s)/session(s)
                        </div>
                      ) : null}
                    </td>

                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${avail.pillClass}`}
                      >
                        {avail.label}
                      </span>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {m.autoAssignmentEnabled ? 'Auto-attribution active' : 'Hors auto-attribution'}
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <div className="w-36 space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-600 font-mono">
                            {m.activeConversations}/{m.maxCapacity} conv.
                          </span>
                          <span className="text-slate-400">{m.activeTickets} dossier(s)</span>
                        </div>
                        <div className="h-1.5 w-full bg-[#F1F0EC] rounded-full overflow-hidden">
                          <div
                            className={`h-full ${ratio >= 90 ? 'bg-amber-500' : 'bg-[#10B981]'}`}
                            style={{ width: `${ratio}%` }}
                          />
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-4 text-[11px] text-slate-500 space-y-0.5">
                      {m.lastTransitions?.lastPresenceEvent ? (
                        <div>
                          Présence : <span className="text-slate-700">{formatShortTime(m.lastTransitions.lastPresenceEvent.at)}</span>
                        </div>
                      ) : null}
                      {m.lastTransitions?.lastSessionStartedAt ? (
                        <div>
                          Session : <span className="text-slate-700">{formatShortTime(m.lastTransitions.lastSessionStartedAt)}</span>
                        </div>
                      ) : null}
                      {!m.lastTransitions?.lastPresenceEvent && !m.lastTransitions?.lastSessionStartedAt && (
                        <span>Aucune transition récente</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
