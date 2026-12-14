'use client';

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'motion/react';
import {
  MessageSquare,
  Layers,
  RefreshCw,
  Search,
  X,
  Zap,
} from 'lucide-react';
import { useWorkspace } from '@/components/workspace/WorkspaceContext';
import { agentApi, workspaceApi } from '@/lib/api';
import {
  AgentConversationItem,
  ConversationCopilotState,
  ConversationReplyTo,
} from '@/types/workspace';
import {
  PulseConstellationCanvas,
  PulseCanvasMessageEvent,
  PulseCanvasNewNodeEvent,
  PulseCanvasTicketEvent,
} from '@/components/pulse/PulseConstellationCanvas';
import { PulseConversationSheet } from '@/components/pulse/PulseConversationSheet';
import { PulseTicketSheet } from '@/components/pulse/PulseTicketSheet';
import type { PulseTicketItem, SpatialTicketNode } from '@/components/pulse/pulseSpatialLayout';
import {
  PulseReadStore,
  getPulseReadStorageKey,
  loadPulseReadStore,
  savePulseReadStore,
  computeConversationUnreadCount,
  markConversationAsReadInStore,
  markConversationAsUnreadInStore,
  incrementConversationUnreadInStore,
  matchesConversationFilter,
  matchesConversationSearch,
  applyIncomingPulseEventToConversations,
  applyIncomingPulseEventToTickets,
  normalizeWorkspaceTicketToPulse,
  normalizeAgentTicketToPulse,
  getConversationLastTimestamp,
} from '@/components/pulse/pulseState';
import { ConversationListPane } from '@/components/conversations/ConversationListPane';
import { ConversationThreadPane } from '@/components/conversations/ConversationThreadPane';
import {
  ConversationContextDrawer,
  TeamMemberOption,
} from '@/components/conversations/ConversationContextDrawer';

export interface ConversationsViewProps {
  previewConversations?: AgentConversationItem[];
}

export function ConversationsView({ previewConversations }: ConversationsViewProps = {}) {
  const {
    currentWorkspace,
    userRole,
    actualRole,
    user,
    sseStatus: globalSseStatus,
    myPresence,
    setActiveViewedConversationId,
    dismissPulseConversationNotifications,
    setIsMobileConversationThread,
    markConversationReadServer,
    markConversationUnreadServer,
  } = useWorkspace();

  const [viewMode, setViewMode] = useState<'classic' | 'pulse'>('classic');
  const prefersReducedMotion = useReducedMotion();

  const switchViewMode = useCallback((nextMode: 'classic' | 'pulse') => {
    setViewMode(nextMode);
    if (typeof window !== 'undefined' && !previewConversations) {
      const url = new URL(window.location.href);
      if (nextMode === 'pulse') {
        url.searchParams.set('view', 'pulse');
      } else {
        url.searchParams.delete('view');
      }
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      window.dispatchEvent(
        new CustomEvent('zalisk:conversations-view-changed', { detail: { view: nextMode } })
      );
    }
  }, [previewConversations]);

  useEffect(() => {
    if (typeof window === 'undefined' || previewConversations) return;
    const syncFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      setViewMode(params.get('view') === 'pulse' ? 'pulse' : 'classic');
    };
    syncFromUrl();

    const handleCustom = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: 'classic' | 'pulse' }>).detail;
      if (detail?.view === 'pulse' || detail?.view === 'classic') {
        setViewMode(detail.view);
      }
    };

    window.addEventListener('popstate', syncFromUrl);
    window.addEventListener('zalisk:conversations-view-changed', handleCustom);
    return () => {
      window.removeEventListener('popstate', syncFromUrl);
      window.removeEventListener('zalisk:conversations-view-changed', handleCustom);
    };
  }, [previewConversations]);
  const [conversations, setConversations] = useState<AgentConversationItem[]>(
    previewConversations || []
  );
  const [pulseTickets, setPulseTickets] = useState<PulseTicketItem[]>([]);
  const [selectedPulseTicketNode, setSelectedPulseTicketNode] = useState<SpatialTicketNode | null>(null);
  const [ticketPulseEvent, setTicketPulseEvent] = useState<PulseCanvasTicketEvent | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(
    previewConversations?.[0]?.id || null
  );
  const [loading, setLoading] = useState(!previewConversations);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [convScope, setConvScope] = useState<'default' | 'mine' | 'shared' | 'unassigned' | 'ai'>('default');
  const [searchTerm, setSearchTerm] = useState('');
  const isSupervisor = ['OWNER', 'ADMIN', 'MANAGER'].includes(userRole);
  const isActualSupervisor = ['OWNER', 'ADMIN', 'MANAGER'].includes(actualRole);
  const pulseContext: 'workspace' | 'agent' = userRole === 'AGENT' ? 'agent' : 'workspace';
  const [myAvailability, setMyAvailability] = useState<'AVAILABLE' | 'BUSY' | 'DND'>('AVAILABLE');
  const [availabilityBusy, setAvailabilityBusy] = useState(false);

  // Isole filtres et sélection lors d'un changement de contexte (Workspace ↔ Espace Agent)
  const prevPulseContextRef = useRef(pulseContext);
  useEffect(() => {
    if (prevPulseContextRef.current !== pulseContext) {
      prevPulseContextRef.current = pulseContext;
      setFilterStatus('ALL');
      setConvScope('default');
      setSearchTerm('');
      setIsPulseDrawerOpen(false);
      setSelectedPulseTicketNode(null);
    }
  }, [pulseContext]);

  // Charge la disponibilité réelle du conseiller pour le Hub personnel Pulse Agent
  useEffect(() => {
    if (previewConversations || !currentWorkspace?.id) return;
    let cancelled = false;
    agentApi
      .getProfile(currentWorkspace.id)
      .then((profile: any) => {
        if (cancelled) return;
        const av = String(profile?.availability || '').toUpperCase();
        if (av === 'AVAILABLE' || av === 'BUSY' || av === 'DND') {
          setMyAvailability(av);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [previewConversations, currentWorkspace?.id]);

  const handleUpdateMyAvailability = useCallback(
    async (nextAvailability: 'AVAILABLE' | 'BUSY' | 'DND') => {
      if (!currentWorkspace?.id || previewConversations || availabilityBusy) return;
      setAvailabilityBusy(true);
      try {
        await agentApi.updateProfile(currentWorkspace.id, { availability: nextAvailability });
        setMyAvailability(nextAvailability);
      } catch (err: any) {
        setFeedback({
          type: 'error',
          text: err?.message || 'Impossible de mettre à jour votre disponibilité.',
        });
      } finally {
        setAvailabilityBusy(false);
      }
    },
    [currentWorkspace?.id, previewConversations, availabilityBusy]
  );

  // Mobile navigation & drawers
  const [isMobileViewingThread, setIsMobileViewingThread] = useState(false);
  const [isContextDrawerOpen, setIsContextDrawerOpen] = useState(false);
  const [contextDrawerTab, setContextDrawerTab] = useState<'dossier' | 'copilot'>('dossier');
  const [isPulseDrawerOpen, setIsPulseDrawerOpen] = useState(false);

  // Copilote IA (RAG + Vision/OCR) state — strictement en mode COPILOT (aucun envoi automatique)
  const [copilotState, setCopilotState] = useState<ConversationCopilotState | null>(null);
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotAnalyzing, setCopilotAnalyzing] = useState(false);
  const [copilotReformulating, setCopilotReformulating] = useState(false);
  const [copilotError, setCopilotError] = useState<string | null>(null);
  const activeUsedCopilotRef = useRef<{ insightId: string; edited: boolean } | null>(null);
  const [workspaceAutonomyMode, setWorkspaceAutonomyMode] = useState<
    'COPILOT' | 'CONTROLLED_AUTOMATION' | 'ADVANCED_AUTONOMY'
  >('COPILOT');

  useEffect(() => {
    if (previewConversations || !currentWorkspace?.id) return;
    let cancelled = false;
    workspaceApi
      .getAiConfig(currentWorkspace.id)
      .then((res: any) => {
        if (cancelled) return;
        const mode = res?.config?.autonomyMode || res?.runtime?.activeAutonomyMode;
        if (mode === 'CONTROLLED_AUTOMATION' || mode === 'COPILOT' || mode === 'ADVANCED_AUTONOMY') {
          setWorkspaceAutonomyMode(mode);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentWorkspace?.id, previewConversations]);

  // Active conversation details & pagination
  const [teamMembers, setTeamMembers] = useState<TeamMemberOption[]>([]);
  const [activeConvDetails, setActiveConvDetails] = useState<AgentConversationItem | null>(null);
  const [activeThreadMessages, setActiveThreadMessages] = useState<AgentConversationItem['messages']>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);

  // Typing indicators (ephemeral client typing map + agent throttle refs)
  const [typingByConv, setTypingByConv] = useState<
    Record<string, { isTyping: boolean; customerName?: string; expiresAt: number }>
  >({});
  const lastAgentTypingPingAtRef = useRef<Record<string, number>>({});
  const stopAgentTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAgentTypingConvRef = useRef<string | null>(null);

  // Collaboration / Reassign / Share / Assistance
  const [reassignTargetId, setReassignTargetId] = useState<string>('');
  const [reassignReason, setReassignReason] = useState<string>('');
  const [shareTargetId, setShareTargetId] = useState<string>('');
  const [shareAccessLevel, setShareAccessLevel] = useState<'READ_ONLY' | 'CONTRIBUTE'>('CONTRIBUTE');
  const [assistanceNote, setAssistanceNote] = useState<string>('');
  const [showAssistanceForm, setShowAssistanceForm] = useState(false);
  const [collabBusy, setCollabBusy] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Ticket creation modal
  const [isLinkTicketModalOpen, setIsLinkTicketModalOpen] = useState(false);
  const [ticketTitle, setTicketTitle] = useState('');
  const [ticketPriority, setTicketPriority] = useState('MEDIUM');
  const [ticketCustomerEmail, setTicketCustomerEmail] = useState('');
  const [creatingTicket, setCreatingTicket] = useState(false);

  // Canned responses modal + injection bridge
  const [isCannedResponsesModalOpen, setIsCannedResponsesModalOpen] = useState(false);
  const [cannedCategoryFilter, setCannedCategoryFilter] = useState('ALL');
  const [cannedSearchTerm, setCannedSearchTerm] = useState('');
  const [injectedCannedSnippet, setInjectedCannedSnippet] = useState<{ id: number; text: string } | null>(
    null
  );

  // Pulse real-time read tracking & animations
  const readStorageKey = useMemo(
    () => (previewConversations ? null : getPulseReadStorageKey(currentWorkspace?.id, user?.id)),
    [previewConversations, currentWorkspace?.id, user?.id]
  );
  const [readStore, setReadStore] = useState<PulseReadStore>({ readAt: {}, unreadCounts: {} });
  const [pulseEvent, setPulseEvent] = useState<PulseCanvasMessageEvent | null>(null);
  const [newNodeEvent, setNewNodeEvent] = useState<PulseCanvasNewNodeEvent | null>(null);

  const activeConvIdRef = useRef(activeConvId);
  activeConvIdRef.current = activeConvId;
  const processedPulseEventIdsRef = useRef<Set<string>>(new Set());

  const isThreadActivelyVisible =
    Boolean(activeConvId) &&
    (viewMode === 'pulse'
      ? isPulseDrawerOpen
      : isMobileViewingThread || (typeof window !== 'undefined' && window.innerWidth >= 768));
  const isThreadActivelyVisibleRef = useRef(isThreadActivelyVisible);
  isThreadActivelyVisibleRef.current = isThreadActivelyVisible;

  useEffect(() => {
    setReadStore(loadPulseReadStore(readStorageKey));
  }, [readStorageKey]);

  // Open desktop dossier panel cleanly by default on wide screens (>= 1280px)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1280) {
      setIsContextDrawerOpen(true);
    }
  }, []);

  // Periodic cleanup of expired typing indicators (9s safety TTL)
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setTypingByConv((prev) => {
        let changed = false;
        const next: typeof prev = {};
        Object.entries(prev).forEach(([cid, entry]) => {
          if (entry.isTyping && entry.expiresAt > now) {
            next[cid] = entry;
          } else {
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }, 2000);
    return () => clearInterval(timer);
  }, []);

  // Synchroniser l'affichage mobile (masquer la barre inférieure lorsque le conseiller est dans un fil)
  useEffect(() => {
    setIsMobileConversationThread(Boolean(isMobileViewingThread && viewMode === 'classic'));
    return () => setIsMobileConversationThread(false);
  }, [isMobileViewingThread, viewMode, setIsMobileConversationThread]);

  // Deep-link ?id=<conversationId>, ?search=<term> et ?view=pulse
  useEffect(() => {
    if (previewConversations || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const convParam = params.get('id');
    const searchParam = params.get('search');
    const viewParam = params.get('view');
    if (viewParam === 'pulse') {
      setViewMode('pulse');
    }
    if (searchParam && searchParam.trim()) {
      setSearchTerm(searchParam.trim());
    }
    if (convParam) {
      setActiveConvId(convParam);
      activeConvIdRef.current = convParam;
      if (viewParam === 'pulse') {
        setIsPulseDrawerOpen(true);
      } else if (window.innerWidth < 768) {
        setIsMobileViewingThread(true);
      }
    }
  }, [previewConversations]);

  const markConversationRead = useCallback(
    (conversationId: string, messageTimestampMs?: number) => {
      if (!conversationId) return;
      setReadStore((prev) => {
        const next = markConversationAsReadInStore(prev, conversationId, messageTimestampMs);
        savePulseReadStore(readStorageKey, next);
        return next;
      });
      if (!previewConversations) {
        void markConversationReadServer(conversationId);
      }
    },
    [readStorageKey, previewConversations, markConversationReadServer]
  );

  const markConversationUnread = useCallback(
    (conversationId: string) => {
      if (!conversationId) return;
      setReadStore((prev) => {
        const next = markConversationAsUnreadInStore(prev, conversationId);
        savePulseReadStore(readStorageKey, next);
        return next;
      });
      if (!previewConversations) {
        void markConversationUnreadServer(conversationId);
      }
    },
    [readStorageKey, previewConversations, markConversationUnreadServer]
  );

  // Stop agent typing helper
  const emitAgentTyping = useCallback(
    (convId: string | null, isTyping: boolean) => {
      if (previewConversations || !currentWorkspace?.id || !convId) return;

      if (!isTyping) {
        if (stopAgentTypingTimerRef.current) {
          clearTimeout(stopAgentTypingTimerRef.current);
          stopAgentTypingTimerRef.current = null;
        }
        if (activeAgentTypingConvRef.current === convId) {
          activeAgentTypingConvRef.current = null;
          lastAgentTypingPingAtRef.current[convId] = 0;
          agentApi.sendTyping(currentWorkspace.id, convId, false).catch(() => {});
        }
        return;
      }

      const now = Date.now();
      const lastPing = lastAgentTypingPingAtRef.current[convId] || 0;
      if (activeAgentTypingConvRef.current !== convId || now - lastPing >= 2500) {
        activeAgentTypingConvRef.current = convId;
        lastAgentTypingPingAtRef.current[convId] = now;
        agentApi.sendTyping(currentWorkspace.id, convId, true).catch(() => {});
      }

      if (stopAgentTypingTimerRef.current) {
        clearTimeout(stopAgentTypingTimerRef.current);
      }
      stopAgentTypingTimerRef.current = setTimeout(() => {
        emitAgentTyping(convId, false);
      }, 4000);
    },
    [previewConversations, currentWorkspace?.id]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPageHide = () => {
      if (activeAgentTypingConvRef.current) {
        emitAgentTyping(activeAgentTypingConvRef.current, false);
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      if (activeAgentTypingConvRef.current) {
        emitAgentTyping(activeAgentTypingConvRef.current, false);
      }
    };
  }, [emitAgentTyping]);

  // Load active conversation messages with progressive pagination (limit 60)
  const loadActiveConversationThread = useCallback(
    async (convId: string, isSilent = false) => {
      if (previewConversations || !currentWorkspace?.id || !convId) return;
      if (!isSilent) setLoadingThread(true);
      try {
        const details = await agentApi.getConversationDetails(currentWorkspace.id, convId, {
          limit: 60,
        });
        if (details && activeConvIdRef.current === convId) {
          setActiveConvDetails(details);
          setHasMoreMessages(Boolean(details.hasMoreMessages));
          if (Array.isArray(details.messages)) {
            setActiveThreadMessages(details.messages);
          }
          if (details.customerTyping?.isTyping) {
            setTypingByConv((prev) => ({
              ...prev,
              [convId]: {
                isTyping: true,
                customerName: details.customerTyping.customerName,
                expiresAt: Date.now() + 9000,
              },
            }));
          }
        }
      } catch (err) {
        console.error('Failed to load active conversation thread:', err);
      } finally {
        if (!isSilent) setLoadingThread(false);
      }
    },
    [previewConversations, currentWorkspace?.id]
  );

  const loadConversationCopilot = useCallback(
    async (convId: string, isSilent = false) => {
      if (previewConversations || !currentWorkspace?.id || !convId) return;
      if (!isSilent) setCopilotLoading(true);
      setCopilotError(null);
      try {
        const data = await agentApi.getConversationCopilot(currentWorkspace.id, convId);
        if (activeConvIdRef.current === convId) {
          setCopilotState(data || null);
        }
      } catch {
        // Non-blocking: conversation remains 100% usable if Copilot backend is unavailable
      } finally {
        if (!isSilent) setCopilotLoading(false);
      }
    },
    [previewConversations, currentWorkspace?.id]
  );

  useEffect(() => {
    activeUsedCopilotRef.current = null;
    if (!activeConvId) {
      setCopilotState(null);
      return;
    }
    void loadConversationCopilot(activeConvId);
  }, [activeConvId, loadConversationCopilot]);

  const handleRefreshCopilot = useCallback(
    async (forceRefresh = false) => {
      if (previewConversations || !currentWorkspace?.id || !activeConvId || copilotAnalyzing) return;
      setCopilotAnalyzing(true);
      setCopilotError(null);
      try {
        const insight = await agentApi.triggerConversationCopilot(currentWorkspace.id, activeConvId, {
          forceRefresh,
        });
        if (activeConvIdRef.current === activeConvId) {
          setCopilotState((prev) => ({
            ragEnabled: prev?.ragEnabled ?? true,
            visionEnabled: prev?.visionEnabled ?? false,
            storageAvailable: prev?.storageAvailable ?? true,
            autonomy: prev?.autonomy || {
              effectiveMode: 'COPILOT',
              allowAutoSend: false,
              executionPolicy: 'MANUAL_AGENT_ONLY',
            },
            latestInsight: insight,
            attachmentAnalyses: prev?.attachmentAnalyses || [],
            ticketProposal: prev?.ticketProposal || null,
          }));
          void loadConversationCopilot(activeConvId, true);
        }
      } catch (err: any) {
        setCopilotError(err?.message || "Impossible d'analyser la demande pour le moment.");
      } finally {
        setCopilotAnalyzing(false);
      }
    },
    [previewConversations, currentWorkspace?.id, activeConvId, copilotAnalyzing]
  );

  const handleInsertCopilotText = useCallback(
    (text: string, meta: { insightId: string; edited: boolean }) => {
      if (!text.trim() || !currentWorkspace?.id || !activeConvId) return;
      activeUsedCopilotRef.current = meta;
      setInjectedCannedSnippet({ id: Date.now(), text: text.trim() });
      agentApi
        .trackCopilotProposalEvent(currentWorkspace.id, activeConvId, meta.insightId, {
          eventType: 'USED',
          edited: meta.edited,
        })
        .catch(() => {});
      setCopilotState((prev) =>
        prev?.latestInsight && prev.latestInsight.insightId === meta.insightId
          ? {
              ...prev,
              latestInsight: {
                ...prev.latestInsight,
                proposal: {
                  ...prev.latestInsight.proposal,
                  usedByAgent: true,
                  editedByAgent: prev.latestInsight.proposal.editedByAgent || meta.edited,
                },
              },
            }
          : prev
      );
    },
    [currentWorkspace?.id, activeConvId]
  );

  const handleReformulateCopilot = useCallback(
    async (insightId: string, tone: 'concise' | 'empathetic' | 'detailed'): Promise<string | null> => {
      if (previewConversations || !currentWorkspace?.id || !activeConvId) return null;
      setCopilotReformulating(true);
      setCopilotError(null);
      try {
        const res = await agentApi.reformulateCopilotProposal(
          currentWorkspace.id,
          activeConvId,
          insightId,
          tone
        );
        const reformulatedText = res?.reformulatedText || null;
        if (reformulatedText) {
          setCopilotState((prev) =>
            prev?.latestInsight && prev.latestInsight.insightId === insightId
              ? {
                  ...prev,
                  latestInsight: {
                    ...prev.latestInsight,
                    proposal: {
                      ...prev.latestInsight.proposal,
                      currentText: reformulatedText,
                      reformulationsCount:
                        res.reformulationsCount ?? prev.latestInsight.proposal.reformulationsCount + 1,
                    },
                  },
                }
              : prev
          );
        }
        return reformulatedText;
      } catch (err: any) {
        setCopilotError(err?.message || 'Reformulation momentanément indisponible.');
        return null;
      } finally {
        setCopilotReformulating(false);
      }
    },
    [previewConversations, currentWorkspace?.id, activeConvId]
  );

  const handleCopilotProposalEdited = useCallback(
    (insightId: string) => {
      if (previewConversations || !currentWorkspace?.id || !activeConvId) return;
      agentApi
        .trackCopilotProposalEvent(currentWorkspace.id, activeConvId, insightId, {
          eventType: 'EDITED',
          edited: true,
        })
        .catch(() => {});
    },
    [previewConversations, currentWorkspace?.id, activeConvId]
  );

  const handleLoadOlderMessages = useCallback(async () => {
    if (
      previewConversations ||
      !currentWorkspace?.id ||
      !activeConvId ||
      loadingOlderMessages ||
      activeThreadMessages.length === 0
    ) {
      return;
    }
    const oldestId = activeThreadMessages[0]?.id;
    if (!oldestId) return;

    setLoadingOlderMessages(true);
    try {
      const older = await agentApi.getConversationDetails(currentWorkspace.id, activeConvId, {
        limit: 50,
        beforeId: oldestId,
      });
      if (older && Array.isArray(older.messages) && activeConvIdRef.current === activeConvId) {
        setHasMoreMessages(Boolean(older.hasMoreMessages));
        setActiveThreadMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const uniqueOlder = older.messages.filter((m: any) => !seen.has(m.id));
          return [...uniqueOlder, ...prev];
        });
      }
    } catch (err) {
      console.error('Failed to load older messages:', err);
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [
    previewConversations,
    currentWorkspace?.id,
    activeConvId,
    loadingOlderMessages,
    activeThreadMessages,
  ]);

  // Team members (with live Redis presence + workload) for Pulse anchors, reassignment & shares
  const fetchTeamMembers = useCallback(() => {
    if (previewConversations || !currentWorkspace?.id) return;
    workspaceApi
      .getTeamMembers(currentWorkspace.id)
      .then((list) => {
        if (Array.isArray(list)) setTeamMembers(list);
      })
      .catch(() => {});
  }, [previewConversations, currentWorkspace?.id]);

  useEffect(() => {
    fetchTeamMembers();
    if (previewConversations || !currentWorkspace?.id) return;
    // Refresh live presence & capacities periodically while in Pulse
    const timer = setInterval(() => {
      fetchTeamMembers();
    }, 25_000);
    return () => clearInterval(timer);
  }, [fetchTeamMembers, previewConversations, currentWorkspace?.id]);

  // Fetch conversations list (enforces personal scope in Agent context on top of backend RBAC)
  const fetchConversations = useCallback(
    async (selectId?: string, isSilent = false) => {
      if (previewConversations || !currentWorkspace?.id) return;
      if (!isSilent) setLoading(true);
      try {
        const effectiveFetchScope: 'default' | 'mine' | 'shared' | 'unassigned' | 'ai' =
          pulseContext === 'agent'
            ? convScope === 'shared'
              ? 'shared'
              : convScope === 'ai'
              ? 'ai'
              : isActualSupervisor
              ? 'mine'
              : 'default'
            : convScope;

        const data = await agentApi.getConversations(currentWorkspace.id, effectiveFetchScope, {
          search: searchTerm.trim() || undefined,
          limit: 120,
        });
        const rawItems = Array.isArray(data) ? data : (data as any)?.conversations || [];
        const uniqueById = new Map<string, AgentConversationItem>();
        rawItems.forEach((item: AgentConversationItem) => {
          if (item && item.id) uniqueById.set(item.id, item);
        });
        const items = Array.from(uniqueById.values());
        setConversations(items);
        if (items.length > 0 && !searchTerm.trim()) {
          const targetId = selectId || activeConvIdRef.current;
          if (targetId && items.some((c) => c.id === targetId)) {
            setActiveConvId(targetId);
          } else if (!activeConvIdRef.current) {
            setActiveConvId(items[0].id);
          }
        }
      } catch (err) {
        console.error('Failed to fetch conversations:', err);
      } finally {
        if (!isSilent) setLoading(false);
      }
    },
    [previewConversations, currentWorkspace?.id, pulseContext, isActualSupervisor, convScope, searchTerm]
  );

  // Fetch authorized tickets for unified Pulse supervision (Workspace vs Agent strict RBAC)
  const fetchPulseTickets = useCallback(async () => {
    if (previewConversations || !currentWorkspace?.id) return;
    try {
      const unique = new Map<string, PulseTicketItem>();

      if (pulseContext === 'workspace' && isActualSupervisor) {
        const rawList = await workspaceApi.getTickets(currentWorkspace.id);
        for (const raw of Array.isArray(rawList) ? rawList : []) {
          const normalized = normalizeWorkspaceTicketToPulse(raw);
          if (normalized) unique.set(normalized.id, normalized);
        }
      } else {
        const [assignedRes, sharedList, historyList] = await Promise.all([
          agentApi.getMyTickets(currentWorkspace.id, { limit: 100 }).catch(() => ({ tickets: [] })),
          agentApi.getSharedTickets(currentWorkspace.id).catch(() => []),
          agentApi.getHistoryTickets(currentWorkspace.id).catch(() => []),
        ]);

        const addAgentTickets = (list: any[], isShared: boolean) => {
          for (const raw of Array.isArray(list) ? list : []) {
            const normalized = normalizeAgentTicketToPulse(raw, {
              isShared,
              currentUserId: user?.id || null,
            });
            if (normalized && !unique.has(normalized.id)) {
              unique.set(normalized.id, normalized);
            }
          }
        };

        addAgentTickets(assignedRes?.tickets || [], false);
        addAgentTickets(sharedList || [], true);
        addAgentTickets((historyList || []).slice(0, 30), false);
      }

      const nextList = Array.from(unique.values());
      setPulseTickets(nextList);

      // Keep open ticket sheet synchronized with live server state
      setSelectedPulseTicketNode((prev) => {
        if (!prev) return null;
        const fresh = unique.get(prev.id);
        if (!fresh) return null;
        return {
          ...prev,
          ticket: fresh,
          assignedAgentId: fresh.assignedAgentId || null,
          assignedAgentName: fresh.assignedAgentName || null,
          isUnassigned: fresh.status === 'PENDING_ASSIGNMENT' || !fresh.assignedAgentId,
          isResolved: fresh.status === 'RESOLVED' || fresh.status === 'CLOSED',
          conversationId: fresh.conversationId || null,
        };
      });
    } catch (err) {
      console.error('Failed to fetch Pulse tickets:', err);
    }
  }, [previewConversations, currentWorkspace?.id, pulseContext, isActualSupervisor, user?.id]);

  // Load tickets whenever Pulse is active (and refresh on workspace/context change)
  useEffect(() => {
    if (previewConversations || !currentWorkspace?.id) return;
    if (viewMode === 'pulse') {
      fetchPulseTickets();
    }
  }, [fetchPulseTickets, previewConversations, currentWorkspace?.id, viewMode]);

  // Initial + debounced fetch when workspace / scope / search changes
  useEffect(() => {
    if (previewConversations) return;
    const timer = setTimeout(() => {
      fetchConversations();
    }, searchTerm ? 260 : 0);
    return () => clearTimeout(timer);
  }, [fetchConversations, previewConversations, searchTerm]);

  // Load details on conversation change
  useEffect(() => {
    if (previewConversations) return;
    const prevTypingConv = activeAgentTypingConvRef.current;
    if (prevTypingConv && prevTypingConv !== activeConvId) {
      emitAgentTyping(prevTypingConv, false);
    }

    if (activeConvId) {
      const localConv = conversations.find((c) => c.id === activeConvId);
      setActiveConvDetails(null);
      setActiveThreadMessages(localConv?.messages || []);
      setHasMoreMessages(false);
      setFeedback(null);
      loadActiveConversationThread(activeConvId);
    } else {
      setActiveConvDetails(null);
      setActiveThreadMessages([]);
      setHasMoreMessages(false);
    }
  }, [activeConvId, previewConversations, loadActiveConversationThread, emitAgentTyping]);

  // Real-time SSE handler
  const handlePulseEvent = useCallback(
    (event: any) => {
      if (!event?.type) return;

      if (event.type === 'CONVERSATION_TYPING' && event.conversationId) {
        if (event.actorType === 'CUSTOMER') {
          setTypingByConv((prev) => {
            if (!event.isTyping) {
              if (!prev[event.conversationId]) return prev;
              const next = { ...prev };
              delete next[event.conversationId];
              return next;
            }
            return {
              ...prev,
              [event.conversationId]: {
                isTyping: true,
                customerName: event.actorName || undefined,
                expiresAt: Date.now() + 9000,
              },
            };
          });
        }
        return;
      }

      if (event.id) {
        if (processedPulseEventIdsRef.current.has(event.id)) return;
        processedPulseEventIdsRef.current.add(event.id);
        if (processedPulseEventIdsRef.current.size > 250) {
          const oldest = processedPulseEventIdsRef.current.values().next().value;
          if (oldest) processedPulseEventIdsRef.current.delete(oldest);
        }
      }

      if (event.type === 'PULSE_MESSAGE_CREATED' && event.conversationId) {
        const isClientMessage =
          typeof event.isClientMessage === 'boolean'
            ? event.isClientMessage
            : event.senderType === 'CUSTOMER';

        if (isClientMessage) {
          setTypingByConv((prev) => {
            if (!prev[event.conversationId]) return prev;
            const next = { ...prev };
            delete next[event.conversationId];
            return next;
          });
        }

        const isCurrentlyViewed =
          activeConvIdRef.current === event.conversationId && isThreadActivelyVisibleRef.current;

        setConversations((prev) => applyIncomingPulseEventToConversations(prev, event));

        if (isClientMessage && !event.isInternalNote) {
          if (isCurrentlyViewed) {
            const msgTs = event.timestamp ? new Date(event.timestamp).getTime() : Date.now();
            markConversationRead(event.conversationId, msgTs);
          } else {
            setReadStore((prev) => {
              const next = incrementConversationUnreadInStore(prev, event.conversationId);
              savePulseReadStore(readStorageKey, next);
              return next;
            });
          }
        } else if (!event.isInternalNote && event.senderType !== 'AI') {
          markConversationRead(event.conversationId);
        }

        setPulseEvent({
          eventId: event.id,
          conversationId: event.conversationId,
          timestamp: Date.now(),
          isClientMessage,
          senderType: event.senderType,
        });

        fetchConversations(undefined, true);
        if (event.conversationId === activeConvIdRef.current) {
          loadActiveConversationThread(event.conversationId, true);
          if (isClientMessage && !event.isInternalNote) {
            setTimeout(() => {
              if (activeConvIdRef.current === event.conversationId) {
                void loadConversationCopilot(event.conversationId, true);
              }
            }, 2200);
          }
        }
      } else if (event.type === 'PULSE_CONVERSATION_CREATED' && event.conversationId) {
        setConversations((prev) => applyIncomingPulseEventToConversations(prev, event));
        setReadStore((prev) => {
          const next = incrementConversationUnreadInStore(prev, event.conversationId);
          savePulseReadStore(readStorageKey, next);
          return next;
        });
        setNewNodeEvent({
          eventId: event.id,
          conversationId: event.conversationId,
          timestamp: Date.now(),
        });
        fetchConversations(undefined, true);
      } else if (event.type === 'PULSE_CONVERSATION_READ' && event.conversationId) {
        markConversationRead(event.conversationId);
        fetchConversations(undefined, true);
      } else if (
        [
          'PULSE_CONVERSATION_UPDATED',
          'CONVERSATION_ASSIGNED',
          'CONVERSATION_REASSIGNED',
          'CONVERSATION_SHARED',
          'CONVERSATION_UNASSIGNED',
          'HELP_REQUESTED',
          'AI_SUPERVISION_UPDATED',
          'AI_HANDOFF_PROPOSED',
          'AI_HANDOFF_ACCEPTED',
          'AI_HANDOFF_DECLINED',
          'AI_HUMAN_TAKEOVER',
        ].includes(event.type)
      ) {
        if (event.conversationId) {
          setConversations((prev) => applyIncomingPulseEventToConversations(prev, event));
        }
        fetchConversations(undefined, true);
        fetchTeamMembers();
        if (event.conversationId && event.conversationId === activeConvIdRef.current) {
          loadActiveConversationThread(event.conversationId, true);
        }
      } else if (
        [
          'TICKET_CREATED',
          'TICKET_UPDATED',
          'TICKET_STATUS_CHANGED',
          'TICKET_PRIORITY_CHANGED',
          'TICKET_ASSIGNED',
          'TICKET_REASSIGNED',
          'TICKET_SHARED',
        ].includes(event.type)
      ) {
        if (event.ticketId) {
          setPulseTickets((prev) => applyIncomingPulseEventToTickets(prev, event));
          setTicketPulseEvent({
            eventId: event.id,
            ticketId: event.ticketId,
            timestamp: Date.now(),
          });
        }
        fetchPulseTickets();
      }
    },
    [
      fetchConversations,
      fetchPulseTickets,
      fetchTeamMembers,
      loadActiveConversationThread,
      loadConversationCopilot,
      markConversationRead,
      readStorageKey,
    ]
  );

  const handleFullSync = useCallback(async () => {
    await Promise.all([
      fetchConversations(undefined, true),
      viewMode === 'pulse' ? fetchPulseTickets() : Promise.resolve(),
    ]);
    if (activeConvIdRef.current) {
      await loadActiveConversationThread(activeConvIdRef.current, true);
    }
  }, [fetchConversations, fetchPulseTickets, loadActiveConversationThread, viewMode]);

  const sseStatus = previewConversations ? 'connected' : globalSseStatus;

  // Global active read suppression
  useEffect(() => {
    if (previewConversations) return;
    if (activeConvId && isThreadActivelyVisible) {
      setActiveViewedConversationId(activeConvId);
      dismissPulseConversationNotifications(activeConvId);
      const current = conversations.find((c) => c.id === activeConvId);
      const latestTs = current ? getConversationLastTimestamp(current) : Date.now();
      markConversationRead(activeConvId, latestTs);
    } else {
      setActiveViewedConversationId(null);
    }
    return () => {
      setActiveViewedConversationId(null);
    };
  }, [
    activeConvId,
    isThreadActivelyVisible,
    previewConversations,
    conversations,
    setActiveViewedConversationId,
    dismissPulseConversationNotifications,
    markConversationRead,
  ]);

  useEffect(() => {
    if (previewConversations || typeof window === 'undefined') return;
    const onPulseEvent = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail) handlePulseEvent(detail);
    };
    const onPulseSync = () => handleFullSync();
    const onSelectConv = (e: Event) => {
      const convId = (e as CustomEvent).detail?.conversationId;
      if (convId) {
        setActiveConvId(convId);
        setIsMobileViewingThread(true);
        if (viewMode === 'pulse') {
          setIsPulseDrawerOpen(true);
        }
      }
    };

    window.addEventListener('zadesk:pulse-event', onPulseEvent);
    window.addEventListener('zadesk:pulse-sync', onPulseSync);
    window.addEventListener('zadesk:select-conversation', onSelectConv);
    return () => {
      window.removeEventListener('zadesk:pulse-event', onPulseEvent);
      window.removeEventListener('zadesk:pulse-sync', onPulseSync);
      window.removeEventListener('zadesk:select-conversation', onSelectConv);
    };
  }, [previewConversations, handlePulseEvent, handleFullSync, viewMode]);

  const getUnreadCount = useCallback(
    (conv: AgentConversationItem) => computeConversationUnreadCount(conv, readStore),
    [readStore]
  );

  const unreadCountsMap = useMemo(() => {
    const map: Record<string, number> = {};
    conversations.forEach((c) => {
      map[c.id] = getUnreadCount(c);
    });
    return map;
  }, [conversations, getUnreadCount]);

  const typingBooleanMap = useMemo(() => {
    const map: Record<string, boolean> = {};
    Object.entries(typingByConv).forEach(([cid, entry]) => {
      if (entry.isTyping) map[cid] = true;
    });
    return map;
  }, [typingByConv]);

  const totalUnreadCount = useMemo(
    () => Object.values(unreadCountsMap).reduce((sum, n) => sum + (n > 0 ? 1 : 0), 0),
    [unreadCountsMap]
  );

  const filterCounts = useMemo(() => {
    let unread = 0;
    let active = 0;
    let waiting = 0;
    let resolved = 0;
    conversations.forEach((c) => {
      if ((unreadCountsMap[c.id] || 0) > 0) unread += 1;
      if (c.status === 'RESOLVED' || c.status === 'CLOSED') resolved += 1;
      else if (c.status === 'WAITING_CUSTOMER') waiting += 1;
      else active += 1;
    });
    return {
      all: conversations.length,
      unread,
      active,
      waiting,
      resolved,
    };
  }, [conversations, unreadCountsMap]);

  const filteredConversations = useMemo(() => {
    return conversations
      .filter((c) => {
        const unread = unreadCountsMap[c.id] || 0;
        return (
          matchesConversationFilter(c, unread, filterStatus) &&
          matchesConversationSearch(c, searchTerm)
        );
      })
      .sort((a, b) => getConversationLastTimestamp(b) - getConversationLastTimestamp(a));
  }, [conversations, unreadCountsMap, filterStatus, searchTerm]);

  const activeConvBase = conversations.find((c) => c.id === activeConvId) || null;
  const activeConv = activeConvBase
    ? activeConvDetails && activeConvDetails.id === activeConvBase.id
      ? { ...activeConvBase, ...activeConvDetails }
      : activeConvBase
    : null;

  const activeConvWithThread: AgentConversationItem | null = activeConv
    ? {
        ...activeConv,
        hasMoreMessages,
        messages:
          activeThreadMessages.length > 0 ? activeThreadMessages : activeConv.messages || [],
      }
    : null;

  // Send message unified handler (supports text + attachments + replyTo + internalNote)
  const handleSendUnifiedMessage = async (payload: {
    content: string;
    isInternalNote: boolean;
    attachments?: Array<{ name: string; type: string; size?: number; dataBase64: string }>;
    replyTo?: ConversationReplyTo | null;
  }): Promise<boolean> => {
    if (!activeConv || sendingMessage) return false;
    setSendingMessage(true);
    setFeedback(null);

    if (previewConversations) {
      const newMsg = {
        id: `preview-msg-${Date.now()}`,
        senderType: (payload.isInternalNote ? 'INTERNAL_NOTE' : 'AGENT_REPLY') as
          | 'INTERNAL_NOTE'
          | 'AGENT_REPLY',
        senderName: user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : 'Agent SAV',
        content: payload.content,
        replyTo: payload.replyTo || null,
        createdAt: new Date().toISOString(),
        isInternalNote: payload.isInternalNote,
      };
      setActiveThreadMessages((prev) => [...prev, newMsg]);
      setSendingMessage(false);
      return true;
    }

    if (!currentWorkspace) {
      setSendingMessage(false);
      return false;
    }

    try {
      const savedMsg = await agentApi.sendMessage(currentWorkspace.id, activeConv.id, {
        content: payload.content,
        isInternalNote: payload.isInternalNote,
        attachments: payload.attachments,
        replyTo: payload.replyTo,
      });

      markConversationRead(activeConv.id, Date.now());
      if (savedMsg?.id) {
        setActiveThreadMessages((prev) =>
          prev.some((m) => m.id === savedMsg.id) ? prev : [...prev, savedMsg]
        );
        // Traceability: if agent manually sent a client reply after using a Copilot proposal
        if (!payload.isInternalNote && activeUsedCopilotRef.current) {
          const used = activeUsedCopilotRef.current;
          activeUsedCopilotRef.current = null;
          agentApi
            .trackCopilotProposalEvent(currentWorkspace.id, activeConv.id, used.insightId, {
              eventType: 'SENT',
              edited: used.edited,
              sentMessageId: savedMsg.id,
            })
            .catch(() => {});
        }
      }

      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      return true;
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Erreur lors de l'envoi du message.",
      });
      return false;
    } finally {
      setSendingMessage(false);
    }
  };

  const handleDrawerSendMessage = async (
    text: string,
    internalNote: boolean,
    extra?: { replyTo?: ConversationReplyTo | null }
  ): Promise<boolean> => {
    return handleSendUnifiedMessage({
      content: text,
      isInternalNote: internalNote,
      replyTo: extra?.replyTo || null,
    });
  };

  const handleSelectConversation = (convId: string) => {
    setActiveConvId(convId);
    setIsMobileViewingThread(true);
    dismissPulseConversationNotifications(convId);
    const target = conversations.find((c) => c.id === convId);
    const latestTs = target ? getConversationLastTimestamp(target) : Date.now();
    markConversationRead(convId, latestTs);
  };

  const handleToggleAiPause = async (paused: boolean) => {
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      await agentApi.toggleConversationAiPause(currentWorkspace.id, activeConv.id, paused);
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text: paused
          ? "Assistant mis en pause sur cette conversation : vous avez la main."
          : "Assistant réactivé sur cette conversation.",
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Impossible de modifier l'état de l'assistant.",
      });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleTakeOverConversation = async () => {
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      await agentApi.takeOverConversation(currentWorkspace.id, activeConv.id);
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text: "Vous avez pris la main sur cette conversation. L'IA est suspendue.",
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Impossible de prendre la main sur cette conversation.",
      });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleAcceptHandoffProposal = async () => {
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      await agentApi.acceptHandoffProposal(currentWorkspace.id, activeConv.id);
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text: "Reprise confirmée : la conversation vous est désormais attribuée.",
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Impossible d'accepter cette proposition de reprise.",
      });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleDeclineHandoffProposal = async () => {
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      const res = await agentApi.declineHandoffProposal(currentWorkspace.id, activeConv.id);
      await Promise.all([
        fetchConversations(undefined, true),
        loadActiveConversationThread(activeConv.id, true).catch(() => {}),
      ]);
      const nextCand = res?.nextProposal?.proposedAgentName;
      setFeedback({
        type: 'success',
        text: nextCand
          ? `Proposition déclinée. Relais proposé à ${nextCand}.`
          : "Proposition déclinée. Conversation replacée en file d'attente.",
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Impossible de décliner cette proposition.",
      });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleProposeConversationHandoff = async () => {
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      const res = await agentApi.proposeConversationHandoff(currentWorkspace.id, activeConv.id);
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text: res?.proposedAgentName
          ? `Relais proposé au conseiller pressenti : ${res.proposedAgentName}.`
          : "Aucun conseiller disponible actuellement — dossier maintenu en file d'attente.",
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || "Impossible de relancer l'affectation.",
      });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleUpdateConvStatus = async (
    status: 'ACTIVE' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED',
    targetConvId?: string
  ) => {
    const convId = targetConvId || activeConv?.id;
    if (!currentWorkspace || !convId || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      await agentApi.updateConversationStatus(currentWorkspace.id, convId, status);
      await Promise.all([
        fetchConversations(convId, true),
        loadActiveConversationThread(convId, true),
      ]);
      setFeedback({
        type: 'success',
        text:
          status === 'RESOLVED' || status === 'CLOSED'
            ? 'Conversation clôturée.'
            : status === 'WAITING_CUSTOMER'
            ? 'Conversation marquée en attente client.'
            : 'Conversation réouverte.',
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec de mise à jour du statut.' });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleReassignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !activeConv || !reassignTargetId || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      await agentApi.reassignConversation(currentWorkspace.id, activeConv.id, {
        newAgentId: reassignTargetId === 'UNASSIGN' ? null : reassignTargetId,
        reason: reassignReason.trim() || undefined,
      });
      setReassignTargetId('');
      setReassignReason('');
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      fetchTeamMembers();
      setFeedback({ type: 'success', text: 'Attribution mise à jour.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec de la réattribution.' });
    } finally {
      setCollabBusy(false);
    }
  };

  const handlePulseDragAssign = useCallback(
    async (
      conversationId: string,
      newAgentId: string | null
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!currentWorkspace || previewConversations) {
        return { ok: false, error: 'Action indisponible dans ce contexte.' };
      }
      if (!isSupervisor) {
        return {
          ok: false,
          error: 'Seul un responsable autorisé peut réattribuer une conversation.',
        };
      }
      try {
        await agentApi.reassignConversation(currentWorkspace.id, conversationId, {
          newAgentId,
          reason: 'PULSE_DRAG_ASSIGN',
        });
        await Promise.all([
          fetchConversations(conversationId, true),
          activeConvIdRef.current === conversationId
            ? loadActiveConversationThread(conversationId, true)
            : Promise.resolve(),
        ]);
        fetchTeamMembers();
        return { ok: true };
      } catch (err: any) {
        return {
          ok: false,
          error: err?.message || "Impossible de mettre à jour l'attribution.",
        };
      }
    },
    [
      currentWorkspace,
      previewConversations,
      isSupervisor,
      fetchConversations,
      loadActiveConversationThread,
      fetchTeamMembers,
    ]
  );

  const handleShareSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !activeConv || !shareTargetId || collabBusy) return;
    setCollabBusy(true);
    setFeedback(null);
    try {
      await agentApi.shareConversation(currentWorkspace.id, activeConv.id, {
        targetAgentId: shareTargetId,
        accessLevel: shareAccessLevel,
      });
      setShareTargetId('');
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({ type: 'success', text: 'Conversation partagée.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec du partage.' });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleRevokeShare = async (agentId: string) => {
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    try {
      await agentApi.revokeConversationShare(currentWorkspace.id, activeConv.id, agentId);
      await loadActiveConversationThread(activeConv.id, true);
      setFeedback({ type: 'success', text: 'Partage révoqué.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Impossible de révoquer.' });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleRequestAssistance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !activeConv || collabBusy) return;
    setCollabBusy(true);
    try {
      await agentApi.requestConversationAssistance(currentWorkspace.id, activeConv.id, {
        message: assistanceNote.trim() || undefined,
      });
      setAssistanceNote('');
      setShowAssistanceForm(false);
      setFeedback({
        type: 'success',
        text: "Demande d'assistance envoyée aux superviseurs.",
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || "Échec de l'envoi." });
    } finally {
      setCollabBusy(false);
    }
  };

  const detectEmailFromActiveThread = () => {
    if (activeConv?.customerEmail) return activeConv.customerEmail;
    const msgs = activeThreadMessages || activeConvDetails?.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.senderType !== 'CUSTOMER') continue;
      const m = String(msgs[i]?.content || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      if (m) return m[0];
    }
    return '';
  };

  const handleOpenLinkTicketModal = () => {
    setTicketCustomerEmail(detectEmailFromActiveThread());
    setIsLinkTicketModalOpen(true);
  };

  const handleLinkTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !activeConv || !ticketTitle.trim() || creatingTicket) return;
    setCreatingTicket(true);
    setFeedback(null);
    try {
      const cleanEmail = ticketCustomerEmail.trim();
      await agentApi.linkConversationTicket(currentWorkspace.id, activeConv.id, {
        title: ticketTitle.trim(),
        priority: ticketPriority,
        category: activeConv.category || 'Général',
        customerEmail: cleanEmail || undefined,
      });
      setIsLinkTicketModalOpen(false);
      setTicketTitle('');
      setTicketCustomerEmail('');
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text: cleanEmail
          ? `Ticket créé, affiché dans le chat et envoyé par e-mail à ${cleanEmail}.`
          : 'Ticket créé et affiché dans le chat client (aucun e-mail client renseigné).',
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec de création du ticket.' });
    } finally {
      setCreatingTicket(false);
    }
  };

  const handleQuickUpdateLinkedTicket = async (payload: {
    ticketId: string;
    status?: 'OPEN' | 'IN_PROGRESS' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED';
    handlingMode?: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
    resolutionSummary?: string;
    customerEmail?: string;
  }) => {
    if (!currentWorkspace || !activeConv) return;
    setFeedback(null);
    try {
      await agentApi.updateTicket(currentWorkspace.id, payload.ticketId, {
        status: payload.status,
        handlingMode: payload.handlingMode,
        resolutionSummary: payload.resolutionSummary,
        customerEmail: payload.customerEmail,
      });
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text:
          payload.status === 'RESOLVED'
            ? 'Ticket marqué comme résolu — le client peut confirmer ou contester directement dans le chat.'
            : payload.status === 'CLOSED'
            ? 'Ticket clôturé définitivement.'
            : 'Fiche ticket mise à jour.',
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Impossible de mettre à jour ce ticket.' });
    }
  };

  const handleResendLinkedTicketEmail = async (payload: { ticketId: string; customerEmail: string }) => {
    if (!currentWorkspace || !activeConv) return;
    setFeedback(null);
    try {
      await agentApi.resendTicketEmail(currentWorkspace.id, payload.ticketId, {
        customerEmail: payload.customerEmail,
      });
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
      ]);
      setFeedback({
        type: 'success',
        text: `Fiche dossier et QR code envoyés par e-mail à ${payload.customerEmail}.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || "Impossible d'envoyer l'e-mail client." });
    }
  };

  const handleCreateProposedTicket = async (payload: {
    title: string;
    description: string;
    category: string;
    priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
    handlingMode: 'REMOTE' | 'IN_AGENCY' | 'HYBRID';
  }) => {
    if (!currentWorkspace || !activeConv) return;
    setFeedback(null);
    try {
      await agentApi.linkConversationTicket(currentWorkspace.id, activeConv.id, {
        title: payload.title,
        description: payload.description,
        category: payload.category,
        priority: payload.priority,
        handlingMode: payload.handlingMode,
        sourceOrigin: 'AI_PROPOSED',
      });
      await Promise.all([
        fetchConversations(activeConv.id, true),
        loadActiveConversationThread(activeConv.id, true),
        loadConversationCopilot(activeConv.id, true),
      ]);
      setFeedback({ type: 'success', text: 'Ticket validé, créé et relié à la conversation.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec de création du ticket.' });
      throw err;
    }
  };

  const handleAttachMessageToTicket = async (payload: {
    ticketId: string;
    messageId: string;
    isPublic?: boolean;
  }) => {
    if (!currentWorkspace || !activeConv) return;
    setFeedback(null);
    try {
      await agentApi.attachMessageToTicket(currentWorkspace.id, payload.ticketId, {
        messageId: payload.messageId,
        isPublic: payload.isPublic !== false,
      });
      await loadConversationCopilot(activeConv.id, true);
      setFeedback({ type: 'success', text: 'Précision client rattachée au dossier existant.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec du rattachement au dossier.' });
      throw err;
    }
  };

  const handleRebalanceQueue = async () => {
    if (!currentWorkspace || collabBusy) return;
    setCollabBusy(true);
    try {
      const res = await agentApi.rebalanceConversations(currentWorkspace.id);
      await fetchConversations(undefined, true);
      setFeedback({
        type: 'success',
        text: `${res?.assignedCount ?? 0} conversation(s) réattribuée(s).`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Échec du rééquilibrage.' });
    } finally {
      setCollabBusy(false);
    }
  };

  const cannedResponsesList = useMemo(() => {
    if (
      Array.isArray(currentWorkspace?.cannedResponses) &&
      currentWorkspace.cannedResponses.length > 0
    ) {
      return currentWorkspace.cannedResponses;
    }
    return [
      {
        id: 'cr-1',
        title: 'Prise en charge immédiate',
        category: 'Accueil',
        shortcut: '/bonjour',
        content:
          "Bonjour ! Votre demande a bien été reçue par notre service client. Nous l'examinons et revenons vers vous très rapidement.",
      },
      {
        id: 'cr-2',
        title: 'Demande de précision / photo',
        category: 'Suivi',
        shortcut: '/details',
        content:
          'Pour traiter votre dossier au plus vite, pourriez-vous nous transmettre une photo ou votre numéro de référence ?',
      },
      {
        id: 'cr-3',
        title: 'Délais de traitement SAV',
        category: 'Délais',
        shortcut: '/delais',
        content:
          'Nos équipes interviennent sous 24h à 48h ouvrées. Vous serez prévenu dès la mise à jour de votre dossier.',
      },
      {
        id: 'cr-4',
        title: 'Clôture et résolution',
        category: 'Clôture',
        shortcut: '/cloture',
        content:
          'Votre demande est désormais résolue. N’hésitez pas à nous écrire si vous avez besoin d’aide supplémentaire.',
      },
    ];
  }, [currentWorkspace?.cannedResponses]);

  const filteredCannedResponses = useMemo(() => {
    return cannedResponsesList.filter((cr: any) => {
      if (cannedCategoryFilter !== 'ALL' && cr.category !== cannedCategoryFilter) return false;
      if (cannedSearchTerm) {
        const q = cannedSearchTerm.toLowerCase();
        return (
          cr.title.toLowerCase().includes(q) ||
          cr.content.toLowerCase().includes(q) ||
          (cr.shortcut && cr.shortcut.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [cannedResponsesList, cannedCategoryFilter, cannedSearchTerm]);

  const cannedCategories = useMemo(() => {
    const cats = Array.from(new Set(cannedResponsesList.map((c: any) => c.category || 'Général')));
    return ['ALL', ...cats];
  }, [cannedResponsesList]);

  const openConversationsCount = useMemo(
    () => conversations.filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED').length,
    [conversations]
  );

  const unassignedConversationsCount = useMemo(
    () =>
      conversations.filter(
        (c) => !c.assignedAgentId && c.status !== 'RESOLVED' && c.status !== 'CLOSED'
      ).length,
    [conversations]
  );

  const sharedThreadProps = {
    conversation: activeConvWithThread,
    loadingDetails: loadingThread,
    loadingOlderMessages,
    onLoadOlderMessages: handleLoadOlderMessages,
    onBackMobile: () => setIsMobileViewingThread(false),
    onOpenPulseForConv: () => {
      switchViewMode('pulse');
    },
    showContextDrawer: isContextDrawerOpen,
    onToggleContextDrawer: () => {
      if (isContextDrawerOpen && contextDrawerTab === 'dossier') {
        setIsContextDrawerOpen(false);
      } else {
        setContextDrawerTab('dossier');
        setIsContextDrawerOpen(true);
      }
    },
    onOpenCopilotPanel: () => {
      if (isContextDrawerOpen && contextDrawerTab === 'copilot') {
        setIsContextDrawerOpen(false);
      } else {
        setContextDrawerTab('copilot');
        setIsContextDrawerOpen(true);
      }
    },
    copilotActive: contextDrawerTab === 'copilot',
    hasCopilotSignal: Boolean(copilotState?.latestInsight?.proposal?.available),
    onUpdateStatus: handleUpdateConvStatus,
    onMarkUnread: () => activeConvId && markConversationUnread(activeConvId),
    onSendMessage: handleSendUnifiedMessage,
    sendingMessage,
    customerTyping:
      activeConvId && typingByConv[activeConvId]?.isTyping
        ? typingByConv[activeConvId]
        : { isTyping: false },
    onTypingChange: (typing: boolean) => {
      if (activeConvId) emitAgentTyping(activeConvId, typing);
    },
    onOpenCannedModal: () => setIsCannedResponsesModalOpen(true),
    injectedCannedSnippet,
    sendFeedback: feedback,
    onDismissFeedback: () => setFeedback(null),
    isEmptyWorkspace:
      !loading &&
      conversations.length === 0 &&
      !searchTerm.trim() &&
      filterStatus === 'ALL',
    workspaceSlug: currentWorkspace?.slug,
    workspaceName: currentWorkspace?.name,
    canConfigure: isSupervisor,
    workspaceAutonomyMode,
    onToggleAiPause: handleToggleAiPause,
    aiPauseBusy: collabBusy,
    onTakeOverConversation: handleTakeOverConversation,
    onAcceptHandoffProposal: handleAcceptHandoffProposal,
    onDeclineHandoffProposal: handleDeclineHandoffProposal,
    onProposeConversationHandoff: handleProposeConversationHandoff,
    supervisionBusy: collabBusy,
  };

  const sharedContextProps = {
    conversation: activeConvWithThread,
    details: activeConvDetails,
    isOpen: isContextDrawerOpen,
    onClose: () => setIsContextDrawerOpen(false),
    isSupervisor,
    currentUserId: user?.id,
    teamMembers,
    reassignTargetId,
    onReassignTargetChange: setReassignTargetId,
    reassignReason,
    onReassignReasonChange: setReassignReason,
    reassigning: collabBusy,
    onReassignSubmit: handleReassignSubmit,
    shareTargetId,
    onShareTargetChange: setShareTargetId,
    shareAccessLevel,
    onShareAccessLevelChange: setShareAccessLevel,
    sharingConv: collabBusy,
    onShareSubmit: handleShareSubmit,
    onRevokeShare: handleRevokeShare,
    showAssistanceForm,
    onToggleAssistanceForm: setShowAssistanceForm,
    assistanceNote,
    onAssistanceNoteChange: setAssistanceNote,
    requestingAssistance: collabBusy,
    onRequestAssistanceSubmit: handleRequestAssistance,
    onOpenLinkTicketModal: handleOpenLinkTicketModal,
    activeTab: contextDrawerTab,
    onTabChange: setContextDrawerTab,
    copilotState,
    copilotLoading,
    copilotAnalyzing,
    copilotReformulating,
    copilotError,
    onRefreshCopilot: handleRefreshCopilot,
    onInsertCopilotText: handleInsertCopilotText,
    onReformulateCopilot: handleReformulateCopilot,
    onCopilotProposalEdited: handleCopilotProposalEdited,
    onCreateProposedTicket: handleCreateProposedTicket,
    onAttachMessageToTicket: handleAttachMessageToTicket,
    onQuickUpdateLinkedTicket: handleQuickUpdateLinkedTicket,
    onResendLinkedTicketEmail: handleResendLinkedTicketEmail,
  };

  // Synchronise les compteurs avec la Topbar unique (supprime la double navbar sur Conversations & Pulse)
  useEffect(() => {
    if (previewConversations || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('zalisk:conversations-stats', {
        detail: {
          openCount: openConversationsCount,
          unassignedCount: unassignedConversationsCount,
          unreadCount: totalUnreadCount,
        },
      })
    );
  }, [previewConversations, openConversationsCount, unassignedConversationsCount, totalUnreadCount]);

  useEffect(() => {
    if (previewConversations || typeof window === 'undefined') return;
    const onRefreshRequested = () => {
      handleFullSync();
      fetchTeamMembers();
    };
    window.addEventListener('zalisk:conversations-refresh', onRefreshRequested);
    return () => {
      window.removeEventListener('zalisk:conversations-refresh', onRefreshRequested);
    };
  }, [previewConversations, handleFullSync, fetchTeamMembers]);

  const currentUserDisplayName = useMemo(() => {
    if (user?.firstName) return `${user.firstName} ${user.lastName || ''}`.trim();
    return user?.name || user?.email?.split('@')[0] || 'Conseiller';
  }, [user]);

  return (
    <div className="flex-1 h-full w-full flex flex-col min-h-0 overflow-hidden bg-white">
      {/* En mode preview autonome (hors AppShell/Topbar) uniquement, on affiche le switch minimal */}
      {previewConversations && (
        <div className="h-10 px-4 bg-[#FBFBFA] border-b border-[#E5E5E0] flex items-center justify-between gap-3 shrink-0">
          <div
            role="tablist"
            aria-label="Mode d'affichage des conversations"
            className="inline-flex items-center p-0.5 rounded-md bg-[#F3F3EF] border border-[#E5E5E0]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'classic'}
              onClick={() => switchViewMode('classic')}
              className={`px-3 h-7 rounded text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                viewMode === 'classic'
                  ? 'bg-[#0D1B3D] text-white'
                  : 'text-[#4B5563] hover:text-[#0D1B3D]'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Messagerie</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'pulse'}
              onClick={() => switchViewMode('pulse')}
              className={`px-3 h-7 rounded text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                viewMode === 'pulse'
                  ? 'bg-[#0D1B3D] text-white'
                  : 'text-[#4B5563] hover:text-[#0D1B3D]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Pulse</span>
            </button>
          </div>
        </div>
      )}

      {/* Corps plein écran continu (sans double navbar) : Messagerie 3 zones OU Pulse Spatial Adaptatif */}
      <div className="flex-1 min-h-0 w-full flex overflow-hidden relative bg-white">
        {viewMode === 'pulse' ? (
          <div className="w-full h-full relative">
            <PulseConstellationCanvas
              pulseContext={pulseContext}
              currentUserId={user?.id || null}
              currentUserDisplayName={currentUserDisplayName}
              myPresence={myPresence}
              myAvailability={myAvailability}
              onUpdateMyAvailability={handleUpdateMyAvailability}
              availabilityBusy={availabilityBusy}
              conversations={conversations}
              tickets={pulseTickets}
              teamMembers={teamMembers}
              unreadCounts={unreadCountsMap}
              typingMap={typingBooleanMap}
              activeConversationId={activeConvId}
              activeTicketId={selectedPulseTicketNode?.id || null}
              onSelectConversation={(cid) => {
                setSelectedPulseTicketNode(null);
                setActiveConvId(cid);
              }}
              onSelectTicket={(ticketNode) => {
                setIsPulseDrawerOpen(false);
                setSelectedPulseTicketNode(ticketNode);
              }}
              onOpenConversation={(cid) => {
                setSelectedPulseTicketNode(null);
                handleSelectConversation(cid);
                setIsPulseDrawerOpen(true);
              }}
              onOpenConversationCopilot={(cid) => {
                setSelectedPulseTicketNode(null);
                handleSelectConversation(cid);
                setContextDrawerTab('copilot');
                setIsContextDrawerOpen(true);
                setIsPulseDrawerOpen(true);
              }}
              onAssignConversation={handlePulseDragAssign}
              isSupervisor={isSupervisor}
              pulseEvent={pulseEvent}
              newNodeEvent={newNodeEvent}
              ticketPulseEvent={ticketPulseEvent}
              searchTerm={searchTerm}
              onSearchTermChange={setSearchTerm}
              statusFilter={filterStatus}
              onStatusFilterChange={setFilterStatus}
              convScope={convScope}
              onConvScopeChange={setConvScope}
              isDrawerOpen={isPulseDrawerOpen || Boolean(selectedPulseTicketNode)}
              onResetFilters={() => {
                setSearchTerm('');
                setFilterStatus('ALL');
              }}
            />

            <PulseConversationSheet
              isOpen={isPulseDrawerOpen}
              onClose={() => setIsPulseDrawerOpen(false)}
              onSwitchToClassic={(cid) => {
                handleSelectConversation(cid);
                setIsPulseDrawerOpen(false);
                setIsMobileViewingThread(true);
                switchViewMode('classic');
              }}
              threadProps={sharedThreadProps}
              contextProps={sharedContextProps}
            />

            <PulseTicketSheet
              isOpen={Boolean(selectedPulseTicketNode)}
              ticketNode={selectedPulseTicketNode}
              linkedConversationCustomerName={
                selectedPulseTicketNode?.conversationId
                  ? conversations.find((c) => c.id === selectedPulseTicketNode.conversationId)
                      ?.customerName || null
                  : null
              }
              linkedConversationStatus={
                selectedPulseTicketNode?.conversationId
                  ? conversations.find((c) => c.id === selectedPulseTicketNode.conversationId)
                      ?.status || null
                  : null
              }
              onClose={() => setSelectedPulseTicketNode(null)}
              onFocusLinkedConversation={(cid) => {
                setSelectedPulseTicketNode(null);
                handleSelectConversation(cid);
                setIsPulseDrawerOpen(true);
              }}
              onOpenLinkedConversationInClassic={(cid) => {
                setSelectedPulseTicketNode(null);
                handleSelectConversation(cid);
                setIsPulseDrawerOpen(false);
                setIsMobileViewingThread(true);
                switchViewMode('classic');
              }}
            />
          </div>
        ) : (
          <div className="flex w-full h-full min-h-0">
            {/* Zone A : Liste des conversations */}
            <div
              className={`w-full md:w-[288px] lg:w-[310px] xl:w-[330px] shrink-0 h-full min-h-0 ${
                isMobileViewingThread ? 'hidden md:block' : 'block'
              }`}
            >
              <ConversationListPane
                conversations={filteredConversations}
                activeConvId={activeConvId}
                loading={loading}
                searchTerm={searchTerm}
                onSearchTermChange={setSearchTerm}
                filterStatus={filterStatus}
                onFilterStatusChange={setFilterStatus}
                convScope={convScope}
                onConvScopeChange={setConvScope}
                isSupervisor={isSupervisor}
                rebalancing={collabBusy}
                onRebalanceQueue={handleRebalanceQueue}
                getUnreadCount={getUnreadCount}
                onSelectConversation={handleSelectConversation}
                onMarkUnread={markConversationUnread}
                typingConversations={typingByConv}
                totalCountByFilter={filterCounts}
              />
            </div>

            {/* Zone B : Fil de discussion central dominant + Zone C rétractable */}
            <div
              className={`flex-1 min-w-0 h-full min-h-0 flex ${
                isMobileViewingThread ? 'flex' : 'hidden md:flex'
              }`}
            >
              <ConversationThreadPane {...sharedThreadProps} />
              <ConversationContextDrawer {...sharedContextProps} />
            </div>
          </div>
        )}
      </div>

      {/* Modal : Créer un ticket depuis la conversation */}
      {isLinkTicketModalOpen && activeConv && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 border border-[#E5E4DF]">
            <div className="flex items-center justify-between border-b border-[#E5E4DF] pb-3">
              <div>
                <h3 className="text-sm font-bold text-[#0D1B3D]">Créer un ticket de suivi</h3>
                <p className="text-xs text-slate-500">Client · {activeConv.customerName}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsLinkTicketModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-[#0D1B3D] hover:bg-[#F4F3EF] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleLinkTicket} className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-[#0D1B3D] block mb-1">
                  Objet du ticket *
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex: Suivi livraison #ZD-920"
                  value={ticketTitle}
                  onChange={(e) => setTicketTitle(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-[#0D1B3D] block mb-1">
                  Priorité *
                </label>
                <select
                  value={ticketPriority}
                  onChange={(e) => setTicketPriority(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none cursor-pointer"
                >
                  <option value="LOW">Basse</option>
                  <option value="MEDIUM">Moyenne</option>
                  <option value="HIGH">Élevée</option>
                  <option value="URGENT">Urgente</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-[#0D1B3D] block mb-1">
                  E-mail du client (envoi du suivi &amp; QR code)
                </label>
                <input
                  type="email"
                  placeholder="client@exemple.com"
                  value={ticketCustomerEmail}
                  onChange={(e) => setTicketCustomerEmail(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  {ticketCustomerEmail.trim()
                    ? 'Le client recevra la fiche dossier, le QR code et le lien de suivi par e-mail (en plus du chat).'
                    : 'Sans adresse e-mail, le dossier apparaîtra uniquement dans la conversation en cours.'}
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E5E4DF]">
                <button
                  type="button"
                  onClick={() => setIsLinkTicketModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-[#F4F3EF] cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={creatingTicket}
                  className="px-4 py-2 rounded-lg bg-[#0D1B3D] hover:bg-[#152C61] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {creatingTicket ? 'Création…' : 'Créer et relier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal : Réponses types */}
      {isCannedResponsesModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[82vh] flex flex-col overflow-hidden shadow-2xl border border-[#E5E4DF]">
            <div className="px-5 py-3.5 border-b border-[#E5E4DF] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-600" />
                <h3 className="text-sm font-bold text-[#0D1B3D]">Réponses rapides</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsCannedResponsesModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-[#0D1B3D] hover:bg-[#F4F3EF] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 border-b border-[#E5E4DF] space-y-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoFocus
                  value={cannedSearchTerm}
                  onChange={(e) => setCannedSearchTerm(e.target.value)}
                  placeholder="Rechercher par titre, texte ou /raccourci…"
                  className="w-full h-9 pl-9 pr-3 rounded-xl bg-[#FAFAF8] border border-[#E5E4DF] text-xs text-[#0D1B3D] focus:border-[#0D1B3D] focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {cannedCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCannedCategoryFilter(cat)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                      cannedCategoryFilter === cat
                        ? 'bg-[#0D1B3D] text-white'
                        : 'bg-[#F4F3EF] text-slate-600 hover:text-[#0D1B3D]'
                    }`}
                  >
                    {cat === 'ALL' ? 'Toutes' : cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {filteredCannedResponses.length === 0 ? (
                <p className="text-center text-xs text-slate-400 py-8">
                  Aucun modèle ne correspond à votre recherche.
                </p>
              ) : (
                filteredCannedResponses.map((cr: any) => (
                  <button
                    key={cr.id}
                    type="button"
                    onClick={() => {
                      setInjectedCannedSnippet({ id: Date.now(), text: cr.content });
                      setIsCannedResponsesModalOpen(false);
                    }}
                    className="w-full text-left p-3 rounded-xl border border-[#E5E4DF] hover:border-[#0D1B3D]/40 hover:bg-[#FAFAF8] transition-colors cursor-pointer space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#0D1B3D]">{cr.title}</span>
                      {cr.shortcut && (
                        <span className="px-1.5 py-0.5 rounded bg-[#F4F3EF] font-mono text-[10px] text-slate-600">
                          {cr.shortcut}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 line-clamp-2">{cr.content}</p>
                  </button>
                ))
              )}
            </div>

            <div className="px-5 py-3 bg-[#FAFAF8] border-t border-[#E5E4DF] flex items-center justify-between text-[11px] text-slate-500">
              <span>{filteredCannedResponses.length} modèle(s)</span>
              <Link
                href="/app/settings?tab=canned"
                onClick={() => setIsCannedResponsesModalOpen(false)}
                className="font-semibold text-[#0D1B3D] hover:underline"
              >
                Gérer les modèles →
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
