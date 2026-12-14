'use client';

import React from 'react';
import Link from 'next/link';
import {
  X,
  Phone,
  Mail,
  UserCheck,
  Share2,
  LifeBuoy,
  FolderKanban,
  Plus,
  ExternalLink,
  History,
  Trash2,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { AgentConversationItem, ConversationCopilotState } from '@/types/workspace';
import {
  ConversationCopilotPanel,
  ProposedTicketPayload,
} from '@/components/conversations/ConversationCopilotPanel';

export interface TeamMemberOption {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  name?: string;
  email?: string;
  role?: string;
  title?: string;
  accountStatus?: string;
  presence?: string;
  availability?: string;
  maxCapacity?: number;
  activeConversations?: number;
  autoAssignmentEnabled?: boolean;
}

export interface ConversationContextDrawerProps {
  conversation: AgentConversationItem | null;
  details: AgentConversationItem | null;
  isOpen: boolean;
  onClose: () => void;
  isSupervisor: boolean;
  currentUserId?: string;
  teamMembers: TeamMemberOption[];
  reassignTargetId: string;
  onReassignTargetChange: (id: string) => void;
  reassignReason: string;
  onReassignReasonChange: (val: string) => void;
  reassigning: boolean;
  onReassignSubmit: (e: React.FormEvent) => void;
  shareTargetId: string;
  onShareTargetChange: (id: string) => void;
  shareAccessLevel: 'READ_ONLY' | 'CONTRIBUTE';
  onShareAccessLevelChange: (lvl: 'READ_ONLY' | 'CONTRIBUTE') => void;
  sharingConv: boolean;
  onShareSubmit: (e: React.FormEvent) => void;
  onRevokeShare: (agentId: string) => void;
  showAssistanceForm: boolean;
  onToggleAssistanceForm: (open: boolean) => void;
  assistanceNote: string;
  onAssistanceNoteChange: (val: string) => void;
  requestingAssistance: boolean;
  onRequestAssistanceSubmit: (e: React.FormEvent) => void;
  onOpenLinkTicketModal: () => void;
  activeTab?: 'dossier' | 'copilot';
  onTabChange?: (tab: 'dossier' | 'copilot') => void;
  copilotState?: ConversationCopilotState | null;
  copilotLoading?: boolean;
  copilotAnalyzing?: boolean;
  copilotReformulating?: boolean;
  copilotError?: string | null;
  onRefreshCopilot?: (forceRefresh?: boolean) => void;
  onInsertCopilotText?: (text: string, meta: { insightId: string; edited: boolean }) => void;
  onReformulateCopilot?: (
    insightId: string,
    tone: 'concise' | 'empathetic' | 'detailed'
  ) => Promise<string | null>;
  onCopilotProposalEdited?: (insightId: string) => void;
  onCreateProposedTicket?: (payload: ProposedTicketPayload) => Promise<void>;
  onAttachMessageToTicket?: (payload: { ticketId: string; messageId: string; isPublic?: boolean }) => Promise<void>;
  onQuickUpdateLinkedTicket?: (payload: {
    ticketId: string;
    status?: 'OPEN' | 'IN_PROGRESS' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED';
    handlingMode?: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
    resolutionSummary?: string;
    customerEmail?: string;
  }) => Promise<void>;
  onResendLinkedTicketEmail?: (payload: { ticketId: string; customerEmail: string }) => Promise<void>;
}

function formatPersonName(
  p?: { firstName?: string | null; lastName?: string | null; email?: string | null } | null
): string {
  if (!p) return 'Non assigné';
  const full = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  return full || p.email || 'Collaborateur';
}

export const ConversationContextDrawer: React.FC<ConversationContextDrawerProps> = ({
  conversation,
  details,
  isOpen,
  onClose,
  isSupervisor,
  currentUserId,
  teamMembers,
  reassignTargetId,
  onReassignTargetChange,
  reassignReason,
  onReassignReasonChange,
  reassigning,
  onReassignSubmit,
  shareTargetId,
  onShareTargetChange,
  shareAccessLevel,
  onShareAccessLevelChange,
  sharingConv,
  onShareSubmit,
  onRevokeShare,
  showAssistanceForm,
  onToggleAssistanceForm,
  assistanceNote,
  onAssistanceNoteChange,
  requestingAssistance,
  onRequestAssistanceSubmit,
  onOpenLinkTicketModal,
  activeTab = 'dossier',
  onTabChange,
  copilotState = null,
  copilotLoading = false,
  copilotAnalyzing = false,
  copilotReformulating = false,
  copilotError = null,
  onRefreshCopilot,
  onInsertCopilotText,
  onReformulateCopilot,
  onCopilotProposalEdited,
  onCreateProposedTicket,
  onAttachMessageToTicket,
  onQuickUpdateLinkedTicket,
  onResendLinkedTicketEmail,
}) => {
  const [expandedTicketId, setExpandedTicketId] = React.useState<string | null>(null);
  const [resolvingTicketId, setResolvingTicketId] = React.useState<string | null>(null);
  const [quickResolutionText, setQuickResolutionText] = React.useState('');
  const [ticketEmailDrafts, setTicketEmailDrafts] = React.useState<Record<string, string>>({});
  const [copiedTicketRef, setCopiedTicketRef] = React.useState<string | null>(null);
  const [quickTicketBusy, setQuickTicketBusy] = React.useState(false);

  if (!isOpen || !conversation) return null;

  const activeData = details || conversation;
  const isReadOnly = conversation.myAccessLevel === 'READ_ONLY';
  const hasCustomerMessages = (activeData.messages || []).some(
    (m) => m.senderType === 'CUSTOMER' && !m.isInternalNote
  );
  const hasCopilotAttention = Boolean(
    (copilotState?.latestInsight &&
      (copilotState.latestInsight.proposal.available ||
        copilotState.latestInsight.decision.requiresHuman ||
        copilotState.latestInsight.visionAttachments.length > 0)) ||
      (copilotState?.ticketProposal && copilotState.ticketProposal.action !== 'NONE')
  );
  const canManageShares =
    isSupervisor || (Boolean(currentUserId) && activeData.assignedAgentId === currentUserId);
  const internalNotes = (activeData.messages || []).filter((m) => m.isInternalNote);
  const linkedTickets =
    Array.isArray(activeData.tickets) && activeData.tickets.length > 0
      ? activeData.tickets
      : activeData.ticket
      ? [activeData.ticket]
      : [];
  const shares = Array.isArray(activeData.shares) ? activeData.shares : [];
  const assignments = Array.isArray(activeData.assignments) ? activeData.assignments : [];

  const shareCandidates = teamMembers.filter(
    (m) =>
      m.accountStatus !== 'SUSPENDED' &&
      m.accountStatus !== 'ARCHIVED' &&
      m.id !== activeData.assignedAgentId &&
      !shares.some((s) => s.agentId === m.id)
  );

  return (
    <>
      {/* Backdrop tablette/mobile */}
      <div
        onClick={onClose}
        aria-hidden="true"
        className="fixed inset-0 z-40 bg-[#0D1B3D]/25 xl:hidden"
      />
      <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-[330px] xl:static xl:z-auto xl:w-[304px] 2xl:w-[324px] bg-[#FAFAF8] border-l border-[#E5E5E0] flex flex-col h-full shrink-0 shadow-xl xl:shadow-none">
        {/* En-tête aligné avec la zone centrale + onglets soulignés Dossier / Copilote */}
        <div className="h-[54px] px-3.5 bg-[#FBFBFA] border-b border-[#E5E5E0] flex items-center justify-between gap-2 shrink-0">
          {onTabChange ? (
            <div
              role="tablist"
              aria-label="Panneau contextuel"
              className="flex items-center gap-1 h-full"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'dossier'}
                onClick={() => onTabChange('dossier')}
                className={`relative px-2.5 h-full text-[12.5px] transition-colors cursor-pointer inline-flex items-center ${
                  activeTab === 'dossier'
                    ? 'text-[#0D1B3D] font-semibold'
                    : 'text-[#6B7280] font-medium hover:text-[#0D1B3D]'
                }`}
              >
                <span>Dossier</span>
                {activeTab === 'dossier' && (
                  <span className="absolute inset-x-1 bottom-0 h-[2px] bg-[#0D1B3D]" />
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'copilot'}
                onClick={() => onTabChange('copilot')}
                className={`relative px-2.5 h-full text-[12.5px] inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  activeTab === 'copilot'
                    ? 'text-[#0D1B3D] font-semibold'
                    : 'text-[#6B7280] font-medium hover:text-[#0D1B3D]'
                }`}
              >
                <span>Copilote IA</span>
                {hasCopilotAttention && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      copilotState?.latestInsight?.decision?.status === 'ANSWERED'
                        ? 'bg-[#047857]'
                        : 'bg-amber-500'
                    }`}
                  />
                )}
                {activeTab === 'copilot' && (
                  <span className="absolute inset-x-1 bottom-0 h-[2px] bg-[#0D1B3D]" />
                )}
              </button>
            </div>
          ) : (
            <span className="text-[12.5px] font-semibold text-[#0D1B3D]">
              Contexte client
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panneau contextuel"
            className="w-7 h-7 rounded-md flex items-center justify-center text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F3F3EF] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corps éditorial continu séparé par de fins filets #E5E5E0 */}
        <div className="flex-1 overflow-y-auto overscroll-contain text-xs">
          {activeTab === 'copilot' ? (
            <ConversationCopilotPanel
              copilotState={copilotState}
              loading={copilotLoading}
              analyzing={copilotAnalyzing}
              reformulating={copilotReformulating}
              error={copilotError}
              isReadOnly={isReadOnly}
              hasCustomerMessages={hasCustomerMessages}
              onRefreshAnalysis={(forceRefresh) => onRefreshCopilot?.(forceRefresh)}
              onInsertIntoComposer={(text, meta) => onInsertCopilotText?.(text, meta)}
              onReformulate={async (insightId, tone) =>
                onReformulateCopilot ? onReformulateCopilot(insightId, tone) : null
              }
              onProposalEdited={(insightId) => onCopilotProposalEdited?.(insightId)}
              onCreateProposedTicket={onCreateProposedTicket}
              onAttachMessageToTicket={onAttachMessageToTicket}
            />
          ) : (
            <div className="divide-y divide-[#E5E5E0]">
              {/* 1. Identité & Coordonnées */}
              <section className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280] block mb-1">
                      Client
                    </span>
                    <h4 className="font-display text-[15px] font-semibold text-[#0D1B3D] truncate">
                      {activeData.customerName}
                    </h4>
                    {activeData.category && (
                      <p className="text-[11.5px] text-[#4B5563] mt-0.5">{activeData.category}</p>
                    )}
                  </div>
                  <span className="px-2 py-0.5 rounded bg-white border border-[#E5E5E0] text-[10px] font-medium text-[#4B5563] shrink-0">
                    {activeData.externalChannel || 'WEB_CHAT'}
                  </span>
                </div>

                <dl className="space-y-1.5 text-[12px]">
                  <div className="flex items-center gap-2 text-[#4B5563]">
                    <Phone className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                    {activeData.customerPhone ? (
                      <a
                        href={`tel:${activeData.customerPhone}`}
                        className="font-mono hover:underline text-[#0D1B3D]"
                      >
                        {activeData.customerPhone}
                      </a>
                    ) : (
                      <span className="text-[#9CA3AF]">Téléphone non renseigné</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[#4B5563]">
                    <Mail className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                    {activeData.customerEmail ? (
                      <a
                        href={`mailto:${activeData.customerEmail}`}
                        className="truncate hover:underline text-[#0D1B3D]"
                      >
                        {activeData.customerEmail}
                      </a>
                    ) : (
                      <span className="text-[#9CA3AF]">Email non renseigné</span>
                    )}
                  </div>
                </dl>
              </section>

              {/* 2. Attribution & Assistance */}
              <section className="p-4 space-y-2.5">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280] block">
                  Attribution
                </span>
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-[#6B7280]">Responsable</span>
                  <span className="font-medium text-[#0D1B3D] inline-flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                    <span>{formatPersonName(activeData.assignedAgent as any)}</span>
                  </span>
                </div>

                {isSupervisor && (
                  <form onSubmit={onReassignSubmit} className="space-y-2 pt-1">
                    <select
                      value={reassignTargetId}
                      onChange={(e) => onReassignTargetChange(e.target.value)}
                      aria-label="Réattribuer la conversation à"
                      className="w-full h-8 px-2.5 rounded-md bg-white border border-[#D1D1CA] text-[12px] text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                    >
                      <option value="">— Réattribuer à un agent —</option>
                      <option value="UNASSIGN">Remettre en file libre (Non assignée)</option>
                      {teamMembers
                        .filter(
                          (m) => m.accountStatus !== 'SUSPENDED' && m.accountStatus !== 'ARCHIVED'
                        )
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {formatPersonName(m)} ({m.role})
                          </option>
                        ))}
                    </select>
                    {reassignTargetId && (
                      <>
                        <input
                          type="text"
                          value={reassignReason}
                          onChange={(e) => onReassignReasonChange(e.target.value)}
                          placeholder="Motif du transfert (optionnel)"
                          className="w-full h-8 px-2.5 rounded-md bg-white border border-[#D1D1CA] text-[12px] text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                        />
                        <button
                          type="submit"
                          disabled={reassigning}
                          className="w-full h-8 rounded-md bg-[#0D1B3D] hover:bg-[#162A5C] text-white text-[12px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer transition-colors"
                        >
                          {reassigning && <RefreshCw className="w-3 h-3 animate-spin" />}
                          <span>Appliquer le transfert</span>
                        </button>
                      </>
                    )}
                  </form>
                )}

                {!isReadOnly && (
                  <div className="pt-1">
                    {!showAssistanceForm ? (
                      <button
                        type="button"
                        onClick={() => onToggleAssistanceForm(true)}
                        className="w-full h-8 rounded-md border border-[#D1D1CA] bg-white hover:bg-[#F3F3EF] text-[#0D1B3D] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <LifeBuoy className="w-3.5 h-3.5 text-[#713F12]" />
                        <span>Demander de l&apos;aide</span>
                      </button>
                    ) : (
                      <form onSubmit={onRequestAssistanceSubmit} className="space-y-2 pt-1">
                        <textarea
                          rows={2}
                          value={assistanceNote}
                          onChange={(e) => onAssistanceNoteChange(e.target.value)}
                          placeholder="Précisez votre demande d'assistance…"
                          className="w-full p-2 rounded-md bg-white border border-[#D1D1CA] text-[12px] text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onToggleAssistanceForm(false)}
                            className="flex-1 h-7 rounded-md border border-[#D1D1CA] bg-white text-[#4B5563] hover:bg-[#F3F3EF] cursor-pointer"
                          >
                            Annuler
                          </button>
                          <button
                            type="submit"
                            disabled={requestingAssistance}
                            className="flex-1 h-7 rounded-md bg-[#0D1B3D] hover:bg-[#162A5C] text-white font-medium cursor-pointer disabled:opacity-50"
                          >
                            Envoyer
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </section>

              {/* 3. Demandes liées */}
              <section className="p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280] flex items-center gap-1.5">
                    <FolderKanban className="w-3 h-3" />
                    <span>Demandes ({linkedTickets.length})</span>
                  </span>
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={onOpenLinkTicketModal}
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#0D1B3D] hover:underline cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Créer</span>
                    </button>
                  )}
                </div>

                {linkedTickets.length === 0 ? (
                  <p className="text-[11.5px] text-[#6B7280]">Aucune demande rattachée.</p>
                ) : (
                  <div className="space-y-2">
                    {linkedTickets.map((t) => {
                      const isClosed = t.status === 'CLOSED';
                      const isResolved = t.status === 'RESOLVED';
                      const statusLabel =
                        t.status === 'CLOSED'
                          ? 'Fermé'
                          : t.status === 'RESOLVED'
                          ? 'Résolu'
                          : t.status === 'WAITING_CUSTOMER'
                          ? 'Attente client'
                          : t.status === 'IN_PROGRESS'
                          ? 'En cours'
                          : t.status === 'PENDING_ASSIGNMENT'
                          ? 'En attente'
                          : 'Ouvert';
                      const isExpanded = expandedTicketId === t.id || linkedTickets.length === 1;
                      const currentEmailVal =
                        ticketEmailDrafts[t.id] !== undefined
                          ? ticketEmailDrafts[t.id]
                          : t.customerEmail || activeData.customerEmail || '';
                      return (
                        <div
                          key={t.id}
                          className="p-2.5 rounded-md bg-white border border-[#E5E5E0] space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setExpandedTicketId(isExpanded ? '__none__' : t.id)}
                              className="min-w-0 flex-1 text-left cursor-pointer group"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-semibold text-[#0D1B3D] text-[11px] group-hover:underline">
                                  {t.reference}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-[#F5F4F0] border border-[#E5E4DF] text-[10px] font-medium text-[#0D1B3D]">
                                  {statusLabel}
                                </span>
                                {t.satisfaction?.score ? (
                                  <span className="px-1.5 py-0.5 rounded bg-[#0D1B3D] text-white text-[10px] font-semibold tabular-nums">
                                    ★ {t.satisfaction.score}/5
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-[#4B5563] truncate text-[11.5px] mt-0.5">{t.title}</p>
                            </button>
                            <Link
                              href={`/app/tickets?ticketId=${t.id}`}
                              title="Ouvrir dans le module Demandes"
                              className="p-1 text-[#6B7280] hover:text-[#0D1B3D] shrink-0"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </Link>
                          </div>

                          {isExpanded && (
                            <div className="pt-2 border-t border-[#F0EFEA] space-y-2.5 text-[11px]">
                              {/* Mode de traitement sur place */}
                              {!isReadOnly && onQuickUpdateLinkedTicket && !isClosed && (
                                <div className="grid grid-cols-3 gap-1">
                                  {(
                                    [
                                      { id: 'REMOTE', label: 'Distance' },
                                      { id: 'IN_AGENCY', label: 'Agence' },
                                      { id: 'HYBRID', label: 'Hybride' },
                                    ] as const
                                  ).map((m) => (
                                    <button
                                      key={m.id}
                                      type="button"
                                      disabled={quickTicketBusy}
                                      onClick={async () => {
                                        setQuickTicketBusy(true);
                                        try {
                                          await onQuickUpdateLinkedTicket({
                                            ticketId: t.id,
                                            handlingMode: m.id,
                                          });
                                        } finally {
                                          setQuickTicketBusy(false);
                                        }
                                      }}
                                      className={`h-6 rounded border text-[10px] font-medium cursor-pointer ${
                                        (t.handlingMode || 'REMOTE') === m.id
                                          ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                                          : 'bg-[#FAFAF8] text-[#4B5563] border-[#E5E4DF] hover:text-[#0D1B3D]'
                                      }`}
                                    >
                                      {m.label}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* E-mail client + envoi / renvoi fiche & QR code */}
                              {!isReadOnly && onResendLinkedTicketEmail && (
                                <div className="space-y-1">
                                  <span className="text-[10px] font-semibold text-[#6B7280] block">
                                    {t.customerEmail ? 'E-mail de suivi & QR code' : 'Aucun e-mail client — ajouter pour envoyer'}
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="email"
                                      value={currentEmailVal}
                                      onChange={(e) =>
                                        setTicketEmailDrafts((prev) => ({
                                          ...prev,
                                          [t.id]: e.target.value,
                                        }))
                                      }
                                      placeholder="client@exemple.com"
                                      className="flex-1 min-w-0 h-7 px-2 rounded border border-[#E5E4DF] bg-[#FAFAF8] text-[10.5px] text-[#0D1B3D] focus:border-[#0D1B3D] focus:bg-white focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      disabled={quickTicketBusy || !currentEmailVal.trim()}
                                      onClick={async () => {
                                        setQuickTicketBusy(true);
                                        try {
                                          await onResendLinkedTicketEmail({
                                            ticketId: t.id,
                                            customerEmail: currentEmailVal.trim(),
                                          });
                                        } finally {
                                          setQuickTicketBusy(false);
                                        }
                                      }}
                                      className="h-7 px-2 rounded bg-[#0D1B3D] hover:bg-[#152C61] text-white text-[10px] font-semibold cursor-pointer disabled:opacity-45 shrink-0"
                                    >
                                      {t.customerEmail ? 'Renvoyer' : 'Envoyer'}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* Lien de suivi copiable */}
                              {t.trackingPath && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const full = `${window.location.origin}${t.trackingPath}`;
                                      navigator.clipboard?.writeText(full).catch(() => {});
                                      setCopiedTicketRef(t.reference);
                                      setTimeout(() => setCopiedTicketRef(null), 2000);
                                    }}
                                    className="flex-1 h-6 px-2 rounded bg-[#FAFAF8] border border-[#E5E4DF] hover:bg-[#F2F1EC] text-[10px] font-medium text-[#0D1B3D] cursor-pointer"
                                  >
                                    {copiedTicketRef === t.reference ? 'Lien portail copié ✓' : 'Copier le lien portail client'}
                                  </button>
                                </div>
                              )}

                              {/* Actions rapides Résoudre / Clôturer */}
                              {!isReadOnly && onQuickUpdateLinkedTicket && !isClosed && (
                                <div className="pt-1 border-t border-[#F0EFEA] space-y-2">
                                  {resolvingTicketId === t.id ? (
                                    <div className="space-y-1.5">
                                      <textarea
                                        rows={2}
                                        value={quickResolutionText}
                                        onChange={(e) => setQuickResolutionText(e.target.value)}
                                        placeholder="Résumé de résolution visible par le client…"
                                        className="w-full p-2 rounded border border-[#E5E4DF] bg-[#FAFAF8] text-[11px] text-[#0D1B3D] focus:border-[#0D1B3D] focus:bg-white focus:outline-none"
                                      />
                                      <div className="flex items-center justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setResolvingTicketId(null);
                                            setQuickResolutionText('');
                                          }}
                                          className="h-6 px-2 rounded text-[10.5px] text-slate-600 hover:bg-[#F5F4F0] cursor-pointer"
                                        >
                                          Annuler
                                        </button>
                                        <button
                                          type="button"
                                          disabled={quickTicketBusy}
                                          onClick={async () => {
                                            setQuickTicketBusy(true);
                                            try {
                                              await onQuickUpdateLinkedTicket({
                                                ticketId: t.id,
                                                status: 'RESOLVED',
                                                resolutionSummary: quickResolutionText.trim() || undefined,
                                              });
                                              setResolvingTicketId(null);
                                              setQuickResolutionText('');
                                            } finally {
                                              setQuickTicketBusy(false);
                                            }
                                          }}
                                          className="h-6 px-2.5 rounded bg-[#0D1B3D] text-white text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                                        >
                                          Confirmer résolution
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-center gap-1.5">
                                      {!isResolved && (
                                        <button
                                          type="button"
                                          disabled={quickTicketBusy}
                                          onClick={() => {
                                            setResolvingTicketId(t.id);
                                            setQuickResolutionText('');
                                          }}
                                          className="h-6 px-2 rounded bg-[#0D1B3D] hover:bg-[#152C61] text-white text-[10.5px] font-semibold cursor-pointer"
                                        >
                                          Résoudre
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        disabled={quickTicketBusy}
                                        onClick={async () => {
                                          setQuickTicketBusy(true);
                                          try {
                                            await onQuickUpdateLinkedTicket({
                                              ticketId: t.id,
                                              status: 'CLOSED',
                                            });
                                          } finally {
                                            setQuickTicketBusy(false);
                                          }
                                        }}
                                        className="h-6 px-2 rounded bg-white border border-[#D8D6CE] hover:bg-[#F5F4F0] text-[#0D1B3D] text-[10.5px] font-medium cursor-pointer"
                                      >
                                        Clôturer
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 4. Partages internes */}
              <section className="p-4 space-y-2">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280] flex items-center gap-1.5">
                  <Share2 className="w-3 h-3" />
                  <span>Partages ({shares.length})</span>
                </span>

                {shares.length === 0 ? (
                  <p className="text-[11.5px] text-[#6B7280]">Aucun accès partagé.</p>
                ) : (
                  <div className="space-y-1.5">
                    {shares.map((s) => (
                      <div
                        key={s.id}
                        className="py-1.5 px-2.5 rounded-md bg-white border border-[#E5E5E0] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[#0D1B3D] truncate">
                            {formatPersonName(s.agent)}
                          </p>
                          <p className="text-[10.5px] text-[#6B7280]">
                            {s.accessLevel === 'READ_ONLY' ? 'Lecture seule' : 'Contribution'}
                          </p>
                        </div>
                        {canManageShares && (
                          <button
                            type="button"
                            onClick={() => onRevokeShare(s.agentId)}
                            title="Révoquer l'accès"
                            className="p-1 text-[#6B7280] hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {canManageShares && shareCandidates.length > 0 && (
                  <form onSubmit={onShareSubmit} className="space-y-2 pt-1">
                    <select
                      value={shareTargetId}
                      onChange={(e) => onShareTargetChange(e.target.value)}
                      aria-label="Partager la conversation avec"
                      className="w-full h-8 px-2.5 rounded-md bg-white border border-[#D1D1CA] text-[12px] text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                    >
                      <option value="">— Partager avec un collègue —</option>
                      {shareCandidates.map((m) => (
                        <option key={m.id} value={m.id}>
                          {formatPersonName(m)}
                        </option>
                      ))}
                    </select>
                    {shareTargetId && (
                      <div className="flex items-center gap-1.5">
                        <select
                          value={shareAccessLevel}
                          onChange={(e) =>
                            onShareAccessLevelChange(
                              e.target.value as 'READ_ONLY' | 'CONTRIBUTE'
                            )
                          }
                          className="flex-1 h-8 px-2 rounded-md bg-white border border-[#D1D1CA] text-[12px] text-[#0D1B3D]"
                        >
                          <option value="CONTRIBUTE">Contribution</option>
                          <option value="READ_ONLY">Lecture seule</option>
                        </select>
                        <button
                          type="submit"
                          disabled={sharingConv}
                          className="h-8 px-3 rounded-md bg-[#0D1B3D] hover:bg-[#162A5C] text-white font-medium cursor-pointer disabled:opacity-50"
                        >
                          Partager
                        </button>
                      </div>
                    )}
                  </form>
                )}
              </section>

              {/* 5. Notes internes */}
              <section className="p-4 space-y-2">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280] flex items-center gap-1.5">
                  <Lock className="w-3 h-3 text-[#713F12]" />
                  <span>Notes internes ({internalNotes.length})</span>
                </span>
                {internalNotes.length === 0 ? (
                  <p className="text-[11.5px] text-[#6B7280]">Aucune note interne.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {internalNotes.slice(-4).map((note) => (
                      <div
                        key={note.id}
                        className="p-2.5 rounded-md bg-[#FEFCE8] border border-[#E5DFB0] text-[11.5px] text-[#713F12]"
                      >
                        <p className="font-semibold">{note.senderName || 'Équipe SAV'}</p>
                        <p className="line-clamp-2 mt-0.5 leading-relaxed">{note.content}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 6. Historique d'attribution */}
              {assignments.length > 0 && (
                <section className="p-4 space-y-2">
                  <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[#6B7280] flex items-center gap-1.5">
                    <History className="w-3 h-3" />
                    <span>Historique</span>
                  </span>
                  <div className="space-y-2">
                    {assignments.slice(0, 6).map((a) => (
                      <div
                        key={a.id}
                        className="text-[11.5px] border-l-2 border-[#D1D1CA] pl-2.5 space-y-0.5"
                      >
                        <p className="font-medium text-[#0D1B3D]">
                          {a.newAgent
                            ? `Attribué à ${formatPersonName(a.newAgent)}`
                            : 'Remis en file libre'}
                        </p>
                        {a.reason && <p className="text-[#4B5563] italic">« {a.reason} »</p>}
                        <p className="text-[10.5px] text-[#6B7280] tabular-nums">
                          {new Date(a.createdAt).toLocaleString('fr-FR', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
