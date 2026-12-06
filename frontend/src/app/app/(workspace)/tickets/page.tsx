'use client';

import React, { useState, useEffect, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  FolderKanban,
  Search,
  Plus,
  Clock,
  ChevronRight,
  UserCheck,
  RefreshCw,
  Share2,
  ArrowRightLeft,
  LayoutList,
  Columns3,
  MessageSquare,
  ExternalLink,
  AlertCircle,
  X,
  Phone,
  Mail,
  ShieldAlert,
  Calendar,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { agentApi, workspaceApi } from '@/lib/api';
import { AgentTicket } from '@/types/workspace';
import {
  ActionModal,
  DetailDrawer,
  EmptyState,
  StatusPill,
  TabStrip,
} from '@/components/workspace/design-system';

function formatAgentName(agent?: AgentTicket['assignedAgent'] | any): string | null {
  if (!agent) return null;
  const direct = [agent.firstName, agent.lastName].filter(Boolean).join(' ').trim();
  if (direct) return direct;
  if (agent.user) {
    const nested = [agent.user.firstName, agent.user.lastName].filter(Boolean).join(' ').trim();
    if (nested) return nested;
    return agent.user.email || null;
  }
  return agent.email || null;
}

function formatDateTime(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getPriorityMeta(priority: string): { label: string; dot: string; text: string } {
  switch (priority) {
    case 'URGENT':
      return { label: 'Urgente', dot: 'bg-rose-600', text: 'text-rose-700 font-semibold' };
    case 'HIGH':
      return { label: 'Élevée', dot: 'bg-amber-500', text: 'text-amber-700 font-medium' };
    case 'LOW':
      return { label: 'Basse', dot: 'bg-slate-300', text: 'text-slate-500' };
    default:
      return { label: 'Moyenne', dot: 'bg-[#0D1B3D]', text: 'text-[#0D1B3D]' };
  }
}

const STATUS_TRANSITIONS: Array<{ id: AgentTicket['status']; label: string }> = [
  { id: 'OPEN', label: 'Ouvert' },
  { id: 'IN_PROGRESS', label: 'En cours' },
  { id: 'WAITING_CUSTOMER', label: 'En attente' },
  { id: 'RESOLVED', label: 'Résolu' },
  { id: 'CLOSED', label: 'Fermé' },
];

const BOARD_COLUMNS: Array<{ id: AgentTicket['status']; title: string; dot: string }> = [
  { id: 'OPEN', title: 'Ouvert', dot: 'bg-[#0D1B3D]' },
  { id: 'IN_PROGRESS', title: 'En cours', dot: 'bg-[#22C55E]' },
  { id: 'WAITING_CUSTOMER', title: 'Attente client', dot: 'bg-amber-500' },
  { id: 'RESOLVED', title: 'Résolu', dot: 'bg-emerald-600' },
];

function TicketsPageContent() {
  const { currentWorkspace, userRole } = useWorkspace();
  const searchParams = useSearchParams();

  const initialTab = (searchParams.get('tab') as 'my' | 'shared' | 'history') || 'my';
  const initialTicketId = searchParams.get('ticketId') || null;
  const initialSearch = searchParams.get('search') || '';

  const [activeTab, setActiveTab] = useState<'my' | 'shared' | 'history'>(initialTab);
  const [viewMode, setViewMode] = useState<'list' | 'board'>('list');
  const [tickets, setTickets] = useState<AgentTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const [searchTerm, setSearchTerm] = useState(initialSearch);
  const [filterPriority, setFilterPriority] = useState<string>(searchParams.get('priority') || 'ALL');
  const [filterStatus, setFilterStatus] = useState<string>(searchParams.get('status') || 'ALL');

  const [selectedTicket, setSelectedTicket] = useState<AgentTicket | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isReassignModalOpen, setIsReassignModalOpen] = useState(false);
  const [teamAgents, setTeamAgents] = useState<any[]>([]);

  const [createForm, setCreateForm] = useState({
    title: '',
    description: '',
    category: 'Général',
    priority: 'MEDIUM',
    customerName: '',
    customerPhone: '',
    customerEmail: '',
    dueDays: '3',
  });
  const [submittingCreate, setSubmittingCreate] = useState(false);

  const [shareForm, setShareForm] = useState({
    targetAgentId: '',
    accessLevel: 'READ_ONLY' as 'READ_ONLY' | 'CONTRIBUTE',
    expiresInDays: '7',
  });
  const [submittingShare, setSubmittingShare] = useState(false);

  const [reassignForm, setReassignForm] = useState({
    newAgentId: '',
    reason: '',
  });
  const [submittingReassign, setSubmittingReassign] = useState(false);

  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const canReassign = ['OWNER', 'ADMIN', 'MANAGER'].includes(userRole);

  const fetchTickets = async () => {
    if (!currentWorkspace) return;
    setLoading(true);
    try {
      if (activeTab === 'my') {
        const pageLimit = viewMode === 'board' ? 50 : 25;
        const apiStatus =
          filterStatus !== 'ALL' && filterStatus !== 'UNASSIGNED' ? filterStatus : undefined;
        const res = await agentApi.getMyTickets(currentWorkspace.id, {
          search: searchTerm.trim() || undefined,
          priority: filterPriority !== 'ALL' ? filterPriority : undefined,
          status: apiStatus,
          page,
          limit: pageLimit,
        });
        setTickets(res.tickets || []);
        setTotalCount(res.total || 0);
        setTotalPages(Math.max(1, Math.ceil((res.total || 0) / pageLimit)));
      } else if (activeTab === 'shared') {
        const shared = await agentApi.getSharedTickets(currentWorkspace.id);
        setTickets(shared || []);
        setTotalCount((shared || []).length);
        setTotalPages(1);
      } else {
        const history = await agentApi.getHistoryTickets(currentWorkspace.id);
        setTickets(history || []);
        setTotalCount((history || []).length);
        setTotalPages(1);
      }
    } catch (err: any) {
      console.error('Failed to fetch tickets:', err);
      setActionMessage({
        type: 'error',
        text: err?.message || 'Erreur lors du chargement des demandes.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchTickets();
    }, searchTerm ? 240 : 0);
    return () => clearTimeout(timer);
  }, [currentWorkspace?.id, activeTab, filterPriority, filterStatus, page, viewMode, searchTerm]);

  useEffect(() => {
    if (!currentWorkspace) return;
    workspaceApi
      .getAgents(currentWorkspace.id)
      .then((res) => setTeamAgents(Array.isArray(res) ? res : []))
      .catch(() => {});
  }, [currentWorkspace?.id]);

  useEffect(() => {
    if (initialTicketId && currentWorkspace) {
      openTicketDetails(initialTicketId);
    }
  }, [initialTicketId, currentWorkspace?.id]);

  const openTicketDetails = async (ticketId: string) => {
    if (!currentWorkspace) return;
    setLoadingDetails(true);
    try {
      const details = await agentApi.getTicketDetails(currentWorkspace.id, ticketId);
      if (details && details.id) {
        setSelectedTicket(details);
      }
    } catch (err: any) {
      setActionMessage({
        type: 'error',
        text: err?.message || 'Impossible de charger les détails de la demande.',
      });
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleUpdateStatus = async (newStatus: AgentTicket['status']) => {
    if (!currentWorkspace || !selectedTicket) return;
    try {
      await agentApi.updateTicketStatus(currentWorkspace.id, selectedTicket.id, newStatus);
      setActionMessage({ type: 'success', text: 'Statut de la demande mis à jour.' });
      await openTicketDetails(selectedTicket.id);
      fetchTickets();
    } catch (err: any) {
      setActionMessage({
        type: 'error',
        text: err?.message || 'Échec de mise à jour du statut.',
      });
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || submittingCreate) return;
    setSubmittingCreate(true);
    try {
      const dueAt = new Date(Date.now() + Number(createForm.dueDays || 3) * 86400000).toISOString();
      const created = await agentApi.createTicket(currentWorkspace.id, {
        title: createForm.title.trim(),
        description: createForm.description.trim(),
        category: createForm.category,
        priority: createForm.priority,
        customerName: createForm.customerName.trim(),
        customerPhone: createForm.customerPhone.trim() || undefined,
        customerEmail: createForm.customerEmail.trim() || undefined,
        dueAt,
      });
      setIsCreateModalOpen(false);
      setCreateForm({
        title: '',
        description: '',
        category: 'Général',
        priority: 'MEDIUM',
        customerName: '',
        customerPhone: '',
        customerEmail: '',
        dueDays: '3',
      });
      setActionMessage({ type: 'success', text: 'Demande client créée avec succès.' });
      await fetchTickets();
      if (created?.id) openTicketDetails(created.id);
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Impossible de créer la demande.' });
    } finally {
      setSubmittingCreate(false);
    }
  };

  const handleShareTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !selectedTicket || !shareForm.targetAgentId || submittingShare) return;
    setSubmittingShare(true);
    try {
      const expiresAt = shareForm.expiresInDays
        ? new Date(Date.now() + Number(shareForm.expiresInDays) * 86400000).toISOString()
        : undefined;
      await agentApi.shareTicket(currentWorkspace.id, selectedTicket.id, {
        targetAgentId: shareForm.targetAgentId,
        accessLevel: shareForm.accessLevel,
        expiresAt,
      });
      setIsShareModalOpen(false);
      setShareForm({ targetAgentId: '', accessLevel: 'READ_ONLY', expiresInDays: '7' });
      setActionMessage({ type: 'success', text: 'Demande partagée avec le collaborateur.' });
      await openTicketDetails(selectedTicket.id);
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Impossible de partager cette demande.' });
    } finally {
      setSubmittingShare(false);
    }
  };

  const handleReassignTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !selectedTicket || !reassignForm.newAgentId || submittingReassign) return;
    setSubmittingReassign(true);
    try {
      await agentApi.reassignTicket(currentWorkspace.id, selectedTicket.id, {
        newAgentId: reassignForm.newAgentId,
        reason: reassignForm.reason.trim() || undefined,
      });
      setIsReassignModalOpen(false);
      setReassignForm({ newAgentId: '', reason: '' });
      setActionMessage({ type: 'success', text: 'Demande réattribuée avec succès.' });
      await openTicketDetails(selectedTicket.id);
      fetchTickets();
    } catch (err: any) {
      setActionMessage({ type: 'error', text: err?.message || 'Échec de la réattribution.' });
    } finally {
      setSubmittingReassign(false);
    }
  };

  const visibleTickets = useMemo(() => {
    return tickets.filter((t) => {
      if (filterStatus === 'UNASSIGNED') {
        if (t.assignedAgentId || t.assignedAgent) return false;
      } else if (filterStatus !== 'ALL' && t.status !== filterStatus) {
        return false;
      }
      if (filterPriority !== 'ALL' && t.priority !== filterPriority) return false;
      if (searchTerm.trim() && activeTab !== 'my') {
        const q = searchTerm.trim().toLowerCase();
        return (
          (t.reference || '').toLowerCase().includes(q) ||
          (t.title || '').toLowerCase().includes(q) ||
          (t.customerName || '').toLowerCase().includes(q) ||
          (t.customerPhone || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [tickets, filterStatus, filterPriority, searchTerm, activeTab]);

  const isSelectedReadOnly = Boolean(
    selectedTicket?.isShared && selectedTicket?.myAccessLevel === 'READ_ONLY' && !canReassign
  );

  return (
    <div className="space-y-4 select-none">
      {actionMessage && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            actionMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{actionMessage.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            className="p-0.5 hover:opacity-70 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Barre supérieure Linear-style : Onglets + Recherche + Filtres + Switch Vue + Action */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <TabStrip
            activeId={activeTab}
            onChange={(id) => {
              setActiveTab(id as any);
              setPage(1);
            }}
            tabs={[
              { id: 'my', label: 'Toutes / Actives', count: activeTab === 'my' ? totalCount : undefined },
              { id: 'shared', label: 'Partagées' },
              { id: 'history', label: 'Historique' },
            ]}
          />

          <div className="inline-flex items-center p-0.5 rounded-lg bg-[#F4F3EF] border border-[#E5E4DF]">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              title="Vue liste dense"
              aria-label="Vue liste"
              className={`h-7 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                viewMode === 'list' ? 'bg-white text-[#0D1B3D] font-semibold' : 'text-slate-500 hover:text-[#0D1B3D]'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Liste</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('board')}
              title="Vue tableau Kanban"
              aria-label="Vue tableau"
              className={`h-7 px-2 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                viewMode === 'board' ? 'bg-white text-[#0D1B3D] font-semibold' : 'text-slate-500 hover:text-[#0D1B3D]'
              }`}
            >
              <Columns3 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Tableau</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => fetchTickets()}
            disabled={loading}
            className="h-8 w-8 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#FAFAF8] text-slate-500 hover:text-[#0D1B3D] flex items-center justify-center cursor-pointer"
            title="Actualiser"
            aria-label="Actualiser les demandes"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setIsCreateModalOpen(true)}
            className="h-9 px-3.5 rounded-xl bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_4px_12px_-4px_rgba(13,27,61,0.4)] active:scale-[0.97] inline-flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Nouvelle demande</span>
          </button>
        </div>
      </div>

      {/* Barre de filtres statut / priorité / recherche */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {[
            { id: 'ALL', label: 'Toutes' },
            { id: 'UNASSIGNED', label: 'Non attribuées' },
            { id: 'OPEN', label: 'Ouvertes' },
            { id: 'IN_PROGRESS', label: 'En cours' },
            { id: 'WAITING_CUSTOMER', label: 'En attente' },
            { id: 'RESOLVED', label: 'Résolues' },
            { id: 'CLOSED', label: 'Fermées' },
          ].map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => {
                setFilterStatus(st.id);
                setPage(1);
              }}
              className={`px-2.5 py-1 rounded-md text-xs whitespace-nowrap transition-colors cursor-pointer ${
                filterStatus === st.id
                  ? 'bg-[#0D1B3D] text-white font-semibold'
                  : 'bg-white border border-[#E5E4DF] text-slate-600 hover:text-[#0D1B3D]'
              }`}
            >
              {st.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <div className="relative flex-1 sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setPage(1);
              }}
              placeholder="Référence, objet, client…"
              className="w-full h-8 pl-8 pr-7 rounded-lg bg-white border border-[#E5E4DF] text-xs text-[#0D1B3D] placeholder:text-slate-400 focus:outline-none focus:border-[#0D1B3D]"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#0D1B3D] cursor-pointer"
                aria-label="Effacer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            value={filterPriority}
            onChange={(e) => {
              setFilterPriority(e.target.value);
              setPage(1);
            }}
            aria-label="Filtrer par priorité"
            className="h-8 px-2.5 rounded-lg bg-white border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] cursor-pointer"
          >
            <option value="ALL">Toutes priorités</option>
            <option value="URGENT">Urgente</option>
            <option value="HIGH">Élevée</option>
            <option value="MEDIUM">Moyenne</option>
            <option value="LOW">Basse</option>
          </select>
        </div>
      </div>

      {/* Corps principal : Liste dense Linear OU Tableau Kanban */}
      {loading && visibleTickets.length === 0 ? (
        <div className="rounded-xl bg-white border border-[#E5E4DF] divide-y divide-[#E5E4DF]/70">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="px-4 py-3 animate-pulse flex items-center gap-3">
              <div className="w-16 h-3.5 bg-slate-200 rounded" />
              <div className="flex-1 h-3.5 bg-slate-200 rounded w-1/3" />
              <div className="w-24 h-3 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      ) : visibleTickets.length === 0 ? (
        <EmptyState
          icon={FolderKanban}
          title="Aucune demande trouvée"
          description="Aucune demande client ne correspond à ces critères. Vous pouvez créer une demande manuellement ou depuis une conversation."
          action={
            <button
              type="button"
              onClick={() => setIsCreateModalOpen(true)}
              className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Créer une demande</span>
            </button>
          }
        />
      ) : viewMode === 'list' ? (
        <div className="rounded-2xl zalisk-surface overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#0D1B3D]/8 bg-[#F8F7F3]/90 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                  <th className="py-3 pl-5 pr-3">Référence</th>
                  <th className="py-3 px-3">Objet</th>
                  <th className="py-3 px-3">Client</th>
                  <th className="py-3 px-3">Responsable</th>
                  <th className="py-3 px-3">Priorité</th>
                  <th className="py-3 px-3">Statut</th>
                  <th className="py-3 px-3 text-right">Activité</th>
                  <th className="py-3 pl-2 pr-5 w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0D1B3D]/6 text-xs">
                {visibleTickets.map((t) => {
                  const pMeta = getPriorityMeta(t.priority);
                  const assignee = formatAgentName(t.assignedAgent);
                  const isSel = selectedTicket?.id === t.id;
                  return (
                    <tr
                      key={t.id}
                      onClick={() => openTicketDetails(t.id)}
                      className={`group cursor-pointer transition-colors ${
                        isSel ? 'bg-[#0D1B3D]/[0.05]' : 'hover:bg-[#F7F6F1]'
                      }`}
                    >
                      <td className="py-3 pl-5 pr-3 font-mono font-bold text-[#0D1B3D] whitespace-nowrap">
                        {t.reference}
                      </td>

                      <td className="py-3 px-3 max-w-[290px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[13px] font-semibold text-[#0D1B3D] truncate">{t.title}</span>
                          {t.conversationId && (
                            <Link
                              href={`/app/conversations?id=${encodeURIComponent(t.conversationId)}`}
                              onClick={(e) => e.stopPropagation()}
                              title="Ouvrir la conversation d'origine"
                              className="p-1 rounded bg-[#FAFAF8] border border-[#E5E4DF] text-slate-500 hover:text-[#0D1B3D] shrink-0"
                            >
                              <MessageSquare className="w-3 h-3" />
                            </Link>
                          )}
                        </div>
                        {t.category && (
                          <span className="text-[10.5px] text-slate-400">{t.category}</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-slate-700 truncate max-w-[160px]">
                        {t.customerName}
                      </td>

                      <td className="py-2.5 px-3 text-slate-600 truncate max-w-[150px]">
                        {assignee || <span className="text-amber-700 font-medium">Non attribuée</span>}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1.5 text-[11px] ${pMeta.text}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${pMeta.dot}`} />
                          <span>{pMeta.label}</span>
                        </span>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <StatusPill status={t.status} size="sm" />
                      </td>

                      <td className="py-2.5 px-3 text-right text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateTime(t.updatedAt || t.createdAt)}
                      </td>

                      <td className="py-2.5 pl-2 pr-4 text-right">
                        <ChevronRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#0D1B3D] inline-block" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile List */}
          <div className="md:hidden divide-y divide-[#E5E4DF]/70">
            {visibleTickets.map((t) => {
              const pMeta = getPriorityMeta(t.priority);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => openTicketDetails(t.id)}
                  className="w-full text-left px-3.5 py-3 hover:bg-[#FAFAF8] space-y-1.5 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-bold text-[#0D1B3D]">{t.reference}</span>
                    <StatusPill status={t.status} size="sm" />
                  </div>
                  <p className="text-xs font-semibold text-[#0D1B3D] line-clamp-1">{t.title}</p>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="truncate">{t.customerName}</span>
                    <span className={`inline-flex items-center gap-1 ${pMeta.text}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${pMeta.dot}`} />
                      {pMeta.label}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="px-4 py-2.5 bg-[#FAFAF8] border-t border-[#E5E4DF] flex items-center justify-between text-xs text-slate-500">
              <span className="tabular-nums">
                Page {page} / {totalPages} · {totalCount} demande(s)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="h-7 px-2.5 rounded-md bg-white border border-[#E5E4DF] text-[#0D1B3D] font-medium disabled:opacity-40 cursor-pointer"
                >
                  Précédent
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="h-7 px-2.5 rounded-md bg-white border border-[#E5E4DF] text-[#0D1B3D] font-medium disabled:opacity-40 cursor-pointer"
                >
                  Suivant
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Vue Tableau Kanban 4 colonnes épurée */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 items-start">
          {BOARD_COLUMNS.map((col) => {
            const colItems = visibleTickets.filter((t) =>
              col.id === 'RESOLVED' ? t.status === 'RESOLVED' || t.status === 'CLOSED' : t.status === col.id
            );
            return (
              <div
                key={col.id}
                className="rounded-2xl bg-[#ECEAE3]/75 border border-[#0D1B3D]/7 p-3 space-y-2.5"
              >
                <div className="px-1.5 py-1 flex items-center justify-between text-xs">
                  <span className="font-bold text-[#0D1B3D] flex items-center gap-1.5">
                    <span className={`w-2 h-2 rounded-full ${col.dot}`} />
                    <span>{col.title}</span>
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                    {colItems.length}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {colItems.length === 0 ? (
                    <div className="py-8 text-center text-[11px] text-slate-400">Aucun dossier</div>
                  ) : (
                    colItems.map((t) => {
                      const pMeta = getPriorityMeta(t.priority);
                      const assignee = formatAgentName(t.assignedAgent);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => openTicketDetails(t.id)}
                          className="w-full text-left p-3.5 rounded-xl zalisk-surface zalisk-surface-interactive space-y-2 cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10.5px]">
                            <span className="font-mono font-bold text-[#0D1B3D]">{t.reference}</span>
                            <span className={`inline-flex items-center gap-1 ${pMeta.text}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${pMeta.dot}`} />
                              {pMeta.label}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-[#0D1B3D] line-clamp-2 leading-snug">
                            {t.title}
                          </p>
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#E5E4DF]/60 text-[10.5px] text-slate-500">
                            <span className="truncate">{t.customerName}</span>
                            <span className="truncate max-w-[95px]">
                              {assignee || 'Non attribué'}
                            </span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Panneau de détails Intercom/Linear via DetailDrawer */}
      <DetailDrawer
        isOpen={Boolean(selectedTicket)}
        onClose={() => setSelectedTicket(null)}
        title={selectedTicket ? `${selectedTicket.reference} · ${selectedTicket.title}` : 'Demande'}
        subtitle={selectedTicket?.category || 'Support SAV'}
        widthClass="max-w-[520px]"
        footer={
          selectedTicket && !isSelectedReadOnly ? (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setIsShareModalOpen(true)}
                className="h-8 px-3 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#FAFAF8] text-xs font-semibold text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5 text-slate-500" />
                <span>Partager</span>
              </button>
              {canReassign && (
                <button
                  type="button"
                  onClick={() => setIsReassignModalOpen(true)}
                  className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  <span>Réattribuer</span>
                </button>
              )}
            </div>
          ) : undefined
        }
      >
        {loadingDetails ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-400">
            <RefreshCw className="w-4 h-4 animate-spin text-[#0D1B3D]" />
            <span>Chargement du dossier…</span>
          </div>
        ) : (
          selectedTicket && (
            <>
              {/* Statut & Transition rapide */}
              <section className="p-4 space-y-2.5 text-xs">
                {isSelectedReadOnly && (
                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2 text-[11px]">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>Accès en lecture seule sur cette demande partagée.</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                    Statut opérationnel
                  </span>
                  <StatusPill status={selectedTicket.status} size="sm" />
                </div>

                {!isSelectedReadOnly && (
                  <div className="flex flex-wrap gap-1.5">
                    {STATUS_TRANSITIONS.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => handleUpdateStatus(st.id)}
                        disabled={selectedTicket.status === st.id}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          selectedTicket.status === st.id
                            ? 'bg-[#0D1B3D] text-white font-semibold'
                            : 'bg-[#FAFAF8] border border-[#E5E4DF] text-slate-600 hover:text-[#0D1B3D]'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* Lien direct vers la conversation d'origine (règle métier Zalisk) */}
              {selectedTicket.conversationId && (
                <section className="p-4 bg-[#FAFAF8] text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <MessageSquare className="w-4 h-4 text-[#0D1B3D] shrink-0" />
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0D1B3D]">Conversation associée</p>
                        <p className="text-[11px] text-slate-500">
                          La résolution du ticket reste indépendante de celle de la conversation.
                        </p>
                      </div>
                    </div>
                    <Link
                      href={`/app/conversations?id=${encodeURIComponent(selectedTicket.conversationId)}`}
                      className="h-8 px-2.5 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#F4F3EF] text-[#0D1B3D] font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Ouvrir</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  </div>
                </section>
              )}

              {/* Description & Métadonnées */}
              <section className="p-4 space-y-3 text-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                  Détails & Description
                </span>
                <p className="text-slate-700 leading-relaxed whitespace-pre-wrap">
                  {selectedTicket.description || 'Aucune description renseignée.'}
                </p>

                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#E5E4DF]/70">
                  <div>
                    <span className="text-[10.5px] text-slate-400 block">Responsable</span>
                    <span className="font-semibold text-[#0D1B3D] inline-flex items-center gap-1 mt-0.5">
                      <UserCheck className="w-3.5 h-3.5 text-slate-400" />
                      {formatAgentName(selectedTicket.assignedAgent) || 'Non attribué'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10.5px] text-slate-400 block">Priorité</span>
                    <span className={`inline-flex items-center gap-1.5 mt-0.5 ${getPriorityMeta(selectedTicket.priority).text}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${getPriorityMeta(selectedTicket.priority).dot}`} />
                      {getPriorityMeta(selectedTicket.priority).label}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10.5px] text-slate-400 block">Créé le</span>
                    <span className="text-slate-700 tabular-nums mt-0.5 block">
                      {formatDateTime(selectedTicket.createdAt)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10.5px] text-slate-400 block">Échéance SLA</span>
                    <span className="text-slate-700 tabular-nums inline-flex items-center gap-1 mt-0.5">
                      <Calendar className="w-3 h-3 text-slate-400" />
                      {formatDateTime(selectedTicket.slaDueAt || selectedTicket.dueAt)}
                    </span>
                  </div>
                </div>
              </section>

              {/* Coordonnées client */}
              <section className="p-4 space-y-2 text-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                  Client concerné
                </span>
                <p className="font-bold text-[#0D1B3D]">{selectedTicket.customerName}</p>
                <div className="flex flex-wrap gap-3 text-slate-600">
                  {selectedTicket.customerPhone && (
                    <span className="inline-flex items-center gap-1 font-mono text-[11.5px]">
                      <Phone className="w-3 h-3 text-slate-400" />
                      {selectedTicket.customerPhone}
                    </span>
                  )}
                  {selectedTicket.customerEmail && (
                    <span className="inline-flex items-center gap-1 text-[11.5px]">
                      <Mail className="w-3 h-3 text-slate-400" />
                      {selectedTicket.customerEmail}
                    </span>
                  )}
                </div>
              </section>

              {/* Partages */}
              {Array.isArray(selectedTicket.shares) && selectedTicket.shares.length > 0 && (
                <section className="p-4 space-y-2 text-xs">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                    Partages ({selectedTicket.shares.length})
                  </span>
                  <div className="space-y-1.5">
                    {selectedTicket.shares.map((s) => (
                      <div
                        key={s.id}
                        className="px-2.5 py-1.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] flex items-center justify-between"
                      >
                        <span className="font-medium text-[#0D1B3D]">
                          {formatAgentName(s.agent || s.sharedWithAgent) || 'Collaborateur'}
                        </span>
                        <span className="text-[10.5px] text-slate-500">
                          {s.accessLevel === 'READ_ONLY' ? 'Lecture seule' : 'Contribution'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Historique d'activité */}
              <section className="p-4 space-y-2.5 text-xs">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                  Journal d&apos;activité
                </span>
                {!selectedTicket.activities || selectedTicket.activities.length === 0 ? (
                  <p className="text-[11px] text-slate-400">Aucune activité enregistrée.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedTicket.activities.map((act) => {
                      const actor = formatAgentName(act.author || act.user) || 'Système';
                      const label = act.content || act.action || act.type || 'Mise à jour';
                      return (
                        <div key={act.id} className="border-l-2 border-[#E5E4DF] pl-2.5 space-y-0.5">
                          <p className="text-[#0D1B3D] font-medium">{label}</p>
                          <p className="text-[10.5px] text-slate-400 tabular-nums">
                            {actor} · {formatDateTime(act.createdAt)}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )
        )}
      </DetailDrawer>

      {/* Modale : Nouvelle demande */}
      <ActionModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        title="Nouvelle demande client"
        subtitle="Créer un ticket SAV rattaché à votre espace de travail"
      >
        <form onSubmit={handleCreateTicket} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-[#0D1B3D] mb-1">Objet *</label>
            <input
              type="text"
              required
              value={createForm.title}
              onChange={(e) => setCreateForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="Ex: Retard livraison commande #402"
              className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-semibold text-[#0D1B3D] mb-1">Description *</label>
            <textarea
              rows={3}
              required
              value={createForm.description}
              onChange={(e) => setCreateForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Décrivez le contexte et l'action attendue…"
              className="w-full p-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block font-semibold text-[#0D1B3D] mb-1">Catégorie</label>
              <input
                type="text"
                value={createForm.category}
                onChange={(e) => setCreateForm((f) => ({ ...f, category: e.target.value }))}
                className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#0D1B3D] mb-1">Priorité</label>
              <select
                value={createForm.priority}
                onChange={(e) => setCreateForm((f) => ({ ...f, priority: e.target.value }))}
                className="w-full h-9 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
              >
                <option value="LOW">Basse</option>
                <option value="MEDIUM">Moyenne</option>
                <option value="HIGH">Élevée</option>
                <option value="URGENT">Urgente</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[#0D1B3D] mb-1">Échéance (jours)</label>
              <input
                type="number"
                min={1}
                max={90}
                value={createForm.dueDays}
                onChange={(e) => setCreateForm((f) => ({ ...f, dueDays: e.target.value }))}
                className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-[#E5E4DF] space-y-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
              Client
            </span>
            <div>
              <label className="block font-semibold text-[#0D1B3D] mb-1">Nom du client *</label>
              <input
                type="text"
                required
                value={createForm.customerName}
                onChange={(e) => setCreateForm((f) => ({ ...f, customerName: e.target.value }))}
                className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block font-semibold text-[#0D1B3D] mb-1">Téléphone</label>
                <input
                  type="text"
                  value={createForm.customerPhone}
                  onChange={(e) => setCreateForm((f) => ({ ...f, customerPhone: e.target.value }))}
                  placeholder="+242…"
                  className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0D1B3D] mb-1">Email</label>
                <input
                  type="email"
                  value={createForm.customerEmail}
                  onChange={(e) => setCreateForm((f) => ({ ...f, customerEmail: e.target.value }))}
                  placeholder="client@exemple.com"
                  className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E5E4DF]">
            <button
              type="button"
              onClick={() => setIsCreateModalOpen(false)}
              className="h-8 px-3 rounded-lg text-slate-600 hover:bg-[#F4F3EF] font-semibold cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submittingCreate}
              className="h-8 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {submittingCreate ? 'Création…' : 'Créer la demande'}
            </button>
          </div>
        </form>
      </ActionModal>

      {/* Modale : Partager */}
      <ActionModal
        isOpen={isShareModalOpen && Boolean(selectedTicket)}
        onClose={() => setIsShareModalOpen(false)}
        title="Partager la demande"
        subtitle={selectedTicket?.reference}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleShareTicket} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-[#0D1B3D] mb-1">Collaborateur *</label>
            <select
              required
              value={shareForm.targetAgentId}
              onChange={(e) => setShareForm((f) => ({ ...f, targetAgentId: e.target.value }))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D]"
            >
              <option value="">Sélectionner un collaborateur…</option>
              {teamAgents.map((a) => (
                <option key={a.id} value={a.userId || a.id}>
                  {a.name || formatAgentName(a) || a.email}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[#0D1B3D] mb-1">Niveau d&apos;accès</label>
              <select
                value={shareForm.accessLevel}
                onChange={(e) =>
                  setShareForm((f) => ({
                    ...f,
                    accessLevel: e.target.value as 'READ_ONLY' | 'CONTRIBUTE',
                  }))
                }
                className="w-full h-9 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D]"
              >
                <option value="READ_ONLY">Lecture seule</option>
                <option value="CONTRIBUTE">Contribution</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[#0D1B3D] mb-1">Durée (jours)</label>
              <input
                type="number"
                min={1}
                max={90}
                value={shareForm.expiresInDays}
                onChange={(e) => setShareForm((f) => ({ ...f, expiresInDays: e.target.value }))}
                className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E4DF]">
            <button
              type="button"
              onClick={() => setIsShareModalOpen(false)}
              className="h-8 px-3 rounded-lg text-slate-600 hover:bg-[#F4F3EF] font-semibold cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submittingShare}
              className="h-8 px-4 rounded-lg bg-[#0D1B3D] text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {submittingShare ? 'Partage…' : 'Partager'}
            </button>
          </div>
        </form>
      </ActionModal>

      {/* Modale : Réattribuer */}
      <ActionModal
        isOpen={isReassignModalOpen && Boolean(selectedTicket)}
        onClose={() => setIsReassignModalOpen(false)}
        title="Réattribuer la demande"
        subtitle={selectedTicket?.reference}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleReassignTicket} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-[#0D1B3D] mb-1">Nouveau responsable *</label>
            <select
              required
              value={reassignForm.newAgentId}
              onChange={(e) => setReassignForm((f) => ({ ...f, newAgentId: e.target.value }))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D]"
            >
              <option value="">Sélectionner un collaborateur…</option>
              {teamAgents.map((a) => (
                <option key={a.id} value={a.userId || a.id}>
                  {a.name || formatAgentName(a) || a.email}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-[#0D1B3D] mb-1">Motif (optionnel)</label>
            <input
              type="text"
              value={reassignForm.reason}
              onChange={(e) => setReassignForm((f) => ({ ...f, reason: e.target.value }))}
              placeholder="Ex: Transfert vers équipe facturation"
              className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-[#E5E4DF]">
            <button
              type="button"
              onClick={() => setIsReassignModalOpen(false)}
              className="h-8 px-3 rounded-lg text-slate-600 hover:bg-[#F4F3EF] font-semibold cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submittingReassign}
              className="h-8 px-4 rounded-lg bg-[#0D1B3D] text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {submittingReassign ? 'Transfert…' : 'Confirmer'}
            </button>
          </div>
        </form>
      </ActionModal>
    </div>
  );
}

export default function TicketsPage() {
  return (
    <Suspense
      fallback={
        <div className="py-12 text-center text-xs text-slate-400">
          Chargement des demandes clients…
        </div>
      }
    >
      <TicketsPageContent />
    </Suspense>
  );
}
