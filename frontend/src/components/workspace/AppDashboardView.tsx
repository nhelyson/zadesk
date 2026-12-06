'use client';

import React, { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import {
  RefreshCw,
  AlertCircle,
  MessageSquare,
  FolderKanban,
  Clock,
  CheckCircle2,
  ExternalLink,
  ArrowRight,
} from 'lucide-react';
import gsap from 'gsap';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi, agentApi } from '@/lib/api';
import { DashboardStats } from '@/types/workspace';
import { MonolithMetric } from './design-system';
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

  const containerRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion || loading || !containerRef.current) return;

    const ctx = gsap.context(() => {
      gsap.fromTo(
        '.dashboard-plane',
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 0.42, stagger: 0.06, ease: 'power3.out', clearProps: 'transform' }
      );
    }, containerRef);

    return () => ctx.revert();
  }, [loading]);

  const normalizedData = normalizeDashboardStats(stats, userRole, user?.id, agents);
  const { metrics, teamCapacity } = normalizedData;

  const waitingMetric = isAgent ? teamCapacity.waitingCount : metrics.waitingAgent;
  const totalVolume = Math.max(metrics.totalTickets, metrics.openTickets + metrics.resolvedTickets);
  const resolvedPct =
    totalVolume > 0 ? Math.round((metrics.resolvedTickets / totalVolume) * 100) : 0;
  const openPct = totalVolume > 0 ? Math.max(0, 100 - resolvedPct) : 0;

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
      <div
        className={`space-y-6 select-none animate-pulse ${
          previewStats ? '' : 'lg:min-h-[calc(100dvh-6.25rem)] lg:flex lg:flex-col'
        }`}
        aria-busy="true"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 h-36 bg-white rounded-xl border border-[#E5E4DF]" />
          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="h-36 bg-white rounded-xl border border-[#E5E4DF]" />
            <div className="h-36 bg-white rounded-xl border border-[#E5E4DF]" />
            <div className="h-36 bg-white rounded-xl border border-[#E5E4DF]" />
          </div>
        </div>
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 min-h-[280px] bg-white rounded-2xl border border-[#E5E4DF]" />
          <div className="lg:col-span-4 min-h-[280px] bg-white rounded-2xl border border-[#E5E4DF]" />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`space-y-6 select-none ${
        previewStats ? '' : 'lg:min-h-[calc(100dvh-6.25rem)] lg:flex lg:flex-col'
      }`}
    >
      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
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
            className="px-3 min-h-[34px] rounded-lg bg-rose-100 font-semibold hover:bg-rose-200 cursor-pointer shrink-0"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* En-tête optique & actions tactiles */}
      <div className="dashboard-plane flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            {currentWorkspace?.isPublic !== false && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white/85 border border-[#0D1B3D]/8 text-[11px] font-medium text-slate-600 shadow-[0_1px_2px_rgba(13,27,61,0.04)]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                <span>Guichet en ligne</span>
              </span>
            )}
            <span className="text-[11.5px] font-medium text-slate-400">
              {currentWorkspace?.name || 'Zalisk'}
            </span>
          </div>
          <h2 className="text-[20px] sm:text-[22px] font-bold tracking-[-0.025em] text-[#0D1B3D] leading-tight">
            {isAgent
              ? `Bonjour ${user?.firstName || 'Conseiller'}, voici vos dossiers actifs`
              : `Pilotage de l’activité client`}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setRefreshing(true);
              fetchStats();
            }}
            disabled={refreshing}
            className="h-9 px-3 rounded-xl bg-white/90 border border-[#0D1B3D]/10 shadow-[0_1px_2px_rgba(13,27,61,0.04),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-white hover:border-[#0D1B3D]/18 active:scale-[0.97] flex items-center gap-1.5 text-xs font-medium text-[#0D1B3D] transition-all cursor-pointer"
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
            className="h-9 px-3.5 rounded-xl bg-white/90 border border-[#0D1B3D]/10 shadow-[0_1px_2px_rgba(13,27,61,0.04),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-white hover:border-[#0D1B3D]/18 active:scale-[0.97] text-[#0D1B3D] text-xs font-semibold flex items-center gap-1.5 transition-all"
          >
            <FolderKanban className="w-3.5 h-3.5 text-slate-500" />
            <span>Demandes</span>
          </Link>

          <Link
            {...navLinkProps('/app/conversations')}
            className="h-9 px-4 rounded-xl bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_4px_14px_-4px_rgba(13,27,61,0.42)] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_8px_20px_-6px_rgba(13,27,61,0.48)] active:scale-[0.97] flex items-center gap-1.5 transition-all"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Conversations</span>
          </Link>
        </div>
      </div>

      {/* Bandeau indicateurs hiérarchisé (Profondeur spatiale + lisibilité optique) */}
      <div className="dashboard-plane grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Indicateur maître : Volume total & progression */}
        <div className="relative overflow-hidden lg:col-span-5 rounded-2xl zalisk-surface zalisk-surface-interactive p-5 sm:p-6 flex flex-col justify-between">
          <span
            aria-hidden="true"
            className="absolute inset-x-5 top-0 h-[2px] rounded-b-full bg-[#0D1B3D]"
          />
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                Volume total des dossiers
              </span>
              <div className="mt-2 flex items-baseline gap-3 flex-wrap">
                <span className="text-[36px] sm:text-[40px] font-bold text-[#0D1B3D] zalisk-kpi-numeral">
                  {totalVolume}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50/90 border border-emerald-200/70 text-[11px] font-semibold text-[#15803D]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  {metrics.activeConversations} conversation{metrics.activeConversations > 1 ? 's' : ''} active
                  {metrics.activeConversations > 1 ? 's' : ''}
                </span>
              </div>
            </div>
            <Link
              {...navLinkProps(isAgent ? '/app/tickets' : '/app/analytics')}
              className="text-xs font-semibold text-slate-500 hover:text-[#0D1B3D] transition-colors shrink-0 inline-flex items-center gap-1"
            >
              <span>{isAgent ? 'Détails' : 'Statistiques'}</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          <div className="mt-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="font-medium">Taux de résolution</span>
              <span className="tabular-nums font-bold text-[#0D1B3D]">
                {totalVolume > 0 ? `${resolvedPct}%` : '—'}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-[#EEECE6] overflow-hidden flex shadow-[inset_0_1px_2px_rgba(13,27,61,0.06)]">
              <div
                className="h-full bg-[#0D1B3D] rounded-l-full transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                style={{ width: `${resolvedPct}%` }}
              />
              <div
                className="h-full bg-[#C9CFD9] transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                style={{ width: `${openPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11.5px] text-slate-500 tabular-nums">
              <span>
                <strong className="font-semibold text-[#0D1B3D]">{metrics.resolvedTickets}</strong> clôturés
              </span>
              <span>
                <strong className="font-semibold text-[#0D1B3D]">{metrics.openTickets}</strong> en traitement
              </span>
            </div>
          </div>
        </div>

        {/* 3 indicateurs opérationnels alignés */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <MonolithMetric
            tone="stone"
            icon={<FolderKanban className="w-4 h-4" />}
            label="Tickets ouverts"
            value={metrics.openTickets}
            subtext={isAgent ? 'À votre charge' : 'Dossiers actifs'}
            trend={
              metrics.openTickets > 0
                ? { value: 'En cours', isNeutral: true }
                : { value: 'À jour', isPositive: true }
            }
          />
          <MonolithMetric
            tone="champagne"
            icon={<Clock className="w-4 h-4" />}
            label={isAgent ? 'Attente client' : 'À attribuer'}
            value={waitingMetric}
            subtext={isAgent ? 'Relance attendue' : 'Sans conseiller'}
            trend={
              waitingMetric > 0
                ? { value: 'Prioritaire', isPositive: false }
                : { value: 'Aucune attente', isPositive: true }
            }
          />
          <MonolithMetric
            tone="forest"
            icon={<CheckCircle2 className="w-4 h-4" />}
            label="Dossiers résolus"
            value={metrics.resolvedTickets}
            subtext="Total clôturé"
            trend={{
              value: totalVolume > 0 ? `${resolvedPct}%` : '—',
              isPositive: true,
            }}
          />
        </div>
      </div>

      {/* Grille principale 8 / 4 */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <section className="dashboard-plane lg:col-span-8 flex flex-col min-w-0">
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

        <aside className="dashboard-plane lg:col-span-4 flex flex-col min-w-0 lg:pt-10">
          <div className="relative overflow-hidden h-full rounded-2xl zalisk-navy-surface text-white p-5 sm:p-6 flex flex-col justify-between gap-6">
            {/* Ambient subtle depth glow inside navy card */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-20 -right-16 w-56 h-56 rounded-full bg-[#22C55E]/12 blur-3xl"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-24 -left-16 w-52 h-52 rounded-full bg-white/[0.06] blur-3xl"
            />

            <div className="relative z-10 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="font-semibold uppercase tracking-[0.06em] text-[10.5px] text-slate-300/90">
                  Guichet SAV Public
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/10 border border-white/12 text-[11px] font-medium text-white backdrop-blur-md">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  {currentWorkspace?.isPublic !== false ? 'En ligne' : 'Masqué'}
                </span>
              </div>

              <h3 className="text-[21px] font-bold tracking-[-0.025em] leading-snug text-white">
                {currentWorkspace?.name || 'Votre espace client'}
              </h3>

              <p className="text-[12.5px] text-slate-300/90 leading-relaxed">
                {canManageBilling
                  ? 'Vos clients vous écrivent directement sans inscription. Suivez l’équipe et vos dossiers en temps réel.'
                  : 'Accédez à la file de conversations entrantes et traitez les demandes prioritaires.'}
              </p>
            </div>

            <div className="relative z-10 space-y-5">
              <div className="pt-4 border-t border-white/12 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    teamCapacity.state === 'BUSY'
                      ? 'bg-amber-400'
                      : teamCapacity.state === 'NOMINAL'
                      ? 'bg-[#22C55E]'
                      : 'bg-slate-400'
                  }`}
                />
                <span className="text-white font-semibold tabular-nums">
                  {teamCapacity.availableOperationalCount}/{teamCapacity.totalOperationalCount || 1}
                </span>
                <span>conseillers dispo</span>
                <span className="text-white/25">·</span>
                <span className="text-white font-semibold tabular-nums">
                  {teamCapacity.activeLoadCount}
                </span>
                <span>actifs</span>
                {teamCapacity.waitingCount > 0 && (
                  <>
                    <span className="text-white/25">·</span>
                    <span className="text-amber-300 font-medium tabular-nums">
                      {teamCapacity.waitingCount} en attente
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {currentWorkspace?.slug && (
                  <a
                    href={`/entreprises/${currentWorkspace.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl bg-white hover:bg-[#F8F7F3] text-[#0D1B3D] text-xs font-semibold shadow-[0_8px_22px_-6px_rgba(0,0,0,0.45)] active:scale-[0.97] transition-all"
                  >
                    <span>Ouvrir le guichet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                {canManageBilling ? (
                  <Link
                    {...navLinkProps('/app/billing')}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/10 text-slate-100 text-xs font-medium active:scale-[0.97] transition-all"
                  >
                    <span>Abonnement</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                ) : (
                  <Link
                    {...navLinkProps('/app/conversations')}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/10 text-slate-100 text-xs font-medium active:scale-[0.97] transition-all"
                  >
                    <span>Conversations</span>
                    <ArrowRight className="w-3.5 h-3.5" />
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
