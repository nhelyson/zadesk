'use client';

import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { useReducedMotion } from 'motion/react';
import { AgentConversationItem } from '@/types/workspace';
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  LocateFixed,
  Volume2,
  VolumeX,
  Search,
  RotateCcw,
  X,
  RefreshCw,
  MessageSquare,
  List,
  Layers,
  UserCheck,
  Sparkles,
  Lock,
  FolderKanban,
  Link2,
  Calendar,
  SlidersHorizontal,
  Archive,
  Flame,
  CheckCircle2,
} from 'lucide-react';
import { pulseAudio } from '@/lib/pulseAudio';
import {
  getConversationPreview,
  getConversationLastTimestamp,
  matchesConversationFilter,
  matchesConversationSearch,
  matchesTicketFilter,
  matchesTicketSearch,
  formatRelativeTimeFr,
} from './pulseState';
import {
  computePulseSpatialLayout,
  PulseContextMode,
  PulseTeamMember,
  PulseTicketItem,
  SpatialAgentAnchor,
  SpatialConversationNode,
  SpatialTicketNode,
  PULSE_WORLD_WIDTH,
  PULSE_WORLD_HEIGHT,
} from './pulseSpatialLayout';

export interface PulseCanvasMessageEvent {
  eventId?: string;
  conversationId: string;
  timestamp: number;
  isClientMessage?: boolean;
  senderType?: string;
}

export interface PulseCanvasNewNodeEvent {
  eventId?: string;
  conversationId: string;
  timestamp: number;
}

export interface PulseCanvasTicketEvent {
  eventId?: string;
  ticketId: string;
  timestamp: number;
}

export interface PulseConstellationCanvasProps {
  pulseContext?: PulseContextMode;
  currentUserId?: string | null;
  currentUserDisplayName?: string | null;
  myPresence?: string;
  myAvailability?: 'AVAILABLE' | 'BUSY' | 'DND';
  onUpdateMyAvailability?: (next: 'AVAILABLE' | 'BUSY' | 'DND') => Promise<void>;
  availabilityBusy?: boolean;
  conversations: AgentConversationItem[];
  tickets?: PulseTicketItem[];
  teamMembers?: PulseTeamMember[];
  unreadCounts?: Record<string, number>;
  typingMap?: Record<string, boolean>;
  activeConversationId: string | null;
  activeTicketId?: string | null;
  onSelectConversation: (id: string) => void;
  onSelectTicket?: (ticketNode: SpatialTicketNode) => void;
  onOpenConversation?: (id: string) => void;
  onOpenConversationCopilot?: (id: string) => void;
  onAssignConversation?: (
    conversationId: string,
    newAgentId: string | null
  ) => Promise<{ ok: boolean; error?: string }>;
  isSupervisor?: boolean;
  pulseEvent?: PulseCanvasMessageEvent | null;
  newNodeEvent?: PulseCanvasNewNodeEvent | null;
  ticketPulseEvent?: PulseCanvasTicketEvent | null;
  searchTerm?: string;
  onSearchTermChange?: (value: string) => void;
  statusFilter?: string;
  onStatusFilterChange?: (value: string) => void;
  convScope?: 'default' | 'mine' | 'shared' | 'unassigned' | 'ai';
  onConvScopeChange?: (val: 'default' | 'mine' | 'shared' | 'unassigned' | 'ai') => void;
  isDrawerOpen?: boolean;
  onResetFilters?: () => void;
}

type ZoomTier = 'macro' | 'far' | 'medium' | 'close';

interface PulseClusterNode {
  id: 'cluster-active' | 'cluster-secondary' | 'cluster-dormant';
  zone: 'active' | 'secondary';
  kind: 'overflow' | 'dormant';
  label: string;
  x: number;
  y: number;
  convCount: number;
  ticketCount: number;
  totalCount: number;
}

interface DraggingNodeState {
  conversationId: string;
  customerName: string;
  currentAssignedAgentId: string | null;
  pointerX: number;
  pointerY: number;
  startX: number;
  startY: number;
  committed: boolean;
  hoverTargetId: string | 'UNASSIGN' | null;
}

const MIN_ZOOM = 0.36;
const MAX_ZOOM = 1.65;
const DORMANT_AGE_MS = 24 * 60 * 60 * 1000;
const DORMANT_VOLUME_TRIGGER = 16;
const CLUSTER_LIMIT_ACTIVE = 10;
const CLUSTER_LIMIT_SECONDARY = 8;
const VIEWPORT_CULL_MARGIN = 360;

function getZoomTier(zoom: number): ZoomTier {
  if (zoom < 0.54) return 'macro';
  if (zoom < 0.72) return 'far';
  if (zoom < 1.12) return 'medium';
  return 'close';
}

function getReadinessDotClass(readiness: SpatialAgentAnchor['readiness']): string {
  switch (readiness) {
    case 'READY':
      return 'bg-[#047857]';
    case 'BUSY_OR_FULL':
      return 'bg-amber-500';
    case 'AWAY':
      return 'bg-slate-400';
    default:
      return 'bg-[#D1D1CA]';
  }
}

function getTicketStatusShortLabel(status: string): string {
  switch (String(status || '').toUpperCase()) {
    case 'PENDING_ASSIGNMENT':
      return "Attente d'affectation";
    case 'OPEN':
      return 'Ouvert';
    case 'IN_PROGRESS':
      return 'En cours';
    case 'WAITING_CUSTOMER':
      return 'Attente client';
    case 'RESOLVED':
      return 'Résolu';
    case 'CLOSED':
      return 'Clôturé';
    default:
      return status || 'Ouvert';
  }
}

function getTicketPriorityAccent(priority: string): {
  rail: string;
  dot: string;
  label: string;
  text: string;
} {
  switch (String(priority || '').toUpperCase()) {
    case 'URGENT':
      return {
        rail: 'border-l-[3px] border-l-rose-600',
        dot: 'bg-rose-600',
        label: 'Urgent',
        text: 'text-rose-700',
      };
    case 'HIGH':
      return {
        rail: 'border-l-[3px] border-l-amber-500',
        dot: 'bg-amber-500',
        label: 'Élevé',
        text: 'text-amber-700',
      };
    case 'LOW':
      return {
        rail: 'border-l-[3px] border-l-slate-300',
        dot: 'bg-slate-400',
        label: 'Bas',
        text: 'text-slate-500',
      };
    default:
      return {
        rail: 'border-l-[3px] border-l-[#0D1B3D]',
        dot: 'bg-[#0D1B3D]',
        label: 'Moyen',
        text: 'text-[#0D1B3D]',
      };
  }
}

export const PulseConstellationCanvas: React.FC<PulseConstellationCanvasProps> = ({
  pulseContext = 'workspace',
  currentUserId = null,
  currentUserDisplayName = null,
  myPresence = 'ONLINE',
  myAvailability = 'AVAILABLE',
  onUpdateMyAvailability,
  availabilityBusy = false,
  conversations,
  tickets = [],
  teamMembers = [],
  unreadCounts = {},
  typingMap = {},
  activeConversationId,
  activeTicketId = null,
  onSelectConversation,
  onSelectTicket,
  onOpenConversation,
  onOpenConversationCopilot,
  onAssignConversation,
  isSupervisor = false,
  pulseEvent = null,
  newNodeEvent = null,
  ticketPulseEvent = null,
  searchTerm = '',
  onSearchTermChange,
  statusFilter = 'ALL',
  onStatusFilterChange,
  convScope = 'default',
  onConvScopeChange,
  isDrawerOpen = false,
  onResetFilters,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const isAgentContext = pulseContext === 'agent';
  const canDragAssign = !isAgentContext && isSupervisor && Boolean(onAssignConversation);

  // Local Pulse-specific filters (isolated per context mode)
  const [entityFilter, setEntityFilter] = useState<'ALL' | 'CONVERSATIONS' | 'TICKETS'>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'PRIORITY' | 'NORMAL'>('ALL');
  const [activityFilter, setActivityFilter] = useState<'ALL' | 'RECENT'>('ALL');
  const [selectedAgentFilterId, setSelectedAgentFilterId] = useState<string>('ALL');
  const [showCompleted, setShowCompleted] = useState<boolean>(false);
  const [expandedClusters, setExpandedClusters] = useState<Record<string, boolean>>({});
  const [filtersExpanded, setFiltersExpanded] = useState<boolean>(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [mobileListMode, setMobileListMode] = useState(false);

  // Focus / hover / real-time event ripples
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [hoveredTicketId, setHoveredTicketId] = useState<string | null>(null);
  const [hoveredAgentId, setHoveredAgentId] = useState<string | null>(null);
  const [rippleByConvId, setRippleByConvId] = useState<Record<string, number>>({});
  const [rippleByTicketId, setRippleByTicketId] = useState<Record<string, number>>({});
  const [audioMuted, setAudioMuted] = useState<boolean>(() => !pulseAudio.isEnabled());

  // Drag-and-drop assignment state (Workspace supervision only)
  const [dragState, setDragState] = useState<DraggingNodeState | null>(null);
  const [assigningConvId, setAssigningConvId] = useState<string | null>(null);
  const [assignToast, setAssignToast] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const agentDropRefs = useRef<Map<string, HTMLElement>>(new Map());
  const unassignedDropRef = useRef<HTMLDivElement | null>(null);

  // Viewport Pan & Zoom
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 1200, h: 720 });
  const [zoom, setZoom] = useState<number>(0.88);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [initializedForContext, setInitializedForContext] = useState<PulseContextMode | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  // Periodic minute tick for waiting times
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Reset local context-only filters cleanly when switching between Workspace & Agent contexts
  useEffect(() => {
    setEntityFilter('ALL');
    setPriorityFilter('ALL');
    setActivityFilter('ALL');
    setSelectedAgentFilterId('ALL');
    setShowCompleted(false);
    setExpandedClusters({});
    setFiltersExpanded(false);
    setHoveredAgentId(null);
    setHoveredTicketId(null);
    setDragState(null);
    setInitializedForContext(null);
  }, [pulseContext]);

  // Keyboard shortcuts: '/' opens search & filter island, 'Escape' closes it
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingField =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (e.key === '/' && !isTypingField && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setFiltersExpanded(true);
        setTimeout(() => searchInputRef.current?.focus(), 40);
      } else if (e.key === 'Escape' && filtersExpanded) {
        setFiltersExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filtersExpanded]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ w: rect.width, h: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!assignToast) return;
    const t = setTimeout(() => setAssignToast(null), 3500);
    return () => clearTimeout(t);
  }, [assignToast]);

  // One-shot calm ripple + optional audio cue on real-time message / new conversation
  useEffect(() => {
    const cid = pulseEvent?.conversationId || newNodeEvent?.conversationId;
    if (!cid) return;
    const stamp = Date.now();
    setRippleByConvId((prev) => ({ ...prev, [cid]: stamp }));
    if (pulseEvent?.isClientMessage) {
      pulseAudio.playMessagePulse();
    } else if (newNodeEvent?.conversationId) {
      pulseAudio.playNewNodeChime();
    }
    const timer = setTimeout(() => {
      setRippleByConvId((prev) => {
        if (prev[cid] !== stamp) return prev;
        const next = { ...prev };
        delete next[cid];
        return next;
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [pulseEvent?.eventId, pulseEvent?.timestamp, newNodeEvent?.eventId, newNodeEvent?.timestamp]);

  // One-shot calm ripple on real-time ticket lifecycle event
  useEffect(() => {
    const tid = ticketPulseEvent?.ticketId;
    if (!tid) return;
    const stamp = Date.now();
    setRippleByTicketId((prev) => ({ ...prev, [tid]: stamp }));
    const timer = setTimeout(() => {
      setRippleByTicketId((prev) => {
        if (prev[tid] !== stamp) return prev;
        const next = { ...prev };
        delete next[tid];
        return next;
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [ticketPulseEvent?.eventId, ticketPulseEvent?.timestamp, ticketPulseEvent?.ticketId]);

  // Compute deterministic layout adapted to active context (Workspace vs Espace Agent)
  const fullLayout = useMemo(
    () =>
      computePulseSpatialLayout({
        conversations,
        tickets,
        teamMembers,
        unreadCounts,
        typingMap,
        mode: pulseContext,
        currentUserId,
        currentUserDisplayName,
        myPresence,
        myAvailability,
        nowMs: nowTick,
      }),
    [
      conversations,
      tickets,
      teamMembers,
      unreadCounts,
      typingMap,
      pulseContext,
      currentUserId,
      currentUserDisplayName,
      myPresence,
      myAvailability,
      nowTick,
    ]
  );

  const completedCount = useMemo(() => {
    const completedConvs = fullLayout.nodes.filter(
      (n) => n.isResolved || n.conversation.status === 'RESOLVED' || n.conversation.status === 'CLOSED'
    ).length;
    const completedTickets = fullLayout.ticketNodes.filter(
      (t) => t.isResolved || t.ticket.status === 'RESOLVED' || t.ticket.status === 'CLOSED'
    ).length;
    return completedConvs + completedTickets;
  }, [fullLayout.nodes, fullLayout.ticketNodes]);

  const includeCompletedInView =
    showCompleted || statusFilter === 'RESOLVED' || Boolean(searchTerm.trim());

  // Filter visible conversations without altering deterministic coordinates
  const visibleNodeIds = useMemo(() => {
    const ids = new Set<string>();
    if (entityFilter === 'TICKETS') return ids;
    const recentThresholdMs = 30 * 60 * 1000;

    for (const node of fullLayout.nodes) {
      const conv = node.conversation;
      const isNodeCompleted = node.isResolved || conv.status === 'RESOLVED' || conv.status === 'CLOSED';
      if (!includeCompletedInView && isNodeCompleted) continue;

      if (statusFilter === 'PENDING_ASSIGNMENT') {
        if (node.assignedAgentId || node.isResolved) continue;
      } else if (statusFilter === 'IN_PROGRESS') {
        continue;
      } else if (!matchesConversationFilter(conv, unreadCounts[conv.id] || 0, statusFilter)) {
        continue;
      }
      if (!matchesConversationSearch(conv, searchTerm)) continue;
      if (priorityFilter === 'PRIORITY' && !node.isPriority) continue;
      if (priorityFilter === 'NORMAL' && node.isPriority) continue;

      if (activityFilter === 'RECENT') {
        const lastTs = getConversationLastTimestamp(conv);
        const isLive = node.isTyping || node.unreadCount > 0 || Boolean(rippleByConvId[node.id]);
        if (!isLive && nowTick - lastTs > recentThresholdMs) continue;
      }

      if (!isAgentContext) {
        if (selectedAgentFilterId === 'UNASSIGNED') {
          if (node.assignedAgentId) continue;
        } else if (selectedAgentFilterId !== 'ALL') {
          const matchesAssigned = node.assignedAgentId === selectedAgentFilterId;
          const matchesShared = node.sharedAgentIds.includes(selectedAgentFilterId);
          if (!matchesAssigned && !matchesShared) continue;
        }
      }

      ids.add(node.id);
    }
    return ids;
  }, [
    entityFilter,
    fullLayout.nodes,
    includeCompletedInView,
    unreadCounts,
    statusFilter,
    searchTerm,
    priorityFilter,
    activityFilter,
    rippleByConvId,
    nowTick,
    isAgentContext,
    selectedAgentFilterId,
  ]);

  // Filter visible tickets on the exact same spatial map
  const visibleTicketIds = useMemo(() => {
    const ids = new Set<string>();
    if (entityFilter === 'CONVERSATIONS') return ids;
    if (convScope === 'ai') return ids;
    const recentThresholdMs = 30 * 60 * 1000;

    for (const tNode of fullLayout.ticketNodes) {
      const ticket = tNode.ticket;
      const isTicketCompleted =
        tNode.isResolved || ticket.status === 'RESOLVED' || ticket.status === 'CLOSED';
      if (!includeCompletedInView && isTicketCompleted) continue;

      if (convScope === 'unassigned' && !tNode.isUnassigned) continue;
      if (convScope === 'mine' && currentUserId && tNode.assignedAgentId !== currentUserId) continue;
      if (convScope === 'shared') {
        if (isAgentContext ? !tNode.isSharedWithMe : tNode.sharedAgentIds.length === 0) continue;
      }

      if (!matchesTicketFilter(ticket, statusFilter)) continue;
      if (!matchesTicketSearch(ticket, searchTerm)) continue;
      if (priorityFilter === 'PRIORITY' && !tNode.isPriority) continue;
      if (priorityFilter === 'NORMAL' && tNode.isPriority) continue;

      if (activityFilter === 'RECENT') {
        const refTs = ticket.updatedAt
          ? new Date(ticket.updatedAt).getTime()
          : ticket.createdAt
          ? new Date(ticket.createdAt).getTime()
          : 0;
        const isLive = Boolean(rippleByTicketId[tNode.id]);
        if (!isLive && (!Number.isFinite(refTs) || nowTick - refTs > recentThresholdMs)) continue;
      }

      if (!isAgentContext) {
        if (selectedAgentFilterId === 'UNASSIGNED') {
          if (tNode.assignedAgentId) continue;
        } else if (selectedAgentFilterId !== 'ALL') {
          const matchesAssigned = tNode.assignedAgentId === selectedAgentFilterId;
          const matchesShared = tNode.sharedAgentIds.includes(selectedAgentFilterId);
          if (!matchesAssigned && !matchesShared) continue;
        }
      }

      ids.add(tNode.id);
    }
    return ids;
  }, [
    entityFilter,
    convScope,
    currentUserId,
    isAgentContext,
    fullLayout.ticketNodes,
    includeCompletedInView,
    statusFilter,
    searchTerm,
    priorityFilter,
    activityFilter,
    rippleByTicketId,
    nowTick,
    selectedAgentFilterId,
  ]);

  const visibleNodes = useMemo(
    () => fullLayout.nodes.filter((n) => visibleNodeIds.has(n.id)),
    [fullLayout.nodes, visibleNodeIds]
  );

  const visibleTicketNodes = useMemo(
    () => fullLayout.ticketNodes.filter((t) => visibleTicketIds.has(t.id)),
    [fullLayout.ticketNodes, visibleTicketIds]
  );

  // Clustering haut-volume + mise en veille (>24h) des conversations calmes
  // Les priorités, les recherches actives et l'élément sélectionné restent toujours visibles individuellement.
  const {
    clusteredNodes,
    clusteredTicketNodes,
    clusterBubbles,
    clusteredNodeIdSet,
    clusteredTicketIdSet,
    dormantCount,
  } = useMemo(() => {
    const isSearching = Boolean(searchTerm.trim());
    const totalVisible = visibleNodes.length + visibleTicketNodes.length;
    const enableDormantGrouping =
      !isSearching &&
      !expandedClusters['cluster-dormant'] &&
      totalVisible >= DORMANT_VOLUME_TRIGGER &&
      activityFilter !== 'RECENT';

    const dormantConvs: SpatialConversationNode[] = [];
    const activePoolConvs: SpatialConversationNode[] = [];

    for (const node of visibleNodes) {
      const lastTs = getConversationLastTimestamp(node.conversation);
      const isDormantCandidate =
        enableDormantGrouping &&
        !node.isPriority &&
        !node.isResolved &&
        node.unreadCount === 0 &&
        !node.isTyping &&
        node.id !== activeConversationId &&
        (!dragState || dragState.conversationId !== node.id) &&
        lastTs > 0 &&
        nowTick - lastTs > DORMANT_AGE_MS;

      if (isDormantCandidate) {
        dormantConvs.push(node);
      } else {
        activePoolConvs.push(node);
      }
    }

    const clusters: PulseClusterNode[] = [];
    if (dormantConvs.length > 0) {
      const secondaryZone = fullLayout.zones.find((z) => z.id === 'secondary');
      const avgX =
        dormantConvs.reduce((acc, n) => acc + n.x, 0) / dormantConvs.length;
      const avgY =
        dormantConvs.reduce((acc, n) => acc + n.y, 0) / dormantConvs.length;
      clusters.push({
        id: 'cluster-dormant',
        zone: 'secondary',
        kind: 'dormant',
        label: 'En veille (>24h)',
        x: secondaryZone ? secondaryZone.cx + secondaryZone.rx * 0.45 : avgX,
        y: secondaryZone ? secondaryZone.cy + secondaryZone.ry * 0.45 : avgY,
        convCount: dormantConvs.length,
        ticketCount: 0,
        totalCount: dormantConvs.length,
      });
    }

    const keptConvs: SpatialConversationNode[] = [];
    const keptTickets: SpatialTicketNode[] = [];

    const applyZoneClustering = (
      zoneId: 'priority' | 'active' | 'secondary',
      limit: number
    ) => {
      const zConvs = activePoolConvs.filter((n) => n.zone === zoneId);
      const zTickets = visibleTicketNodes.filter((t) => t.zone === zoneId);
      const clusterKey =
        zoneId === 'active' ? 'cluster-active' : 'cluster-secondary';

      if (
        zoneId === 'priority' ||
        isSearching ||
        expandedClusters[clusterKey] ||
        zConvs.length + zTickets.length <= limit
      ) {
        keptConvs.push(...zConvs);
        keptTickets.push(...zTickets);
        return;
      }

      // Trier par fraîcheur / importance pour garder les plus vivants visibles
      const sortedConvs = [...zConvs].sort((a, b) => {
        const aPinned =
          a.id === activeConversationId || a.isTyping || a.unreadCount > 0 ? 1 : 0;
        const bPinned =
          b.id === activeConversationId || b.isTyping || b.unreadCount > 0 ? 1 : 0;
        if (aPinned !== bPinned) return bPinned - aPinned;
        return (
          getConversationLastTimestamp(b.conversation) -
          getConversationLastTimestamp(a.conversation)
        );
      });
      const sortedTickets = [...zTickets].sort((a, b) => {
        const aPinned = a.id === activeTicketId || a.isUrgent || a.isOverdue ? 1 : 0;
        const bPinned = b.id === activeTicketId || b.isUrgent || b.isOverdue ? 1 : 0;
        if (aPinned !== bPinned) return bPinned - aPinned;
        return b.waitMinutes - a.waitMinutes;
      });

      // Allouer le quota de façon équilibrée entre conversations et tickets
      const ticketQuota = Math.min(
        sortedTickets.length,
        Math.max(2, Math.floor(limit * 0.35))
      );
      const convQuota = Math.max(0, limit - ticketQuota);
      const finalConvs = sortedConvs.slice(0, convQuota);
      const overflowConvs = sortedConvs.slice(convQuota);
      const remainingQuota = Math.max(0, limit - finalConvs.length);
      const finalTickets = sortedTickets.slice(0, remainingQuota);
      const overflowTickets = sortedTickets.slice(remainingQuota);

      keptConvs.push(...finalConvs);
      keptTickets.push(...finalTickets);

      const overflowAll = [...overflowConvs, ...overflowTickets];
      if (overflowAll.length > 0) {
        const cx =
          overflowAll.reduce((acc, item) => acc + item.x, 0) / overflowAll.length;
        const cy =
          overflowAll.reduce((acc, item) => acc + item.y, 0) / overflowAll.length;
        clusters.push({
          id: clusterKey,
          zone: zoneId,
          kind: 'overflow',
          label: zoneId === 'active' ? 'autres en cours' : 'autres dossiers',
          x: cx,
          y: cy,
          convCount: overflowConvs.length,
          ticketCount: overflowTickets.length,
          totalCount: overflowAll.length,
        });
      }
    };

    applyZoneClustering('priority', Infinity);
    applyZoneClustering('active', CLUSTER_LIMIT_ACTIVE);
    applyZoneClustering('secondary', CLUSTER_LIMIT_SECONDARY);

    return {
      clusteredNodes: keptConvs,
      clusteredTicketNodes: keptTickets,
      clusterBubbles: clusters,
      clusteredNodeIdSet: new Set(keptConvs.map((n) => n.id)),
      clusteredTicketIdSet: new Set(keptTickets.map((t) => t.id)),
      dormantCount: dormantConvs.length,
    };
  }, [
    visibleNodes,
    visibleTicketNodes,
    searchTerm,
    expandedClusters,
    activityFilter,
    activeConversationId,
    activeTicketId,
    dragState,
    nowTick,
    fullLayout.zones,
  ]);

  // Viewport Culling : ne monter dans le DOM que les nœuds & arêtes dans la fenêtre visible (+ marge)
  const worldBounds = useMemo(() => {
    const safeZoom = Math.max(MIN_ZOOM, zoom);
    return {
      minX: -pan.x / safeZoom - VIEWPORT_CULL_MARGIN,
      maxX: (viewportSize.w - pan.x) / safeZoom + VIEWPORT_CULL_MARGIN,
      minY: -pan.y / safeZoom - VIEWPORT_CULL_MARGIN,
      maxY: (viewportSize.h - pan.y) / safeZoom + VIEWPORT_CULL_MARGIN,
    };
  }, [pan.x, pan.y, zoom, viewportSize.w, viewportSize.h]);

  const culledNodes = useMemo(
    () =>
      clusteredNodes.filter((n) => {
        if (
          n.id === activeConversationId ||
          n.id === hoveredNodeId ||
          (dragState && dragState.conversationId === n.id)
        ) {
          return true;
        }
        return (
          n.x >= worldBounds.minX &&
          n.x <= worldBounds.maxX &&
          n.y >= worldBounds.minY &&
          n.y <= worldBounds.maxY
        );
      }),
    [clusteredNodes, worldBounds, activeConversationId, hoveredNodeId, dragState]
  );

  const culledTicketNodes = useMemo(
    () =>
      clusteredTicketNodes.filter((t) => {
        if (t.id === activeTicketId || t.id === hoveredTicketId) return true;
        return (
          t.x >= worldBounds.minX &&
          t.x <= worldBounds.maxX &&
          t.y >= worldBounds.minY &&
          t.y <= worldBounds.maxY
        );
      }),
    [clusteredTicketNodes, worldBounds, activeTicketId, hoveredTicketId]
  );

  const culledNodeIdSet = useMemo(
    () => new Set(culledNodes.map((n) => n.id)),
    [culledNodes]
  );
  const culledTicketIdSet = useMemo(
    () => new Set(culledTicketNodes.map((t) => t.id)),
    [culledTicketNodes]
  );

  const visibleEdges = useMemo(
    () =>
      fullLayout.edges.filter((e) => {
        if (e.kind === 'conversation-ticket') {
          return Boolean(
            e.conversationId &&
              e.ticketId &&
              clusteredNodeIdSet.has(e.conversationId) &&
              clusteredTicketIdSet.has(e.ticketId) &&
              (culledNodeIdSet.has(e.conversationId) || culledTicketIdSet.has(e.ticketId))
          );
        }
        if (e.kind === 'ticket-primary' || e.kind === 'ticket-shared') {
          return Boolean(
            e.ticketId &&
              clusteredTicketIdSet.has(e.ticketId) &&
              culledTicketIdSet.has(e.ticketId)
          );
        }
        return Boolean(
          e.conversationId &&
            clusteredNodeIdSet.has(e.conversationId) &&
            culledNodeIdSet.has(e.conversationId)
        );
      }),
    [
      fullLayout.edges,
      clusteredNodeIdSet,
      clusteredTicketIdSet,
      culledNodeIdSet,
      culledTicketIdSet,
    ]
  );

  // Camera auto-fit helper (includes conversations, tickets, Personal Hub or Team Anchors)
  const fitAllContent = useCallback(
    (
      nodesToFit: SpatialConversationNode[],
      agentsToFit: SpatialAgentAnchor[],
      selfAnchor: SpatialAgentAnchor | null,
      ticketsToFit: SpatialTicketNode[] = []
    ) => {
      const vw = Math.max(320, viewportSize.w);
      const vh = Math.max(320, viewportSize.h);
      const pts: Array<{ x: number; y: number }> = [
        ...nodesToFit.map((n) => ({ x: n.x, y: n.y })),
        ...ticketsToFit.map((t) => ({ x: t.x, y: t.y })),
        ...agentsToFit.map((a) => ({ x: a.x, y: a.y })),
        ...(selfAnchor ? [{ x: selfAnchor.x, y: selfAnchor.y }] : []),
      ];

      if (pts.length === 0) {
        const defaultZoom = Math.min(
          0.95,
          Math.max(0.62, Math.min(vw / PULSE_WORLD_WIDTH, vh / PULSE_WORLD_HEIGHT))
        );
        setZoom(Number(defaultZoom.toFixed(2)));
        setPan({
          x: (vw - PULSE_WORLD_WIDTH * defaultZoom) / 2,
          y: (vh - PULSE_WORLD_HEIGHT * defaultZoom) / 2,
        });
        return;
      }

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x - 160);
        maxX = Math.max(maxX, p.x + 160);
        minY = Math.min(minY, p.y - 95);
        maxY = Math.max(maxY, p.y + 95);
      }

      const contentW = Math.max(540, maxX - minX);
      const contentH = Math.max(400, maxY - minY);
      const padX = 72;
      const padTop = 86;
      const padBottom = 74;

      const scaleX = (vw - padX * 2) / contentW;
      const scaleY = (vh - padTop - padBottom) / contentH;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(1.05, Math.min(scaleX, scaleY)));
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;

      setZoom(Number(nextZoom.toFixed(2)));
      setPan({
        x: vw / 2 - centerX * nextZoom,
        y: (vh + padTop - padBottom) / 2 - centerY * nextZoom,
      });
    },
    [viewportSize.w, viewportSize.h]
  );

  useEffect(() => {
    if (initializedForContext === pulseContext || viewportSize.w <= 320) return;
    fitAllContent(fullLayout.nodes, fullLayout.agents, fullLayout.selfAgent, fullLayout.ticketNodes);
    setInitializedForContext(pulseContext);
  }, [
    initializedForContext,
    pulseContext,
    viewportSize.w,
    fitAllContent,
    fullLayout.nodes,
    fullLayout.ticketNodes,
    fullLayout.agents,
    fullLayout.selfAgent,
  ]);

  const zoomAroundPoint = useCallback(
    (nextZoomRaw: number, clientX?: number, clientY?: number) => {
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomRaw.toFixed(2))));
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect || clientX === undefined || clientY === undefined) {
        const cx = (rect?.width || viewportSize.w) / 2;
        const cy = (rect?.height || viewportSize.h) / 2;
        setPan((prev) => {
          const worldX = (cx - prev.x) / zoom;
          const worldY = (cy - prev.y) / zoom;
          return { x: cx - worldX * clamped, y: cy - worldY * clamped };
        });
        setZoom(clamped);
        return;
      }

      const px = clientX - rect.left;
      const py = clientY - rect.top;
      setPan((prev) => {
        const worldX = (px - prev.x) / zoom;
        const worldY = (py - prev.y) / zoom;
        return { x: px - worldX * clamped, y: py - worldY * clamped };
      });
      setZoom(clamped);
    },
    [zoom, viewportSize.w, viewportSize.h]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('[data-pulse-chrome="true"]')) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
        const factor = e.deltaY < 0 ? 1.09 : 0.92;
        zoomAroundPoint(zoom * factor, e.clientX, e.clientY);
      }
    },
    [zoom, zoomAroundPoint]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isDrawerOpen) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomAroundPoint(zoom + 0.14);
      } else if (e.key === '-') {
        e.preventDefault();
        zoomAroundPoint(zoom - 0.14);
      } else if (e.key === '0') {
        e.preventDefault();
        fitAllContent(visibleNodes, fullLayout.agents, fullLayout.selfAgent, visibleTicketNodes);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    zoom,
    isDrawerOpen,
    zoomAroundPoint,
    fitAllContent,
    visibleNodes,
    visibleTicketNodes,
    fullLayout.agents,
    fullLayout.selfAgent,
  ]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-pulse-interactive="true"]')) return;
    if ((e.target as HTMLElement).closest('[data-pulse-chrome="true"]')) return;
    setIsPanning(true);
    panOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPanning || !panOriginRef.current) return;
    const dx = e.clientX - panOriginRef.current.x;
    const dy = e.clientY - panOriginRef.current.y;
    setPan({ x: panOriginRef.current.panX + dx, y: panOriginRef.current.panY + dy });
  };

  const handleCanvasPointerUp = () => {
    setIsPanning(false);
    panOriginRef.current = null;
  };

  const hitTestDropTarget = useCallback(
    (clientX: number, clientY: number): string | 'UNASSIGN' | null => {
      if (unassignedDropRef.current) {
        const r = unassignedDropRef.current.getBoundingClientRect();
        if (
          clientX >= r.left - 8 &&
          clientX <= r.right + 8 &&
          clientY >= r.top - 8 &&
          clientY <= r.bottom + 8
        ) {
          return 'UNASSIGN';
        }
      }
      for (const [agentId, el] of agentDropRefs.current.entries()) {
        const r = el.getBoundingClientRect();
        if (
          clientX >= r.left - 10 &&
          clientX <= r.right + 10 &&
          clientY >= r.top - 10 &&
          clientY <= r.bottom + 10
        ) {
          return agentId;
        }
      }
      return null;
    },
    []
  );

  // Global drag-and-drop pointer tracking (strictly Workspace supervision only)
  useEffect(() => {
    if (!dragState) return;

    const onMove = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
      const committed = dragState.committed || dist > 8;
      const hoverTargetId = committed ? hitTestDropTarget(e.clientX, e.clientY) : null;
      setDragState((prev) =>
        prev
          ? {
              ...prev,
              pointerX: e.clientX,
              pointerY: e.clientY,
              committed,
              hoverTargetId,
            }
          : null
      );
    };

    const onUp = async (e: PointerEvent) => {
      const finalCommitted =
        dragState.committed ||
        Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 8;
      const dropTarget = finalCommitted ? hitTestDropTarget(e.clientX, e.clientY) : null;
      const convId = dragState.conversationId;
      const prevAssignedId = dragState.currentAssignedAgentId;

      setDragState(null);

      if (!finalCommitted) {
        onSelectConversation(convId);
        onOpenConversation?.(convId);
        return;
      }

      if (!dropTarget || !onAssignConversation) return;
      const nextAgentId = dropTarget === 'UNASSIGN' ? null : dropTarget;
      if (nextAgentId === prevAssignedId) return;

      setAssigningConvId(convId);
      try {
        const res = await onAssignConversation(convId, nextAgentId);
        if (res.ok) {
          const targetAgent = nextAgentId
            ? fullLayout.agents.find((a) => a.id === nextAgentId)
            : null;
          setAssignToast({
            type: 'success',
            text: targetAgent
              ? `Conversation attribuée à ${targetAgent.name}.`
              : 'Conversation remise en file libre.',
          });
        } else {
          setAssignToast({
            type: 'error',
            text: res.error || "Impossible de modifier l'attribution.",
          });
        }
      } catch (err: any) {
        setAssignToast({
          type: 'error',
          text: err?.message || "Erreur lors de l'attribution.",
        });
      } finally {
        setAssigningConvId(null);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [
    dragState,
    hitTestDropTarget,
    onSelectConversation,
    onOpenConversation,
    onAssignConversation,
    fullLayout.agents,
  ]);

  const handleNodePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    node: SpatialConversationNode
  ) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-pulse-node-action="true"]')) return;
    e.stopPropagation();

    if (!canDragAssign || assigningConvId) {
      onSelectConversation(node.id);
      onOpenConversation?.(node.id);
      return;
    }

    setDragState({
      conversationId: node.id,
      customerName: node.conversation.customerName,
      currentAssignedAgentId: node.assignedAgentId,
      pointerX: e.clientX,
      pointerY: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      committed: false,
      hoverTargetId: null,
    });
  };

  const handleToggleAudio = () => {
    const nextMuted = !audioMuted;
    pulseAudio.setEnabled(!nextMuted);
    setAudioMuted(nextMuted);
  };

  const activeFilterCount = [
    entityFilter !== 'ALL',
    Boolean(searchTerm.trim()),
    statusFilter !== 'ALL',
    convScope !== 'default',
    priorityFilter !== 'ALL',
    activityFilter !== 'ALL',
    showCompleted,
    !isAgentContext && selectedAgentFilterId !== 'ALL',
  ].filter(Boolean).length;

  const hasAnyFilter = activeFilterCount > 0;

  const handleClearFilters = () => {
    setEntityFilter('ALL');
    setPriorityFilter('ALL');
    setActivityFilter('ALL');
    setSelectedAgentFilterId('ALL');
    setShowCompleted(false);
    setExpandedClusters({});
    onConvScopeChange?.('default');
    onResetFilters?.();
  };

  const hasExpandedClusters = Object.values(expandedClusters).some(Boolean);

  const zoomTier = getZoomTier(zoom);
  const focusedAgentId =
    !isAgentContext
      ? hoveredAgentId ||
        (selectedAgentFilterId !== 'ALL' && selectedAgentFilterId !== 'UNASSIGNED'
          ? selectedAgentFilterId
          : null)
      : null;
  const focusedConvId = hoveredNodeId || (isDrawerOpen && !activeTicketId ? activeConversationId : null);
  const focusedTicketId = hoveredTicketId || activeTicketId || null;

  // Cross-entity relationship focus (selecting/hovering a conversation highlights its tickets and vice versa)
  const focusedLinkedConvId = useMemo(() => {
    if (!focusedTicketId) return null;
    const tNode = fullLayout.ticketNodes.find((t) => t.id === focusedTicketId);
    return tNode?.conversationId || null;
  }, [focusedTicketId, fullLayout.ticketNodes]);

  const focusedLinkedTicketIds = useMemo(() => {
    const set = new Set<string>();
    const targetConvId = focusedConvId || focusedLinkedConvId;
    if (!targetConvId) return set;
    for (const t of fullLayout.ticketNodes) {
      if (t.conversationId === targetConvId) set.add(t.id);
    }
    return set;
  }, [focusedConvId, focusedLinkedConvId, fullLayout.ticketNodes]);

  const zoneCounts = useMemo(() => {
    let priority = 0;
    let active = 0;
    let secondary = 0;
    for (const n of visibleNodes) {
      if (n.zone === 'priority') priority++;
      else if (n.zone === 'active') active++;
      else secondary++;
    }
    for (const t of visibleTicketNodes) {
      if (t.zone === 'priority') priority++;
      else if (t.zone === 'active') active++;
      else secondary++;
    }
    return {
      priority,
      active,
      secondary,
      conversations: visibleNodes.length,
      tickets: visibleTicketNodes.length,
      unassignedTickets: visibleTicketNodes.filter((t) => t.isUnassigned && !t.isResolved).length,
    };
  }, [visibleNodes, visibleTicketNodes]);

  return (
    <div className="relative w-full h-full overflow-hidden zalisk-spatial-dot-field select-none">
      {/* 1. Îlot flottant rétractable (replié par défaut pour 100% d'espace canvas — raccourci '/') */}
      <div
        data-pulse-chrome="true"
        className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-start justify-between gap-2 pointer-events-none"
      >
        {!filtersExpanded ? (
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 bg-white/92 backdrop-blur-md border border-[#E5E4DF] rounded-full pl-2 pr-2.5 py-1 shadow-[0_4px_18px_rgba(13,27,61,0.06)]">
            <button
              type="button"
              onClick={() => {
                setFiltersExpanded(true);
                setTimeout(() => searchInputRef.current?.focus(), 40);
              }}
              aria-expanded={false}
              aria-label="Ouvrir la recherche et les filtres Pulse"
              className="h-7 px-2.5 rounded-full bg-[#0D1B3D] hover:bg-[#162854] text-white text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Rechercher &amp; filtrer</span>
              {activeFilterCount > 0 ? (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-white/20 text-[10px] font-bold tabular-nums">
                  {activeFilterCount}
                </span>
              ) : (
                <kbd className="hidden sm:inline-block ml-0.5 px-1.5 rounded bg-white/15 text-[10px] font-mono opacity-85">
                  /
                </kbd>
              )}
            </button>

            <div className="w-px h-4 bg-[#E5E4DF] mx-0.5 hidden sm:block" />

            {/* Compteurs live cliquables ultra-sobres */}
            <button
              type="button"
              onClick={() =>
                setPriorityFilter((cur) => (cur === 'PRIORITY' ? 'ALL' : 'PRIORITY'))
              }
              className={`h-7 px-2.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
                priorityFilter === 'PRIORITY'
                  ? 'bg-rose-50 text-rose-700 border border-rose-200 font-semibold'
                  : 'text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F5F4F0]'
              }`}
              title="Filtrer sur les demandes prioritaires"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  zoneCounts.priority > 0 ? 'bg-rose-600' : 'bg-[#CBD5E1]'
                }`}
              />
              <span>{zoneCounts.priority} prioritaire{zoneCounts.priority > 1 ? 's' : ''}</span>
            </button>

            <span className="hidden md:inline text-[#D8D6CE]">·</span>

            <span className="hidden md:inline-flex items-center gap-1.5 px-1.5 text-[11.5px] text-[#4B5563] tabular-nums">
              <span>{zoneCounts.conversations} conv.</span>
              <span className="text-[#D8D6CE]">·</span>
              <span>{zoneCounts.tickets} ticket{zoneCounts.tickets > 1 ? 's' : ''}</span>
            </span>

            {completedCount > 0 && (
              <>
                <div className="w-px h-4 bg-[#E5E4DF] mx-0.5 hidden sm:block" />
                <button
                  type="button"
                  onClick={() => setShowCompleted((v) => !v)}
                  className={`h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
                    showCompleted
                      ? 'bg-[#0D1B3D]/10 text-[#0D1B3D] font-semibold'
                      : 'text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F5F4F0]'
                  }`}
                  title={
                    showCompleted
                      ? 'Masquer les conversations résolues et tickets clôturés'
                      : 'Afficher aussi les conversations résolues et tickets clôturés'
                  }
                >
                  <Archive className="w-3 h-3" />
                  <span>Terminés ({completedCount})</span>
                </button>
              </>
            )}

            {hasAnyFilter && (
              <button
                type="button"
                onClick={handleClearFilters}
                aria-label="Réinitialiser les filtres"
                title="Réinitialiser les filtres"
                className="w-7 h-7 rounded-full text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] inline-flex items-center justify-center cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : (
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 bg-white/96 backdrop-blur-md border border-[#D8D6CE] rounded-2xl px-3 py-2 shadow-[0_8px_28px_rgba(13,27,61,0.10)]">
            {/* Sélecteur unifié d'entités (Tout / Conversations / Tickets) */}
            <div
              role="group"
              aria-label="Type d'éléments"
              className="inline-flex items-center p-0.5 rounded-lg bg-[#F5F4F0] border border-[#E5E4DF]"
            >
              {(
                [
                  { id: 'ALL', label: 'Tout' },
                  { id: 'CONVERSATIONS', label: 'Conv.' },
                  { id: 'TICKETS', label: 'Tickets' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setEntityFilter(opt.id)}
                  className={`h-6 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    entityFilter === opt.id
                      ? 'bg-[#0D1B3D] text-white'
                      : 'text-[#4B5563] hover:text-[#0D1B3D]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Recherche locale (retrouve aussi les terminés) */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6B7280] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchTerm}
                onChange={(e) => onSearchTermChange?.(e.target.value)}
                placeholder={
                  isAgentContext ? 'Rechercher dans mes dossiers…' : 'Rechercher client, TK-…'
                }
                aria-label="Rechercher une conversation dans Pulse"
                className="h-7 w-44 sm:w-52 pl-8 pr-6 rounded-lg bg-[#FAFAF8] border border-[#E5E4DF] text-[12px] text-[#0D1B3D] placeholder:text-[#6B7280] focus:outline-none focus:border-[#0D1B3D] focus:bg-white transition-colors"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => onSearchTermChange?.('')}
                  aria-label="Effacer la recherche"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#0D1B3D] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Périmètre strictement borné au contexte */}
            {onConvScopeChange && (
              <select
                value={convScope}
                onChange={(e) =>
                  onConvScopeChange(e.target.value as 'default' | 'mine' | 'shared' | 'unassigned' | 'ai')
                }
                aria-label="Périmètre"
                className="h-7 px-2 rounded-lg bg-white border border-[#E5E4DF] text-[11.5px] font-medium text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] cursor-pointer"
              >
                {isAgentContext ? (
                  <>
                    <option value="default">Mes dossiers</option>
                    <option value="ai">Supervision IA</option>
                    <option value="shared">Partagées avec moi</option>
                  </>
                ) : (
                  <>
                    <option value="default">Toutes</option>
                    <option value="ai">Supervision IA</option>
                    <option value="mine">À moi</option>
                    <option value="unassigned">Non assignées</option>
                    <option value="shared">Partagées</option>
                  </>
                )}
              </select>
            )}

            {/* Statut */}
            <select
              value={statusFilter}
              onChange={(e) => onStatusFilterChange?.(e.target.value)}
              aria-label="Filtrer par statut"
              className="h-7 px-2 rounded-lg bg-white border border-[#E5E4DF] text-[11.5px] font-medium text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] cursor-pointer"
            >
              <option value="ALL">Actifs (par défaut)</option>
              <option value="ACTIVE">Actifs / Ouverts</option>
              {!isAgentContext && <option value="PENDING_ASSIGNMENT">Non attribués</option>}
              <option value="IN_PROGRESS">En cours (tickets)</option>
              <option value="UNREAD">Non lues</option>
              <option value="WAITING_CUSTOMER">Attente client</option>
              <option value="RESOLVED">Résolus / Clôturés</option>
            </select>

            {/* Priorité */}
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'ALL' | 'PRIORITY' | 'NORMAL')}
              aria-label="Filtrer par priorité"
              className="hidden sm:block h-7 px-2 rounded-lg bg-white border border-[#E5E4DF] text-[11.5px] font-medium text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] cursor-pointer"
            >
              <option value="ALL">{isAgentContext ? 'Toute urgence' : 'Toutes priorités'}</option>
              <option value="PRIORITY">{isAgentContext ? 'À répondre / Prioritaires' : 'Prioritaires'}</option>
              <option value="NORMAL">Standard</option>
            </select>

            {/* Activité récente */}
            <select
              value={activityFilter}
              onChange={(e) => setActivityFilter(e.target.value as 'ALL' | 'RECENT')}
              aria-label="Filtrer par activité"
              className="hidden md:block h-7 px-2 rounded-lg bg-white border border-[#E5E4DF] text-[11.5px] font-medium text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] cursor-pointer"
            >
              <option value="ALL">Toute activité</option>
              <option value="RECENT">Actives (30 min)</option>
            </select>

            {/* Filtre par conseiller : EXCLUSIVEMENT en contexte Workspace */}
            {!isAgentContext && fullLayout.agents.length > 0 && (
              <select
                value={selectedAgentFilterId}
                onChange={(e) => setSelectedAgentFilterId(e.target.value)}
                aria-label="Filtrer par conseiller"
                className="hidden lg:block h-7 px-2 rounded-lg bg-white border border-[#E5E4DF] text-[11.5px] font-medium text-[#0D1B3D] focus:outline-none focus:border-[#0D1B3D] cursor-pointer max-w-[150px]"
              >
                <option value="ALL">Tous les conseillers</option>
                <option value="UNASSIGNED">Sans responsable</option>
                {fullLayout.agents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.shortName} ({ag.activeConversations}/{ag.maxCapacity})
                  </option>
                ))}
              </select>
            )}

            {/* Toggle Terminés (résolus / clôturés) */}
            {completedCount > 0 && (
              <button
                type="button"
                onClick={() => setShowCompleted((v) => !v)}
                className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums ${
                  showCompleted
                    ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                    : 'bg-[#FAFAF8] text-[#4B5563] border-[#E5E4DF] hover:text-[#0D1B3D]'
                }`}
              >
                <Archive className="w-3 h-3" />
                <span>Terminés ({completedCount})</span>
              </button>
            )}

            {hasAnyFilter && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="h-7 px-2 rounded-lg text-[11.5px] font-medium text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                <span className="hidden md:inline">Réinitialiser</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setFiltersExpanded(false)}
              aria-label="Replier la barre de filtres"
              title="Replier (Échap)"
              className="w-7 h-7 rounded-lg text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Bascule mobile accessible (Carte / Liste tactile) */}
        <div className="pointer-events-auto flex md:hidden items-center bg-white/90 backdrop-blur-md border border-[#E5E5E0] rounded-lg p-0.5 shadow-sm">
          <button
            type="button"
            onClick={() => setMobileListMode(false)}
            className={`h-7 px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer ${
              !mobileListMode ? 'bg-[#0D1B3D] text-white' : 'text-[#4B5563]'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Carte</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileListMode(true)}
            className={`h-7 px-2 rounded text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer ${
              mobileListMode ? 'bg-[#0D1B3D] text-white' : 'text-[#4B5563]'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>Liste</span>
          </button>
        </div>
      </div>

      {/* Feedback discret d'attribution serveur */}
      {assignToast && (
        <div
          role="status"
          className={`absolute top-16 left-1/2 -translate-x-1/2 z-30 px-3.5 py-2 rounded-lg border text-[12px] font-medium shadow-md flex items-center gap-2 ${
            assignToast.type === 'success'
              ? 'bg-white border-[#D1FAE5] text-[#047857]'
              : 'bg-white border-rose-200 text-rose-700'
          }`}
        >
          <span>{assignToast.text}</span>
        </div>
      )}

      {/* 2. Alternative mobile accessible (Conversations + Tickets) */}
      {mobileListMode ? (
        <div className="md:hidden w-full h-full overflow-y-auto pt-16 pb-20 px-3 space-y-2">
          {visibleNodes.length === 0 && visibleTicketNodes.length === 0 ? (
            <div className="py-16 text-center text-xs text-[#6B7280]">
              Aucun élément ne correspond aux filtres.
            </div>
          ) : (
            <>
              {visibleNodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => {
                    onSelectConversation(node.id);
                    onOpenConversation?.(node.id);
                  }}
                  className="w-full text-left p-3 rounded-xl bg-white border border-[#E5E5E0] active:scale-[0.99] transition-transform space-y-1 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[#0D1B3D] truncate">
                      {node.conversation.customerName}
                    </span>
                    <span className="text-[11px] text-[#6B7280] tabular-nums shrink-0">
                      {formatRelativeTimeFr(getConversationLastTimestamp(node.conversation))}
                    </span>
                  </div>
                  <p className="text-[12px] text-[#4B5563] line-clamp-1">
                    {node.isTyping
                      ? 'Le client écrit…'
                      : getConversationPreview(node.conversation) || 'Aucun message'}
                  </p>
                  <div className="flex items-center justify-between text-[11px] text-[#6B7280]">
                    <span>
                      {isAgentContext
                        ? node.isSharedWithMe
                          ? node.myAccessLevel === 'READ_ONLY'
                            ? 'Partagée · Lecture seule'
                            : 'Partagée · Contribution'
                          : node.needsMyReply
                          ? 'Réponse attendue'
                          : 'En suivi'
                        : node.assignedAgentName || 'Non assignée'}
                    </span>
                    {node.unreadCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-[#0D1B3D] text-white text-[10px] font-semibold tabular-nums">
                        {node.unreadCount}
                      </span>
                    )}
                  </div>
                </button>
              ))}

              {visibleTicketNodes.map((tNode) => {
                const prio = getTicketPriorityAccent(tNode.ticket.priority);
                return (
                  <button
                    key={`t-${tNode.id}`}
                    type="button"
                    onClick={() => onSelectTicket?.(tNode)}
                    className={`w-full text-left p-3 rounded-lg bg-white border border-[#E5E5E0] ${prio.rail} active:scale-[0.99] transition-transform space-y-1 cursor-pointer`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold text-[#0D1B3D]">
                        <FolderKanban className="w-3 h-3" />
                        <span>{tNode.ticket.reference}</span>
                      </span>
                      <span className="text-[11px] text-[#6B7280]">
                        {getTicketStatusShortLabel(tNode.ticket.status)}
                      </span>
                    </div>
                    <p className="text-[13px] font-semibold text-[#0D1B3D] truncate">
                      {tNode.ticket.title}
                    </p>
                    <div className="flex items-center justify-between text-[11px] text-[#6B7280]">
                      <span className="truncate">{tNode.ticket.customerName}</span>
                      <span className="shrink-0">
                        {tNode.assignedAgentName || 'Non attribué'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </>
          )}
        </div>
      ) : (
        /* 3. Espace spatial 2D fluide */
        <div
          ref={viewportRef}
          onWheel={handleWheel}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerLeave={handleCanvasPointerUp}
          className={`w-full h-full relative overflow-hidden ${
            dragState?.committed
              ? 'cursor-grabbing'
              : isPanning
              ? 'cursor-grabbing'
              : 'cursor-grab'
          }`}
        >
          {visibleNodes.length === 0 &&
          visibleTicketNodes.length === 0 ? (
            <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center">
              <div className="w-12 h-12 rounded-2xl bg-white border border-[#E5E4DF] text-[#0D1B3D] flex items-center justify-center mb-3.5 shadow-[0_2px_10px_rgba(13,27,61,0.05)]">
                {completedCount > 0 && !hasAnyFilter ? (
                  <CheckCircle2 className="w-5 h-5 text-[#0D1B3D]" />
                ) : (
                  <MessageSquare className="w-5 h-5" />
                )}
              </div>
              <h3 className="font-display text-[15px] font-semibold text-[#0D1B3D]">
                {hasAnyFilter
                  ? 'Aucun résultat pour ces filtres'
                  : completedCount > 0
                  ? 'Activité calme — tout est traité'
                  : 'Aucune demande active dans Pulse'}
              </h3>
              <p className="text-[12.5px] text-[#6B7280] max-w-sm mt-1 leading-relaxed">
                {hasAnyFilter
                  ? 'Ajustez ou réinitialisez vos filtres pour afficher les échanges et tickets.'
                  : completedCount > 0
                  ? `${completedCount} dossier${completedCount > 1 ? 's' : ''} résolu${completedCount > 1 ? 's' : ''} ou clôturé${completedCount > 1 ? 's' : ''} masqué${completedCount > 1 ? 's' : ''} automatiquement pour garder votre espace clair.`
                  : 'Les conversations clients et tickets actifs apparaîtront ici en temps réel.'}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {completedCount > 0 && !showCompleted && (
                  <button
                    type="button"
                    data-pulse-chrome="true"
                    onClick={() => setShowCompleted(true)}
                    className="h-8 px-3.5 rounded-lg bg-[#0D1B3D] hover:bg-[#162854] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Voir les terminés ({completedCount})</span>
                  </button>
                )}
                {hasAnyFilter && (
                  <button
                    type="button"
                    data-pulse-chrome="true"
                    onClick={handleClearFilters}
                    className="h-8 px-3 rounded-lg bg-white border border-[#D8D6CE] hover:bg-[#F5F4F0] text-[12px] font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Réinitialiser les filtres</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div
              className="absolute top-0 left-0 origin-top-left"
              style={{
                width: PULSE_WORLD_WIDTH,
                height: PULSE_WORLD_HEIGHT,
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transition:
                  isPanning || prefersReducedMotion
                    ? 'none'
                    : 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              {/* Couche SVG : Zones circulaires douces de la constellation + Liens métier Spotlight */}
              <svg
                width={PULSE_WORLD_WIDTH}
                height={PULSE_WORLD_HEIGHT}
                viewBox={`0 0 ${PULSE_WORLD_WIDTH} ${PULSE_WORLD_HEIGHT}`}
                className="absolute inset-0 pointer-events-none overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  {fullLayout.zones.map((z) => {
                    const gradColor =
                      z.id === 'priority'
                        ? '#0D1B3D'
                        : z.id === 'active'
                        ? '#3B4D7A'
                        : '#64748B';
                    const peakOpacity =
                      z.id === 'priority' ? 0.065 : z.id === 'active' ? 0.05 : 0.04;
                    return (
                      <radialGradient
                        key={`grad-${z.id}`}
                        id={`pulse-zone-grad-${z.id}`}
                        cx="50%"
                        cy="50%"
                        r="50%"
                      >
                        <stop offset="0%" stopColor={gradColor} stopOpacity={peakOpacity} />
                        <stop offset="68%" stopColor={gradColor} stopOpacity={peakOpacity * 0.35} />
                        <stop offset="100%" stopColor={gradColor} stopOpacity={0} />
                      </radialGradient>
                    );
                  })}
                </defs>

                {fullLayout.zones.map((z) => {
                  const zCount =
                    z.id === 'priority'
                      ? zoneCounts.priority
                      : z.id === 'active'
                      ? zoneCounts.active
                      : zoneCounts.secondary;
                  return (
                    <g key={z.id}>
                      <ellipse
                        cx={z.cx}
                        cy={z.cy}
                        rx={z.rx}
                        ry={z.ry}
                        fill={`url(#pulse-zone-grad-${z.id})`}
                      />
                      <text
                        x={z.cx}
                        y={z.cy - z.ry + 26}
                        textAnchor="middle"
                        fill={z.id === 'priority' ? '#0D1B3D' : '#6B7280'}
                        fillOpacity={z.id === 'priority' ? 0.72 : 0.65}
                        fontSize="11"
                        fontWeight="600"
                        letterSpacing="0.08em"
                        style={{ textTransform: 'uppercase' }}
                      >
                        {z.label} · {zCount}
                      </text>
                    </g>
                  );
                })}

                {visibleEdges.map((edge) => {
                  const isConvTicket = edge.kind === 'conversation-ticket';
                  const isTicketEdge =
                    edge.kind === 'ticket-primary' || edge.kind === 'ticket-shared';
                  const isHighlighted = isConvTicket
                    ? edge.conversationId === focusedConvId ||
                      edge.ticketId === focusedTicketId ||
                      (Boolean(focusedLinkedConvId) && edge.conversationId === focusedLinkedConvId)
                    : isTicketEdge
                    ? edge.ticketId === focusedTicketId ||
                      edge.agentId === focusedAgentId ||
                      (edge.ticketId ? focusedLinkedTicketIds.has(edge.ticketId) : false)
                    : edge.conversationId === focusedConvId ||
                      edge.conversationId === focusedLinkedConvId ||
                      edge.agentId === focusedAgentId;
                  const hasAnyFocus = Boolean(focusedConvId || focusedTicketId || focusedAgentId);
                  const isDimmed = hasAnyFocus && !isHighlighted;
                  const isPrimary = edge.kind === 'primary' || edge.kind === 'ticket-primary';
                  const isProposed = edge.kind === 'proposed';

                  return (
                    <path
                      key={edge.id}
                      d={edge.path}
                      fill="none"
                      stroke={
                        isConvTicket
                          ? isHighlighted
                            ? '#0D1B3D'
                            : '#64748B'
                          : isProposed
                          ? isHighlighted
                            ? '#B45309'
                            : '#D97706'
                          : isHighlighted
                          ? isPrimary
                            ? '#0D1B3D'
                            : '#475569'
                          : isPrimary
                          ? '#CBCBC4'
                          : '#CBD5E1'
                      }
                      strokeWidth={
                        isConvTicket
                          ? isHighlighted
                            ? 2
                            : 1.35
                          : isHighlighted
                          ? isPrimary
                            ? 1.85
                            : 1.5
                          : isPrimary
                          ? 1.15
                          : 1.1
                      }
                      strokeDasharray={
                        isConvTicket
                          ? '2 3'
                          : isPrimary
                          ? undefined
                          : isProposed
                          ? '5 4'
                          : '4 4'
                      }
                      strokeOpacity={
                        isDimmed
                          ? 0.16
                          : isHighlighted
                          ? 0.94
                          : isConvTicket
                          ? 0.72
                          : isProposed
                          ? 0.78
                          : 0.62
                      }
                      style={{ transition: 'stroke-opacity 180ms ease, stroke 180ms ease' }}
                    />
                  );
                })}
              </svg>

              {/* MODE AGENT : Hub personnel central ("Mon poste" + contrôle direct de disponibilité) */}
              {isAgentContext && fullLayout.selfAgent && (
                <div
                  data-pulse-interactive="true"
                  style={{
                    transform: `translate3d(${fullLayout.selfAgent.x}px, ${fullLayout.selfAgent.y}px, 0) translate(-50%, -50%)`,
                  }}
                  className="absolute top-0 left-0 z-15 w-[240px] rounded-2xl bg-white border border-[#0D1B3D]/20 shadow-[0_8px_28px_rgba(13,27,61,0.08)] p-3.5 space-y-2.5"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="relative shrink-0">
                      <div className="w-9 h-9 rounded-xl bg-[#0D1B3D] text-white flex items-center justify-center text-[12px] font-semibold">
                        {fullLayout.selfAgent.initials}
                      </div>
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${getReadinessDotClass(
                          fullLayout.selfAgent.readiness
                        )}`}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[#6B7280] leading-none">
                        Mon poste
                      </p>
                      <p className="text-[13px] font-semibold text-[#0D1B3D] truncate mt-1 leading-tight">
                        {fullLayout.selfAgent.name}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-[#4B5563] bg-[#F3F3EF] px-1.5 py-0.5 rounded tabular-nums shrink-0">
                      {fullLayout.selfAgent.activeConversations}/{fullLayout.selfAgent.maxCapacity}
                      {fullLayout.selfAgent.activeTickets > 0
                        ? ` · ${fullLayout.selfAgent.activeTickets}t`
                        : ''}
                    </span>
                  </div>

                  {/* Contrôle direct de MA disponibilité réelle */}
                  {onUpdateMyAvailability && (
                    <div
                      role="group"
                      aria-label="Ma disponibilité"
                      className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#F3F3EF] border border-[#E5E5E0]"
                    >
                      {(
                        [
                          { id: 'AVAILABLE', label: 'Dispo', dot: 'bg-[#047857]' },
                          { id: 'BUSY', label: 'Occupé', dot: 'bg-amber-500' },
                          { id: 'DND', label: 'Pause', dot: 'bg-slate-400' },
                        ] as const
                      ).map((opt) => {
                        const selected = myAvailability === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={availabilityBusy}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!selected) onUpdateMyAvailability(opt.id);
                            }}
                            className={`h-6 rounded-md text-[10.5px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-60 ${
                              selected
                                ? 'bg-white text-[#0D1B3D] font-semibold shadow-[0_1px_2px_rgba(13,27,61,0.08)]'
                                : 'text-[#4B5563] hover:text-[#0D1B3D]'
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${opt.dot}`} />
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {visibleNodes.length === 0 && visibleTicketNodes.length === 0 && (
                    <p className="text-[11px] text-[#6B7280] text-center pt-0.5">
                      {hasAnyFilter
                        ? 'Aucun dossier pour ces filtres.'
                        : 'Aucun dossier en cours sur votre poste.'}
                    </p>
                  )}
                </div>
              )}

              {/* MODE WORKSPACE : Cible "Remettre en file libre" (visible uniquement pendant le glisser) */}
              {!isAgentContext && dragState?.committed && dragState.currentAssignedAgentId && (
                <div
                  ref={unassignedDropRef}
                  data-pulse-interactive="true"
                  style={{
                    transform: `translate3d(${fullLayout.unassignedAnchor.x}px, ${fullLayout.unassignedAnchor.y}px, 0) translate(-50%, -50%)`,
                  }}
                  className={`absolute top-0 left-0 px-3.5 py-2.5 rounded-xl border border-dashed text-[12px] font-medium transition-colors ${
                    dragState.hoverTargetId === 'UNASSIGN'
                      ? 'bg-[#EDF0F7] border-[#0D1B3D] text-[#0D1B3D] scale-[1.03]'
                      : 'bg-white/90 border-[#D1D1CA] text-[#4B5563]'
                  }`}
                >
                  Remettre en file libre
                </div>
              )}

              {/* MODE WORKSPACE : Points d'ancrage collectifs des conseillers */}
              {!isAgentContext &&
                fullLayout.agents.map((agent) => {
                  const isSelectedAgent = selectedAgentFilterId === agent.id;
                  const isDropHovered =
                    dragState?.committed && dragState.hoverTargetId === agent.id;
                  const isDraggingAny = Boolean(dragState?.committed);

                  return (
                    <button
                      key={agent.id}
                      ref={(el) => {
                        if (el) agentDropRefs.current.set(agent.id, el);
                        else agentDropRefs.current.delete(agent.id);
                      }}
                      type="button"
                      data-pulse-interactive="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedAgentFilterId((cur) => (cur === agent.id ? 'ALL' : agent.id));
                      }}
                      onMouseEnter={() => setHoveredAgentId(agent.id)}
                      onMouseLeave={() =>
                        setHoveredAgentId((cur) => (cur === agent.id ? null : cur))
                      }
                      title={`${agent.name} · ${agent.readinessLabel} (${agent.activeConversations}/${agent.maxCapacity} conv.${agent.activeTickets > 0 ? `, ${agent.activeTickets} ticket${agent.activeTickets > 1 ? 's' : ''}` : ''})`}
                      style={{
                        transform: `translate3d(${agent.x}px, ${agent.y}px, 0) translate(-50%, -50%)`,
                        transition: prefersReducedMotion
                          ? 'none'
                          : 'transform 260ms cubic-bezier(0.16, 1, 0.3, 1), border-color 140ms ease, background-color 140ms ease',
                      }}
                      className={`absolute top-0 left-0 w-[184px] px-3 py-2 rounded-xl border text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/25 ${
                        isDropHovered
                          ? agent.canReceiveAuto
                            ? 'bg-[#EDF0F7] border-[#0D1B3D] ring-2 ring-[#0D1B3D]/25 shadow-md'
                            : 'bg-[#FEFCE8] border-amber-500 ring-2 ring-amber-400/25 shadow-md'
                          : isSelectedAgent
                          ? 'bg-[#0D1B3D] border-[#0D1B3D] text-white shadow-sm'
                          : isDraggingAny
                          ? 'bg-white border-[#0D1B3D]/30 shadow-sm'
                          : 'bg-white/95 border-[#E5E5E0] hover:border-[#0D1B3D]/40 shadow-[0_1px_4px_rgba(13,27,61,0.04)]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="relative shrink-0">
                          <div
                            className={`w-7 h-7 rounded-lg flex items-center justify-center text-[11px] font-semibold ${
                              isSelectedAgent
                                ? 'bg-white/15 text-white'
                                : 'bg-[#F3F3EF] text-[#0D1B3D]'
                            }`}
                          >
                            {agent.initials}
                          </div>
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 ${
                              isSelectedAgent ? 'border-[#0D1B3D]' : 'border-white'
                            } ${getReadinessDotClass(agent.readiness)}`}
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className={`text-[12px] font-semibold truncate ${
                                isSelectedAgent ? 'text-white' : 'text-[#0D1B3D]'
                              }`}
                            >
                              {agent.shortName}
                            </span>
                            <span
                              className={`text-[10.5px] font-mono tabular-nums shrink-0 ${
                                isSelectedAgent
                                  ? 'text-white/75'
                                  : agent.activeConversations >= agent.maxCapacity
                                  ? 'text-amber-700 font-semibold'
                                  : 'text-[#6B7280]'
                              }`}
                            >
                              {agent.activeConversations}/{agent.maxCapacity}
                            </span>
                          </div>
                          <p
                            className={`text-[10.5px] truncate mt-0.5 ${
                              isDropHovered
                                ? agent.canReceiveAuto
                                  ? 'text-[#047857] font-medium'
                                  : 'text-[#713F12] font-medium'
                                : isSelectedAgent
                                ? 'text-white/70'
                                : 'text-[#6B7280]'
                            }`}
                          >
                            {isDropHovered
                              ? agent.canReceiveAuto
                                ? 'Déposer pour attribuer'
                                : `${agent.readinessLabel} · Attribuer`
                              : agent.activeTickets > 0
                              ? `${agent.readinessLabel} · ${agent.activeTickets} ticket${agent.activeTickets > 1 ? 's' : ''}`
                              : agent.readinessLabel}
                          </p>
                        </div>
                      </div>
                    </button>
                  );
                })}

              {/* Couche Nœuds de Conversations Vivants (Zoom sémantique 4 niveaux + Viewport Culling) */}
              {culledNodes.map((node) => {
                const isSelected = node.id === activeConversationId && isDrawerOpen;
                const isHovered = node.id === hoveredNodeId;
                const isBeingDragged = dragState?.committed && dragState.conversationId === node.id;
                const isAssigning = assigningConvId === node.id;
                const hasRipple = Boolean(rippleByConvId[node.id]);
                const lastTs = getConversationLastTimestamp(node.conversation);
                const preview = getConversationPreview(node.conversation);
                const canOpenCopilotQuick =
                  isAgentContext &&
                  Boolean(onOpenConversationCopilot) &&
                  node.myAccessLevel !== 'READ_ONLY' &&
                  !node.isResolved;

                const matchesAgentFocus =
                  !focusedAgentId ||
                  node.assignedAgentId === focusedAgentId ||
                  node.sharedAgentIds.includes(focusedAgentId);
                const matchesLinkedTicketFocus =
                  !focusedTicketId || focusedLinkedConvId === node.id;
                const dimmed =
                  ((Boolean(focusedAgentId) && !matchesAgentFocus) ||
                    (Boolean(focusedTicketId) && !matchesLinkedTicketFocus)) &&
                  !isHovered;

                const surfaceClass = isSelected
                  ? 'bg-white border-[#0D1B3D] ring-2 ring-[#0D1B3D]/20 shadow-[0_8px_24px_rgba(13,27,61,0.12)]'
                  : node.isResolved
                  ? 'bg-[#FAFAF8]/90 border-[#E5E5E0] text-[#6B7280]'
                  : node.isWaitingCustomer
                  ? 'bg-[#FBFBFA] border-[#E5E5E0]'
                  : node.isPriority
                  ? 'bg-white border-[#0D1B3D]/35 shadow-[0_2px_10px_rgba(13,27,61,0.06)]'
                  : 'bg-white border-[#E5E5E0] hover:border-[#0D1B3D]/35 shadow-[0_1px_4px_rgba(13,27,61,0.04)]';

                const stateDotClass = node.isResolved
                  ? 'bg-[#9CA3AF]'
                  : node.isWaitingCustomer
                  ? 'bg-amber-500'
                  : isAgentContext
                  ? node.needsMyReply
                    ? 'bg-[#0D1B3D]'
                    : node.isSharedWithMe
                    ? 'bg-indigo-500'
                    : 'bg-[#047857]'
                  : node.isHandoffPending || node.isUnassigned
                  ? 'bg-[#0D1B3D]'
                  : 'bg-[#047857]';

                const footerStatusLabel = isAssigning
                  ? null
                  : isAgentContext
                  ? node.isProposedToMe
                    ? 'Reprise proposée'
                    : node.isAiActive
                    ? 'IA active · Lecture seule'
                    : node.isSharedWithMe
                    ? node.myAccessLevel === 'READ_ONLY'
                      ? 'Partagée · Lecture seule'
                      : 'Partagée · Contribution'
                    : node.needsMyReply
                    ? 'Réponse attendue'
                    : node.isWaitingCustomer
                    ? 'En attente client'
                    : node.isResolved
                    ? 'Résolue'
                    : 'En cours'
                  : node.proposedAgentName
                  ? `Pressenti : ${node.proposedAgentName}`
                  : node.isAiActive
                  ? 'IA active'
                  : node.isHandoffPending
                  ? 'Relais humain attendu'
                  : node.assignedAgentName || 'Non assignée';

                return (
                  <div
                    key={node.id}
                    role="button"
                    tabIndex={0}
                    data-pulse-interactive="true"
                    aria-label={`Conversation avec ${node.conversation.customerName}`}
                    onPointerDown={(e) => handleNodePointerDown(e, node)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectConversation(node.id);
                        onOpenConversation?.(node.id);
                      }
                    }}
                    onMouseEnter={() => setHoveredNodeId(node.id)}
                    onMouseLeave={() => setHoveredNodeId((cur) => (cur === node.id ? null : cur))}
                    style={{
                      transform: `translate3d(${node.x}px, ${node.y}px, 0) translate(-50%, -50%)`,
                      opacity: isBeingDragged
                        ? 0.35
                        : dimmed
                        ? 0.36
                        : node.isResolved && !isHovered && !isSelected
                        ? 0.72
                        : 1,
                      transition: prefersReducedMotion
                        ? 'opacity 140ms ease'
                        : 'transform 320ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease, border-color 140ms ease',
                    }}
                    className={`group/node absolute top-0 left-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] ${
                      isSelected || isHovered ? 'z-20' : node.isPriority ? 'z-10' : 'z-[5]'
                    }`}
                  >
                    {/* Onde unique (one-shot) lors d'un nouveau message temps réel */}
                    {hasRipple && !prefersReducedMotion && (
                      <span
                        key={rippleByConvId[node.id]}
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-2 rounded-2xl border-2 border-[#047857] zalisk-pulse-once"
                      />
                    )}

                    {/* VUE MACRO CONSTELLATION (fort volume / dézoom large) : point lumineux */}
                    {zoomTier === 'macro' ? (
                      <div
                        title={`${node.conversation.customerName} · ${footerStatusLabel || 'En cours'}${node.unreadCount > 0 ? ` (${node.unreadCount} non lu${node.unreadCount > 1 ? 's' : ''})` : ''}`}
                        className={`relative flex items-center justify-center rounded-full transition-transform hover:scale-125 ${
                          node.isPriority || node.unreadCount > 0
                            ? 'w-5 h-5 bg-[#0D1B3D] ring-4 ring-[#0D1B3D]/18 shadow-sm'
                            : node.isWaitingCustomer
                            ? 'w-3.5 h-3.5 bg-amber-500 ring-2 ring-amber-500/20'
                            : node.isResolved
                            ? 'w-3 h-3 bg-[#9CA3AF]'
                            : 'w-4 h-4 bg-[#3B4D7A] ring-2 ring-[#3B4D7A]/15'
                        } ${isSelected ? 'ring-4 ring-[#0D1B3D]/40 scale-125' : ''}`}
                      >
                        {node.unreadCount > 0 && (
                          <span className="w-1.5 h-1.5 rounded-full bg-white" />
                        )}
                      </div>
                    ) : zoomTier === 'far' ? (
                      /* VUE ÉLOIGNÉE */
                      <div
                        className={`relative flex items-center gap-2 px-2.5 h-10 rounded-full border transition-colors ${surfaceClass}`}
                      >
                        <span className={`w-2 h-2 rounded-full shrink-0 ${stateDotClass}`} />
                        <span className="text-[12px] font-semibold text-[#0D1B3D] whitespace-nowrap">
                          {node.initials}
                        </span>
                        {node.unreadCount > 0 && (
                          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#0D1B3D] text-white text-[10px] font-semibold flex items-center justify-center tabular-nums">
                            {node.unreadCount > 9 ? '9+' : node.unreadCount}
                          </span>
                        )}
                      </div>
                    ) : zoomTier === 'medium' ? (
                      /* VUE INTERMÉDIAIRE */
                      <div
                        className={`w-[218px] px-3 py-2.5 rounded-xl border transition-colors ${surfaceClass}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${stateDotClass}`} />
                            <span
                              className={`text-[12.5px] truncate ${
                                node.unreadCount > 0 || node.isPriority
                                  ? 'font-semibold text-[#0D1B3D]'
                                  : 'font-medium text-[#0D1B3D]'
                              }`}
                            >
                              {node.conversation.customerName}
                            </span>
                          </div>
                          <span className="text-[10.5px] text-[#6B7280] tabular-nums shrink-0">
                            {lastTs ? formatRelativeTimeFr(lastTs) : ''}
                          </span>
                        </div>

                        <p
                          className={`mt-1 text-[11.5px] truncate leading-snug ${
                            node.isTyping
                              ? 'text-[#047857] font-medium'
                              : node.unreadCount > 0
                              ? 'text-[#0D1B3D]'
                              : 'text-[#4B5563]'
                          }`}
                        >
                          {node.isTyping ? 'Le client écrit…' : preview || 'Aucun message'}
                        </p>

                        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]">
                          <span
                            className={`truncate ${
                              isAgentContext
                                ? node.needsMyReply
                                  ? 'text-[#0D1B3D] font-medium'
                                  : 'text-[#6B7280]'
                                : node.isHandoffPending
                                ? 'text-[#0D1B3D] font-medium'
                                : node.assignedAgentName
                                ? 'text-[#6B7280]'
                                : 'text-[#92400E] font-medium'
                            }`}
                          >
                            {isAssigning ? (
                              <span className="inline-flex items-center gap-1">
                                <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                                Attribution…
                              </span>
                            ) : (
                              footerStatusLabel
                            )}
                          </span>

                          <div className="flex items-center gap-1 shrink-0">
                            {canOpenCopilotQuick && (
                              <button
                                type="button"
                                data-pulse-node-action="true"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectConversation(node.id);
                                  onOpenConversationCopilot?.(node.id);
                                }}
                                title="Ouvrir directement le Copilote IA"
                                aria-label="Ouvrir le Copilote IA pour cette conversation"
                                className="opacity-0 group-hover/node:opacity-100 focus:opacity-100 h-5 px-1.5 rounded bg-[#EDF0F7] hover:bg-[#0D1B3D] text-[#0D1B3D] hover:text-white inline-flex items-center gap-1 text-[10px] font-medium transition-all cursor-pointer"
                              >
                                <Sparkles className="w-2.5 h-2.5" />
                                <span>IA</span>
                              </button>
                            )}
                            {node.unreadCount > 0 && (
                              <span className="min-w-[17px] h-[16px] px-1 rounded bg-[#0D1B3D] text-white text-[10px] font-semibold inline-flex items-center justify-center tabular-nums">
                                {node.unreadCount > 99 ? '99+' : node.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      /* VUE RAPPROCHÉE */
                      <div
                        className={`w-[266px] px-3.5 py-3 rounded-xl border transition-colors ${surfaceClass}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div
                              className={`w-7 h-7 rounded-md flex items-center justify-center text-[11px] font-semibold shrink-0 ${
                                node.isPriority
                                  ? 'bg-[#0D1B3D] text-white'
                                  : 'bg-[#F3F3EF] text-[#0D1B3D]'
                              }`}
                            >
                              {node.initials}
                            </div>
                            <div className="min-w-0">
                              <p className="text-[13px] font-semibold text-[#0D1B3D] truncate leading-tight">
                                {node.conversation.customerName}
                              </p>
                              <p className="text-[10.5px] text-[#6B7280] truncate mt-0.5">
                                {node.ticketRef ||
                                  node.conversation.category ||
                                  node.conversation.externalChannel ||
                                  'Portail client'}
                              </p>
                            </div>
                          </div>

                          <span className="text-[10.5px] text-[#6B7280] tabular-nums shrink-0">
                            {lastTs ? formatRelativeTimeFr(lastTs) : ''}
                          </span>
                        </div>

                        <p
                          className={`mt-2 text-[12px] line-clamp-2 leading-relaxed ${
                            node.isTyping ? 'text-[#047857] font-medium' : 'text-[#374151]'
                          }`}
                        >
                          {node.isTyping
                            ? 'Le client est en train d’écrire…'
                            : preview || 'Aucun message'}
                        </p>

                        <div className="mt-2.5 pt-2 border-t border-[#F0F0EE] flex items-center justify-between gap-2 text-[11px]">
                          <span className="inline-flex items-center gap-1.5 text-[#4B5563] truncate">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${stateDotClass}`} />
                            <span className="truncate">{footerStatusLabel}</span>
                          </span>

                          <span className="inline-flex items-center gap-1.5 shrink-0">
                            {canOpenCopilotQuick && (
                              <button
                                type="button"
                                data-pulse-node-action="true"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectConversation(node.id);
                                  onOpenConversationCopilot?.(node.id);
                                }}
                                title="Ouvrir le Copilote IA"
                                className="h-6 px-2 rounded-md bg-[#EDF0F7] hover:bg-[#0D1B3D] text-[#0D1B3D] hover:text-white inline-flex items-center gap-1 text-[10.5px] font-medium transition-colors cursor-pointer"
                              >
                                <Sparkles className="w-3 h-3" />
                                <span>Copilote</span>
                              </button>
                            )}
                            {node.unreadCount > 0 && (
                              <span className="min-w-[18px] h-[17px] px-1 rounded bg-[#0D1B3D] text-white text-[10px] font-semibold inline-flex items-center justify-center tabular-nums">
                                {node.unreadCount > 99 ? '99+' : node.unreadCount}
                              </span>
                            )}
                            {node.myAccessLevel === 'READ_ONLY' && (
                              <Lock className="w-3 h-3 text-[#6B7280]" />
                            )}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Couche Nœuds de Tickets (Dossiers opérationnels distincts, Zoom sémantique 4 niveaux + Viewport Culling) */}
              {culledTicketNodes.map((tNode) => {
                const isSelected = tNode.id === activeTicketId;
                const isHovered = tNode.id === hoveredTicketId;
                const hasRipple = Boolean(rippleByTicketId[tNode.id]);
                const prio = getTicketPriorityAccent(tNode.ticket.priority);
                const statusLabel = getTicketStatusShortLabel(tNode.ticket.status);

                const matchesAgentFocus =
                  !focusedAgentId ||
                  tNode.assignedAgentId === focusedAgentId ||
                  tNode.sharedAgentIds.includes(focusedAgentId);
                const matchesConvFocus =
                  !focusedConvId || tNode.conversationId === focusedConvId;
                const dimmed =
                  ((Boolean(focusedAgentId) && !matchesAgentFocus) ||
                    (Boolean(focusedConvId) && !matchesConvFocus)) &&
                  !isHovered &&
                  !isSelected;

                const isLinkedToFocusedConv =
                  Boolean(focusedConvId) && tNode.conversationId === focusedConvId;

                const cardSurface = isSelected
                  ? 'bg-white border-[#0D1B3D] ring-2 ring-[#0D1B3D]/20 shadow-[0_8px_24px_rgba(13,27,61,0.12)]'
                  : isLinkedToFocusedConv
                  ? 'bg-white border-[#0D1B3D] shadow-[0_4px_14px_rgba(13,27,61,0.10)]'
                  : tNode.isResolved
                  ? 'bg-[#FAFAF8]/90 border-[#E5E5E0] text-[#6B7280]'
                  : tNode.isUnassigned || tNode.isUrgent || tNode.isOverdue
                  ? 'bg-white border-[#0D1B3D]/35 shadow-[0_2px_10px_rgba(13,27,61,0.06)]'
                  : 'bg-white border-[#E5E5E0] hover:border-[#0D1B3D]/35 shadow-[0_1px_4px_rgba(13,27,61,0.04)]';

                const operationalNote = tNode.isOverdue
                  ? 'Échéance dépassée'
                  : tNode.hasClosedConversation
                  ? 'Conv. clôturée'
                  : tNode.isUnassigned && !tNode.isResolved
                  ? tNode.waitMinutes >= 60
                    ? `Sans resp. · ${Math.floor(tNode.waitMinutes / 60)}h`
                    : `Sans resp. · ${tNode.waitMinutes}m`
                  : null;

                return (
                  <div
                    key={`ticket-${tNode.id}`}
                    role="button"
                    tabIndex={0}
                    data-pulse-interactive="true"
                    data-pulse-entity="ticket"
                    aria-label={`Ticket ${tNode.ticket.reference} : ${tNode.ticket.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectTicket?.(tNode);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectTicket?.(tNode);
                      }
                    }}
                    onMouseEnter={() => setHoveredTicketId(tNode.id)}
                    onMouseLeave={() =>
                      setHoveredTicketId((cur) => (cur === tNode.id ? null : cur))
                    }
                    style={{
                      transform: `translate3d(${tNode.x}px, ${tNode.y}px, 0) translate(-50%, -50%)`,
                      opacity: dimmed
                        ? 0.34
                        : tNode.isResolved && !isHovered && !isSelected
                        ? 0.7
                        : 1,
                      transition: prefersReducedMotion
                        ? 'opacity 140ms ease'
                        : 'transform 320ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease, border-color 140ms ease',
                    }}
                    className={`group/ticket absolute top-0 left-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] ${
                      isSelected || isHovered || isLinkedToFocusedConv
                        ? 'z-20'
                        : tNode.isPriority
                        ? 'z-10'
                        : 'z-[5]'
                    }`}
                  >
                    {hasRipple && !prefersReducedMotion && (
                      <span
                        key={rippleByTicketId[tNode.id]}
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-2 rounded-xl border-2 border-[#0D1B3D] zalisk-pulse-once"
                      />
                    )}

                    {/* VUE MACRO CONSTELLATION : losange dossier coloré par priorité */}
                    {zoomTier === 'macro' ? (
                      <div
                        title={`Ticket ${tNode.ticket.reference} — ${tNode.ticket.title} (${statusLabel})`}
                        className={`relative w-4 h-4 rounded-[3px] rotate-45 border border-white shadow-sm transition-transform hover:scale-125 ${
                          tNode.isUrgent || tNode.isOverdue
                            ? 'bg-rose-600 ring-4 ring-rose-600/20'
                            : tNode.ticket.priority === 'HIGH'
                            ? 'bg-amber-500 ring-2 ring-amber-500/20'
                            : tNode.isResolved
                            ? 'bg-slate-400'
                            : 'bg-[#0D1B3D] ring-2 ring-[#0D1B3D]/15'
                        } ${isSelected ? 'ring-4 ring-[#0D1B3D]/40 scale-125' : ''}`}
                      />
                    ) : zoomTier === 'far' ? (
                      /* VUE ÉLOIGNÉE : Dossier rectangulaire distinct des bulles rondes de conversation */
                      <div
                        className={`relative flex items-center gap-1.5 px-2.5 h-9 rounded-md border ${prio.rail} transition-colors ${cardSurface}`}
                      >
                        <FolderKanban className="w-3 h-3 text-[#0D1B3D] shrink-0" />
                        <span className="font-mono text-[11px] font-semibold text-[#0D1B3D] whitespace-nowrap">
                          {tNode.ticket.reference}
                        </span>
                        {tNode.isUnassigned && !tNode.isResolved && (
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                        )}
                      </div>
                    ) : zoomTier === 'medium' ? (
                      /* VUE INTERMÉDIAIRE : Fiche dossier structurée */
                      <div
                        className={`w-[222px] px-3 py-2.5 rounded-lg border ${prio.rail} transition-colors ${cardSurface}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[#0D1B3D] truncate">
                            <FolderKanban className="w-3 h-3 text-[#4B5563] shrink-0" />
                            <span className="truncate">{tNode.ticket.reference}</span>
                          </span>
                          <span className="text-[10px] font-medium text-[#6B7280] shrink-0">
                            {statusLabel}
                          </span>
                        </div>

                        <p className="mt-1 text-[12.5px] font-semibold text-[#0D1B3D] truncate leading-snug">
                          {tNode.ticket.title}
                        </p>

                        <p className="mt-0.5 text-[11px] text-[#4B5563] truncate">
                          {tNode.ticket.customerName}
                        </p>

                        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]">
                          <span
                            className={`truncate ${
                              operationalNote
                                ? tNode.isOverdue || tNode.isUrgent
                                  ? 'text-rose-700 font-medium'
                                  : 'text-amber-700 font-medium'
                                : 'text-[#6B7280]'
                            }`}
                          >
                            {operationalNote ||
                              (tNode.isSharedWithMe
                                ? tNode.myAccessLevel === 'READ_ONLY'
                                  ? 'Partagé · Lecture'
                                  : 'Partagé · Contrib.'
                                : tNode.assignedAgentName || 'Non attribué')}
                          </span>

                          <span className="inline-flex items-center gap-1 shrink-0 text-[#6B7280]">
                            {tNode.conversationId && (
                              <span title="Associé à une conversation">
                                <Link2 className="w-3 h-3 text-[#0D1B3D]/70" />
                              </span>
                            )}
                            {tNode.isUrgent && (
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-600" title="Urgent" />
                            )}
                          </span>
                        </div>
                      </div>
                    ) : (
                      /* VUE RAPPROCHÉE : Dossier complet avec échéance et relation */
                      <div
                        className={`w-[270px] px-3.5 py-3 rounded-lg border ${prio.rail} transition-colors ${cardSurface}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[#0D1B3D] truncate">
                            <FolderKanban className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />
                            <span>{tNode.ticket.reference}</span>
                          </span>
                          <span className="text-[10.5px] font-medium text-[#4B5563] bg-[#F5F4F0] px-1.5 py-0.5 rounded shrink-0">
                            {statusLabel}
                          </span>
                        </div>

                        <p className="mt-1.5 text-[13px] font-semibold text-[#0D1B3D] leading-snug line-clamp-1">
                          {tNode.ticket.title}
                        </p>

                        {tNode.ticket.description && (
                          <p className="mt-1 text-[11.5px] text-[#4B5563] line-clamp-2 leading-relaxed">
                            {tNode.ticket.description}
                          </p>
                        )}

                        <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-[#6B7280]">
                          <span className="truncate font-medium text-[#374151]">
                            {tNode.ticket.customerName}
                          </span>
                          <span className={`inline-flex items-center gap-1 shrink-0 ${prio.text}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${prio.dot}`} />
                            <span>{prio.label}</span>
                          </span>
                        </div>

                        {tNode.ticket.slaDueAt && !tNode.isResolved && (
                          <div
                            className={`mt-1.5 inline-flex items-center gap-1 text-[10.5px] ${
                              tNode.isOverdue ? 'text-rose-700 font-medium' : 'text-[#6B7280]'
                            }`}
                          >
                            <Calendar className="w-3 h-3 shrink-0" />
                            <span>
                              Échéance :{' '}
                              {new Date(tNode.ticket.slaDueAt).toLocaleDateString('fr-FR', {
                                day: '2-digit',
                                month: 'short',
                              })}
                            </span>
                          </div>
                        )}

                        <div className="mt-2 pt-2 border-t border-[#F0F0EE] flex items-center justify-between gap-2 text-[11px]">
                          <span
                            className={`truncate ${
                              operationalNote ? 'text-amber-700 font-medium' : 'text-[#4B5563]'
                            }`}
                          >
                            {operationalNote || tNode.assignedAgentName || 'Non attribué'}
                          </span>

                          {tNode.conversationId && tNode.linkedConversationExistsInPulse && (
                            <button
                              type="button"
                              data-pulse-node-action="true"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectConversation(tNode.conversationId!);
                                onOpenConversation?.(tNode.conversationId!);
                              }}
                              className="h-5 px-1.5 rounded bg-[#F5F4F0] hover:bg-[#0D1B3D] text-[#0D1B3D] hover:text-white inline-flex items-center gap-1 text-[10px] font-medium transition-colors cursor-pointer shrink-0"
                              title="Ouvrir la conversation liée"
                            >
                              <Link2 className="w-2.5 h-2.5" />
                              <span>Conv.</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Couche Grappes / Piles cliquables (Clustering haut-volume & En veille >24h) */}
              {clusterBubbles.map((cluster) => (
                <button
                  key={cluster.id}
                  type="button"
                  data-pulse-interactive="true"
                  data-pulse-cluster={cluster.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedClusters((prev) => ({ ...prev, [cluster.id]: true }));
                  }}
                  style={{
                    transform: `translate3d(${cluster.x}px, ${cluster.y}px, 0) translate(-50%, -50%)`,
                  }}
                  title={`Cliquer pour déplier ${cluster.totalCount} éléments (${cluster.label})`}
                  className={`absolute top-0 left-0 z-15 inline-flex items-center gap-2 px-3.5 py-2 rounded-full border backdrop-blur-md shadow-[0_6px_22px_rgba(13,27,61,0.10)] cursor-pointer transition-all hover:scale-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D] ${
                    cluster.kind === 'dormant'
                      ? 'bg-[#FAFAF8]/95 border-[#D8D6CE] text-[#4B5563] hover:border-[#0D1B3D] hover:text-[#0D1B3D]'
                      : 'bg-[#0D1B3D] border-[#0D1B3D] text-white hover:bg-[#162854]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 shrink-0 opacity-90" />
                  <span className="text-[12px] font-semibold tabular-nums whitespace-nowrap">
                    {cluster.kind === 'dormant'
                      ? `En veille (${cluster.totalCount})`
                      : `+${cluster.totalCount} ${cluster.label}`}
                  </span>
                  {cluster.kind === 'overflow' && cluster.ticketCount > 0 && cluster.convCount > 0 && (
                    <span className="text-[10.5px] opacity-75 tabular-nums whitespace-nowrap">
                      · {cluster.convCount}c / {cluster.ticketCount}t
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Fantôme glisser-déposer 1:1 (Workspace supervision uniquement) */}
          {!isAgentContext && dragState?.committed && (
            <div
              className="fixed z-50 pointer-events-none px-3 py-2 rounded-xl bg-[#0D1B3D] text-white text-[12px] font-medium shadow-xl flex items-center gap-2"
              style={{
                left: dragState.pointerX + 12,
                top: dragState.pointerY + 12,
              }}
            >
              <UserCheck className="w-3.5 h-3.5 text-white/90" />
              <span className="truncate max-w-[180px]">{dragState.customerName}</span>
            </div>
          )}

          {/* 4. Dock de caméra discret bas-gauche */}
          <div
            data-pulse-chrome="true"
            className="absolute bottom-4 left-4 z-20 flex items-center gap-1 bg-white/92 backdrop-blur-md border border-[#E5E4DF] rounded-xl p-1 shadow-[0_4px_18px_rgba(13,27,61,0.06)]"
          >
            <button
              type="button"
              onClick={() => zoomAroundPoint(zoom - 0.14)}
              title="Zoom arrière (−)"
              aria-label="Zoom arrière"
              className="w-7 h-7 rounded-lg text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] flex items-center justify-center cursor-pointer transition-colors"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-[11px] font-mono text-[#4B5563] tabular-nums min-w-[42px] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => zoomAroundPoint(zoom + 0.14)}
              title="Zoom avant (+)"
              aria-label="Zoom avant"
              className="w-7 h-7 rounded-lg text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] flex items-center justify-center cursor-pointer transition-colors"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <div className="w-px h-4 bg-[#E5E4DF] mx-0.5" />
            <button
              type="button"
              onClick={() =>
                fitAllContent(visibleNodes, fullLayout.agents, fullLayout.selfAgent, visibleTicketNodes)
              }
              title="Vue globale (0)"
              aria-label="Vue globale"
              className="h-7 px-2 rounded-lg text-[11.5px] font-medium text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F5F4F0] inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Recentrer</span>
            </button>
            {zoneCounts.priority > 0 && (
              <button
                type="button"
                onClick={() => {
                  const prioConvs = visibleNodes.filter((n) => n.zone === 'priority');
                  const prioTkts = visibleTicketNodes.filter((t) => t.zone === 'priority');
                  fitAllContent(prioConvs, [], null, prioTkts);
                }}
                title="Aller directement aux demandes prioritaires"
                aria-label="Aller aux urgences"
                className="h-7 px-2 rounded-lg text-[11.5px] font-semibold text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Flame className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Urgences</span>
              </button>
            )}
            {hasExpandedClusters && (
              <button
                type="button"
                onClick={() => setExpandedClusters({})}
                title="Regrouper les grappes dépliées"
                aria-label="Regrouper les grappes"
                className="h-7 px-2 rounded-lg text-[11.5px] font-medium text-[#0D1B3D] bg-[#EDF0F7] hover:bg-[#DFE5F2] inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Layers className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Regrouper</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                fitAllContent(
                  fullLayout.nodes,
                  fullLayout.agents,
                  fullLayout.selfAgent,
                  fullLayout.ticketNodes
                )
              }
              title="Recentrer l'espace"
              aria-label="Recentrer"
              className="w-7 h-7 rounded-lg text-[#4B5563] hover:text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center justify-center cursor-pointer transition-colors"
            >
              <LocateFixed className="w-3.5 h-3.5" />
            </button>
            <div className="w-px h-4 bg-[#E5E5E0] mx-0.5" />
            <button
              type="button"
              onClick={handleToggleAudio}
              title={audioMuted ? 'Activer le signal sonore discret' : 'Couper le signal sonore'}
              aria-label={audioMuted ? 'Activer le son' : 'Couper le son'}
              className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer transition-colors ${
                audioMuted
                  ? 'text-[#9CA3AF] hover:text-[#0D1B3D] hover:bg-[#F3F3EF]'
                  : 'text-[#0D1B3D] bg-[#EDF0F7]'
              }`}
            >
              {audioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* 5. Repère opérationnel silencieux bas-droite unifié (Conversations + Tickets) */}
          <div
            data-pulse-chrome="true"
            className="hidden sm:flex absolute bottom-4 right-4 z-20 items-center gap-3 bg-white/88 backdrop-blur-md border border-[#E5E5E0] rounded-xl px-3 py-1.5 text-[11.5px] text-[#4B5563] shadow-[0_2px_10px_rgba(13,27,61,0.04)] tabular-nums"
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[#0D1B3D]" />
              <span>
                {zoneCounts.conversations} conv.
              </span>
            </span>
            <span className="text-[#D1D1CA]">·</span>
            <span className="inline-flex items-center gap-1.5">
              <FolderKanban className="w-3 h-3 text-[#0D1B3D]" />
              <span>
                {zoneCounts.tickets} ticket{zoneCounts.tickets > 1 ? 's' : ''}
              </span>
            </span>
            {!isAgentContext && zoneCounts.unassignedTickets > 0 && (
              <>
                <span className="text-[#D1D1CA]">·</span>
                <span className="text-amber-700 font-medium">
                  {zoneCounts.unassignedTickets} ticket{zoneCounts.unassignedTickets > 1 ? 's' : ''} sans resp.
                </span>
              </>
            )}
            <span className="text-[#D1D1CA]">·</span>
            <span>
              {zoneCounts.priority} prioritaire{zoneCounts.priority > 1 ? 's' : ''}
            </span>
            {dormantCount > 0 && (
              <>
                <span className="text-[#D1D1CA]">·</span>
                <button
                  type="button"
                  onClick={() =>
                    setExpandedClusters((prev) => ({ ...prev, 'cluster-dormant': true }))
                  }
                  className="text-[#6B7280] hover:text-[#0D1B3D] underline-offset-2 hover:underline cursor-pointer"
                  title="Afficher les conversations en veille (>24h)"
                >
                  {dormantCount} en veille
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
