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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-slate-500">
          Période analysée : <strong className="text-[#0D1B3D]">{data?.period || 'Derniers 30 jours'}</strong>
        </span>

        <button
          onClick={handleRefresh}
          disabled={refreshing || loading}
          className="px-3 h-8 rounded-lg bg-white hover:bg-[#F4F3EF] text-[#0D1B3D] text-xs font-medium border border-[#E5E4DF] transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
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
            hint: 'Messages initiés sur le guichet public',
            icon: <MessageSquare className="w-3.5 h-3.5" />,
          },
          {
            label: 'Dossiers & Tickets',
            value: loading ? '—' : ticketsCreated,
            hint: 'Dossiers SAV pris en charge',
            icon: <FolderKanban className="w-3.5 h-3.5" />,
          },
          {
            label: 'Dossiers clôturés',
            value: loading ? '—' : ticketsResolved,
            hint: 'Réclamations menées à résolution',
            tone: 'emerald',
            icon: <CheckCircle2 className="w-3.5 h-3.5" />,
          },
          {
            label: 'Taux de résolution',
            value: loading ? '—' : (resolutionRate !== null ? `${resolutionRate}%` : '—'),
            hint: resolutionRate !== null ? 'Dossiers résolus / créés' : 'En attente de volume',
            icon: <BarChart3 className="w-3.5 h-3.5" />,
          },
        ]}
      />

      {/* Grille détaillée : Motifs et Performances équipe */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="p-5 sm:p-6 rounded-2xl zalisk-surface space-y-4">
          <h3 className="text-[13px] font-bold tracking-[-0.015em] text-[#0D1B3D] border-b border-[#0D1B3D]/8 pb-3">
            Répartition par motif SAV
          </h3>

          {loading ? (
            <div className="space-y-3 py-4">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-6 bg-[#F4F3EF] rounded-lg animate-pulse" />
              ))}
            </div>
          ) : (!data?.topIssues || data.topIssues.length === 0) ? (
            <div className="py-8 text-center space-y-1.5">
              <p className="text-xs text-slate-500">
                Aucun motif répertorié sur les 30 derniers jours.
              </p>
              <p className="text-[11px] text-slate-400">
                Les catégories se construiront automatiquement lors de la création de vos tickets.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              {data.topIssues.map((item, idx) => (
                <div key={item.category || idx} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#0D1B3D] font-semibold">{item.category}</span>
                    <span className="text-slate-500 font-medium tabular-nums">
                      {item.count} dossier{item.count > 1 ? 's' : ''} ({item.percentage}%)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#F4F3EF] overflow-hidden">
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

        {/* Performance réelle par collaborateur */}
        <div className="p-5 sm:p-6 rounded-2xl zalisk-surface space-y-4">
          <h3 className="text-[13px] font-bold tracking-[-0.015em] text-[#0D1B3D] border-b border-[#0D1B3D]/8 pb-3 flex items-center justify-between">
            <span>Activité de l&apos;équipe SAV</span>
            <Users className="w-3.5 h-3.5 text-slate-400" />
          </h3>

          {loading ? (
            <div className="space-y-3 py-4">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-8 bg-[#F4F3EF] rounded-lg animate-pulse" />
              ))}
            </div>
          ) : (!data?.agentPerformance || data.agentPerformance.length === 0) ? (
            <div className="py-8 text-center space-y-2">
              <p className="text-xs text-slate-500">
                Aucun membre d&apos;équipe n&apos;a encore traité de ticket.
              </p>
              <Link
                href="/app/agents"
                className="text-xs text-[#0D1B3D] font-semibold hover:underline inline-flex items-center gap-1"
              >
                <span>Inviter des collaborateurs</span>
                <ArrowUpRight className="w-3 h-3" />
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-[#E5E4DF] text-xs">
              {data.agentPerformance.map((a) => (
                <div key={a.agentId} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-[#0D1B3D] font-semibold block truncate">{a.name}</span>
                    <span className="text-slate-400 text-[11px] capitalize">Rôle : {a.role.toLowerCase()}</span>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <span className="text-[#15803D] font-semibold block">
                      {a.resolved} résolu{a.resolved > 1 ? 's' : ''} / {a.handled} confié{a.handled > 1 ? 's' : ''}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {a.handled > 0 ? `${Math.round((a.resolved / a.handled) * 100)}% d'efficacité` : 'En attente d’assignation'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
