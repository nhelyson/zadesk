'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  FolderOpen,
  HelpCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi } from '@/lib/api';

interface KnowledgeSourceItem {
  sourceId: string;
  name: string;
  category?: string;
  type: 'PDF' | 'DOCX' | 'TXT' | 'URL';
  originalFilename?: string | null;
  fileSize?: number;
  status: 'PENDING' | 'PROCESSING' | 'INDEXING' | 'READY' | 'FAILED' | 'ARCHIVED';
  activeVersion: number;
  pendingVersion?: number | null;
  chunkCount?: number;
  pageCount?: number | null;
  createdAt: string;
  updatedAt: string;
  lastIndexedAt?: string | null;
  error?: { code?: string; message?: string } | string | null;
}

interface KnowledgeJobItem {
  jobId: string;
  targetVersion: number;
  status: string;
  stage?: string;
  progress?: number;
  attempts?: number;
  trigger?: string;
  createdAt: string;
  updatedAt: string;
  error?: { code?: string; message?: string } | string | null;
}

interface KnowledgeChunkPreview {
  chunkIndex: number;
  version: number;
  pageNumber?: number | null;
  section?: string | null;
  content: string;
}

interface RagTestResult {
  answer: string | null;
  status: 'ANSWERED' | 'NEEDS_CLARIFICATION' | 'HUMAN_HANDOFF' | 'UNAVAILABLE';
  confidence: number;
  requiresHuman: boolean;
  reason: string;
  reasonCode?: string;
  sources: Array<{
    citationId?: string;
    sourceId: string;
    title: string;
    version?: number;
    pageNumber?: number | null;
    section?: string | null;
    excerpt?: string;
  }>;
  latencyMs?: number;
  metrics?: {
    relevanceTier?: string;
    isAmbiguous?: boolean;
    missingPricing?: boolean;
    hasContradiction?: boolean;
    contradictionDetails?: string[];
    retrievedCount?: number;
    confidenceThreshold?: number;
  };
}

const DEFAULT_CATEGORIES = [
  'Général',
  'Livraison',
  'Facturation & Paiements',
  'Retours & Remboursements',
  'Garanties & SAV',
  'Produits & Offres',
  'Procédures internes',
];

const STATUS_META: Record<string, { label: string; dot: string; text: string }> = {
  READY: { label: 'Indexé', dot: 'bg-emerald-500', text: 'text-emerald-700' },
  PENDING: { label: 'En file', dot: 'bg-amber-400', text: 'text-amber-700' },
  PROCESSING: { label: 'Extraction', dot: 'bg-amber-500', text: 'text-amber-700' },
  INDEXING: { label: 'Indexation', dot: 'bg-sky-500', text: 'text-sky-700' },
  FAILED: { label: 'Erreur', dot: 'bg-rose-500', text: 'text-rose-700' },
};

const TIER_LABELS: Record<string, string> = {
  VERY_RELEVANT: 'Très pertinent',
  PARTIALLY_RELEVANT: 'Partiellement pertinent',
  WEAK: 'Pertinence faible',
  NONE: 'Aucun passage pertinent',
};

function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function readErrorText(err: any): string | null {
  if (!err) return null;
  if (typeof err === 'string') return err;
  return err.message || err.code || null;
}

export default function KnowledgePage() {
  const { currentWorkspace, userRole } = useWorkspace();
  const workspaceId = currentWorkspace?.id;
  const canManage = ['OWNER', 'ADMIN', 'MANAGER'].includes(userRole);
  const canDelete = ['OWNER', 'ADMIN'].includes(userRole);

  const [activeView, setActiveView] = useState<'library' | 'search'>('library');

  // Library state
  const [ragEnabled, setRagEnabled] = useState<boolean>(true);
  const [sources, setSources] = useState<KnowledgeSourceItem[]>([]);
  const [categories, setCategories] = useState<string[]>(DEFAULT_CATEGORIES);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const limit = 15;
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters & sorting
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [sortBy, setSortBy] = useState('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Import panel
  const [showImport, setShowImport] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importName, setImportName] = useState('');
  const [importCategory, setImportCategory] = useState('Général');
  const [customCategory, setCustomCategory] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Source detail drawer
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailData, setDetailData] = useState<{
    source: KnowledgeSourceItem;
    activeChunkCount: number;
    jobs: KnowledgeJobItem[];
    chunksPreview: KnowledgeChunkPreview[];
  } | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('Général');
  const [savingMeta, setSavingMeta] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);

  // RAG test sandbox
  const [ragQuestion, setRagQuestion] = useState('');
  const [ragMode, setRagMode] = useState<'concise' | 'detailed'>('concise');
  const [ragQuerying, setRagQuerying] = useState(false);
  const [ragResult, setRagResult] = useState<RagTestResult | null>(null);
  const [ragError, setRagError] = useState<string | null>(null);

  const loadSources = useCallback(
    async (silent = false) => {
      if (!workspaceId) return;
      if (!silent) setLoading(true);
      try {
        const res = await workspaceApi.listKnowledgeSources(workspaceId, {
          status: filterStatus || undefined,
          type: filterType || undefined,
          category: filterCategory || undefined,
          search: search.trim() || undefined,
          sortBy,
          sortDir,
          page,
          limit,
        });
        setRagEnabled(res.ragEnabled !== false);
        setSources(Array.isArray(res.items) ? res.items : []);
        setTotal(typeof res.total === 'number' ? res.total : 0);
        if (Array.isArray(res.categories)) {
          setCategories(Array.from(new Set([...DEFAULT_CATEGORIES, ...res.categories])));
        }
      } catch (err: any) {
        if (!silent) {
          setFeedback({
            type: 'error',
            text: err?.message || 'Impossible de charger les sources documentaires.',
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [workspaceId, filterStatus, filterType, filterCategory, search, sortBy, sortDir, page]
  );

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  // Poll automatically ONLY when at least one source is actively pending/processing/indexing
  const hasInProgress = sources.some(
    (s) =>
      ['PENDING', 'PROCESSING', 'INDEXING'].includes(s.status) || Boolean(s.pendingVersion)
  );
  useEffect(() => {
    if (!hasInProgress || !ragEnabled) return;
    const timer = setInterval(() => {
      void loadSources(true);
    }, 4000);
    return () => clearInterval(timer);
  }, [hasInProgress, ragEnabled, loadSources]);

  const openSourceDetail = useCallback(
    async (sourceId: string) => {
      if (!workspaceId) return;
      setSelectedSourceId(sourceId);
      setDetailLoading(true);
      setConfirmDeleteId(null);
      try {
        const res = await workspaceApi.getKnowledgeSourceDetail(workspaceId, sourceId);
        setDetailData({
          source: res.source,
          activeChunkCount: res.activeChunkCount ?? 0,
          jobs: Array.isArray(res.jobs) ? res.jobs : [],
          chunksPreview: Array.isArray(res.chunksPreview) ? res.chunksPreview : [],
        });
        setEditName(res.source?.name || '');
        setEditCategory(res.source?.category || 'Général');
      } catch (err: any) {
        setFeedback({ type: 'error', text: err?.message || 'Impossible de charger le détail.' });
        setSelectedSourceId(null);
      } finally {
        setDetailLoading(false);
      }
    },
    [workspaceId]
  );

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !selectedFile || uploading) return;
    setUploading(true);
    setFeedback(null);
    const chosenCategory =
      importCategory === '__custom__' ? customCategory.trim() || 'Général' : importCategory;
    try {
      const res = await workspaceApi.uploadKnowledgeDocument(workspaceId, {
        file: selectedFile,
        name: importName.trim() || undefined,
        category: chosenCategory,
      });
      setFeedback({
        type: 'success',
        text: res.deduplicated
          ? 'Ce document existe déjà dans la base active (aucun doublon créé).'
          : 'Document reçu et mis en file d’indexation asynchrone.',
      });
      setSelectedFile(null);
      setImportName('');
      setCustomCategory('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setShowImport(false);
      setPage(1);
      await loadSources();
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Échec lors de l'importation du document.",
      });
    } finally {
      setUploading(false);
    }
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !selectedSourceId || savingMeta) return;
    setSavingMeta(true);
    try {
      await workspaceApi.updateKnowledgeSource(workspaceId, selectedSourceId, {
        name: editName.trim() || undefined,
        category: editCategory.trim() || 'Général',
      });
      setFeedback({ type: 'success', text: 'Métadonnées du document mises à jour.' });
      await Promise.all([loadSources(true), openSourceDetail(selectedSourceId)]);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Impossible de mettre à jour la source.' });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleReindexOrRetry = async (source: KnowledgeSourceItem, mode: 'reindex' | 'retry') => {
    if (!workspaceId || busySourceId) return;
    setBusySourceId(source.sourceId);
    setFeedback(null);
    try {
      if (mode === 'retry') {
        await workspaceApi.retryKnowledgeSource(workspaceId, source.sourceId);
        setFeedback({ type: 'success', text: `Traitement relancé pour « ${source.name} ».` });
      } else {
        await workspaceApi.reindexKnowledgeSource(workspaceId, source.sourceId);
        setFeedback({
          type: 'success',
          text: `Réindexation lancée pour « ${source.name} ». La version active reste utilisable pendant le traitement.`,
        });
      }
      await loadSources(true);
      if (selectedSourceId === source.sourceId) {
        await openSourceDetail(source.sourceId);
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Impossible de lancer le traitement.' });
    } finally {
      setBusySourceId(null);
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    if (!workspaceId || !canDelete || busySourceId) return;
    setBusySourceId(sourceId);
    setFeedback(null);
    try {
      await workspaceApi.deleteKnowledgeSource(workspaceId, sourceId);
      setFeedback({ type: 'success', text: 'Document et passages indexés supprimés.' });
      setConfirmDeleteId(null);
      if (selectedSourceId === sourceId) {
        setSelectedSourceId(null);
        setDetailData(null);
      }
      await loadSources();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Suppression impossible.' });
    } finally {
      setBusySourceId(null);
    }
  };

  const handleRagSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || !ragQuestion.trim() || ragQuerying) return;
    setRagQuerying(true);
    setRagError(null);
    setRagResult(null);
    try {
      const res = await workspaceApi.queryKnowledgeRag(workspaceId, {
        question: ragQuestion.trim(),
        responseMode: ragMode,
      });
      setRagResult(res as unknown as RagTestResult);
    } catch (err: any) {
      setRagError(err?.message || 'Erreur lors de la recherche documentaire.');
    } finally {
      setRagQuerying(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-4">
      {/* En-tête sobre aligné sur la charte Zalisk */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            role="tablist"
            aria-label="Vues Connaissances"
            className="inline-flex items-center p-0.5 rounded-xl bg-[#EAE8E1]/90 border border-[#0D1B3D]/8"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'library'}
              onClick={() => setActiveView('library')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeView === 'library'
                  ? 'bg-[#0D1B3D] text-white'
                  : 'text-slate-600 hover:text-[#0D1B3D]'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Bibliothèque ({total})</span>
            </button>
            {canManage && (
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'search'}
                onClick={() => setActiveView('search')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  activeView === 'search'
                    ? 'bg-[#0D1B3D] text-white'
                    : 'text-slate-600 hover:text-[#0D1B3D]'
                }`}
              >
                <Search className="w-3.5 h-3.5" />
                <span>Tester l&apos;assistant</span>
              </button>
            )}
          </div>

          <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-500">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                ragEnabled ? 'bg-[#16A34A]' : 'bg-amber-500'
              }`}
            />
            <span>{ragEnabled ? 'Assistant prêt' : 'Assistant en veille'}</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadSources()}
            title="Actualiser"
            className="h-8 w-8 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#FAFAF8] text-slate-600 flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {canManage && activeView === 'library' && (
            <button
              type="button"
              disabled={!ragEnabled}
              onClick={() => setShowImport((v) => !v)}
              className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Importer un document</span>
            </button>
          )}
        </div>
      </div>

      {!ragEnabled && (
        <div className="px-4 py-3 rounded-lg bg-[#FDF8EC] border border-[#F2E2B8] text-xs text-amber-950 flex items-start gap-2.5">
          <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <p>
            L&apos;indexation documentaire est actuellement en veille sur cet environnement. Activez l&apos;assistant pour importer, indexer et interroger les documents de{' '}
            <strong>{currentWorkspace?.name}</strong>.
          </p>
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

      {activeView === 'library' ? (
        <div className="space-y-4">
          {/* Panneau d'importation compact (PDF, DOCX, TXT) */}
          {showImport && canManage && (
            <form
              onSubmit={handleUploadSubmit}
              className="p-4 rounded-xl bg-white border border-[#E5E4DF] space-y-3"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold text-[#0D1B3D]">
                    Importer un document dans la base de connaissances
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Formats pris en charge : PDF (textuel), DOCX, TXT. Alimente automatiquement le Copilote après indexation.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="p-1 text-slate-400 hover:text-[#0D1B3D] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#0D1B3D] mb-1">
                    Fichier (PDF, DOCX, TXT) *
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    required
                    accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setSelectedFile(f);
                      if (f && !importName) {
                        setImportName(f.name.replace(/\.[^.]+$/, ''));
                      }
                    }}
                    className="w-full text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border file:border-[#E5E4DF] file:bg-[#FAFAF8] file:text-xs file:font-semibold file:text-[#0D1B3D] hover:file:bg-[#F3F2EE] cursor-pointer"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#0D1B3D] mb-1">
                    Titre du document
                  </label>
                  <input
                    type="text"
                    value={importName}
                    onChange={(e) => setImportName(e.target.value)}
                    placeholder="Ex: Conditions générales de retour"
                    maxLength={160}
                    className="w-full h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#0D1B3D] mb-1">
                    Catégorie / Service
                  </label>
                  <select
                    value={importCategory}
                    onChange={(e) => setImportCategory(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                  >
                    {categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                    <option value="__custom__">+ Autre catégorie…</option>
                  </select>
                </div>
              </div>

              {importCategory === '__custom__' && (
                <div className="max-w-sm">
                  <input
                    type="text"
                    value={customCategory}
                    onChange={(e) => setCustomCategory(e.target.value)}
                    placeholder="Nom de la nouvelle catégorie (ex: Logistique)"
                    maxLength={60}
                    className="w-full h-8 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="h-8 px-3 rounded-lg border border-[#E5E4DF] text-xs font-medium text-slate-600 hover:bg-[#FAFAF8] cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={!selectedFile || uploading}
                  className="h-8 px-3.5 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {uploading ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>{uploading ? 'Envoi en cours…' : 'Lancer l’indexation'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Barre de recherche & filtres */}
          <div className="p-3 rounded-xl bg-white border border-[#E5E4DF] flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Rechercher un document ou une catégorie…"
                className="w-full h-8 pl-8 pr-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
              />
            </div>

            <select
              value={filterCategory}
              onChange={(e) => {
                setFilterCategory(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par catégorie"
              className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
            >
              <option value="">Toutes catégories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={filterType}
              onChange={(e) => {
                setFilterType(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par format"
              className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
            >
              <option value="">Tous formats</option>
              <option value="PDF">PDF</option>
              <option value="DOCX">DOCX</option>
              <option value="TXT">TXT</option>
              <option value="URL">URL</option>
            </select>

            <select
              value={filterStatus}
              onChange={(e) => {
                setFilterStatus(e.target.value);
                setPage(1);
              }}
              aria-label="Filtrer par statut"
              className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
            >
              <option value="">Tous statuts</option>
              <option value="READY">Indexé</option>
              <option value="PENDING">En file</option>
              <option value="PROCESSING">Extraction</option>
              <option value="INDEXING">Indexation</option>
              <option value="FAILED">Erreur</option>
            </select>

            <select
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [field, dir] = e.target.value.split(':');
                setSortBy(field);
                setSortDir(dir as 'asc' | 'desc');
                setPage(1);
              }}
              aria-label="Trier les documents"
              className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
            >
              <option value="updatedAt:desc">Récemment modifiés</option>
              <option value="createdAt:desc">Plus récents</option>
              <option value="name:asc">Nom (A → Z)</option>
              <option value="status:asc">Statut</option>
            </select>
          </div>

          {/* Tableau dense et lisible des sources */}
          <div className="rounded-xl bg-white border border-[#E5E4DF] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#FAFAF8] border-b border-[#E5E4DF] text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                    <th className="py-2.5 px-4">Document</th>
                    <th className="py-2.5 px-3">Catégorie</th>
                    <th className="py-2.5 px-3">Format</th>
                    <th className="py-2.5 px-3">Statut</th>
                    <th className="py-2.5 px-3 text-right">Passages</th>
                    <th className="py-2.5 px-3">Mise à jour</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E4DF]">
                  {loading && sources.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        Chargement de la bibliothèque…
                      </td>
                    </tr>
                  ) : sources.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-500">
                        Aucun document trouvé pour ces critères.
                      </td>
                    </tr>
                  ) : (
                    sources.map((src) => {
                      const st = STATUS_META[src.status] || {
                        label: src.status,
                        dot: 'bg-slate-400',
                        text: 'text-slate-600',
                      };
                      const errText = readErrorText(src.error);
                      const isBusy = busySourceId === src.sourceId;

                      return (
                        <tr
                          key={src.sourceId}
                          onClick={() => openSourceDetail(src.sourceId)}
                          className={`hover:bg-[#FAFAF8] transition-colors cursor-pointer ${
                            selectedSourceId === src.sourceId ? 'bg-[#F3F2EE]/70' : ''
                          }`}
                        >
                          <td className="py-2.5 px-4 max-w-[280px]">
                            <div className="flex items-start gap-2 min-w-0">
                              <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                              <div className="min-w-0">
                                <p className="font-semibold text-[#0D1B3D] truncate">{src.name}</p>
                                {errText && (
                                  <p className="text-[11px] text-rose-600 truncate mt-0.5">
                                    {errText}
                                  </p>
                                )}
                                {src.pendingVersion && src.activeVersion > 0 && (
                                  <p className="text-[10.5px] text-sky-700 mt-0.5">
                                    Réindexation v{src.pendingVersion} en cours (v{src.activeVersion} active)
                                  </p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                            {src.category || 'Général'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {src.type}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 font-medium ${st.text}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                              <span>{st.label}</span>
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
                            {src.chunkCount ?? 0}
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 tabular-nums whitespace-nowrap">
                            {formatDate(src.updatedAt)}
                          </td>
                          <td
                            className="py-2.5 px-4 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openSourceDetail(src.sourceId)}
                                className="h-7 px-2 rounded-md border border-[#E5E4DF] bg-white hover:bg-[#F3F2EE] text-[11px] font-medium text-[#0D1B3D] cursor-pointer"
                              >
                                Détails
                              </button>
                              {canManage && src.status === 'FAILED' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleReindexOrRetry(src, 'retry')}
                                  title="Relancer le traitement"
                                  className="h-7 px-2 rounded-md border border-[#E5E4DF] bg-white hover:bg-[#F3F2EE] text-[11px] font-medium text-amber-800 cursor-pointer disabled:opacity-50"
                                >
                                  Relancer
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {total > limit && (
              <div className="px-4 py-2.5 border-t border-[#E5E4DF] bg-[#FAFAF8] flex items-center justify-between text-xs text-slate-500">
                <span>
                  Page {page} sur {totalPages} · {total} document(s)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-7 px-2 rounded-md border border-[#E5E4DF] bg-white hover:bg-[#F3F2EE] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Précédent</span>
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-7 px-2 rounded-md border border-[#E5E4DF] bg-white hover:bg-[#F3F2EE] disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Suivant</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Espace dédié de test RAG interne (jamais relié à un client) */
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-white border border-[#E5E4DF] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#0D1B3D]">
                  Tester l&apos;assistant sur vos documents
                </h2>
                <p className="text-xs text-slate-500">
                  Outil interne isolé sur les sources actives de <strong>{currentWorkspace?.name}</strong>. Aucun message n&apos;est envoyé à un client.
                </p>
              </div>
              <select
                value={ragMode}
                onChange={(e) => setRagMode(e.target.value as 'concise' | 'detailed')}
                aria-label="Format de réponse"
                className="h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
              >
                <option value="concise">Réponse concise</option>
                <option value="detailed">Réponse détaillée</option>
              </select>
            </div>

            <form onSubmit={handleRagSearchSubmit} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                required
                minLength={3}
                maxLength={1500}
                value={ragQuestion}
                onChange={(e) => setRagQuestion(e.target.value)}
                placeholder="Posez une question client type (ex: Quel est le délai de livraison ou de retour ?)"
                className="flex-1 h-9 px-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D]"
              />
              <button
                type="submit"
                disabled={ragQuerying || !ragEnabled}
                className="h-9 px-4 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {ragQuerying ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{ragQuerying ? 'Recherche…' : 'Tester la question'}</span>
              </button>
            </form>
          </div>

          {ragError && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{ragError}</span>
            </div>
          )}

          {ragResult && (
            <div className="rounded-xl bg-white border border-[#E5E4DF] divide-y divide-[#E5E4DF] text-xs">
              {/* Décision & Pertinence */}
              <div className="p-4 flex flex-wrap items-center justify-between gap-3 bg-[#FAFAF8]">
                <div className="flex items-center gap-2">
                  {ragResult.status === 'ANSWERED' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : ragResult.status === 'NEEDS_CLARIFICATION' ? (
                    <HelpCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  ) : (
                    <UserCheck className="w-4 h-4 text-amber-700 shrink-0" />
                  )}
                  <div>
                    <p className="font-bold text-[#0D1B3D]">
                      Décision :{' '}
                      {ragResult.status === 'ANSWERED'
                        ? 'Proposition prête'
                        : ragResult.status === 'NEEDS_CLARIFICATION'
                          ? 'Clarification nécessaire'
                          : ragResult.status === 'HUMAN_HANDOFF'
                            ? 'Intervention humaine requise'
                            : 'Moteur indisponible'}
                    </p>
                    <p className="text-[11px] text-slate-600">{ragResult.reason}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                  {ragResult.metrics?.relevanceTier && (
                    <span>
                      Pertinence :{' '}
                      <strong className="text-[#0D1B3D]">
                        {TIER_LABELS[ragResult.metrics.relevanceTier] || ragResult.metrics.relevanceTier}
                      </strong>
                    </span>
                  )}
                  {typeof ragResult.metrics?.confidenceThreshold === 'number' && (
                    <span>
                      Seuil appliqué :{' '}
                      <strong className="text-[#0D1B3D]">
                        {ragResult.metrics.confidenceThreshold.toFixed(2)}
                      </strong>
                    </span>
                  )}
                  {typeof ragResult.latencyMs === 'number' && (
                    <span className="tabular-nums">{ragResult.latencyMs} ms</span>
                  )}
                </div>
              </div>

              {/* Ambiguïtés / Contradictions détectées */}
              {(ragResult.metrics?.isAmbiguous ||
                ragResult.metrics?.missingPricing ||
                ragResult.metrics?.hasContradiction) && (
                <div className="px-4 py-3 bg-[#FDF8EC] text-amber-950 space-y-1">
                  <p className="font-semibold text-[11.5px]">Points de vigilance détectés</p>
                  {ragResult.metrics?.isAmbiguous && (
                    <p className="text-[11px]">• Question jugée ambiguë vis-à-vis des documents actifs.</p>
                  )}
                  {ragResult.metrics?.missingPricing && (
                    <p className="text-[11px]">• Demande tarifaire sans montant confirmé dans les sources.</p>
                  )}
                  {ragResult.metrics?.hasContradiction &&
                    (ragResult.metrics.contradictionDetails || []).map((c, i) => (
                      <p key={i} className="text-[11px]">
                        • {c}
                      </p>
                    ))}
                </div>
              )}

              {/* Réponse générée ou question de clarification */}
              <div className="p-4 space-y-1.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                  {ragResult.status === 'NEEDS_CLARIFICATION'
                    ? 'Question de clarification proposée'
                    : 'Proposition de réponse'}
                </span>
                {ragResult.answer ? (
                  <p className="text-xs text-[#0D1B3D] leading-relaxed whitespace-pre-wrap">
                    {ragResult.answer}
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 italic">
                    Aucune réponse générée (transfert recommandé vers un agent humain).
                  </p>
                )}
              </div>

              {/* Sources et passages retrouvés */}
              <div className="p-4 space-y-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Sources et extraits utilisés ({ragResult.sources.length})</span>
                </span>
                {ragResult.sources.length === 0 ? (
                  <p className="text-xs text-slate-400">Aucune source citée.</p>
                ) : (
                  <div className="space-y-2">
                    {ragResult.sources.map((s, idx) => (
                      <div
                        key={`${s.sourceId}-${idx}`}
                        className="p-3 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveView('library');
                              void openSourceDetail(s.sourceId);
                            }}
                            className="font-semibold text-[#0D1B3D] hover:underline text-left cursor-pointer"
                          >
                            {s.title}
                          </button>
                          <span className="text-[10.5px] text-slate-500">
                            {[
                              s.version ? `v${s.version}` : null,
                              s.pageNumber ? `p. ${s.pageNumber}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                        {s.excerpt && (
                          <p className="text-[11.5px] text-slate-600 leading-relaxed">{s.excerpt}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tiroir latéral de détail d'une source */}
      {selectedSourceId && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            onClick={() => setSelectedSourceId(null)}
            className="fixed inset-0 bg-[#0D1B3D]/25"
            aria-hidden="true"
          />
          <aside className="relative z-10 w-full max-w-lg bg-white border-l border-[#E5E4DF] h-full flex flex-col shadow-2xl">
            <div className="h-[52px] px-4 border-b border-[#E5E4DF] flex items-center justify-between shrink-0">
              <span className="text-xs font-bold uppercase tracking-wider text-[#0D1B3D]">
                Détails de la source
              </span>
              <button
                type="button"
                onClick={() => setSelectedSourceId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-[#0D1B3D] hover:bg-[#FAFAF8] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#E5E4DF] text-xs">
              {detailLoading || !detailData ? (
                <div className="p-6 flex items-center gap-2 text-slate-500">
                  <RefreshCw className="w-4 h-4 animate-spin text-[#0D1B3D]" />
                  <span>Chargement du document…</span>
                </div>
              ) : (
                <>
                  {/* Métadonnées & classement */}
                  <section className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-[#0D1B3D] break-words">
                          {detailData.source.name}
                        </h3>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {detailData.source.type} · {formatBytes(detailData.source.fileSize)} · Version active{' '}
                          <strong>v{detailData.source.activeVersion}</strong>
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-semibold shrink-0 ${
                          STATUS_META[detailData.source.status]?.text || 'text-slate-600'
                        }`}
                      >
                        {STATUS_META[detailData.source.status]?.label || detailData.source.status}
                      </span>
                    </div>

                    <dl className="grid grid-cols-2 gap-2 text-[11px] bg-[#FAFAF8] border border-[#E5E4DF] rounded-lg p-3">
                      <div>
                        <dt className="text-slate-400">Importé le</dt>
                        <dd className="text-[#0D1B3D] font-medium">
                          {formatDate(detailData.source.createdAt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Passages indexés</dt>
                        <dd className="text-[#0D1B3D] font-medium tabular-nums">
                          {detailData.activeChunkCount}
                        </dd>
                      </div>
                    </dl>

                    {readErrorText(detailData.source.error) && (
                      <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-900 text-[11px]">
                        <strong>Erreur :</strong> {readErrorText(detailData.source.error)}
                      </div>
                    )}

                    {canManage && (
                      <form onSubmit={handleSaveMetadata} className="space-y-2 pt-1">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Nom affiché
                          </label>
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            maxLength={160}
                            className="w-full h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
                          />
                        </div>
                        <div className="flex items-end gap-2">
                          <div className="flex-1">
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Catégorie / Service
                            </label>
                            <input
                              type="text"
                              list="zalisk-knowledge-categories"
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              maxLength={60}
                              className="w-full h-8 px-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D]"
                            />
                            <datalist id="zalisk-knowledge-categories">
                              {categories.map((c) => (
                                <option key={c} value={c} />
                              ))}
                            </datalist>
                          </div>
                          <button
                            type="submit"
                            disabled={savingMeta}
                            className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            Enregistrer
                          </button>
                        </div>
                      </form>
                    )}

                    {/* Actions réindexation & suppression avec confirmation */}
                    {canManage && (
                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        <button
                          type="button"
                          disabled={busySourceId === detailData.source.sourceId}
                          onClick={() =>
                            handleReindexOrRetry(
                              detailData.source,
                              detailData.source.status === 'FAILED' ? 'retry' : 'reindex'
                            )
                          }
                          className="h-8 px-3 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#FAFAF8] text-xs font-semibold text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>
                            {detailData.source.status === 'FAILED' ? 'Relancer' : 'Réindexer'}
                          </span>
                        </button>

                        {canDelete && (
                          confirmDeleteId === detailData.source.sourceId ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busySourceId === detailData.source.sourceId}
                                onClick={() => handleDeleteSource(detailData.source.sourceId)}
                                className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Confirmer suppression
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="h-8 px-2.5 rounded-lg border border-[#E5E4DF] text-xs text-slate-600 cursor-pointer"
                              >
                                Annuler
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(detailData.source.sourceId)}
                              className="h-8 px-3 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Supprimer</span>
                            </button>
                          )
                        )}
                      </div>
                    )}
                  </section>

                  {/* Extraits indexés */}
                  <section className="p-4 space-y-2.5">
                    <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                      Extraits indexés ({detailData.chunksPreview.length} affichés / {detailData.activeChunkCount})
                    </span>
                    {detailData.chunksPreview.length === 0 ? (
                      <p className="text-slate-400">Aucun passage actif indexé pour le moment.</p>
                    ) : (
                      <div className="space-y-2">
                        {detailData.chunksPreview.map((ch) => (
                          <div
                            key={`${ch.version}-${ch.chunkIndex}`}
                            className="p-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] space-y-1"
                          >
                            <div className="flex items-center justify-between text-[10.5px] text-slate-500">
                              <span className="font-semibold text-[#0D1B3D]">
                                Passage #{ch.chunkIndex + 1}
                                {ch.section ? ` · ${ch.section}` : ''}
                              </span>
                              {ch.pageNumber && <span>Page {ch.pageNumber}</span>}
                            </div>
                            <p className="text-[11px] text-slate-600 leading-relaxed whitespace-pre-wrap">
                              {ch.content.length > 360 ? `${ch.content.slice(0, 357)}…` : ch.content}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Historique des traitements */}
                  <section className="p-4 space-y-2">
                    <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                      Historique des traitements ({detailData.jobs.length})
                    </span>
                    {detailData.jobs.length === 0 ? (
                      <p className="text-slate-400">Aucun historique disponible.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {detailData.jobs.map((job) => (
                          <div
                            key={job.jobId}
                            className="p-2.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] flex items-start justify-between gap-2 text-[11px]"
                          >
                            <div>
                              <p className="font-semibold text-[#0D1B3D]">
                                v{job.targetVersion} · {job.status}
                                {typeof job.progress === 'number' ? ` (${job.progress}%)` : ''}
                              </p>
                              <p className="text-slate-500 text-[10.5px]">
                                {job.stage || 'INGESTION'} · {formatDate(job.updatedAt)}
                              </p>
                              {readErrorText(job.error) && (
                                <p className="text-rose-600 mt-0.5">{readErrorText(job.error)}</p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
