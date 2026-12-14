'use client';

import React, { useMemo, useState } from 'react';
import {
  Check,
  Clock,
  ExternalLink,
  Mail,
  MapPin,
  QrCode,
  Star,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { PublicLinkedTicket } from '@/lib/publicApi';
import { generateQrSvgPath } from '@/lib/qrSvg';

interface InlineTicketCardProps {
  ticket: PublicLinkedTicket;
  collapsed: boolean;
  onContinueChat: () => void;
  onExpand: () => void;
  onTicketMutated: () => Promise<void> | void;
}

function extractTokenFromTrackingPath(trackingPath?: string | null): string | null {
  if (!trackingPath) return null;
  const m = trackingPath.match(/[?&]t=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function formatCompactAddress(address?: string | null, city?: string | null): string {
  const a = String(address || '').trim();
  const c = String(city || '').trim();
  if (!a) return c;
  if (!c || a.toLowerCase().includes(c.toLowerCase())) return a;
  return `${a}, ${c}`;
}

export function InlineTicketCard({
  ticket,
  collapsed,
  onContinueChat,
  onExpand,
  onTicketMutated,
}: InlineTicketCardProps) {
  const token = useMemo(() => extractTokenFromTrackingPath(ticket.trackingPath), [ticket.trackingPath]);
  const isAgencyMode = ticket.handlingMode === 'IN_AGENCY' || ticket.handlingMode === 'HYBRID';

  const [showQr, setShowQr] = useState(isAgencyMode);
  const [emailInput, setEmailInput] = useState('');
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [showContest, setShowContest] = useState(false);
  const [contestReason, setContestReason] = useState('');
  const [csatScore, setCsatScore] = useState(0);
  const [csatComment, setCsatComment] = useState('');
  const [cardError, setCardError] = useState<string | null>(null);

  const qrSvg = useMemo(() => {
    const payload = ticket.qrPayload || `zalisk:ticket:${ticket.reference}`;
    try {
      return generateQrSvgPath(payload);
    } catch {
      return null;
    }
  }, [ticket.qrPayload, ticket.reference]);

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = emailInput.trim();
    if (!clean || !token || emailBusy) return;
    setEmailBusy(true);
    setCardError(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/contact-email?t=${encodeURIComponent(token)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({ email: clean }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Impossible d'enregistrer cet e-mail.");
      setEmailSuccess(`Fiche & QR code envoyés à ${clean}`);
      setEmailInput('');
      await onTicketMutated();
    } catch (err: any) {
      setCardError(err?.message || "Erreur lors de l'enregistrement.");
    } finally {
      setEmailBusy(false);
    }
  };

  const handleConfirmResolution = async () => {
    if (!token || actionBusy) return;
    setActionBusy(true);
    setCardError(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/confirm-resolution?t=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({}),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Action impossible.');
      await onTicketMutated();
    } catch (err: any) {
      setCardError(err?.message || 'Erreur lors de la confirmation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleContestResolution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !contestReason.trim() || actionBusy) return;
    setActionBusy(true);
    setCardError(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/contest-resolution?t=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({ reason: contestReason.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Contestation impossible.');
      setContestReason('');
      setShowContest(false);
      await onTicketMutated();
    } catch (err: any) {
      setCardError(err?.message || 'Erreur lors de la contestation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSubmitCsat = async (scoreOverride?: number) => {
    const finalScore = scoreOverride ?? csatScore;
    if (!token || finalScore < 1 || finalScore > 5 || actionBusy) return;
    setActionBusy(true);
    setCardError(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/satisfaction?t=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({
            score: finalScore,
            comment: csatComment.trim(),
            source: 'PORTAL',
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Impossible d'enregistrer votre avis.");
      setCsatComment('');
      await onTicketMutated();
    } catch (err: any) {
      setCardError(err?.message || "Erreur lors de l'envoi.");
    } finally {
      setActionBusy(false);
    }
  };

  const steps = Array.isArray(ticket.progressionSteps) ? ticket.progressionSteps : [];

  if (collapsed) {
    return (
      <div className="rounded-xl bg-white border border-[#D8D6CE] px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-mono text-[11px] font-semibold text-[#0D1B3D] bg-[#F5F4F0] border border-[#E5E4DF] px-2 py-0.5 rounded-md tabular-nums shrink-0">
            {ticket.reference}
          </span>
          <span className="text-xs font-semibold text-[#0D1B3D] truncate">{ticket.title}</span>
          <span className="text-[11px] text-[#6B7280] shrink-0">· {ticket.clientStatusLabel}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onExpand}
            className="h-7 px-2.5 rounded-md bg-[#F5F4F0] hover:bg-[#ECEBE6] text-[11px] font-semibold text-[#0D1B3D] inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Afficher la fiche</span>
            <ChevronDown className="w-3 h-3" />
          </button>
          {ticket.trackingPath && (
            <a
              href={ticket.trackingPath}
              target="_blank"
              rel="noopener noreferrer"
              className="h-7 px-2.5 rounded-md bg-[#0D1B3D] hover:bg-[#162854] text-white text-[11px] font-semibold inline-flex items-center gap-1"
            >
              <span>Suivi complet</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-white border border-[#D8D6CE] p-4 sm:p-5 space-y-4">
      {/* En-tête fiche dossier */}
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
              Fiche dossier
            </span>
            <span className="font-mono text-[11.5px] font-semibold text-[#0D1B3D] bg-[#F5F4F0] border border-[#E5E4DF] px-2 py-0.5 rounded-md tabular-nums">
              {ticket.reference}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-[#0D1B3D] text-white text-[11px] font-medium">
              {ticket.clientStatusLabel}
            </span>
          </div>
          <p className="font-display text-sm sm:text-[15px] font-semibold text-[#0D1B3D] leading-snug">
            {ticket.title}
          </p>
          <p className="text-xs text-[#6B7280]">
            {ticket.handlingMode === 'IN_AGENCY'
              ? 'Traitement en agence'
              : ticket.handlingMode === 'HYBRID'
              ? 'Suivi hybride (distance & agence)'
              : 'Traitement à distance'}
            {ticket.hasCustomerEmail && ticket.maskedCustomerEmail
              ? ` · Suivi e-mail actif (${ticket.maskedCustomerEmail})`
              : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onContinueChat}
          aria-label="Replier la fiche dossier"
          className="p-1.5 rounded-lg text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] cursor-pointer shrink-0"
        >
          <ChevronUp className="w-4 h-4" />
        </button>
      </div>

      {/* Mini progression temps réel */}
      {steps.length > 0 && (
        <div className="pt-2.5 border-t border-[#ECEBE6]">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {steps.map((s, idx) => {
              const done = s.state === 'completed';
              const cur = s.state === 'current';
              return (
                <div
                  key={s.key}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] whitespace-nowrap shrink-0 border ${
                    cur
                      ? 'bg-[#FAFAF8] border-[#0D1B3D]/40 text-[#0D1B3D] font-semibold'
                      : done
                      ? 'bg-white border-[#ECEBE6] text-[#0D1B3D] font-medium'
                      : 'bg-[#FAFAF8]/60 border-transparent text-[#9CA3AF]'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] ${
                      done
                        ? 'bg-[#0D1B3D] text-white'
                        : cur
                        ? 'border border-[#0D1B3D] text-[#0D1B3D]'
                        : 'border border-[#D1D0C9] text-[#9CA3AF]'
                    }`}
                  >
                    {done ? <Check className="w-2.5 h-2.5" strokeWidth={2.5} /> : idx + 1}
                  </span>
                  <span>{s.label}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Bloc agence si parcours agence / hybride */}
      {ticket.activeEstablishment && (
        <div className="rounded-lg bg-[#FAFAF8] border border-[#ECEBE6] p-3 text-xs space-y-1">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
            Agence prévue
          </p>
          <p className="font-semibold text-[#0D1B3D]">{ticket.activeEstablishment.name}</p>
          <p className="text-[#4B5563] flex items-start gap-1.5">
            <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#6B7280]" />
            <span>
              {formatCompactAddress(ticket.activeEstablishment.address, ticket.activeEstablishment.city)}
            </span>
          </p>
          {ticket.activeEstablishment.openingHours && (
            <p className="text-[#6B7280] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{ticket.activeEstablishment.openingHours}</span>
            </p>
          )}
        </div>
      )}

      {/* Résolution à confirmer / contester directement dans le chat */}
      {ticket.canConfirmOrContest && (
        <div className="rounded-lg bg-[#FAFAF8] border-2 border-[#0D1B3D] p-3.5 space-y-2.5">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
            Action attendue
          </p>
          <p className="text-xs font-semibold text-[#0D1B3D]">
            Votre problème a été déclaré résolu
          </p>
          {ticket.resolutionSummary && (
            <p className="text-xs text-[#374151] leading-relaxed bg-white border border-[#E5E4DF] rounded-md p-2.5">
              {ticket.resolutionSummary}
            </p>
          )}
          {!showContest ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleConfirmResolution}
                className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Confirmer la résolution
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setShowContest(true)}
                className="h-8 px-3 rounded-lg bg-white hover:bg-[#F5F4F0] border border-[#D8D6CE] text-[#0D1B3D] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Le problème persiste — Contester
              </button>
            </div>
          ) : (
            <form onSubmit={handleContestResolution} className="space-y-2">
              <textarea
                rows={2}
                required
                value={contestReason}
                onChange={(e) => setContestReason(e.target.value)}
                placeholder="Précisez brièvement ce qui reste à régler…"
                className="w-full rounded-lg border border-[#D8D6CE] bg-white px-3 py-2 text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={actionBusy || !contestReason.trim()}
                  className="h-8 px-3 rounded-lg bg-[#0D1B3D] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Rouvrir le dossier
                </button>
                <button
                  type="button"
                  onClick={() => setShowContest(false)}
                  className="h-8 px-2.5 text-xs text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
                >
                  Annuler
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Évaluation de satisfaction (CSAT 1..5) directement dans le chat après clôture */}
      {(ticket.status === 'CLOSED' || ticket.satisfaction) && (
        <div className="rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] p-3.5 space-y-2.5">
          {ticket.satisfaction ? (
            <div className="flex items-center gap-2 text-xs">
              <div className="flex items-center gap-0.5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    className={`w-3.5 h-3.5 ${
                      n <= (ticket.satisfaction?.score || 0)
                        ? 'fill-[#0D1B3D] text-[#0D1B3D]'
                        : 'text-[#D8D6CE]'
                    }`}
                  />
                ))}
              </div>
              <span className="font-semibold text-[#0D1B3D] tabular-nums">
                {ticket.satisfaction.score}/5
              </span>
              <span className="text-[#6B7280]">— Merci pour votre retour</span>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[#0D1B3D]">
                Comment évaluez-vous la prise en charge ?
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setCsatScore(n)}
                    className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                      csatScore === n
                        ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                        : 'bg-white text-[#0D1B3D] border-[#D8D6CE] hover:bg-[#F5F4F0]'
                    }`}
                  >
                    <Star className={`w-3 h-3 ${csatScore === n ? 'fill-white text-white' : 'text-[#6B7280]'}`} />
                    <span>{n}</span>
                  </button>
                ))}
              </div>
              {csatScore > 0 && (
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={csatComment}
                    onChange={(e) => setCsatComment(e.target.value)}
                    placeholder="Commentaire facultatif…"
                    className="flex-1 h-8 px-2.5 rounded-lg bg-white border border-[#D8D6CE] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => handleSubmitCsat()}
                    className="h-8 px-3 rounded-lg bg-[#0D1B3D] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Envoyer
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Capture e-mail en 1 ligne si aucun e-mail n'est encore associé */}
      {!ticket.hasCustomerEmail && token && (
        <form
          onSubmit={handleSaveEmail}
          className="rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] p-3 space-y-2"
        >
          <p className="text-[11.5px] font-medium text-[#0D1B3D] flex items-center gap-1.5">
            <Mail className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
            <span>Recevoir votre fiche dossier, votre QR code et les mises à jour par e-mail</span>
          </p>
          <div className="flex items-center gap-2">
            <input
              type="email"
              required
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="votre@email.com"
              className="flex-1 h-8 px-2.5 rounded-lg bg-white border border-[#D8D6CE] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none"
            />
            <button
              type="submit"
              disabled={emailBusy || !emailInput.trim()}
              className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50"
            >
              {emailBusy ? 'Envoi…' : 'Recevoir'}
            </button>
          </div>
        </form>
      )}

      {emailSuccess && (
        <p className="text-xs font-medium text-[#0D1B3D] bg-[#F5F4F0] border border-[#D8D6CE] rounded-lg px-3 py-2">
          {emailSuccess}
        </p>
      )}
      {cardError && (
        <p className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
          {cardError}
        </p>
      )}

      {/* Pass QR code dépliable sur place */}
      {showQr && qrSvg && (
        <div className="pt-3 border-t border-dashed border-[#D8D6CE] flex flex-col items-center gap-2">
          <div className="p-2 rounded-lg bg-white border border-[#E5E4DF]">
            <svg
              viewBox={`-2 -2 ${qrSvg.size + 4} ${qrSvg.size + 4}`}
              className="w-28 h-28"
              role="img"
              aria-label={`QR code d'accueil ${ticket.reference}`}
            >
              <path d={qrSvg.path} fill="#0D1B3D" />
            </svg>
          </div>
          <span className="font-mono text-[11.5px] font-semibold text-[#0D1B3D] tabular-nums">
            {ticket.reference}
          </span>
        </div>
      )}

      {/* Pied de carte : actions principales */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#ECEBE6]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onContinueChat}
            className="h-8 px-3 rounded-lg bg-white hover:bg-[#F5F4F0] border border-[#D8D6CE] text-xs font-semibold text-[#0D1B3D] cursor-pointer"
          >
            Continuer la conversation
          </button>
          {qrSvg && (
            <button
              type="button"
              onClick={() => setShowQr((v) => !v)}
              className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] hover:bg-[#F2F1EC] border border-[#E5E4DF] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>{showQr ? 'Masquer QR' : 'Afficher QR'}</span>
            </button>
          )}
        </div>
        {ticket.trackingPath && (
          <a
            href={ticket.trackingPath}
            target="_blank"
            rel="noopener noreferrer"
            className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <span>Suivre mon dossier</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}
