'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  Users,
  Search,
  Phone,
  Mail,
  MessageSquare,
  FolderKanban,
  RefreshCw,
  AlertCircle,
  ExternalLink,
  ChevronRight,
  Copy,
  Check,
  Clock,
  X,
  UserCheck,
  User,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { workspaceApi } from '@/lib/api';
import {
  DetailDrawer,
  EmptyState,
  MetricStrip,
  TabStrip,
} from '@/components/workspace/design-system';

interface RealCustomer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  conversationsCount: number;
  ticketsCount: number;
  lastInteraction: string;
  status: string;
  tags?: string[];
}

function isIdentifiedContact(c: RealCustomer): boolean {
  return Boolean((c.phone && c.phone.trim()) || (c.email && c.email.trim()));
}

function formatDateShort(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function CustomersPage() {
  const { currentWorkspace } = useWorkspace();
  const [customers, setCustomers] = useState<RealCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [identityFilter, setIdentityFilter] = useState<'ALL' | 'IDENTIFIED' | 'ANONYMOUS'>('ALL');
  const [selectedCustomer, setSelectedCustomer] = useState<RealCustomer | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const fetchCustomers = async () => {
    if (!currentWorkspace?.id) return;
    try {
      setError(null);
      const data = await workspaceApi.getCustomers(currentWorkspace.id);
      setCustomers(Array.isArray(data) ? data : []);
    } catch (err: any) {
      console.error('Failed to load customers:', err);
      setError(err?.message || 'Impossible de charger le répertoire clients.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchCustomers();
  }, [currentWorkspace?.id]);

  const handleRefresh = () => {
    setRefreshing(true);
    fetchCustomers();
  };

  const copyToClipboard = (text: string, fieldName: string) => {
    if (typeof navigator !== 'undefined') {
      navigator.clipboard?.writeText(text);
      setCopiedField(fieldName);
      setTimeout(() => setCopiedField(null), 1800);
    }
  };

  const identifiedCount = useMemo(
    () => customers.filter(isIdentifiedContact).length,
    [customers]
  );
  const anonymousCount = customers.length - identifiedCount;

  const filteredCustomers = useMemo(() => {
    return customers.filter((c) => {
      const identified = isIdentifiedContact(c);
      if (identityFilter === 'IDENTIFIED' && !identified) return false;
      if (identityFilter === 'ANONYMOUS' && identified) return false;

      if (!searchTerm.trim()) return true;
      const q = searchTerm.toLowerCase();
      return (
        (c.name && c.name.toLowerCase().includes(q)) ||
        (c.phone && c.phone.toLowerCase().includes(q)) ||
        (c.email && c.email.toLowerCase().includes(q))
      );
    });
  }, [customers, identityFilter, searchTerm]);

  const totalConversations = useMemo(
    () => customers.reduce((sum, c) => sum + (c.conversationsCount || 0), 0),
    [customers]
  );
  const totalTickets = useMemo(
    () => customers.reduce((sum, c) => sum + (c.ticketsCount || 0), 0),
    [customers]
  );

  return (
    <div className="space-y-4 select-none">
      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            className="px-2.5 py-1 rounded-md bg-rose-100 font-semibold hover:bg-rose-200 cursor-pointer"
          >
            Réessayer
          </button>
        </div>
      )}

      {/* Bandeau métriques Attio-style (filets propres, données 100% réelles) */}
      <MetricStrip
        items={[
          {
            label: 'Contacts répertoriés',
            value: loading ? '—' : customers.length,
            hint: `${identifiedCount} identifiés`,
            icon: <Users className="w-3.5 h-3.5" />,
          },
          {
            label: 'Contacts avec coordonnées',
            value: loading ? '—' : identifiedCount,
            tone: 'emerald',
            hint: `${anonymousCount} sans coordonnées`,
            icon: <UserCheck className="w-3.5 h-3.5" />,
          },
          {
            label: 'Conversations associées',
            value: loading ? '—' : totalConversations,
            icon: <MessageSquare className="w-3.5 h-3.5" />,
          },
          {
            label: 'Demandes rattachées',
            value: loading ? '—' : totalTickets,
            icon: <FolderKanban className="w-3.5 h-3.5" />,
          },
        ]}
      />

      {/* Barre d'outils Attio : filtres d'identification + recherche + actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <TabStrip
            activeId={identityFilter}
            onChange={(id) => setIdentityFilter(id as any)}
            tabs={[
              { id: 'ALL', label: 'Tous', count: customers.length },
              { id: 'IDENTIFIED', label: 'Identifiés', count: identifiedCount },
              { id: 'ANONYMOUS', label: 'Visiteurs anonymes', count: anonymousCount },
            ]}
          />

          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrer par nom, téléphone ou email…"
              className="w-full h-9 pl-8 pr-7 rounded-xl bg-white/95 border border-[#0D1B3D]/10 shadow-[0_1px_2px_rgba(13,27,61,0.04)] text-xs text-[#0D1B3D] placeholder:text-slate-400 focus:outline-none focus:border-[#0D1B3D]/35 focus:ring-2 focus:ring-[#0D1B3D]/10 transition-all"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                aria-label="Effacer la recherche"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#0D1B3D] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing || loading}
            className="h-8 px-2.5 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#FAFAF8] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-slate-400 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Actualiser</span>
          </button>

          {currentWorkspace?.slug && (
            <a
              href={`/entreprises/${currentWorkspace.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="h-8 px-3 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <span>Guichet public</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Table relationnelle dense avec élévation Apple/Attio */}
      {loading ? (
        <div className="rounded-2xl zalisk-surface divide-y divide-[#0D1B3D]/6">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="px-4 py-3.5 animate-pulse flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-slate-200 shrink-0" />
              <div className="flex-1 h-3.5 bg-slate-200 rounded w-1/3" />
              <div className="h-3 bg-slate-100 rounded w-1/4" />
            </div>
          ))}
        </div>
      ) : filteredCustomers.length === 0 ? (
        <EmptyState
          icon={Users}
          title={searchTerm ? 'Aucun contact trouvé' : 'Aucun contact répertorié'}
          description={
            searchTerm
              ? `Aucun résultat ne correspond à « ${searchTerm} ».`
              : "Les clients qui contactent votre guichet SAV apparaissent automatiquement ici, avec ou sans compte créé."
          }
          action={
            searchTerm ? (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setIdentityFilter('ALL');
                }}
                className="h-8 px-3 rounded-xl bg-white border border-[#0D1B3D]/12 hover:bg-[#FAFAF8] text-xs font-semibold text-[#0D1B3D] cursor-pointer"
              >
                Réinitialiser les filtres
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="rounded-2xl zalisk-surface overflow-hidden">
          {/* Desktop Spreadsheet Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#0D1B3D]/8 bg-[#F8F7F3]/90 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">
                  <th className="py-3 pl-5 pr-3">Contact</th>
                  <th className="py-3 px-3">Téléphone</th>
                  <th className="py-3 px-3">Email</th>
                  <th className="py-3 px-3">Identification</th>
                  <th className="py-3 px-3 text-right">Conversations</th>
                  <th className="py-3 px-3 text-right">Demandes</th>
                  <th className="py-3 px-3 text-right">Dernier échange</th>
                  <th className="py-3 pl-2 pr-5 w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0D1B3D]/6 text-xs">
                {filteredCustomers.map((c) => {
                  const identified = isIdentifiedContact(c);
                  const isSelected = selectedCustomer?.id === c.id;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedCustomer(c)}
                      className={`group transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#0D1B3D]/[0.05]' : 'hover:bg-[#F7F6F1]'
                      }`}
                    >
                      <td className="py-3 pl-5 pr-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className={`w-8 h-8 rounded-xl flex items-center justify-center text-[11.5px] font-bold shrink-0 ${
                              identified
                                ? 'bg-[#0D1B3D] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]'
                                : 'bg-[#F4F3EE] text-slate-600 border border-[#0D1B3D]/8'
                            }`}
                          >
                            {(c.name || 'V').charAt(0).toUpperCase()}
                          </div>
                          <span className="text-[13px] font-semibold text-[#0D1B3D] truncate max-w-[210px]">
                            {c.name || 'Visiteur Web'}
                          </span>
                        </div>
                      </td>

                      <td className="py-2.5 px-3 font-mono text-[11.5px] text-slate-600 whitespace-nowrap">
                        {c.phone || <span className="text-slate-300 font-sans">—</span>}
                      </td>

                      <td className="py-2.5 px-3 text-slate-600 truncate max-w-[200px]">
                        {c.email || <span className="text-slate-300">—</span>}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {identified ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#15803D]">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                            <span>Identifié</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                            <span>Visiteur anonyme</span>
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-right font-semibold text-[#0D1B3D] tabular-nums">
                        {c.conversationsCount || 0}
                      </td>

                      <td className="py-2.5 px-3 text-right text-slate-600 tabular-nums">
                        {c.ticketsCount || 0}
                      </td>

                      <td className="py-2.5 px-3 text-right text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateShort(c.lastInteraction)}
                      </td>

                      <td className="py-2.5 pl-2 pr-4 text-right">
                        <ChevronRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-[#0D1B3D] inline-block" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Compact List */}
          <div className="md:hidden divide-y divide-[#E5E4DF]/70">
            {filteredCustomers.map((c) => {
              const identified = isIdentifiedContact(c);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedCustomer(c)}
                  className="w-full text-left px-3.5 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                        identified ? 'bg-[#0D1B3D] text-white' : 'bg-[#F4F3EF] text-slate-600'
                      }`}
                    >
                      {(c.name || 'V').charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0D1B3D] truncate">{c.name}</p>
                      <p className="text-[11px] text-slate-500 truncate font-mono">
                        {c.phone || c.email || 'Visiteur sans coordonnées'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-[11px] font-semibold text-[#0D1B3D] tabular-nums">
                      {c.conversationsCount} éch.
                    </p>
                    <p className="text-[10px] text-slate-400 tabular-nums">
                      {formatDateShort(c.lastInteraction)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Fiche détaillée Attio-style via DetailDrawer (sections éditoriales sans cartes imbriquées) */}
      <DetailDrawer
        isOpen={Boolean(selectedCustomer)}
        onClose={() => setSelectedCustomer(null)}
        title={selectedCustomer?.name || 'Contact'}
        subtitle={
          selectedCustomer && isIdentifiedContact(selectedCustomer)
            ? 'Contact identifié'
            : 'Visiteur anonyme (sans compte requis)'
        }
        footer={
          selectedCustomer && (
            <div className="flex items-center gap-2">
              <Link
                href={`/app/conversations?search=${encodeURIComponent(
                  selectedCustomer.phone || selectedCustomer.email || selectedCustomer.name
                )}`}
                className="flex-1 h-8 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Voir les conversations</span>
              </Link>
              <Link
                href={`/app/tickets?search=${encodeURIComponent(
                  selectedCustomer.phone || selectedCustomer.email || selectedCustomer.name
                )}`}
                className="flex-1 h-8 rounded-lg bg-white border border-[#E5E4DF] hover:bg-[#FAFAF8] text-[#0D1B3D] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <FolderKanban className="w-3.5 h-3.5 text-slate-400" />
                <span>Voir les demandes</span>
              </Link>
            </div>
          )
        }
      >
        {selectedCustomer && (
          <>
            {/* Propriétés générales */}
            <section className="p-4 space-y-3 text-xs">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                Propriétés du contact
              </span>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    <span>Nom affiché</span>
                  </span>
                  <span className="font-semibold text-[#0D1B3D]">{selectedCustomer.name}</span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    <span>Téléphone</span>
                  </span>
                  {selectedCustomer.phone ? (
                    <div className="flex items-center gap-1.5">
                      <a
                        href={`tel:${selectedCustomer.phone}`}
                        className="font-mono font-medium text-[#0D1B3D] hover:underline"
                      >
                        {selectedCustomer.phone}
                      </a>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(selectedCustomer.phone!, 'phone')}
                        className="p-1 rounded hover:bg-[#F4F3EF] text-slate-400 hover:text-[#0D1B3D] cursor-pointer"
                        title="Copier le numéro"
                      >
                        {copiedField === 'phone' ? (
                          <Check className="w-3 h-3 text-[#15803D]" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  ) : (
                    <span className="text-slate-400">Non renseigné</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    <span>Email</span>
                  </span>
                  {selectedCustomer.email ? (
                    <div className="flex items-center gap-1.5 min-w-0">
                      <a
                        href={`mailto:${selectedCustomer.email}`}
                        className="font-medium text-[#0D1B3D] hover:underline truncate max-w-[190px]"
                      >
                        {selectedCustomer.email}
                      </a>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(selectedCustomer.email!, 'email')}
                        className="p-1 rounded hover:bg-[#F4F3EF] text-slate-400 hover:text-[#0D1B3D] cursor-pointer shrink-0"
                        title="Copier l'email"
                      >
                        {copiedField === 'email' ? (
                          <Check className="w-3 h-3 text-[#15803D]" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  ) : (
                    <span className="text-slate-400">Non renseigné</span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span>Dernière interaction</span>
                  </span>
                  <span className="font-medium text-[#0D1B3D] tabular-nums">
                    {formatDateShort(selectedCustomer.lastInteraction)}
                  </span>
                </div>
              </div>
            </section>

            {/* Activité relationnelle */}
            <section className="p-4 space-y-2.5 text-xs">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400 block">
                Relations enregistrées
              </span>
              <div className="grid grid-cols-2 divide-x divide-[#E5E4DF] rounded-lg border border-[#E5E4DF] bg-[#FAFAF8]">
                <div className="p-3">
                  <span className="text-[11px] text-slate-500 block">Conversations</span>
                  <span className="text-lg font-bold text-[#0D1B3D] tabular-nums">
                    {selectedCustomer.conversationsCount || 0}
                  </span>
                </div>
                <div className="p-3">
                  <span className="text-[11px] text-slate-500 block">Demandes SAV</span>
                  <span className="text-lg font-bold text-[#0D1B3D] tabular-nums">
                    {selectedCustomer.ticketsCount || 0}
                  </span>
                </div>
              </div>

              {!isIdentifiedContact(selectedCustomer) && (
                <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                  Ce visiteur a initié un échange sans renseigner de téléphone ni d&apos;email. Aucune création de compte n&apos;est requise pour discuter sur Zalisk.
                </p>
              )}
            </section>
          </>
        )}
      </DetailDrawer>
    </div>
  );
}
