'use client';

import React, { useState, useEffect } from 'react';
import { ShieldCheck, Clock, Loader2, Check, X } from 'lucide-react';
import {
  ControlCenterDelegationMember,
  ControlCenterRetentionPolicy,
} from '@/types/controlCenter';

interface ControlCenterGovernancePanelProps {
  isOpen: boolean;
  isOwner: boolean;
  delegations: ControlCenterDelegationMember[];
  retention: ControlCenterRetentionPolicy | null;
  loading: boolean;
  onClose: () => void;
  onToggleDelegation: (targetUserId: string, nextValue: boolean) => Promise<void>;
  onSaveRetention: (next: ControlCenterRetentionPolicy) => Promise<void>;
}

export const ControlCenterGovernancePanel: React.FC<ControlCenterGovernancePanelProps> = ({
  isOpen,
  isOwner,
  delegations,
  retention,
  loading,
  onClose,
  onToggleDelegation,
  onSaveRetention,
}) => {
  const [operationalDays, setOperationalDays] = useState(365);
  const [sensitiveDays, setSensitiveDays] = useState(730);
  const [savingRet, setSavingRet] = useState(false);
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (retention) {
      setOperationalDays(retention.operationalDays);
      setSensitiveDays(retention.sensitiveDays);
    }
  }, [retention]);

  if (!isOpen || !isOwner) return null;

  const handleToggle = async (member: ControlCenterDelegationMember) => {
    setTogglingUserId(member.userId);
    setFeedback(null);
    try {
      await onToggleDelegation(member.userId, !member.hasViewTeamActivity);
      setFeedback({
        type: 'ok',
        text: !member.hasViewTeamActivity
          ? `Accès accordé à ${member.name}.`
          : `Accès retiré pour ${member.name}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Erreur lors de la mise à jour.' });
    } finally {
      setTogglingUserId(null);
    }
  };

  const handleRetentionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRet(true);
    setFeedback(null);
    try {
      await onSaveRetention({ operationalDays: Number(operationalDays), sensitiveDays: Number(sensitiveDays) });
      setFeedback({ type: 'ok', text: 'Politique de rétention mise à jour.' });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'Paramètres de rétention invalides.' });
    } finally {
      setSavingRet(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0D1B3D]/30 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white border border-[#E5E4DF] rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-lg">
        <div className="px-5 py-4 border-b border-[#E5E4DF] bg-[#FAFAF8] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[#0D1B3D]" />
            <div>
              <h2 className="text-sm font-semibold text-[#0D1B3D]" style={{ fontFamily: 'var(--font-outfit)' }}>
                Gouvernance du Centre de contrôle
              </h2>
              <p className="text-[11px] text-slate-500">
                Paramètres réservés au propriétaire de l&apos;espace de travail.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-[#0D1B3D] hover:bg-slate-100 cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-6 text-xs">
          {feedback && (
            <div
              className={`px-3 py-2 rounded-lg border text-xs ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* Section 1 : Délégation VIEW_TEAM_ACTIVITY */}
          <div className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold text-[#0D1B3D] uppercase tracking-wider">
                Délégation de supervision (VIEW_TEAM_ACTIVITY)
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Seuls les administrateurs (ADMIN) et responsables SAV (MANAGER) actifs peuvent recevoir l&apos;accès au Centre de contrôle. Les agents ne sont jamais éligibles.
              </p>
            </div>

            {loading ? (
              <div className="py-4 flex items-center gap-2 text-slate-500">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Chargement des responsables éligibles…</span>
              </div>
            ) : delegations.length === 0 ? (
              <div className="p-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-slate-500">
                Aucun membre ADMIN ou MANAGER dans cet espace de travail.
              </div>
            ) : (
              <ul className="divide-y divide-[#EFEEE9] border border-[#E5E4DF] rounded-lg overflow-hidden">
                {delegations.map((m) => {
                  const busy = togglingUserId === m.userId;
                  const disabled = busy || m.status !== 'ACTIVE';
                  return (
                    <li key={m.userId} className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white">
                      <div className="min-w-0">
                        <div className="font-medium text-[#0D1B3D] truncate">{m.name}</div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-2">
                          <span>{m.role}</span>
                          {m.email ? (
                            <>
                              <span>·</span>
                              <span className="truncate">{m.email}</span>
                            </>
                          ) : null}
                          {m.status !== 'ACTIVE' && (
                            <span className="text-rose-600">({m.status})</span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => handleToggle(m)}
                        className={`px-3 h-7 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 border transition-colors cursor-pointer disabled:opacity-50 ${
                          m.hasViewTeamActivity
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200'
                            : 'bg-[#FAFAF8] text-slate-700 border-[#E5E4DF] hover:border-[#0D1B3D] hover:text-[#0D1B3D]'
                        }`}
                      >
                        {busy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : m.hasViewTeamActivity ? (
                          <Check className="w-3 h-3 text-[#10B981]" />
                        ) : null}
                        <span>{m.hasViewTeamActivity ? 'Accès accordé' : 'Autoriser'}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Section 2 : Rétention */}
          <form onSubmit={handleRetentionSubmit} className="space-y-3 pt-4 border-t border-[#E5E4DF]">
            <div className="flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[#0D1B3D]" />
              <h3 className="text-xs font-semibold text-[#0D1B3D] uppercase tracking-wider">
                Durées de conservation des journaux
              </h3>
            </div>
            <p className="text-[11px] text-slate-500">
              Valeurs comprises entre 30 et 3650 jours. La durée sensible doit être supérieure ou égale à la durée opérationnelle.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-600">
                  Activité opérationnelle (jours)
                </span>
                <input
                  type="number"
                  min={30}
                  max={3650}
                  value={operationalDays}
                  onChange={(e) => setOperationalDays(Number(e.target.value))}
                  className="w-full h-9 px-3 rounded-lg border border-[#E5E4DF] bg-white text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                />
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-medium text-slate-600">
                  Opérations sensibles / Sécurité (jours)
                </span>
                <input
                  type="number"
                  min={30}
                  max={3650}
                  value={sensitiveDays}
                  onChange={(e) => setSensitiveDays(Number(e.target.value))}
                  className="w-full h-9 px-3 rounded-lg border border-[#E5E4DF] bg-white text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                />
              </label>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={savingRet}
                className="px-4 h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {savingRet && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Enregistrer la rétention</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
