'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  RefreshCw,
  Users,
  AlertCircle,
  ArrowUpRight,
  Sparkles,
  Star,
  Clock,
  BookOpen,
  Globe,
  TrendingUp,
  CheckCircle2,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi } from '@/lib/api';

interface AnalyticsData {
  period: string;
  periodDays?: number;
  kpis: Array<{ label: string; value: string; change: string | null }>;
  roi?: {
    totalConversations: number;
    prevPeriodConversations: number;
    conversationsDeltaPct: number | null;
    aiAutonomousCount: number;
    aiAutonomousRate: number | null;
    aiAssistedCount: number;
    escalatedConvCount: number;
    escalationRate: number | null;
    avgFirstResponseAiSec: number | null;
    avgFirstResponseHumanSec: number | null;
    avgTicketResolutionMin: number | null;
    ticketsCreated: number;
    ticketsResolved: number;
  };
  csat?: {
    avgScore: number | null;
    satisfiedRate: number | null;
    totalResponses: number;
    distribution: Array<{ score: number; count: number; pct: number }>;
    recentFeedback: Array<{
      ticketReference: string;
      score: number;
      comment: string | null;
      ratedAt: string;
      customerName: string;
    }>;
  };
  channels?: Array<{
    channel: string;
    label: string;
    count: number;
    percentage: number;
  }>;
  knowledgeGaps?: Array<{
    question: string;
    reason: string;
    count: number;
    lastSeenAt: string;
    conversationId: string;
  }>;
  topIssues: Array<{ category: string; count: number; percentage: number }>;
  agentPerformance: Array<{
    agentId: string;
    name: string;
    role: string;
    handled: number;
    resolved: number;
    avgTime: string | null;
    satisfaction: string | null;
  }>;
}

function formatSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  if (sec < 60) return `${sec} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

function formatMinutes(min: number | null | undefined): string {
  if (min === null || min === undefined) return '—';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

export default function AnalyticsPage() {
  const { currentWorkspace } = useWorkspace();
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchAnalytics = useCallback(
    async (selectedDays: 7 | 30 | 90) => {
      if (!currentWorkspace?.id) return;
      try {
        setError(null);
        const res = await workspaceApi.getAnalytics(currentWorkspace.id, selectedDays);
        setData(res || null);
      } catch (err: any) {
        console.error('Failed to load analytics:', err);
        setError(err?.message || 'Impossible de charger les statistiques d’activité.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [currentWorkspace?.id]
  );

  useEffect(() => {
    setLoading(true);
    fetchAnalytics(days);
  }, [days, fetchAnalytics]);

  const handleRefresh = () => {
    setRefreshing(true);
    fetchAnalytics(days);
  };

  const roi = data?.roi;
  const csat = data?.csat;
  const channels = data?.channels || [];
  const knowledgeGaps = data?.knowledgeGaps || [];

  const ticketResolutionRate =
    roi && roi.ticketsCreated > 0
      ? Math.round((roi.ticketsResolved / roi.ticketsCreated) * 100)
      : null;

  return (
    <div className="space-y-5">
      {/* Barre de contexte + sélecteur de période */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E4DF] pb-3">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#0D1B3D] font-display">
            ROI, IA &amp; Satisfaction client
          </h2>
          <span className="text-xs text-slate-500">
            · {data?.period || `${days} derniers jours`}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex p-0.5 rounded-lg bg-[#F5F4F0] border border-[#E5E4DF]">
            {([7, 30, 90] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`h-7 px-2.5 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                  days === d
                    ? 'bg-[#0D1B3D] text-white'
                    : 'text-slate-600 hover:text-[#0D1B3D]'
                }`}
              >
                {d}j
              </button>
            ))}
          </div>

          <button
            onClick={handleRefresh}
            disabled={refreshing || loading}
            className="px-2.5 h-8 rounded-lg bg-white hover:bg-[#FAFAF8] text-[#0D1B3D] text-xs font-medium border border-[#E5E4DF] transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-slate-400 ${
                refreshing ? 'animate-spin text-[#0D1B3D]' : ''
              }`}
            />
            <span>Actualiser</span>
          </button>
        </div>
      </div>

      {/* Alerte erreur */}
      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-semibold">{error}</span>
          </div>
          <button
            onClick={handleRefresh}
            className="px-3 py-1.5 rounded-lg bg-white border border-rose-200 font-semibold text-rose-900 hover:bg-rose-100/60 transition-colors cursor-pointer"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* 4 KPI Dirigeants */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* 1. Résolution IA autonome */}
        <div className="bg-white border border-[#E5E4DF] rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-medium">Résolution IA autonome</span>
            <Sparkles className="w-4 h-4 text-[#0D1B3D]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-[26px] font-bold tracking-tight text-[#0D1B3D] font-display tabular-nums">
              {loading
                ? '—'
                : roi?.aiAutonomousRate !== null && roi?.aiAutonomousRate !== undefined
                ? `${roi.aiAutonomousRate}%`
                : '0%'}
            </span>
            {!loading && roi && (
              <span className="text-[11.5px] text-slate-500 tabular-nums">
                {roi.aiAutonomousCount} / {roi.totalConversations} conv.
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-slate-500">
            Échanges gérés sans mobiliser un agent humain
          </p>
        </div>

        {/* 2. Satisfaction client CSAT */}
        <div className="bg-white border border-[#E5E4DF] rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-medium">Satisfaction client (CSAT)</span>
            <Star className="w-4 h-4 text-amber-500 fill-amber-400" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-[26px] font-bold tracking-tight text-[#0D1B3D] font-display tabular-nums">
              {loading
                ? '—'
                : csat?.avgScore !== null && csat?.avgScore !== undefined
                ? `${csat.avgScore.toFixed(1)}/5`
                : '—'}
            </span>
            {!loading && csat && csat.totalResponses > 0 && (
              <span className="text-[11.5px] font-semibold text-[#0D1B3D] bg-[#F5F4F0] px-1.5 py-0.5 rounded tabular-nums">
                {csat.satisfiedRate}% satisfaits
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-slate-500 tabular-nums">
            {csat && csat.totalResponses > 0
              ? `Basé sur ${csat.totalResponses} avis client${csat.totalResponses > 1 ? 's' : ''}`
              : 'En attente des premiers avis post-résolution'}
          </p>
        </div>

        {/* 3. Temps moyen de réponse & résolution */}
        <div className="bg-white border border-[#E5E4DF] rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-medium">1re réponse IA / Humain</span>
            <Clock className="w-4 h-4 text-[#0D1B3D]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-[26px] font-bold tracking-tight text-[#0D1B3D] font-display tabular-nums">
              {loading ? '—' : formatSeconds(roi?.avgFirstResponseAiSec)}
            </span>
            {!loading && roi?.avgFirstResponseHumanSec !== null && (
              <span className="text-[11.5px] text-slate-500 tabular-nums">
                · Agent : {formatSeconds(roi?.avgFirstResponseHumanSec)}
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-slate-500 tabular-nums">
            Résolution moyenne ticket :{' '}
            <span className="font-medium text-[#0D1B3D]">
              {formatMinutes(roi?.avgTicketResolutionMin)}
            </span>
          </p>
        </div>

        {/* 4. Volume & Tickets */}
        <div className="bg-white border border-[#E5E4DF] rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-medium">Demandes &amp; Tickets</span>
            <TrendingUp className="w-4 h-4 text-[#0D1B3D]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-[26px] font-bold tracking-tight text-[#0D1B3D] font-display tabular-nums">
              {loading ? '—' : roi?.totalConversations ?? 0}
            </span>
            {!loading && roi?.conversationsDeltaPct !== null && roi?.conversationsDeltaPct !== undefined && (
              <span className="text-[11.5px] font-semibold text-[#0D1B3D] bg-[#F5F4F0] px-1.5 py-0.5 rounded tabular-nums">
                {roi.conversationsDeltaPct >= 0 ? '+' : ''}
                {roi.conversationsDeltaPct}%
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-slate-500 tabular-nums">
            {roi?.ticketsCreated ?? 0} ticket{(roi?.ticketsCreated ?? 0) > 1 ? 's' : ''}
            {ticketResolutionRate !== null ? ` · ${ticketResolutionRate}% résolus` : ''}
          </p>
        </div>
      </div>

      {/* Ligne 2 : Lacunes de connaissances actionnables + Détail CSAT */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Lacunes de connaissances détectées */}
        <div className="lg:col-span-7 bg-white border border-[#E5E4DF] rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[#0D1B3D] font-display flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-[#0D1B3D]" />
                  <span>Questions sans réponse détectées</span>
                </h3>
                <p className="text-[11.5px] text-slate-500 mt-0.5">
                  Demandes où l&apos;IA a transféré à un conseiller faute d&apos;information documentée.
                </p>
              </div>
              <Link
                href="/app/knowledge"
                className="h-7 px-2.5 rounded-lg bg-[#0D1B3D] hover:bg-[#15295B] text-white text-[11.5px] font-medium inline-flex items-center gap-1 transition-colors"
              >
                <span>Enrichir la base</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {loading ? (
              <div className="py-8 text-center text-xs text-slate-400">Chargement…</div>
            ) : knowledgeGaps.length === 0 ? (
              <div className="py-8 px-4 rounded-xl bg-[#FAFAF8] border border-dashed border-[#E5E4DF] text-center space-y-1.5">
                <CheckCircle2 className="w-5 h-5 text-[#0D1B3D] mx-auto" />
                <p className="text-xs font-semibold text-[#0D1B3D]">
                  Aucune lacune critique détectée sur la période
                </p>
                <p className="text-[11.5px] text-slate-500">
                  Dès qu&apos;une question récurrente provoquera une escalade faute de source, elle apparaîtra ici pour enrichir votre IA en 1 clic.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#F0EFEA]">
                {knowledgeGaps.map((gap, idx) => (
                  <div
                    key={`${gap.conversationId}-${idx}`}
                    className="py-2.5 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-medium text-[#0D1B3D] leading-snug">
                        « {gap.question} »
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {gap.reason} · {gap.count} occurrence{gap.count > 1 ? 's' : ''}
                      </p>
                    </div>
                    <Link
                      href="/app/knowledge"
                      className="shrink-0 h-7 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] hover:border-[#0D1B3D] text-[11px] font-medium text-[#0D1B3D] inline-flex items-center gap-1 transition-colors"
                    >
                      <span>Ajouter</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Détail CSAT + Distribution étoiles */}
        <div className="lg:col-span-5 bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-semibold text-[#0D1B3D] font-display">
              Répartition CSAT
            </h3>
            <span className="text-[11.5px] text-slate-500 tabular-nums">
              {csat?.totalResponses ?? 0} note{(csat?.totalResponses ?? 0) > 1 ? 's' : ''}
            </span>
          </div>

          <div className="space-y-2">
            {(csat?.distribution || [5, 4, 3, 2, 1].map((s) => ({ score: s, count: 0, pct: 0 }))).map(
              (row) => (
                <div key={row.score} className="flex items-center gap-2.5 text-xs">
                  <span className="w-8 font-medium text-[#0D1B3D] tabular-nums inline-flex items-center gap-0.5">
                    {row.score}★
                  </span>
                  <div className="flex-1 h-2 rounded-full bg-[#F1F0EB] overflow-hidden">
                    <div
                      style={{ width: `${row.pct}%` }}
                      className={`h-full rounded-full transition-all ${
                        row.score >= 4
                          ? 'bg-[#0D1B3D]'
                          : row.score === 3
                          ? 'bg-amber-400'
                          : 'bg-rose-500'
                      }`}
                    />
                  </div>
                  <span className="w-10 text-right text-[11px] text-slate-500 tabular-nums">
                    {row.count}
                  </span>
                </div>
              )
            )}
          </div>

          {csat && csat.recentFeedback.length > 0 && (
            <div className="pt-3 border-t border-[#F0EFEA] space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Derniers retours clients
              </p>
              {csat.recentFeedback.slice(0, 3).map((fb, idx) => (
                <div
                  key={`${fb.ticketReference}-${idx}`}
                  className="p-2.5 rounded-lg bg-[#FAFAF8] border border-[#EEECE6] text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0D1B3D] truncate">
                      {fb.customerName} · <span className="font-mono text-[11px]">{fb.ticketReference}</span>
                    </span>
                    <span className="text-[11px] font-semibold text-amber-600 shrink-0">
                      {fb.score}/5 ★
                    </span>
                  </div>
                  {fb.comment && (
                    <p className="text-[11.5px] text-slate-600 line-clamp-2">{fb.comment}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Ligne 3 : Canaux d'acquisition (Widget vs Portail) + Performance équipe */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Origine des demandes */}
        <div className="lg:col-span-4 bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-semibold text-[#0D1B3D] font-display flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#0D1B3D]" />
              <span>Canaux entrants</span>
            </h3>
            <Link
              href="/app/settings?tab=widget"
              className="text-[11px] font-medium text-[#0D1B3D] hover:underline"
            >
              Configurer Widget
            </Link>
          </div>

          {channels.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              Aucune conversation enregistrée sur cette période.
            </p>
          ) : (
            <div className="space-y-2.5">
              {channels.map((ch) => (
                <div key={ch.channel} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#0D1B3D]">{ch.label}</span>
                    <span className="text-slate-500 tabular-nums">
                      {ch.count} ({ch.percentage}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#F1F0EB] overflow-hidden">
                    <div
                      style={{ width: `${ch.percentage}%` }}
                      className="h-full rounded-full bg-[#0D1B3D]"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Performance de l'équipe */}
        <div className="lg:col-span-8 bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-semibold text-[#0D1B3D] font-display flex items-center gap-2">
              <Users className="w-4 h-4 text-[#0D1B3D]" />
              <span>Performance de l&apos;équipe</span>
            </h3>
            <span className="text-[11.5px] text-slate-500">
              {data?.agentPerformance?.length ?? 0} membre
              {(data?.agentPerformance?.length ?? 0) > 1 ? 's' : ''}
            </span>
          </div>

          {!data?.agentPerformance?.length ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              Aucune donnée d&apos;équipe sur cette période.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#EEECE6] text-[11px] uppercase tracking-wider text-slate-400">
                    <th className="py-2 font-semibold">Conseiller</th>
                    <th className="py-2 font-semibold text-right">Tickets traités</th>
                    <th className="py-2 font-semibold text-right">Résolus</th>
                    <th className="py-2 font-semibold text-right">Temps moy.</th>
                    <th className="py-2 font-semibold text-right">CSAT</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F5F4F0]">
                  {data.agentPerformance.map((ag) => (
                    <tr key={ag.agentId} className="hover:bg-[#FAFAF8]">
                      <td className="py-2.5 font-medium text-[#0D1B3D]">
                        {ag.name}
                        <span className="ml-1.5 text-[10px] uppercase text-slate-400">
                          {ag.role}
                        </span>
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-slate-700">
                        {ag.handled}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-slate-700">
                        {ag.resolved}
                      </td>
                      <td className="py-2.5 text-right tabular-nums text-slate-500">
                        {ag.avgTime || '—'}
                      </td>
                      <td className="py-2.5 text-right tabular-nums font-medium text-[#0D1B3D]">
                        {ag.satisfaction || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
