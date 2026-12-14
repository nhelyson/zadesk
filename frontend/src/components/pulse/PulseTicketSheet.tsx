'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  X,
  FolderKanban,
  ExternalLink,
  MessageSquare,
  User,
  Phone,
  Mail,
  Clock,
  Calendar,
  AlertTriangle,
  UserCheck,
  Tag,
  Link2,
  Lock,
} from 'lucide-react';
import type { SpatialTicketNode } from './pulseSpatialLayout';
import { formatRelativeTimeFr } from './pulseState';

export interface PulseTicketSheetProps {
  isOpen: boolean;
  ticketNode: SpatialTicketNode | null;
  linkedConversationCustomerName?: string | null;
  linkedConversationStatus?: string | null;
  onClose: () => void;
  onFocusLinkedConversation?: (conversationId: string) => void;
  onOpenLinkedConversationInClassic?: (conversationId: string) => void;
}

const TICKET_STATUS_LABELS: Record<string, string> = {
  PENDING_ASSIGNMENT: "En attente d'affectation",
  OPEN: 'Ouvert',
  IN_PROGRESS: 'En cours',
  WAITING_CUSTOMER: 'Attente client',
  RESOLVED: 'Résolu',
  CLOSED: 'Clôturé',
};

const TICKET_PRIORITY_META: Record<string, { label: string; dot: string; text: string }> = {
  URGENT: { label: 'Urgente', dot: 'bg-rose-600', text: 'text-rose-700 font-semibold' },
  HIGH: { label: 'Élevée', dot: 'bg-amber-500', text: 'text-amber-700 font-medium' },
  MEDIUM: { label: 'Moyenne', dot: 'bg-[#0D1B3D]', text: 'text-[#0D1B3D] font-medium' },
  LOW: { label: 'Basse', dot: 'bg-slate-400', text: 'text-slate-600' },
};

const CONV_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Ouverte',
  ACTIVE: 'Active',
  WAITING_ASSIGNMENT: 'En attente d’affectation',
  WAITING_CUSTOMER: 'Attente client',
  RESOLVED: 'Résolue',
  CLOSED: 'Fermée',
};

function formatDateTimeFr(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatWaitDurationFr(minutes: number): string {
  if (minutes < 1) return "moins d'une minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (hours < 24) return rem > 0 ? `${hours} h ${rem} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} j ${hours % 24} h`;
}

/**
 * Volet contextuel de supervision d'un Ticket dans Pulse.
 * Reste volontairement concentré sur la lecture opérationnelle, la relation conversation ↔ ticket
 * et l'accès direct au dossier complet dans le module Tickets (sans dupliquer la gestion complète).
 */
export const PulseTicketSheet: React.FC<PulseTicketSheetProps> = ({
  isOpen,
  ticketNode,
  linkedConversationCustomerName,
  linkedConversationStatus,
  onClose,
  onFocusLinkedConversation,
  onOpenLinkedConversationInClassic,
}) => {
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const ticket = ticketNode?.ticket || null;
  const priorityMeta = TICKET_PRIORITY_META[ticket?.priority || 'MEDIUM'] || TICKET_PRIORITY_META.MEDIUM;
  const statusLabel = TICKET_STATUS_LABELS[ticket?.status || 'OPEN'] || ticket?.status || 'Ouvert';
  const effectiveConvStatus = linkedConversationStatus || ticket?.conversationStatus || null;
  const ticketHref = ticket ? `/app/tickets?ticketId=${encodeURIComponent(ticket.id)}` : '/app/tickets';

  return (
    <AnimatePresence>
      {isOpen && ticketNode && ticket && (
        <div
          className="fixed inset-0 z-40 flex justify-end pointer-events-none"
          role="dialog"
          aria-modal="false"
          aria-label={`Dossier ticket ${ticket.reference}`}
        >
          <motion.div
            key="pulse-ticket-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.18 }}
            onClick={onClose}
            aria-hidden="true"
            className="fixed inset-0 bg-[#0D1B3D]/12 pointer-events-auto"
          />

          <motion.aside
            key="pulse-ticket-panel"
            initial={prefersReducedMotion ? { opacity: 0 } : { x: '100%' }}
            animate={prefersReducedMotion ? { opacity: 1 } : { x: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { x: '100%' }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { type: 'spring', bounce: 0, duration: 0.28 }
            }
            className="relative z-10 h-full w-full sm:w-[460px] lg:w-[500px] bg-white border-l border-[#E5E5E0] shadow-[0_0_40px_rgba(13,27,61,0.14)] flex flex-col min-h-0 pointer-events-auto"
          >
            {/* En-tête sobre */}
            <div className="h-11 px-4 bg-[#FAFAF8] border-b border-[#E5E5E0] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <FolderKanban className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
                <span className="font-mono text-[12px] font-semibold text-[#0D1B3D] truncate">
                  {ticket.reference}
                </span>
                <span className="text-[11px] text-[#6B7280] shrink-0">· Dossier Ticket</span>
              </div>

              <button
                type="button"
                onClick={onClose}
                title="Fermer (Échap)"
                aria-label="Fermer l'aperçu du ticket"
                className="w-7 h-7 rounded-md text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Contenu scrollable */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Titre, statut et priorité */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#F5F4F0] border border-[#E5E5E0] text-[#0D1B3D] font-medium">
                    {statusLabel}
                  </span>
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-[#E5E5E0] bg-white ${priorityMeta.text}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${priorityMeta.dot}`} />
                    <span>Priorité {priorityMeta.label.toLowerCase()}</span>
                  </span>
                  {ticket.handlingMode && ticket.handlingMode !== 'REMOTE' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#E5E5E0] bg-white text-[#0D1B3D] font-medium">
                      {ticket.handlingMode === 'IN_AGENCY' ? 'En agence' : 'Hybride'}
                    </span>
                  )}
                  {ticket.agencyArrivedAt && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#0D1B3D] text-white font-medium">
                      Arrivé en agence
                    </span>
                  )}
                  {ticketNode.isSharedWithMe && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F5F4F0] text-[#4B5563]">
                      {ticketNode.myAccessLevel === 'READ_ONLY' && <Lock className="w-3 h-3" />}
                      <span>
                        {ticketNode.myAccessLevel === 'READ_ONLY' ? 'Partagé · Lecture seule' : 'Partagé · Contribution'}
                      </span>
                    </span>
                  )}
                </div>

                <h2 className="font-display text-[17px] font-semibold text-[#0D1B3D] leading-snug">
                  {ticket.title}
                </h2>

                {ticket.description ? (
                  <p className="text-[13px] text-[#374151] leading-relaxed whitespace-pre-line bg-[#FAFAF8] border border-[#ECEBE6] rounded-xl p-3.5">
                    {ticket.description}
                  </p>
                ) : (
                  <p className="text-[12.5px] text-[#6B7280] italic">
                    Aucune description détaillée renseignée.
                  </p>
                )}
              </div>

              {/* Alertes opérationnelles factuelles (uniquement basées sur données réelles) */}
              {(ticketNode.isUnassigned ||
                ticketNode.isOverdue ||
                ticketNode.isDueSoon ||
                ticketNode.hasClosedConversation) && (
                <div className="space-y-2">
                  {ticketNode.isUnassigned && !ticketNode.isResolved && (
                    <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl bg-amber-50/70 border border-amber-200/80 text-[12px] text-amber-950">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">En attente d&apos;affectation</p>
                        <p className="text-[11.5px] text-amber-900/85 mt-0.5">
                          Aucun responsable attribué depuis {formatWaitDurationFr(ticketNode.waitMinutes)}.
                        </p>
                      </div>
                    </div>
                  )}

                  {(ticketNode.isOverdue || ticketNode.isDueSoon) && ticket.slaDueAt && (
                    <div
                      className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border text-[12px] ${
                        ticketNode.isOverdue
                          ? 'bg-rose-50/70 border-rose-200 text-rose-950'
                          : 'bg-amber-50/70 border-amber-200/80 text-amber-950'
                      }`}
                    >
                      <Calendar className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">
                          {ticketNode.isOverdue ? 'Échéance dépassée' : 'Échéance proche'}
                        </p>
                        <p className="text-[11.5px] opacity-85 mt-0.5">
                          Date cible renseignée : {formatDateTimeFr(ticket.slaDueAt)}
                        </p>
                      </div>
                    </div>
                  )}

                  {ticketNode.hasClosedConversation && (
                    <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-xl bg-[#F5F4F0] border border-[#D8D6CE] text-[12px] text-[#0D1B3D]">
                      <Link2 className="w-4 h-4 text-[#0D1B3D] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">Conversation associée clôturée</p>
                        <p className="text-[11.5px] text-[#4B5563] mt-0.5">
                          L&apos;échange client lié est terminé, mais ce dossier ticket reste encore ouvert.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Informations opérationnelles */}
              <div className="rounded-xl border border-[#E5E5E0] divide-y divide-[#F0F0EE] text-[12.5px]">
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2 text-[#6B7280]">
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Responsable</span>
                  </span>
                  <span className="font-medium text-[#0D1B3D] text-right truncate">
                    {ticketNode.assignedAgentName || 'Non attribué'}
                  </span>
                </div>

                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2 text-[#6B7280]">
                    <Tag className="w-3.5 h-3.5" />
                    <span>Catégorie</span>
                  </span>
                  <span className="font-medium text-[#0D1B3D] text-right truncate">
                    {ticket.category || 'Général'}
                  </span>
                </div>

                {ticket.slaDueAt && (
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 text-[#6B7280]">
                      <Calendar className="w-3.5 h-3.5" />
                      <span>Échéance</span>
                    </span>
                    <span
                      className={`font-medium text-right ${
                        ticketNode.isOverdue ? 'text-rose-700' : 'text-[#0D1B3D]'
                      }`}
                    >
                      {formatDateTimeFr(ticket.slaDueAt)}
                    </span>
                  </div>
                )}

                <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2 text-[#6B7280]">
                    <Clock className="w-3.5 h-3.5" />
                    <span>Dernière activité</span>
                  </span>
                  <span className="text-[#4B5563] text-right tabular-nums">
                    {ticket.updatedAt
                      ? formatRelativeTimeFr(ticket.updatedAt)
                      : formatDateTimeFr(ticket.createdAt)}
                  </span>
                </div>
              </div>

              {/* Client concerné */}
              <div className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B7280]">
                  Client concerné
                </h3>
                <div className="rounded-xl border border-[#E5E5E0] bg-[#FAFAF8] p-3.5 space-y-1.5 text-[12.5px]">
                  <div className="flex items-center gap-2 font-semibold text-[#0D1B3D]">
                    <User className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                    <span className="truncate">{ticket.customerName || 'Client'}</span>
                  </div>
                  {ticket.customerPhone && (
                    <div className="flex items-center gap-2 text-[#4B5563]">
                      <Phone className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                      <span className="font-mono text-[12px]">{ticket.customerPhone}</span>
                    </div>
                  )}
                  {ticket.customerEmail && (
                    <div className="flex items-center gap-2 text-[#4B5563]">
                      <Mail className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                      <span className="truncate">{ticket.customerEmail}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Relation Conversation associée */}
              <div className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#6B7280]">
                  Conversation associée
                </h3>
                {ticket.conversationId ? (
                  <div className="rounded-xl border border-[#E5E5E0] bg-white p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <MessageSquare className="w-4 h-4 text-[#0D1B3D] shrink-0" />
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold text-[#0D1B3D] truncate">
                            {linkedConversationCustomerName || ticket.customerName}
                          </p>
                          <p className="text-[11px] text-[#6B7280]">
                            Statut :{' '}
                            {effectiveConvStatus
                              ? CONV_STATUS_LABELS[effectiveConvStatus] || effectiveConvStatus
                              : 'Liée'}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {onFocusLinkedConversation && ticketNode.linkedConversationExistsInPulse && (
                        <button
                          type="button"
                          onClick={() => onFocusLinkedConversation(ticket.conversationId!)}
                          className="h-8 px-3 rounded-lg bg-[#F5F4F0] hover:bg-[#ECEBE6] border border-[#E5E5E0] text-[12px] font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>Ouvrir la conversation ici</span>
                        </button>
                      )}
                      {onOpenLinkedConversationInClassic && ticketNode.linkedConversationExistsInPulse && (
                        <button
                          type="button"
                          onClick={() => onOpenLinkedConversationInClassic(ticket.conversationId!)}
                          className="h-8 px-3 rounded-lg bg-white hover:bg-[#FAFAF8] border border-[#E5E5E0] text-[12px] font-medium text-[#4B5563] hover:text-[#0D1B3D] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <span>Voir dans Messagerie</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-[#D8D6CE] bg-[#FAFAF8] px-3.5 py-3 text-[12px] text-[#6B7280]">
                    Ce ticket existe indépendamment d&apos;une conversation.
                  </div>
                )}
              </div>
            </div>

            {/* Pied d'action : ouvrir le dossier complet dans le module Tickets */}
            <div className="px-5 py-3.5 bg-[#FAFAF8] border-t border-[#E5E5E0] flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-3.5 rounded-lg border border-[#E5E5E0] bg-white hover:bg-[#F3F3EF] text-[12.5px] font-medium text-[#4B5563] cursor-pointer transition-colors"
              >
                Fermer
              </button>

              <Link
                href={ticketHref}
                className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-[12.5px] font-medium inline-flex items-center gap-2 transition-colors"
              >
                <span>Ouvrir dans Tickets</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Link>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
};
