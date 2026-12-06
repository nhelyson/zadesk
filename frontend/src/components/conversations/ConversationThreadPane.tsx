'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowDown,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  Info,
  Layers,
  Lock,
  Mail,
  MessageSquare,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Smile,
  User,
  UserCheck,
  X,
  Zap,
} from 'lucide-react';
import {
  AgentConversationItem,
  ConversationAttachment,
  ConversationReplyTo,
} from '@/types/workspace';

export interface PendingComposerAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  isImage: boolean;
  previewUrl?: string;
  dataBase64: string;
}

export interface ConversationThreadPaneProps {
  conversation: AgentConversationItem | null;
  loadingDetails: boolean;
  loadingOlderMessages: boolean;
  onLoadOlderMessages: () => void;
  onBackMobile: () => void;
  onOpenPulseForConv: () => void;
  showContextDrawer: boolean;
  onToggleContextDrawer: () => void;
  onUpdateStatus: (status: 'ACTIVE' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED') => void;
  onMarkUnread: () => void;
  onSendMessage: (payload: {
    content: string;
    isInternalNote: boolean;
    attachments?: Array<{ name: string; type: string; size?: number; dataBase64: string }>;
    replyTo?: ConversationReplyTo | null;
  }) => Promise<boolean>;
  sendingMessage: boolean;
  customerTyping: { isTyping: boolean; customerName?: string };
  onTypingChange: (isTyping: boolean) => void;
  onOpenCannedModal: () => void;
  injectedCannedSnippet: { id: number; text: string } | null;
  sendFeedback?: { type: 'success' | 'error'; text: string } | null;
  onDismissFeedback?: () => void;
}

const MAX_FILES = 5;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const QUICK_EMOJIS = ['👍', '🙏', '👋', '✅', '📦', '📄', '🔍', '⏳', '🎉', '😊', '🤝', '⚠️'];

function formatDateDayLabel(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  if (d.toDateString() === yesterday.toDateString()) return 'Hier';
  return d.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

function getFileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Impossible de lire ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function getAssigneeDisplay(agent: AgentConversationItem['assignedAgent']): string | null {
  if (!agent) return null;
  const direct = [agent.firstName, agent.lastName].filter(Boolean).join(' ').trim();
  if (direct) return direct;
  if (agent.user) {
    const nested = [agent.user.firstName, agent.user.lastName].filter(Boolean).join(' ').trim();
    if (nested) return nested;
    return agent.user.email || null;
  }
  return agent.email || null;
}

function getHeaderStatusInfo(status: string): { label: string; dotClass: string; textClass: string } {
  switch (status) {
    case 'WAITING_CUSTOMER':
      return { label: 'En attente client', dotClass: 'bg-amber-500', textClass: 'text-amber-700' };
    case 'RESOLVED':
    case 'CLOSED':
      return { label: 'Résolue', dotClass: 'bg-slate-400', textClass: 'text-slate-500' };
    default:
      return { label: 'Active', dotClass: 'bg-emerald-500', textClass: 'text-emerald-700' };
  }
}

export const ConversationThreadPane: React.FC<ConversationThreadPaneProps> = ({
  conversation,
  loadingDetails,
  loadingOlderMessages,
  onLoadOlderMessages,
  onBackMobile,
  onOpenPulseForConv,
  showContextDrawer,
  onToggleContextDrawer,
  onUpdateStatus,
  onMarkUnread,
  onSendMessage,
  sendingMessage,
  customerTyping,
  onTypingChange,
  onOpenCannedModal,
  injectedCannedSnippet,
  sendFeedback,
  onDismissFeedback,
}) => {
  const [composerText, setComposerText] = useState('');
  const [isInternalNote, setIsInternalNote] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PendingComposerAttachment[]>([]);
  const [replyTo, setReplyTo] = useState<ConversationReplyTo | null>(null);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [inThreadSearchOpen, setInThreadSearchOpen] = useState(false);
  const [inThreadSearch, setInThreadSearch] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevConvIdRef = useRef<string | null>(null);
  const prevMsgCountRef = useRef<number>(0);

  useEffect(() => {
    if (!conversation?.id) return;
    setReplyTo(null);
    setPendingAttachments([]);
    setComposerError(null);
    setInThreadSearch('');
    setInThreadSearchOpen(false);

    if (typeof window !== 'undefined') {
      try {
        const saved = window.sessionStorage.getItem(`zalisk:draft:${conversation.id}`) || '';
        setComposerText(saved);
      } catch {
        setComposerText('');
      }
    }
    prevMsgCountRef.current = 0;
  }, [conversation?.id]);

  useEffect(() => {
    if (!conversation?.id || typeof window === 'undefined') return;
    try {
      if (composerText) {
        window.sessionStorage.setItem(`zalisk:draft:${conversation.id}`, composerText);
      } else {
        window.sessionStorage.removeItem(`zalisk:draft:${conversation.id}`);
      }
    } catch {}
  }, [conversation?.id, composerText]);

  useEffect(() => {
    if (!injectedCannedSnippet?.text) return;
    setComposerText((prev) => (prev ? `${prev}\n${injectedCannedSnippet.text}` : injectedCannedSnippet.text));
    textareaRef.current?.focus();
  }, [injectedCannedSnippet]);

  useEffect(() => {
    const convId = conversation?.id || null;
    const count = conversation?.messages?.length || 0;
    const convChanged = convId !== prevConvIdRef.current;
    const newMessageAdded = count > prevMsgCountRef.current;

    if (convChanged || (newMessageAdded && !showScrollBottom)) {
      messagesEndRef.current?.scrollIntoView({ behavior: convChanged ? 'auto' : 'smooth' });
    }
    prevConvIdRef.current = convId;
    prevMsgCountRef.current = count;
  }, [conversation?.id, conversation?.messages?.length, customerTyping.isTyping, showScrollBottom]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distFromBottom > 180);
  };

  const handleCopyText = (id: string, text: string) => {
    if (!text || typeof navigator === 'undefined') return;
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedMsgId(id);
      setTimeout(() => setCopiedMsgId((cur) => (cur === id ? null : cur)), 1800);
    });
  };

  const handleAddFiles = async (fileList: FileList | File[]) => {
    setComposerError(null);
    const files = Array.from(fileList);
    if (files.length === 0) return;

    if (pendingAttachments.length + files.length > MAX_FILES) {
      setComposerError(`Maximum ${MAX_FILES} pièces jointes par message.`);
      return;
    }

    const nextItems: PendingComposerAttachment[] = [];
    for (const f of files) {
      const mime = (f.type || '').toLowerCase();
      if (!ALLOWED_MIME.has(mime)) {
        setComposerError(
          `Format non autorisé pour « ${f.name} » (PNG, JPG, WEBP, GIF, PDF, DOC/DOCX, XLS/XLSX, TXT).`
        );
        return;
      }
      if (f.size > MAX_FILE_BYTES) {
        setComposerError(`« ${f.name} » dépasse 4 Mo.`);
        return;
      }
      const dataBase64 = await readAsDataUrl(f);
      const isImage = mime.startsWith('image/');
      nextItems.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: f.name,
        type: mime,
        size: f.size,
        isImage,
        previewUrl: isImage ? dataBase64 : undefined,
        dataBase64,
      });
    }
    setPendingAttachments((prev) => [...prev, ...nextItems]);
  };

  const handleComposerChange = (val: string) => {
    setComposerText(val);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 140)}px`;
    }
    if (!isInternalNote && conversation?.myAccessLevel !== 'READ_ONLY') {
      onTypingChange(Boolean(val.trim()));
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!conversation || sendingMessage) return;
    if (conversation.myAccessLevel === 'READ_ONLY') return;

    const clean = composerText.trim();
    if (!clean && pendingAttachments.length === 0) return;

    onTypingChange(false);

    const ok = await onSendMessage({
      content: clean,
      isInternalNote,
      attachments:
        pendingAttachments.length > 0
          ? pendingAttachments.map((a) => ({
              name: a.name,
              type: a.type,
              size: a.size,
              dataBase64: a.dataBase64,
            }))
          : undefined,
      replyTo,
    });

    if (ok) {
      setComposerText('');
      setPendingAttachments([]);
      setReplyTo(null);
      setComposerError(null);
      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.removeItem(`zalisk:draft:${conversation.id}`);
        } catch {}
      }
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
  };

  const visibleMessages = useMemo(() => {
    const msgs = conversation?.messages || [];
    if (!inThreadSearch.trim()) return msgs;
    const q = inThreadSearch.trim().toLowerCase();
    return msgs.filter(
      (m) =>
        (m.content || '').toLowerCase().includes(q) ||
        (m.senderName || '').toLowerCase().includes(q)
    );
  }, [conversation?.messages, inThreadSearch]);

  if (!conversation) {
    return (
      <section className="flex-1 h-full flex flex-col items-center justify-center bg-[#F9F8F5] p-8 text-center">
        <div className="w-12 h-12 rounded-full bg-white border border-[#E5E4DF] flex items-center justify-center text-[#0D1B3D] mb-3">
          <MessageSquare className="w-5 h-5" />
        </div>
        <h3 className="text-sm font-bold text-[#0D1B3D]">Sélectionnez une conversation</h3>
        <p className="text-xs text-slate-500 max-w-sm mt-1 leading-relaxed">
          Choisissez une discussion à gauche ou passez en mode <strong>Pulse</strong> pour suivre les demandes en direct.
        </p>
      </section>
    );
  }

  const isReadOnly = conversation.myAccessLevel === 'READ_ONLY';
  const assigneeName = getAssigneeDisplay(conversation.assignedAgent);
  const statusInfo = getHeaderStatusInfo(conversation.status);

  return (
    <section
      className="flex-1 flex flex-col h-full min-h-0 min-w-0 bg-[#F9F8F5] relative"
      onDragOver={(e) => {
        if (isReadOnly) return;
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setIsDragging(false);
      }}
      onDrop={(e) => {
        if (isReadOnly) return;
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) {
          handleAddFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* En-tête conversation continu (h-[52px] aligné avec Zone C) */}
      <header className="h-[52px] px-3 sm:px-4 bg-white border-b border-[#E5E4DF] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="md:hidden w-8 h-8 -ml-1 rounded-lg text-slate-500 hover:text-[#0D1B3D] hover:bg-[#F3F2EE] flex items-center justify-center cursor-pointer shrink-0"
            aria-label="Retour aux conversations"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="relative shrink-0">
            <div className="w-8 h-8 rounded-full bg-[#0D1B3D] text-white flex items-center justify-center text-xs font-bold">
              {(conversation.customerName || 'C').charAt(0).toUpperCase()}
            </div>
            {customerTyping.isTyping && (
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-500 border-2 border-white animate-pulse" />
            )}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[13.5px] font-bold text-[#0D1B3D] truncate">
                {conversation.customerName}
              </h2>
              <span className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${statusInfo.textClass}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dotClass}`} />
                <span className="hidden sm:inline">{statusInfo.label}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
              {customerTyping.isTyping ? (
                <span className="text-emerald-700 font-semibold">Le client écrit…</span>
              ) : (
                <>
                  {conversation.customerPhone && (
                    <span className="font-mono text-slate-500 inline-flex items-center gap-1">
                      <Phone className="w-2.5 h-2.5 text-slate-400" />
                      {conversation.customerPhone}
                    </span>
                  )}
                  {!conversation.customerPhone && conversation.customerEmail && (
                    <span className="truncate">{conversation.customerEmail}</span>
                  )}
                  {assigneeName && (
                    <span className="hidden sm:inline-flex items-center gap-1 text-slate-500">
                      <span>·</span>
                      <UserCheck className="w-3 h-3 text-slate-400" />
                      <span className="truncate max-w-[130px]">{assigneeName}</span>
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Barre d'actions sobre */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              setInThreadSearchOpen((v) => !v);
              setInThreadSearch('');
            }}
            title="Rechercher dans ce fil"
            aria-label="Rechercher dans ce fil"
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
              inThreadSearchOpen
                ? 'bg-[#0D1B3D] text-white'
                : 'text-slate-500 hover:text-[#0D1B3D] hover:bg-[#FAFAF8]'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onMarkUnread}
            title="Marquer comme non lue"
            aria-label="Marquer comme non lue"
            className="hidden sm:flex w-8 h-8 rounded-lg items-center justify-center text-slate-500 hover:text-[#0D1B3D] hover:bg-[#FAFAF8] transition-colors cursor-pointer"
          >
            <Mail className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onOpenPulseForConv}
            title="Voir dans Pulse"
            className="hidden md:inline-flex h-8 px-2.5 rounded-lg border border-[#E5E4DF] bg-white text-xs font-medium text-[#0D1B3D] hover:bg-[#FAFAF8] items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-slate-500" />
            <span>Pulse</span>
          </button>

          {!isReadOnly && (
            <>
              {conversation.status !== 'RESOLVED' && conversation.status !== 'CLOSED' ? (
                <>
                  {conversation.status !== 'WAITING_CUSTOMER' && (
                    <button
                      type="button"
                      onClick={() => onUpdateStatus('WAITING_CUSTOMER')}
                      title="Passer en attente client"
                      className="hidden xl:inline-flex h-8 px-2.5 rounded-lg border border-[#E5E4DF] bg-white text-xs font-medium text-slate-700 hover:bg-[#FAFAF8] items-center gap-1 transition-colors cursor-pointer"
                    >
                      <Clock className="w-3.5 h-3.5 text-amber-600" />
                      <span>En attente</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onUpdateStatus('RESOLVED')}
                    className="h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Résoudre</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onUpdateStatus('ACTIVE')}
                  className="h-8 px-2.5 rounded-lg border border-[#E5E4DF] bg-white hover:bg-[#FAFAF8] text-[#0D1B3D] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Réouvrir</span>
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onToggleContextDrawer}
            aria-label="Afficher ou masquer le dossier client"
            className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              showContextDrawer
                ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                : 'bg-white text-[#0D1B3D] border-[#E5E4DF] hover:bg-[#FAFAF8]'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Dossier</span>
          </button>
        </div>
      </header>

      {/* Recherche intra-fil */}
      {inThreadSearchOpen && (
        <div className="px-4 py-2 bg-white border-b border-[#E5E4DF] flex items-center gap-2 shrink-0">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            type="text"
            autoFocus
            value={inThreadSearch}
            onChange={(e) => setInThreadSearch(e.target.value)}
            placeholder="Filtrer les messages dans cette conversation…"
            className="flex-1 text-xs text-[#0D1B3D] placeholder:text-slate-400 bg-transparent focus:outline-none"
          />
          {inThreadSearch && (
            <span className="text-[11px] text-slate-400 tabular-nums">
              {visibleMessages.length} résultat(s)
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setInThreadSearch('');
              setInThreadSearchOpen(false);
            }}
            className="p-1 text-slate-400 hover:text-[#0D1B3D] cursor-pointer"
            aria-label="Fermer la recherche"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Feedback discret */}
      {sendFeedback && (
        <div
          className={`px-4 py-1.5 text-xs font-medium flex items-center justify-between border-b shrink-0 ${
            sendFeedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          <span>{sendFeedback.text}</span>
          {onDismissFeedback && (
            <button type="button" onClick={onDismissFeedback} className="cursor-pointer p-0.5">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Historique des messages pleine hauteur */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 lg:px-8 py-4 space-y-1.5"
      >
        {conversation.hasMoreMessages && (
          <div className="flex justify-center pb-3">
            <button
              type="button"
              disabled={loadingOlderMessages}
              onClick={onLoadOlderMessages}
              className="px-3 py-1 rounded-full bg-white border border-[#E5E4DF] hover:bg-[#F3F2EE] text-xs font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {loadingOlderMessages ? (
                <RefreshCw className="w-3 h-3 animate-spin" />
              ) : (
                <Plus className="w-3 h-3" />
              )}
              <span>Charger les messages plus anciens</span>
            </button>
          </div>
        )}

        {loadingDetails && visibleMessages.length === 0 ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-400">
            <RefreshCw className="w-4 h-4 animate-spin text-[#0D1B3D]" />
            <span>Chargement du fil…</span>
          </div>
        ) : visibleMessages.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-400">
            {inThreadSearch
              ? 'Aucun message ne correspond à ce terme.'
              : 'Aucun message dans cette conversation.'}
          </div>
        ) : (
          visibleMessages.map((msg, idx) => {
            const prev = idx > 0 ? visibleMessages[idx - 1] : null;
            const dayLabel = formatDateDayLabel(msg.createdAt);
            const prevDayLabel = prev ? formatDateDayLabel(prev.createdAt) : null;
            const showDayDivider = dayLabel && dayLabel !== prevDayLabel;

            const isCustomer = msg.senderType === 'CUSTOMER';
            const isAi = msg.senderType === 'AI';
            const prevMs = prev ? new Date(prev.createdAt).getTime() : 0;
            const currMs = new Date(msg.createdAt).getTime();
            const isGroupedWithPrev =
              Boolean(prev) &&
              !showDayDivider &&
              !msg.isInternalNote &&
              !prev?.isInternalNote &&
              prev?.senderType === msg.senderType &&
              (prev?.senderName || '') === (msg.senderName || '') &&
              currMs - prevMs < 3 * 60 * 1000;

            const attachments: ConversationAttachment[] = Array.isArray(msg.attachments)
              ? msg.attachments
              : [];

            return (
              <React.Fragment key={msg.id}>
                {showDayDivider && (
                  <div className="flex items-center justify-center my-4">
                    <span className="px-3 py-0.5 rounded-full bg-white border border-[#E5E4DF] text-[11px] font-medium text-slate-500 capitalize">
                      {dayLabel}
                    </span>
                  </div>
                )}

                {msg.isInternalNote ? (
                  <div className="flex justify-center my-2.5">
                    <div className="w-full max-w-2xl px-3.5 py-2.5 rounded-xl bg-[#FDF8EC] border border-[#F2E2B8] border-l-[3px] border-l-amber-600 text-amber-950 space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-amber-900">
                        <span className="flex items-center gap-1.5">
                          <Lock className="w-3 h-3 text-amber-700" />
                          <span>Note interne · {msg.senderName || 'Équipe SAV'}</span>
                        </span>
                        <span className="text-[11px] text-amber-700/80 tabular-nums font-normal">
                          {new Date(msg.createdAt).toLocaleTimeString('fr-FR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      {msg.content && (
                        <p className="text-xs leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                      )}
                      {attachments.length > 0 && (
                        <div className="pt-1 flex flex-wrap gap-2">
                          {attachments.map((att) => (
                            <a
                              key={att.id || att.fileName}
                              href={att.url || '#'}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-amber-200 text-xs font-medium text-amber-950 hover:bg-amber-50"
                            >
                              <Paperclip className="w-3 h-3" />
                              <span className="truncate max-w-[180px]">{att.name}</span>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    className={`group flex flex-col ${isCustomer ? 'items-start' : 'items-end'} ${
                      isGroupedWithPrev ? 'mt-0.5' : 'mt-3'
                    }`}
                  >
                    {!isGroupedWithPrev && (
                      <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] text-slate-400">
                        {isCustomer ? (
                          <User className="w-3 h-3 text-slate-400" />
                        ) : isAi ? (
                          <Bot className="w-3 h-3 text-slate-500" />
                        ) : null}
                        <span className="font-medium text-slate-600">
                          {msg.senderName || (isCustomer ? conversation.customerName : isAi ? 'Assistant IA' : 'Conseiller')}
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {new Date(msg.createdAt).toLocaleTimeString('fr-FR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    )}

                    <div
                      className={`flex items-end gap-1.5 max-w-[85%] sm:max-w-[74%] xl:max-w-[66%] ${
                        isCustomer ? 'flex-row' : 'flex-row-reverse'
                      }`}
                    >
                      <div
                        className={`px-3.5 py-2 rounded-2xl text-[13.5px] leading-relaxed ${
                          isCustomer
                            ? 'bg-white text-[#0D1B3D] border border-[#E5E4DF] rounded-bl-sm'
                            : isAi
                            ? 'bg-[#F0EFEA] text-[#0D1B3D] border border-[#E5E4DF] rounded-br-sm'
                            : 'bg-[#0D1B3D] text-white rounded-br-sm'
                        }`}
                      >
                        {msg.replyTo && (
                          <div
                            className={`mb-2 px-2.5 py-1.5 rounded-lg border-l-2 text-[11px] ${
                              isCustomer || isAi
                                ? 'bg-[#FAFAF8] border-[#0D1B3D] text-slate-700'
                                : 'bg-white/10 border-white/60 text-white/90'
                            }`}
                          >
                            <p className="font-semibold truncate">{msg.replyTo.senderName}</p>
                            <p className="truncate opacity-80">{msg.replyTo.preview}</p>
                          </div>
                        )}

                        {msg.content && (
                          <p className="whitespace-pre-line break-words">{msg.content}</p>
                        )}

                        {attachments.length > 0 && (
                          <div className={`${msg.content ? 'mt-2' : ''} space-y-2`}>
                            {attachments.some((a) => a.isImage) && (
                              <div className="grid grid-cols-2 gap-1.5">
                                {attachments
                                  .filter((a) => a.isImage)
                                  .map((att) => (
                                    <button
                                      key={att.id || att.fileName}
                                      type="button"
                                      onClick={() =>
                                        att.url && setLightboxImage({ url: att.url, name: att.name })
                                      }
                                      className="block rounded-lg overflow-hidden border border-black/10 bg-black/5 max-w-[200px] cursor-pointer hover:opacity-95"
                                    >
                                      {att.url ? (
                                        <img
                                          src={att.url}
                                          alt={att.name}
                                          className="w-full h-28 object-cover"
                                        />
                                      ) : (
                                        <div className="h-20 px-3 flex items-center justify-center text-xs">
                                          {att.name}
                                        </div>
                                      )}
                                    </button>
                                  ))}
                              </div>
                            )}

                            {attachments
                              .filter((a) => !a.isImage)
                              .map((att) => (
                                <a
                                  key={att.id || att.fileName}
                                  href={att.url || '#'}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  download={att.name}
                                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                                    isCustomer || isAi
                                      ? 'bg-[#FAFAF8] border-[#E5E4DF] text-[#0D1B3D] hover:bg-[#F3F2EE]'
                                      : 'bg-white/10 border-white/20 text-white hover:bg-white/20'
                                  }`}
                                >
                                  <FileText className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate flex-1">{att.name}</span>
                                  <span className="text-[10px] opacity-75 shrink-0 tabular-nums">
                                    {getFileSizeLabel(att.size || 0)}
                                  </span>
                                  <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                                </a>
                              ))}
                          </div>
                        )}

                        {!isCustomer && !isAi && (
                          <div className="flex items-center justify-end gap-1 mt-1 text-[10px] opacity-70 tabular-nums">
                            {isGroupedWithPrev && (
                              <span>
                                {new Date(msg.createdAt).toLocaleTimeString('fr-FR', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                                {' · '}
                              </span>
                            )}
                            <Check className="w-3 h-3" />
                            <span>{msg.id.startsWith('opt-') ? 'Envoi…' : 'Envoyé'}</span>
                          </div>
                        )}
                      </div>

                      {/* Actions rapides sur la bulle */}
                      <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-0.5 pb-1 shrink-0">
                        {!isReadOnly && (
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTo({
                                id: msg.id,
                                senderName:
                                  msg.senderName ||
                                  (isCustomer ? conversation.customerName : 'Conseiller'),
                                preview: msg.content || (attachments.length ? 'Pièce jointe' : ''),
                              });
                              textareaRef.current?.focus();
                            }}
                            title="Répondre à ce message"
                            aria-label="Répondre à ce message"
                            className="p-1 rounded-md bg-white border border-[#E5E4DF] text-slate-500 hover:text-[#0D1B3D] cursor-pointer"
                          >
                            <CornerUpLeft className="w-3 h-3" />
                          </button>
                        )}
                        {msg.content && (
                          <button
                            type="button"
                            onClick={() => handleCopyText(msg.id, msg.content)}
                            title={copiedMsgId === msg.id ? 'Copié !' : 'Copier'}
                            aria-label="Copier le texte"
                            className="p-1 rounded-md bg-white border border-[#E5E4DF] text-slate-500 hover:text-[#0D1B3D] cursor-pointer"
                          >
                            {copiedMsgId === msg.id ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </React.Fragment>
            );
          })
        )}

        {/* Indicateur client écrit */}
        {customerTyping.isTyping && (
          <div className="flex items-start pt-2">
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl rounded-bl-sm bg-white border border-[#E5E4DF] text-xs text-slate-600">
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.25s]" />
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.12s]" />
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce" />
              </span>
              <span className="font-medium text-emerald-800">Le client écrit…</span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Bouton retour en bas */}
      {showScrollBottom && (
        <button
          type="button"
          onClick={() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
          className="absolute bottom-28 right-5 z-20 w-9 h-9 rounded-full bg-white border border-[#E5E4DF] shadow-sm flex items-center justify-center text-[#0D1B3D] hover:bg-[#FAFAF8] cursor-pointer"
          title="Derniers messages"
          aria-label="Descendre en bas du fil"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}

      {/* Zone de dépôt */}
      {isDragging && !isReadOnly && (
        <div className="absolute inset-3 z-30 rounded-xl bg-white/95 border-2 border-dashed border-[#0D1B3D] flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-1">
            <Paperclip className="w-5 h-5 text-[#0D1B3D] mx-auto" />
            <p className="text-xs font-semibold text-[#0D1B3D]">
              Déposez vos images ou documents ici (max 4 Mo)
            </p>
          </div>
        </div>
      )}

      {/* Compositeur ancré pleine largeur */}
      <footer
        className="bg-white border-t border-[#E5E4DF] px-3 sm:px-4 py-2.5 shrink-0"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
      >
        {isReadOnly ? (
          <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              Partage en <strong>lecture seule</strong> : vous ne pouvez pas répondre sur ce dossier.
            </span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setIsInternalNote(false)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    !isInternalNote
                      ? 'bg-[#0D1B3D] text-white'
                      : 'text-slate-600 hover:bg-[#FAFAF8]'
                  }`}
                >
                  Réponse client
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsInternalNote(true);
                    onTypingChange(false);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                    isInternalNote
                      ? 'bg-amber-100 text-amber-950 font-semibold border border-amber-300'
                      : 'text-slate-600 hover:bg-[#FAFAF8]'
                  }`}
                >
                  <Lock className="w-3 h-3" />
                  <span>Note interne</span>
                </button>
              </div>

              <button
                type="button"
                onClick={onOpenCannedModal}
                className="px-2.5 py-1 rounded-md text-xs font-medium text-[#0D1B3D] bg-[#FAFAF8] hover:bg-[#F3F2EE] border border-[#E5E4DF] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                <span>Réponses types</span>
              </button>
            </div>

            {composerError && (
              <div className="px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between">
                <span>{composerError}</span>
                <button type="button" onClick={() => setComposerError(null)} className="cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {replyTo && (
              <div className="px-3 py-1.5 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] flex items-center justify-between gap-2 text-xs">
                <div className="border-l-2 border-l-[#0D1B3D] pl-2 min-w-0">
                  <p className="font-semibold text-[#0D1B3D] truncate">
                    Répondre à {replyTo.senderName}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate">{replyTo.preview}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyTo(null)}
                  className="p-1 text-slate-400 hover:text-[#0D1B3D] cursor-pointer shrink-0"
                  aria-label="Annuler la citation"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {pendingAttachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center gap-2 px-2 py-1 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-xs"
                  >
                    {att.isImage && att.previewUrl ? (
                      <img
                        src={att.previewUrl}
                        alt={att.name}
                        className="w-6 h-6 rounded object-cover"
                      />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    )}
                    <span className="truncate max-w-[130px] font-medium text-[#0D1B3D] text-[11px]">
                      {att.name}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((p) => p.id !== att.id))
                      }
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      aria-label={`Retirer ${att.name}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div
              className={`relative flex items-end gap-1.5 rounded-xl border px-2 py-1.5 transition-colors ${
                isInternalNote
                  ? 'bg-[#FFFCF5] border-amber-300 focus-within:border-amber-600'
                  : 'bg-[#FAFAF8] border-[#E5E4DF] focus-within:border-[#0D1B3D] focus-within:bg-white'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.doc,.docx,.xls,.xlsx,.txt"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    handleAddFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Joindre un fichier"
                aria-label="Joindre un fichier"
                className="w-8 h-8 rounded-lg text-slate-500 hover:text-[#0D1B3D] hover:bg-black/5 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setEmojiOpen((v) => !v)}
                  title="Insérer un emoji"
                  aria-label="Insérer un emoji"
                  className="w-8 h-8 rounded-lg text-slate-500 hover:text-[#0D1B3D] hover:bg-black/5 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Smile className="w-4 h-4" />
                </button>
                {emojiOpen && (
                  <div className="absolute bottom-10 left-0 z-30 p-2 rounded-xl bg-white border border-[#E5E4DF] shadow-lg grid grid-cols-6 gap-1 w-48">
                    {QUICK_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => {
                          handleComposerChange(`${composerText}${em}`);
                          setEmojiOpen(false);
                          textareaRef.current?.focus();
                        }}
                        className="h-7 rounded hover:bg-[#F3F2EE] text-base flex items-center justify-center cursor-pointer"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <textarea
                ref={textareaRef}
                rows={1}
                value={composerText}
                onChange={(e) => handleComposerChange(e.target.value)}
                onBlur={() => onTypingChange(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                onPaste={(e) => {
                  if (e.clipboardData.files?.length) {
                    e.preventDefault();
                    handleAddFiles(e.clipboardData.files);
                  }
                }}
                placeholder={
                  isInternalNote
                    ? "Note interne visible uniquement par l'équipe…"
                    : 'Écrire une réponse (Entrée pour envoyer)…'
                }
                className="flex-1 bg-transparent py-1.5 px-1 text-base sm:text-[13px] text-[#0D1B3D] placeholder:text-slate-400 resize-none outline-none max-h-36 min-h-[34px] leading-relaxed"
              />

              <button
                type="submit"
                disabled={
                  sendingMessage || (!composerText.trim() && pendingAttachments.length === 0)
                }
                className={`h-8 px-3 rounded-lg text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-opacity disabled:opacity-30 cursor-pointer ${
                  isInternalNote ? 'bg-amber-700 hover:bg-amber-800' : 'bg-[#0D1B3D] hover:bg-[#152C61]'
                }`}
              >
                {sendingMessage ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">
                  {isInternalNote ? 'Noter' : 'Envoyer'}
                </span>
              </button>
            </div>
          </form>
        )}
      </footer>

      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-[70] bg-black/80 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-3xl max-h-[90vh] flex flex-col items-center gap-2"
          >
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              className="self-end p-2 rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
              aria-label="Fermer l'image"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={lightboxImage.url}
              alt={lightboxImage.name}
              className="max-h-[80vh] max-w-full rounded-lg object-contain shadow-2xl"
            />
            <span className="text-xs text-white/80">{lightboxImage.name}</span>
          </div>
        </div>
      )}
    </section>
  );
};
