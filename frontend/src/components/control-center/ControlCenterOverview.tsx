'use client';

import React, { useMemo } from 'react';
import {
  MessageSquare,
  Inbox,
  LifeBuoy,
  ArrowRight,
  Clock,
} from 'lucide-react';
import {
  AuditCategory,
  AuditSeverity,
  ControlCenterAlertsResponse,
  ControlCenterEvent,
  ControlCenterTeamMember,
} from '@/types/controlCenter';
import { ControlCenterCharts } from './ControlCenterCharts';

interface ControlCenterOverviewProps {
  events: ControlCenterEvent[];
  members: ControlCenterTeamMember[];
  alerts: ControlCenterAlertsResponse | null;
  loading: boolean;
  onJumpToZone: (
    tab: 'activity' | 'team' | 'alerts',
    teamFilter?: 'ALL' | 'ONLINE' | 'UNAVAILABLE' | 'OFFLINE'
  ) => void;
  onFilterCategory?: (category: AuditCategory) => void;
  onFilterSeverity?: (severity: AuditSeverity) => void;
}

export const ControlCenterOverview: React.FC<ControlCenterOverviewProps> = ({
  events,
  members,
  alerts,
  loading,
  onJumpToZone,
  onFilterCategory,
  onFilterSeverity,
}) => {
  const stats = useMemo(() => {
    const activeMembers = members.filter((m) => m.accountStatus === 'ACTIVE');
    const onlineMembers = activeMembers.filter((m) => m.presence === 'ONLINE');
    const awayOrUnavailable = activeMembers.filter(
      (m) => m.presence === 'AWAY' || m.availability !== 'AVAILABLE'
    );
    const assignedActiveConversations = activeMembers.reduce(
      (sum, m) => sum + (Number(m.activeConversations) || 0),
      0
    );
    const unassignedCount = alerts?.activeOperationalAlerts?.unassignedConversationsCount || 0;
    const pendingHelpCount = alerts?.activeOperationalAlerts?.pendingHelpRequestsCount || 0;
    const totalActiveConversations = assignedActiveConversations + unassignedCount;

    return {
      totalActiveMembers: activeMembers.length,
      onlineCount: onlineMembers.length,
      awayOrUnavailableCount: awayOrUnavailable.length,
      totalActiveConversations,
      assignedActiveConversations,
      unassignedCount,
      pendingHelpCount,
    };
  }, [members, alerts]);

  if (loading && members.length === 0) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-24 rounded-2xl zalisk-surface" />
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-8 h-72 rounded-2xl zalisk-surface" />
          <div className="xl:col-span-4 h-72 rounded-2xl zalisk-surface" />
        </div>
      </div>
    );
  }

  return (
    <section className="space-y-4">
      {/* Bandeau KPI opérationnel sculpté (cliquable vers chaque zone) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 zalisk-surface rounded-2xl divide-y lg:divide-y-0 lg:divide-x divide-[#0D1B3D]/7 overflow-hidden">
        <button
          type="button"
          onClick={() => onJumpToZone('team', 'ONLINE')}
          className="text-left px-4 sm:px-5 py-4 hover:bg-[#F8F7F3] active:scale-[0.99] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-500">
            <span>Agents en ligne</span>
            <span className="w-2 h-2 rounded-full bg-[#22C55E] shadow-[0_0_0_3px_rgba(34,197,94,0.16)]" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-[28px] font-bold text-[#0D1B3D] zalisk-kpi-numeral">
              {stats.onlineCount}
            </span>
            <span className="text-[11px] text-slate-400 tabular-nums">
              / {stats.totalActiveMembers} actifs
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onJumpToZone('team', 'UNAVAILABLE')}
          className="text-left px-4 sm:px-5 py-4 hover:bg-[#F8F7F3] active:scale-[0.99] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-500">
            <span>Absents / indispo</span>
            <Clock className="w-3.5 h-3.5 text-amber-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-[28px] font-bold text-[#0D1B3D] zalisk-kpi-numeral">
              {stats.awayOrUnavailableCount}
            </span>
            <span className="text-[11px] text-slate-400">hors routage</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onJumpToZone('activity')}
          className="text-left px-4 sm:px-5 py-4 hover:bg-[#F8F7F3] active:scale-[0.99] transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-500">
            <span>Conversations actives</span>
            <MessageSquare className="w-3.5 h-3.5 text-[#0D1B3D]" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-[28px] font-bold text-[#0D1B3D] zalisk-kpi-numeral">
              {stats.totalActiveConversations}
            </span>
            <span className="text-[11px] text-slate-400 tabular-nums">
              {stats.assignedActiveConversations} attribuées
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onJumpToZone('alerts')}
          className={`text-left px-4 sm:px-5 py-4 active:scale-[0.99] transition-all cursor-pointer ${
            stats.unassignedCount > 0 ? 'bg-amber-50/50 hover:bg-amber-50/80' : 'hover:bg-[#F8F7F3]'
          }`}
        >
          <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-500">
            <span>Non attribuées</span>
            <Inbox
              className={`w-3.5 h-3.5 ${
                stats.unassignedCount > 0 ? 'text-amber-600' : 'text-slate-400'
              }`}
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span
              className={`text-[28px] font-bold zalisk-kpi-numeral ${
                stats.unassignedCount > 0 ? 'text-amber-700' : 'text-[#0D1B3D]'
              }`}
            >
              {stats.unassignedCount}
            </span>
            {stats.unassignedCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800">
                Intervenir <ArrowRight className="w-3 h-3" />
              </span>
            )}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onJumpToZone('alerts')}
          className={`col-span-2 lg:col-span-1 text-left px-4 sm:px-5 py-4 active:scale-[0.99] transition-all cursor-pointer ${
            stats.pendingHelpCount > 0 ? 'bg-rose-50/50 hover:bg-rose-50/80' : 'hover:bg-[#F8F7F3]'
          }`}
        >
          <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-500">
            <span>Aide demandée</span>
            <LifeBuoy
              className={`w-3.5 h-3.5 ${
                stats.pendingHelpCount > 0 ? 'text-rose-600' : 'text-slate-400'
              }`}
            />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span
              className={`text-[28px] font-bold zalisk-kpi-numeral ${
                stats.pendingHelpCount > 0 ? 'text-rose-700' : 'text-[#0D1B3D]'
              }`}
            >
              {stats.pendingHelpCount}
            </span>
            {stats.pendingHelpCount > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-800">
                Traiter <ArrowRight className="w-3 h-3" />
              </span>
            )}
          </div>
        </button>
      </div>

      {/* Suite de diagrammes d'observabilité SaaS temps réel */}
      <ControlCenterCharts
        events={events}
        members={members}
        alerts={alerts}
        onFilterCategory={onFilterCategory}
        onFilterSeverity={onFilterSeverity}
        onJumpTeam={(filter) => onJumpToZone('team', filter || 'ALL')}
      />
    </section>
  );
};
