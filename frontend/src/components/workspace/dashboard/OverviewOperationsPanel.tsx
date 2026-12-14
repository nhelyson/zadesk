'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  FolderKanban,
  Users,
  Activity,
} from 'lucide-react';
import { DashboardAgentItem } from '../AppDashboardView';
import { TabStrip } from '../design-system';
import {
  DashboardActivity,
  DashboardDispatchItem,
  DashboardIncident,
} from './types';

type OperationsTab = 'QUEUE' | 'AGENTS' | 'ACTIVITY';
type QueueFilter = 'ALL' | 'WAITING' | 'PROGRESS';

const MAX_VISIBLE_ROWS = 8;

interface EnrichedDispatchItem extends DashboardDispatchItem {
  isFocal?: boolean;
}

interface OverviewOperationsPanelProps {
  incident: DashboardIncident | null;
  queueItems: DashboardDispatchItem[];
  agents: DashboardAgentItem[];
  activities: DashboardActivity[];
  isAgent?: boolean;
  onNavigate?: (href: string) => void;
}

export function OverviewOperationsPanel({
  incident,
  queueItems,
  agents,
  activities,
  isAgent = false,
  onNavigate,
}: OverviewOperationsPanelProps) {
  const [activeTab, setActiveTab] = useState<OperationsTab>('QUEUE');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('ALL');

  const navLinkProps = (href: string) =>
    onNavigate
      ? {
          href,
          onClick: (e: React.MouseEvent) => {
            e.preventDefault();
            onNavigate(href);
          },
        }
      : { href };

  const isIncidentPriority =
    Boolean(incident) &&
    (incident!.urgency === 'CRITICAL' ||
      incident!.urgency === 'HIGH' ||
      incident!.isUrgent ||
      incident!.isWaitingAgent ||
      incident!.status === 'WAITING_AGENT');

  const mergedQueue = useMemo<EnrichedDispatchItem[]>(() => {
    if (!incident) return queueItems;
    const alreadyPresent = queueItems.some((item) => item.id === incident.id);
    if (alreadyPresent) {
      return queueItems.map((item) =>
        item.id === incident.id ? { ...item, isFocal: true } : item
      );
    }
    const focalRow: EnrichedDispatchItem = {
      id: incident.id,
      reference: incident.reference,
      customerName: incident.customerName,
      subject: incident.lastMessage || incident.title,
      timeAgo: incident.timeAgo,
      status: incident.isWaitingAgent ? 'À assigner' : 'En cours',
      urgency: incident.urgency,
      category: incident.category,
      isFocal: true,
    };
    return [focalRow, ...queueItems];
  }, [incident, queueItems]);

  const filteredQueue = mergedQueue.filter((item) => {
    if (queueFilter === 'WAITING') return item.status === 'À assigner';
    if (queueFilter === 'PROGRESS') return item.status === 'En cours';
    return true;
  });

  const visibleQueue = filteredQueue.slice(0, MAX_VISIBLE_ROWS);
  const visibleAgents = agents.slice(0, MAX_VISIBLE_ROWS);
  const visibleActivities = activities.slice(0, MAX_VISIBLE_ROWS);

  const tabs = [
    { id: 'QUEUE', label: 'File SAV', count: mergedQueue.length },
    ...(!isAgent ? [{ id: 'AGENTS', label: 'Conseillers', count: agents.length }] : []),
    { id: 'ACTIVITY', label: 'Activité', count: activities.length },
  ];

  const headerActionHref = activeTab === 'AGENTS' ? '/app/agents' : '/app/tickets';
  const headerActionLabel = activeTab === 'AGENTS' ? 'Gérer' : 'Tout voir';

  return (
    <div className="bg-white border border-[#E5E4DF] rounded-lg overflow-hidden flex flex-col min-w-0">
      {/* Barre d'onglets Attio underline + filtres inline */}
      <div className="px-4 pt-1 flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E4DF] bg-white">
        <div className="flex items-center gap-3 min-w-0">
          <TabStrip
            variant="underline"
            tabs={tabs}
            activeId={activeTab}
            onChange={(id) => setActiveTab(id as OperationsTab)}
            className="border-b-0"
          />
          {isIncidentPriority && (
            <Link
              {...navLinkProps('/app/conversations')}
              className="hidden md:inline-flex items-center gap-1.5 text-[11.5px] font-medium text-rose-700 hover:text-rose-800 shrink-0"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-600" />
              <span>1 prioritaire</span>
            </Link>
          )}
        </div>

        <div className="flex items-center gap-2 py-1.5">
          {activeTab === 'QUEUE' && (
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md bg-[#F5F4F0] border border-[#E5E4DF]">
              {[
                { id: 'ALL' as const, label: 'Tous' },
                { id: 'WAITING' as const, label: 'À assigner' },
                { id: 'PROGRESS' as const, label: 'En cours' },
              ].map((tab) => {
                const selected = queueFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setQueueFilter(tab.id)}
                    className={`px-2.5 h-6 rounded text-[11.5px] transition-colors cursor-pointer ${
                      selected
                        ? 'bg-white text-[#0D1B3D] font-medium border border-[#E2E0D8]'
                        : 'text-slate-500 hover:text-[#0D1B3D]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}

          <Link
            {...navLinkProps(headerActionHref)}
            className="text-[11.5px] font-medium text-slate-500 hover:text-[#0D1B3D] pl-1 inline-flex items-center gap-0.5 transition-colors"
          >
            <span>{headerActionLabel}</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
          </Link>
        </div>
      </div>

      {/* Contenu tabulaire dense */}
      {activeTab === 'QUEUE' && (
        <>
          {visibleQueue.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center text-xs text-slate-500 space-y-1.5">
              <FolderKanban className="w-4 h-4 text-slate-400" />
              <p>Aucun dossier ne correspond à ce filtre.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="zalisk-table-head">
                    <th className="py-2 px-4 font-medium w-[210px]">Client</th>
                    <th className="py-2 px-3 font-medium">Demande</th>
                    <th className="py-2 px-3 font-medium w-20 text-right">Délai</th>
                    <th className="py-2 px-4 font-medium w-28 text-right">État</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEBE6] text-xs">
                  {visibleQueue.map((item) => {
                    const isWaiting = item.status === 'À assigner';
                    const isUrgent = item.urgency === 'HIGH' || item.urgency === 'CRITICAL';
                    const initial = item.customerName
                      ? item.customerName.charAt(0).toUpperCase()
                      : 'C';

                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-[#FAFAF8] transition-colors group"
                      >
                        <td className="py-2.5 px-4">
                          <Link
                            {...navLinkProps(`/app/conversations?id=${encodeURIComponent(item.id)}`)}
                            className="flex items-center gap-2.5 min-w-0"
                          >
                            <div
                              className={`w-7 h-7 rounded-md flex items-center justify-center text-[11px] font-semibold shrink-0 ${
                                isUrgent
                                  ? 'bg-rose-50 text-rose-800 border border-rose-200'
                                  : isWaiting
                                  ? 'bg-[#0D1B3D] text-white'
                                  : 'bg-[#F5F4F0] text-[#0D1B3D] border border-[#E5E4DF]'
                              }`}
                            >
                              {initial}
                            </div>
                            <div className="min-w-0">
                              <div className="font-medium text-[#0D1B3D] truncate group-hover:underline">
                                {item.customerName}
                              </div>
                              <div className="text-[10.5px] font-mono text-slate-400 truncate">
                                {item.reference}
                              </div>
                            </div>
                          </Link>
                        </td>

                        <td className="py-2.5 px-3 max-w-[280px]">
                          <Link
                            {...navLinkProps(`/app/conversations?id=${encodeURIComponent(item.id)}`)}
                            className="block text-slate-600 truncate hover:text-[#0D1B3D]"
                          >
                            {item.subject}
                          </Link>
                        </td>

                        <td className="py-2.5 px-3 text-[11.5px] text-slate-500 text-right whitespace-nowrap tabular-nums">
                          {item.timeAgo}
                        </td>

                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium ${
                              isUrgent
                                ? 'text-rose-700'
                                : isWaiting
                                ? 'text-amber-800'
                                : 'text-slate-700'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                isUrgent
                                  ? 'bg-rose-600'
                                  : isWaiting
                                  ? 'bg-amber-500'
                                  : 'bg-[#0D1B3D]'
                              }`}
                            />
                            <span>{isUrgent ? 'Prioritaire' : item.status}</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {filteredQueue.length > MAX_VISIBLE_ROWS && (
            <div className="px-4 py-2 border-t border-[#ECEBE6] bg-[#FAFAF8]/60 flex items-center justify-between text-[11.5px] text-slate-500">
              <span className="tabular-nums">
                {MAX_VISIBLE_ROWS} affichés sur {filteredQueue.length} dossiers
              </span>
              <Link
                {...navLinkProps('/app/tickets')}
                className="font-medium text-[#0D1B3D] hover:underline inline-flex items-center gap-1"
              >
                <span>Voir tout</span>
                <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
          )}
        </>
      )}

      {activeTab === 'AGENTS' && (
        <>
          {visibleAgents.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center text-xs text-slate-500 space-y-1.5">
              <Users className="w-4 h-4 text-slate-400" />
              <p>Aucun conseiller dans cet espace.</p>
              {!isAgent && (
                <Link
                  {...navLinkProps('/app/agents')}
                  className="text-xs font-medium text-[#0D1B3D] hover:underline"
                >
                  Inviter un collaborateur →
                </Link>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#ECEBE6]">
              {visibleAgents.map((agent) => {
                const presence = agent.presence || 'OFFLINE';
                const availability =
                  agent.availability ||
                  (agent.status === 'AVAILABLE' ? 'AVAILABLE' : 'BUSY');
                const availabilityLabel =
                  availability === 'AVAILABLE'
                    ? 'Disponible'
                    : availability === 'DND'
                    ? 'Ne pas déranger'
                    : 'Occupé';

                return (
                  <div
                    key={agent.id}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[#FAFAF8] transition-colors text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative shrink-0">
                        <div className="w-7 h-7 rounded-md bg-[#F5F4F0] border border-[#E5E4DF] text-[#0D1B3D] font-semibold text-[11px] flex items-center justify-center">
                          {agent.name ? agent.name.charAt(0).toUpperCase() : 'A'}
                        </div>
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-white ${
                            presence === 'ONLINE'
                              ? 'bg-[#16A34A]'
                              : presence === 'AWAY'
                              ? 'bg-amber-500'
                              : 'bg-slate-300'
                          }`}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-[#0D1B3D] truncate">{agent.name}</div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {agent.title || agent.role || 'Conseiller SAV'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-5 shrink-0 text-xs tabular-nums">
                      <span
                        className={
                          availability === 'AVAILABLE'
                            ? 'text-[#15803D] font-medium'
                            : availability === 'DND'
                            ? 'text-slate-400'
                            : 'text-amber-700 font-medium'
                        }
                      >
                        {availabilityLabel}
                      </span>
                      <span className="text-slate-500 w-16 text-right">
                        <strong className="text-[#0D1B3D] font-semibold">
                          {agent.activeChats || 0}
                        </strong>{' '}
                        actif{(agent.activeChats || 0) > 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {activeTab === 'ACTIVITY' && (
        <>
          {visibleActivities.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center text-xs text-slate-500 space-y-1.5">
              <Activity className="w-4 h-4 text-slate-400" />
              <p>Aucun événement enregistré aujourd&apos;hui.</p>
            </div>
          ) : (
            <div className="divide-y divide-[#ECEBE6]">
              {visibleActivities.map((act) => (
                <div
                  key={act.id}
                  className="flex items-baseline gap-3 px-4 py-2.5 hover:bg-[#FAFAF8] transition-colors text-xs"
                >
                  <span className="font-mono text-[11px] text-slate-400 shrink-0 w-11 tabular-nums">
                    {act.timestamp}
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-[#0D1B3D]">{act.title}</span>
                    {act.description && (
                      <span className="text-slate-500"> — {act.description}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
