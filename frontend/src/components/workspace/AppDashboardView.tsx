'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  RefreshCw,
  AlertCircle,
  MessageSquare,
  FolderKanban,
  ExternalLink,
  ArrowUpRight,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi, agentApi } from '@/lib/api';
import { DashboardStats } from '@/types/workspace';
import { MetricStrip, PageHeader, SectionHeader } from './design-system';
import {
  normalizeDashboardStats,
  BrandNewWorkspaceGuide,
  OverviewOperationsPanel,
} from './dashboard';

export interface DashboardAgentItem {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  title?: string;
  role?: string;
  presence?: 'ONLINE' | 'AWAY' | 'OFFLINE';
  availability?: 'AVAILABLE' | 'BUSY' | 'DND';
  accountStatus?: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  status: 'AVAILABLE' | 'BUSY' | 'DND' | 'AWAY' | 'OFFLINE';
  maxCapacity: number;
  activeChats: number;
  resolvedToday: number;
  skills?: Array<{ id: string; name: string }>;
}

export interface AppDashboardViewProps {
  previewStats?: DashboardStats;
  onNavigate?: (href: string) => void;
}

export function AppDashboardView({ previewStats, onNavigate }: AppDashboardViewProps = {}) {
  const { currentWorkspace, user, userRole } = useWorkspace();
  const [stats, setStats] = useState<any | null>(previewStats || null);
  const [agents, setAgents] = useState<DashboardAgentItem[]>([]);
  const [loading, setLoading] = useState(!previewStats);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAgent = userRole === 'AGENT';
  const canManageBilling = !isAgent && (userRole === 'OWNER' || userRole === 'ADMIN');

  const fetchStats = async () => {
    if (previewStats || !currentWorkspace) return;
    try {
      setError(null);
      if (isAgent) {
        const data = await agentApi.getDashboardStats(currentWorkspace.id);
        setStats(data);
      } else {
        const [statsData, agentsData] = await Promise.all([
          workspaceApi.getDashboardStats(currentWorkspace.id),
          workspaceApi.getAgents(currentWorkspace.id).catch(() => []),
        ]);
        setStats(statsData);
        setAgents(Array.isArray(agentsData) ? agentsData : []);
      }
    } catch (err: any) {
      console.error('Failed to load dashboard stats:', err);
      setError(err?.message || "Impossible d'actualiser les données.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (previewStats) {
      setStats(previewStats);
      setLoading(false);
      return;
    }
    fetchStats();
  }, [currentWorkspace?.id, isAgent, previewStats]);

  useEffect(() => {
    const handleInvalidation = () => fetchStats();
    if (typeof window !== 'undefined') {
      window.addEventListener('zadesk:data-invalidated', handleInvalidation);
      return () => window.removeEventListener('zadesk:data-invalidated', handleInvalidation);
    }
  }, [currentWorkspace?.id, isAgent]);

  const normalizedData = normalizeDashboardStats(stats, userRole, user?.id, agents);
  const { metrics, teamCapacity } = normalizedData;

  const waitingMetric = isAgent ? teamCapacity.waitingCount : metrics.waitingAgent;
  const totalVolume = Math.max(metrics.totalTickets, metrics.openTickets + metrics.resolvedTickets);
  const resolvedPct =
    totalVolume > 0 ? Math.round((metrics.resolvedTickets / totalVolume) * 100) : 0;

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

  if (loading && !stats) {
    return (
      <div className="space-y-4 select-none animate-pulse" aria-busy="true">
        <div className="h-10 bg-white rounded-lg border border-[#E5E4DF]" />
        <div className="h-20 bg-white rounded-lg border border-[#E5E4DF]" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 h-80 bg-white rounded-lg border border-[#E5E4DF]" />
          <div className="lg:col-span-4 h-80 bg-white rounded-lg border border-[#E5E4DF]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 select-none">
      {error && (
        <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setRefreshing(true);
              fetchStats();
            }}
            className="px-2.5 h-7 rounded-md bg-rose-100 font-medium hover:bg-rose-200 cursor-pointer shrink-0"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* En-tête éditorial compact */}
      <PageHeader
        title={isAgent ? `Bonjour ${user?.firstName || 'Conseiller'}` : "Pilotage de l'activité"}
        meta={
          <>
            {currentWorkspace?.isPublic !== false && (
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />
                <span>Guichet en ligne</span>
              </span>
            )}
            {waitingMetric > 0 && (
              <>
                <span className="text-slate-300">·</span>
                <span className="text-amber-800 font-medium tabular-nums">
                  {waitingMetric} en attente
                </span>
              </>
            )}
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                setRefreshing(true);
                fetchStats();
              }}
              disabled={refreshing}
              className="h-8 px-2.5 rounded-md bg-white border border-[#E5E4DF] hover:border-[#D2D0C8] hover:bg-[#FAFAF8] active:scale-[0.98] flex items-center gap-1.5 text-xs font-medium text-[#0D1B3D] transition-colors cursor-pointer"
              title="Actualiser les données"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  refreshing ? 'animate-spin text-[#0D1B3D]' : 'text-slate-400'
                }`}
              />
              <span className="hidden sm:inline">Actualiser</span>
            </button>

            <Link
              {...navLinkProps('/app/tickets')}
              className="h-8 px-3 rounded-md bg-white border border-[#E5E4DF] hover:border-[#D2D0C8] hover:bg-[#FAFAF8] active:scale-[0.98] text-[#0D1B3D] text-xs font-medium flex items-center gap-1.5 transition-colors"
            >
              <FolderKanban className="w-3.5 h-3.5 text-slate-500" />
              <span>Demandes</span>
            </Link>

            <Link
              {...navLinkProps('/app/conversations')}
              className="h-8 px-3 rounded-md bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-medium active:scale-[0.98] flex items-center gap-1.5 transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Conversations</span>
            </Link>
          </>
        }
      />

      {/* Bandeau métriques continu — 1 surface, 5 colonnes hairline, zéro badge superflu */}
      <div className="space-y-0">
        <MetricStrip
          items={[
            {
              label: 'Volume dossiers',
              value: totalVolume,
              hint: `${metrics.resolvedTickets} clôturés`,
            },
            {
              label: 'Conversations actives',
              value: metrics.activeConversations,
              hint: 'En cours',
            },
            {
              label: 'Tickets ouverts',
              value: metrics.openTickets,
              hint: isAgent ? 'À votre charge' : 'En traitement',
            },
            {
              label: isAgent ? 'Attente client' : 'À attribuer',
              value: waitingMetric,
              hint: waitingMetric > 0 ? 'À prendre' : 'File dégagée',
              tone: waitingMetric > 0 ? 'amber' : 'default',
            },
            {
              label: 'Taux de résolution',
              value: totalVolume > 0 ? `${resolvedPct}%` : '—',
              hint: totalVolume > 0 ? `${metrics.resolvedTickets}/${totalVolume}` : 'Aucun volume',
            },
          ]}
        />
      </div>

      {/* Corps opérationnel 8 / 4 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <section className="lg:col-span-8 flex flex-col min-w-0">
          {normalizedData.isBrandNew ? (
            <BrandNewWorkspaceGuide workspaceSlug={currentWorkspace?.slug} />
          ) : (
            <OverviewOperationsPanel
              incident={normalizedData.focalIncident}
              queueItems={normalizedData.dispatchQueue}
              agents={agents}
              activities={normalizedData.recentActivity}
              isAgent={normalizedData.isAgent}
              onNavigate={onNavigate}
            />
          )}
        </section>

        {/* Colonne droite — Capacité équipe & Guichet public (sobre, zéro carte promo sombre) */}
        <aside className="lg:col-span-4 space-y-4 min-w-0">
          {!isAgent && (
            <div className="bg-white border border-[#E5E4DF] rounded-lg overflow-hidden">
              <SectionHeader
                title="Disponibilité équipe"
                meta={`${teamCapacity.availableOperationalCount}/${teamCapacity.totalOperationalCount || 1} dispo`}
                actions={
                  <Link
                    {...navLinkProps('/app/agents')}
                    className="text-[11.5px] font-medium text-slate-500 hover:text-[#0D1B3D] inline-flex items-center gap-0.5 transition-colors"
                  >
                    <span>Gérer</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </Link>
                }
              />

              <div className="px-4 py-2.5 border-b border-[#ECEBE6] flex items-center justify-between text-xs bg-[#FAFAF8]/40">
                <div className="flex items-center gap-2 text-slate-600">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      teamCapacity.state === 'BUSY'
                        ? 'bg-amber-500'
                        : teamCapacity.state === 'NOMINAL'
                        ? 'bg-[#16A34A]'
                        : 'bg-slate-300'
                    }`}
                  />
                  <span>
                    {teamCapacity.state === 'BUSY'
                      ? 'Charge soutenue'
                      : teamCapacity.state === 'NOMINAL'
                      ? 'Équipe opérationnelle'
                      : 'Aucun conseiller en ligne'}
                  </span>
                </div>
                <span className="tabular-nums text-slate-500">
                  <strong className="text-[#0D1B3D] font-semibold">
                    {teamCapacity.activeLoadCount}
                  </strong>{' '}
                  actifs
                </span>
              </div>

              {agents.length === 0 ? (
                <div className="px-4 py-5 text-xs text-slate-500 flex items-center justify-between">
                  <span>Aucun conseiller configuré</span>
                  <Link
                    {...navLinkProps('/app/agents')}
                    className="font-medium text-[#0D1B3D] hover:underline"
                  >
                    Inviter
                  </Link>
                </div>
              ) : (
                <div className="divide-y divide-[#ECEBE6]">
                  {agents.slice(0, 5).map((agent) => {
                    const presence = agent.presence || 'OFFLINE';
                    const availability =
                      agent.availability ||
                      (agent.status === 'AVAILABLE' ? 'AVAILABLE' : 'BUSY');
                    return (
                      <div
                        key={agent.id}
                        className="px-4 py-2.5 flex items-center justify-between gap-2.5 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              presence === 'ONLINE'
                                ? 'bg-[#16A34A]'
                                : presence === 'AWAY'
                                ? 'bg-amber-500'
                                : 'bg-slate-300'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="font-medium text-[#0D1B3D] truncate">{agent.name}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {availability === 'AVAILABLE'
                                ? 'Disponible'
                                : availability === 'DND'
                                ? 'Ne pas déranger'
                                : 'Occupé'}
                            </div>
                          </div>
                        </div>
                        <span className="text-[11.5px] text-slate-500 tabular-nums shrink-0">
                          <strong className="text-[#0D1B3D] font-medium">
                            {agent.activeChats || 0}
                          </strong>
                          /{agent.maxCapacity || 5}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="bg-white border border-[#E5E4DF] rounded-lg overflow-hidden">
            <SectionHeader
              title="Guichet public"
              actions={
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-slate-600">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      currentWorkspace?.isPublic !== false ? 'bg-[#16A34A]' : 'bg-slate-300'
                    }`}
                  />
                  <span>{currentWorkspace?.isPublic !== false ? 'En ligne' : 'Masqué'}</span>
                </span>
              }
            />

            <div className="p-4 space-y-3">
              {currentWorkspace?.slug && (
                <div className="px-2.5 py-2 rounded-md bg-[#FAFAF8] border border-[#ECEBE6] text-[11.5px] font-mono text-slate-600 truncate">
                  /entreprises/{currentWorkspace.slug}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {currentWorkspace?.slug && (
                  <a
                    href={`/entreprises/${currentWorkspace.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-medium active:scale-[0.98] transition-colors"
                  >
                    <span>Ouvrir le guichet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                {canManageBilling ? (
                  <Link
                    {...navLinkProps('/app/billing')}
                    className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-white hover:bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] text-xs font-medium transition-colors"
                  >
                    <span>Abonnement</span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
                  </Link>
                ) : (
                  <Link
                    {...navLinkProps('/app/analytics')}
                    className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-white hover:bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] text-xs font-medium transition-colors"
                  >
                    <span>Statistiques</span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
                  </Link>
                )}
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

export default AppDashboardView;
