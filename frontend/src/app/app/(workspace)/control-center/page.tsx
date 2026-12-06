'use client';

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Radar,
  ShieldOff,
  SlidersHorizontal,
  RefreshCw,
  AlertCircle,
  Clock,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { controlCenterApi } from '@/lib/api';
import { useControlCenterStream } from '@/hooks/useControlCenterStream';
import {
  ControlCenterAlertsResponse,
  ControlCenterDelegationMember,
  ControlCenterEvent,
  ControlCenterEventsQuery,
  ControlCenterRetentionPolicy,
  ControlCenterTeamMember,
} from '@/types/controlCenter';
import { ControlCenterOverview } from '@/components/control-center/ControlCenterOverview';
import { TabStrip } from '@/components/workspace/design-system';
import { ControlCenterActivityFeed } from '@/components/control-center/ControlCenterActivityFeed';
import { ControlCenterTeamView, TeamStatusFilter } from '@/components/control-center/ControlCenterTeamView';
import { ControlCenterAlertsView } from '@/components/control-center/ControlCenterAlertsView';
import { ControlCenterGovernancePanel } from '@/components/control-center/ControlCenterGovernancePanel';

type ZoneTab = 'overview' | 'activity' | 'team' | 'alerts';

function compareSeqDesc(a: ControlCenterEvent, b: ControlCenterEvent): number {
  const sa = a.commitSeq && /^\d+$/.test(a.commitSeq) ? BigInt(a.commitSeq) : 0n;
  const sb = b.commitSeq && /^\d+$/.test(b.commitSeq) ? BigInt(b.commitSeq) : 0n;
  if (sb > sa) return 1;
  if (sb < sa) return -1;
  return b.createdAt.localeCompare(a.createdAt);
}

function mergeEventsDesc(existing: ControlCenterEvent[], incoming: ControlCenterEvent[]): ControlCenterEvent[] {
  const byId = new Map<string, ControlCenterEvent>();
  for (const e of existing) byId.set(e.id, e);
  for (const e of incoming) byId.set(e.id, e);
  return Array.from(byId.values()).sort(compareSeqDesc);
}

function eventMatchesQuery(evt: ControlCenterEvent, filters: ControlCenterEventsQuery): boolean {
  if (filters.actorId && evt.userId !== filters.actorId) return false;
  if (filters.category && evt.category !== filters.category) return false;
  if (filters.severity && evt.severity !== filters.severity) return false;
  if (filters.q && filters.q.trim()) {
    const term = filters.q.trim().toLowerCase();
    const hay = `${evt.action} ${evt.entityType} ${evt.entityId} ${evt.actorName || ''}`.toLowerCase();
    if (!hay.includes(term)) return false;
  }
  return true;
}

export default function ControlCenterPage() {
  const {
    currentWorkspace,
    userRole,
    actualRole,
    canViewTeamActivity,
    canDelegateTeamActivity,
    refreshWorkspaces,
    markControlCenterSeen,
    refreshBadges,
  } = useWorkspace();

  const workspaceId = currentWorkspace?.id;
  const isOwner = userRole === 'OWNER' && actualRole === 'OWNER';
  const canNavigateObjects = userRole !== 'AGENT';

  const [activeTab, setActiveTab] = useState<ZoneTab>('overview');
  const [teamFilter, setTeamFilter] = useState<TeamStatusFilter>('ALL');

  // Deep-link ?tab=alerts|activity|team|overview depuis les notifications globales
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const tabParam = new URLSearchParams(window.location.search).get('tab');
    if (tabParam === 'overview' || tabParam === 'activity' || tabParam === 'team' || tabParam === 'alerts') {
      setActiveTab(tabParam);
    }
  }, []);

  const [accessBlocked, setAccessBlocked] = useState<'none' | 'forbidden' | 'revoked'>('none');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Données chargées strictement en mémoire pour le workspace actif
  const [events, setEvents] = useState<ControlCenterEvent[]>([]);
  const [pendingNewEvents, setPendingNewEvents] = useState<ControlCenterEvent[]>([]);
  const [freshEventIds, setFreshEventIds] = useState<Set<string>>(new Set());
  const [hasMore, setHasMore] = useState(false);
  const [nextCursorSeq, setNextCursorSeq] = useState<string | null>(null);
  const [snapshotCursorSeq, setSnapshotCursorSeq] = useState<string | null>(null);
  const [filters, setFilters] = useState<ControlCenterEventsQuery>({});
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [members, setMembers] = useState<ControlCenterTeamMember[]>([]);
  const [loadingTeam, setLoadingTeam] = useState(false);

  const [alerts, setAlerts] = useState<ControlCenterAlertsResponse | null>(null);
  const [includeAcknowledged, setIncludeAcknowledged] = useState(false);
  const [loadingAlerts, setLoadingAlerts] = useState(false);

  const [retention, setRetention] = useState<ControlCenterRetentionPolicy | null>(null);
  const [delegations, setDelegations] = useState<ControlCenterDelegationMember[]>([]);
  const [governanceOpen, setGovernanceOpen] = useState(false);
  const [loadingGovernance, setLoadingGovernance] = useState(false);

  const refreshSidePanelsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const includeAckRef = useRef(includeAcknowledged);
  includeAckRef.current = includeAcknowledged;

  // Wipe complet de l'état mémoire (changement de workspace ou révocation d'accès)
  const wipeMemoryState = useCallback(() => {
    setEvents([]);
    setPendingNewEvents([]);
    setFreshEventIds(new Set());
    setHasMore(false);
    setNextCursorSeq(null);
    setSnapshotCursorSeq(null);
    setMembers([]);
    setAlerts(null);
    setRetention(null);
    setDelegations([]);
    setGovernanceOpen(false);
    setErrorMsg(null);
  }, []);

  const handlePermissionLoss = useCallback(
    (mode: 'forbidden' | 'revoked') => {
      wipeMemoryState();
      setAccessBlocked(mode);
      refreshWorkspaces().catch(() => {});
    },
    [wipeMemoryState, refreshWorkspaces]
  );

  useEffect(() => {
    wipeMemoryState();
    setFilters({});
    setTeamFilter('ALL');
    setAccessBlocked(canViewTeamActivity ? 'none' : 'forbidden');
  }, [workspaceId, canViewTeamActivity, wipeMemoryState]);

  const fetchEvents = useCallback(
    async (query: ControlCenterEventsQuery, append = false) => {
      if (!workspaceId || !canViewTeamActivity) return;
      if (append) setLoadingMore(true);
      else setLoadingEvents(true);

      try {
        const res = await controlCenterApi.getEvents(workspaceId, {
          ...query,
          limit: append ? 50 : 100,
        });
        setErrorMsg(null);
        setHasMore(res.hasMore);
        setNextCursorSeq(res.nextCursorCommitSeq);
        if (!append && res.snapshotLatestCommitSeq && res.snapshotLatestCommitSeq !== '0') {
          setSnapshotCursorSeq(res.snapshotLatestCommitSeq);
        }
        setEvents((prev) => (append ? mergeEventsDesc(prev, res.events) : mergeEventsDesc([], res.events)));
      } catch (err: any) {
        if (err?.status === 403 || err?.status === 401) {
          handlePermissionLoss('forbidden');
          return;
        }
        setErrorMsg(err?.message || "Impossible de charger le fil d'activité.");
      } finally {
        setLoadingEvents(false);
        setLoadingMore(false);
      }
    },
    [workspaceId, canViewTeamActivity, handlePermissionLoss]
  );

  const fetchTeam = useCallback(async () => {
    if (!workspaceId || !canViewTeamActivity) return;
    setLoadingTeam(true);
    try {
      const list = await controlCenterApi.getTeamStatus(workspaceId);
      setMembers(list);
    } catch (err: any) {
      if (err?.status === 403 || err?.status === 401) {
        handlePermissionLoss('forbidden');
      }
    } finally {
      setLoadingTeam(false);
    }
  }, [workspaceId, canViewTeamActivity, handlePermissionLoss]);

  const fetchAlerts = useCallback(
    async (withAck = includeAckRef.current) => {
      if (!workspaceId || !canViewTeamActivity) return;
      setLoadingAlerts(true);
      try {
        const data = await controlCenterApi.getAlerts(workspaceId, {
          limit: 40,
          includeAcknowledged: withAck,
        });
        setAlerts(data);
      } catch (err: any) {
        if (err?.status === 403 || err?.status === 401) {
          handlePermissionLoss('forbidden');
        }
      } finally {
        setLoadingAlerts(false);
      }
    },
    [workspaceId, canViewTeamActivity, handlePermissionLoss]
  );

  const fetchRetention = useCallback(async () => {
    if (!workspaceId || !canViewTeamActivity) return;
    try {
      const ret = await controlCenterApi.getRetention(workspaceId);
      setRetention(ret);
    } catch {}
  }, [workspaceId, canViewTeamActivity]);

  // Chargement initial complet à l'ouverture d'un workspace autorisé
  useEffect(() => {
    if (!workspaceId || !canViewTeamActivity || accessBlocked !== 'none') return;
    void fetchEvents(filtersRef.current, false);
    void fetchTeam();
    void fetchAlerts(includeAckRef.current);
    void fetchRetention();
  }, [workspaceId, canViewTeamActivity, accessBlocked, fetchEvents, fetchTeam, fetchAlerts, fetchRetention]);

  // Rechargement filtré côté serveur (léger debounce sur recherche)
  const filterEffectInitRef = useRef(true);
  useEffect(() => {
    if (filterEffectInitRef.current) {
      filterEffectInitRef.current = false;
      return;
    }
    if (!workspaceId || !canViewTeamActivity || accessBlocked !== 'none') return;
    setPendingNewEvents([]);
    const t = setTimeout(() => {
      void fetchEvents(filters, false);
    }, 220);
    return () => clearTimeout(t);
  }, [filters, workspaceId, canViewTeamActivity, accessBlocked, fetchEvents]);

  const scheduleSidePanelsRefresh = useCallback(
    (evt: ControlCenterEvent) => {
      if (refreshSidePanelsTimerRef.current) return;
      const touchesTeam =
        evt.category === 'PRESENCE' ||
        evt.action === 'AGENT_AVAILABILITY_CHANGED' ||
        evt.action === 'AGENT_CAPACITY_CHANGED' ||
        evt.action === 'AGENT_AUTO_ASSIGN_TOGGLED' ||
        evt.action === 'CONVERSATION_ASSIGNED' ||
        evt.action === 'CONVERSATION_REASSIGNED' ||
        evt.action === 'CONVERSATION_STATUS_CHANGED' ||
        evt.action === 'WORKSPACE_SESSION_STARTED' ||
        evt.action === 'WORKSPACE_SESSION_ENDED';
      const touchesAlerts =
        evt.severity !== 'INFO' ||
        evt.action === 'CONVERSATION_UNASSIGNED_QUEUE' ||
        evt.action === 'CONVERSATION_ASSIGNED' ||
        evt.action === 'CONVERSATION_REASSIGNED' ||
        evt.action === 'CONVERSATION_HELP_REQUESTED' ||
        evt.action === 'CONVERSATION_REPLY_SENT' ||
        evt.action === 'CONVERSATION_STATUS_CHANGED' ||
        evt.action === 'AUDIT_ALERT_ACKNOWLEDGED';

      if (!touchesTeam && !touchesAlerts) return;
      refreshSidePanelsTimerRef.current = setTimeout(() => {
        refreshSidePanelsTimerRef.current = null;
        if (touchesTeam) void fetchTeam();
        if (touchesAlerts) void fetchAlerts(includeAckRef.current);
      }, 350);
    },
    [fetchTeam, fetchAlerts]
  );

  const markFresh = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setFreshEventIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.add(id));
      return next;
    });
    setTimeout(() => {
      setFreshEventIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
    }, 2500);
  }, []);

  const handleLiveEvent = useCallback(
    (evt: ControlCenterEvent) => {
      const activeFilters = filtersRef.current;
      if (eventMatchesQuery(evt, activeFilters)) {
        const hasSearchOrFilter = Boolean(
          activeFilters.q || activeFilters.actorId || activeFilters.category || activeFilters.severity
        );
        if (hasSearchOrFilter) {
          setPendingNewEvents((prev) => mergeEventsDesc(prev, [evt]));
        } else {
          setEvents((prev) => mergeEventsDesc(prev, [evt]).slice(0, 250));
          markFresh([evt.id]);
        }
      }
      scheduleSidePanelsRefresh(evt);
    },
    [markFresh, scheduleSidePanelsRefresh]
  );

  const handleResyncedEvents = useCallback(
    (batch: ControlCenterEvent[]) => {
      const matching = batch.filter((e) => eventMatchesQuery(e, filtersRef.current));
      if (matching.length > 0) {
        setEvents((prev) => mergeEventsDesc(prev, matching).slice(0, 250));
        markFresh(matching.map((m) => m.id));
      }
      void fetchTeam();
      void fetchAlerts(includeAckRef.current);
    },
    [markFresh, fetchTeam, fetchAlerts]
  );

  const handleCursorExpired = useCallback(async () => {
    await Promise.all([
      fetchEvents(filtersRef.current, false),
      fetchTeam(),
      fetchAlerts(includeAckRef.current),
    ]);
  }, [fetchEvents, fetchTeam, fetchAlerts]);

  const { connectionState, lastCursorSeq, notice: streamNotice } = useControlCenterStream({
    workspaceId,
    enabled: Boolean(workspaceId && canViewTeamActivity && accessBlocked === 'none'),
    initialCursorSeq: snapshotCursorSeq,
    onEvent: handleLiveEvent,
    onResyncedEvents: handleResyncedEvents,
    onCursorExpired: handleCursorExpired,
    onAccessRevoked: () => handlePermissionLoss('revoked'),
  });

  const handleShowPendingNew = () => {
    if (pendingNewEvents.length === 0) return;
    const ids = pendingNewEvents.map((e) => e.id);
    setEvents((prev) => mergeEventsDesc(prev, pendingNewEvents));
    setPendingNewEvents([]);
    markFresh(ids);
  };

  // Avance le curseur de consultation des événements (sans JAMAIS acquitter automatiquement les alertes)
  useEffect(() => {
    const seqToMark = lastCursorSeq || snapshotCursorSeq;
    if (!workspaceId || !canViewTeamActivity || accessBlocked !== 'none' || !seqToMark || seqToMark === '0') {
      return;
    }
    void markControlCenterSeen(seqToMark);
  }, [workspaceId, canViewTeamActivity, accessBlocked, snapshotCursorSeq, lastCursorSeq, markControlCenterSeen]);

  const handleAcknowledgeAlert = async (auditLogId: string, note?: string) => {
    if (!workspaceId) return;
    await controlCenterApi.acknowledgeAlert(workspaceId, auditLogId, note);
    await fetchAlerts(includeAckRef.current);
    void refreshBadges();
  };

  const handleToggleIncludeAck = (next: boolean) => {
    setIncludeAcknowledged(next);
    void fetchAlerts(next);
  };

  const handleOpenGovernance = async () => {
    if (!workspaceId || !canDelegateTeamActivity) return;
    setGovernanceOpen(true);
    setLoadingGovernance(true);
    try {
      const [delList, retCfg] = await Promise.all([
        controlCenterApi.getDelegations(workspaceId),
        controlCenterApi.getRetention(workspaceId),
      ]);
      setDelegations(delList);
      setRetention(retCfg);
    } catch (err: any) {
      if (err?.status === 403 || err?.status === 401) {
        handlePermissionLoss('forbidden');
      }
    } finally {
      setLoadingGovernance(false);
    }
  };

  const handleToggleDelegation = async (targetUserId: string, nextValue: boolean) => {
    if (!workspaceId) return;
    await controlCenterApi.updateMemberDelegation(workspaceId, targetUserId, nextValue);
    const updatedList = await controlCenterApi.getDelegations(workspaceId);
    setDelegations(updatedList);
  };

  const handleSaveRetention = async (next: ControlCenterRetentionPolicy) => {
    if (!workspaceId) return;
    const saved = await controlCenterApi.updateRetention(workspaceId, next);
    setRetention(saved);
  };

  const activeAlertsTotal = useMemo(() => {
    if (!alerts) return 0;
    return (
      (alerts.activeOperationalAlerts?.unassignedConversationsCount || 0) +
      (alerts.activeOperationalAlerts?.pendingHelpRequestsCount || 0) +
      (alerts.historicalAlertEvents?.filter((h) => !h.acknowledged).length || 0)
    );
  }, [alerts]);

  // Écran d'accès refusé ou révoqué en cours de session (données vidées)
  if (!canViewTeamActivity || accessBlocked !== 'none') {
    return (
      <div className="py-12 flex items-center justify-center">
        <div className="max-w-md w-full bg-white border border-[#E5E4DF] rounded-xl p-8 text-center space-y-4">
          <div className="w-11 h-11 rounded-full bg-slate-100 border border-[#E5E4DF] text-[#0D1B3D] flex items-center justify-center mx-auto">
            <ShieldOff className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-[#0D1B3D]" style={{ fontFamily: 'var(--font-outfit)' }}>
              {accessBlocked === 'revoked'
                ? 'Accès au Centre de contrôle révoqué'
                : 'Accès non autorisé'}
            </h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              {accessBlocked === 'revoked'
                ? "Votre accès à la supervision de cet espace de travail a été retiré par le propriétaire. Les données affichées ont été effacées."
                : "Le Centre de contrôle est réservé au propriétaire de l'entreprise ou aux responsables ayant reçu une délégation explicite."}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const streamBadge = (() => {
    if (connectionState === 'connected_realtime') {
      return { dot: 'bg-[#22C55E]', text: 'Temps réel actif', box: 'border-emerald-200 bg-emerald-50/70 text-emerald-800' };
    }
    if (connectionState === 'connected_degraded') {
      return { dot: 'bg-amber-500', text: 'Rattrapage SQL actif', box: 'border-amber-200 bg-amber-50/70 text-amber-800' };
    }
    if (connectionState === 'resyncing' || connectionState === 'connecting') {
      return { dot: 'bg-sky-500 animate-pulse', text: 'Synchronisation…', box: 'border-slate-200 bg-white text-slate-600' };
    }
    return { dot: 'bg-slate-400', text: 'Reconnexion…', box: 'border-slate-200 bg-white text-slate-600' };
  })();

  const zoneTabs: Array<{ key: ZoneTab; label: string; badge?: number }> = [
    { key: 'overview', label: "Vue d'ensemble" },
    { key: 'activity', label: "Activité de l'équipe" },
    { key: 'team', label: 'Équipe', badge: members.filter((m) => m.presence === 'ONLINE').length },
    { key: 'alerts', label: 'Alertes & historique', badge: activeAlertsTotal },
  ];

  return (
    <div className="space-y-4">
      {/* Barre d'état temps réel & gouvernance (sans doublon du titre Topbar) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className={`inline-flex items-center gap-2 px-2.5 h-8 rounded-lg border text-xs font-medium ${streamBadge.box}`}>
            <span className={`w-2 h-2 rounded-full ${streamBadge.dot}`} />
            <span>{streamBadge.text}</span>
            {lastCursorSeq && (
              <span className="font-mono text-[10px] opacity-70">#{lastCursorSeq}</span>
            )}
          </div>

          {retention && (
            <div
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg border border-[#E5E4DF] bg-white text-[11px] text-slate-500 tabular-nums"
              title="Politique de conservation configurée sur cet espace"
            >
              <Clock className="w-3 h-3 text-slate-400" />
              <span>Rétention {retention.operationalDays}j / {retention.sensitiveDays}j</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void fetchEvents(filters, false);
              void fetchTeam();
              void fetchAlerts(includeAcknowledged);
            }}
            className="px-3 h-9 rounded-xl border border-[#0D1B3D]/10 bg-white/90 hover:bg-white shadow-[0_1px_2px_rgba(13,27,61,0.04)] active:scale-[0.97] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
            <span className="hidden sm:inline">Actualiser</span>
          </button>

          {canDelegateTeamActivity && (
            <button
              type="button"
              onClick={handleOpenGovernance}
              className="px-3.5 h-9 rounded-xl bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_4px_12px_-4px_rgba(13,27,61,0.4)] active:scale-[0.97] inline-flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Délégation & Rétention</span>
            </button>
          )}
        </div>
      </div>

      {(streamNotice || errorMsg) && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>{errorMsg || streamNotice}</span>
        </div>
      )}

      {/* Navigation spring entre les 4 zones fonctionnelles */}
      <nav aria-label="Zones du Centre de contrôle">
        <TabStrip
          activeId={activeTab}
          onChange={(id) => setActiveTab(id as ZoneTab)}
          tabs={zoneTabs.map((tab) => ({
            id: tab.key,
            label: tab.label,
            count: typeof tab.badge === 'number' && tab.badge > 0 ? tab.badge : undefined,
          }))}
        />
      </nav>

      {/* Contenu actif */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          <ControlCenterOverview
            events={events}
            members={members}
            alerts={alerts}
            loading={loadingTeam && loadingAlerts}
            onJumpToZone={(tab, nextTeamFilter) => {
              if (nextTeamFilter) setTeamFilter(nextTeamFilter);
              setActiveTab(tab);
            }}
            onFilterCategory={(category) => {
              setFilters((prev) => ({ ...prev, category }));
              setActiveTab('activity');
            }}
            onFilterSeverity={(severity) => {
              setFilters((prev) => ({ ...prev, severity }));
              setActiveTab('activity');
            }}
          />

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0D1B3D]" style={{ fontFamily: 'var(--font-outfit)' }}>
                Dernières activités en direct
              </h2>
              <button
                type="button"
                onClick={() => setActiveTab('activity')}
                className="text-xs font-medium text-[#0D1B3D] hover:text-[#10B981] cursor-pointer"
              >
                Ouvrir le journal complet & filtres
              </button>
            </div>
            <ControlCenterActivityFeed
              events={events.slice(0, 12)}
              members={members}
              filters={filters}
              loading={loadingEvents}
              loadingMore={false}
              hasMore={false}
              isOwner={isOwner}
              canNavigateObjects={canNavigateObjects}
              pendingNewCount={pendingNewEvents.length}
              freshEventIds={freshEventIds}
              onChangeFilters={(next) => {
                setFilters(next);
                setActiveTab('activity');
              }}
              onResetFilters={() => setFilters({})}
              onLoadMore={() => {}}
              onShowPendingNew={handleShowPendingNew}
            />
          </div>
        </div>
      )}

      {activeTab === 'activity' && (
        <ControlCenterActivityFeed
          events={events}
          members={members}
          filters={filters}
          loading={loadingEvents}
          loadingMore={loadingMore}
          hasMore={hasMore}
          isOwner={isOwner}
          canNavigateObjects={canNavigateObjects}
          pendingNewCount={pendingNewEvents.length}
          freshEventIds={freshEventIds}
          onChangeFilters={setFilters}
          onResetFilters={() => setFilters({})}
          onLoadMore={() => {
            if (nextCursorSeq) {
              void fetchEvents({ ...filters, cursorCommitSeq: nextCursorSeq }, true);
            }
          }}
          onShowPendingNew={handleShowPendingNew}
        />
      )}

      {activeTab === 'team' && (
        <ControlCenterTeamView
          members={members}
          filter={teamFilter}
          loading={loadingTeam}
          onChangeFilter={setTeamFilter}
        />
      )}

      {activeTab === 'alerts' && (
        <ControlCenterAlertsView
          alerts={alerts}
          loading={loadingAlerts}
          includeAcknowledged={includeAcknowledged}
          canNavigateObjects={canNavigateObjects}
          isOwner={isOwner}
          onToggleIncludeAcknowledged={handleToggleIncludeAck}
          onAcknowledgeAlert={handleAcknowledgeAlert}
        />
      )}

      <ControlCenterGovernancePanel
        isOpen={governanceOpen}
        isOwner={canDelegateTeamActivity}
        delegations={delegations}
        retention={retention}
        loading={loadingGovernance}
        onClose={() => setGovernanceOpen(false)}
        onToggleDelegation={handleToggleDelegation}
        onSaveRetention={handleSaveRetention}
      />
    </div>
  );
}
