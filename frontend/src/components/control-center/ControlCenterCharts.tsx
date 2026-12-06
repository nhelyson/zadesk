'use client';

import React, { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  PieChart as PieChartIcon,
  ShieldAlert,
  TrendingUp,
  Users,
  ArrowUpRight,
  Zap,
} from 'lucide-react';
import {
  AuditCategory,
  AuditSeverity,
  ControlCenterAlertsResponse,
  ControlCenterEvent,
  ControlCenterTeamMember,
} from '@/types/controlCenter';
import { AUDIT_CATEGORY_LABELS } from '@/lib/controlCenterFormatter';

export interface ControlCenterChartsProps {
  events: ControlCenterEvent[];
  members: ControlCenterTeamMember[];
  alerts: ControlCenterAlertsResponse | null;
  onFilterCategory?: (category: AuditCategory) => void;
  onFilterSeverity?: (severity: AuditSeverity) => void;
  onJumpTeam?: (filter?: 'ALL' | 'ONLINE' | 'UNAVAILABLE' | 'OFFLINE') => void;
}

type TimeRange = '24h' | '7d';

interface TimeBucket {
  key: string;
  label: string;
  fullLabel: string;
  total: number;
  customerOps: number; // CONVERSATION + TICKET
  warnings: number;
  criticals: number;
}

const CATEGORY_COLORS: Record<AuditCategory, { hex: string; bg: string; label: string }> = {
  CONVERSATION: { hex: '#0D1B3D', bg: 'bg-[#0D1B3D]', label: 'Conversations' },
  TICKET: { hex: '#22C55E', bg: 'bg-[#22C55E]', label: 'Demandes & Tickets' },
  PRESENCE: { hex: '#3B82F6', bg: 'bg-blue-500', label: 'Présence' },
  TEAM: { hex: '#0F766E', bg: 'bg-teal-700', label: 'Équipe & Accès' },
  AUTH: { hex: '#6366F1', bg: 'bg-indigo-500', label: 'Connexions' },
  SECURITY: { hex: '#E11D48', bg: 'bg-rose-600', label: 'Sécurité' },
  SETTINGS: { hex: '#D97706', bg: 'bg-amber-600', label: 'Paramètres' },
  BILLING: { hex: '#15803D', bg: 'bg-emerald-700', label: 'Facturation' },
  SYSTEM: { hex: '#64748B', bg: 'bg-slate-500', label: 'Système' },
};

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

export const ControlCenterCharts: React.FC<ControlCenterChartsProps> = ({
  events,
  members,
  alerts,
  onFilterCategory,
  onFilterSeverity,
  onJumpTeam,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [range, setRange] = useState<TimeRange>('24h');
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null);
  const [hoveredCat, setHoveredCat] = useState<AuditCategory | null>(null);

  // 1. Agrégation temporelle réelle (24h par tranche de 2h OU 7 jours)
  const timeline = useMemo(() => {
    const now = new Date();
    const buckets: TimeBucket[] = [];

    if (range === '24h') {
      // 12 tranches de 2 heures couvrant les 24 dernières heures
      const stepMs = 2 * 60 * 60 * 1000;
      const endMs = Math.ceil(now.getTime() / (60 * 60 * 1000)) * (60 * 60 * 1000);
      const startMs = endMs - 12 * stepMs;

      for (let i = 0; i < 12; i++) {
        const bStart = new Date(startMs + i * stepMs);
        const bEnd = new Date(startMs + (i + 1) * stepMs);
        const h1 = String(bStart.getHours()).padStart(2, '0');
        const h2 = String(bEnd.getHours()).padStart(2, '0');
        buckets.push({
          key: `24h-${i}`,
          label: `${h1}h`,
          fullLabel: `${h1}h00 – ${h2}h00`,
          total: 0,
          customerOps: 0,
          warnings: 0,
          criticals: 0,
        });
      }

      for (const evt of events) {
        const ts = new Date(evt.createdAt).getTime();
        if (Number.isNaN(ts) || ts < startMs || ts > endMs + stepMs) continue;
        const idx = Math.min(11, Math.max(0, Math.floor((ts - startMs) / stepMs)));
        const b = buckets[idx];
        b.total += 1;
        if (evt.category === 'CONVERSATION' || evt.category === 'TICKET') b.customerOps += 1;
        if (evt.severity === 'WARNING') b.warnings += 1;
        if (evt.severity === 'CRITICAL') b.criticals += 1;
      }
    } else {
      // 7 derniers jours calendaires
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'short' });
      const fullFmt = new Intl.DateTimeFormat('fr-FR', {
        weekday: 'long',
        day: '2-digit',
        month: 'short',
      });

      const dayKeys: string[] = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(today.getTime() - i * 86400000);
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        dayKeys.push(key);
        const rawShort = dayFmt.format(d).replace('.', '');
        buckets.push({
          key,
          label: rawShort.charAt(0).toUpperCase() + rawShort.slice(1),
          fullLabel: fullFmt.format(d),
          total: 0,
          customerOps: 0,
          warnings: 0,
          criticals: 0,
        });
      }

      const keyToIdx = new Map(dayKeys.map((k, idx) => [k, idx]));
      for (const evt of events) {
        const d = new Date(evt.createdAt);
        if (Number.isNaN(d.getTime())) continue;
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        const idx = keyToIdx.get(key);
        if (idx === undefined) continue;
        const b = buckets[idx];
        b.total += 1;
        if (evt.category === 'CONVERSATION' || evt.category === 'TICKET') b.customerOps += 1;
        if (evt.severity === 'WARNING') b.warnings += 1;
        if (evt.severity === 'CRITICAL') b.criticals += 1;
      }
    }

    const totalInRange = buckets.reduce((s, b) => s + b.total, 0);
    const totalCustomerOps = buckets.reduce((s, b) => s + b.customerOps, 0);
    const maxVal = Math.max(1, ...buckets.map((b) => b.total));
    const peakBucket = buckets.reduce((best, b) => (b.total > best.total ? b : best), buckets[0]);

    return { buckets, totalInRange, totalCustomerOps, maxVal, peakBucket };
  }, [events, range]);

  // 2. Répartition réelle par catégorie (Donut)
  const categoryStats = useMemo(() => {
    const counts = new Map<AuditCategory, number>();
    for (const evt of events) {
      counts.set(evt.category, (counts.get(evt.category) || 0) + 1);
    }
    const total = events.length;
    const rows = Array.from(counts.entries())
      .map(([category, count]) => ({
        category,
        count,
        pct: total > 0 ? Math.round((count / total) * 100) : 0,
        color: CATEGORY_COLORS[category]?.hex || '#0D1B3D',
        label: AUDIT_CATEGORY_LABELS[category] || CATEGORY_COLORS[category]?.label || category,
      }))
      .sort((a, b) => b.count - a.count);

    return { total, rows };
  }, [events]);

  // 3. Répartition de gravité & Top acteurs humains réels
  const severityAndActors = useMemo(() => {
    let info = 0;
    let warning = 0;
    let critical = 0;
    const actorMap = new Map<string, { name: string; count: number; isHuman: boolean }>();

    for (const evt of events) {
      if (evt.severity === 'CRITICAL') critical += 1;
      else if (evt.severity === 'WARNING') warning += 1;
      else info += 1;

      const key = evt.userId || evt.actorName || (evt.actorType === 'HUMAN' ? 'Collaborateur' : 'Système Zalisk');
      const displayName =
        evt.actorName || (evt.actorType === 'HUMAN' ? 'Collaborateur' : 'Automatisme Zalisk');
      const existing = actorMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        actorMap.set(key, { name: displayName, count: 1, isHuman: evt.actorType === 'HUMAN' });
      }
    }

    const total = Math.max(1, info + warning + critical);
    const topActors = Array.from(actorMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    const maxActorCount = Math.max(1, topActors[0]?.count || 1);

    return {
      info,
      warning,
      critical,
      infoPct: Math.round((info / total) * 100),
      warningPct: Math.round((warning / total) * 100),
      criticalPct: Math.round((critical / total) * 100),
      topActors,
      maxActorCount,
      hasEvents: events.length > 0,
    };
  }, [events]);

  // 4. Santé & saturation de l'équipe (données temps réel)
  const teamTelemetry = useMemo(() => {
    const activeMembers = members.filter((m) => m.accountStatus === 'ACTIVE');
    const onlineAvailable = activeMembers.filter(
      (m) => m.presence === 'ONLINE' && m.availability === 'AVAILABLE'
    ).length;
    const onlineBusy = activeMembers.filter(
      (m) => m.presence === 'ONLINE' && m.availability !== 'AVAILABLE'
    ).length;
    const away = activeMembers.filter((m) => m.presence === 'AWAY').length;
    const offline = Math.max(0, activeMembers.length - onlineAvailable - onlineBusy - away);

    const totalCapacity = activeMembers
      .filter((m) => m.presence === 'ONLINE' && m.availability === 'AVAILABLE' && m.autoAssignmentEnabled)
      .reduce((s, m) => s + Math.max(0, m.maxCapacity || 0), 0);
    const usedLoad = activeMembers.reduce((s, m) => s + (Number(m.activeConversations) || 0), 0);
    const saturationPct =
      totalCapacity > 0 ? Math.min(100, Math.round((usedLoad / totalCapacity) * 100)) : 0;

    const loadList = [...activeMembers]
      .filter((m) => m.maxCapacity > 0 || m.activeConversations > 0 || m.presence !== 'OFFLINE')
      .sort((a, b) => {
        const ra = a.maxCapacity > 0 ? a.activeConversations / a.maxCapacity : 0;
        const rb = b.maxCapacity > 0 ? b.activeConversations / b.maxCapacity : 0;
        if (rb !== ra) return rb - ra;
        return b.activeConversations - a.activeConversations;
      })
      .slice(0, 6);

    const unassignedCount = alerts?.activeOperationalAlerts?.unassignedConversationsCount || 0;

    return {
      totalActive: activeMembers.length,
      onlineAvailable,
      onlineBusy,
      away,
      offline,
      totalCapacity,
      usedLoad,
      saturationPct,
      loadList,
      unassignedCount,
    };
  }, [members, alerts]);

  // Géométrie du graphique temporel SVG
  const chartW = 640;
  const chartH = 200;
  const padL = 28;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const totalPoints = timeline.buckets.map((b, idx) => {
    const x =
      timeline.buckets.length > 1
        ? padL + (idx / (timeline.buckets.length - 1)) * plotW
        : padL + plotW / 2;
    const y = padT + plotH - (b.total / timeline.maxVal) * (plotH - 6);
    return { x, y, bucket: b, idx };
  });

  const opsPoints = timeline.buckets.map((b, idx) => {
    const x =
      timeline.buckets.length > 1
        ? padL + (idx / (timeline.buckets.length - 1)) * plotW
        : padL + plotW / 2;
    const y = padT + plotH - (b.customerOps / timeline.maxVal) * (plotH - 6);
    return { x, y };
  });

  const totalLinePath = buildSmoothPath(totalPoints);
  const totalAreaPath =
    totalPoints.length > 1
      ? `${totalLinePath} L ${totalPoints[totalPoints.length - 1].x.toFixed(2)} ${(padT + plotH).toFixed(2)} L ${totalPoints[0].x.toFixed(2)} ${(padT + plotH).toFixed(2)} Z`
      : '';

  const opsLinePath = buildSmoothPath(opsPoints);
  const opsAreaPath =
    opsPoints.length > 1
      ? `${opsLinePath} L ${opsPoints[opsPoints.length - 1].x.toFixed(2)} ${(padT + plotH).toFixed(2)} L ${opsPoints[0].x.toFixed(2)} ${(padT + plotH).toFixed(2)} Z`
      : '';

  const activeHoverPoint =
    hoveredBucketIdx !== null && totalPoints[hoveredBucketIdx]
      ? totalPoints[hoveredBucketIdx]
      : null;

  // Géométrie du Donut SVG
  const donutSize = 156;
  const donutRadius = 56;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const donutSegments = useMemo(() => {
    let offset = 0;
    return categoryStats.rows.map((row) => {
      const fraction = categoryStats.total > 0 ? row.count / categoryStats.total : 0;
      const length = fraction * donutCircumference;
      const seg = {
        ...row,
        dashArray: `${Math.max(0, length - 2)} ${donutCircumference}`,
        dashOffset: -offset,
      };
      offset += length;
      return seg;
    });
  }, [categoryStats, donutCircumference]);

  const activeCategoryStat =
    hoveredCat ? categoryStats.rows.find((r) => r.category === hoveredCat) || null : null;

  // Géométrie de la jauge de saturation équipe
  const gaugeRadius = 42;
  const gaugeCirc = 2 * Math.PI * gaugeRadius;
  const gaugeDashOffset = gaugeCirc * (1 - teamTelemetry.saturationPct / 100);

  return (
    <div className="space-y-4">
      {/* Ligne 1 : Courbe temporelle d'activité (8 cols) + Donut Catégories (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* DIAGRAMME 1 : Rythme d'activité temps réel */}
        <div className="xl:col-span-8 rounded-2xl zalisk-surface p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-xl bg-[#0D1B3D]/8 border border-[#0D1B3D]/12 text-[#0D1B3D] flex items-center justify-center">
                  <TrendingUp className="w-3.5 h-3.5" />
                </span>
                <div>
                  <h2 className="text-[14px] font-bold tracking-[-0.018em] text-[#0D1B3D]">
                    Rythme de l&apos;activité opérationnelle
                  </h2>
                  <p className="text-[11.5px] text-slate-500">
                    Flux chronologique des actions enregistrées ({events.length} événements chargés en direct)
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              {/* Légende compacte */}
              <div className="hidden sm:flex items-center gap-3 text-[11px] text-slate-500 mr-1">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-1 rounded-full bg-[#0D1B3D]" />
                  <span>Total ({timeline.totalInRange})</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-1 rounded-full bg-[#22C55E]" />
                  <span>Relation client ({timeline.totalCustomerOps})</span>
                </span>
              </div>

              {/* Sélecteur 24h / 7j avec pilule spring */}
              <div className="inline-flex items-center p-0.5 rounded-xl bg-[#EAE8E1]/90 border border-[#0D1B3D]/8">
                {(['24h', '7d'] as const).map((r) => {
                  const active = range === r;
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() => {
                        setRange(r);
                        setHoveredBucketIdx(null);
                      }}
                      className={`relative px-2.5 h-7 rounded-lg text-[11.5px] font-semibold cursor-pointer transition-colors ${
                        active ? 'text-[#0D1B3D]' : 'text-slate-500 hover:text-[#0D1B3D]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="cc-chart-range-pill"
                          transition={
                            prefersReducedMotion
                              ? { duration: 0.01 }
                              : { type: 'spring', bounce: 0.06, duration: 0.28 }
                          }
                          className="absolute inset-0 rounded-lg bg-white border border-[#0D1B3D]/8 shadow-[0_1px_2px_rgba(13,27,61,0.08)]"
                        />
                      )}
                      <span className="relative z-10">{r === '24h' ? '24h' : '7 jours'}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Zone SVG interactive avec tooltip vitré */}
          <div className="relative w-full">
            {activeHoverPoint && (
              <div
                className="pointer-events-none absolute top-1 z-20 px-3 py-2 rounded-xl zalisk-popover-glass text-[11px] min-w-[160px] transition-all duration-150"
                style={{
                  left: `${Math.min(72, Math.max(4, (activeHoverPoint.x / chartW) * 100 - 12))}%`,
                }}
              >
                <div className="font-bold text-[#0D1B3D] capitalize">
                  {activeHoverPoint.bucket.fullLabel}
                </div>
                <div className="mt-1 space-y-0.5 tabular-nums">
                  <div className="flex items-center justify-between gap-4 text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]" />
                      Total
                    </span>
                    <strong className="text-[#0D1B3D]">{activeHoverPoint.bucket.total}</strong>
                  </div>
                  <div className="flex items-center justify-between gap-4 text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                      SAV / Tickets
                    </span>
                    <strong className="text-[#15803D]">{activeHoverPoint.bucket.customerOps}</strong>
                  </div>
                  {(activeHoverPoint.bucket.warnings > 0 || activeHoverPoint.bucket.criticals > 0) && (
                    <div className="flex items-center justify-between gap-4 text-amber-700 pt-0.5 border-t border-[#0D1B3D]/8">
                      <span>Alertes</span>
                      <strong>
                        {activeHoverPoint.bucket.warnings + activeHoverPoint.bucket.criticals}
                      </strong>
                    </div>
                  )}
                </div>
              </div>
            )}

            <svg
              viewBox={`0 0 ${chartW} ${chartH}`}
              className="w-full h-[210px] overflow-visible select-none"
              role="img"
              aria-label="Courbe chronologique de l'activité du Centre de contrôle"
              onMouseLeave={() => setHoveredBucketIdx(null)}
            >
              <defs>
                <linearGradient id="ccNavyAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0D1B3D" stopOpacity="0.18" />
                  <stop offset="85%" stopColor="#0D1B3D" stopOpacity="0.02" />
                  <stop offset="100%" stopColor="#0D1B3D" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="ccEmeraldAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#22C55E" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#22C55E" stopOpacity="0" />
                </linearGradient>
              </defs>

              {/* Grille horizontale fine */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac, i) => {
                const y = padT + plotH * (1 - frac);
                const val = Math.round(timeline.maxVal * frac);
                return (
                  <g key={i}>
                    <line
                      x1={padL}
                      x2={chartW - padR}
                      y1={y}
                      y2={y}
                      stroke="rgba(13, 27, 61, 0.07)"
                      strokeDasharray={frac === 0 ? undefined : '3 4'}
                    />
                    {i % 2 === 0 && (
                      <text
                        x={padL - 8}
                        y={y + 3}
                        textAnchor="end"
                        className="fill-slate-400 text-[10px] tabular-nums"
                      >
                        {val}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Aire + courbe Total */}
              {totalAreaPath && (
                <motion.path
                  key={`area-total-${range}`}
                  d={totalAreaPath}
                  fill="url(#ccNavyAreaGrad)"
                  initial={prefersReducedMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.45 }}
                />
              )}
              {opsAreaPath && (
                <motion.path
                  key={`area-ops-${range}`}
                  d={opsAreaPath}
                  fill="url(#ccEmeraldAreaGrad)"
                  initial={prefersReducedMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.5 }}
                />
              )}

              {totalLinePath && (
                <motion.path
                  key={`line-total-${range}`}
                  d={totalLinePath}
                  fill="none"
                  stroke="#0D1B3D"
                  strokeWidth={2.25}
                  strokeLinecap="round"
                  initial={prefersReducedMotion ? false : { pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.65, ease: [0.16, 1, 0.3, 1] }}
                />
              )}
              {opsLinePath && (
                <motion.path
                  key={`line-ops-${range}`}
                  d={opsLinePath}
                  fill="none"
                  stroke="#22C55E"
                  strokeWidth={1.75}
                  strokeLinecap="round"
                  strokeDasharray="4 3"
                  initial={prefersReducedMotion ? false : { pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={{ duration: 0.75, ease: [0.16, 1, 0.3, 1] }}
                />
              )}

              {/* Ligne guide au survol */}
              {activeHoverPoint && (
                <line
                  x1={activeHoverPoint.x}
                  x2={activeHoverPoint.x}
                  y1={padT}
                  y2={padT + plotH}
                  stroke="rgba(13, 27, 61, 0.22)"
                  strokeDasharray="3 3"
                />
              )}

              {/* Points + zones de survol généreuses */}
              {totalPoints.map((pt) => {
                const isHovered = hoveredBucketIdx === pt.idx;
                const hasAlert = pt.bucket.criticals > 0 || pt.bucket.warnings > 0;
                const sliceW = plotW / Math.max(1, totalPoints.length);
                return (
                  <g
                    key={pt.bucket.key}
                    onMouseEnter={() => setHoveredBucketIdx(pt.idx)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={pt.x - sliceW / 2}
                      y={padT}
                      width={sliceW}
                      height={plotH + padB}
                      fill="transparent"
                    />
                    {(isHovered || pt.bucket.total > 0) && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={isHovered ? 5 : 3}
                        fill={
                          pt.bucket.criticals > 0
                            ? '#E11D48'
                            : hasAlert
                            ? '#D97706'
                            : '#0D1B3D'
                        }
                        stroke="#FFFFFF"
                        strokeWidth={2}
                      />
                    )}
                    <text
                      x={pt.x}
                      y={chartH - 6}
                      textAnchor="middle"
                      className={`text-[10px] tabular-nums transition-colors ${
                        isHovered ? 'fill-[#0D1B3D] font-bold' : 'fill-slate-400'
                      }`}
                    >
                      {pt.bucket.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Pied de synthèse chiffrée */}
          <div className="pt-3 border-t border-[#0D1B3D]/7 flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-slate-500">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                Pic :{' '}
                <strong className="text-[#0D1B3D] font-semibold">
                  {timeline.peakBucket?.total > 0
                    ? `${timeline.peakBucket.total} evt (${timeline.peakBucket.fullLabel})`
                    : 'Aucun pic récent'}
                </strong>
              </span>
              <span className="hidden sm:inline text-[#0D1B3D]/15">·</span>
              <span>
                Part SAV / Tickets :{' '}
                <strong className="text-[#15803D] font-semibold tabular-nums">
                  {timeline.totalInRange > 0
                    ? `${Math.round((timeline.totalCustomerOps / timeline.totalInRange) * 100)}%`
                    : '—'}
                </strong>
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
              <Zap className="w-3 h-3 text-[#22C55E]" />
              <span>Mise à jour en direct</span>
            </span>
          </div>
        </div>

        {/* DIAGRAMME 2 : Donut interactif des catégories */}
        <div className="xl:col-span-4 rounded-2xl zalisk-surface p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="w-7 h-7 rounded-xl bg-[#0D1B3D]/8 border border-[#0D1B3D]/12 text-[#0D1B3D] flex items-center justify-center">
                <PieChartIcon className="w-3.5 h-3.5" />
              </span>
              <div>
                <h2 className="text-[14px] font-bold tracking-[-0.018em] text-[#0D1B3D]">
                  Répartition par domaine
                </h2>
                <p className="text-[11px] text-slate-500">Cliquez un secteur pour filtrer</p>
              </div>
            </div>
          </div>

          {categoryStats.total === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center py-8 text-center text-xs text-slate-400">
              <Activity className="w-6 h-6 text-slate-300 mb-2" />
              <p>Aucune activité enregistrée pour le moment.</p>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row xl:flex-col items-center gap-4">
              {/* Anneau SVG */}
              <div className="relative shrink-0" style={{ width: donutSize, height: donutSize }}>
                <svg
                  width={donutSize}
                  height={donutSize}
                  viewBox={`0 0 ${donutSize} ${donutSize}`}
                  className="-rotate-90"
                  role="img"
                  aria-label="Répartition des événements par catégorie"
                >
                  <circle
                    cx={donutSize / 2}
                    cy={donutSize / 2}
                    r={donutRadius}
                    fill="none"
                    stroke="#EEECE6"
                    strokeWidth={16}
                  />
                  {donutSegments.map((seg) => {
                    const isHovered = hoveredCat === seg.category;
                    return (
                      <circle
                        key={seg.category}
                        cx={donutSize / 2}
                        cy={donutSize / 2}
                        r={donutRadius}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth={isHovered ? 20 : 16}
                        strokeDasharray={seg.dashArray}
                        strokeDashoffset={seg.dashOffset}
                        strokeLinecap="butt"
                        onMouseEnter={() => setHoveredCat(seg.category)}
                        onMouseLeave={() => setHoveredCat(null)}
                        onClick={() => onFilterCategory?.(seg.category)}
                        className="cursor-pointer transition-all duration-200"
                        style={{
                          opacity: hoveredCat && !isHovered ? 0.4 : 1,
                        }}
                      />
                    );
                  })}
                </svg>

                {/* Centre du Donut dynamique */}
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-3">
                  <span className="text-[24px] font-bold text-[#0D1B3D] zalisk-kpi-numeral">
                    {activeCategoryStat ? `${activeCategoryStat.pct}%` : categoryStats.total}
                  </span>
                  <span className="text-[10.5px] font-medium text-slate-500 truncate max-w-[96px] mt-0.5">
                    {activeCategoryStat ? activeCategoryStat.label : 'événements'}
                  </span>
                </div>
              </div>

              {/* Légende interactive */}
              <div className="w-full space-y-1.5">
                {categoryStats.rows.slice(0, 5).map((row) => {
                  const isHovered = hoveredCat === row.category;
                  return (
                    <button
                      key={row.category}
                      type="button"
                      onMouseEnter={() => setHoveredCat(row.category)}
                      onMouseLeave={() => setHoveredCat(null)}
                      onClick={() => onFilterCategory?.(row.category)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                        isHovered ? 'bg-[#F4F3EE]' : 'hover:bg-[#F8F7F3]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: row.color }}
                        />
                        <span className="font-medium text-[#0D1B3D] truncate">{row.label}</span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="font-bold text-[#0D1B3D]">{row.count}</span>
                        <span className="text-[11px] text-slate-400 w-8 text-right">{row.pct}%</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Ligne 2 : Cockpit Capacité Équipe (7 cols) + Gravité & Top Acteurs (5 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* DIAGRAMME 3 : Jauge capacité & Charge équipe */}
        <div className="xl:col-span-7 grid grid-cols-1 md:grid-cols-12 rounded-2xl overflow-hidden zalisk-surface">
          {/* Sous-panneau Midnight Navy : Jauge circulaire de saturation */}
          <div className="md:col-span-5 zalisk-navy-surface text-white p-5 flex flex-col justify-between gap-4 relative overflow-hidden">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-16 -right-16 w-44 h-44 rounded-full bg-[#22C55E]/14 blur-3xl"
            />
            <div className="relative z-10 flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-300">
                Capacité en ligne
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                Live
              </span>
            </div>

            <div className="relative z-10 flex items-center gap-4 my-1">
              <div className="relative w-[104px] h-[104px] shrink-0">
                <svg width="104" height="104" viewBox="0 0 104 104" className="-rotate-90">
                  <circle
                    cx="52"
                    cy="52"
                    r={gaugeRadius}
                    fill="none"
                    stroke="rgba(255,255,255,0.12)"
                    strokeWidth="9"
                  />
                  <motion.circle
                    cx="52"
                    cy="52"
                    r={gaugeRadius}
                    fill="none"
                    stroke={
                      teamTelemetry.saturationPct >= 85
                        ? '#F59E0B'
                        : '#22C55E'
                    }
                    strokeWidth="9"
                    strokeLinecap="round"
                    strokeDasharray={gaugeCirc}
                    initial={prefersReducedMotion ? false : { strokeDashoffset: gaugeCirc }}
                    animate={{ strokeDashoffset: gaugeDashOffset }}
                    transition={{ duration: 0.75, ease: [0.16, 1, 0.3, 1] }}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-[22px] font-bold text-white zalisk-kpi-numeral">
                    {teamTelemetry.saturationPct}%
                  </span>
                  <span className="text-[10px] text-slate-300">charge</span>
                </div>
              </div>

              <div className="space-y-1.5 text-xs min-w-0">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#22C55E]" />
                    Dispos
                  </span>
                  <strong className="tabular-nums text-white">{teamTelemetry.onlineAvailable}</strong>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-400" />
                    Occupés / Abs.
                  </span>
                  <strong className="tabular-nums text-white">
                    {teamTelemetry.onlineBusy + teamTelemetry.away}
                  </strong>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-slate-400" />
                    Hors ligne
                  </span>
                  <strong className="tabular-nums text-white">{teamTelemetry.offline}</strong>
                </div>
              </div>
            </div>

            <div className="relative z-10 pt-3 border-t border-white/12 flex items-center justify-between text-[11px] text-slate-300 tabular-nums">
              <span>
                <strong className="text-white">{teamTelemetry.usedLoad}</strong> /{' '}
                {teamTelemetry.totalCapacity} slots auto
              </span>
              {teamTelemetry.unassignedCount > 0 && (
                <span className="text-amber-300 font-semibold">
                  {teamTelemetry.unassignedCount} en file
                </span>
              )}
            </div>
          </div>

          {/* Sous-panneau blanc : Barres de charge par conseiller */}
          <div className="md:col-span-7 p-5 flex flex-col justify-between gap-3 bg-white">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-[#0D1B3D]" />
                <h3 className="text-[13.5px] font-bold tracking-[-0.015em] text-[#0D1B3D]">
                  Charge par conseiller
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onJumpTeam?.('ALL')}
                className="text-xs font-semibold text-slate-500 hover:text-[#0D1B3D] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Équipe</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {teamTelemetry.loadList.length === 0 ? (
              <div className="flex-1 flex items-center justify-center py-6 text-xs text-slate-400">
                Aucun conseiller actif pour le moment.
              </div>
            ) : (
              <div className="space-y-3">
                {teamTelemetry.loadList.map((m) => {
                  const ratio =
                    m.maxCapacity > 0
                      ? Math.min(100, Math.round((m.activeConversations / m.maxCapacity) * 100))
                      : 0;
                  return (
                    <div key={m.id} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              m.presence === 'ONLINE'
                                ? 'bg-[#22C55E]'
                                : m.presence === 'AWAY'
                                ? 'bg-amber-400'
                                : 'bg-slate-300'
                            }`}
                          />
                          <span className="font-semibold text-[#0D1B3D] truncate">{m.name}</span>
                          {m.activeTickets > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#F4F3EE] text-slate-500 tabular-nums shrink-0">
                              {m.activeTickets} ticket{m.activeTickets > 1 ? 's' : ''}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-mono font-semibold text-slate-600 shrink-0 tabular-nums">
                          {m.activeConversations}/{m.maxCapacity}
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-[#EEECE6] overflow-hidden shadow-[inset_0_1px_1px_rgba(13,27,61,0.05)]">
                        <motion.div
                          initial={prefersReducedMotion ? false : { width: 0 }}
                          animate={{ width: `${ratio}%` }}
                          transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
                          className={`h-full rounded-full ${
                            ratio >= 95
                              ? 'bg-rose-500'
                              : ratio >= 75
                              ? 'bg-amber-500'
                              : 'bg-[#22C55E]'
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* DIAGRAMME 4 : Sévérité des événements & Acteurs les plus actifs */}
        <div className="xl:col-span-5 rounded-2xl zalisk-surface p-5 flex flex-col justify-between gap-4">
          {/* Bloc gravité */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-xl bg-[#0D1B3D]/8 border border-[#0D1B3D]/12 text-[#0D1B3D] flex items-center justify-center">
                  <ShieldAlert className="w-3.5 h-3.5" />
                </span>
                <div>
                  <h3 className="text-[13.5px] font-bold tracking-[-0.015em] text-[#0D1B3D]">
                    Gravité & Signaux
                  </h3>
                  <p className="text-[11px] text-slate-500">Répartition des événements récents</p>
                </div>
              </div>
            </div>

            {/* Barre segmentée */}
            <div className="h-2.5 w-full rounded-full bg-[#EEECE6] overflow-hidden flex gap-0.5 p-0.5">
              {severityAndActors.info > 0 && (
                <button
                  type="button"
                  onClick={() => onFilterSeverity?.('INFO')}
                  title={`Info : ${severityAndActors.info}`}
                  className="h-full rounded-full bg-[#0D1B3D] hover:opacity-85 transition-opacity cursor-pointer"
                  style={{ width: `${Math.max(4, severityAndActors.infoPct)}%` }}
                />
              )}
              {severityAndActors.warning > 0 && (
                <button
                  type="button"
                  onClick={() => onFilterSeverity?.('WARNING')}
                  title={`Attention : ${severityAndActors.warning}`}
                  className="h-full rounded-full bg-amber-500 hover:opacity-85 transition-opacity cursor-pointer"
                  style={{ width: `${Math.max(4, severityAndActors.warningPct)}%` }}
                />
              )}
              {severityAndActors.critical > 0 && (
                <button
                  type="button"
                  onClick={() => onFilterSeverity?.('CRITICAL')}
                  title={`Critique : ${severityAndActors.critical}`}
                  className="h-full rounded-full bg-rose-600 hover:opacity-85 transition-opacity cursor-pointer"
                  style={{ width: `${Math.max(4, severityAndActors.criticalPct)}%` }}
                />
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onFilterSeverity?.('INFO')}
                className="p-2.5 rounded-xl bg-[#F8F7F3] border border-[#0D1B3D]/7 hover:border-[#0D1B3D]/18 text-left transition-colors cursor-pointer"
              >
                <span className="text-[10.5px] font-medium text-slate-500 block">Info</span>
                <span className="text-base font-bold text-[#0D1B3D] tabular-nums">
                  {severityAndActors.info}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onFilterSeverity?.('WARNING')}
                className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200/70 hover:border-amber-300 text-left transition-colors cursor-pointer"
              >
                <span className="text-[10.5px] font-medium text-amber-800 block">Attention</span>
                <span className="text-base font-bold text-amber-800 tabular-nums">
                  {severityAndActors.warning}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onFilterSeverity?.('CRITICAL')}
                className="p-2.5 rounded-xl bg-rose-50/70 border border-rose-200/70 hover:border-rose-300 text-left transition-colors cursor-pointer"
              >
                <span className="text-[10.5px] font-medium text-rose-700 block">Critique</span>
                <span className="text-base font-bold text-rose-700 tabular-nums">
                  {severityAndActors.critical}
                </span>
              </button>
            </div>
          </div>

          {/* Top acteurs réels sur le flux */}
          <div className="pt-3 border-t border-[#0D1B3D]/7 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
              <span>Principaux acteurs</span>
              <span>Actions</span>
            </div>

            {!severityAndActors.hasEvents ? (
              <p className="text-xs text-slate-400 py-2">En attente d&apos;événements…</p>
            ) : (
              <div className="space-y-2">
                {severityAndActors.topActors.map((actor) => {
                  const pct = Math.round((actor.count / severityAndActors.maxActorCount) * 100);
                  return (
                    <div key={actor.name} className="space-y-1">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="font-medium text-[#0D1B3D] truncate">{actor.name}</span>
                        <span className="text-[11px] font-bold text-slate-600 tabular-nums shrink-0">
                          {actor.count}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[#EEECE6] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            actor.isHuman ? 'bg-[#0D1B3D]' : 'bg-slate-400'
                          }`}
                          style={{ width: `${Math.max(6, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
