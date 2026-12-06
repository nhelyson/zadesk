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
import { AgentConversationItem } from '@/types/workspace';

export interface TeamMemberOption {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string;
  role?: string;
  accountStatus?: string;
  presence?: string;
  availability?: string;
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
}

function formatPersonName(p?: { firstName?: string | null; lastName?: string | null; email?: string | null } | null): string {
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
}) => {
  if (!isOpen || !conversation) return null;

  const activeData = details || conversation;
  const isReadOnly = conversation.myAccessLevel === 'READ_ONLY';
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
      {/* Backdrop tablette/mobile uniquement */}
      <div
        onClick={onClose}
        aria-hidden="true"
        className="fixed inset-0 z-40 bg-[#0D1B3D]/20 xl:hidden"
      />
      <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-[330px] xl:static xl:z-auto xl:w-[304px] 2xl:w-[324px] bg-white border-l border-[#E5E4DF] flex flex-col h-full shrink-0 shadow-xl xl:shadow-none">
        {/* En-tête aligné exactement avec Zone B (h-[52px]) */}
        <div className="h-[52px] px-4 bg-white border-b border-[#E5E4DF] flex items-center justify-between shrink-0">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#0D1B3D]">
            Dossier client
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer le panneau contextuel"
            className="p-1.5 rounded-lg text-slate-400 hover:text-[#0D1B3D] hover:bg-[#FAFAF8] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sections éditoriales continues séparées par de fins filets (aucune carte imbriquée) */}
        <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#E5E4DF] text-xs">
          {/* 1. Identité & Coordonnées */}
          <section className="p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-sm font-bold text-[#0D1B3D] truncate">
                  {activeData.customerName}
                </h4>
                {activeData.category && (
                  <p className="text-[11px] text-slate-500 mt-0.5">{activeData.category}</p>
                )}
              </div>
              <span className="px-2 py-0.5 rounded bg-[#FAFAF8] border border-[#E5E4DF] text-[10px] font-medium text-slate-600 shrink-0">
                {activeData.externalChannel || 'WEB_CHAT'}
              </span>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-2 text-slate-700">
                <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                {activeData.customerPhone ? (
                  <a
                    href={`tel:${activeData.customerPhone}`}
                    className="font-mono hover:underline text-[#0D1B3D]"
                  >
                    {activeData.customerPhone}
                  </a>
                ) : (
                  <span className="text-slate-400">Téléphone non renseigné</span>
                )}
              </div>
              <div className="flex items-center gap-2 text-slate-700">
                <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                {activeData.customerEmail ? (
                  <a
                    href={`mailto:${activeData.customerEmail}`}
                    className="truncate hover:underline text-[#0D1B3D]"
                  >
                    {activeData.customerEmail}
                  </a>
                ) : (
                  <span className="text-slate-400">Email non renseigné</span>
                )}
              </div>
            </div>
          </section>

          {/* 2. Attribution & Assistance */}
          <section className="p-4 space-y-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
              Attribution
            </span>
            <div className="flex items-center gap-2 text-[#0D1B3D] font-semibold">
              <UserCheck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>{formatPersonName(activeData.assignedAgent as any)}</span>
            </div>

            {isSupervisor && (
              <form onSubmit={onReassignSubmit} className="space-y-2 pt-1">
                <select
                  value={reassignTargetId}
                  onChange={(e) => onReassignTargetChange(e.target.value)}
                  aria-label="Réattribuer la conversation à"
                  className="w-full h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                >
                  <option value="">— Réattribuer à un agent —</option>
                  <option value="UNASSIGN">Remettre en file libre (Non assignée)</option>
                  {teamMembers
                    .filter((m) => m.accountStatus !== 'SUSPENDED' && m.accountStatus !== 'ARCHIVED')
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
                      className="w-full h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                    />
                    <button
                      type="submit"
                      disabled={reassigning}
                      className="w-full h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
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
                    className="w-full h-8 rounded-lg border border-[#E5E4DF] bg-[#FAFAF8] hover:bg-[#F3F2EE] text-[#0D1B3D] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <LifeBuoy className="w-3.5 h-3.5 text-amber-600" />
                    <span>Demander de l&apos;aide</span>
                  </button>
                ) : (
                  <form onSubmit={onRequestAssistanceSubmit} className="space-y-2 pt-1">
                    <textarea
                      rows={2}
                      value={assistanceNote}
                      onChange={(e) => onAssistanceNoteChange(e.target.value)}
                      placeholder="Précisez votre demande…"
                      className="w-full p-2 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                    />
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleAssistanceForm(false)}
                        className="flex-1 h-7 rounded-lg border border-[#E5E4DF] text-slate-600 hover:bg-[#FAFAF8] cursor-pointer"
                      >
                        Annuler
                      </button>
                      <button
                        type="submit"
                        disabled={requestingAssistance}
                        className="flex-1 h-7 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Envoyer
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </section>

          {/* 3. Tickets associés */}
          <section className="p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <FolderKanban className="w-3 h-3" />
                <span>Tickets ({linkedTickets.length})</span>
              </span>
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={onOpenLinkTicketModal}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0D1B3D] hover:underline cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Créer</span>
                </button>
              )}
            </div>

            {linkedTickets.length === 0 ? (
              <p className="text-[11px] text-slate-400">Aucun ticket rattaché.</p>
            ) : (
              <div className="space-y-1.5">
                {linkedTickets.map((t) => (
                  <Link
                    key={t.id}
                    href={`/app/tickets?ticketId=${t.id}`}
                    className="py-1.5 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] hover:border-[#0D1B3D]/30 flex items-center justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-bold text-[#0D1B3D] text-[11px]">{t.reference}</p>
                      <p className="text-slate-600 truncate text-[11px]">{t.title}</p>
                    </div>
                    <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  </Link>
                ))}
              </div>
            )}
          </section>

          {/* 4. Partages internes */}
          <section className="p-4 space-y-2">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Share2 className="w-3 h-3" />
              <span>Partages ({shares.length})</span>
            </span>

            {shares.length === 0 ? (
              <p className="text-[11px] text-slate-400">Aucun accès partagé.</p>
            ) : (
              <div className="space-y-1">
                {shares.map((s) => (
                  <div
                    key={s.id}
                    className="py-1.5 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-[#0D1B3D] truncate">{formatPersonName(s.agent)}</p>
                      <p className="text-[10px] text-slate-500">
                        {s.accessLevel === 'READ_ONLY' ? 'Lecture seule' : 'Contribution'}
                      </p>
                    </div>
                    {canManageShares && (
                      <button
                        type="button"
                        onClick={() => onRevokeShare(s.agentId)}
                        title="Révoquer l'accès"
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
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
                  className="w-full h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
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
                        onShareAccessLevelChange(e.target.value as 'READ_ONLY' | 'CONTRIBUTE')
                      }
                      className="flex-1 h-8 px-2 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
                    >
                      <option value="CONTRIBUTE">Contribution</option>
                      <option value="READ_ONLY">Lecture seule</option>
                    </select>
                    <button
                      type="submit"
                      disabled={sharingConv}
                      className="h-8 px-3 rounded-lg bg-[#0D1B3D] text-white font-semibold cursor-pointer disabled:opacity-50"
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
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Lock className="w-3 h-3 text-amber-700" />
              <span>Notes internes ({internalNotes.length})</span>
            </span>
            {internalNotes.length === 0 ? (
              <p className="text-[11px] text-slate-400">Aucune note interne.</p>
            ) : (
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {internalNotes.slice(-4).map((note) => (
                  <div
                    key={note.id}
                    className="p-2 rounded-lg bg-[#FDF8EC] border border-[#F2E2B8] text-[11px] text-amber-950"
                  >
                    <p className="font-semibold text-amber-900">{note.senderName || 'Équipe SAV'}</p>
                    <p className="line-clamp-2 mt-0.5">{note.content}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 6. Historique d'attribution */}
          {assignments.length > 0 && (
            <section className="p-4 space-y-2">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <History className="w-3 h-3" />
                <span>Historique</span>
              </span>
              <div className="space-y-2">
                {assignments.slice(0, 6).map((a) => (
                  <div key={a.id} className="text-[11px] border-l-2 border-[#E5E4DF] pl-2.5 space-y-0.5">
                    <p className="font-medium text-[#0D1B3D]">
                      {a.newAgent ? `Attribué à ${formatPersonName(a.newAgent)}` : 'Remis en file libre'}
                    </p>
                    {a.reason && <p className="text-slate-500 italic">« {a.reason} »</p>}
                    <p className="text-[10px] text-slate-400 tabular-nums">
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
      </aside>
    </>
  );
};
