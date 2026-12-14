'use client';

import React, { useState, useRef, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { AiRichMessage } from '@/components/chat/AiRichMessage';
import {
  ArrowLeft,
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  Layers,
  Lock,
  Mail,
  MessageSquare,
  MoreHorizontal,
  PanelRight,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  Smile,
  Sparkles,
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
  onOpenCopilotPanel?: () => void;
  copilotActive?: boolean;
  hasCopilotSignal?: boolean;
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
  isEmptyWorkspace?: boolean;
  workspaceSlug?: string;
  workspaceName?: string;
  canConfigure?: boolean;
  workspaceAutonomyMode?: 'COPILOT' | 'CONTROLLED_AUTOMATION' | 'ADVANCED_AUTONOMY';
  onToggleAiPause?: (paused: boolean) => void;
  aiPauseBusy?: boolean;
  onTakeOverConversation?: () => void;
  onAcceptHandoffProposal?: () => void;
  onDeclineHandoffProposal?: () => void;
  onProposeConversationHandoff?: () => void;
  supervisionBusy?: boolean;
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
      return { label: 'En attente', dotClass: 'bg-amber-500', textClass: 'text-[#713F12]' };
    case 'RESOLVED':
    case 'CLOSED':
      return { label: 'Résolue', dotClass: 'bg-[#9CA3AF]', textClass: 'text-[#6B7280]' };
    default:
      return { label: 'Ouverte', dotClass: 'bg-[#047857]', textClass: 'text-[#047857]' };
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
  onOpenCopilotPanel,
  copilotActive = false,
  hasCopilotSignal = false,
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
  isEmptyWorkspace = false,
  workspaceSlug,
  workspaceName,
  canConfigure = false,
  workspaceAutonomyMode = 'COPILOT',
  onToggleAiPause,
  aiPauseBusy = false,
  onTakeOverConversation,
  onAcceptHandoffProposal,
  onDeclineHandoffProposal,
  onProposeConversationHandoff,
  supervisionBusy = false,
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
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [showStructuredBrief, setShowStructuredBrief] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const prevConvIdRef = useRef<string | null>(null);
  const prevMsgCountRef = useRef<number>(0);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!conversation?.id) return;
    setReplyTo(null);
    setPendingAttachments([]);
    setComposerError(null);
    setInThreadSearch('');
    setInThreadSearchOpen(false);
    setMoreMenuOpen(false);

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
    setComposerText((prev) =>
      prev ? `${prev}\n${injectedCannedSnippet.text}` : injectedCannedSnippet.text
    );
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
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 150)}px`;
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
    if (isEmptyWorkspace && canConfigure) {
      const publicPath = workspaceSlug ? `/entreprises/${workspaceSlug}` : null;
      return (
        <section className="flex-1 h-full overflow-y-auto bg-[#FAFAF8] p-6 sm:p-10 flex items-center justify-center">
          <div className="w-full max-w-lg bg-white border border-[#E5E5E0] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E5E5E0]">
              <h3 className="font-display text-[16px] font-semibold text-[#0D1B3D] tracking-[-0.015em]">
                {workspaceName
                  ? `${workspaceName} est prêt à recevoir vos clients`
                  : 'Votre boîte de réception est prête'}
              </h3>
              <p className="text-[12.5px] text-[#4B5563] mt-1 leading-relaxed">
                Les échanges envoyés depuis votre guichet public apparaîtront ici en temps réel, avec le Copilote IA et l&apos;historique client.
              </p>
            </div>

            <div className="divide-y divide-[#E5E5E0] text-xs">
              {publicPath && (
                <a
                  href={publicPath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition-colors group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-7 h-7 rounded-md bg-[#0D1B3D] text-white flex items-center justify-center shrink-0">
                      <ExternalLink className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="font-medium text-[#0D1B3D] group-hover:underline">
                        Ouvrir et tester votre guichet public
                      </div>
                      <div className="text-[11px] font-mono text-[#6B7280] truncate">
                        {publicPath}
                      </div>
                    </div>
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-[#6B7280] group-hover:text-[#0D1B3D] shrink-0" />
                </a>
              )}

              <Link
                href="/app/knowledge"
                className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition-colors group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 h-7 rounded-md bg-[#F3F3EF] border border-[#E5E5E0] text-[#0D1B3D] flex items-center justify-center shrink-0">
                    <BookOpen className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="font-medium text-[#0D1B3D] group-hover:underline">
                      Importer vos documents dans Connaissances
                    </div>
                    <div className="text-[11px] text-[#6B7280] truncate">
                      Tarifs, conditions de retour, procédures SAV pour alimenter l&apos;assistant
                    </div>
                  </div>
                </div>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#6B7280] group-hover:text-[#0D1B3D] shrink-0" />
              </Link>

              <Link
                href="/app/agents"
                className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition-colors group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 h-7 rounded-md bg-[#F3F3EF] border border-[#E5E5E0] text-[#0D1B3D] flex items-center justify-center shrink-0">
                    <UserCheck className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="font-medium text-[#0D1B3D] group-hover:underline">
                      Inviter votre équipe SAV
                    </div>
                    <div className="text-[11px] text-[#6B7280] truncate">
                      Conseillers, rôles, capacités et routage par compétences
                    </div>
                  </div>
                </div>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#6B7280] group-hover:text-[#0D1B3D] shrink-0" />
              </Link>

              <Link
                href="/app/settings"
                className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition-colors group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 h-7 rounded-md bg-[#F3F3EF] border border-[#E5E5E0] text-[#0D1B3D] flex items-center justify-center shrink-0">
                    <Settings className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="font-medium text-[#0D1B3D] group-hover:underline">
                      Personnaliser la page entreprise et les horaires
                    </div>
                    <div className="text-[11px] text-[#6B7280] truncate">
                      Logo, charte, coordonnées et réponses rapides
                    </div>
                  </div>
                </div>
                <ArrowUpRight className="w-3.5 h-3.5 text-[#6B7280] group-hover:text-[#0D1B3D] shrink-0" />
              </Link>
            </div>
          </div>
        </section>
      );
    }

    return (
      <section className="flex-1 h-full flex flex-col items-center justify-center bg-white p-8 text-center">
        <div className="w-10 h-10 rounded-md bg-[#FAFAF8] border border-[#E5E5E0] flex items-center justify-center text-[#0D1B3D] mb-3">
          <MessageSquare className="w-4 h-4" />
        </div>
        <h3 className="font-display text-[15px] font-semibold text-[#0D1B3D]">
          {isEmptyWorkspace ? 'Aucune conversation pour le moment' : 'Sélectionnez une conversation'}
        </h3>
        <p className="text-[12.5px] text-[#6B7280] max-w-sm mt-1 leading-relaxed">
          {isEmptyWorkspace
            ? 'Dès qu’un client vous écrit depuis votre guichet public, son échange apparaît ici en temps réel.'
            : 'Choisissez un dossier dans la liste de gauche ou explorez la carte Pulse.'}
        </p>
      </section>
    );
  }

  const isReadOnly = conversation.myAccessLevel === 'READ_ONLY';
  const assigneeName = getAssigneeDisplay(conversation.assignedAgent);
  const statusInfo = getHeaderStatusInfo(conversation.status);
  const ticketRef = conversation.ticket?.reference || conversation.tickets?.[0]?.reference;

  return (
    <section
      className="flex-1 flex flex-col h-full min-h-0 min-w-0 bg-white relative"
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
      {/* En-tête de fil sobre façon Stitch */}
      <header className="h-[54px] px-4 sm:px-5 bg-[#FBFBFA] border-b border-[#E5E5E0] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="md:hidden w-8 h-8 -ml-1 rounded-md text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center justify-center cursor-pointer shrink-0"
            aria-label="Retour aux conversations"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-display text-[15.5px] font-semibold text-[#0D1B3D] tracking-[-0.015em] truncate">
                {conversation.customerName}
              </h2>
              {ticketRef && (
                <span className="hidden sm:inline-block font-mono text-[11px] font-medium text-[#4B5563] bg-[#F3F3EF] border border-[#E5E5E0] px-1.5 py-0.5 rounded shrink-0">
                  {ticketRef}
                </span>
              )}
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${statusInfo.textClass}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dotClass}`} />
                <span className="hidden sm:inline">{statusInfo.label}</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-[11.5px] text-[#6B7280] truncate">
              {customerTyping.isTyping ? (
                <span className="text-[#047857] font-medium">Le client écrit…</span>
              ) : (
                <>
                  {conversation.customerEmail && (
                    <span className="truncate">{conversation.customerEmail}</span>
                  )}
                  {!conversation.customerEmail && conversation.customerPhone && (
                    <span className="font-mono inline-flex items-center gap-1">
                      <Phone className="w-2.5 h-2.5 text-[#6B7280]" />
                      {conversation.customerPhone}
                    </span>
                  )}
                  {assigneeName && (
                    <span className="hidden sm:inline-flex items-center gap-1 text-[#4B5563]">
                      {(conversation.customerEmail || conversation.customerPhone) && (
                        <span className="text-[#D1D1CA]">·</span>
                      )}
                      <span>{assigneeName}</span>
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Actions hiérarchisées : IA auto, Résoudre (Emerald), Copilote, Menu +, Toggle Dossier */}
        <div className="flex items-center gap-1.5 shrink-0">
          {!isReadOnly &&
            workspaceAutonomyMode === 'CONTROLLED_AUTOMATION' &&
            onToggleAiPause &&
            conversation.aiSupervision?.canSuspendAi !== false &&
            conversation.status !== 'RESOLVED' &&
            conversation.status !== 'CLOSED' && (
              <button
                type="button"
                disabled={aiPauseBusy}
                onClick={() => onToggleAiPause(!conversation.aiPaused)}
                title={
                  conversation.aiPaused
                    ? "L'assistant est en pause sur ce fil — cliquer pour réactiver l'envoi automatique"
                    : "L'assistant répond automatiquement sur ce fil — cliquer pour suspendre"
                }
                className={`h-8 px-2.5 rounded-md border text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                  conversation.aiPaused
                    ? 'bg-[#FEFCE8] border-[#E5DFB0] text-[#713F12] hover:bg-amber-100/70'
                    : 'bg-[#ECFDF5] border-[#D1FAE5] text-[#047857] hover:bg-emerald-100/70'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    conversation.aiPaused ? 'bg-amber-500' : 'bg-[#047857]'
                  }`}
                />
                <span className="hidden lg:inline">
                  {conversation.aiPaused ? 'IA en pause' : 'IA active'}
                </span>
              </button>
            )}

          {!isReadOnly && (
            <>
              {conversation.status !== 'RESOLVED' && conversation.status !== 'CLOSED' ? (
                <button
                  type="button"
                  onClick={() => onUpdateStatus('RESOLVED')}
                  className="h-8 px-3 rounded-md bg-[#047857] hover:bg-[#065F46] text-white text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Résoudre</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onUpdateStatus('ACTIVE')}
                  className="h-8 px-3 rounded-md border border-[#D1D1CA] bg-white hover:bg-[#F3F3EF] text-[#0D1B3D] text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Réouvrir</span>
                </button>
              )}
            </>
          )}

          {onOpenCopilotPanel && (
            <button
              type="button"
              onClick={onOpenCopilotPanel}
              aria-label="Ouvrir le Copilote IA"
              className={`h-8 px-2.5 rounded-md border text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                showContextDrawer && copilotActive
                  ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                  : 'bg-white text-[#0D1B3D] border-[#D1D1CA] hover:bg-[#F3F3EF]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Copilote</span>
              {hasCopilotSignal && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#047857] shrink-0" />
              )}
            </button>
          )}

          {/* Menu actions secondaires (Recherche intra-fil, En attente, Non lue, Pulse) */}
          <div className="relative" ref={moreMenuRef}>
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              aria-label="Autres actions"
              aria-expanded={moreMenuOpen}
              className={`w-8 h-8 rounded-md border flex items-center justify-center transition-colors cursor-pointer ${
                moreMenuOpen || inThreadSearchOpen
                  ? 'bg-[#EDF0F7] border-[#D1D1CA] text-[#0D1B3D]'
                  : 'bg-white border-[#E5E5E0] text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F3F3EF]'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-52 rounded-lg bg-white border border-[#E5E5E0] shadow-lg py-1 z-40 text-[12px]">
                <button
                  type="button"
                  onClick={() => {
                    setInThreadSearchOpen((v) => !v);
                    setInThreadSearch('');
                    setMoreMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center gap-2 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5 text-[#6B7280]" />
                  <span>Rechercher dans le fil</span>
                </button>

                {!isReadOnly &&
                  conversation.status !== 'WAITING_CUSTOMER' &&
                  conversation.status !== 'RESOLVED' &&
                  conversation.status !== 'CLOSED' && (
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateStatus('WAITING_CUSTOMER');
                        setMoreMenuOpen(false);
                      }}
                      className="w-full px-3 py-2 text-left text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center gap-2 cursor-pointer"
                    >
                      <Clock className="w-3.5 h-3.5 text-amber-600" />
                      <span>Passer en attente client</span>
                    </button>
                  )}

                <button
                  type="button"
                  onClick={() => {
                    onMarkUnread();
                    setMoreMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center gap-2 cursor-pointer"
                >
                  <Mail className="w-3.5 h-3.5 text-[#6B7280]" />
                  <span>Marquer comme non lue</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onOpenPulseForConv();
                    setMoreMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center gap-2 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5 text-[#6B7280]" />
                  <span>Voir dans la vue Pulse</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleContextDrawer}
            title={
              showContextDrawer && !copilotActive
                ? 'Masquer le panneau contextuel'
                : 'Afficher le panneau contextuel'
            }
            aria-label="Afficher ou masquer le dossier client"
            className={`w-8 h-8 rounded-md border flex items-center justify-center transition-colors cursor-pointer ${
              showContextDrawer && !copilotActive
                ? 'bg-[#EDF0F7] border-[#0D1B3D]/25 text-[#0D1B3D]'
                : 'bg-white border-[#E5E5E0] text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F3F3EF]'
            }`}
          >
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Bandeau opérationnel de supervision IA & coordination humaine (sobre, dense, sans bruit) */}
      {(() => {
        const sup = conversation.aiSupervision;
        if (!sup) return null;
        const shouldRenderBar =
          sup.state === 'AI_ACTIVE' ||
          sup.state === 'HANDOFF_PROPOSED' ||
          sup.state === 'WAITING_ASSIGNMENT' ||
          sup.state === 'AI_PAUSED' ||
          Boolean(sup.structuredSummary);
        if (!shouldRenderBar) return null;

        const brief = sup.structuredSummary || null;
        const barTone =
          sup.state === 'HANDOFF_PROPOSED' || sup.state === 'WAITING_ASSIGNMENT'
            ? 'bg-[#FFFBEB] border-[#F3E2B8] text-[#78350F]'
            : sup.state === 'AI_ACTIVE'
            ? 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0D1B3D]'
            : 'bg-[#FBFBFA] border-[#E5E5E0] text-[#374151]';

        return (
          <div className={`border-b shrink-0 ${barTone}`}>
            <div className="px-4 sm:px-5 py-2 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {sup.state === 'AI_ACTIVE' ? (
                  <Bot className="w-3.5 h-3.5 text-[#047857] shrink-0" />
                ) : sup.state === 'HANDOFF_PROPOSED' || sup.state === 'WAITING_ASSIGNMENT' ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                ) : (
                  <UserCheck className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
                )}

                <div className="min-w-0 text-[12px] leading-snug">
                  {sup.isProposedToMe ? (
                    <span>
                      <strong className="font-semibold">Vous êtes pressenti pour reprendre cette conversation</strong>
                      {sup.handoffReasonLabel ? ` — ${sup.handoffReasonLabel}` : ''}
                    </span>
                  ) : sup.state === 'HANDOFF_PROPOSED' ? (
                    <span>
                      <strong className="font-semibold">
                        Pressenti : {sup.proposedAgent?.name || 'Conseiller'}
                      </strong>
                      {' · En attente d’acceptation'}
                      {sup.handoffReasonLabel ? ` — ${sup.handoffReasonLabel}` : ''}
                    </span>
                  ) : sup.state === 'WAITING_ASSIGNMENT' ? (
                    <span>
                      <strong className="font-semibold">En attente d’affectation</strong>
                      {' · Aucun conseiller libre actuellement'}
                      {sup.handoffReasonLabel ? ` — ${sup.handoffReasonLabel}` : ''}
                    </span>
                  ) : sup.state === 'AI_ACTIVE' ? (
                    <span>
                      <strong className="font-semibold">Conversation traitée par l’IA</strong>
                      {isReadOnly && !sup.canTakeOver
                        ? ' · Consultation en lecture seule (l’IA continue de répondre)'
                        : ' · Prise en charge autonome en cours'}
                    </span>
                  ) : sup.state === 'HUMAN_ASSIGNED' && sup.humanTakeover?.byUserName ? (
                    <span>
                      <strong className="font-semibold">Prise en charge humaine</strong>
                      {` · ${sup.humanTakeover.byUserName}`}
                    </span>
                  ) : (
                    <span>
                      <strong className="font-semibold">Traitement IA suspendu</strong>
                      {sup.handoffReasonLabel ? ` — ${sup.handoffReasonLabel}` : ''}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                {brief && (
                  <button
                    type="button"
                    onClick={() => setShowStructuredBrief((v) => !v)}
                    className="h-7 px-2.5 rounded-md bg-white border border-[#D1D1CA] hover:border-[#0D1B3D]/35 text-[11.5px] font-medium text-[#0D1B3D] transition-colors cursor-pointer"
                  >
                    {showStructuredBrief ? 'Masquer le résumé' : 'Résumé de transfert'}
                  </button>
                )}

                {sup.canAcceptOrDeclineProposal && onAcceptHandoffProposal && onDeclineHandoffProposal && (
                  <>
                    <button
                      type="button"
                      disabled={supervisionBusy}
                      onClick={onAcceptHandoffProposal}
                      className="h-7 px-2.5 rounded-md bg-[#0D1B3D] hover:bg-[#162854] text-white text-[11.5px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Accepter la reprise
                    </button>
                    <button
                      type="button"
                      disabled={supervisionBusy}
                      onClick={onDeclineHandoffProposal}
                      className="h-7 px-2.5 rounded-md bg-white border border-[#D1D1CA] hover:border-[#0D1B3D]/35 text-[11.5px] font-medium text-[#4B5563] hover:text-[#0D1B3D] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Décliner
                    </button>
                  </>
                )}

                {!sup.canAcceptOrDeclineProposal && sup.canTakeOver && onTakeOverConversation && (
                  <button
                    type="button"
                    disabled={supervisionBusy}
                    onClick={onTakeOverConversation}
                    className="h-7 px-2.5 rounded-md bg-[#0D1B3D] hover:bg-[#162854] text-white text-[11.5px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Prendre la main
                  </button>
                )}

                {sup.state === 'WAITING_ASSIGNMENT' && canConfigure && onProposeConversationHandoff && (
                  <button
                    type="button"
                    disabled={supervisionBusy}
                    onClick={onProposeConversationHandoff}
                    className="h-7 px-2.5 rounded-md bg-white border border-[#D1D1CA] hover:border-[#0D1B3D]/35 text-[11.5px] font-medium text-[#0D1B3D] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Rechercher un conseiller
                  </button>
                )}
              </div>
            </div>

            {showStructuredBrief && brief && (
              <div className="px-4 sm:px-5 pb-3 pt-2 border-t border-black/5 bg-white/85 text-[11.5px] text-[#374151] grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2">
                <div>
                  <span className="font-semibold text-[#0D1B3D]">Motif initial : </span>
                  <span>{brief.initialReason}</span>
                </div>
                <div>
                  <span className="font-semibold text-[#0D1B3D]">Problème exprimé (client) : </span>
                  <span>{brief.customerProblem}</span>
                </div>
                {brief.confirmedFacts.length > 0 && (
                  <div>
                    <span className="font-semibold text-[#047857]">Faits confirmés (Entreprise / Connaissances) : </span>
                    <span>{brief.confirmedFacts.join(' · ')}</span>
                  </div>
                )}
                {brief.customerStatements.length > 0 && (
                  <div>
                    <span className="font-semibold text-[#0D1B3D]">Éléments fournis par le client : </span>
                    <span>{brief.customerStatements.join(' · ')}</span>
                  </div>
                )}
                {brief.attachmentFindings.length > 0 && (
                  <div>
                    <span className="font-semibold text-[#0D1B3D]">Pièces jointes : </span>
                    <span>
                      {brief.attachmentFindings
                        .map((a) => `${a.fileName} (${a.documentType}) — ${a.summary}`)
                        .join(' ; ')}
                    </span>
                  </div>
                )}
                {brief.missingInfo.length > 0 && (
                  <div>
                    <span className="font-semibold text-[#9A3412]">Informations manquantes : </span>
                    <span>{brief.missingInfo.join(' · ')}</span>
                  </div>
                )}
                {brief.aiHypotheses.length > 0 && (
                  <div>
                    <span className="font-semibold text-slate-600">Hypothèses IA (non vérifiées) : </span>
                    <span>{brief.aiHypotheses.join(' · ')}</span>
                  </div>
                )}
                <div className="md:col-span-2 pt-1 border-t border-[#E5E5E0]">
                  <span className="font-semibold text-[#0D1B3D]">Action recommandée : </span>
                  <span>{brief.recommendedAction}</span>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Recherche intra-fil */}
      {inThreadSearchOpen && (
        <div className="px-5 py-2 bg-[#FAFAF8] border-b border-[#E5E5E0] flex items-center gap-2 shrink-0">
          <Search className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
          <input
            type="text"
            autoFocus
            value={inThreadSearch}
            onChange={(e) => setInThreadSearch(e.target.value)}
            placeholder="Filtrer les messages dans cette conversation…"
            className="flex-1 text-[12.5px] text-[#0D1B3D] placeholder:text-[#6B7280] bg-transparent focus:outline-none"
          />
          {inThreadSearch && (
            <span className="text-[11px] text-[#6B7280] tabular-nums">
              {visibleMessages.length} résultat(s)
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setInThreadSearch('');
              setInThreadSearchOpen(false);
            }}
            className="p-1 text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
            aria-label="Fermer la recherche"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Feedback discret */}
      {sendFeedback && (
        <div
          className={`px-5 py-1.5 text-[12px] font-medium flex items-center justify-between border-b shrink-0 ${
            sendFeedback.type === 'success'
              ? 'bg-[#ECFDF5] text-[#047857] border-[#D1FAE5]'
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

      {/* Historique des messages spacieux */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-7 lg:px-9 py-5 space-y-2 bg-white"
      >
        {conversation.hasMoreMessages && (
          <div className="flex justify-center pb-3">
            <button
              type="button"
              disabled={loadingOlderMessages}
              onClick={onLoadOlderMessages}
              className="px-3 py-1 rounded-md bg-[#FAFAF8] border border-[#E5E5E0] hover:bg-[#F3F3EF] text-[12px] font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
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
          <div className="py-16 flex items-center justify-center gap-2 text-[12.5px] text-[#6B7280]">
            <RefreshCw className="w-4 h-4 animate-spin text-[#0D1B3D]" />
            <span>Chargement du fil…</span>
          </div>
        ) : visibleMessages.length === 0 ? (
          <div className="py-16 text-center text-[12.5px] text-[#6B7280]">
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
                  <div className="flex items-center gap-3 my-5">
                    <div className="flex-1 h-px bg-[#E5E5E0]" />
                    <span className="text-[11px] font-medium text-[#6B7280] capitalize">
                      {dayLabel}
                    </span>
                    <div className="flex-1 h-px bg-[#E5E5E0]" />
                  </div>
                )}

                {msg.isInternalNote ? (
                  <div className="flex justify-center my-3">
                    <div
                      className={`w-full max-w-2xl px-4 py-3 rounded-lg border space-y-1.5 ${
                        isAi
                          ? 'bg-[#F5F6FA] border-[#D7DCE8] border-l-[3px] border-l-[#0D1B3D] text-[#0D1B3D]'
                          : 'bg-[#FEFCE8] border-[#E5DFB0] text-[#713F12]'
                      }`}
                    >
                      <div
                        className={`flex items-center justify-between text-[11.5px] font-semibold ${
                          isAi ? 'text-[#0D1B3D]' : 'text-[#713F12]'
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          {isAi ? (
                            <Sparkles className="w-3.5 h-3.5 text-[#0D1B3D]" />
                          ) : (
                            <Lock className="w-3 h-3 text-[#713F12]" />
                          )}
                          <span>
                            {isAi
                              ? 'Résumé de transfert IA · Interne (invisible pour le client)'
                              : `Note interne · ${msg.senderName || 'Équipe SAV'}`}
                          </span>
                        </span>
                        <span
                          className={`text-[11px] tabular-nums font-normal ${
                            isAi ? 'text-[#6B7280]' : 'text-[#713F12]/75'
                          }`}
                        >
                          {new Date(msg.createdAt).toLocaleTimeString('fr-FR', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      {msg.content && (
                        <p className="text-[13px] leading-relaxed whitespace-pre-wrap">
                          {msg.content}
                        </p>
                      )}
                      {attachments.length > 0 && (
                        <div className="pt-1 flex flex-wrap gap-2">
                          {attachments.map((att) => (
                            <a
                              key={att.id || att.fileName}
                              href={att.url || '#'}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-[#E5DFB0] text-xs font-medium text-[#713F12] hover:bg-[#FAFAF8]"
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
                      isGroupedWithPrev ? 'mt-0.5' : 'mt-3.5'
                    }`}
                  >
                    {!isGroupedWithPrev && (
                      <div className="flex items-center gap-1.5 mb-1 px-0.5 text-[11px] text-[#6B7280]">
                        {isCustomer ? (
                          <User className="w-3 h-3 text-[#6B7280]" />
                        ) : isAi ? (
                          <Bot className="w-3 h-3 text-[#0D1B3D]" />
                        ) : null}
                        <span className="font-medium text-[#0D1B3D]">
                          {msg.senderName ||
                            (isCustomer
                              ? conversation.customerName
                              : isAi
                              ? 'Assistant Zalisk'
                              : 'Conseiller')}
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
                      className={`flex items-end gap-1.5 max-w-[85%] sm:max-w-[76%] xl:max-w-[68%] ${
                        isCustomer ? 'flex-row' : 'flex-row-reverse'
                      }`}
                    >
                      <div
                        className={`px-4 py-2.5 rounded-lg text-[13.5px] leading-relaxed ${
                          isCustomer
                            ? 'bg-[#FAFAF8] text-[#0D1B3D] border border-[#E5E5E0]'
                            : isAi
                            ? 'bg-[#EDF0F7] text-[#0D1B3D] border border-[#D8DFEE]'
                            : 'bg-[#0D1B3D] text-[#FAFAF8]'
                        }`}
                      >
                        {msg.replyTo && (
                          <div
                            className={`mb-2 px-2.5 py-1.5 rounded border-l-2 text-[11.5px] ${
                              isCustomer || isAi
                                ? 'bg-white border-[#0D1B3D] text-[#4B5563]'
                                : 'bg-white/10 border-white/60 text-white/90'
                            }`}
                          >
                            <p className="font-semibold truncate">{msg.replyTo.senderName}</p>
                            <p className="truncate opacity-80">{msg.replyTo.preview}</p>
                          </div>
                        )}

                        {msg.content &&
                          (isAi ? (
                            <AiRichMessage content={msg.content} />
                          ) : (
                            <p className="whitespace-pre-line break-words">{msg.content}</p>
                          ))}

                        {attachments.length > 0 && (
                          <div className={`${msg.content ? 'mt-2.5' : ''} space-y-2`}>
                            {attachments.some((a) => a.isImage) && (
                              <div className="grid grid-cols-2 gap-1.5">
                                {attachments
                                  .filter((a) => a.isImage)
                                  .map((att) => (
                                    <button
                                      key={att.id || att.fileName}
                                      type="button"
                                      onClick={() =>
                                        att.url &&
                                        setLightboxImage({ url: att.url, name: att.name })
                                      }
                                      className="block rounded-md overflow-hidden border border-black/10 bg-black/5 max-w-[200px] cursor-pointer hover:opacity-95"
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
                                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors ${
                                    isCustomer || isAi
                                      ? 'bg-white border-[#E5E5E0] text-[#0D1B3D] hover:bg-[#F3F3EF]'
                                      : 'bg-white/10 border-white/20 text-white hover:bg-white/20'
                                  }`}
                                >
                                  <FileText className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate flex-1">{att.name}</span>
                                  <span className="text-[10.5px] opacity-75 shrink-0 tabular-nums">
                                    {getFileSizeLabel(att.size || 0)}
                                  </span>
                                  <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                                </a>
                              ))}
                          </div>
                        )}

                        {!isCustomer && !isAi && (
                          <div className="flex items-center justify-end gap-1 mt-1 text-[10.5px] opacity-70 tabular-nums">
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
                                preview:
                                  msg.content || (attachments.length ? 'Pièce jointe' : ''),
                              });
                              textareaRef.current?.focus();
                            }}
                            title="Répondre à ce message"
                            aria-label="Répondre à ce message"
                            className="p-1 rounded bg-white border border-[#E5E5E0] text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
                          >
                            <CornerUpLeft className="w-3 h-3" />
                          </button>
                        )}
                        {msg.content && (
                          <button
                            type="button"
                            onClick={() => handleCopyText(msg.id, msg.content)}
                            title={copiedMsgId === msg.id ? 'Copié' : 'Copier'}
                            aria-label="Copier le texte"
                            className="p-1 rounded bg-white border border-[#E5E5E0] text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
                          >
                            {copiedMsgId === msg.id ? (
                              <Check className="w-3 h-3 text-[#047857]" />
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
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#FAFAF8] border border-[#E5E5E0] text-xs text-[#4B5563]">
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-[#047857] animate-bounce [animation-delay:-0.25s]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#047857] animate-bounce [animation-delay:-0.12s]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#047857] animate-bounce" />
              </span>
              <span className="font-medium text-[#047857]">Le client écrit…</span>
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
          className="absolute bottom-36 right-6 z-20 w-8 h-8 rounded-md bg-white border border-[#D1D1CA] shadow-sm flex items-center justify-center text-[#0D1B3D] hover:bg-[#FAFAF8] cursor-pointer"
          title="Derniers messages"
          aria-label="Descendre en bas du fil"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}

      {/* Zone de dépôt fichiers */}
      {isDragging && !isReadOnly && (
        <div className="absolute inset-4 z-30 rounded-lg bg-white/95 border-2 border-dashed border-[#0D1B3D] flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-1">
            <Paperclip className="w-5 h-5 text-[#0D1B3D] mx-auto" />
            <p className="text-xs font-semibold text-[#0D1B3D]">
              Déposez vos images ou documents ici (max 4 Mo)
            </p>
          </div>
        </div>
      )}

      {/* Compositeur professionnel unifié (façon Stitch / Intercom) */}
      <footer
        className="bg-white border-t border-[#E5E5E0] px-4 sm:px-6 lg:px-8 py-3 shrink-0"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
      >
        {isReadOnly ? (
          <div className="px-3.5 py-2.5 rounded-md bg-[#FEFCE8] border border-[#E5DFB0] text-xs text-[#713F12] flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-[#713F12] shrink-0" />
            <span>
              Partage en <strong>lecture seule</strong> : vous ne pouvez pas répondre sur ce dossier.
            </span>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            {composerError && (
              <div className="mb-2 px-3 py-1.5 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between">
                <span>{composerError}</span>
                <button
                  type="button"
                  onClick={() => setComposerError(null)}
                  className="cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div
              className={`rounded-lg border transition-colors ${
                isInternalNote
                  ? 'bg-[#FEFCE8] border-[#E5DFB0] focus-within:border-[#713F12]/60'
                  : 'bg-white border-[#D1D1CA] focus-within:border-[#0D1B3D]'
              }`}
            >
              {/* Onglets soulignés Message au client / Note interne */}
              <div
                className={`px-3 pt-1.5 flex items-center justify-between gap-2 border-b ${
                  isInternalNote ? 'border-[#E5DFB0]' : 'border-[#E5E5E0]'
                }`}
              >
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setIsInternalNote(false)}
                    className={`pb-2 text-[12px] font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                      !isInternalNote
                        ? 'border-[#0D1B3D] text-[#0D1B3D] font-semibold'
                        : 'border-transparent text-[#6B7280] hover:text-[#0D1B3D]'
                    }`}
                  >
                    Message au client
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsInternalNote(true);
                      onTypingChange(false);
                    }}
                    className={`pb-2 text-[12px] font-medium border-b-2 -mb-px inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isInternalNote
                        ? 'border-[#713F12] text-[#713F12] font-semibold'
                        : 'border-transparent text-[#6B7280] hover:text-[#0D1B3D]'
                    }`}
                  >
                    <Lock className="w-3 h-3" />
                    <span>Note interne</span>
                  </button>
                </div>

                {composerText.trim() && (
                  <span className="text-[11px] text-[#6B7280] pb-1.5 hidden sm:inline">
                    Brouillon enregistré
                  </span>
                )}
              </div>

              {/* Citation de réponse */}
              {replyTo && (
                <div className="mx-3 mt-2 px-2.5 py-1.5 rounded bg-[#FAFAF8] border border-[#E5E5E0] flex items-center justify-between gap-2 text-xs">
                  <div className="border-l-2 border-l-[#0D1B3D] pl-2 min-w-0">
                    <p className="font-semibold text-[#0D1B3D] truncate">
                      Répondre à {replyTo.senderName}
                    </p>
                    <p className="text-[11px] text-[#6B7280] truncate">{replyTo.preview}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTo(null)}
                    className="p-1 text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer shrink-0"
                    aria-label="Annuler la citation"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Aperçu pièces jointes en attente */}
              {pendingAttachments.length > 0 && (
                <div className="px-3 pt-2 flex flex-wrap gap-1.5">
                  {pendingAttachments.map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#FAFAF8] border border-[#E5E5E0] text-xs"
                    >
                      {att.isImage && att.previewUrl ? (
                        <img
                          src={att.previewUrl}
                          alt={att.name}
                          className="w-5 h-5 rounded object-cover"
                        />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                      )}
                      <span className="truncate max-w-[140px] font-medium text-[#0D1B3D] text-[11px]">
                        {att.name}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) => prev.filter((p) => p.id !== att.id))
                        }
                        className="text-[#6B7280] hover:text-rose-600 cursor-pointer"
                        aria-label={`Retirer ${att.name}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Zone de saisie */}
              <textarea
                ref={textareaRef}
                rows={2}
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
                    ? "Rédiger une note interne visible uniquement par l'équipe…"
                    : `Répondre à ${conversation.customerName}…`
                }
                className="w-full bg-transparent px-3 py-2.5 text-base sm:text-[13.5px] text-[#0D1B3D] placeholder:text-[#6B7280] resize-none outline-none max-h-36 min-h-[54px] leading-relaxed"
              />

              {/* Barre d'outils inférieure + Envoi */}
              <div
                className={`px-2.5 py-2 flex items-center justify-between gap-2 border-t ${
                  isInternalNote ? 'border-[#E5DFB0]' : 'border-[#E5E5E0]/75'
                }`}
              >
                <div className="flex items-center gap-1">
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
                    className="h-7 w-7 rounded-md text-[#4B5563] hover:text-[#0D1B3D] hover:bg-black/5 flex items-center justify-center cursor-pointer transition-colors"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                  </button>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setEmojiOpen((v) => !v)}
                      title="Insérer un emoji"
                      aria-label="Insérer un emoji"
                      className="h-7 w-7 rounded-md text-[#4B5563] hover:text-[#0D1B3D] hover:bg-black/5 flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <Smile className="w-3.5 h-3.5" />
                    </button>
                    {emojiOpen && (
                      <div className="absolute bottom-9 left-0 z-30 p-2 rounded-lg bg-white border border-[#E5E5E0] shadow-lg grid grid-cols-6 gap-1 w-48">
                        {QUICK_EMOJIS.map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => {
                              handleComposerChange(`${composerText}${em}`);
                              setEmojiOpen(false);
                              textareaRef.current?.focus();
                            }}
                            className="h-7 rounded hover:bg-[#F3F3EF] text-base flex items-center justify-center cursor-pointer"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={onOpenCannedModal}
                    className="h-7 px-2 rounded-md text-[11.5px] font-medium text-[#4B5563] hover:text-[#0D1B3D] hover:bg-black/5 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5 text-amber-600" />
                    <span className="hidden sm:inline">Réponses rapides</span>
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <span className="hidden lg:inline text-[11px] text-[#6B7280]">
                    Entrée pour envoyer
                  </span>
                  <button
                    type="submit"
                    disabled={
                      sendingMessage || (!composerText.trim() && pendingAttachments.length === 0)
                    }
                    className={`h-8 px-3.5 rounded-md text-white text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors disabled:opacity-35 cursor-pointer ${
                      isInternalNote
                        ? 'bg-[#713F12] hover:bg-[#5B310D]'
                        : 'bg-[#0D1B3D] hover:bg-[#162A5C]'
                    }`}
                  >
                    {sendingMessage ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>{isInternalNote ? 'Enregistrer la note' : 'Envoyer'}</span>
                  </button>
                </div>
              </div>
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
              className="self-end p-2 rounded-md bg-white/15 text-white hover:bg-white/25 cursor-pointer"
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
