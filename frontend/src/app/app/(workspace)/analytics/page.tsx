'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  BarChart3,
  RefreshCw,
  FolderKanban,
  CheckCircle2,
  Users,
  AlertCircle,
  MessageSquare,
  ArrowUpRight,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi } from '@/lib/api';
import { MetricStrip } from '@/components/workspace/design-system';

interface AnalyticsData {
  period: string;
  kpis: Array<{ label: string; value: string; change: string | null }>;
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

export default function AnalyticsPage() {
  const { currentWorkspace } = useWorkspace();
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchAnalytics = async () => {
    if (!currentWorkspace?.id) return;
    try {
      setError(null);
      const res = await workspaceApi.getAnalytics(currentWorkspace.id);
      setData(res || null);
    } catch (err: any) {
      console.error('Failed to load analytics:', err);
      setError(err?.message || 'Impossible de charger les statistiques d’activité.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchAnalytics();
  }, [currentWorkspace?.id]);

  const handleRefresh = () => {
    setRefreshing(true);
    fetchAnalytics();
  };

  const totalRequests = Number(data?.kpis?.find((k) => k.label.includes('Total Demandes'))?.value || '0');
  const ticketsCreated = Number(data?.kpis?.find((k) => k.label.includes('Tickets Créés'))?.value || '0');
  const ticketsResolved = Number(data?.kpis?.find((k) => k.label.includes('Tickets Résolus'))?.value || '0');
  const resolutionRate = ticketsCreated > 0 ? Math.round((ticketsResolved / ticketsCreated) * 100) : null;

  return (
    <div className="space-y-5">
      {/* Barre de contexte compacte */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E4DF] pb-3">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-[#0D1B3D] font-display">
            Performance & volumes
          </h2>
          <span className="text-xs text-slate-500">
            · {data?.period || 'Derniers 30 jours'}
          </span>
        </div>

        <button
          onClick={handleRefresh}
          disabled={refreshing || loading}
          className="px-2.5 h-8 rounded-md bg-white hover:bg-[#FAFAF8] text-[#0D1B3D] text-xs font-medium border border-[#E5E4DF] transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-slate-400 ${refreshing ? 'animate-spin text-[#0D1B3D]' : ''}`} />
          <span>Actualiser</span>
        </button>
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
            className="px-3 py-1.5 rounded-lg bg-white border border-rose-200 font-semibold text-rose-900 hover:bg-rose-100/60 transition-colors"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* Bandeau synthétique des 4 indicateurs réels */}
      <MetricStrip
        items={[
          {
            label: 'Demandes reçues',
            value: loading ? '—' : totalRequests,
            hint: 'Guichet public',
          },
          {
            label: 'Dossiers & Tickets',
            value: loading ? '—' : ticketsCreated,
            hint: 'Pris en charge',
          },
          {
            label: 'Dossiers clôturés',
            value: loading ? '—' : ticketsResolved,
            hint: 'Résolus',
          },
          {
            label: 'Taux de résolution',
            value: loading ? '—' : (resolutionRate !== null ? `${resolutionRate}%` : '—'),
            hint: resolutionRate !== null ? 'Résolus / créés' : 'En attente de volume',
          },
        ]}
      />

      {/* Grille détaillée : Motifs et Performances équipe */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E5E4DF] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#E5E4DF] bg-[#FAFAF8]/60 flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-[#0D1B3D]">
              Répartition par motif SAV
            </h3>
            <span className="text-[11px] text-slate-400 tabular-nums">
              {data?.topIssues?.length || 0} catégorie{(data?.topIssues?.length || 0) > 1 ? 's' : ''}
            </span>
          </div>

          <div className="p-4">
            {loading ? (
              <div className="space-y-3 py-2">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-6 bg-[#F5F4F0] rounded animate-pulse" />
                ))}
              </div>
            ) : (!data?.topIssues || data.topIssues.length === 0) ? (
              <div className="py-8 text-center space-y-1">
                <p className="text-xs text-slate-500">
                  Aucun motif répertorié sur les 30 derniers jours.
                </p>
                <p className="text-[11px] text-slate-400">
                  Les catégories se construiront automatiquement lors de la création de vos tickets.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {data.topIssues.map((item, idx) => (
                  <div key={item.category || idx} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[#0D1B3D] font-medium">{item.category}</span>
                      <span className="text-slate-500 tabular-nums">
                        {item.count} dossier{item.count > 1 ? 's' : ''} · {item.percentage}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[#ECEBE6] overflow-hidden">
                      <div
                        className="h-full bg-[#0D1B3D] rounded-full"
                        style={{ width: `${item.percentage}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Performance réelle par collaborateur */}
        <div className="bg-white border border-[#E5E4DF] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#E5E4DF] bg-[#FAFAF8]/60 flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-[#0D1B3D]">
              Activité de l&apos;équipe SAV
            </h3>
            <span className="text-[11px] text-slate-400 tabular-nums">
              {data?.agentPerformance?.length || 0} actif{(data?.agentPerformance?.length || 0) > 1 ? 's' : ''}
            </span>
          </div>

          {loading ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-8 bg-[#F5F4F0] rounded animate-pulse" />
              ))}
            </div>
          ) : (!data?.agentPerformance || data.agentPerformance.length === 0) ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-xs text-slate-500">
                Aucun membre d&apos;équipe n&apos;a encore traité de ticket.
              </p>
              <Link
                href="/app/agents"
                className="text-xs text-[#0D1B3D] font-medium hover:underline inline-flex items-center gap-1"
              >
                <span>Inviter des collaborateurs</span>
                <ArrowUpRight className="w-3 h-3" />
              </Link>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="zalisk-table-head">
                  <th className="py-2 px-4 font-medium">Collaborateur</th>
                  <th className="py-2 px-3 font-medium text-right">Confiés</th>
                  <th className="py-2 px-3 font-medium text-right">Résolus</th>
                  <th className="py-2 px-4 font-medium text-right">Efficacité</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECEBE6] text-xs">
                {data.agentPerformance.map((a) => {
                  const pct = a.handled > 0 ? Math.round((a.resolved / a.handled) * 100) : null;
                  return (
                    <tr key={a.agentId} className="hover:bg-[#FAFAF8]">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[#0D1B3D] truncate">{a.name}</div>
                        <div className="text-[11px] text-slate-400 capitalize">{a.role.toLowerCase()}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-600 tabular-nums">{a.handled}</td>
                      <td className="py-2.5 px-3 text-right font-medium text-[#0D1B3D] tabular-nums">{a.resolved}</td>
                      <td className="py-2.5 px-4 text-right text-slate-600 tabular-nums">
                        {pct !== null ? `${pct}%` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
