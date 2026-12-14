'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Code2,
  Copy,
  Check,
  Save,
  ShieldCheck,
  ExternalLink,
  MessageSquare,
  Plus,
  X,
  BookOpen,
  Loader2,
} from 'lucide-react';
import { workspaceApi } from '@/lib/api';

interface WidgetConfigState {
  enabled: boolean;
  position: 'right' | 'left';
  accentColor: string;
  welcomeMessage: string;
  launcherLabel: string;
  allowedDomains: string[];
  allowLocalhost: boolean;
  showBranding: boolean;
}

interface WebWidgetSettingsPanelProps {
  workspaceId: string;
  companyName: string;
  slug: string;
  canEdit: boolean;
}

const DEFAULT_CFG: WidgetConfigState = {
  enabled: true,
  position: 'right',
  accentColor: '#0D1B3D',
  welcomeMessage: "Bonjour ! Comment pouvons-nous vous aider aujourd'hui ?",
  launcherLabel: "Besoin d'aide ?",
  allowedDomains: [],
  allowLocalhost: true,
  showBranding: true,
};

export const WebWidgetSettingsPanel: React.FC<WebWidgetSettingsPanelProps> = ({
  workspaceId,
  companyName,
  slug,
  canEdit,
}) => {
  const [config, setConfig] = useState<WidgetConfigState>(DEFAULT_CFG);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [domainInput, setDomainInput] = useState('');
  const [frameworkTab, setFrameworkTab] = useState<'html' | 'react' | 'cms'>('html');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://zalisk.com';

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await workspaceApi.getWidgetConfig(workspaceId);
        if (!cancelled && res?.config) {
          setConfig({
            ...DEFAULT_CFG,
            ...res.config,
          });
        }
      } catch (err: any) {
        if (!cancelled) setErrorNotice(err?.message || 'Impossible de charger la configuration du widget.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(null);
    setErrorNotice(null);
    try {
      const res = await workspaceApi.updateWidgetConfig(workspaceId, config);
      if (res?.config) setConfig({ ...DEFAULT_CFG, ...res.config });
      setSavedNotice('Configuration du widget enregistrée.');
      setTimeout(() => setSavedNotice(null), 3500);
    } catch (err: any) {
      setErrorNotice(err?.message || "Erreur lors de l'enregistrement.");
    } finally {
      setSaving(false);
    }
  };

  const handleAddDomain = () => {
    const raw = domainInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, '');
    if (!raw) return;
    if (!config.allowedDomains.includes(raw)) {
      setConfig((prev) => ({
        ...prev,
        allowedDomains: [...prev.allowedDomains, raw],
      }));
    }
    setDomainInput('');
  };

  const copyText = (key: string, text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const htmlSnippet = `<script src="${origin}/widget.js" data-company="${slug}" async></script>`;
  const reactSnippet = `// Dans app/layout.tsx (Next.js) ou index.html (React)
import Script from 'next/script';

<Script
  src="${origin}/widget.js"
  data-company="${slug}"
  strategy="afterInteractive"
/>

// Optionnel : pré-remplir le visiteur connecté
window.Zalisk?.('identify', {
  name: user.fullName,
  email: user.email,
});`;
  const cmsSnippet = `<!-- WordPress (Thème → En-tête/Pied de page) ou Shopify (theme.liquid avant </body>) -->
<script src="${origin}/widget.js" data-company="${slug}" async></script>`;

  const activeSnippet =
    frameworkTab === 'html'
      ? htmlSnippet
      : frameworkTab === 'react'
      ? reactSnippet
      : cmsSnippet;

  if (loading) {
    return (
      <div className="p-10 bg-white border border-[#E5E4DF] rounded-xl flex items-center justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-[#0D1B3D]" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* En-tête + sauvegarde */}
      <div className="bg-white border border-[#E5E4DF] rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 text-[#0D1B3D]" />
            <h3 className="text-[15px] font-semibold text-[#0D1B3D] font-display">
              Widget Web intégrable
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-xl">
            Intégrez l&apos;assistant IA, la messagerie et le suivi des tickets Zalisk directement sur votre site web en 1 ligne de code.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/docs#widget-web"
            className="h-8 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] hover:bg-[#F1F0EB] text-[#0D1B3D] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Documentation</span>
          </Link>
          <a
            href={`/widget/${encodeURIComponent(slug)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="h-8 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] hover:bg-[#F1F0EB] text-[#0D1B3D] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Tester</span>
          </a>
          {canEdit && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="h-8 px-3.5 rounded-lg bg-[#0D1B3D] hover:bg-[#15295B] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Enregistrer</span>
            </button>
          )}
        </div>
      </div>

      {savedNotice && (
        <div className="p-3 rounded-lg bg-white border border-[#E5E4DF] border-l-[3px] border-l-[#0D1B3D] text-xs font-medium text-[#0D1B3D]">
          {savedNotice}
        </div>
      )}
      {errorNotice && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs font-medium text-rose-800">
          {errorNotice}
        </div>
      )}

      {/* Snippet 1 ligne prêt à copier */}
      <div className="bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-[13.5px] font-semibold text-[#0D1B3D]">
              Code d&apos;installation (1 ligne)
            </h4>
            <p className="text-[11.5px] text-slate-500">
              Collez cette balise juste avant <code className="font-mono text-[#0D1B3D]">&lt;/body&gt;</code> sur votre site.
            </p>
          </div>
          <div className="inline-flex p-0.5 rounded-lg bg-[#F5F4F0] border border-[#E5E4DF]">
            {(
              [
                { id: 'html', label: 'HTML' },
                { id: 'react', label: 'Next.js / React' },
                { id: 'cms', label: 'WordPress / Shopify' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFrameworkTab(t.id)}
                className={`h-7 px-2.5 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                  frameworkTab === t.id
                    ? 'bg-[#0D1B3D] text-white'
                    : 'text-slate-600 hover:text-[#0D1B3D]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative rounded-xl bg-[#0D1B3D] text-slate-100 p-4 font-mono text-[12px] overflow-x-auto leading-relaxed">
          <pre className="pr-24">{activeSnippet}</pre>
          <button
            type="button"
            onClick={() => copyText('snippet', activeSnippet)}
            className="absolute top-3 right-3 h-7 px-2.5 rounded-lg bg-white/12 hover:bg-white/20 text-white text-[11px] font-sans font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            {copiedKey === 'snippet' ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Copié</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copier</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Personnalisation + Aperçu live */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 bg-white border border-[#E5E4DF] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#EEECE6]">
            <div>
              <p className="text-[13px] font-semibold text-[#0D1B3D]">Activer le widget web</p>
              <p className="text-[11.5px] text-slate-500">
                Désactivez à tout moment pour masquer immédiatement la bulle sur vos sites.
              </p>
            </div>
            <button
              type="button"
              disabled={!canEdit}
              onClick={() => setConfig((p) => ({ ...p, enabled: !p.enabled }))}
              className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer disabled:opacity-50 ${
                config.enabled ? 'bg-[#0D1B3D]' : 'bg-slate-300'
              }`}
              aria-pressed={config.enabled}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                  config.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11.5px] font-semibold text-[#0D1B3D] mb-1.5">
                Position sur l&apos;écran
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'right', label: 'Bas droite' },
                    { id: 'left', label: 'Bas gauche' },
                  ] as const
                ).map((pos) => (
                  <button
                    key={pos.id}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => setConfig((p) => ({ ...p, position: pos.id }))}
                    className={`h-9 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      config.position === pos.id
                        ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                        : 'bg-[#FAFAF8] text-slate-600 border-[#E5E4DF] hover:border-[#0D1B3D]/40'
                    }`}
                  >
                    {pos.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-[11.5px] font-semibold text-[#0D1B3D] mb-1.5">
                Couleur d&apos;accent
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  disabled={!canEdit}
                  value={config.accentColor}
                  onChange={(e) => setConfig((p) => ({ ...p, accentColor: e.target.value }))}
                  className="w-9 h-9 rounded-lg border border-[#E5E4DF] p-0.5 bg-white cursor-pointer"
                />
                <input
                  type="text"
                  disabled={!canEdit}
                  value={config.accentColor}
                  onChange={(e) => setConfig((p) => ({ ...p, accentColor: e.target.value }))}
                  className="flex-1 h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs font-mono text-[#0D1B3D]"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-[11.5px] font-semibold text-[#0D1B3D] mb-1.5">
              Libellé du bouton flottant
            </label>
            <input
              type="text"
              disabled={!canEdit}
              maxLength={48}
              value={config.launcherLabel}
              onChange={(e) => setConfig((p) => ({ ...p, launcherLabel: e.target.value }))}
              className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
            />
          </div>

          <div>
            <label className="block text-[11.5px] font-semibold text-[#0D1B3D] mb-1.5">
              Message d&apos;accueil
            </label>
            <textarea
              rows={2}
              disabled={!canEdit}
              maxLength={220}
              value={config.welcomeMessage}
              onChange={(e) => setConfig((p) => ({ ...p, welcomeMessage: e.target.value }))}
              className="w-full p-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] resize-none"
            />
          </div>

          {/* Sécurité : domaines autorisés */}
          <div className="pt-3 border-t border-[#EEECE6] space-y-2.5">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0D1B3D]" />
              <p className="text-[12.5px] font-semibold text-[#0D1B3D]">
                Domaines autorisés (optionnel)
              </p>
            </div>
            <p className="text-[11.5px] text-slate-500">
              Laissez vide pour autoriser tous les sites (pratique pour démarrer). Ajoutez vos domaines (ex. <code className="font-mono">monsite.com</code> ou <code className="font-mono">*.monsite.com</code>) pour verrouiller l&apos;intégration.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                disabled={!canEdit}
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddDomain();
                  }
                }}
                placeholder="ex: boutique.monsite.com"
                className="flex-1 h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
              />
              <button
                type="button"
                disabled={!canEdit || !domainInput.trim()}
                onClick={handleAddDomain}
                className="h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] hover:bg-[#F1F0EB] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1 disabled:opacity-45 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Ajouter</span>
              </button>
            </div>

            {config.allowedDomains.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {config.allowedDomains.map((d) => (
                  <span
                    key={d}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F5F4F0] border border-[#E5E4DF] text-[11.5px] font-mono text-[#0D1B3D]"
                  >
                    <span>{d}</span>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfig((p) => ({
                            ...p,
                            allowedDomains: p.allowedDomains.filter((x) => x !== d),
                          }))
                        }
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}

            <label className="inline-flex items-center gap-2 text-[11.5px] text-slate-600 pt-1 cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEdit}
                checked={config.allowLocalhost}
                onChange={(e) => setConfig((p) => ({ ...p, allowLocalhost: e.target.checked }))}
                className="rounded border-slate-300"
              />
              <span>Autoriser localhost / 127.0.0.1 pour les tests développeur</span>
            </label>
          </div>
        </div>

        {/* Aperçu visuel en direct */}
        <div className="xl:col-span-5 bg-[#F5F4F0] border border-[#E5E4DF] rounded-xl p-5 flex flex-col justify-between min-h-[380px]">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <span>Aperçu en direct</span>
            <span>{config.position === 'right' ? 'Bas droite' : 'Bas gauche'}</span>
          </div>

          <div
            className={`mt-4 flex flex-col gap-3 ${
              config.position === 'right' ? 'items-end' : 'items-start'
            }`}
          >
            {/* Mini fenêtre simulée */}
            <div className="w-full max-w-[300px] rounded-2xl bg-white border border-[#E5E4DF] shadow-[0_14px_36px_rgba(13,27,61,0.12)] overflow-hidden">
              <div
                style={{ backgroundColor: config.accentColor }}
                className="px-3.5 py-3 text-white flex items-center justify-between"
              >
                <div>
                  <p className="text-[12.5px] font-semibold leading-tight">{companyName}</p>
                  <p className="text-[10px] text-white/80 mt-0.5">Assistant IA &amp; conseillers</p>
                </div>
                <X className="w-3.5 h-3.5 opacity-80" />
              </div>
              <div className="p-3.5 bg-[#FAFAF8] space-y-2.5">
                <div className="bg-white border border-[#E5E4DF] rounded-xl rounded-tl-sm p-2.5 text-[11.5px] text-slate-700 leading-relaxed">
                  {config.welcomeMessage}
                </div>
                <div className="h-8 rounded-lg bg-white border border-[#E5E4DF] px-2.5 flex items-center text-[11px] text-slate-400">
                  Écrivez votre message…
                </div>
              </div>
              {config.showBranding && (
                <div className="py-1 text-center text-[10px] text-slate-400 bg-[#FAFAF8] border-t border-[#EEECE6]">
                  Propulsé par <strong className="text-[#0D1B3D]">Zalisk</strong>
                </div>
              )}
            </div>

            {/* Bulle launcher */}
            <div
              style={{ backgroundColor: config.accentColor }}
              className="inline-flex items-center gap-2 h-11 px-4 rounded-full text-white text-[12.5px] font-semibold shadow-lg"
            >
              <MessageSquare className="w-4 h-4" />
              <span>{config.launcherLabel || "Besoin d'aide ?"}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
