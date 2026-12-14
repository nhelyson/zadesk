"use client";

import React, { useState, useRef, useEffect } from "react";
import { PublicCompany } from "@/types/public";
import { CompanyInfoBubbleModal } from "./CompanyInfoBubbleModal";
import { EstablishmentModal } from "./EstablishmentModal";
import { CompanyPublicHeader } from "./CompanyPublicHeader";
import { CompanyHeroCard } from "./CompanyHeroCard";
import { InlineTicketCard } from "./InlineTicketCard";
import { AiRichMessage } from "@/components/chat/AiRichMessage";
import { AiContextualCards } from "@/components/chat/AiContextualCards";
import { getSupportAvailabilityInfo } from "@/lib/brandTheme";
import {
  sendPublicChatMessage,
  fetchPublicChatMessages,
  postPublicChatTyping,
  getPublicChatStreamUrl,
  fetchPublicPushVapidKey,
  subscribePublicChatPush,
  unsubscribePublicChatPush,
  savePublicChatNotificationEmail,
  PublicChatAttachmentPayload,
  PublicChatReplyTo,
  PublicHandoffStatus,
  PublicLinkedTicket,
} from "@/lib/publicApi";
import {
  isWebPushSupported,
  getExistingPushSubscription,
  subscribeBrowserToPush,
  unsubscribeBrowserFromPush,
  playClientAlertChime,
} from "@/lib/pushClient";
import {
  Check,
  Clock,
  CornerUpLeft,
  ArrowUp,
  ArrowDown,
  Plus,
  Phone,
  MessageSquare,
  ExternalLink,
  ShieldCheck,
  User,
  Calendar,
  Mail,
  Globe,
  MapPin,
  Store,
  AlertCircle,
  AlertTriangle,
  FileText,
  X,
  FileUp,
  Image as ImageIcon,
  Building2,
  RotateCcw,
  Bell,
  BellRing,
  CheckCircle2,
  Volume2,
  VolumeX,
  Sparkles,
} from "lucide-react";

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  type?: string;
  isImage: boolean;
  url?: string;
  file?: File;
}

interface ChatMessage {
  id: string;
  sender: "customer" | "automated" | "agent" | "system";
  senderName?: string;
  text: string;
  time: string;
  statusBadge?: string;
  attachments?: ChatAttachment[];
  replyTo?: PublicChatReplyTo | null;
  failed?: boolean;
  retryPayload?: {
    text: string;
    attachments: ChatAttachment[];
    replyTo?: PublicChatReplyTo | null;
  };
}

interface CompanyConversationalViewProps {
  company: PublicCompany;
}

const MAX_FILES_PER_MESSAGE = 5;
const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_SIZE_BYTES = 7 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
};

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`Impossible de lire ${file.name}`));
    reader.readAsDataURL(file);
  });

export function CompanyConversationalView({ company }: CompanyConversationalViewProps) {
  const availability = getSupportAvailabilityInfo(company.openingHours, company.businessHours);

  const buildWelcomeMessage = (timeText: string): ChatMessage => ({
    id: "msg-welcome",
    sender: "agent",
    senderName: `Service Client • ${company.name}`,
    text: `Bonjour ! Décrivez votre demande, joignez un justificatif si besoin, et un conseiller de ${company.name} vous répondra directement ici.`,
    time: timeText,
  });

  const [messages, setMessages] = useState<ChatMessage[]>(() => [buildWelcomeMessage("En ligne")]);

  useEffect(() => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === "msg-welcome" && m.time === "En ligne"
          ? { ...m, time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }
          : m
      )
    );
  }, []);

  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedEstId, setSelectedEstId] = useState<string | null>(null);
  const [isEstModalOpen, setIsEstModalOpen] = useState(false);
  const [showContextPanel, setShowContextPanel] = useState(true);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);

  // Alertes client (onglet ouvert + notifications hors-ligne Web Push / Email)
  const mainScrollRef = useRef<HTMLElement>(null);
  const knownAgentMsgIdsRef = useRef<Set<string>>(new Set());
  const historyInitializedRef = useRef(false);
  const baseTitleRef = useRef<string>("");
  const unreadTabCountRef = useRef(0);
  const [hasNewReplyBelow, setHasNewReplyBelow] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushDenied, setPushDenied] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [alertBannerDismissed, setAlertBannerDismissed] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState("");
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailSavedAddress, setEmailSavedAddress] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<PublicChatReplyTo | null>(null);
  const [enterpriseTyping, setEnterpriseTyping] = useState<{ active: boolean; agentName: string | null }>({
    active: false,
    agentName: null,
  });
  const [handoffStatus, setHandoffStatus] = useState<PublicHandoffStatus | null>(null);
  const [linkedTickets, setLinkedTickets] = useState<PublicLinkedTicket[]>([]);
  const [ticketNoticeCollapsed, setTicketNoticeCollapsed] = useState(false);
  const enterpriseTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingPingAtRef = useRef<number>(0);
  const stopTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLocalTypingActiveRef = useRef(false);

  const resolvePublicSenderName = (senderType: string | undefined, rawName?: string | null) => {
    if (senderType === "CUSTOMER") return "Vous";
    if (senderType === "SYSTEM") return "Système";
    if (senderType === "AI") return `Assistant · ${company.name}`;
    if (senderType === "AGENT_REPLY") return "Conseiller";
    if (rawName && /assistant/i.test(rawName)) return `Assistant · ${company.name}`;
    return "Conseiller";
  };

  const mapServerMessages = (serverMessages: any[]): ChatMessage[] =>
    serverMessages.map((m: any) => ({
      id: m.id,
      sender:
        m.senderType === "CUSTOMER"
          ? "customer"
          : m.senderType === "SYSTEM"
          ? "system"
          : "agent",
      senderName: resolvePublicSenderName(m.senderType, m.senderName),
      text:
        m.senderType === "SYSTEM" && /a rejoint la conversation/i.test(m.content || "")
          ? "Un conseiller a rejoint la conversation."
          : m.content || "",
      time: new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
      replyTo: m.replyTo || null,
    }));

  const clearStoredPublicSession = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(`zalisk_public_conv_${company.slug}`);
      localStorage.removeItem(`zadesk_public_conv_${company.slug}`);
      localStorage.removeItem(`zalisk_public_token_${company.slug}`);
      localStorage.removeItem(`zadesk_public_token_${company.slug}`);
    }
    setConversationId(null);
    setSessionToken(null);
    setPushSubscribed(false);
  };

  const isInvalidSessionResponse = (res?: { status?: number; error?: string; message?: string }) =>
    res?.status === 401 || res?.status === 403 || res?.status === 404;

  // Charger l'historique existant au montage (compatibilité clés zalisk_ / zadesk_)
  useEffect(() => {
    if (typeof window === "undefined") return;
    baseTitleRef.current = document.title;

    setPushSupported(isWebPushSupported());
    setPushDenied(typeof Notification !== "undefined" && Notification.permission === "denied");
    if (localStorage.getItem(`zalisk_alert_dismissed_${company.slug}`) === "true") {
      setAlertBannerDismissed(true);
    }
    const savedEmail = localStorage.getItem(`zalisk_notify_email_${company.slug}`);
    if (savedEmail) setEmailSavedAddress(savedEmail);

    const handleVisibilityReset = () => {
      if (!document.hidden) {
        unreadTabCountRef.current = 0;
        if (baseTitleRef.current) {
          document.title = baseTitleRef.current;
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityReset);
    window.addEventListener("focus", handleVisibilityReset);

    const storedConvId =
      localStorage.getItem(`zalisk_public_conv_${company.slug}`) ||
      localStorage.getItem(`zadesk_public_conv_${company.slug}`);
    const storedToken =
      localStorage.getItem(`zalisk_public_token_${company.slug}`) ||
      localStorage.getItem(`zadesk_public_token_${company.slug}`);

    if (storedConvId && storedToken) {
      setConversationId(storedConvId);
      setSessionToken(storedToken);
      fetchPublicChatMessages(company.slug, storedConvId, storedToken).then((res) => {
        if (!res.success && isInvalidSessionResponse(res)) {
          clearStoredPublicSession();
          historyInitializedRef.current = true;
          return;
        }

        if (res.handoffStatus) {
          setHandoffStatus(res.handoffStatus);
        }
        if (Array.isArray(res.linkedTickets)) {
          setLinkedTickets(res.linkedTickets);
        }

        if (res.success && res.messages && res.messages.length > 0) {
          const loaded = mapServerMessages(res.messages);
          loaded.forEach((m) => {
            if (m.sender !== "customer") knownAgentMsgIdsRef.current.add(m.id);
          });
          historyInitializedRef.current = true;
          setMessages([
            buildWelcomeMessage(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })),
            ...loaded,
          ]);
        } else {
          historyInitializedRef.current = true;
        }

        if (res.success) {
          getExistingPushSubscription().then((sub) => {
            if (sub) setPushSubscribed(true);
          });
        }
      });
    } else {
      if (storedConvId && !storedToken) {
        clearStoredPublicSession();
      }
      historyInitializedRef.current = true;
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityReset);
      window.removeEventListener("focus", handleVisibilityReset);
      if (baseTitleRef.current) {
        document.title = baseTitleRef.current;
      }
    };
  }, [company.slug, company.name]);

  // Synchronisation SSE temps réel + fallback polling 10s + indicateur de frappe entreprise
  useEffect(() => {
    if (!conversationId || !sessionToken) return;

    const applyEnterpriseTyping = (active: boolean, agentName?: string | null) => {
      if (enterpriseTypingTimerRef.current) {
        clearTimeout(enterpriseTypingTimerRef.current);
        enterpriseTypingTimerRef.current = null;
      }
      if (!active) {
        setEnterpriseTyping({ active: false, agentName: null });
        return;
      }
      setEnterpriseTyping({ active: true, agentName: agentName || null });
      // Auto-expiration côté UI à 15s (rafraîchi toutes les 4s par le keep-alive worker)
      enterpriseTypingTimerRef.current = setTimeout(() => {
        setEnterpriseTyping({ active: false, agentName: null });
      }, 15000);
    };

    const handleIncomingAgentMessage = (rawMsg: any) => {
      applyEnterpriseTyping(false, null);
      const msgId = rawMsg.messageId || rawMsg.id;
      if (!msgId) return;

      const builtAttachments = Array.isArray(rawMsg.attachments)
        ? rawMsg.attachments.map((att: any) => ({
            ...att,
            url:
              att.url ||
              (att.fileName
                ? `/api/public/companies/${encodeURIComponent(company.slug)}/chat/${encodeURIComponent(
                    conversationId
                  )}/attachments/${encodeURIComponent(att.fileName)}?token=${encodeURIComponent(sessionToken)}`
                : undefined),
          }))
        : undefined;

      const nextChatMsg: ChatMessage = {
        id: msgId,
        sender:
          rawMsg.senderType === "CUSTOMER"
            ? "customer"
            : rawMsg.senderType === "SYSTEM"
            ? "system"
            : "agent",
        senderName: resolvePublicSenderName(rawMsg.senderType, rawMsg.senderName),
        text:
          rawMsg.senderType === "SYSTEM" && /a rejoint la conversation/i.test(rawMsg.content || "")
            ? "Un conseiller a rejoint la conversation."
            : rawMsg.content || "",
        time: new Date(rawMsg.createdAt || Date.now()).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
        attachments: builtAttachments,
        replyTo: rawMsg.replyTo || null,
      };

      if (rawMsg.senderType === "AGENT_REPLY") {
        setHandoffStatus((prev) => ({
          phase: "ADVISOR_JOINED",
          advisorFirstName: null,
          hasContactEmail: prev?.hasContactEmail,
        }));
      }

      if (nextChatMsg.sender !== "customer" && !knownAgentMsgIdsRef.current.has(msgId)) {
        knownAgentMsgIdsRef.current.add(msgId);
        if (soundEnabled) playClientAlertChime();
        if (document.hidden) {
          unreadTabCountRef.current += 1;
          const base = baseTitleRef.current || `Service Client ${company.name}`;
          document.title = `(${unreadTabCountRef.current}) Nouvelle réponse — ${base}`;
        }
        const el = mainScrollRef.current;
        if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 160) {
          setHasNewReplyBelow(true);
        }
      }

      setMessages((prev) => {
        if (prev.some((m) => m.id === msgId)) return prev;
        return [...prev, nextChatMsg];
      });
    };

    const es = new EventSource(getPublicChatStreamUrl(company.slug, conversationId, sessionToken));

    es.addEventListener("connected", (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        if (data?.typing) {
          applyEnterpriseTyping(Boolean(data.typing.isEnterpriseTyping), data.typing.typingAgentName);
        }
        if (data?.handoffStatus) {
          setHandoffStatus(data.handoffStatus);
        }
      } catch {}
    });

    es.addEventListener("HANDOFF_STATUS", (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        if (data?.phase) {
          setHandoffStatus((prev) => ({
            phase: data.phase,
            advisorFirstName: data.advisorFirstName ?? prev?.advisorFirstName ?? null,
            hasContactEmail: prev?.hasContactEmail,
          }));
        }
      } catch {}
    });

    es.addEventListener("TYPING", (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        applyEnterpriseTyping(Boolean(data?.isEnterpriseTyping), data?.typingAgentName || null);
      } catch {}
    });

    es.addEventListener("MESSAGE_CREATED", (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        handleIncomingAgentMessage(data);
      } catch {}
    });

    es.addEventListener("TICKET_LINKED", () => {
      setTicketNoticeCollapsed(false);
      void pollSync();
    });

    const pollSync = async () => {
      try {
        const res = await fetchPublicChatMessages(company.slug, conversationId, sessionToken);
        if (!res.success && isInvalidSessionResponse(res)) {
          clearStoredPublicSession();
          return;
        }
        if (res.typing) {
          applyEnterpriseTyping(Boolean(res.typing.isEnterpriseTyping), res.typing.typingAgentName);
        }
        if (res.handoffStatus) {
          setHandoffStatus(res.handoffStatus);
        }
        if (Array.isArray(res.linkedTickets)) {
          setLinkedTickets(res.linkedTickets);
        }

        if (res.success && res.messages && res.messages.length > 0) {
          const loaded = mapServerMessages(res.messages);

          if (historyInitializedRef.current) {
            const newlyArrivedReplies = loaded.filter(
              (m) => m.sender !== "customer" && !knownAgentMsgIdsRef.current.has(m.id)
            );
            if (newlyArrivedReplies.length > 0) {
              newlyArrivedReplies.forEach((m) => knownAgentMsgIdsRef.current.add(m.id));
              if (soundEnabled) {
                playClientAlertChime();
              }
              if (document.hidden) {
                unreadTabCountRef.current += newlyArrivedReplies.length;
                const base = baseTitleRef.current || `Service Client ${company.name}`;
                document.title = `(${unreadTabCountRef.current}) Nouvelle réponse — ${base}`;
              }
              const el = mainScrollRef.current;
              if (el && el.scrollHeight - el.scrollTop - el.clientHeight > 160) {
                setHasNewReplyBelow(true);
              }
            }
          } else {
            loaded.forEach((m) => {
              if (m.sender !== "customer") knownAgentMsgIdsRef.current.add(m.id);
            });
            historyInitializedRef.current = true;
          }

          setMessages((prev) => {
            const welcome = prev.find((m) => m.id === "msg-welcome") || buildWelcomeMessage("En ligne");
            const localFailedOrPending = prev.filter(
              (p) => (p.id.startsWith("usr-") || p.failed) && !loaded.some((l) => l.text === p.text)
            );
            return [welcome, ...loaded, ...localFailedOrPending];
          });
        }
      } catch {
        // Ignorer les erreurs réseau transitoires lors du polling
      }
    };

    const interval = setInterval(pollSync, 10000);

    return () => {
      es.close();
      clearInterval(interval);
      if (enterpriseTypingTimerRef.current) {
        clearTimeout(enterpriseTypingTimerRef.current);
      }
    };
  }, [conversationId, sessionToken, company.slug, company.name, soundEnabled]);

  const stopCustomerTypingNow = () => {
    if (stopTypingTimerRef.current) {
      clearTimeout(stopTypingTimerRef.current);
      stopTypingTimerRef.current = null;
    }
    if (isLocalTypingActiveRef.current && conversationId && sessionToken) {
      isLocalTypingActiveRef.current = false;
      lastTypingPingAtRef.current = 0;
      postPublicChatTyping(company.slug, conversationId, false, sessionToken);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPageHide = () => stopCustomerTypingNow();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      stopCustomerTypingNow();
    };
  }, [conversationId, sessionToken, company.slug]);

  const handleToggleClientPush = async () => {
    if (!conversationId || pushLoading || !pushSupported) return;
    setPushLoading(true);
    try {
      if (pushSubscribed) {
        const endpoint = await unsubscribeBrowserFromPush();
        if (endpoint) {
          await unsubscribePublicChatPush(company.slug, conversationId, endpoint, sessionToken);
        }
        setPushSubscribed(false);
      } else {
        const vapidKey = await fetchPublicPushVapidKey();
        if (!vapidKey) return;
        const { subscription, permission } = await subscribeBrowserToPush(vapidKey);
        if (permission === "denied") {
          setPushDenied(true);
          setShowEmailForm(true);
          return;
        }
        if (subscription) {
          const res = await subscribePublicChatPush(
            company.slug,
            conversationId,
            subscription,
            sessionToken
          );
          if (res.success) {
            setPushSubscribed(true);
            setPushDenied(false);
          }
        }
      }
    } catch (err) {
      console.error("Client push subscribe error:", err);
    } finally {
      setPushLoading(false);
    }
  };

  const handleSaveNotifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!conversationId || emailSaving) return;
    const trimmed = notifyEmail.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError("Veuillez saisir une adresse email valide.");
      return;
    }
    setEmailSaving(true);
    setEmailError(null);
    const res = await savePublicChatNotificationEmail(
      company.slug,
      conversationId,
      trimmed,
      sessionToken
    );
    setEmailSaving(false);
    if (!res.success) {
      setEmailError(res.error || "Impossible d'enregistrer votre email.");
      return;
    }
    setEmailSavedAddress(trimmed);
    setShowEmailForm(false);
    if (typeof window !== "undefined") {
      localStorage.setItem(`zalisk_notify_email_${company.slug}`, trimmed);
    }
  };

  const handleOpenEstablishment = (estId: string) => {
    setSelectedEstId(estId);
    setIsEstModalOpen(true);
  };

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const ticketCardsRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending, attachments, enterpriseTyping.active]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInput(val);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`;
    }

    if (!conversationId || !sessionToken) return;
    if (!val.trim()) {
      stopCustomerTypingNow();
      return;
    }

    const now = Date.now();
    if (!isLocalTypingActiveRef.current || now - lastTypingPingAtRef.current >= 2500) {
      isLocalTypingActiveRef.current = true;
      lastTypingPingAtRef.current = now;
      postPublicChatTyping(company.slug, conversationId, true, sessionToken);
    }
    if (stopTypingTimerRef.current) clearTimeout(stopTypingTimerRef.current);
    stopTypingTimerRef.current = setTimeout(() => {
      stopCustomerTypingNow();
    }, 4000);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const addFiles = (fileList: FileList | File[]) => {
    setUploadError(null);
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    if (attachments.length + incoming.length > MAX_FILES_PER_MESSAGE) {
      setUploadError(`Vous pouvez joindre au maximum ${MAX_FILES_PER_MESSAGE} fichiers par message.`);
      return;
    }

    const existingTotal = attachments.reduce((sum, a) => sum + a.size, 0);
    let addedTotal = 0;
    const accepted: ChatAttachment[] = [];

    for (const file of incoming) {
      const mime = (file.type || "").toLowerCase();
      if (!ALLOWED_MIME_TYPES.has(mime)) {
        setUploadError(
          `Format non supporté pour « ${file.name} ». Formats acceptés : PNG, JPG, WEBP, GIF, PDF, DOC/DOCX, XLS/XLSX, TXT.`
        );
        return;
      }
      if (file.size > MAX_FILE_SIZE_BYTES) {
        setUploadError(`Le fichier « ${file.name} » dépasse la limite de 4 Mo.`);
        return;
      }
      addedTotal += file.size;
      if (existingTotal + addedTotal > MAX_TOTAL_SIZE_BYTES) {
        setUploadError("La taille totale des pièces jointes ne peut pas dépasser 7 Mo par envoi.");
        return;
      }

      const isImage = mime.startsWith("image/");
      const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
      accepted.push({
        id: `att-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        name: file.name,
        size: file.size,
        type: mime,
        isImage,
        url: previewUrl,
        file,
      });
    }

    setAttachments((prev) => [...prev, ...accepted]);
  };

  const removeAttachment = (id: string) => {
    setUploadError(null);
    setAttachments((prev) => {
      const target = prev.find((att) => att.id === id);
      if (target?.url && target.url.startsWith("blob:")) {
        URL.revokeObjectURL(target.url);
      }
      return prev.filter((att) => att.id !== id);
    });
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      addFiles(e.target.files);
      e.target.value = "";
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFiles(e.dataTransfer.files);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files && e.clipboardData.files.length > 0) {
      e.preventDefault();
      addFiles(e.clipboardData.files);
    }
  };

  const handleSend = async (
    retryTarget?: {
      messageId: string;
      text: string;
      attachments: ChatAttachment[];
      replyTo?: PublicChatReplyTo | null;
    },
    overrideText?: string
  ) => {
    if (isSending) return;
    setUploadError(null);
    stopCustomerTypingNow();

    const text = (
      retryTarget ? retryTarget.text : overrideText !== undefined ? overrideText : input
    ).trim();
    const currentAttachments = retryTarget ? [...retryTarget.attachments] : [...attachments];
    const currentReplyTo = retryTarget ? retryTarget.replyTo || null : replyTarget;

    if (!text && currentAttachments.length === 0) return;

    const tempId = retryTarget ? retryTarget.messageId : `usr-${Date.now()}`;
    const currentTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    if (retryTarget) {
      setMessages((prev) =>
        prev.map((m) => (m.id === tempId ? { ...m, failed: false, time: currentTime } : m))
      );
    } else {
      const optimisticMessage: ChatMessage = {
        id: tempId,
        sender: "customer",
        senderName: "Vous",
        text,
        time: currentTime,
        attachments: currentAttachments.length > 0 ? currentAttachments : undefined,
        replyTo: currentReplyTo,
      };
      setMessages((prev) => [...prev, optimisticMessage]);
      setInput("");
      setAttachments([]);
      setReplyTarget(null);
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    }

    setIsSending(true);

    try {
      const serializedAttachments: PublicChatAttachmentPayload[] = [];
      for (const att of currentAttachments) {
        if (att.file) {
          const dataBase64 = await readFileAsDataUrl(att.file);
          serializedAttachments.push({
            name: att.name,
            type: att.type || att.file.type || "application/octet-stream",
            size: att.size,
            dataBase64,
          });
        }
      }

      let res = await sendPublicChatMessage(company.slug, {
        message: text,
        attachments: serializedAttachments.length > 0 ? serializedAttachments : undefined,
        replyTo: currentReplyTo,
        conversationId,
        customerName: "Client Portail SAV",
        token: sessionToken,
      });

      // Si la session locale stockée est invalide ou expirée (403/404), réinitialiser et ouvrir un nouveau fil automatiquement
      if ((!res.success || !res.conversationId) && conversationId && isInvalidSessionResponse(res)) {
        clearStoredPublicSession();
        res = await sendPublicChatMessage(company.slug, {
          message: text,
          attachments: serializedAttachments.length > 0 ? serializedAttachments : undefined,
          replyTo: currentReplyTo,
          conversationId: null,
          customerName: "Client Portail SAV",
          token: null,
        });
      }

      setIsSending(false);

      if (!res.success || !res.conversationId) {
        const errMsg = res.error || (res as any).message || "Impossible de transmettre votre message.";
        setUploadError(errMsg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempId
              ? { ...m, failed: true, retryPayload: { text, attachments: currentAttachments, replyTo: currentReplyTo } }
              : m
          )
        );
        return;
      }

      if (res.conversationId !== conversationId) {
        setConversationId(res.conversationId);
        if (typeof window !== "undefined") {
          localStorage.setItem(`zalisk_public_conv_${company.slug}`, res.conversationId);
        }
      }
      if (res.sessionToken) {
        setSessionToken(res.sessionToken);
        if (typeof window !== "undefined") {
          localStorage.setItem(`zalisk_public_token_${company.slug}`, res.sessionToken);
        }
      }

      const persisted = res.message;
      const replyTime = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });

      setMessages((prev) => {
        const updated = prev.map((m) =>
          m.id === tempId
            ? {
                ...m,
                id: persisted?.id || tempId,
                failed: false,
                retryPayload: undefined,
                attachments:
                  Array.isArray(persisted?.attachments) && persisted.attachments.length > 0
                    ? persisted.attachments
                    : m.attachments,
              }
            : m
        );

        const hasSystemNotice = updated.some((m) => m.sender === "system");
        if (!hasSystemNotice) {
          return [
            ...updated,
            {
              id: `sys-${Date.now()}`,
              sender: "system",
              text: `Message transmis au service client de ${company.name}`,
              time: replyTime,
            },
          ];
        }
        return updated;
      });
    } catch (err: any) {
      setIsSending(false);
      setUploadError(err?.message || "Erreur réseau lors de l'envoi du message.");
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempId
            ? { ...m, failed: true, retryPayload: { text, attachments: currentAttachments } }
            : m
        )
      );
    }
  };

  const initial = company.name?.trim().charAt(0).toUpperCase() || "E";
  const cleanWhatsAppNumber = company.supportWhatsApp
    ? company.supportWhatsApp.replace(/[^0-9]/g, "")
    : "";
  const whatsappUrl = cleanWhatsAppNumber
    ? `https://wa.me/${cleanWhatsAppNumber}?text=${encodeURIComponent(
        `Bonjour le service client de ${company.name}, je vous contacte depuis la plateforme Zalisk pour une demande d'assistance.`
      )}`
    : null;

  return (
    <div className="flex-1 flex flex-col h-[100dvh] max-h-[100dvh] bg-[#FAFAF8] relative overflow-hidden text-[#0D1B3D]">
      {/* 1. En-tête sobre */}
      <CompanyPublicHeader
        name={company.name}
        logoUrl={company.logoUrl}
        category={company.category}
        verified={company.verified}
        statusBadge={availability.statusBadge}
        humanAvailabilityText={availability.humanText}
        showContextPanel={showContextPanel}
        onToggleContextPanel={() => setShowContextPanel((prev) => !prev)}
        onOpenDrawer={() => setDrawerOpen(true)}
      />

      {/* Bannière fermeture exceptionnelle */}
      {availability.isTemporarilyClosed && (
        <div className="bg-amber-500/10 backdrop-blur-md border-b border-amber-500/25 px-4 sm:px-6 py-2.5 shrink-0 z-10">
          <div className="max-w-7xl mx-auto flex items-start gap-3">
            <div className="w-7 h-7 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-950 bg-amber-200/70 px-2 py-0.5 rounded-full">
                  Fermeture temporaire
                </span>
                {availability.timezoneDisplay && (
                  <span className="text-[11px] text-amber-900 font-medium">
                    Fuseau : {availability.timezoneDisplay}
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm font-semibold text-amber-950 mt-1 leading-snug">
                {availability.temporaryClosureMessage}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Option A : Bandeau compact épinglé du dossier actif en haut de la conversation */}
      {linkedTickets.length > 0 && (
        <div className="bg-white border-b border-[#E5E4DF] px-4 sm:px-6 py-2 shrink-0 z-10">
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0 text-xs">
              <span className="font-mono font-semibold text-[#0D1B3D] bg-[#F5F4F0] border border-[#E5E4DF] px-2 py-0.5 rounded-md tabular-nums shrink-0">
                {linkedTickets[0].reference}
              </span>
              <span className="font-semibold text-[#0D1B3D] truncate">
                {linkedTickets[0].title}
              </span>
              <span className="hidden sm:inline text-[#6B7280] shrink-0">
                · {linkedTickets[0].clientStatusLabel}
              </span>
              {linkedTickets.length > 1 && (
                <span className="text-[11px] text-[#6B7280] shrink-0">
                  (+{linkedTickets.length - 1})
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setTicketNoticeCollapsed(false);
                  setTimeout(() => {
                    ticketCardsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                  }, 60);
                }}
                className="h-7 px-2.5 rounded-md bg-[#F5F4F0] hover:bg-[#ECEBE6] text-[11px] font-semibold text-[#0D1B3D] cursor-pointer"
              >
                Voir la fiche
              </button>
              {linkedTickets[0].trackingPath && (
                <a
                  href={linkedTickets[0].trackingPath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-7 px-2.5 rounded-md bg-[#0D1B3D] hover:bg-[#162854] text-white text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <span>Portail</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tiroir mobile / tablette */}
      <CompanyInfoBubbleModal
        company={company}
        isOpen={drawerOpen}
        onOpenChange={setDrawerOpen}
        onSelectEstablishment={handleOpenEstablishment}
        variant="modal-only"
      />

      {/* Modale détail établissement */}
      {company.establishments && company.establishments.length > 0 && (
        <EstablishmentModal
          establishments={company.establishments}
          selectedId={selectedEstId}
          isOpen={isEstModalOpen}
          onClose={() => setIsEstModalOpen(false)}
          companyName={company.name}
        />
      )}

      {/* 2. Scène principale : Tchat + Panneau contextuel */}
      <div className="flex-1 flex overflow-hidden w-full max-w-[1360px] mx-auto">
        <div className="flex-1 flex flex-col min-w-0 h-full relative">
          <main
            ref={mainScrollRef}
            onScroll={() => {
              const el = mainScrollRef.current;
              if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 100) {
                setHasNewReplyBelow(false);
              }
            }}
            role="log"
            aria-live="polite"
            className="flex-1 overflow-y-auto overscroll-contain px-3 sm:px-6 py-5 sm:py-7"
          >
            <div
              className={`mx-auto space-y-5 transition-all duration-300 ease-out ${
                showContextPanel ? "max-w-2xl" : "max-w-3xl"
              }`}
            >
              {/* En-tête éditorial sobre */}
              <CompanyHeroCard
                name={company.name}
                logoUrl={company.logoUrl}
                category={company.category}
                city={company.city}
                country={company.country}
                description={company.description}
                verified={company.verified}
                availabilityText={availability.automatedText}
                establishmentsCount={Array.isArray(company.establishments) ? company.establishments.length : 0}
              />

              {/* Fil de discussion */}
              <div className="space-y-4">
                {messages.map((m) => {
                  if (m.sender === "system") {
                    return (
                      <div key={m.id} className="flex items-center justify-center my-2">
                        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/[0.05] text-[11px] font-medium text-slate-600">
                          <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                          <span>{m.text}</span>
                          <span suppressHydrationWarning className="font-mono">• {m.time}</span>
                        </div>
                      </div>
                    );
                  }

                  const isCustomer = m.sender === "customer";

                  return (
                    <div
                      key={m.id}
                      className={`group flex flex-col ${isCustomer ? "items-end" : "items-start"}`}
                    >
                      <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] font-medium text-slate-500">
                        {isCustomer ? (
                          <span className="flex items-center gap-1 text-slate-500">
                            <User className="w-3 h-3 text-slate-400" />
                            <span>Vous</span>
                          </span>
                        ) : (
                          <span className="flex items-center gap-1.5 text-[#0D1B3D] font-semibold">
                            {String(m.senderName || "").toLowerCase().includes("assistant") ? (
                              <Sparkles className="w-3 h-3 text-[#0D1B3D]" />
                            ) : (
                              <Building2 className="w-3 h-3 text-slate-500" />
                            )}
                            <span>{m.senderName}</span>
                          </span>
                        )}
                        <span className="text-slate-300">·</span>
                        <span suppressHydrationWarning className="font-mono text-[10.5px] text-slate-400">
                          {m.time}
                        </span>
                        {m.id !== "msg-welcome" && (
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTarget({
                                id: m.id,
                                senderName: isCustomer ? "Vous" : m.senderName || company.name,
                                preview: m.text || "Pièce jointe",
                              });
                              textareaRef.current?.focus();
                            }}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity ml-1 p-0.5 rounded hover:bg-black/[0.06] text-slate-500 hover:text-slate-800 cursor-pointer"
                            title="Répondre à ce message"
                            aria-label="Répondre à ce message"
                          >
                            <CornerUpLeft className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <div
                        className={`max-w-[88%] sm:max-w-[76%] px-4 py-2.5 sm:px-4.5 sm:py-3 text-[13.5px] sm:text-[14px] leading-relaxed ${
                          isCustomer
                            ? "rounded-2xl rounded-tr-sm shadow-[0_1px_2px_rgba(13,27,61,0.08)]"
                            : "rounded-2xl rounded-tl-sm bg-white border border-[#E5E4DF] shadow-[0_1px_2px_rgba(13,27,61,0.04)] text-[#0D1B3D]"
                        } ${m.failed ? "ring-2 ring-rose-400" : ""}`}
                        style={
                          isCustomer
                            ? {
                                backgroundColor: "var(--company-primary, #0D1B3D)",
                                color: "var(--company-contrast, #FFFFFF)",
                              }
                            : undefined
                        }
                      >
                        {m.replyTo && (
                          <div
                            className={`mb-2 px-2.5 py-1.5 rounded-xl border-l-2 text-[11px] ${
                              isCustomer
                                ? "bg-white/15 border-white/60 text-white/95"
                                : "bg-slate-50 border-slate-400 text-slate-700"
                            }`}
                          >
                            <p className="font-semibold truncate">{m.replyTo.senderName}</p>
                            <p className="truncate opacity-85">{m.replyTo.preview}</p>
                          </div>
                        )}
                        {m.text &&
                          (isCustomer ? (
                            <p className="whitespace-pre-line break-words">{m.text}</p>
                          ) : (
                            <AiRichMessage content={m.text} />
                          ))}

                        {/* Pièces jointes réelles */}
                        {m.attachments && m.attachments.length > 0 && (
                          <div className={`${m.text ? "mt-2.5" : ""} space-y-2`}>
                            {m.attachments.some((att) => att.isImage) && (
                              <div className="grid grid-cols-2 gap-2 pt-0.5">
                                {m.attachments
                                  .filter((att) => att.isImage)
                                  .map((att) => (
                                    <a
                                      key={att.id}
                                      href={att.url || "#"}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="relative block rounded-xl overflow-hidden border border-black/15 bg-black/5 aspect-[4/3] group focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                                      title={`Ouvrir ${att.name}`}
                                    >
                                      {att.url ? (
                                        <img
                                          src={att.url}
                                          alt={att.name}
                                          className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                                        />
                                      ) : (
                                        <div className="w-full h-full flex items-center justify-center text-xs opacity-75">
                                          <ImageIcon className="w-4 h-4 mr-1" /> Image
                                        </div>
                                      )}
                                    </a>
                                  ))}
                              </div>
                            )}

                            {m.attachments.some((att) => !att.isImage) && (
                              <div className="space-y-1.5 pt-0.5">
                                {m.attachments
                                  .filter((att) => !att.isImage)
                                  .map((att) => (
                                    <a
                                      key={att.id}
                                      href={att.url || "#"}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      download={att.name}
                                      className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium border transition-colors ${
                                        isCustomer
                                          ? "bg-white/15 border-white/25 text-inherit hover:bg-white/25"
                                          : "bg-black/[0.03] border-black/[0.08] text-[#1D1D1F] hover:bg-black/[0.06]"
                                      }`}
                                    >
                                      <div
                                        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                                          isCustomer ? "bg-white/20" : "bg-black/[0.06]"
                                        }`}
                                      >
                                        <FileText className="w-3.5 h-3.5" />
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <p className="truncate font-semibold">{att.name}</p>
                                        <p className="text-[11px] opacity-80">{formatFileSize(att.size)}</p>
                                      </div>
                                      <ExternalLink className="w-3.5 h-3.5 opacity-70 shrink-0" />
                                    </a>
                                  ))}
                              </div>
                            )}
                          </div>
                        )}

                        {isCustomer && !m.failed && (
                          <div className="flex items-center justify-end gap-1 mt-1 text-[10px] opacity-80">
                            <Check className="w-3 h-3" />
                            <span>{m.id.startsWith("usr-") ? "Envoi…" : "Envoyé"}</span>
                          </div>
                        )}
                      </div>

                      {m.failed && m.retryPayload && (
                        <div className="flex items-center gap-2 mt-1.5 px-1 text-xs text-rose-700 font-medium">
                          <span>Échec d&apos;envoi</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleSend({
                                messageId: m.id,
                                text: m.retryPayload!.text,
                                attachments: m.retryPayload!.attachments,
                                replyTo: m.retryPayload!.replyTo,
                              })
                            }
                            className="inline-flex items-center gap-1 underline font-semibold hover:text-rose-900 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Réessayer</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Mini-cartes d'agences & suggestions rapides contextuelles sous la dernière réponse IA */}
                {!enterpriseTyping.active &&
                  !isSending &&
                  messages.length > 0 &&
                  messages[messages.length - 1].sender === "agent" && (
                    <div className="max-w-[85%] pl-1">
                      <AiContextualCards
                        lastAiText={messages[messages.length - 1].text || ""}
                        lastCustomerText={
                          [...messages]
                            .reverse()
                            .find((x) => x.sender === "customer")?.text || ""
                        }
                        establishments={company.establishments || []}
                        onQuickPrompt={(prompt) => handleSend(undefined, prompt)}
                        disabled={isSending}
                      />
                    </div>
                  )}

                {enterpriseTyping.active && (
                  <div className="flex flex-col items-start">
                    <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-[20px] rounded-bl-[4px] bg-white border border-[#E5E4DF] shadow-sm text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1" aria-hidden="true">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]/60 animate-bounce [animation-delay:-0.25s]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]/60 animate-bounce [animation-delay:-0.12s]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]/60 animate-bounce" />
                      </span>
                      <span className="font-medium text-[#0D1B3D]">
                        {enterpriseTyping.agentName && /assistant/i.test(enterpriseTyping.agentName)
                          ? "Assistant écrit…"
                          : "Un conseiller écrit…"}
                      </span>
                    </div>
                  </div>
                )}

                {isSending && (
                  <div className="flex items-center justify-end px-2 text-xs text-slate-600 font-medium">
                    <span>Transmission en cours...</span>
                  </div>
                )}

                {/* Fiche dossier vivante intégrée (progression, QR code, capture e-mail, résolution & CSAT en direct) */}
                {linkedTickets.length > 0 && (
                  <div ref={ticketCardsRef} className="space-y-3 pt-1" aria-label="Dossier de suivi enregistré">
                    {linkedTickets.map((tkt) => (
                      <InlineTicketCard
                        key={tkt.reference}
                        ticket={tkt}
                        collapsed={ticketNoticeCollapsed}
                        onContinueChat={() => {
                          setTicketNoticeCollapsed(true);
                          textareaRef.current?.focus();
                        }}
                        onExpand={() => setTicketNoticeCollapsed(false)}
                        onTicketMutated={async () => {
                          if (!conversationId || !sessionToken) return;
                          const res = await fetchPublicChatMessages(company.slug, conversationId, sessionToken);
                          if (Array.isArray(res.linkedTickets)) {
                            setLinkedTickets(res.linkedTickets);
                          }
                        }}
                      />
                    ))}
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            </div>
          </main>

          {/* 3. Compositeur flottant épuré */}
          <footer
            className="sticky bottom-0 z-20 bg-gradient-to-t from-[#FAFAF8] via-[#FAFAF8]/95 to-transparent px-3 sm:px-6 pt-2 pb-3 sm:pb-4 shrink-0"
            style={{
              paddingBottom: "max(0.875rem, env(safe-area-inset-bottom, 0px))",
              paddingLeft: "max(0.75rem, env(safe-area-inset-left, 0px))",
              paddingRight: "max(0.75rem, env(safe-area-inset-right, 0px))",
            }}
          >
            <div
              className={`mx-auto space-y-2 transition-all duration-300 ease-out ${
                showContextPanel ? "max-w-2xl" : "max-w-3xl"
              }`}
            >
              {hasNewReplyBelow && (
                <div className="flex justify-center pb-1">
                  <button
                    type="button"
                    onClick={() => {
                      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
                      setHasNewReplyBelow(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold shadow-md cursor-pointer transition-transform active:scale-95"
                    style={{
                      backgroundColor: "var(--company-primary)",
                      color: "var(--company-contrast)",
                    }}
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    <span>Nouvelle réponse du conseiller</span>
                  </button>
                </div>
              )}

              {/* Statut de relais conseiller en temps réel (salle d'attente active) */}
              {conversationId &&
                handoffStatus &&
                (handoffStatus.phase === "SEARCHING_ADVISOR" ||
                  handoffStatus.phase === "WAITING_OFFLINE" ||
                  handoffStatus.phase === "ADVISOR_JOINED") && (
                  <div
                    className={`px-3.5 py-2 rounded-xl border text-[12px] flex items-center justify-between gap-3 flex-wrap ${
                      handoffStatus.phase === "ADVISOR_JOINED"
                        ? "bg-[#F5F4F0] border-[#D8D6CE] text-[#0D1B3D]"
                        : handoffStatus.phase === "SEARCHING_ADVISOR"
                        ? "bg-amber-50/75 border-amber-200/80 text-amber-950"
                        : "bg-white border-[#E5E4DF] text-[#0D1B3D]"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          handoffStatus.phase === "ADVISOR_JOINED"
                            ? "bg-[#0D1B3D]"
                            : handoffStatus.phase === "SEARCHING_ADVISOR"
                            ? "bg-amber-500 animate-pulse"
                            : "bg-slate-400"
                        }`}
                      />
                      <span className="font-medium leading-snug">
                        {handoffStatus.phase === "ADVISOR_JOINED"
                          ? "En direct avec un conseiller"
                          : handoffStatus.phase === "SEARCHING_ADVISOR"
                          ? "Relais en cours vers un conseiller — vous pouvez ajouter des précisions ou une pièce jointe en attendant."
                          : "Nos conseillers sont momentanément occupés. Votre demande est enregistrée en priorité."}
                      </span>
                    </div>

                    {handoffStatus.phase === "WAITING_OFFLINE" && !emailSavedAddress && !showEmailForm && (
                      <button
                        type="button"
                        onClick={() => {
                          setAlertBannerDismissed(false);
                          setShowEmailForm(true);
                        }}
                        className="shrink-0 inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg bg-[#0D1B3D] text-white text-[11px] font-semibold hover:bg-[#162854] transition-colors cursor-pointer"
                      >
                        <Mail className="w-3 h-3" />
                        <span>Être averti par e-mail</span>
                      </button>
                    )}
                  </div>
                )}

              {/* Bandeau d'alerte hors-application (Web Push ou Email de repli) */}
              {conversationId && !alertBannerDismissed && (
                <div className="rounded-2xl bg-white/95 backdrop-blur-sm border border-black/[0.08] px-3.5 py-2.5 shadow-sm text-xs space-y-2">
                  {pushSubscribed || emailSavedAddress ? (
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-[#0D1B3D] font-medium min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-[#0D1B3D] shrink-0" />
                        <span className="truncate">
                          {pushSubscribed
                            ? "Alertes activées : vous serez prévenu même si vous quittez la page."
                            : `Rappel activé sur ${emailSavedAddress}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSoundEnabled((s) => !s)}
                          className="p-1 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-black/[0.05] cursor-pointer"
                          title={soundEnabled ? "Couper le son" : "Activer le son"}
                          aria-label={soundEnabled ? "Couper le son" : "Activer le son"}
                        >
                          {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                        </button>
                        {!emailSavedAddress && (
                          <button
                            type="button"
                            onClick={() => setShowEmailForm((v) => !v)}
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-950 underline cursor-pointer"
                          >
                            + Email
                          </button>
                        )}
                        {pushSubscribed && (
                          <button
                            type="button"
                            onClick={handleToggleClientPush}
                            className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            Désactiver
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-slate-700 min-w-0">
                        <Bell className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="font-medium">
                          {pushDenied
                            ? "Notifications bloquées dans le navigateur — recevez la réponse par email :"
                            : "Être averti dès qu'un conseiller répond (même page fermée)"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {pushSupported && !pushDenied && (
                          <button
                            type="button"
                            disabled={pushLoading}
                            onClick={handleToggleClientPush}
                            className="px-3 py-1 rounded-full text-[11px] font-semibold shadow-xs cursor-pointer transition-opacity disabled:opacity-50"
                            style={{
                              backgroundColor: "var(--company-primary)",
                              color: "var(--company-contrast)",
                            }}
                          >
                            {pushLoading ? "Activation..." : "Activer les alertes"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowEmailForm((v) => !v)}
                          className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#F5F5F7] hover:bg-black/[0.08] text-slate-700 cursor-pointer inline-flex items-center gap-1"
                        >
                          <Mail className="w-3 h-3" />
                          <span>Par email</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAlertBannerDismissed(true);
                            if (typeof window !== "undefined") {
                              localStorage.setItem(`zalisk_alert_dismissed_${company.slug}`, "true");
                            }
                          }}
                          className="p-1 text-slate-400 hover:text-slate-700 rounded-full cursor-pointer"
                          aria-label="Masquer le bandeau"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {(showEmailForm || pushDenied) && !emailSavedAddress && (
                    <form onSubmit={handleSaveNotifyEmail} className="flex items-center gap-2 pt-1">
                      <input
                        type="email"
                        required
                        value={notifyEmail}
                        onChange={(e) => setNotifyEmail(e.target.value)}
                        placeholder="Votre email pour recevoir la réponse…"
                        className="flex-1 h-8 px-3 rounded-xl bg-[#F5F5F7] border border-black/[0.10] text-xs text-[#1D1D1F] placeholder:text-slate-500 focus:outline-none focus:border-[var(--company-primary)]"
                      />
                      <button
                        type="submit"
                        disabled={emailSaving}
                        className="h-8 px-3 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: "var(--company-primary)",
                          color: "var(--company-contrast)",
                        }}
                      >
                        {emailSaving ? "..." : "Valider"}
                      </button>
                    </form>
                  )}
                  {emailError && <p className="text-[11px] text-rose-600">{emailError}</p>}
                </div>
              )}

              {uploadError && (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium"
                >
                  <span className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{uploadError}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setUploadError(null)}
                    aria-label="Fermer l'alerte"
                    className="p-1 text-rose-500 hover:text-rose-800 rounded-full cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Suggestions rapides au démarrage */}
              {messages.length <= 2 && !input && attachments.length === 0 && (
                <div className="flex items-center justify-start sm:justify-center gap-1.5 overflow-x-auto py-1">
                  {[
                    { label: "Infos sur l'entreprise", prompt: "Bonjour, je cherche des informations concernant votre entreprise." },
                    { label: "Agences & horaires", prompt: "Combien d'agences possédez-vous et quels sont vos horaires ?" },
                    { label: "Assistance technique", prompt: "Bonjour, j'ai besoin d'une assistance technique concernant un problème." },
                    { label: "Parler à un conseiller", prompt: "Bonjour, j'aimerais parler directement à un conseiller." },
                  ].map((pill, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setInput(pill.prompt);
                        if (textareaRef.current) {
                          textareaRef.current.focus();
                          textareaRef.current.style.height = "auto";
                          textareaRef.current.style.height = "52px";
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 h-7 rounded-lg text-[11.5px] font-medium bg-white hover:bg-[#F5F4F0] text-slate-600 hover:text-[#0D1B3D] border border-[#E5E4DF] transition-colors cursor-pointer whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
                    >
                      <span>{pill.label}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Capsule d'envoi épurée avec upload réel */}
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`relative flex flex-col w-full bg-white rounded-2xl border transition-all duration-200 shadow-[0_4px_20px_rgba(13,27,61,0.06)] ${
                  isDragging
                    ? "border-dashed ring-2 ring-[#0D1B3D]/20 bg-[#FAFAF8]"
                    : "border-[#E5E4DF] hover:border-[#D4D2C9] focus-within:border-[#0D1B3D]/40 focus-within:ring-4 focus-within:ring-[#0D1B3D]/[0.05]"
                }`}
              >
                {isDragging && (
                  <div
                    className="absolute inset-0 z-20 rounded-[28px] bg-white/95 backdrop-blur-sm flex items-center justify-center border-2 border-dashed pointer-events-none"
                    style={{ borderColor: "var(--company-primary)" }}
                  >
                    <div
                      className="flex items-center gap-2 font-semibold text-xs sm:text-sm"
                      style={{ color: "var(--company-primary)" }}
                    >
                      <FileUp className="w-5 h-5" />
                      <span>Déposez vos images ou documents ici (max 4 Mo)</span>
                    </div>
                  </div>
                )}

                {replyTarget && (
                  <div className="px-4 py-2 flex items-center justify-between gap-2 bg-slate-50 border-b border-black/[0.06] rounded-t-[28px] text-xs">
                    <div className="flex items-center gap-2 min-w-0 border-l-2 pl-2.5" style={{ borderColor: "var(--company-primary)" }}>
                      <div className="min-w-0">
                        <p className="font-semibold text-[#1D1D1F] truncate">
                          Répondre à {replyTarget.senderName}
                        </p>
                        <p className="text-slate-500 truncate text-[11px]">{replyTarget.preview}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      aria-label="Annuler la réponse ciblée"
                      className="p-1 rounded-full hover:bg-black/[0.06] text-slate-500 hover:text-slate-800 cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {attachments.length > 0 && (
                  <div className="p-3 pb-1.5 flex flex-wrap gap-2 border-b border-black/[0.05]">
                    {attachments.map((att) => (
                      <div
                        key={att.id}
                        className="relative flex items-center gap-2 pl-2 pr-2.5 py-1.5 rounded-2xl bg-[#F5F5F7] border border-black/[0.08] text-xs max-w-xs"
                      >
                        {att.isImage && att.url ? (
                          <div className="w-7 h-7 rounded-lg overflow-hidden shrink-0 bg-black/5 border border-black/10">
                            <img src={att.url} alt={att.name} className="w-full h-full object-cover" />
                          </div>
                        ) : (
                          <div className="w-7 h-7 rounded-lg bg-black/[0.05] flex items-center justify-center shrink-0 text-[#1D1D1F]">
                            <FileText className="w-3.5 h-3.5" />
                          </div>
                        )}
                        <div className="min-w-0 max-w-[120px] sm:max-w-[160px]">
                          <p className="text-[11px] font-semibold text-[#1D1D1F] truncate" title={att.name}>
                            {att.name}
                          </p>
                          <p className="text-[11px] text-slate-600">{formatFileSize(att.size)}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeAttachment(att.id)}
                          className="w-5 h-5 rounded-full bg-black/[0.08] hover:bg-black/15 text-slate-700 flex items-center justify-center transition-colors cursor-pointer ml-1 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
                          title="Supprimer cette pièce jointe"
                          aria-label={`Supprimer ${att.name}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-end gap-2 px-2.5 sm:px-4 py-2 sm:py-2.5 min-h-[56px]">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.doc,.docx,.xls,.xlsx,.txt"
                    onChange={handleFileInputChange}
                    className="hidden"
                  />

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isSending}
                    className="w-10 h-10 rounded-full flex items-center justify-center text-slate-700 hover:text-slate-950 bg-black/[0.05] hover:bg-black/[0.10] active:scale-95 transition-all shrink-0 cursor-pointer mb-0.5 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
                    title="Joindre une photo ou un document (PNG, JPG, PDF, max 4 Mo)"
                    aria-label="Ajouter une pièce jointe"
                  >
                    <Plus className="w-5 h-5 stroke-[2.2]" />
                  </button>

                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={input}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    onBlur={stopCustomerTypingNow}
                    onPaste={handlePaste}
                    aria-label={`Message pour ${company.name}`}
                    placeholder={`Écrivez votre message à ${company.name}...`}
                    className="flex-1 bg-transparent py-2.5 px-1 text-sm sm:text-[15px] text-[#1D1D1F] placeholder:text-slate-500 resize-none outline-none leading-relaxed max-h-44 min-h-[42px]"
                  />

                  <button
                    type="button"
                    disabled={isSending || (!input.trim() && attachments.length === 0)}
                    onClick={() => handleSend()}
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 mb-0.5 transition-all duration-150 active:scale-95 disabled:opacity-25 disabled:scale-100 disabled:cursor-not-allowed cursor-pointer shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] focus-visible:ring-offset-2"
                    style={{
                      backgroundColor: "var(--company-primary)",
                      color: "var(--company-contrast)",
                    }}
                    title="Envoyer votre message"
                    aria-label="Envoyer le message"
                  >
                    <ArrowUp className="w-5 h-5 stroke-[2.5]" />
                  </button>
                </div>
              </div>

              <div className="text-center text-[11px] text-slate-500 pt-0.5">
                <span>Espace client {company.name} · Échanges confidentiels</span>
              </div>
            </div>
          </footer>
        </div>

        {/* Panneau contextuel latéral Desktop sobre */}
        {showContextPanel && (
          <aside className="hidden lg:flex flex-col w-80 xl:w-[340px] shrink-0 border-l border-[#E5E4DF] bg-white overflow-y-auto p-4 space-y-3.5">
            {/* Carte identité */}
            <div
              className="rounded-2xl border p-4 shadow-sm space-y-3"
              style={{
                backgroundColor: "var(--company-surface, #FFFFFF)",
                borderColor: "var(--company-surface-border, rgba(0,0,0,0.08))",
              }}
            >
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-white border border-black/[0.08] shadow-sm flex items-center justify-center overflow-hidden shrink-0">
                  {company.logoUrl ? (
                    <img
                      src={company.logoUrl}
                      alt={company.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center font-bold text-sm"
                      style={{
                        backgroundColor: "var(--company-primary)",
                        color: "var(--company-contrast)",
                      }}
                    >
                      {initial}
                    </div>
                  )}
                </div>

                <div className="min-w-0">
                  <h3 className="text-sm font-bold tracking-tight text-[#1D1D1F] truncate">{company.name}</h3>
                  <p className="text-xs text-slate-600 truncate mt-0.5">
                    {company.category || "Service Client"}
                  </p>
                </div>
              </div>

              {company.description && (
                <p className="text-xs leading-relaxed text-slate-600 pt-2 border-t border-black/[0.05]">
                  {company.description}
                </p>
              )}
            </div>

            {/* Disponibilité */}
            <div
              className="rounded-2xl border p-4 shadow-sm space-y-3"
              style={{
                backgroundColor: "var(--company-surface, #FFFFFF)",
                borderColor: "var(--company-surface-border, rgba(0,0,0,0.08))",
              }}
            >
              <div className="flex items-center justify-between">
                <h4 className="text-[11px] uppercase tracking-wider font-bold text-slate-600">
                  Disponibilité du service
                </h4>
                {availability.timezoneDisplay && (
                  <span className="text-[11px] text-slate-600 font-mono">
                    {availability.timezoneDisplay}
                  </span>
                )}
              </div>

              <div className="space-y-2">
                <div className="p-3 rounded-xl bg-[#F5F5F7] flex items-start gap-2.5">
                  <Clock className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "var(--company-primary)" }} />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[#0D1B3D]" />
                      <p className="text-xs font-semibold text-[#1D1D1F]">Réception des demandes</p>
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                      {availability.automatedText}
                    </p>
                  </div>
                </div>

                <div
                  className={`p-3 rounded-xl flex items-start gap-2.5 ${
                    availability.isTemporarilyClosed
                      ? "bg-amber-500/10 border border-amber-500/25"
                      : "bg-[#F5F5F7]"
                  }`}
                >
                  {availability.isTemporarilyClosed ? (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  ) : (
                    <Calendar className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "var(--company-primary)" }} />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className={`w-2 h-2 rounded-full ${availability.statusBadge.dotColor}`} />
                      <p className="text-xs font-semibold text-[#1D1D1F]">
                        {availability.isTemporarilyClosed ? "Fermeture exceptionnelle" : "Conseillers SAV"}
                      </p>
                    </div>
                    <p
                      className={`text-[11px] mt-0.5 leading-relaxed ${
                        availability.isTemporarilyClosed ? "text-amber-950 font-medium" : "text-slate-600"
                      }`}
                    >
                      {availability.humanText}
                    </p>
                  </div>
                </div>

                {availability.weeklySchedule && availability.weeklySchedule.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-black/[0.05]">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-600">
                        Horaires d&apos;ouverture
                      </p>
                      <span className="text-[11px] text-slate-500">Heure locale</span>
                    </div>
                    <div className="divide-y divide-black/[0.04] text-xs">
                      {availability.weeklySchedule.map((day) => (
                        <div key={day.key} className="py-1.5 flex items-center justify-between">
                          <span className={`font-medium ${day.isOpen ? "text-[#1D1D1F]" : "text-slate-500"}`}>
                            {day.label}
                          </span>
                          <span
                            className={
                              day.isOpen
                                ? "font-semibold text-[#1D1D1F]"
                                : "text-slate-500 italic text-[11px]"
                            }
                          >
                            {day.hoursText}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Canaux directs */}
            {(whatsappUrl || company.supportPhone || company.supportEmail || company.website) && (
              <div className="space-y-2">
                <h4 className="text-[11px] font-bold tracking-wider text-slate-600 uppercase px-1">
                  Canaux directs
                </h4>

                <div
                  className="rounded-2xl bg-white border divide-y divide-black/[0.05] overflow-hidden shadow-sm"
                  style={{
                    borderColor: "var(--company-surface-border, rgba(0,0,0,0.08))",
                  }}
                >
                  {whatsappUrl && (
                    <a
                      href={whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between p-3.5 hover:bg-black/[0.02] transition-colors group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0D1B3D]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-black/[0.04] text-[#0D1B3D] flex items-center justify-center shrink-0">
                          <MessageSquare className="w-4 h-4 fill-current" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1D1D1F]">WhatsApp</p>
                          <p className="text-[11px] font-mono text-slate-600 truncate">
                            {company.supportWhatsApp}
                          </p>
                        </div>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-500 group-hover:text-[#1D1D1F] transition-colors shrink-0" />
                    </a>
                  )}

                  {company.supportPhone && (
                    <a
                      href={`tel:${company.supportPhone.replace(/\s+/g, "")}`}
                      className="flex items-center justify-between p-3.5 hover:bg-black/[0.02] transition-colors group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0D1B3D]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-black/[0.04] text-[#1D1D1F] flex items-center justify-center shrink-0">
                          <Phone className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1D1D1F]">Téléphone SAV</p>
                          <p className="text-[11px] font-mono text-slate-600 truncate">
                            {company.supportPhone}
                          </p>
                        </div>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-500 group-hover:text-[#1D1D1F] transition-colors shrink-0" />
                    </a>
                  )}

                  {company.supportEmail && (
                    <a
                      href={`mailto:${company.supportEmail}?subject=${encodeURIComponent(
                        `Demande SAV — ${company.name}`
                      )}`}
                      className="flex items-center justify-between p-3.5 hover:bg-black/[0.02] transition-colors group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0D1B3D]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-black/[0.04] text-[#1D1D1F] flex items-center justify-center shrink-0">
                          <Mail className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1D1D1F]">E-mail</p>
                          <p className="text-[11px] font-mono text-slate-600 truncate">
                            {company.supportEmail}
                          </p>
                        </div>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-500 group-hover:text-[#1D1D1F] transition-colors shrink-0" />
                    </a>
                  )}

                  {company.website && (
                    <a
                      href={company.website}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between p-3.5 hover:bg-black/[0.02] transition-colors group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0D1B3D]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-black/[0.04] text-[#1D1D1F] flex items-center justify-center shrink-0">
                          <Globe className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1D1D1F]">Site Web</p>
                          <p className="text-[11px] font-mono text-slate-600 truncate">
                            {company.website}
                          </p>
                        </div>
                      </div>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-500 group-hover:text-[#1D1D1F] transition-colors shrink-0" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Établissements — Boutons accessibles + typographie lisible (>= 11px) */}
            {company.establishments && company.establishments.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-1.5">
                    <h4 className="text-[11px] font-bold tracking-wider text-slate-600 uppercase">
                      Nos établissements ({company.establishments.length})
                    </h4>
                  </div>
                </div>

                {company.establishments.length === 1 ? (
                  (() => {
                    const est = company.establishments[0];
                    const typeLabels: Record<string, string> = {
                      HEADQUARTERS: "Siège social",
                      BRANCH: "Agence",
                      STORE: "Boutique",
                      POINT_OF_SALE: "Point de vente",
                      SERVICE_POINT: "Comptoir SAV",
                      PICKUP_POINT: "Point relais",
                      TECH_CENTER: "Centre technique",
                      OTHER: "Établissement",
                    };
                    const typeLabel = typeLabels[est.type] || "Établissement";
                    return (
                      <button
                        type="button"
                        onClick={() => handleOpenEstablishment(est.id)}
                        className="w-full text-left group relative rounded-2xl overflow-hidden border border-black/[0.08] bg-white shadow-sm hover:shadow-md transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
                      >
                        {est.imageUrl ? (
                          <div className="relative aspect-[16/10] w-full max-h-52 overflow-hidden bg-slate-100">
                            <img
                              src={est.imageUrl}
                              alt={est.name}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            />
                            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/15" />
                            <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-1.5">
                              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-white/95 text-slate-900 shadow-sm">
                                {typeLabel}
                              </span>
                              {est.isMain && (
                                <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-500 text-white shadow-sm">
                                  ★ Siège
                                </span>
                              )}
                            </div>
                            <div className="absolute bottom-0 inset-x-0 p-3 text-white">
                              <p className="font-bold text-sm leading-tight truncate">{est.name}</p>
                              <p className="text-[11px] text-white/90 flex items-center gap-1 mt-0.5">
                                <MapPin className="w-3 h-3 text-rose-400 shrink-0" />
                                <span className="truncate">{[est.city, est.country].filter(Boolean).join(", ") || est.address}</span>
                              </p>
                            </div>
                          </div>
                        ) : (
                          <div className="p-4 space-y-2 bg-white">
                            <div className="flex items-center justify-between">
                              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                                {typeLabel}
                              </span>
                              {est.isMain && (
                                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                  ★ Siège
                                </span>
                              )}
                            </div>
                            <p className="font-bold text-sm text-[#1D1D1F]">{est.name}</p>
                            <p className="text-xs text-slate-600 flex items-center gap-1">
                              <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                              <span>{[est.city, est.country].filter(Boolean).join(", ") || est.address}</span>
                            </p>
                            <div className="pt-2 border-t border-black/[0.05] flex items-center justify-between text-xs text-[#0D1B3D] font-semibold">
                              <span>Consulter la fiche</span>
                              <span className="group-hover:translate-x-0.5 transition-transform">→</span>
                            </div>
                          </div>
                        )}
                      </button>
                    );
                  })()
                ) : (
                  <div className="space-y-2">
                    <div className="max-h-[380px] overflow-y-auto pr-0.5 space-y-2">
                      <div className="grid grid-cols-1 gap-2.5">
                        {company.establishments.map((est) => {
                          const typeLabels: Record<string, string> = {
                            HEADQUARTERS: "Siège social",
                            BRANCH: "Agence",
                            STORE: "Boutique",
                            POINT_OF_SALE: "Point de vente",
                            SERVICE_POINT: "Comptoir SAV",
                            PICKUP_POINT: "Point relais",
                            TECH_CENTER: "Centre technique",
                            OTHER: "Établissement",
                          };
                          const typeLabel = typeLabels[est.type] || "Établissement";

                          return (
                            <button
                              key={est.id}
                              type="button"
                              onClick={() => handleOpenEstablishment(est.id)}
                              className="w-full text-left group rounded-xl overflow-hidden border border-black/[0.08] bg-white shadow-sm hover:shadow-md transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]"
                            >
                              {est.imageUrl ? (
                                <div className="relative w-full h-28 overflow-hidden bg-slate-100">
                                  <img
                                    src={est.imageUrl}
                                    alt={est.name}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                  />
                                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/15" />
                                  <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                                    <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-white/95 text-slate-900 truncate">
                                      {typeLabel}
                                    </span>
                                    {est.isMain && (
                                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-500 text-white shrink-0">
                                        ★ Siège
                                      </span>
                                    )}
                                  </div>
                                  <div className="absolute bottom-0 inset-x-0 p-2.5 text-white">
                                    <p className="font-bold text-xs leading-tight truncate">{est.name}</p>
                                    <p className="text-[11px] text-white/90 flex items-center gap-1 mt-0.5 truncate">
                                      <MapPin className="w-3 h-3 text-rose-400 shrink-0" />
                                      <span className="truncate">{est.city || est.address}</span>
                                    </p>
                                  </div>
                                </div>
                              ) : (
                                <div className="p-3 flex items-start justify-between gap-2">
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-800 border border-slate-200">
                                        {typeLabel}
                                      </span>
                                      {est.isMain && (
                                        <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                          ★ Siège
                                        </span>
                                      )}
                                    </div>
                                    <p className="font-bold text-xs text-[#1D1D1F] truncate">{est.name}</p>
                                    <p className="text-[11px] text-slate-600 flex items-center gap-1 truncate">
                                      <MapPin className="w-3 h-3 text-rose-500 shrink-0" />
                                      <span className="truncate">{est.city || est.address}</span>
                                    </p>
                                  </div>
                                  <Store className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 text-center">
                      Sélectionnez un établissement pour voir ses détails
                    </p>
                  </div>
                )}
              </div>
            ) : (company.address || company.city) ? (
              <div className="space-y-2">
                <h4 className="text-[11px] font-bold tracking-wider text-slate-600 uppercase px-1">
                  Implantation
                </h4>
                <div
                  className="p-3.5 rounded-2xl border shadow-sm flex items-start gap-3"
                  style={{
                    backgroundColor: "var(--company-surface, #FFFFFF)",
                    borderColor: "var(--company-surface-border, rgba(0,0,0,0.08))",
                  }}
                >
                  <div
                    className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: "var(--company-secondary, rgba(0,0,0,0.04))",
                      color: "var(--company-primary)",
                    }}
                  >
                    <MapPin className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#1D1D1F]">Adresse</p>
                    <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                      {[company.address, company.city, company.country].filter(Boolean).join(", ")}
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Réassurance Zalisk */}
            <div className="mt-auto pt-2">
              <div
                className="p-3.5 rounded-2xl border flex items-start gap-3 text-slate-600"
                style={{
                  backgroundColor: "var(--company-surface, rgba(255,255,255,0.8))",
                  borderColor: "var(--company-surface-border, rgba(0,0,0,0.08))",
                }}
              >
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: "var(--company-secondary, rgba(0,0,0,0.04))",
                    color: "var(--company-primary)",
                  }}
                >
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <p className="text-[11px] leading-relaxed">
                  Vos échanges et pièces jointes sont transmis directement à l&apos;équipe support de l&apos;entreprise.
                </p>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
