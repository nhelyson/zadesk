'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ExternalLink,
  FileSearch,
  FolderKanban,
  HelpCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { ConversationCopilotState, CopilotVisionSummary } from '@/types/workspace';

export interface ProposedTicketPayload {
  title: string;
  description: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  handlingMode: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
}

export interface ConversationCopilotPanelProps {
  copilotState: ConversationCopilotState | null;
  loading: boolean;
  analyzing: boolean;
  reformulating: boolean;
  error: string | null;
  isReadOnly: boolean;
  hasCustomerMessages: boolean;
  onRefreshAnalysis: (forceRefresh?: boolean) => void;
  onInsertIntoComposer: (text: string, meta: { insightId: string; edited: boolean }) => void;
  onReformulate: (insightId: string, tone: 'concise' | 'empathetic' | 'detailed') => Promise<string | null>;
  onProposalEdited: (insightId: string) => void;
  onCreateProposedTicket?: (payload: ProposedTicketPayload) => Promise<void>;
  onAttachMessageToTicket?: (payload: { ticketId: string; messageId: string; isPublic?: boolean }) => Promise<void>;
}

const DOC_TYPE_LABELS: Record<string, string> = {
  INVOICE: 'Facture',
  RECEIPT: 'Reçu',
  PAYMENT_PROOF: 'Preuve de paiement',
  DELIVERY_NOTE: 'Bon de livraison',
  COMMERCIAL_DOCUMENT: 'Document commercial',
  SCREENSHOT: "Capture d'écran",
  PRODUCT_PHOTO: 'Photo produit',
  UNIDENTIFIABLE: 'Document non identifiable',
};

const READABILITY_LABELS: Record<string, { label: string; className: string }> = {
  HIGH: { label: 'Lisible', className: 'text-emerald-700' },
  MEDIUM: { label: 'Partielle', className: 'text-slate-600' },
  LOW: { label: 'Faible', className: 'text-amber-700 font-semibold' },
  UNREADABLE: { label: 'Illisible', className: 'text-rose-700 font-semibold' },
};

const INTERVENTION_LABELS: Record<string, { label: string; dot: string; text: string }> = {
  OPTIONAL: { label: 'Validation standard', dot: 'bg-emerald-500', text: 'text-emerald-800' },
  RECOMMENDED: { label: 'Précision recommandée', dot: 'bg-amber-500', text: 'text-amber-800' },
  REQUIRED: { label: 'Intervention humaine requise', dot: 'bg-amber-600', text: 'text-amber-900 font-semibold' },
};

export const ConversationCopilotPanel: React.FC<ConversationCopilotPanelProps> = ({
  copilotState,
  loading,
  analyzing,
  reformulating,
  error,
  isReadOnly,
  hasCustomerMessages,
  onRefreshAnalysis,
  onInsertIntoComposer,
  onReformulate,
  onProposalEdited,
  onCreateProposedTicket,
  onAttachMessageToTicket,
}) => {
  const insight = copilotState?.latestInsight || null;
  const ticketProposal = copilotState?.ticketProposal || null;
  const [draftText, setDraftText] = useState('');
  const [hasLocalEdit, setHasLocalEdit] = useState(false);
  const [expandedSourceIdx, setExpandedSourceIdx] = useState<number | null>(null);
  const [editTrackedForId, setEditTrackedForId] = useState<string | null>(null);

  // Editable human-validated AI ticket proposal state
  const [proposalTitle, setProposalTitle] = useState('');
  const [proposalDesc, setProposalDesc] = useState('');
  const [proposalCategory, setProposalCategory] = useState('Support');
  const [proposalPriority, setProposalPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'>('MEDIUM');
  const [proposalHandlingMode, setProposalHandlingMode] = useState<'REMOTE' | 'IN_AGENCY' | 'HYBRID'>('REMOTE');
  const [creatingProposal, setCreatingProposal] = useState(false);
  const [proposalCreated, setProposalCreated] = useState(false);
  const [attachingMsg, setAttachingMsg] = useState(false);
  const [attachedMsgDone, setAttachedMsgDone] = useState(false);

  useEffect(() => {
    if (ticketProposal?.action === 'PROPOSE_NEW' && ticketProposal.draft) {
      setProposalTitle(ticketProposal.draft.title || '');
      setProposalDesc(ticketProposal.draft.description || '');
      setProposalCategory(ticketProposal.draft.category || 'Support');
      setProposalPriority((ticketProposal.draft.priority as any) || 'MEDIUM');
      setProposalHandlingMode((ticketProposal.draft.handlingMode as any) || 'REMOTE');
      setProposalCreated(false);
    }
  }, [ticketProposal?.action, ticketProposal?.draft?.title, ticketProposal?.draft?.description]);

  const handleValidateProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateProposedTicket || !proposalTitle.trim() || creatingProposal) return;
    setCreatingProposal(true);
    try {
      await onCreateProposedTicket({
        title: proposalTitle.trim(),
        description: proposalDesc.trim(),
        category: proposalCategory.trim() || 'Support',
        priority: proposalPriority,
        handlingMode: proposalHandlingMode,
      });
      setProposalCreated(true);
    } finally {
      setCreatingProposal(false);
    }
  };

  useEffect(() => {
    const nextText =
      insight?.proposal?.currentText || insight?.proposal?.clarificationQuestion || '';
    setDraftText(nextText);
    setHasLocalEdit(false);
    setExpandedSourceIdx(null);
    setEditTrackedForId(null);
  }, [insight?.insightId, insight?.proposal?.currentText, insight?.proposal?.clarificationQuestion]);

  const ragEnabled = Boolean(copilotState?.ragEnabled);
  const visionEnabled = Boolean(copilotState?.visionEnabled);
  const aiDisabled = copilotState !== null && !ragEnabled && !visionEnabled;

  // Consolidate Vision analyses from latestInsight or standalone conversation analyses
  const visionAttachments: CopilotVisionSummary[] =
    insight?.visionAttachments && insight.visionAttachments.length > 0
      ? insight.visionAttachments
      : (copilotState?.attachmentAnalyses || [])
          .filter((a) => a?.result?.analysis)
          .map((a) => {
            const analysis = a.result!.analysis;
            return {
              attachmentId: a.attachmentId || null,
              fileName: a.originalName || a.fileName || 'Pièce jointe',
              documentType: analysis.documentType || 'UNIDENTIFIABLE',
              summary: analysis.summary || '',
              readabilityOverall: analysis.readabilityOverall || 'MEDIUM',
              extractedFields: Array.isArray(analysis.extractedFields) ? analysis.extractedFields : [],
              uncertainties: Array.isArray(analysis.uncertainties) ? analysis.uncertainties : [],
              warnings: Array.isArray(analysis.warnings) ? analysis.warnings : [],
              requiresHuman: Boolean(analysis.requiresHuman),
              isPaymentDocument: Boolean(
                analysis.documentType === 'PAYMENT_PROOF' ||
                  analysis.documentType === 'RECEIPT' ||
                  analysis.paymentVerificationNote
              ),
              paymentVerificationNote: analysis.paymentVerificationNote || null,
              pagesProcessed: analysis.pagesProcessed ?? 1,
            };
          });

  if (loading && !copilotState) {
    return (
      <div className="p-5 flex items-center gap-2 text-xs text-slate-500">
        <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#0D1B3D]" />
        <span>Chargement du Copilote…</span>
      </div>
    );
  }

  if (aiDisabled) {
    return (
      <div className="divide-y divide-[#E5E4DF] text-xs">
        <section className="p-4 space-y-2">
          <div className="flex items-center gap-1.5 text-[#0D1B3D] font-semibold">
            <Sparkles className="w-3.5 h-3.5 text-slate-400" />
            <span>Copilote IA en veille</span>
          </div>
          <p className="text-[11.5px] text-slate-500 leading-relaxed">
            L&apos;assistant de réponse et la lecture de pièces jointes sont
            actuellement en veille sur cet environnement. La messagerie fonctionne normalement.
          </p>
        </section>
        <section className="px-4 py-3 text-[10.5px] text-slate-400">
          Mode préparé : <span className="font-medium text-slate-600">Copilote</span> (aucun envoi automatique).
        </section>
      </div>
    );
  }

  const handleDraftChange = (val: string) => {
    setDraftText(val);
    const original = insight?.proposal?.originalText || '';
    const isModified = val.trim() !== original.trim();
    setHasLocalEdit(isModified);
    if (isModified && insight?.insightId && editTrackedForId !== insight.insightId) {
      setEditTrackedForId(insight.insightId);
      onProposalEdited(insight.insightId);
    }
  };

  const handleReformulateClick = async (tone: 'concise' | 'empathetic' | 'detailed') => {
    if (!insight?.insightId || reformulating || isReadOnly) return;
    const next = await onReformulate(insight.insightId, tone);
    if (next) {
      setDraftText(next);
      setHasLocalEdit(true);
    }
  };

  const interventionMeta =
    INTERVENTION_LABELS[insight?.demandSummary?.humanInterventionLevel || 'REQUIRED'] ||
    INTERVENTION_LABELS.REQUIRED;

  const decisionStatus = insight?.decision?.status;

  return (
    <div className="divide-y divide-[#E5E4DF] text-xs">
      {/* Barre de statut sobre + action d'analyse */}
      <section className="px-4 py-3 flex items-center justify-between gap-2 bg-[#FAFAF8]">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-[#0D1B3D] truncate">
            {(copilotState?.autonomyMode || insight?.autonomy?.autonomyMode) ===
            'CONTROLLED_AUTOMATION'
              ? 'Automatisation contrôlée'
              : 'Mode Copilote'}
          </p>
          <p className="text-[10.5px] text-slate-500 truncate">
            {(copilotState?.autonomyMode || insight?.autonomy?.autonomyMode) ===
            'CONTROLLED_AUTOMATION'
              ? insight?.proposal?.autoSent
                ? "Réponse envoyée automatiquement par l'assistant"
                : 'Envoi auto encadré · reprise humaine immédiate'
              : 'Validation humaine obligatoire · aucun envoi auto'}
          </p>
        </div>
        {!isReadOnly && hasCustomerMessages && (
          <button
            type="button"
            disabled={analyzing}
            onClick={() => onRefreshAnalysis(Boolean(insight))}
            title="Actualiser l'analyse Copilote"
            className="h-7 px-2.5 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F3F2EE] text-[11px] font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${analyzing ? 'animate-spin' : ''}`} />
            <span>{insight ? 'Actualiser' : 'Analyser'}</span>
          </button>
        )}
      </section>

      {error && (
        <section className="px-4 py-2.5 bg-rose-50/70 text-rose-800 text-[11.5px] flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
          <span>{error}</span>
        </section>
      )}

      {!insight ? (
        <section className="p-4 space-y-2.5">
          <p className="text-[11.5px] text-slate-500 leading-relaxed">
            {hasCustomerMessages
              ? "Aucune analyse Copilote enregistrée pour le dernier message client."
              : "En attente d'un message client pour préparer une analyse."}
          </p>
          {!isReadOnly && hasCustomerMessages && (
            <button
              type="button"
              disabled={analyzing}
              onClick={() => onRefreshAnalysis(false)}
              className="w-full h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {analyzing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>Analyser la demande client</span>
            </button>
          )}
        </section>
      ) : (
        <>
          {/* A. Analyse de la demande */}
          <section className="p-4 space-y-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
              Analyse de la demande
            </span>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Intention</span>
                <span className="font-semibold text-[#0D1B3D] text-right truncate">
                  {insight.demandSummary.intentLabel}
                </span>
              </div>
              {insight.demandSummary.topic &&
                insight.demandSummary.topic !== insight.demandSummary.intentLabel && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Sujet</span>
                    <span className="text-slate-700 text-right truncate">
                      {insight.demandSummary.topic}
                    </span>
                  </div>
                )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Intervention</span>
                <span className={`inline-flex items-center gap-1.5 text-[11px] ${interventionMeta.text}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${interventionMeta.dot}`} />
                  <span>{interventionMeta.label}</span>
                </span>
              </div>
            </div>

            {insight.demandSummary.keyPoints.length > 0 && (
              <ul className="space-y-1 pt-1 text-[11.5px] text-slate-700">
                {insight.demandSummary.keyPoints.map((pt, i) => (
                  <li key={i} className="leading-snug flex items-start gap-1.5">
                    <span className="text-slate-400 select-none">•</span>
                    <span>{pt}</span>
                  </li>
                ))}
              </ul>
            )}

            {insight.demandSummary.missingInfo.length > 0 && (
              <div className="pt-1 text-[11px] text-amber-800 bg-[#FDF8EC] border border-[#F2E2B8] rounded-lg px-2.5 py-2 space-y-0.5">
                <p className="font-semibold text-amber-900">Éléments manquants ou à préciser</p>
                {insight.demandSummary.missingInfo.map((info, i) => (
                  <p key={i} className="leading-snug">
                    • {info}
                  </p>
                ))}
              </div>
            )}
          </section>

          {/* D. Décision / Gestion des incertitudes (HUMAN_HANDOFF / NEEDS_CLARIFICATION / UNAVAILABLE) */}
          {decisionStatus === 'HUMAN_HANDOFF' && (
            <section
              className={`px-4 py-3 space-y-1 ${
                insight.proposal.kind === 'GENERAL_DRAFT'
                  ? 'bg-[#FAFAF8]'
                  : 'bg-[#FDF8EC]/70'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div
                  className={`flex items-center gap-1.5 font-semibold ${
                    insight.proposal.kind === 'GENERAL_DRAFT'
                      ? 'text-[#0D1B3D]'
                      : 'text-amber-900'
                  }`}
                >
                  <UserCheck
                    className={`w-3.5 h-3.5 shrink-0 ${
                      insight.proposal.kind === 'GENERAL_DRAFT'
                        ? 'text-slate-500'
                        : 'text-amber-700'
                    }`}
                  />
                  <span>
                    {insight.proposal.kind === 'GENERAL_DRAFT'
                      ? 'Hors documents internes'
                      : 'Relais humain requis'}
                  </span>
                </div>
                {insight.decision.escalation?.targetRole &&
                  insight.proposal.kind !== 'GENERAL_DRAFT' && (
                    <span className="text-[10px] font-semibold text-amber-900">
                      Niveau :{' '}
                      {insight.decision.escalation.targetRole === 'ADMIN'
                        ? 'Administrateur'
                        : insight.decision.escalation.targetRole === 'MANAGER'
                          ? 'Responsable'
                          : 'Agent'}
                    </span>
                  )}
              </div>
              <p
                className={`text-[11px] leading-relaxed ${
                  insight.proposal.kind === 'GENERAL_DRAFT'
                    ? 'text-slate-500'
                    : 'text-amber-950/90'
                }`}
              >
                {insight.decision.reason}
              </p>
            </section>
          )}

          {decisionStatus === 'UNAVAILABLE' && (
            <section className="p-4 bg-[#FAFAF8] space-y-1.5">
              <div className="flex items-center gap-1.5 text-slate-700 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>Assistance IA momentanément indisponible</span>
              </div>
              <p className="text-[11.5px] text-slate-500 leading-relaxed">
                {insight.decision.reason || 'La messagerie reste pleinement opérationnelle.'}
              </p>
            </section>
          )}

          {decisionStatus === 'NEEDS_CLARIFICATION' && (
            <section className="p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-[#0D1B3D] font-semibold">
                <HelpCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>Clarification conseillée</span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                {insight.decision.reason}
              </p>
              {draftText && (
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={draftText}
                    disabled={isReadOnly}
                    onChange={(e) => handleDraftChange(e.target.value)}
                    aria-label="Question de clarification proposée"
                    className="w-full p-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] leading-relaxed focus:outline-none focus:border-[#0D1B3D] disabled:opacity-70"
                  />
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={() =>
                        onInsertIntoComposer(draftText, {
                          insightId: insight.insightId,
                          edited: hasLocalEdit,
                        })
                      }
                      className="w-full h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ClipboardCopy className="w-3.5 h-3.5" />
                      <span>Insérer la question dans la rédaction</span>
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

          {/* B. Proposition de réponse — affichée pour ANSWERED ET pour les brouillons sûrs de prise en charge / accusé de réception */}
          {(decisionStatus === 'ANSWERED' ||
            (decisionStatus === 'HUMAN_HANDOFF' &&
              (insight.proposal.kind === 'GENERAL_DRAFT' ||
                insight.proposal.kind === 'HOLDING_DRAFT'))) &&
            insight.proposal.available && (
            <section className="p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                  {insight.proposal.kind === 'HOLDING_DRAFT'
                    ? 'Accusé de réception conseillé'
                    : insight.proposal.kind === 'GENERAL_DRAFT'
                      ? 'Suggestion de prise en charge'
                      : insight.sources?.length > 0
                        ? 'Réponse basée sur vos documents'
                        : 'Proposition de réponse'}
                </span>
                <span className="text-[10.5px] text-slate-500">
                  {insight.proposal.sentMessageId
                    ? 'Réponse envoyée'
                    : insight.proposal.usedByAgent
                      ? 'Insérée'
                      : hasLocalEdit
                        ? 'Modifiée'
                        : 'Brouillon'}
                </span>
              </div>

              <textarea
                rows={4}
                value={draftText}
                disabled={isReadOnly}
                onChange={(e) => handleDraftChange(e.target.value)}
                aria-label="Proposition de réponse Copilote"
                className="w-full p-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] leading-relaxed focus:outline-none focus:border-[#0D1B3D] disabled:opacity-70"
              />

              {!isReadOnly && (
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={!draftText.trim()}
                    onClick={() =>
                      onInsertIntoComposer(draftText, {
                        insightId: insight.insightId,
                        edited: hasLocalEdit,
                      })
                    }
                    className="w-full h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <ClipboardCopy className="w-3.5 h-3.5" />
                    <span>Insérer dans la rédaction</span>
                  </button>

                  {ragEnabled && insight.proposal.kind !== 'HOLDING_DRAFT' && (
                    <div className="flex items-center gap-1">
                      <span className="text-[10.5px] text-slate-400 mr-1 shrink-0">Reformuler :</span>
                      {(['concise', 'empathetic', 'detailed'] as const).map((tone) => (
                        <button
                          key={tone}
                          type="button"
                          disabled={reformulating}
                          onClick={() => handleReformulateClick(tone)}
                          className="flex-1 h-7 rounded-md border border-[#E5E4DF] bg-white hover:bg-[#FAFAF8] text-[10.5px] font-medium text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          {tone === 'concise'
                            ? 'Concis'
                            : tone === 'empathetic'
                              ? 'Empathique'
                              : 'Détaillé'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <p className="text-[10.5px] text-slate-400">
                {insight.proposal.kind === 'HOLDING_DRAFT'
                  ? 'Message d’attente neutre — vérifiez le dossier avant toute confirmation.'
                  : insight.proposal.kind === 'GENERAL_DRAFT'
                    ? 'Brouillon de diagnostic sans document interne — vérifiez avant envoi.'
                    : 'Vérifiez la proposition avant envoi manuel au client.'}
              </p>
            </section>
          )}

          {/* C. Sources documentaires utilisées */}
          {Array.isArray(insight.sources) && insight.sources.length > 0 && (
            <section className="p-4 space-y-2">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <BookOpen className="w-3 h-3" />
                <span>Sources utilisées ({insight.sources.length})</span>
              </span>

              <div className="space-y-1.5">
                {insight.sources.map((src, idx) => {
                  const isOpen = expandedSourceIdx === idx;
                  const locParts = [
                    src.version ? `v${src.version}` : null,
                    src.pageNumber ? `p. ${src.pageNumber}` : null,
                    src.section && src.section !== src.title ? src.section : null,
                  ].filter(Boolean);

                  return (
                    <div
                      key={`${src.sourceId}-${idx}`}
                      className="rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedSourceIdx(isOpen ? null : idx)}
                        className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#F3F2EE] cursor-pointer"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-[#0D1B3D] text-[11px] truncate">
                            {src.title}
                          </p>
                          {locParts.length > 0 && (
                            <p className="text-[10px] text-slate-500 truncate">
                              {locParts.join(' · ')}
                            </p>
                          )}
                        </div>
                        {isOpen ? (
                          <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                      </button>
                      {isOpen && src.excerpt && (
                        <div className="px-2.5 pb-2.5 pt-1 border-t border-[#E5E4DF] text-[11px] text-slate-600 leading-relaxed">
                          {src.excerpt}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {/* E. Analyse Vision / OCR des pièces jointes */}
      {visionAttachments.length > 0 && (
        <section className="p-4 space-y-3">
          <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <FileSearch className="w-3 h-3" />
            <span>Pièces jointes analysées ({visionAttachments.length})</span>
          </span>

          <div className="space-y-3">
            {visionAttachments.map((va, idx) => {
              const readMeta =
                READABILITY_LABELS[va.readabilityOverall] || READABILITY_LABELS.MEDIUM;

              return (
                <div
                  key={`${va.attachmentId || va.fileName}-${idx}`}
                  className="rounded-lg border border-[#E5E4DF] bg-[#FAFAF8] p-2.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0D1B3D] text-[11px] truncate">
                        {DOC_TYPE_LABELS[va.documentType] || va.documentType}
                      </p>
                      <p className="text-[10px] text-slate-500 truncate">{va.fileName}</p>
                    </div>
                    <span className={`text-[10px] shrink-0 ${readMeta.className}`}>
                      {readMeta.label}
                    </span>
                  </div>

                  {va.summary && (
                    <p className="text-[11px] text-slate-700 leading-snug">{va.summary}</p>
                  )}

                  {va.isPaymentDocument && (
                    <div className="rounded-md bg-[#FDF8EC] border border-[#F2E2B8] px-2 py-1.5 text-[10.5px] text-amber-950 flex items-start gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        {va.paymentVerificationNote ||
                          'Élément détecté visuellement uniquement : ne constitue pas une preuve de paiement vérifiée.'}
                      </span>
                    </div>
                  )}

                  {va.extractedFields.length > 0 && (
                    <div className="divide-y divide-[#E5E4DF]/80 border-t border-[#E5E4DF] pt-1">
                      {va.extractedFields.map((field, fIdx) => (
                        <div
                          key={`${field.key}-${fIdx}`}
                          className="py-1 flex items-start justify-between gap-2 text-[11px]"
                        >
                          <span className="text-slate-500">{field.label}</span>
                          <div className="text-right min-w-0">
                            <span className="font-medium text-[#0D1B3D] break-words">
                              {field.value !== null && field.value !== undefined && field.value !== ''
                                ? String(field.value)
                                : 'Non visible'}
                            </span>
                            {(field.readability === 'LOW' ||
                              field.readability === 'UNREADABLE' ||
                              field.uncertainty) && (
                              <p className="text-[10px] text-amber-700">
                                {field.uncertainty || 'Lisibilité incertaine'}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {va.uncertainties.length > 0 && (
                    <div className="pt-1 text-[10.5px] text-amber-800 space-y-0.5">
                      {va.uncertainties.map((u, uIdx) => (
                        <p key={uIdx}>• {u}</p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {/* F. Détection & proposition de ticket (validation humaine obligatoire) */}
      {ticketProposal && ticketProposal.action !== 'NONE' && (
        <section className="p-4 space-y-2.5 bg-[#FAFAF8]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <FolderKanban className="w-3.5 h-3.5 text-[#0D1B3D]" />
              <span>
                {ticketProposal.action === 'REUSE_EXISTING'
                  ? 'Dossier existant détecté'
                  : 'Proposition de ticket IA'}
              </span>
            </span>
            <span className="text-[10px] font-medium text-slate-500">
              Validation humaine
            </span>
          </div>

          <p className="text-[11px] text-slate-600 leading-relaxed">{ticketProposal.reason}</p>

          {ticketProposal.action === 'REUSE_EXISTING' && ticketProposal.existingTicket && (
            <div className="rounded-lg bg-white border border-[#E5E4DF] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold text-[#0D1B3D]">
                  {ticketProposal.existingTicket.reference}
                </span>
                <span className="text-[10.5px] text-slate-500">
                  {ticketProposal.existingTicket.status}
                </span>
              </div>
              <p className="text-xs font-medium text-[#0D1B3D] leading-snug">
                {ticketProposal.existingTicket.title}
              </p>
              {ticketProposal.suggestedAttachment && (
                <div className="rounded-md bg-[#FAFAF8] border border-[#ECEBE6] p-2 space-y-1.5">
                  <p className="text-[10.5px] text-slate-600 line-clamp-2">
                    « {ticketProposal.suggestedAttachment.messageContent} »
                  </p>
                  {ticketProposal.suggestedAttachment.alreadyAttached || attachedMsgDone ? (
                    <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#0D1B3D]">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Information déjà rattachée au dossier</span>
                    </span>
                  ) : (
                    !isReadOnly &&
                    onAttachMessageToTicket && (
                      <button
                        type="button"
                        disabled={attachingMsg}
                        onClick={async () => {
                          if (!ticketProposal.suggestedAttachment) return;
                          setAttachingMsg(true);
                          try {
                            await onAttachMessageToTicket({
                              ticketId: ticketProposal.suggestedAttachment.ticketId,
                              messageId: ticketProposal.suggestedAttachment.messageId,
                              isPublic: true,
                            });
                            setAttachedMsgDone(true);
                          } finally {
                            setAttachingMsg(false);
                          }
                        }}
                        className="w-full h-7 rounded-md bg-white hover:bg-[#F5F4F0] border border-[#D8D6CE] text-[#0D1B3D] text-[10.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>
                          {attachingMsg
                            ? 'Rattachement…'
                            : 'Valider et rattacher au dossier'}
                        </span>
                      </button>
                    )
                  )}
                </div>
              )}
              <Link
                href={`/app/tickets?ticketId=${encodeURIComponent(ticketProposal.existingTicket.id)}`}
                className="w-full h-7 rounded-md bg-[#0D1B3D] hover:bg-[#152C61] text-white text-[11px] font-medium inline-flex items-center justify-center gap-1.5"
              >
                <span>Poursuivre sur ce dossier</span>
                <ExternalLink className="w-3 h-3" />
              </Link>
            </div>
          )}

          {ticketProposal.action === 'PROPOSE_NEW' && ticketProposal.draft && (
            <div className="space-y-2.5">
              {ticketProposal.draft.collectedInfo && ticketProposal.draft.collectedInfo.length > 0 && (
                <div className="rounded-lg bg-white border border-[#E5E4DF] p-2.5 space-y-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Éléments déjà fournis
                  </p>
                  <ul className="space-y-0.5 text-[11px] text-[#0D1B3D]">
                    {ticketProposal.draft.collectedInfo.map((item, idx) => (
                      <li key={idx} className="leading-snug">
                        • {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {ticketProposal.draft.missingInfo && ticketProposal.draft.missingInfo.length > 0 && (
                <div className="rounded-lg bg-[#FDF8EC] border border-[#F2E2B8] p-2.5 space-y-1.5 text-[11px] text-amber-900">
                  <p className="font-semibold">Informations utiles manquantes</p>
                  <ul className="space-y-0.5 text-[10.5px]">
                    {ticketProposal.draft.missingInfo.map((m, idx) => (
                      <li key={idx}>• {m}</li>
                    ))}
                  </ul>
                  {!isReadOnly && ticketProposal.draft.suggestedClarificationQuestion && (
                    <button
                      type="button"
                      onClick={() =>
                        onInsertIntoComposer(ticketProposal.draft!.suggestedClarificationQuestion!, {
                          insightId: insight?.insightId || 'ticket-proposal',
                          edited: false,
                        })
                      }
                      className="w-full h-7 rounded-md bg-white border border-[#E5D3A3] hover:bg-[#FAF1D7] text-[#0D1B3D] text-[10.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ClipboardCopy className="w-3 h-3" />
                      <span>Demander ces précisions au client</span>
                    </button>
                  )}
                </div>
              )}

              {proposalCreated ? (
                <div className="rounded-lg bg-white border border-[#E5E4DF] p-3 flex items-center gap-2 text-[#0D1B3D] text-[11.5px] font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-[#0D1B3D]" />
                  <span>Ticket créé et rattaché à la conversation.</span>
                </div>
              ) : (
                !isReadOnly &&
                onCreateProposedTicket && (
                  <form
                    onSubmit={handleValidateProposal}
                    className="rounded-lg bg-white border border-[#E5E4DF] p-3 space-y-2"
                  >
                    <div>
                      <label className="block text-[10.5px] font-medium text-slate-600 mb-0.5">
                        Objet du dossier
                      </label>
                      <input
                        type="text"
                        required
                        value={proposalTitle}
                        onChange={(e) => setProposalTitle(e.target.value)}
                        className="w-full h-8 px-2.5 rounded-md bg-[#FAFAF8] border border-[#E5E4DF] text-[11.5px] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-medium text-slate-600 mb-0.5">
                        Description préremplie
                      </label>
                      <textarea
                        rows={3}
                        value={proposalDesc}
                        onChange={(e) => setProposalDesc(e.target.value)}
                        className="w-full p-2 rounded-md bg-[#FAFAF8] border border-[#E5E4DF] text-[11px] text-[#0D1B3D] focus:bg-white focus:border-[#0D1B3D] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                          Catégorie
                        </label>
                        <input
                          type="text"
                          value={proposalCategory}
                          onChange={(e) => setProposalCategory(e.target.value)}
                          className="w-full h-7 px-2 rounded-md bg-[#FAFAF8] border border-[#E5E4DF] text-[11px] text-[#0D1B3D]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                          Priorité
                        </label>
                        <select
                          value={proposalPriority}
                          onChange={(e) => setProposalPriority(e.target.value as any)}
                          className="w-full h-7 px-2 rounded-md bg-[#FAFAF8] border border-[#E5E4DF] text-[11px] text-[#0D1B3D]"
                        >
                          <option value="LOW">Basse</option>
                          <option value="MEDIUM">Moyenne</option>
                          <option value="HIGH">Élevée</option>
                          <option value="URGENT">Urgente</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                        Parcours de traitement
                      </label>
                      <select
                        value={proposalHandlingMode}
                        onChange={(e) => setProposalHandlingMode(e.target.value as any)}
                        className="w-full h-7 px-2 rounded-md bg-[#FAFAF8] border border-[#E5E4DF] text-[11px] text-[#0D1B3D]"
                      >
                        <option value="REMOTE">À distance</option>
                        <option value="IN_AGENCY">En agence</option>
                        <option value="HYBRID">Hybride (distance + agence)</option>
                      </select>
                    </div>
                    <button
                      type="submit"
                      disabled={creatingProposal || !proposalTitle.trim()}
                      className="w-full h-8 rounded-md bg-[#0D1B3D] hover:bg-[#152C61] text-white text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <FolderKanban className="w-3.5 h-3.5" />
                      <span>{creatingProposal ? 'Création…' : 'Valider et créer le ticket'}</span>
                    </button>
                  </form>
                )
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
