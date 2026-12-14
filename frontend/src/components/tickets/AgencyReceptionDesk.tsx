'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import {
  QrCode,
  Search,
  Building2,
  CheckCircle2,
  UserCheck,
  Clock,
  ExternalLink,
  RefreshCw,
  AlertCircle,
  MapPin,
} from 'lucide-react';
import { agentApi } from '@/lib/api';

interface ReceptionEstablishment {
  id: string;
  name: string;
  city?: string | null;
  address?: string | null;
}

interface AgencyReceptionDeskProps {
  workspaceId: string;
  establishments: ReceptionEstablishment[];
  teamAgents: Array<{ id: string; userId?: string; name?: string; firstName?: string; lastName?: string; email?: string }>;
  onOpenTicketDossier?: (ticketId: string) => void;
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

export const AgencyReceptionDesk: React.FC<AgencyReceptionDeskProps> = ({
  workspaceId,
  establishments,
  teamAgents,
  onOpenTicketDossier,
}) => {
  const [query, setQuery] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [foundTicket, setFoundTicket] = useState<any | null>(null);

  const [checkInEstId, setCheckInEstId] = useState('');
  const [orientAgentId, setOrientAgentId] = useState('');
  const [orientationNote, setOrientationNote] = useState('');
  const [checkingIn, setCheckingIn] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [visits, setVisits] = useState<any[]>([]);
  const [loadingVisits, setLoadingVisits] = useState(true);
  const [filterEstId, setFilterEstId] = useState('');

  const loadVisits = useCallback(async () => {
    setLoadingVisits(true);
    try {
      const list = await agentApi.listReceptionVisits(workspaceId, filterEstId || undefined);
      setVisits(Array.isArray(list) ? list : []);
    } catch {
      setVisits([]);
    } finally {
      setLoadingVisits(false);
    }
  }, [workspaceId, filterEstId]);

  useEffect(() => {
    loadVisits();
  }, [loadVisits]);

  const handleLookup = async (e?: React.FormEvent, overrideQuery?: string) => {
    if (e) e.preventDefault();
    const target = (overrideQuery ?? query).trim();
    if (!target) return;
    setLookingUp(true);
    setLookupError(null);
    setFeedback(null);
    try {
      const ticket = await agentApi.lookupReceptionTicket(workspaceId, target);
      setFoundTicket(ticket);
      setCheckInEstId(
        ticket?.selectedEstablishment?.id ||
          ticket?.recommendedEstablishment?.id ||
          establishments[0]?.id ||
          ''
      );
      setOrientAgentId(ticket?.assignedAgentId || '');
      setOrientationNote('');
    } catch (err: any) {
      setFoundTicket(null);
      setLookupError(err?.message || 'Aucun dossier trouvé pour cette référence dans votre entreprise.');
    } finally {
      setLookingUp(false);
    }
  };

  const handleCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!foundTicket?.id) return;
    setCheckingIn(true);
    setFeedback(null);
    try {
      await agentApi.checkInReceptionTicket(workspaceId, foundTicket.id, {
        establishmentId: checkInEstId || null,
        orientToAgentId: orientAgentId || null,
        orientationNote: orientationNote.trim() || undefined,
      });
      setFeedback({
        type: 'success',
        text: `Arrivée de ${foundTicket.customerName} enregistrée (${foundTicket.reference}). Le statut de traitement reste distinct et le conseiller est notifié.`,
      });
      await handleLookup(undefined, foundTicket.reference);
      await loadVisits();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || "Impossible d'enregistrer l'arrivée." });
    } finally {
      setCheckingIn(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Barre de recherche / Scan QR */}
      <section className="rounded-xl bg-white border border-[#E5E4DF] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-[#0D1B3D] flex items-center gap-2">
              <QrCode className="w-4 h-4 text-[#0D1B3D]" />
              <span>Accueil en agence — Identification & Enregistrement d&apos;arrivée</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Scannez un QR code Zalisk (<span className="font-mono">zalisk:ticket:...</span>) ou saisissez la référence du ticket.
            </p>
          </div>
        </div>

        <form onSubmit={handleLookup} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ex : TK-2026-0001 ou scan QR zalisk:ticket:TK-2026-0001"
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs sm:text-sm text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={lookingUp || !query.trim()}
            className="h-10 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
          >
            {lookingUp ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            <span>Retrouver le dossier</span>
          </button>
        </form>

        {lookupError && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{lookupError}</span>
          </div>
        )}

        {feedback && (
          <div
            className={`px-3.5 py-2.5 rounded-lg border text-xs font-medium ${
              feedback.type === 'success'
                ? 'bg-[#FAFAF8] border-[#0D1B3D]/25 text-[#0D1B3D]'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Résultat dossier trouvé */}
        {foundTicket && (
          <div className="rounded-xl border border-[#D8D6CE] bg-[#FAFAF8] p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono font-bold text-[#0D1B3D]">{foundTicket.reference}</span>
                  <span className="px-2 py-0.5 rounded bg-white border border-[#E5E4DF] text-[#0D1B3D] font-medium">
                    {foundTicket.clientStatusLabel || foundTicket.status}
                  </span>
                  {foundTicket.agencyArrivedAt && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0D1B3D] text-white text-[11px] font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Arrivé le {formatDateTime(foundTicket.agencyArrivedAt)}</span>
                    </span>
                  )}
                </div>
                <h3 className="text-sm font-semibold text-[#0D1B3D]">{foundTicket.title}</h3>
                <p className="text-xs text-slate-600">
                  Client : <strong className="text-[#0D1B3D]">{foundTicket.customerName}</strong>
                  {foundTicket.customerPhone ? ` · ${foundTicket.customerPhone}` : ''}
                </p>
                <p className="text-xs text-slate-600 line-clamp-2">{foundTicket.description}</p>
              </div>

              {foundTicket.canOpenFullDossier && onOpenTicketDossier && (
                <button
                  type="button"
                  onClick={() => onOpenTicketDossier(foundTicket.id)}
                  className="h-8 px-3 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#F5F4F0] text-xs font-semibold text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <span>Ouvrir le dossier</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>

            {foundTicket.canCheckIn && (
              <form
                onSubmit={handleCheckIn}
                className="pt-3 border-t border-[#E5E4DF] grid grid-cols-1 md:grid-cols-3 gap-3 items-end text-xs"
              >
                <div>
                  <label className="block font-semibold text-[#0D1B3D] mb-1">Agence d&apos;accueil</label>
                  <select
                    value={checkInEstId}
                    onChange={(e) => setCheckInEstId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#E5E4DF] text-[#0D1B3D]"
                  >
                    <option value="">Agence principale</option>
                    {establishments.map((est) => (
                      <option key={est.id} value={est.id}>
                        {est.name} {est.city ? `(${est.city})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-[#0D1B3D] mb-1">
                    Orienter vers un conseiller (optionnel)
                  </label>
                  <select
                    value={orientAgentId}
                    onChange={(e) => setOrientAgentId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg bg-white border border-[#E5E4DF] text-[#0D1B3D]"
                  >
                    <option value="">Responsable actuel / file</option>
                    {teamAgents.map((a) => (
                      <option key={a.id} value={a.userId || a.id}>
                        {a.name || [a.firstName, a.lastName].filter(Boolean).join(' ') || a.email}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-[#0D1B3D] mb-1">Note d&apos;accueil</label>
                  <input
                    type="text"
                    value={orientationNote}
                    onChange={(e) => setOrientationNote(e.target.value)}
                    placeholder="Ex : Client au guichet 2 avec matériel"
                    className="w-full h-9 px-3 rounded-lg bg-white border border-[#E5E4DF] text-[#0D1B3D]"
                  />
                </div>

                <div className="md:col-span-3 flex justify-end">
                  <button
                    type="submit"
                    disabled={checkingIn}
                    className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {checkingIn
                        ? 'Enregistrement…'
                        : foundTicket.agencyArrivedAt
                        ? "Mettre à jour l'arrivée en agence"
                        : "Enregistrer l'arrivée du client"}
                    </span>
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </section>

      {/* Liste des visites prévues & arrivées enregistrées */}
      <section className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E5E4DF] flex flex-wrap items-center justify-between gap-2 bg-[#FAFAF8]">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#0D1B3D]" />
            <h3 className="text-xs font-semibold text-[#0D1B3D] uppercase tracking-wider">
              Visites prévues & Arrivées en agence ({visits.length})
            </h3>
          </div>

          <div className="flex items-center gap-2">
            {establishments.length > 0 && (
              <select
                value={filterEstId}
                onChange={(e) => setFilterEstId(e.target.value)}
                className="h-8 px-2.5 rounded-lg bg-white border border-[#E5E4DF] text-xs text-[#0D1B3D]"
              >
                <option value="">Toutes les agences</option>
                {establishments.map((est) => (
                  <option key={est.id} value={est.id}>
                    {est.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={loadVisits}
              className="h-8 w-8 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#F5F4F0] flex items-center justify-center text-[#0D1B3D] cursor-pointer"
              title="Actualiser"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingVisits ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {loadingVisits ? (
          <div className="p-6 text-center text-xs text-slate-500">Chargement des visites…</div>
        ) : visits.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            Aucune visite en agence prévue ou arrivée enregistrée pour le moment.
          </div>
        ) : (
          <div className="divide-y divide-[#ECEBE6] text-xs">
            {visits.map((v) => (
              <div
                key={v.id}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#FAFAF8]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-[#0D1B3D]">{v.reference}</span>
                    <span className="font-semibold text-[#0D1B3D] truncate">{v.title}</span>
                    {v.agencyArrivedAt ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0D1B3D] text-white text-[10.5px] font-medium">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Arrivé · {formatDateTime(v.agencyArrivedAt)}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F5F4F0] border border-[#E5E4DF] text-[#4B5563] text-[10.5px]">
                        <Clock className="w-3 h-3" />
                        <span>Visite attendue</span>
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-slate-500">
                    <span>{v.customerName}</span>
                    {v.targetEstablishment && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        {v.targetEstablishment.name}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="w-3 h-3" />
                      {v.assignedAgent
                        ? `${v.assignedAgent.firstName} ${v.assignedAgent.lastName}`
                        : 'Non attribué'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setQuery(v.reference);
                      handleLookup(undefined, v.reference);
                    }}
                    className="h-8 px-3 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#F5F4F0] text-xs font-medium text-[#0D1B3D] cursor-pointer"
                  >
                    {v.agencyArrivedAt ? 'Détails accueil' : 'Enregistrer arrivée'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
