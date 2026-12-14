'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sliders,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi } from '@/lib/api';

type CategoryPolicy = 'SUGGEST' | 'CLARIFY' | 'HUMAN_HANDOFF';
type EscalationRole = 'AGENT' | 'MANAGER' | 'ADMIN';
type BrandTone = 'warm' | 'professional_concise' | 'technical' | 'formal';
type ResponseLength = 'concise' | 'balanced' | 'detailed';
type AutonomyMode = 'COPILOT' | 'CONTROLLED_AUTOMATION' | 'ADVANCED_AUTONOMY';

interface EscalationRule {
  enabled: boolean;
  targetRole: EscalationRole;
}

interface AutomationGuards {
  agentSuspended: boolean;
  autoSendDiagnosticOnMissingDocs: boolean;
  autoSendClarifications: boolean;
  maxClarificationTurns: number;
  maxConsecutiveAutoReplies: number;
}

interface AiAutomationConfigData {
  autonomyMode: AutonomyMode;
  confidenceThreshold: number;
  categoryRules: Record<string, CategoryPolicy>;
  escalationRules: Record<string, EscalationRule>;
  brandStyle: {
    tone: BrandTone;
    responseLength: ResponseLength;
    customInstruction: string;
  };
  automationGuards: AutomationGuards;
}

interface AiAutomationView {
  config: AiAutomationConfigData;
  runtime: {
    ragEnabled: boolean;
    visionEnabled: boolean;
    autoSendEnabled: boolean;
    agentSuspended?: boolean;
    activeAutonomyMode: AutonomyMode;
  };
  categoriesCatalog: Array<{ key: string; label: string; description: string }>;
}

const ESCALATION_CATALOG: Array<{
  key: string;
  label: string;
  description: string;
  lockedEnabled?: boolean;
}> = [
  {
    key: 'paymentProof',
    label: 'Preuve de paiement',
    description: 'Reçu ou capture de transfert bancaire / Mobile Money (toujours vérifié par un humain).',
    lockedEnabled: true,
  },
  {
    key: 'financialDispute',
    label: 'Litige financier',
    description: 'Contestation de montant, double prélèvement ou erreur de facturation.',
  },
  {
    key: 'refundRequest',
    label: 'Remboursement',
    description: "Demande d'avoir ou de remboursement après commande.",
  },
  {
    key: 'sensitiveComplaint',
    label: 'Réclamation sensible',
    description: 'Insatisfaction forte, plainte officielle ou incident critique.',
  },
  {
    key: 'contradictorySources',
    label: 'Informations contradictoires',
    description: 'Deux documents internes donnent des délais ou règles opposés.',
  },
  {
    key: 'missingSources',
    label: 'Absence de source pertinente',
    description: "Aucune information fiable trouvée dans la base de connaissances de l'entreprise.",
  },
  {
    key: 'humanDecisionRequired',
    label: 'Demande nécessitant une décision humaine',
    description: 'Exception commerciale, geste commercial ou catégorie configurée en relais humain.',
  },
];

const BRAND_TONE_OPTIONS: Array<{ value: BrandTone; label: string; description: string }> = [
  {
    value: 'warm',
    label: 'Chaleureux',
    description: 'Ton accueillant et empathique, tout en restant factuel.',
  },
  {
    value: 'professional_concise',
    label: 'Professionnel et concis',
    description: 'Direct, clair et structuré en quelques phrases.',
  },
  {
    value: 'technical',
    label: 'Technique',
    description: 'Précis, méthodique et orienté détails produit/SAV.',
  },
  {
    value: 'formal',
    label: 'Protocolaire',
    description: 'Vouvoiement strict et formulation institutionnelle.',
  },
];

export default function AiConfigPage() {
  const { currentWorkspace, userRole } = useWorkspace();
  const workspaceId = currentWorkspace?.id;
  const canEdit = ['OWNER', 'ADMIN', 'MANAGER'].includes(userRole);
  const canToggleAutoMode = ['OWNER', 'ADMIN'].includes(userRole);

  const [view, setView] = useState<AiAutomationView | null>(null);
  const [draft, setDraft] = useState<AiAutomationConfigData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmAutoModalOpen, setConfirmAutoModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadConfig = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    setFeedback(null);
    try {
      const data = await workspaceApi.getAiConfig(workspaceId);
      if (data?.config) {
        setView(data);
        const normalizedDraft: AiAutomationConfigData = {
          ...structuredClone(data.config),
          brandStyle: {
            tone: data.config.brandStyle?.tone || 'professional_concise',
            responseLength: data.config.brandStyle?.responseLength || 'concise',
            customInstruction: data.config.brandStyle?.customInstruction || '',
          },
          automationGuards: {
            agentSuspended: data.config.automationGuards?.agentSuspended ?? false,
            autoSendDiagnosticOnMissingDocs:
              data.config.automationGuards?.autoSendDiagnosticOnMissingDocs ?? true,
            autoSendClarifications:
              data.config.automationGuards?.autoSendClarifications ?? true,
            maxClarificationTurns:
              data.config.automationGuards?.maxClarificationTurns ?? 2,
            maxConsecutiveAutoReplies:
              data.config.automationGuards?.maxConsecutiveAutoReplies ?? 6,
          },
        };
        setDraft(normalizedDraft);
        setDirty(false);
      }
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Impossible de charger la configuration IA.',
      });
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const updateDraft = (updater: (prev: AiAutomationConfigData) => AiAutomationConfigData) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      setDirty(true);
      return next;
    });
  };

  const executeSave = async () => {
    if (!workspaceId || !draft || !canEdit || saving) return;
    setSaving(true);
    setFeedback(null);
    setConfirmAutoModalOpen(false);
    try {
      const updated = await workspaceApi.updateAiConfig(workspaceId, {
        autonomyMode: draft.autonomyMode,
        confidenceThreshold: draft.confidenceThreshold,
        categoryRules: draft.categoryRules,
        escalationRules: draft.escalationRules,
        brandStyle: draft.brandStyle,
        automationGuards: draft.automationGuards,
      });
      if (updated?.config) {
        setView(updated);
        setDraft({
          ...structuredClone(updated.config),
          brandStyle: {
            tone: updated.config.brandStyle?.tone || 'professional_concise',
            responseLength: updated.config.brandStyle?.responseLength || 'concise',
            customInstruction: updated.config.brandStyle?.customInstruction || '',
          },
          automationGuards: {
            agentSuspended: updated.config.automationGuards?.agentSuspended ?? false,
            autoSendDiagnosticOnMissingDocs:
              updated.config.automationGuards?.autoSendDiagnosticOnMissingDocs ?? true,
            autoSendClarifications:
              updated.config.automationGuards?.autoSendClarifications ?? true,
            maxClarificationTurns:
              updated.config.automationGuards?.maxClarificationTurns ?? 2,
            maxConsecutiveAutoReplies:
              updated.config.automationGuards?.maxConsecutiveAutoReplies ?? 6,
          },
        });
      }
      setDirty(false);
      setFeedback({
        type: 'success',
        text:
          draft.autonomyMode === 'CONTROLLED_AUTOMATION'
            ? draft.automationGuards?.agentSuspended
              ? "Configuration enregistrée : l'agent autonome est temporairement suspendu."
              : "Configuration enregistrée : l'agent IA autonome (contrôlé) est actif avec tous ses garde-fous."
            : 'Configuration enregistrée et active pour le mode Copilote.',
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Impossible d'enregistrer les paramètres.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!workspaceId || !draft || !canEdit || saving) return;
    const isActivatingAutonomousFirstTime =
      view?.config?.autonomyMode !== 'CONTROLLED_AUTOMATION' &&
      draft.autonomyMode === 'CONTROLLED_AUTOMATION';
    if (isActivatingAutonomousFirstTime) {
      setConfirmAutoModalOpen(true);
      return;
    }
    await executeSave();
  };

  const handleReset = () => {
    if (!view?.config) return;
    setDraft(structuredClone(view.config));
    setDirty(false);
    setFeedback(null);
  };

  if (loading && !draft) {
    return (
      <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
        <RefreshCw className="w-4 h-4 animate-spin text-[#0D1B3D]" />
        <span>Chargement de la configuration IA…</span>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-5xl">
      {/* En-tête sobre & barre d'enregistrement */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-[#0D1B3D]">
            Configuration de l&apos;assistance IA · {currentWorkspace?.name}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {draft?.autonomyMode === 'CONTROLLED_AUTOMATION'
              ? "L'assistant répond automatiquement aux demandes couvertes et transfère les cas complexes à un conseiller libre avec un résumé complet."
              : "Définissez les règles de comportement de l'assistant dans vos conversations. En mode Copilote, chaque réponse reste validée par un humain."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!canEdit ? (
            <span className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-slate-600">
              <Lock className="w-3.5 h-3.5 text-slate-400" />
              <span>Lecture seule (rôle Agent)</span>
            </span>
          ) : (
            <>
              {dirty && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="h-8 px-3 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#FAFAF8] text-xs font-medium text-slate-600 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Annuler</span>
                </button>
              )}
              <button
                type="button"
                disabled={!dirty || saving}
                onClick={handleSave}
                className="h-8 px-3.5 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                {saving ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{saving ? 'Enregistrement…' : 'Enregistrer'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* État technique factuel */}
      {view?.runtime && (
        <div className="px-4 py-2.5 rounded-xl bg-white border border-[#E5E4DF] flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            <span>
              Mode actif :{' '}
              <strong className="text-[#0D1B3D]">
                {view.runtime.activeAutonomyMode === 'CONTROLLED_AUTOMATION'
                  ? 'Automatisation contrôlée'
                  : 'Copilote'}
              </strong>
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                view.runtime.autoSendEnabled ? 'bg-[#16A34A]' : 'bg-slate-400'
              }`}
            />
            <span>
              Envoi automatique : {view.runtime.autoSendEnabled ? 'Actif (encadré)' : 'Désactivé'}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                view.runtime.ragEnabled ? 'bg-[#16A34A]' : 'bg-amber-500'
              }`}
            />
            <span>Base documentaire : {view.runtime.ragEnabled ? 'Active' : 'En veille'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                view.runtime.visionEnabled ? 'bg-[#16A34A]' : 'bg-amber-500'
              }`}
            />
            <span>Lecture des pièces jointes : {view.runtime.visionEnabled ? 'Active' : 'En veille'}</span>
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer p-0.5">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {draft && (
        <div className="space-y-5">
          {/* A. Mode de fonctionnement */}
          <section className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#0D1B3D]">
                1. Mode de fonctionnement
              </h3>
              <p className="text-[11.5px] text-slate-500 mt-0.5">
                Choisissez le niveau d&apos;autonomie de l&apos;assistant pour cet espace. Vous pouvez revenir en mode Copilote à tout moment.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#E5E4DF]">
              {/* COPILOT */}
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => updateDraft((prev) => ({ ...prev, autonomyMode: 'COPILOT' }))}
                className={`p-4 text-left space-y-2 transition-colors cursor-pointer disabled:cursor-default ${
                  draft.autonomyMode === 'COPILOT'
                    ? 'bg-[#FAFAF8] ring-2 ring-inset ring-[#0D1B3D]'
                    : 'bg-white hover:bg-[#FAFAF8]/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0D1B3D] inline-flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        draft.autonomyMode === 'COPILOT' ? 'bg-[#16A34A]' : 'bg-slate-300'
                      }`}
                    />
                    <span>Copilote</span>
                  </span>
                  <span
                    className={`text-[11px] font-medium ${
                      draft.autonomyMode === 'COPILOT' ? 'text-[#15803D]' : 'text-slate-400'
                    }`}
                  >
                    {draft.autonomyMode === 'COPILOT' ? 'Sélectionné' : 'Par défaut'}
                  </span>
                </div>
                <ul className="space-y-1 text-[11.5px] text-slate-600">
                  <li>• Analyse des messages et pièces jointes</li>
                  <li>• Recherche dans vos connaissances</li>
                  <li>• Proposition de réponse éditable</li>
                  <li>• Validation humaine obligatoire avant envoi</li>
                </ul>
              </button>

              {/* CONTROLLED_AUTOMATION */}
              <button
                type="button"
                disabled={!canToggleAutoMode}
                onClick={() =>
                  updateDraft((prev) => ({ ...prev, autonomyMode: 'CONTROLLED_AUTOMATION' }))
                }
                title={
                  canToggleAutoMode
                    ? "Activer l'automatisation contrôlée"
                    : 'Réservé aux propriétaires et administrateurs'
                }
                className={`p-4 text-left space-y-2 transition-colors ${
                  canToggleAutoMode ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'
                } ${
                  draft.autonomyMode === 'CONTROLLED_AUTOMATION'
                    ? 'bg-[#FAFAF8] ring-2 ring-inset ring-[#0D1B3D]'
                    : 'bg-white hover:bg-[#FAFAF8]/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0D1B3D] inline-flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        draft.autonomyMode === 'CONTROLLED_AUTOMATION'
                          ? 'bg-[#16A34A]'
                          : 'bg-slate-300'
                      }`}
                    />
                    <span>Automatisation contrôlée</span>
                  </span>
                  <span
                    className={`text-[11px] font-medium ${
                      draft.autonomyMode === 'CONTROLLED_AUTOMATION'
                        ? 'text-[#15803D]'
                        : 'text-slate-500'
                    }`}
                  >
                    {draft.autonomyMode === 'CONTROLLED_AUTOMATION' ? 'Sélectionné' : 'Disponible'}
                  </span>
                </div>
                <ul className="space-y-1 text-[11.5px] text-slate-600">
                  <li>• Réponse auto aux salutations &amp; questions couvertes</li>
                  <li>• 1 question de diagnostic si besoin, puis transfert avec résumé</li>
                  <li>• Pause immédiate dès qu&apos;un conseiller humain répond</li>
                  <li>• Jamais d&apos;envoi auto sur paiements ou litiges</li>
                </ul>
                {!canToggleAutoMode && (
                  <p className="text-[10.5px] text-amber-700 pt-0.5">
                    Activation réservée au propriétaire ou administrateur.
                  </p>
                )}
              </button>

              {/* ADVANCED_AUTONOMY — À venir */}
              <div className="p-4 space-y-2 opacity-65 bg-white">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-slate-400" />
                    <span>Autonomie avancée</span>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#FAFAF8] border border-[#E5E4DF] text-[10px] font-medium text-slate-500">
                    À venir
                  </span>
                </div>
                <ul className="space-y-1 text-[11.5px] text-slate-500">
                  <li>• Actions métier multi-étapes autonomes</li>
                  <li>• Escalade encadrée selon vos règles</li>
                  <li>• Non activable dans cette version</li>
                </ul>
              </div>
            </div>

            {draft.autonomyMode === 'CONTROLLED_AUTOMATION' && (
              <div className="border-t border-[#E5E4DF] bg-[#FAFAF8] px-4 py-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-[#0D1B3D]">
                      Garde-fous et limites de l&apos;agent autonome
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Reprise humaine immédiate dès qu&apos;un conseiller répond · paiements &amp; litiges toujours bloqués.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={draft.automationGuards?.agentSuspended ?? false}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          automationGuards: {
                            ...prev.automationGuards,
                            agentSuspended: e.target.checked,
                          },
                        }))
                      }
                      className="rounded border-slate-300 text-amber-600 focus:ring-amber-600"
                    />
                    <span className="text-[11.5px] font-semibold text-[#0D1B3D]">
                      Suspension générale
                    </span>
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="flex items-start gap-2.5 p-3 rounded-lg bg-white border border-[#E5E4DF] cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={draft.automationGuards?.autoSendClarifications ?? true}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          automationGuards: {
                            ...prev.automationGuards,
                            autoSendClarifications: e.target.checked,
                          },
                        }))
                      }
                      className="mt-0.5 rounded border-slate-300 text-[#0D1B3D] focus:ring-[#0D1B3D]"
                    />
                    <span className="space-y-0.5">
                      <span className="block text-xs font-semibold text-[#0D1B3D]">
                        Clarifications automatiques
                      </span>
                      <span className="block text-[11px] text-slate-500 leading-snug">
                        Pose des questions courtes si la demande est vague ou incomplète avant d&apos;escalader.
                      </span>
                    </span>
                  </label>

                  <div className="p-3 rounded-lg bg-white border border-[#E5E4DF] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0D1B3D]">
                        Tentatives de clarification
                      </span>
                      <select
                        disabled={!canEdit}
                        value={draft.automationGuards?.maxClarificationTurns ?? 2}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            automationGuards: {
                              ...prev.automationGuards,
                              maxClarificationTurns: Number(e.target.value),
                            },
                          }))
                        }
                        className="h-7 px-2 rounded-md border border-[#E5E4DF] bg-[#FAFAF8] text-xs font-semibold text-[#0D1B3D]"
                      >
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            {n} tour{n > 1 ? 's' : ''} max
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Nombre maximal de clarifications sur une demande non couverte avant relais conseiller avec résumé.
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-white border border-[#E5E4DF] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0D1B3D]">
                        Plafond anti-boucle
                      </span>
                      <select
                        disabled={!canEdit}
                        value={draft.automationGuards?.maxConsecutiveAutoReplies ?? 6}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            automationGuards: {
                              ...prev.automationGuards,
                              maxConsecutiveAutoReplies: Number(e.target.value),
                            },
                          }))
                        }
                        className="h-7 px-2 rounded-md border border-[#E5E4DF] bg-[#FAFAF8] text-xs font-semibold text-[#0D1B3D]"
                      >
                        {[2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                          <option key={n} value={n}>
                            {n} réponses max
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug">
                      Protection secondaire limitant les échanges autonomes consécutifs avant transfert humain.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* B. Seuil de pertinence */}
          <section className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8] flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#0D1B3D] inline-flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-slate-500" />
                  <span>2. Seuil minimal de pertinence</span>
                </h3>
                <p className="text-[11.5px] text-slate-500 mt-0.5">
                  Détermine le niveau d&apos;exigence documentaire avant que le Copilote ne propose une réponse.
                </p>
              </div>
              <span className="text-sm font-bold text-[#0D1B3D] tabular-nums">
                {draft.confidenceThreshold.toFixed(2)}
              </span>
            </div>

            <div className="p-4 space-y-3 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <input
                  type="range"
                  min={0.55}
                  max={0.98}
                  step={0.01}
                  disabled={!canEdit}
                  value={draft.confidenceThreshold}
                  onChange={(e) =>
                    updateDraft((prev) => ({
                      ...prev,
                      confidenceThreshold: Number(e.target.value),
                    }))
                  }
                  aria-label="Seuil minimal de pertinence"
                  className="flex-1 accent-[#0D1B3D] cursor-pointer disabled:opacity-50"
                />
                {canEdit && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {[
                      { label: 'Équilibré (0,80)', val: 0.8 },
                      { label: 'Recommandé (0,85)', val: 0.85 },
                      { label: 'Strict (0,90)', val: 0.9 },
                    ].map((preset) => (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() =>
                          updateDraft((prev) => ({ ...prev, confidenceThreshold: preset.val }))
                        }
                        className={`h-7 px-2.5 rounded-md border text-[11px] font-medium cursor-pointer ${
                          Math.abs(draft.confidenceThreshold - preset.val) < 0.005
                            ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                            : 'bg-[#FAFAF8] text-slate-700 border-[#E5E4DF] hover:bg-[#F3F2EE]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <p className="text-[11.5px] text-slate-500 leading-relaxed">
                Un seuil plus élevé réduit le risque de proposition approximative et augmente les relais vers vos conseillers. Cet indice mesure la correspondance avec vos sources actives et ne constitue pas une probabilité garantie de vérité.
              </p>
            </div>
          </section>

          {/* C. Règles de réponse par catégorie */}
          <section className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#0D1B3D]">
                3. Règles de réponse par catégorie de demande
              </h3>
              <p className="text-[11.5px] text-slate-500 mt-0.5">
                Encadre la décision de l&apos;assistant selon la catégorie détectée dans le message client. Les catégories en « Relais humain » imposent toujours un conseiller.
              </p>
            </div>

            <div className="divide-y divide-[#E5E4DF] text-xs">
              {(view?.categoriesCatalog || []).map((cat) => {
                const value = draft.categoryRules[cat.key] || 'SUGGEST';
                return (
                  <div
                    key={cat.key}
                    className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0D1B3D]">{cat.label}</p>
                      <p className="text-[11px] text-slate-500">{cat.description}</p>
                    </div>
                    <select
                      disabled={!canEdit}
                      value={value}
                      aria-label={`Politique pour ${cat.label}`}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          categoryRules: {
                            ...prev.categoryRules,
                            [cat.key]: e.target.value as CategoryPolicy,
                          },
                        }))
                      }
                      className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs font-medium text-[#0D1B3D] sm:w-64 shrink-0 disabled:opacity-60"
                    >
                      <option value="SUGGEST">Autoriser une suggestion Copilote</option>
                      <option value="CLARIFY">Demander une clarification</option>
                      <option value="HUMAN_HANDOFF">Intervention humaine requise</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </section>

          {/* D. Escalade & vigilance humaine */}
          <section className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#0D1B3D] inline-flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                <span>4. Situations d&apos;escalade humaine</span>
              </h3>
              <p className="text-[11.5px] text-slate-500 mt-0.5">
                Ces situations forcent un relais humain dans le Copilote et affichent le niveau de responsabilité souhaité, sans modifier l&apos;assignation automatique des conversations.
              </p>
            </div>

            <div className="divide-y divide-[#E5E4DF] text-xs">
              {ESCALATION_CATALOG.map((item) => {
                const rule = draft.escalationRules[item.key] || {
                  enabled: true,
                  targetRole: 'MANAGER' as EscalationRole,
                };
                return (
                  <div
                    key={item.key}
                    className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={item.lockedEnabled ? true : Boolean(rule.enabled)}
                        disabled={!canEdit || item.lockedEnabled}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            escalationRules: {
                              ...prev.escalationRules,
                              [item.key]: {
                                ...rule,
                                enabled: e.target.checked,
                              },
                            },
                          }))
                        }
                        className="mt-0.5 accent-[#0D1B3D] rounded cursor-pointer disabled:opacity-60"
                      />
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0D1B3D]">
                          {item.label}
                          {item.lockedEnabled && (
                            <span className="ml-1.5 text-[10px] font-medium text-amber-700">
                              (sécurité obligatoire)
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-500">{item.description}</p>
                      </div>
                    </label>

                    <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
                      <UserCheck className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
                      <select
                        disabled={!canEdit || (!item.lockedEnabled && !rule.enabled)}
                        value={rule.targetRole}
                        aria-label={`Responsable souhaité pour ${item.label}`}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            escalationRules: {
                              ...prev.escalationRules,
                              [item.key]: {
                                ...rule,
                                targetRole: e.target.value as EscalationRole,
                              },
                            },
                          }))
                        }
                        className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] w-40 disabled:opacity-50"
                      >
                        <option value="AGENT">Agent</option>
                        <option value="MANAGER">Responsable</option>
                        <option value="ADMIN">Administrateur</option>
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* E. Tonalité et style de marque */}
          <section className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E5E4DF] bg-[#FAFAF8]">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#0D1B3D] inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-slate-500" />
                <span>5. Tonalité et style de marque</span>
              </h3>
              <p className="text-[11.5px] text-slate-500 mt-0.5">
                Appliqué lors de la rédaction des propositions Copilote, sans jamais autoriser l&apos;invention d&apos;informations ni contredire vos sources.
              </p>
            </div>

            <div className="p-4 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {BRAND_TONE_OPTIONS.map((opt) => {
                  const selected = draft.brandStyle.tone === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!canEdit}
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          brandStyle: { ...prev.brandStyle, tone: opt.value },
                        }))
                      }
                      className={`p-3 rounded-lg border text-left transition-colors cursor-pointer disabled:cursor-default ${
                        selected
                          ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                          : 'bg-[#FAFAF8] text-[#0D1B3D] border-[#E5E4DF] hover:bg-[#F3F2EE]'
                      }`}
                    >
                      <p className="font-semibold text-xs">{opt.label}</p>
                      <p
                        className={`text-[11px] mt-1 leading-snug ${
                          selected ? 'text-slate-200' : 'text-slate-500'
                        }`}
                      >
                        {opt.description}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[#E5E4DF]">
                <div>
                  <p className="font-semibold text-[#0D1B3D]">Longueur des réponses</p>
                  <p className="text-[11px] text-slate-500">
                    Ajuste la concision des réponses générées par l&apos;assistant.
                  </p>
                </div>
                <div className="inline-flex items-center p-0.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF]">
                  {(
                    [
                      { value: 'concise', label: 'Concis' },
                      { value: 'balanced', label: 'Équilibré' },
                      { value: 'detailed', label: 'Détaillé' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!canEdit}
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          brandStyle: { ...prev.brandStyle, responseLength: opt.value },
                        }))
                      }
                      className={`px-3 h-7 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer disabled:cursor-default ${
                        (draft.brandStyle.responseLength || 'concise') === opt.value
                          ? 'bg-[#0D1B3D] text-white'
                          : 'text-slate-600 hover:text-[#0D1B3D]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-[#0D1B3D]">
                    Instruction complémentaire de formulation (optionnelle)
                  </label>
                  <span className="text-[10.5px] text-slate-400 tabular-nums">
                    {draft.brandStyle.customInstruction.length}/400
                  </span>
                </div>
                <textarea
                  rows={3}
                  maxLength={400}
                  disabled={!canEdit}
                  value={draft.brandStyle.customInstruction}
                  onChange={(e) =>
                    updateDraft((prev) => ({
                      ...prev,
                      brandStyle: {
                        ...prev.brandStyle,
                        customInstruction: e.target.value,
                      },
                    }))
                  }
                  placeholder="Ex: Vouvoie systématiquement les clients et propose de rappeler notre numéro d'accueil en cas d'urgence."
                  className="w-full p-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] leading-relaxed focus:outline-none focus:border-[#0D1B3D] disabled:opacity-60"
                />
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Confirmation explicite avant activation du mode autonome */}
      {confirmAutoModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmer l'activation de l'agent IA autonome"
          className="fixed inset-0 z-50 bg-[#0D1B3D]/40 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white border border-[#E5E4DF] shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E5E4DF] bg-[#FAFAF8]">
              <h3 className="text-sm font-bold text-[#0D1B3D]">
                Activer l&apos;agent IA autonome pour {currentWorkspace?.name} ?
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                L&apos;assistant pourra répondre directement à vos clients sur le guichet SAV sans validation préalable.
              </p>
            </div>
            <div className="p-5 space-y-2.5 text-xs text-slate-600">
              <p>• Il s&apos;appuie uniquement sur les données vérifiées de votre entreprise (profil, agences, horaires) et vos documents.</p>
              <p>• Les preuves de paiement, remboursements, litiges et demandes d&apos;un conseiller sont toujours transférés à un humain.</p>
              <p>• Dès qu&apos;un conseiller répond dans une conversation, l&apos;agent se met immédiatement en pause. Vous pouvez revenir en mode Copilote à tout moment.</p>
            </div>
            <div className="px-5 py-3.5 bg-[#FAFAF8] border-t border-[#E5E4DF] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAutoModalOpen(false)}
                className="h-8 px-3 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#F3F2EE] text-xs font-medium text-slate-700 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void executeSave()}
                className="h-8 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Confirmer et activer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
