'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  Smartphone,
  ShieldCheck,
  Zap,
  ExternalLink,
  LogOut,
  RefreshCw,
  HelpCircle,
  PlusCircle,
  Layers,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi } from '@/lib/api';
import { ActionModal, Pressable } from '@/components/workspace/design-system';

declare global {
  interface Window {
    fbAsyncInit?: () => void;
    FB?: any;
  }
}

interface WhatsAppConnectionData {
  id: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName?: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export default function WhatsAppPage() {
  const { currentWorkspace } = useWorkspace();
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [metaAppId, setMetaAppId] = useState<string>('');
  const [metaConfigId, setMetaConfigId] = useState<string>('');
  const [connection, setConnection] = useState<WhatsAppConnectionData | null>(null);
  const [isDisconnectModalOpen, setIsDisconnectModalOpen] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);

  // Temporary captured session data from Meta Embedded Signup message events (ref avoids stale closure in FB.login)
  const sessionMetaInfoRef = useRef<{
    wabaId?: string;
    phoneNumberId?: string;
  }>({});

  // 1. Fetch current WhatsApp connection status
  const fetchWhatsAppStatus = useCallback(async () => {
    if (!currentWorkspace?.id) return;
    try {
      setLoading(true);
      setError(null);
      const res = await workspaceApi.getWhatsAppConfig(currentWorkspace.id);
      if (res?.connection) {
        setConnection(res.connection);
      } else {
        setConnection(null);
      }
      if (res?.metaAppId) setMetaAppId(res.metaAppId);
      if (res?.metaConfigId) setMetaConfigId(res.metaConfigId);
    } catch (err: any) {
      console.error('Erreur chargement WhatsApp config:', err);
      setError(err.message || 'Impossible de vérifier le statut WhatsApp.');
    } finally {
      setLoading(false);
    }
  }, [currentWorkspace?.id]);

  useEffect(() => {
    fetchWhatsAppStatus();
  }, [fetchWhatsAppStatus]);

  // 2. Initialize Meta / Facebook SDK
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Listen to Meta Embedded Signup postMessage events
    const handleMetaMessage = (event: MessageEvent) => {
      // Validate origin from facebook / meta domains
      if (
        event.origin.includes('facebook.com') ||
        event.origin.includes('meta.com')
      ) {
        try {
          const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          if (data.type === 'WA_EMBEDDED_SIGNUP') {
            if (data.event === 'FINISH' || data.event === 'SUCCESS') {
              const { phone_number_id, waba_id } = data.data || {};
              sessionMetaInfoRef.current = {
                phoneNumberId: phone_number_id,
                wabaId: waba_id,
              };
            } else if (data.event === 'CANCEL') {
              setActionLoading(false);
            } else if (data.event === 'ERROR') {
              setError(data.data?.error_message || 'Une erreur est survenue durant le parcours Meta.');
              setActionLoading(false);
            }
          }
        } catch (e) {
          // Non-JSON message, ignore safely
        }
      }
    };

    window.addEventListener('message', handleMetaMessage);

    // Initialize Facebook SDK if not already loaded
    if (!window.FB) {
      window.fbAsyncInit = function () {
        window.FB.init({
          appId: metaAppId || process.env.NEXT_PUBLIC_META_APP_ID || '',
          cookie: true,
          xfbml: true,
          version: 'v21.0',
        });
        setSdkReady(true);
      };

      const script = document.createElement('script');
      script.id = 'facebook-jssdk';
      script.src = 'https://connect.facebook.net/fr_FR/sdk.js';
      script.async = true;
      script.defer = true;
      document.body.appendChild(script);
    } else {
      setSdkReady(true);
    }

    return () => {
      window.removeEventListener('message', handleMetaMessage);
    };
  }, [metaAppId]);

  // 3. Launch Meta Embedded Signup Flow
  const launchMetaEmbeddedSignup = (mode: 'connect_existing' | 'create_new') => {
    if (!currentWorkspace?.id) {
      setError("Veuillez sélectionner une organisation valide.");
      return;
    }

    const appId = metaAppId || process.env.NEXT_PUBLIC_META_APP_ID;
    const configId = metaConfigId || process.env.NEXT_PUBLIC_META_CONFIG_ID;

    if (!appId || !configId) {
      setError(
        "Configuration Meta manquante (META_APP_ID ou META_CONFIG_ID non configuré dans les variables d'environnement)."
      );
      return;
    }

    setError(null);
    setSuccessMessage(null);
    setActionLoading(true);

    if (window.FB) {
      window.FB.login(
        async function (response: any) {
          if (response.authResponse && response.authResponse.code) {
            const code = response.authResponse.code;
            try {
              const res = await workspaceApi.connectWhatsApp(currentWorkspace.id, {
                code,
                wabaId: sessionMetaInfoRef.current.wabaId,
                phoneNumberId: sessionMetaInfoRef.current.phoneNumberId,
              });

              if (res.connection) {
                setConnection(res.connection);
                setSuccessMessage("Compte WhatsApp Business associé avec succès !");
              }
              await fetchWhatsAppStatus();
            } catch (err: any) {
              console.error("Erreur association WhatsApp:", err);
              setError(
                err.message ||
                  "Une erreur est survenue lors de l'enregistrement de la connexion WhatsApp."
              );
            } finally {
              setActionLoading(false);
            }
          } else {
            setActionLoading(false);
            if (response.status === 'unknown') {
              // User closed popup without authorizing
              return;
            }
            setError("Le parcours Meta n'a pas été finalisé ou a été annulé.");
          }
        },
        {
          config_id: configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            feature: 'whatsapp_embedded_signup',
            sessionInfoVersion: '2',
            setup: {
              flow: mode === 'create_new' ? 'creation' : 'association',
            },
          },
        }
      );
    } else {
      setActionLoading(false);
      setError("Le SDK Meta n'est pas encore prêt. Veuillez rafraîchir la page.");
    }
  };

  // 4. Handle Disconnect
  const handleDisconnect = async () => {
    if (!currentWorkspace?.id) return;
    try {
      setActionLoading(true);
      setError(null);
      await workspaceApi.disconnectWhatsApp(currentWorkspace.id);
      setConnection(null);
      setIsDisconnectModalOpen(false);
      setSuccessMessage("Le compte WhatsApp Business a été déconnecté avec succès.");
      await fetchWhatsAppStatus();
    } catch (err: any) {
      setError(err.message || "Impossible de déconnecter le compte WhatsApp.");
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="space-y-5 pb-12 text-[#0D1B3D]">
      {/* Barre de contexte compacte (sans titre H1 redondant avec la Topbar) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-slate-500">
          Canal officiel Meta Cloud API · <strong className="text-[#0D1B3D]">{currentWorkspace?.name}</strong>
        </span>

        {connection ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-full bg-[#F4F3EF] border border-[#E5E4DF] text-[11px] font-semibold text-[#0D1B3D]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
            Connecté et actif
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-2.5 h-7 rounded-full bg-white border border-[#E5E4DF] text-[11px] font-medium text-slate-500">
            <span className="w-1.5 h-1.5 rounded-full bg-slate-300" />
            Non connecté
          </span>
        )}
      </div>

      {/* Notifications / Alerts */}
      {successMessage && (
        <div className="px-3.5 py-2.5 rounded-lg bg-white border border-[#E5E4DF] border-l-[3px] border-l-[#22C55E] text-[#0D1B3D] text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#22C55E] shrink-0" />
            <span className="font-medium">{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="text-slate-400 hover:text-[#0D1B3D] ml-4 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {error && (
        <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-rose-700 hover:text-rose-900 font-semibold ml-4 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Configuration Status Notice if Meta credentials not configured */}
      {!metaAppId && !process.env.NEXT_PUBLIC_META_APP_ID && !loading && (
        <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 text-amber-900 text-xs space-y-1">
          <div className="flex items-center gap-2 font-semibold text-amber-800">
            <HelpCircle className="w-4 h-4 shrink-0" />
            <span>Configuration Meta requise</span>
          </div>
          <p className="text-amber-800/80 text-[11px] leading-relaxed">
            L&apos;application Meta de Zalisk n&apos;a pas encore été configurée dans l&apos;environnement serveur (<code className="font-mono">META_APP_ID</code> et <code className="font-mono">META_CONFIG_ID</code>). Configurez ces variables pour activer l&apos;Embedded Signup officiel.
          </p>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading ? (
        <div className="p-8 rounded-xl bg-white border border-[#E5E4DF] flex items-center justify-center py-14">
          <div className="flex flex-col items-center gap-2.5 text-slate-400">
            <RefreshCw className="w-5 h-5 animate-spin text-[#0D1B3D]" />
            <span className="text-xs font-medium">Vérification de la connexion WhatsApp…</span>
          </div>
        </div>
      ) : connection ? (
        /* ========================================================================= */
        /* ÉTAT 1 : CONNECTÉ                                                         */
        /* ========================================================================= */
        <div className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
          <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E5E4DF]">
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] flex items-center justify-center shrink-0">
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#22C55E]" />
                  <h2 className="text-sm font-bold text-[#0D1B3D]">
                    {connection.verifiedName || currentWorkspace?.name || 'WhatsApp Business'}
                  </h2>
                </div>
                <p className="text-xs font-semibold text-slate-700 mt-0.5 font-mono">
                  {connection.displayPhoneNumber}
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Connecté le{' '}
                  {new Date(connection.createdAt).toLocaleDateString('fr-FR', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-auto">
              <a
                href="https://business.facebook.com/wa/manage/phone-numbers/"
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 h-8 rounded-lg bg-white hover:bg-[#F4F3EF] text-[#0D1B3D] text-xs font-medium border border-[#E5E4DF] transition-colors inline-flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                <span>Gérer sur Meta</span>
              </a>

              <Pressable
                type="button"
                variant="danger"
                size="sm"
                onClick={() => setIsDisconnectModalOpen(true)}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Déconnecter</span>
              </Pressable>
            </div>
          </div>

          {/* Connection Information Summary */}
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#E5E4DF] bg-[#FAFAF8]/60">
            <div className="p-4">
              <p className="text-[10.5px] font-semibold text-slate-400 uppercase tracking-wider">
                Canal actif
              </p>
              <p className="text-xs font-semibold text-[#0D1B3D] mt-1">WhatsApp Cloud API</p>
              <p className="text-[11px] text-slate-500 mt-0.5">Infrastructure officielle Meta</p>
            </div>

            <div className="p-4">
              <p className="text-[10.5px] font-semibold text-slate-400 uppercase tracking-wider">
                Organisation associée
              </p>
              <p className="text-xs font-semibold text-[#0D1B3D] mt-1">
                {currentWorkspace?.name || 'Organisation'}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Espace isolé multi-tenant</p>
            </div>

            <div className="p-4">
              <p className="text-[10.5px] font-semibold text-slate-400 uppercase tracking-wider">
                Synchronisation
              </p>
              <p className="text-xs font-semibold text-[#15803D] mt-1 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Opérationnelle
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Prêt pour les échanges clients</p>
            </div>
          </div>
        </div>
      ) : (
        /* ========================================================================= */
        /* ÉTAT 2 : INITIAL / NON CONNECTÉ                                           */
        /* ========================================================================= */
        <div className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
          <div className="p-5 sm:p-6 border-b border-[#E5E4DF] space-y-1.5">
            <span className="text-[11px] font-semibold text-[#15803D]">
              Intégration officielle Meta Embedded Signup
            </span>
            <h2 className="text-base sm:text-lg font-bold text-[#0D1B3D] tracking-tight">
              Connectez le WhatsApp Business de votre entreprise à Zalisk
            </h2>
            <p className="text-xs text-slate-500 max-w-2xl leading-relaxed">
              Associez votre numéro professionnel sans saisir de clé API ni de token. Choisissez le parcours adapté à votre organisation :
            </p>
          </div>

          {/* Two Action Choice Columns */}
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#E5E4DF]">
            <div className="p-5 sm:p-6 flex flex-col justify-between gap-5">
              <div className="space-y-2.5">
                <div className="w-9 h-9 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[#0D1B3D] flex items-center justify-center">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#0D1B3D]">
                    Connecter un compte existant
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Votre entreprise dispose déjà d&apos;un compte WhatsApp Business ou d&apos;un numéro professionnel configuré chez Meta.
                  </p>
                </div>
              </div>

              <Pressable
                type="button"
                variant="primary"
                size="md"
                onClick={() => launchMetaEmbeddedSignup('connect_existing')}
                disabled={actionLoading}
                className="w-full"
              >
                {actionLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{actionLoading ? 'Connexion en cours…' : 'Connecter un compte existant'}</span>
              </Pressable>
            </div>

            <div className="p-5 sm:p-6 flex flex-col justify-between gap-5 bg-[#FAFAF8]/50">
              <div className="space-y-2.5">
                <div className="w-9 h-9 rounded-lg bg-white border border-[#E5E4DF] text-[#15803D] flex items-center justify-center">
                  <PlusCircle className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[#0D1B3D]">
                    Créer mon WhatsApp Business
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Vous n&apos;avez pas encore de compte WhatsApp Business ? Meta vous guide pas à pas pour créer et valider votre numéro.
                  </p>
                </div>
              </div>

              <Pressable
                type="button"
                variant="secondary"
                size="md"
                onClick={() => launchMetaEmbeddedSignup('create_new')}
                disabled={actionLoading}
                className="w-full"
              >
                {actionLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{actionLoading ? 'Initialisation…' : 'Créer mon WhatsApp Business'}</span>
              </Pressable>
            </div>
          </div>

          {/* Reassurance strip */}
          <div className="px-5 sm:px-6 py-3.5 border-t border-[#E5E4DF] bg-[#FAFAF8] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[11px] text-slate-500">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
              <span>Aucune clé API ni token à saisir</span>
            </div>
            <div className="flex items-center gap-2">
              <Zap className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
              <span>Synchronisation automatique</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
              <span>Environnement officiel Cloud API</span>
            </div>
          </div>
        </div>
      )}

      {/* Disconnection Confirmation Modal */}
      <ActionModal
        isOpen={isDisconnectModalOpen}
        onClose={() => !actionLoading && setIsDisconnectModalOpen(false)}
        title="Déconnecter WhatsApp Business ?"
        subtitle="Votre compte WhatsApp Business et vos données chez Meta restent inchangés."
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            Cette action supprime uniquement l&apos;association entre le numéro{' '}
            <strong className="font-mono text-[#0D1B3D]">{connection?.displayPhoneNumber}</strong> et votre espace Zalisk.
          </p>
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E5E4DF]">
            <Pressable
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setIsDisconnectModalOpen(false)}
              disabled={actionLoading}
            >
              Annuler
            </Pressable>
            <Pressable
              type="button"
              variant="danger"
              size="sm"
              onClick={handleDisconnect}
              disabled={actionLoading}
            >
              {actionLoading ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LogOut className="w-3.5 h-3.5" />
              )}
              <span>{actionLoading ? 'Déconnexion…' : 'Confirmer'}</span>
            </Pressable>
          </div>
        </div>
      </ActionModal>
    </div>
  );
}
