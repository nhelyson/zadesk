'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Inbox,
  LifeBuoy,
  CheckCircle2,
  ArrowUpRight,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { ControlCenterAlertsResponse } from '@/types/controlCenter';
import { formatAuditEvent, AUDIT_CATEGORY_LABELS } from '@/lib/controlCenterFormatter';

interface ControlCenterAlertsViewProps {
  alerts: ControlCenterAlertsResponse | null;
  loading: boolean;
  includeAcknowledged: boolean;
  canNavigateObjects: boolean;
  isOwner: boolean;
  onToggleIncludeAcknowledged: (next: boolean) => void;
  onAcknowledgeAlert: (auditLogId: string, note?: string) => Promise<void>;
}

function formatDateTime(iso: string) {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const ControlCenterAlertsView: React.FC<ControlCenterAlertsViewProps> = ({
  alerts,
  loading,
  includeAcknowledged,
  canNavigateObjects,
  isOwner,
  onToggleIncludeAcknowledged,
  onAcknowledgeAlert,
}) => {
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState('');
  const [ackError, setAckError] = useState<string | null>(null);

  const activeUnassigned = alerts?.activeOperationalAlerts?.unassignedConversations || [];
  const pendingHelp = alerts?.activeOperationalAlerts?.pendingHelpRequests || [];
  const historical = alerts?.historicalAlertEvents || [];

  const handleConfirmAck = async (auditLogId: string) => {
    setSubmittingId(auditLogId);
    setAckError(null);
    try {
      await onAcknowledgeAlert(auditLogId, ackNote);
      setAcknowledgingId(null);
      setAckNote('');
    } catch (err: any) {
      setAckError(err?.message || "Impossible d'acquitter cette alerte.");
    } finally {
      setSubmittingId(null);
    }
  };

  if (loading && !alerts) {
    return (
      <div className="bg-white border border-[#E5E4DF] rounded-xl p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>Chargement des alertes et de l&apos;historique…</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Zone A : Alertes opérationnelles actives (état live métier) */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Conversations non attribuées */}
        <div className="bg-white border border-[#E5E4DF] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]/60 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Inbox className="w-4 h-4 text-amber-600" />
              <h3 className="text-sm font-semibold text-[#0D1B3D]" style={{ fontFamily: 'var(--font-outfit)' }}>
                Conversations non attribuées
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
              {activeUnassigned.length}
            </span>
          </div>

          {activeUnassigned.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">
              Aucune conversation en attente d&apos;attribution.
            </div>
          ) : (
            <ul className="divide-y divide-[#EFEEE9]">
              {activeUnassigned.map((item) => (
                <li key={item.conversationId} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-[#0D1B3D] truncate">{item.customerName}</div>
                    <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                      <span>{item.category || 'SAV'}</span>
                      <span>·</span>
                      <span>Depuis {formatDateTime(item.waitingSince)}</span>
                    </div>
                  </div>
                  {canNavigateObjects && (
                    <Link
                      href={`/app/conversations?id=${encodeURIComponent(item.conversationId)}`}
                      className="px-2.5 h-7 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Ouvrir</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Demandes d'assistance en attente */}
        <div className="bg-white border border-[#E5E4DF] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]/60 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <LifeBuoy className="w-4 h-4 text-rose-600" />
              <h3 className="text-sm font-semibold text-[#0D1B3D]" style={{ fontFamily: 'var(--font-outfit)' }}>
                Demandes d&apos;assistance en attente
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
              {pendingHelp.length}
            </span>
          </div>

          {pendingHelp.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">
              Aucune demande d&apos;assistance non traitée par un responsable.
            </div>
          ) : (
            <ul className="divide-y divide-[#EFEEE9]">
              {pendingHelp.map((item) => (
                <li key={item.conversationId} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-[#0D1B3D] truncate">{item.customerName}</div>
                    <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                      <span>Statut : {item.status}</span>
                      <span>·</span>
                      <span>Demandée {formatDateTime(item.requestedAt)}</span>
                    </div>
                  </div>
                  {canNavigateObjects && (
                    <Link
                      href={`/app/conversations?id=${encodeURIComponent(item.conversationId)}`}
                      className="px-2.5 h-7 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Assister</span>
                      <ArrowUpRight className="w-3 h-3" />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Zone B : Événements historiques WARNING / CRITICAL (immuables, acquittement séparé) */}
      <section className="bg-white border border-[#E5E4DF] rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#0D1B3D]" />
            <div>
              <h3 className="text-sm font-semibold text-[#0D1B3D]" style={{ fontFamily: 'var(--font-outfit)' }}>
                Événements historiques importants (Attention & Critique)
              </h3>
              <p className="text-[11px] text-slate-500">
                L&apos;acquittement enregistre votre prise en compte sans supprimer l&apos;événement du registre.
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeAcknowledged}
              onChange={(e) => onToggleIncludeAcknowledged(e.target.checked)}
              className="rounded border-[#E5E4DF] text-[#0D1B3D] focus:ring-[#0D1B3D]"
            />
            <span>Afficher aussi les alertes déjà acquittées</span>
          </label>
        </div>

        {ackError && (
          <div className="px-4 py-2 bg-rose-50 border-b border-rose-200 text-xs text-rose-700">
            {ackError}
          </div>
        )}

        {historical.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {includeAcknowledged
              ? 'Aucun événement WARNING ou CRITICAL enregistré dans cet espace.'
              : 'Toutes les alertes historiques importantes ont été acquittées.'}
          </div>
        ) : (
          <ul className="divide-y divide-[#EFEEE9]">
            {historical.map((evt) => {
              const view = formatAuditEvent(evt, { canNavigateObjects });
              const isOpenAck = acknowledgingId === evt.id;

              return (
                <li key={evt.id} className="px-4 py-3.5 space-y-2 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                            evt.severity === 'CRITICAL'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          <ShieldAlert className="w-2.5 h-2.5" />
                          {evt.severity}
                        </span>
                        <span className="text-[11px] font-medium text-slate-500">
                          {AUDIT_CATEGORY_LABELS[evt.category] || evt.category}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {formatDateTime(evt.createdAt)}
                        </span>
                        {evt.commitSeq && (
                          <span className="font-mono text-[10px] text-slate-400">#{evt.commitSeq}</span>
                        )}
                      </div>

                      <p className="text-[13px] text-[#0D1B3D] font-medium">{view.sentence}</p>

                      {isOwner && evt.ipAddress && (
                        <p className="text-[11px] font-mono text-slate-400">
                          IP {evt.ipAddress} {evt.userAgent ? `· ${evt.userAgent}` : ''}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {view.navigationHref && (
                        <Link
                          href={view.navigationHref}
                          className="px-2.5 h-8 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] hover:border-[#0D1B3D] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1"
                        >
                          <span>{view.navigationLabel}</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </Link>
                      )}

                      {evt.acknowledged ? (
                        <span className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                          <span>Acquittée</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setAcknowledgingId(isOpenAck ? null : evt.id);
                            setAckNote('');
                            setAckError(null);
                          }}
                          className="px-3 h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-medium cursor-pointer"
                        >
                          Acquitter
                        </button>
                      )}
                    </div>
                  </div>

                  {evt.acknowledged && evt.acknowledgement && (
                    <div className="px-3 py-2 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[11px] text-slate-600">
                      Prise en compte le {formatDateTime(evt.acknowledgement.acknowledgedAt)}
                      {evt.acknowledgement.note ? ` — Note : « ${evt.acknowledgement.note} »` : ''}
                    </div>
                  )}

                  {isOpenAck && !evt.acknowledged && (
                    <div className="p-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={ackNote}
                        onChange={(e) => setAckNote(e.target.value)}
                        maxLength={250}
                        placeholder="Commentaire de prise en compte (optionnel)…"
                        className="flex-1 h-8 px-2.5 text-xs bg-white border border-[#E5E4DF] rounded-lg text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setAcknowledgingId(null)}
                          className="px-3 h-8 rounded-lg border border-[#E5E4DF] bg-white text-xs text-slate-600 cursor-pointer"
                        >
                          Annuler
                        </button>
                        <button
                          type="button"
                          disabled={submittingId === evt.id}
                          onClick={() => handleConfirmAck(evt.id)}
                          className="px-3 h-8 rounded-lg bg-[#10B981] hover:bg-emerald-600 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          {submittingId === evt.id && <Loader2 className="w-3 h-3 animate-spin" />}
                          <span>Confirmer</span>
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
