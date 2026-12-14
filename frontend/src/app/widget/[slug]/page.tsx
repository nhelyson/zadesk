'use client';

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import {
  Send,
  X,
  Paperclip,
  Loader2,
  Sparkles,
  AlertCircle,
  FileText,
  ExternalLink,
} from 'lucide-react';
import {
  fetchPublicWidgetConfig,
  fetchPublicChatMessages,
  sendPublicChatMessage,
  PublicLinkedTicket,
  PublicWidgetConfigPayload,
  PublicChatAttachmentPayload,
} from '@/lib/publicApi';
import { InlineTicketCard } from '@/components/public/InlineTicketCard';
import { AiRichMessage } from '@/components/chat/AiRichMessage';
import { AiContextualCards } from '@/components/chat/AiContextualCards';

interface WidgetMessage {
  id: string;
  sender: 'customer' | 'agent' | 'ai' | 'system';
  senderName?: string;
  content: string;
  createdAt: string;
  attachments?: Array<{ url?: string; fileName?: string; mimeType?: string }>;
}

function mapRawMessage(raw: any): WidgetMessage {
  const type = String(raw?.type || raw?.sender || '').toUpperCase();
  let sender: WidgetMessage['sender'] = 'agent';
  if (type === 'CUSTOMER') sender = 'customer';
  else if (type === 'AI') sender = 'ai';
  else if (type === 'SYSTEM') sender = 'system';

  return {
    id: raw.id || `msg-${Math.random().toString(36).slice(2)}`,
    sender,
    senderName: raw.senderName || (sender === 'ai' ? 'Assistant IA' : sender === 'agent' ? 'Conseiller' : undefined),
    content: String(raw.content || ''),
    createdAt: raw.createdAt || new Date().toISOString(),
    attachments: Array.isArray(raw.attachments) ? raw.attachments : [],
  };
}

export default function EmbeddedWidgetPage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const slug = String(params?.slug || '').trim();
  const isEmbedded = searchParams?.get('embed') === '1';
  const hostOrigin = searchParams?.get('hostOrigin') || '';

  const [config, setConfig] = useState<PublicWidgetConfigPayload | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [messages, setMessages] = useState<WidgetMessage[]>([]);
  const [linkedTickets, setLinkedTickets] = useState<PublicLinkedTicket[]>([]);
  const [isEnterpriseTyping, setIsEnterpriseTyping] = useState(false);

  const [identifiedUser, setIdentifiedUser] = useState<{
    name?: string;
    email?: string;
    phone?: string;
  }>({});

  const [inputValue, setInputValue] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PublicChatAttachmentPayload[]>([]);
  const [expandedTicketRef, setExpandedTicketRef] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastCountRef = useRef<number>(0);

  const storageConvKey = `zalisk_widget_conv_${slug}`;
  const storageTokKey = `zalisk_widget_tok_${slug}`;

  // Notify parent host that widget iframe is ready & listen for Zalisk('identify', ...)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.parent?.postMessage({ type: 'zalisk:ready' }, '*');
    } catch {}

    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'zalisk:identify' && data.payload && typeof data.payload === 'object') {
        setIdentifiedUser({
          name: typeof data.payload.name === 'string' ? data.payload.name : undefined,
          email: typeof data.payload.email === 'string' ? data.payload.email : undefined,
          phone: typeof data.payload.phone === 'string' ? data.payload.phone : undefined,
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Load widget configuration & restore session from localStorage
  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      const res = await fetchPublicWidgetConfig(slug, hostOrigin || undefined);
      if (cancelled) return;
      if (!res.success || !res.data) {
        setConfigError(res.error || 'Widget indisponible.');
        setLoading(false);
        return;
      }
      if (!res.data.widget.enabled || !res.data.originAllowed) {
        setConfigError('Ce widget est désactivé ou non autorisé sur ce domaine.');
        setLoading(false);
        return;
      }
      setConfig(res.data);

      try {
        const savedConv = localStorage.getItem(storageConvKey);
        const savedTok = localStorage.getItem(storageTokKey);
        if (savedConv && savedTok) {
          setConversationId(savedConv);
          setSessionToken(savedTok);
        }
      } catch {}
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, hostOrigin, storageConvKey, storageTokKey]);

  const syncMessages = useCallback(async () => {
    if (!slug || !conversationId || !sessionToken) return;
    const res = await fetchPublicChatMessages(slug, conversationId, sessionToken);
    if (!res.success) {
      if (res.status === 403 || res.status === 404) {
        try {
          localStorage.removeItem(storageConvKey);
          localStorage.removeItem(storageTokKey);
        } catch {}
        setConversationId(null);
        setSessionToken(null);
      }
      return;
    }

    const mapped = (res.messages || [])
      .filter((m: any) => String(m?.type || '').toUpperCase() !== 'INTERNAL_NOTE')
      .map(mapRawMessage);

    if (mapped.length > lastCountRef.current) {
      const incomingNonCustomer = mapped
        .slice(lastCountRef.current)
        .filter((m) => m.sender !== 'customer').length;
      if (incomingNonCustomer > 0 && isEmbedded) {
        try {
          window.parent?.postMessage({ type: 'zalisk:unread', count: incomingNonCustomer }, '*');
        } catch {}
      }
    }
    lastCountRef.current = mapped.length;

    setMessages(mapped);
    if (Array.isArray(res.linkedTickets)) {
      setLinkedTickets(res.linkedTickets);
    }
    if (res.typing) {
      setIsEnterpriseTyping(Boolean(res.typing.isEnterpriseTyping));
    }
  }, [slug, conversationId, sessionToken, storageConvKey, storageTokKey, isEmbedded]);

  // Initial fetch + lightweight SSE stream + safety polling
  useEffect(() => {
    if (!slug || !conversationId || !sessionToken) return;
    syncMessages();

    let es: EventSource | null = null;
    try {
      const streamUrl = `/api/public/companies/${encodeURIComponent(slug)}/chat/${encodeURIComponent(
        conversationId
      )}/stream?token=${encodeURIComponent(sessionToken)}`;
      es = new EventSource(streamUrl);
      es.onmessage = () => {
        syncMessages();
      };
      es.addEventListener('message', () => syncMessages());
      es.addEventListener('typing', (ev: any) => {
        try {
          const parsed = JSON.parse(ev.data || '{}');
          if (typeof parsed.isEnterpriseTyping === 'boolean') {
            setIsEnterpriseTyping(parsed.isEnterpriseTyping);
          }
        } catch {}
      });
    } catch {}

    const interval = setInterval(syncMessages, 5000);
    return () => {
      clearInterval(interval);
      if (es) es.close();
    };
  }, [slug, conversationId, sessionToken, syncMessages]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isEnterpriseTyping, linkedTickets.length]);

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setErrorBanner('Fichier trop volumineux (max 5 Mo).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      setPendingFiles((prev) => [
        ...prev.slice(0, 2),
        {
          name: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size,
          dataBase64: base64,
        },
      ]);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSend = async (e?: React.FormEvent, overrideText?: string) => {
    if (e) e.preventDefault();
    const clean = (overrideText !== undefined ? overrideText : inputValue).trim();
    if ((!clean && pendingFiles.length === 0) || sending || !slug) return;

    setSending(true);
    setErrorBanner(null);

    const optimistic: WidgetMessage = {
      id: `tmp-${Date.now()}`,
      sender: 'customer',
      content: clean || `Pièce jointe : ${pendingFiles[0]?.name}`,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    if (overrideText === undefined) setInputValue('');
    const attachmentsToSend = [...pendingFiles];
    setPendingFiles([]);

    const res = await sendPublicChatMessage(slug, {
      message: clean,
      attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      conversationId,
      token: sessionToken,
      customerName: identifiedUser.name,
      customerEmail: identifiedUser.email,
      customerPhone: identifiedUser.phone,
      channel: 'WEB_WIDGET',
    });

    if (!res.success) {
      setErrorBanner(res.error || "Impossible d'envoyer le message.");
      setSending(false);
      return;
    }

    if (res.conversationId && res.sessionToken) {
      setConversationId(res.conversationId);
      setSessionToken(res.sessionToken);
      try {
        localStorage.setItem(storageConvKey, res.conversationId);
        localStorage.setItem(storageTokKey, res.sessionToken);
      } catch {}
    }

    setSending(false);
    setTimeout(syncMessages, 350);
  };

  const accent = config?.widget.accentColor || '#0D1B3D';
  const companyName = config?.company.name || 'Assistance';
  const initials = companyName
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();

  if (loading) {
    return (
      <div className="h-[100dvh] w-full bg-[#FAFAF8] flex items-center justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-[#0D1B3D]" />
      </div>
    );
  }

  if (configError || !config) {
    return (
      <div className="h-[100dvh] w-full bg-[#FAFAF8] flex flex-col items-center justify-center p-6 text-center gap-2">
        <AlertCircle className="w-6 h-6 text-rose-600" />
        <p className="text-[13px] font-semibold text-[#0D1B3D]">Assistance indisponible</p>
        <p className="text-[12px] text-slate-500 max-w-xs">{configError}</p>
      </div>
    );
  }

  return (
    <div className="h-[100dvh] w-full bg-[#FAFAF8] flex flex-col overflow-hidden text-[#0D1B3D]">
      {/* Header compact à la marque de l'entreprise */}
      <header
        style={{ backgroundColor: accent }}
        className="px-4 py-3.5 text-white flex items-center justify-between gap-3 shrink-0 shadow-sm"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {config.company.logoUrl ? (
            <img
              src={config.company.logoUrl}
              alt={companyName}
              className="w-9 h-9 rounded-xl object-cover bg-white/15 shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center text-[12px] font-bold shrink-0">
              {initials || 'Z'}
            </div>
          )}
          <div className="min-w-0">
            <h1 className="text-[14px] font-semibold truncate leading-tight font-display">
              {companyName}
            </h1>
            <p className="text-[11px] text-white/80 flex items-center gap-1.5 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-white inline-block" />
              <span>Assistant IA &amp; conseillers disponibles</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <a
            href={`/entreprises/${encodeURIComponent(slug)}`}
            target="_blank"
            rel="noopener noreferrer"
            title="Ouvrir l'espace SAV complet"
            className="w-8 h-8 rounded-lg hover:bg-white/15 flex items-center justify-center transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
          {isEmbedded && (
            <button
              type="button"
              onClick={() => {
                try {
                  window.parent?.postMessage({ type: 'zalisk:close' }, '*');
                } catch {}
              }}
              aria-label="Fermer la fenêtre d'assistance"
              className="w-8 h-8 rounded-lg hover:bg-white/15 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Fil de discussion */}
      <main className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3">
        {/* Message d'accueil */}
        <div className="flex items-start gap-2">
          <div
            style={{ backgroundColor: accent }}
            className="w-7 h-7 rounded-lg text-white flex items-center justify-center shrink-0 mt-0.5"
          >
            <Sparkles className="w-3.5 h-3.5" />
          </div>
          <div className="bg-white border border-[#E5E4DF] rounded-2xl rounded-tl-md px-3.5 py-2.5 text-[13px] leading-relaxed text-[#1F2937] shadow-[0_1px_3px_rgba(13,27,61,0.04)] max-w-[85%]">
            {config.widget.welcomeMessage}
            {identifiedUser.name && (
              <span className="block mt-1 text-[11px] text-slate-400">
                Connecté en tant que {identifiedUser.name}
              </span>
            )}
          </div>
        </div>

        {/* Cartes tickets vivantes si un dossier est lié */}
        {linkedTickets.length > 0 && (
          <div className="space-y-2">
            {linkedTickets.map((t) => (
              <InlineTicketCard
                key={t.reference}
                ticket={t}
                collapsed={expandedTicketRef !== t.reference}
                onContinueChat={() => setExpandedTicketRef(null)}
                onExpand={() => setExpandedTicketRef(t.reference)}
                onTicketMutated={syncMessages}
              />
            ))}
          </div>
        )}

        {/* Messages */}
        {messages.map((msg, idx) => {
          if (msg.sender === 'system') {
            return (
              <div key={msg.id} className="text-center py-1">
                <span className="inline-block px-3 py-1 rounded-full bg-[#F1F0EB] text-[#4B5563] text-[11px] font-medium">
                  {msg.content}
                </span>
              </div>
            );
          }

          const isCustomer = msg.sender === 'customer';
          const isLatestAi = !isCustomer && idx === messages.length - 1;
          const prevCustomerMsg = isLatestAi
            ? [...messages.slice(0, idx)].reverse().find((m) => m.sender === 'customer')?.content || ''
            : '';

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isCustomer ? 'items-end' : 'items-start'}`}
            >
              {!isCustomer && msg.senderName && (
                <span className="text-[10.5px] text-slate-400 mb-1 ml-1">{msg.senderName}</span>
              )}
              <div
                style={isCustomer ? { backgroundColor: accent } : undefined}
                className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words ${
                  isCustomer
                    ? 'text-white rounded-br-md shadow-sm whitespace-pre-wrap'
                    : 'bg-white border border-[#E5E4DF] text-[#1F2937] rounded-bl-md shadow-[0_1px_3px_rgba(13,27,61,0.04)]'
                }`}
              >
                {isCustomer ? (
                  msg.content
                ) : (
                  <AiRichMessage content={msg.content} />
                )}
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {msg.attachments.map((att, aIdx) => (
                      <div
                        key={aIdx}
                        className={`inline-flex items-center gap-1.5 text-[11.5px] px-2 py-1 rounded-lg ${
                          isCustomer ? 'bg-white/15 text-white' : 'bg-[#F5F4F0] text-[#0D1B3D]'
                        }`}
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate max-w-[180px]">{att.fileName || 'Fichier'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {isLatestAi && (
                <div className="w-full max-w-[92%]">
                  <AiContextualCards
                    lastAiText={msg.content}
                    lastCustomerText={prevCustomerMsg}
                    establishments={config.company.establishments || []}
                    onQuickPrompt={(prompt) => handleSend(undefined, prompt)}
                    disabled={sending}
                    compact
                  />
                </div>
              )}
            </div>
          );
        })}

        {isEnterpriseTyping && (
          <div className="flex items-center gap-2 text-[12px] text-slate-500 pl-1">
            <span className="inline-flex gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]/50 animate-bounce" />
              <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]/50 animate-bounce [animation-delay:120ms]" />
              <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]/50 animate-bounce [animation-delay:240ms]" />
            </span>
            <span>L&apos;assistant répond…</span>
          </div>
        )}

        <div ref={scrollEndRef} />
      </main>

      {/* Erreur discrète */}
      {errorBanner && (
        <div className="px-3.5 py-2 bg-rose-50 border-t border-rose-200 text-rose-700 text-[11.5px] flex items-center justify-between gap-2">
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-rose-500 hover:text-rose-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Pièces jointes en attente */}
      {pendingFiles.length > 0 && (
        <div className="px-3.5 py-2 bg-white border-t border-[#E5E4DF] flex flex-wrap gap-1.5">
          {pendingFiles.map((f, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F5F4F0] text-[11px] font-medium text-[#0D1B3D]"
            >
              <FileText className="w-3 h-3" />
              <span className="truncate max-w-[140px]">{f.name}</span>
              <button
                type="button"
                onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Zone de saisie */}
      <form
        onSubmit={handleSend}
        className="p-3 bg-white border-t border-[#E5E4DF] flex items-end gap-2 shrink-0"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.pdf"
          onChange={handleFilePick}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Joindre un fichier (image ou PDF)"
          aria-label="Joindre un fichier"
          className="w-9 h-9 rounded-xl text-slate-500 hover:text-[#0D1B3D] hover:bg-[#F5F4F0] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <Paperclip className="w-4 h-4" />
        </button>

        <input
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          placeholder="Écrivez votre message…"
          className="flex-1 h-9 px-3 rounded-xl bg-[#FAFAF8] border border-[#E5E4DF] text-[13px] text-[#0D1B3D] placeholder:text-slate-400 focus:outline-none focus:border-[#0D1B3D] focus:bg-white transition-colors"
        />

        <button
          type="submit"
          disabled={sending || (!inputValue.trim() && pendingFiles.length === 0)}
          style={{ backgroundColor: accent }}
          aria-label="Envoyer"
          className="w-9 h-9 rounded-xl text-white flex items-center justify-center shrink-0 disabled:opacity-45 transition-opacity cursor-pointer"
        >
          {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </button>
      </form>

      {/* Mention discrète Propulsé par Zalisk */}
      {config.widget.showBranding !== false && (
        <div className="py-1.5 px-3 bg-[#FAFAF8] border-t border-[#EEECE6] text-center shrink-0">
          <a
            href="/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[10.5px] text-slate-400 hover:text-[#0D1B3D] transition-colors font-medium"
          >
            Propulsé par <span className="font-semibold text-[#0D1B3D]">Zalisk</span>
          </a>
        </div>
      )}
    </div>
  );
}
