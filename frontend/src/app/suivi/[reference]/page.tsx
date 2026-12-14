'use client';

import React, { useEffect, useState, useMemo, useRef, Suspense } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  Clock,
  MapPin,
  Phone,
  Mail,
  Check,
  AlertTriangle,
  Paperclip,
  Send,
  Building2,
  QrCode,
  ExternalLink,
  RefreshCw,
  FileText,
  X,
  MessageSquare,
  ArrowUpRight,
  Star,
} from 'lucide-react';
import { generateQrSvgPath } from '@/lib/qrSvg';

interface PublicEstablishment {
  id: string;
  name: string;
  type?: string;
  address: string;
  city: string;
  country?: string;
  phone?: string | null;
  whatsapp?: string | null;
  openingHours?: string | null;
  practicalInfo?: string | null;
  isMain?: boolean;
}

interface PublicAttachment {
  id: string;
  name: string;
  fileName?: string;
  size: number;
  type: string;
  isImage: boolean;
  url?: string | null;
  uploadedAt?: string;
  uploadedBy?: string;
}

interface PublicProgressionStep {
  key: string;
  label: string;
  state: 'completed' | 'current' | 'upcoming';
  at?: string | null;
}

interface PublicUnifiedMessage {
  id: string;
  source: 'PORTAL' | 'CONVERSATION';
  senderType: 'CUSTOMER' | 'COMPANY' | 'ASSISTANT' | 'SYSTEM';
  senderLabel: string;
  content: string;
  attachments?: PublicAttachment[];
  createdAt: string;
}

interface PublicTicketTimelineItem {
  id: string;
  type: string;
  content: string;
  attachments?: PublicAttachment[];
  createdAt: string;
}

interface PublicTicketData {
  reference: string;
  title: string;
  description: string;
  category: string;
  status: string;
  clientStatusLabel: string;
  handlingMode: 'REMOTE' | 'IN_AGENCY' | 'HYBRID' | string;
  hasLinkedConversation?: boolean;
  hasCustomerEmail?: boolean;
  maskedCustomerEmail?: string | null;
  customerName: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  closedAt?: string | null;
  resolutionSummary?: string | null;
  resolutionConfirmedAt?: string | null;
  autoCloseAt?: string | null;
  reopenCount: number;
  agencyArrivedAt?: string | null;
  agencyEstablishment?: { id: string; name: string; address: string; city: string; phone?: string | null } | null;
  recommendedEstablishment?: PublicEstablishment | null;
  selectedEstablishment?: PublicEstablishment | null;
  activeEstablishment?: PublicEstablishment | null;
  availableEstablishments: PublicEstablishment[];
  allowCustomerAgencySelection: boolean;
  nextStepHint: string;
  primaryActionType?: 'CONFIRM_OR_CONTEST' | 'PROVIDE_INFO' | 'VISIT_AGENCY' | 'CHOOSE_AGENCY' | 'WAIT' | 'CLOSED';
  pendingInfoRequest?: { content: string; requestedAt: string } | null;
  progressionSteps?: PublicProgressionStep[];
  documents?: PublicAttachment[];
  messages?: PublicUnifiedMessage[];
  qrPayload: string;
  canReply: boolean;
  canConfirmOrContest: boolean;
  satisfaction?: {
    score: number;
    tags?: string[];
    comment?: string | null;
    submittedAt?: string | null;
  } | null;
  canRateSatisfaction?: boolean;
  company?: {
    name: string;
    slug: string;
    logoUrl?: string | null;
    supportPhone?: string | null;
    supportEmail?: string | null;
    supportWhatsApp?: string | null;
    address?: string | null;
    city?: string | null;
    country?: string | null;
    openingHours?: string | null;
  } | null;
  timeline: PublicTicketTimelineItem[];
}

function formatDateFr(raw?: string | null): string {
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

function formatShortDateFr(raw?: string | null): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function formatAddress(address?: string | null, city?: string | null): string {
  const a = String(address || '').trim();
  const c = String(city || '').trim();
  if (!a) return c;
  if (!c || a.toLowerCase().includes(c.toLowerCase())) return a;
  return `${a}, ${c}`;
}

function getHandlingModeLabel(mode?: string): string {
  if (mode === 'IN_AGENCY') return 'En agence';
  if (mode === 'HYBRID') return 'Hybride (distance & agence)';
  return 'À distance';
}

function getEventLabel(type: string, companyName: string): string {
  switch (type) {
    case 'TICKET_CREATED':
      return 'Dossier ouvert';
    case 'STATUS_CHANGE':
      return 'Mise à jour du statut';
    case 'AGENCY_SELECTED':
      return 'Agence sélectionnée';
    case 'AGENCY_ARRIVAL':
      return 'Arrivée enregistrée en agence';
    case 'RESOLUTION':
      return 'Résolution proposée';
    case 'RESOLUTION_CONFIRMED':
      return 'Résolution confirmée';
    case 'RESOLUTION_CONTESTED':
      return 'Contestation enregistrée';
    case 'AUTO_CLOSE_REMINDER':
      return 'Rappel avant clôture automatique';
    case 'AUTO_CLOSED':
      return 'Clôture automatique';
    case 'CONVERSATION_LINKED_INFO':
      return 'Précision rattachée au dossier';
    case 'CUSTOMER_REPLY':
      return 'Votre message';
    default:
      return companyName;
  }
}

function TicketTrackingSkeleton() {
  return (
    <div className="min-h-screen bg-[#FAFAF8] text-[#0D1B3D]">
      <div className="h-16 bg-white border-b border-[#E5E4DF]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-full flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-[#ECEBE6] animate-pulse" />
            <div className="space-y-1.5">
              <div className="w-32 h-3 bg-[#ECEBE6] rounded animate-pulse" />
              <div className="w-24 h-2.5 bg-[#F1F0EC] rounded animate-pulse" />
            </div>
          </div>
          <div className="w-24 h-7 rounded-md bg-[#F1F0EC] animate-pulse" />
        </div>
      </div>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="h-32 rounded-xl bg-white border border-[#E5E4DF] animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 h-96 rounded-xl bg-white border border-[#E5E4DF] animate-pulse" />
          <div className="lg:col-span-4 h-72 rounded-xl bg-white border border-[#E5E4DF] animate-pulse" />
        </div>
      </div>
    </div>
  );
}

function TicketTrackingContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const reference = String(params?.reference || '');
  const token = searchParams.get('t') || searchParams.get('token') || '';
  const initialEmailRateParam = searchParams.get('rate');

  const [ticket, setTicket] = useState<PublicTicketData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Unified communication composer
  const [replyText, setReplyText] = useState('');
  const [pendingFiles, setPendingFiles] = useState<
    Array<{ name: string; type: string; size: number; dataBase64: string }>
  >([]);
  const [submittingReply, setSubmittingReply] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);

  // Resolution confirm / contest
  const [showContestForm, setShowContestForm] = useState(false);
  const [contestReason, setContestReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  // Agency choice & optional QR panel for REMOTE tickets
  const [selectingAgency, setSelectingAgency] = useState(false);
  const [showRemoteQr, setShowRemoteQr] = useState(false);
  const [portalEmailInput, setPortalEmailInput] = useState('');
  const [portalEmailBusy, setPortalEmailBusy] = useState(false);

  // Customer Satisfaction (CSAT 1..5)
  const [csatScore, setCsatScore] = useState<number>(0);
  const [csatTags, setCsatTags] = useState<string[]>([]);
  const [csatComment, setCsatComment] = useState('');
  const [csatBusy, setCsatBusy] = useState(false);
  const [csatJustRatedFromEmail, setCsatJustRatedFromEmail] = useState(false);
  const emailRateTriggeredRef = useRef(false);

  const loadTicket = async (silent = false) => {
    if (!reference || !token) {
      setError("Lien de suivi incomplet ou non autorisé. Utilisez le lien sécurisé transmis par l'entreprise.");
      setLoading(false);
      return;
    }
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(reference)}?t=${encodeURIComponent(token)}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || data?.error || 'Impossible de charger ce dossier.');
      }
      setTicket(data.ticket || data.data?.ticket || null);
    } catch (err: any) {
      if (!silent) {
        setError(err?.message || 'Erreur lors du chargement du dossier.');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadTicket(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference, token]);

  // Light background refresh every 20s so new company replies or agency check-in appear naturally
  useEffect(() => {
    if (!reference || !token || !ticket) return;
    const id = setInterval(() => {
      if (!document.hidden) {
        void loadTicket(true);
      }
    }, 20000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference, token, Boolean(ticket)]);

  // Auto-scroll discussion thread to latest message whenever messages load or update
  useEffect(() => {
    const el = messagesScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [ticket?.messages?.length, ticket?.timeline?.length]);

  // Auto-record 1-click email CSAT rating (?rate=1..5) as soon as the ticket loads
  useEffect(() => {
    if (!ticket || !initialEmailRateParam || emailRateTriggeredRef.current) return;
    const parsedRate = Number(initialEmailRateParam);
    if (!Number.isInteger(parsedRate) || parsedRate < 1 || parsedRate > 5) return;
    if (!['RESOLVED', 'CLOSED'].includes(ticket.status)) return;
    emailRateTriggeredRef.current = true;
    setCsatScore(parsedRate);
    if (ticket.satisfaction?.score) return;

    (async () => {
      try {
        setCsatBusy(true);
        const res = await fetch(
          `/api/public/tickets/${encodeURIComponent(ticket.reference)}/satisfaction?t=${encodeURIComponent(token)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
            body: JSON.stringify({ score: parsedRate, source: 'EMAIL_ONE_CLICK' }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          setTicket(data.ticket || data.data?.ticket || ticket);
          setCsatJustRatedFromEmail(true);
          setFeedback({
            type: 'success',
            text: `Merci ! Votre note de ${parsedRate}/5 a été enregistrée. Vous pouvez ajouter un commentaire ci-dessous si vous le souhaitez.`,
          });
        }
      } catch {}
      finally {
        setCsatBusy(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket?.reference, ticket?.status, initialEmailRateParam]);

  const handleSubmitSatisfaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket || csatScore < 1 || csatScore > 5 || csatBusy) return;
    setCsatBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/satisfaction?t=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({
            score: csatScore,
            tags: csatTags,
            comment: csatComment.trim(),
            source: 'PORTAL',
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Impossible d’enregistrer votre avis.');
      setTicket(data.ticket || data.data?.ticket || ticket);
      setCsatJustRatedFromEmail(false);
      setFeedback({ type: 'success', text: 'Merci pour votre retour. Votre évaluation a bien été prise en compte.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur lors de l’enregistrement.' });
    } finally {
      setCsatBusy(false);
    }
  };

  const qrSvg = useMemo(() => {
    if (!ticket?.qrPayload) return null;
    try {
      return generateQrSvgPath(ticket.qrPayload);
    } catch {
      return null;
    }
  }, [ticket?.qrPayload]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 3);
    files.forEach((file) => {
      if (file.size > 4 * 1024 * 1024) {
        setFeedback({ type: 'error', text: `${file.name} dépasse la taille maximale autorisée (4 Mo).` });
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setPendingFiles((prev) => [
            ...prev.slice(0, 2),
            { name: file.name, type: file.type, size: file.size, dataBase64: reader.result as string },
          ]);
        }
      };
      reader.readAsDataURL(file);
    });
    e.target.value = '';
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket || (!replyText.trim() && pendingFiles.length === 0)) return;
    setSubmittingReply(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/reply?t=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({ content: replyText.trim(), attachments: pendingFiles }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Envoi impossible.');
      setTicket(data.ticket || data.data?.ticket || ticket);
      setReplyText('');
      setPendingFiles([]);
      setFeedback({ type: 'success', text: 'Votre message a bien été transmis.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur lors de la transmission.' });
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleSavePortalEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = portalEmailInput.trim();
    if (!ticket || !clean || portalEmailBusy) return;
    setPortalEmailBusy(true);
    setFeedback(null);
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
      setTicket(data.ticket || data.data?.ticket || ticket);
      setPortalEmailInput('');
      setFeedback({
        type: 'success',
        text: `Adresse enregistrée : votre fiche dossier et votre QR code viennent d'être envoyés à ${clean}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || "Erreur lors de l'enregistrement." });
    } finally {
      setPortalEmailBusy(false);
    }
  };

  const handleSelectAgency = async (establishmentId: string) => {
    if (!ticket || !establishmentId) return;
    setSelectingAgency(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/public/tickets/${encodeURIComponent(ticket.reference)}/agency?t=${encodeURIComponent(token)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-ticket-token': token },
          body: JSON.stringify({ establishmentId }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || 'Impossible de sélectionner cette agence.');
      setTicket(data.ticket || data.data?.ticket || ticket);
      setFeedback({ type: 'success', text: 'Agence enregistrée sur votre dossier.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur de sélection.' });
    } finally {
      setSelectingAgency(false);
    }
  };

  const handleConfirmResolution = async () => {
    if (!ticket) return;
    setActionBusy(true);
    setFeedback(null);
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
      setTicket(data.ticket || data.data?.ticket || ticket);
      setFeedback({ type: 'success', text: 'Résolution confirmée. Votre dossier est désormais clôturé.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur lors de la confirmation.' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleContestResolution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticket || !contestReason.trim()) return;
    setActionBusy(true);
    setFeedback(null);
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
      setTicket(data.ticket || data.data?.ticket || ticket);
      setContestReason('');
      setShowContestForm(false);
      setFeedback({
        type: 'success',
        text: "Contestation enregistrée. Le dossier est rouvert et l'équipe est informée.",
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur lors de la contestation.' });
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) {
    return <TicketTrackingSkeleton />;
  }

  if (error || !ticket) {
    return (
      <div className="min-h-screen bg-[#FAFAF8] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#E5E4DF] rounded-xl p-6 space-y-4">
          <div className="w-9 h-9 rounded-lg bg-[#F5F4F0] text-[#0D1B3D] flex items-center justify-center">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-lg font-semibold tracking-[-0.015em] text-[#0D1B3D]">
              Accès au dossier impossible
            </h1>
            <p className="text-sm text-[#4B5563] leading-relaxed">{error}</p>
          </div>
          <Link
            href="/entreprises"
            className="inline-flex items-center justify-center h-9 px-4 rounded-lg bg-[#0D1B3D] text-white text-xs font-semibold hover:bg-[#162854] active:scale-[0.98] transition-transform"
          >
            Retour à l&apos;annuaire des entreprises
          </Link>
        </div>
      </div>
    );
  }

  const companyName = ticket.company?.name || 'Service Client';
  const companyInitials = companyName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('') || 'Z';

  const isAgencyWorkflow =
    ticket.handlingMode === 'IN_AGENCY' ||
    ticket.handlingMode === 'HYBRID' ||
    Boolean(ticket.activeEstablishment) ||
    Boolean(ticket.agencyArrivedAt);

  const unifiedMessages: PublicUnifiedMessage[] = Array.isArray(ticket.messages)
    ? ticket.messages
    : (ticket.timeline || [])
        .filter((item) => item.type === 'CUSTOMER_REPLY' || item.type === 'NOTE')
        .map((item) => ({
          id: item.id,
          source: 'PORTAL',
          senderType: item.type === 'CUSTOMER_REPLY' ? 'CUSTOMER' : 'COMPANY',
          senderLabel: item.type === 'CUSTOMER_REPLY' ? 'Vous' : companyName,
          content: item.content,
          attachments: item.attachments,
          createdAt: item.createdAt,
        }));

  const milestoneEvents = (ticket.timeline || []).filter(
    (item) =>
      item.type !== 'CUSTOMER_REPLY' &&
      item.type !== 'NOTE' &&
      item.type !== 'PUBLIC_MESSAGE' &&
      item.type !== 'CONVERSATION_LINKED_INFO'
  );

  const progressionSteps = ticket.progressionSteps || [];
  const documents = ticket.documents || [];
  const hasContactDetails = Boolean(
    ticket.company?.supportPhone ||
      ticket.company?.supportEmail ||
      ticket.company?.supportWhatsApp ||
      ticket.company?.address ||
      ticket.company?.openingHours
  );

  return (
    <div
      className="min-h-screen bg-[#FAFAF8] text-[#0D1B3D] antialiased"
      style={{ fontFamily: 'var(--font-inter), Inter, system-ui, sans-serif' }}
    >
      {/* A. En-tête entreprise sobre */}
      <header className="bg-white border-b border-[#E5E4DF] sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {ticket.company?.logoUrl ? (
              <img
                src={ticket.company.logoUrl}
                alt={companyName}
                className="w-9 h-9 rounded-lg object-cover border border-[#E5E4DF] shrink-0"
              />
            ) : (
              <div className="w-9 h-9 rounded-lg bg-[#0D1B3D] text-white font-display text-xs font-semibold flex items-center justify-center shrink-0">
                {companyInitials}
              </div>
            )}
            <div className="min-w-0">
              <p className="font-display text-sm font-semibold text-[#0D1B3D] truncate leading-tight">
                {companyName}
              </p>
              <p className="text-xs text-[#6B7280] truncate">Espace de suivi client</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadTicket(true)}
              disabled={refreshing}
              aria-label="Actualiser le dossier"
              className="h-8 w-8 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F5F4F0] text-[#4B5563] hover:text-[#0D1B3D] flex items-center justify-center cursor-pointer active:scale-[0.97] transition-transform disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            {ticket.company?.slug && (
              <Link
                href={`/entreprises/${encodeURIComponent(ticket.company.slug)}`}
                className="h-8 px-3 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F5F4F0] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 active:scale-[0.98] transition-transform"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#4B5563]" />
                <span className="hidden sm:inline">Contacter l&apos;entreprise</span>
                <span className="sm:hidden">Contacter</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {feedback && (
          <div
            role="status"
            className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
              feedback.type === 'success'
                ? 'bg-white border-[#0D1B3D]/25 text-[#0D1B3D]'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Fermer la notification"
              className="text-current opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* B. En-tête du dossier + C. Chronologie visuelle de progression */}
        <section className="bg-white border border-[#E5E4DF] rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#6B7280]">
                <span className="font-mono font-semibold text-[#0D1B3D] tabular-nums">
                  {ticket.reference}
                </span>
                <span aria-hidden="true">·</span>
                <span>{getHandlingModeLabel(ticket.handlingMode)}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">Ouvert le {formatDateFr(ticket.createdAt)}</span>
              </div>
              <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#0D1B3D] leading-snug">
                {ticket.title}
              </h1>
            </div>

            <div className="flex flex-col items-start sm:items-end gap-1 shrink-0">
              <span className="inline-flex w-fit items-center px-2.5 py-1 rounded-md bg-[#0D1B3D] text-white text-xs font-medium">
                {ticket.clientStatusLabel}
              </span>
              <span className="text-[11px] text-[#6B7280] tabular-nums">
                Mis à jour le {formatShortDateFr(ticket.updatedAt)}
              </span>
            </div>
          </div>

          {/* Chronologie réelle de progression — rangée unique connectée sur desktop, verticale propre sur mobile */}
          {progressionSteps.length > 0 && (
            <div className="pt-5 border-t border-[#ECEBE6]">
              <ol
                aria-label="Progression du dossier"
                className={`grid grid-cols-1 sm:grid-cols-2 gap-3 lg:gap-0 ${
                  progressionSteps.length >= 6
                    ? 'lg:grid-cols-6'
                    : progressionSteps.length === 4
                    ? 'lg:grid-cols-4'
                    : 'lg:grid-cols-5'
                }`}
              >
                {progressionSteps.map((step, idx) => {
                  const isDone = step.state === 'completed';
                  const isCurrent = step.state === 'current';
                  const isFirst = idx === 0;
                  const isLast = idx === progressionSteps.length - 1;
                  return (
                    <li
                      key={step.key}
                      className={`relative flex items-start gap-3 p-2.5 rounded-lg border lg:border-0 lg:rounded-none lg:p-0 lg:flex-col lg:items-center lg:text-center lg:px-2 ${
                        isCurrent
                          ? 'bg-[#FAFAF8] border-[#0D1B3D]/35 lg:bg-transparent'
                          : isDone
                          ? 'bg-white border-[#ECEBE6] lg:bg-transparent'
                          : 'bg-[#FAFAF8]/50 border-transparent lg:bg-transparent'
                      }`}
                    >
                      {/* Ligne de connexion horizontale desktop */}
                      {!isFirst && (
                        <span
                          aria-hidden="true"
                          className={`hidden lg:block absolute top-3.5 left-0 right-1/2 h-[1.5px] ${
                            isDone || isCurrent ? 'bg-[#0D1B3D]' : 'bg-[#E5E4DF]'
                          }`}
                        />
                      )}
                      {!isLast && (
                        <span
                          aria-hidden="true"
                          className={`hidden lg:block absolute top-3.5 left-1/2 right-0 h-[1.5px] ${
                            isDone ? 'bg-[#0D1B3D]' : 'bg-[#E5E4DF]'
                          }`}
                        />
                      )}

                      <span
                        className={`relative z-10 w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[11px] font-semibold tabular-nums transition-colors ${
                          isDone
                            ? 'bg-[#0D1B3D] text-white'
                            : isCurrent
                            ? 'border-2 border-[#0D1B3D] bg-white text-[#0D1B3D] ring-4 ring-[#0D1B3D]/[0.08]'
                            : 'border border-[#D1D0C9] bg-white text-[#9CA3AF]'
                        }`}
                      >
                        {isDone ? (
                          <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                        ) : (
                          <span>{idx + 1}</span>
                        )}
                      </span>

                      <div className="min-w-0 flex-1 lg:flex-none lg:mt-2.5 space-y-0.5">
                        <p
                          className={`text-xs leading-snug ${
                            isDone || isCurrent
                              ? 'font-semibold text-[#0D1B3D]'
                              : 'font-normal text-[#6B7280]'
                          }`}
                        >
                          {step.label}
                        </p>
                        {step.at && (
                          <p className="text-[11px] text-[#6B7280] tabular-nums">
                            {formatShortDateFr(step.at)}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </section>

        {/* F. Bloc d'action suivant unique (jamais contradictoire) */}
        {ticket.canConfirmOrContest ? (
          <section
            aria-label="Validation de la résolution"
            className="bg-white border-2 border-[#0D1B3D] rounded-xl p-5 sm:p-6 space-y-4"
          >
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
                Action attendue de votre part
              </p>
              <h2 className="font-display text-base sm:text-lg font-semibold text-[#0D1B3D]">
                Votre problème a été déclaré résolu
              </h2>
              {ticket.resolutionSummary && (
                <div className="rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] p-3.5 text-sm text-[#374151] leading-relaxed whitespace-pre-line">
                  {ticket.resolutionSummary}
                </div>
              )}
              {ticket.autoCloseAt && (
                <p className="text-xs text-[#4B5563]">
                  Sans retour de votre part, ce dossier sera automatiquement clôturé le{' '}
                  <strong className="text-[#0D1B3D] font-semibold tabular-nums">
                    {formatDateFr(ticket.autoCloseAt)}
                  </strong>
                  .
                </p>
              )}
            </div>

            {!showContestForm ? (
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleConfirmResolution}
                  className="h-10 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50"
                >
                  Confirmer la résolution
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => setShowContestForm(true)}
                  className="h-10 px-4 rounded-lg bg-white hover:bg-[#F5F4F0] border border-[#D8D6CE] text-[#0D1B3D] text-xs font-semibold active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50"
                >
                  Le problème persiste — Contester
                </button>
              </div>
            ) : (
              <form onSubmit={handleContestResolution} className="space-y-3 pt-1">
                <label className="block text-xs font-medium text-[#0D1B3D]">
                  Précisez ce qui reste à régler pour rouvrir ce dossier :
                </label>
                <textarea
                  value={contestReason}
                  onChange={(e) => setContestReason(e.target.value)}
                  rows={3}
                  required
                  placeholder="Décrivez brièvement le dysfonctionnement constaté…"
                  className="w-full rounded-lg border border-[#D8D6CE] bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] focus:bg-white"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={actionBusy || !contestReason.trim()}
                    className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-50"
                  >
                    Rouvrir le dossier
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowContestForm(false)}
                    className="h-9 px-3 rounded-lg text-xs font-medium text-[#4B5563] hover:text-[#0D1B3D] cursor-pointer"
                  >
                    Annuler
                  </button>
                </div>
              </form>
            )}
          </section>
        ) : ticket.status === 'WAITING_CUSTOMER' ? (
          <section className="bg-white border border-[#0D1B3D]/40 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
                Information complémentaire demandée
              </p>
              <p className="text-sm font-medium text-[#0D1B3D]">
                {ticket.pendingInfoRequest?.content || ticket.nextStepHint}
              </p>
            </div>
            <button
              type="button"
              onClick={() => composerRef.current?.focus()}
              className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold shrink-0 active:scale-[0.98] transition-transform cursor-pointer"
            >
              Répondre ci-dessous
            </button>
          </section>
        ) : (
          <section className="bg-white border border-[#E5E4DF] rounded-xl px-5 py-3.5 flex items-start gap-3 text-sm text-[#374151]">
            <Clock className="w-4 h-4 text-[#0D1B3D] shrink-0 mt-0.5" />
            <p className="leading-snug">
              <span className="font-semibold text-[#0D1B3D]">Prochaine étape : </span>
              {ticket.nextStepHint}
            </p>
          </section>
        )}

        {/* Enquête de satisfaction client (CSAT 1..5) après clôture ou clic e-mail 1 clic */}
        {(ticket.status === 'CLOSED' || csatJustRatedFromEmail || ticket.satisfaction) && (
          <section
            id="satisfaction"
            aria-label="Évaluation de la satisfaction"
            className="bg-white border border-[#E5E4DF] rounded-xl p-5 sm:p-6 space-y-4"
          >
            {ticket.satisfaction && !csatJustRatedFromEmail ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
                    Votre avis sur la prise en charge
                  </p>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5" aria-label={`Note ${ticket.satisfaction.score} sur 5`}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <Star
                          key={n}
                          className={`w-4 h-4 ${
                            n <= (ticket.satisfaction?.score || 0)
                              ? 'fill-[#0D1B3D] text-[#0D1B3D]'
                              : 'text-[#D8D6CE]'
                          }`}
                        />
                      ))}
                    </div>
                    <span className="text-sm font-semibold text-[#0D1B3D] tabular-nums">
                      {ticket.satisfaction.score}/5
                    </span>
                    <span className="text-xs text-[#6B7280]">— Merci pour votre retour</span>
                  </div>
                  {ticket.satisfaction.tags && ticket.satisfaction.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {ticket.satisfaction.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-2 py-0.5 rounded-md bg-[#F5F4F0] border border-[#E5E4DF] text-[11px] font-medium text-[#0D1B3D]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {ticket.satisfaction.comment && (
                    <p className="text-xs text-[#4B5563] pt-1 leading-relaxed">
                      « {ticket.satisfaction.comment} »
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitSatisfaction} className="space-y-4">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">
                    Votre avis compte
                  </p>
                  <h2 className="font-display text-base font-semibold text-[#0D1B3D]">
                    {csatJustRatedFromEmail
                      ? `Note enregistrée (${csatScore}/5) — souhaitez-vous préciser votre retour ?`
                      : 'Comment évaluez-vous la prise en charge de votre dossier ?'}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Note de 1 à 5">
                  {[
                    { value: 1, label: 'Très insatisfait' },
                    { value: 2, label: 'Insatisfait' },
                    { value: 3, label: 'Correct' },
                    { value: 4, label: 'Satisfait' },
                    { value: 5, label: 'Très satisfait' },
                  ].map((opt) => {
                    const active = csatScore === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setCsatScore(opt.value)}
                        className={`h-10 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                            : 'bg-[#FAFAF8] text-[#0D1B3D] border-[#D8D6CE] hover:bg-[#F2F1EC]'
                        }`}
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${
                            active ? 'fill-white text-white' : 'text-[#6B7280]'
                          }`}
                        />
                        <span className="tabular-nums">{opt.value}</span>
                        <span className="hidden sm:inline font-medium opacity-90">· {opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                {csatScore > 0 && (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        'Rapidité',
                        'Clarté des échanges',
                        'Problème bien réglé',
                        'Accueil agence',
                        "Équipe à l'écoute",
                      ].map((tag) => {
                        const selected = csatTags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            onClick={() =>
                              setCsatTags((prev) =>
                                prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
                              )
                            }
                            className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                                : 'bg-white text-[#4B5563] border-[#E5E4DF] hover:border-[#0D1B3D]/40'
                            }`}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>

                    <textarea
                      rows={2}
                      value={csatComment}
                      onChange={(e) => setCsatComment(e.target.value)}
                      placeholder="Un commentaire facultatif pour aider notre équipe à s'améliorer…"
                      className="w-full rounded-lg border border-[#D8D6CE] bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-[#0D1B3D] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#0D1B3D] focus:bg-white"
                    />

                    <div className="flex items-center justify-end gap-2">
                      {csatJustRatedFromEmail && (
                        <button
                          type="button"
                          onClick={() => setCsatJustRatedFromEmail(false)}
                          className="h-9 px-3 rounded-lg text-xs font-medium text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
                        >
                          Terminer sans commentaire
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={csatBusy || csatScore < 1}
                        className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-45"
                      >
                        {csatBusy ? 'Enregistrement…' : 'Envoyer mon avis'}
                      </button>
                    </div>
                  </div>
                )}
              </form>
            )}
          </section>
        )}

        {/* Bandeau discret de capture e-mail si aucun e-mail client n'est encore renseigné */}
        {!ticket.hasCustomerEmail && ticket.status !== 'CLOSED' && (
          <form
            onSubmit={handleSavePortalEmail}
            className="bg-white border border-[#E5E4DF] rounded-xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 text-xs text-[#374151]">
              <Mail className="w-4 h-4 text-[#0D1B3D] shrink-0 mt-0.5" />
              <p className="leading-snug">
                <span className="font-semibold text-[#0D1B3D]">Recevoir les mises à jour et votre QR code par e-mail :</span>{' '}
                renseignez votre adresse pour être prévenu à chaque étape.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <input
                type="email"
                required
                value={portalEmailInput}
                onChange={(e) => setPortalEmailInput(e.target.value)}
                placeholder="votre@email.com"
                className="h-9 px-3 rounded-lg border border-[#D8D6CE] bg-[#FAFAF8] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:bg-white focus:outline-none w-52"
              />
              <button
                type="submit"
                disabled={portalEmailBusy || !portalEmailInput.trim()}
                className="h-9 px-3.5 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {portalEmailBusy ? 'Envoi…' : 'Activer'}
              </button>
            </div>
          </form>
        )}

        {/* Grille principale : colonne dossier & échanges (8 cols) + colonne agence & contact (4 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 space-y-6">
            {/* D. Détails du dossier & documents */}
            <section className="bg-white border border-[#E5E4DF] rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-[#0D1B3D]">
                  Détails du dossier
                </h2>
                {ticket.reopenCount > 0 && (
                  <span className="text-[11px] text-[#4B5563]">
                    Rouvert {ticket.reopenCount} fois
                  </span>
                )}
              </div>

              <p className="text-sm text-[#374151] leading-relaxed whitespace-pre-line">
                {ticket.description}
              </p>

              {ticket.resolutionSummary && !ticket.canConfirmOrContest && (
                <div className="rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] p-3.5 space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6B7280]">
                    Résumé de résolution
                  </p>
                  <p className="text-sm text-[#0D1B3D] whitespace-pre-line leading-relaxed">
                    {ticket.resolutionSummary}
                  </p>
                </div>
              )}

              {documents.length > 0 && (
                <div className="pt-3 border-t border-[#ECEBE6] space-y-2">
                  <p className="text-xs font-semibold text-[#0D1B3D]">
                    Documents du dossier ({documents.length})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {documents.map((doc) => (
                      <a
                        key={`${doc.id}-${doc.uploadedAt || ''}`}
                        href={doc.url || '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#FAFAF8] hover:bg-[#F2F1EC] border border-[#E5E4DF] text-xs text-[#0D1B3D] transition-colors"
                      >
                        <FileText className="w-3.5 h-3.5 text-[#4B5563] shrink-0" />
                        <span className="truncate max-w-[200px] font-medium">{doc.name}</span>
                        {doc.size > 0 && (
                          <span className="text-[11px] text-[#6B7280] tabular-nums">
                            {formatFileSize(doc.size)}
                          </span>
                        )}
                        <ExternalLink className="w-3 h-3 text-[#6B7280] shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* E. Espace de communication unifié (lié à la conversation d'origine lorsqu'elle existe) */}
            <section className="bg-white border border-[#E5E4DF] rounded-xl overflow-hidden">
              <div className="px-5 sm:px-6 py-4 border-b border-[#ECEBE6] flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[#0D1B3D]">
                    Échanges avec {companyName}
                  </h2>
                  <p className="text-xs text-[#6B7280] mt-0.5">
                    {ticket.hasLinkedConversation
                      ? 'Synchronisé avec votre conversation initiale. Vos réponses apparaissent directement chez votre conseiller.'
                      : 'Échangez directement avec l’équipe en charge de votre dossier.'}
                  </p>
                </div>
              </div>

              <div
                ref={messagesScrollRef}
                className="p-5 sm:p-6 space-y-3.5 max-h-[480px] overflow-y-auto scroll-smooth"
              >
                {unifiedMessages.length === 0 ? (
                  <p className="text-xs text-[#6B7280] py-4 text-center">
                    Aucun message échangé pour le moment. Vous pouvez écrire ci-dessous si vous souhaitez ajouter une précision.
                  </p>
                ) : (
                  unifiedMessages.map((msg) => {
                    const isCustomer = msg.senderType === 'CUSTOMER';
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}
                      >
                        <div className="flex items-center gap-2 text-[11px] text-[#6B7280] mb-1 px-1">
                          <span className="font-medium text-[#0D1B3D]">{msg.senderLabel}</span>
                          <span className="tabular-nums">{formatShortDateFr(msg.createdAt)}</span>
                        </div>
                        <div
                          className={`max-w-[88%] sm:max-w-[80%] rounded-xl px-4 py-3 text-sm leading-relaxed space-y-2 ${
                            isCustomer
                              ? 'bg-[#0D1B3D] text-white'
                              : 'bg-[#F5F4F0] text-[#0D1B3D] border border-[#E5E4DF]'
                          }`}
                        >
                          <p className="whitespace-pre-line">{msg.content}</p>
                          {msg.attachments && msg.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {msg.attachments.map((att) =>
                                att.url ? (
                                  <a
                                    key={att.id}
                                    href={att.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${
                                      isCustomer
                                        ? 'bg-white/15 text-white hover:bg-white/25'
                                        : 'bg-white text-[#0D1B3D] border border-[#E5E4DF] hover:bg-[#FAFAF8]'
                                    }`}
                                  >
                                    <FileText className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate max-w-[180px]">{att.name}</span>
                                    <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                                  </a>
                                ) : (
                                  <span
                                    key={att.id}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs ${
                                      isCustomer
                                        ? 'bg-white/15 text-white'
                                        : 'bg-white text-[#4B5563] border border-[#E5E4DF]'
                                    }`}
                                  >
                                    <FileText className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate max-w-[180px]">{att.name}</span>
                                  </span>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {ticket.canReply ? (
                <form
                  onSubmit={handleSendReply}
                  className="p-4 sm:p-5 bg-[#FAFAF8] border-t border-[#ECEBE6] space-y-3"
                >
                  <textarea
                    ref={composerRef}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    rows={3}
                    placeholder="Écrire un message ou ajouter une information complémentaire…"
                    className="w-full rounded-lg border border-[#D8D6CE] bg-white px-3.5 py-2.5 text-sm text-[#0D1B3D] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#0D1B3D]"
                  />

                  {pendingFiles.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {pendingFiles.map((f, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-[#E5E4DF] text-xs text-[#0D1B3D]"
                        >
                          <FileText className="w-3 h-3 text-[#4B5563]" />
                          <span className="truncate max-w-[160px]">{f.name}</span>
                          <button
                            type="button"
                            onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={`Retirer ${f.name}`}
                            className="text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept="image/*,.pdf"
                        onChange={handleFileChange}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="h-9 px-3 rounded-lg bg-white hover:bg-[#F2F1EC] border border-[#D8D6CE] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 active:scale-[0.98] transition-transform cursor-pointer"
                      >
                        <Paperclip className="w-3.5 h-3.5 text-[#4B5563]" />
                        <span>Joindre un document</span>
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={submittingReply || (!replyText.trim() && pendingFiles.length === 0)}
                      className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-xs font-semibold inline-flex items-center gap-1.5 active:scale-[0.98] transition-transform cursor-pointer disabled:opacity-45"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{submittingReply ? 'Envoi…' : 'Envoyer'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="px-5 py-3.5 bg-[#FAFAF8] border-t border-[#ECEBE6] text-xs text-[#6B7280]">
                  Ce dossier est clôturé. Si vous rencontrez un nouveau besoin, vous pouvez ouvrir une nouvelle demande depuis l&apos;espace de {companyName}.
                </div>
              )}
            </section>

            {/* G. Historique chronologique public du dossier */}
            {milestoneEvents.length > 0 && (
              <section className="bg-white border border-[#E5E4DF] rounded-xl p-5 sm:p-6 space-y-4">
                <h2 className="font-display text-sm font-semibold text-[#0D1B3D]">
                  Historique du dossier
                </h2>
                <ol className="space-y-3 border-l border-[#E5E4DF] pl-4">
                  {milestoneEvents.map((ev) => (
                    <li key={ev.id} className="relative space-y-0.5">
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full bg-[#0D1B3D] absolute -left-[20.5px] top-1.5"
                      />
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0D1B3D]">
                          {getEventLabel(ev.type, companyName)}
                        </span>
                        <span className="text-[11px] text-[#6B7280] tabular-nums">
                          {formatDateFr(ev.createdAt)}
                        </span>
                      </div>
                      <p className="text-xs text-[#4B5563] leading-relaxed">{ev.content}</p>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>

          {/* Colonne latérale : Agence & QR Code + Coordonnées réelles */}
          <aside className="lg:col-span-4 space-y-5">
            {isAgencyWorkflow ? (
              <section className="bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-[#0D1B3D]" />
                    <h2 className="font-display text-sm font-semibold text-[#0D1B3D]">
                      Intervention en agence
                    </h2>
                  </div>
                  <span className="text-[11px] font-medium text-[#4B5563]">
                    {ticket.handlingMode === 'HYBRID' ? 'Hybride' : 'En agence'}
                  </span>
                </div>

                {ticket.agencyArrivedAt && (
                  <div className="p-3 rounded-lg bg-[#0D1B3D] text-white text-xs space-y-0.5">
                    <p className="font-semibold">Arrivée enregistrée à l&apos;accueil</p>
                    <p className="text-white/80 tabular-nums">
                      Le {formatDateFr(ticket.agencyArrivedAt)}
                      {ticket.agencyEstablishment ? ` — ${ticket.agencyEstablishment.name}` : ''}
                    </p>
                  </div>
                )}

                {ticket.activeEstablishment && (
                  <div className="p-3.5 rounded-lg bg-[#FAFAF8] border border-[#ECEBE6] space-y-1.5 text-xs">
                    <p className="text-[10.5px] uppercase tracking-[0.05em] text-[#6B7280] font-semibold">
                      {ticket.selectedEstablishment ? 'Agence choisie' : 'Agence recommandée'}
                    </p>
                    <p className="font-semibold text-[#0D1B3D] text-sm">
                      {ticket.activeEstablishment.name}
                    </p>
                    <p className="text-[#4B5563] flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#6B7280]" />
                      <span>
                        {formatAddress(ticket.activeEstablishment.address, ticket.activeEstablishment.city)}
                      </span>
                    </p>
                    {ticket.activeEstablishment.openingHours && (
                      <p className="text-[#4B5563] flex items-start gap-1.5">
                        <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#6B7280]" />
                        <span>{ticket.activeEstablishment.openingHours}</span>
                      </p>
                    )}
                    {ticket.activeEstablishment.phone && (
                      <p className="text-[#4B5563] flex items-center gap-1.5 font-mono">
                        <Phone className="w-3.5 h-3.5 shrink-0 text-[#6B7280]" />
                        <span>{ticket.activeEstablishment.phone}</span>
                      </p>
                    )}
                    {ticket.activeEstablishment.practicalInfo && (
                      <p className="text-[#4B5563] pt-1 border-t border-[#E5E4DF] leading-relaxed">
                        {ticket.activeEstablishment.practicalInfo}
                      </p>
                    )}
                  </div>
                )}

                {ticket.allowCustomerAgencySelection &&
                  ticket.status !== 'CLOSED' &&
                  ticket.availableEstablishments.length > 0 && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="agency-selector"
                        className="block text-xs font-medium text-[#0D1B3D]"
                      >
                        Choisir une autre agence autorisée
                      </label>
                      <select
                        id="agency-selector"
                        disabled={selectingAgency}
                        value={ticket.activeEstablishment?.id || ''}
                        onChange={(e) => handleSelectAgency(e.target.value)}
                        className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#D8D6CE] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] focus:bg-white cursor-pointer"
                      >
                        <option value="">Sélectionner une agence…</option>
                        {ticket.availableEstablishments.map((est) => (
                          <option key={est.id} value={est.id}>
                            {est.name} — {est.city}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                {qrSvg && (
                  <div className="pt-4 border-t border-dashed border-[#D8D6CE]">
                    <div className="flex flex-col items-center gap-2.5 p-4 rounded-xl bg-[#FAFAF8] border border-[#ECEBE6]">
                      <div className="w-full flex items-center justify-between text-[11px] text-[#6B7280]">
                        <span className="font-medium text-[#0D1B3D]">Pass d&apos;accueil agence</span>
                        <span className="font-mono font-semibold text-[#0D1B3D] tabular-nums">
                          {ticket.reference}
                        </span>
                      </div>
                      <svg
                        viewBox={`-2 -2 ${qrSvg.size + 4} ${qrSvg.size + 4}`}
                        className="w-36 h-36 bg-white p-2 rounded-lg border border-[#E5E4DF]"
                        role="img"
                        aria-label={`QR code d'accueil pour la référence ${ticket.reference}`}
                      >
                        <path d={qrSvg.path} fill="#0D1B3D" />
                      </svg>
                      <p className="text-[11px] text-[#6B7280] text-center leading-snug">
                        Présentez ce QR code ou votre référence à l&apos;accueil pour reprendre votre dossier sans tout réexpliquer.
                      </p>
                    </div>
                  </div>
                )}
              </section>
            ) : (
              qrSvg && (
                <section className="bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <QrCode className="w-4 h-4 text-[#0D1B3D]" />
                      <h2 className="font-display text-sm font-semibold text-[#0D1B3D]">
                        Référence d&apos;accueil
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowRemoteQr((v) => !v)}
                      className="text-xs font-medium text-[#0D1B3D] underline underline-offset-4 cursor-pointer"
                    >
                      {showRemoteQr ? 'Masquer le QR' : 'Afficher le QR'}
                    </button>
                  </div>
                  <p className="text-xs text-[#4B5563] leading-relaxed">
                    Ce dossier est traité à distance. Si un passage en agence devient nécessaire, la même référence{' '}
                    <span className="font-mono font-semibold text-[#0D1B3D]">{ticket.reference}</span>{' '}
                    sera conservée.
                  </p>
                  {showRemoteQr && (
                    <div className="flex flex-col items-center gap-2 p-4 rounded-lg bg-[#FAFAF8] border border-[#ECEBE6]">
                      <svg
                        viewBox={`-2 -2 ${qrSvg.size + 4} ${qrSvg.size + 4}`}
                        className="w-32 h-32 bg-white p-1.5 rounded-lg border border-[#E5E4DF]"
                        role="img"
                        aria-label={`QR code de la référence ${ticket.reference}`}
                      >
                        <path d={qrSvg.path} fill="#0D1B3D" />
                      </svg>
                      <span className="font-mono text-xs font-semibold text-[#0D1B3D] tabular-nums">
                        {ticket.reference}
                      </span>
                    </div>
                  )}
                </section>
              )
            )}

            {/* H. Assistance & coordonnées réelles de l'entreprise */}
            {ticket.company && (hasContactDetails || ticket.company.slug) && (
              <section className="bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-3 text-xs">
                <h2 className="font-display text-sm font-semibold text-[#0D1B3D]">
                  Assistance {companyName}
                </h2>
                <div className="space-y-2 text-[#4B5563]">
                  {ticket.company.supportPhone && (
                    <a
                      href={`tel:${ticket.company.supportPhone}`}
                      className="flex items-center gap-2 hover:text-[#0D1B3D] font-mono"
                    >
                      <Phone className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                      <span>{ticket.company.supportPhone}</span>
                    </a>
                  )}
                  {ticket.company.supportEmail && (
                    <a
                      href={`mailto:${ticket.company.supportEmail}`}
                      className="flex items-center gap-2 hover:text-[#0D1B3D]"
                    >
                      <Mail className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                      <span className="truncate">{ticket.company.supportEmail}</span>
                    </a>
                  )}
                  {ticket.company.address && (
                    <p className="flex items-start gap-2">
                      <MapPin className="w-3.5 h-3.5 text-[#6B7280] shrink-0 mt-0.5" />
                      <span>
                        {formatAddress(ticket.company.address, ticket.company.city)}
                      </span>
                    </p>
                  )}
                  {ticket.company.openingHours && (
                    <p className="flex items-start gap-2">
                      <Clock className="w-3.5 h-3.5 text-[#6B7280] shrink-0 mt-0.5" />
                      <span>{ticket.company.openingHours}</span>
                    </p>
                  )}
                </div>
                {ticket.company.slug && (
                  <div className="pt-2 border-t border-[#ECEBE6]">
                    <Link
                      href={`/entreprises/${encodeURIComponent(ticket.company.slug)}`}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D1B3D] hover:underline underline-offset-4"
                    >
                      <span>Retour à la page service client</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                )}
              </section>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}

export default function PublicTicketTrackingPage() {
  return (
    <Suspense fallback={<TicketTrackingSkeleton />}>
      <TicketTrackingContent />
    </Suspense>
  );
}
