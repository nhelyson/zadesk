import { AgentConversationItem } from '@/types/workspace';
import { getConversationLastTimestamp, getLatestConversationMessage } from './pulseState';

export type PulseContextMode = 'workspace' | 'agent';

export type PulseZoneId = 'priority' | 'active' | 'secondary';

export type PulseAgentReadiness = 'READY' | 'BUSY_OR_FULL' | 'AWAY' | 'OFFLINE';

export interface PulseTeamMember {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  name?: string;
  email?: string;
  role?: string;
  title?: string;
  accountStatus?: string;
  presence?: string;
  availability?: string;
  maxCapacity?: number;
  activeConversations?: number;
  autoAssignmentEnabled?: boolean;
}

export type PulseTicketStatus =
  | 'PENDING_ASSIGNMENT'
  | 'OPEN'
  | 'IN_PROGRESS'
  | 'WAITING_CUSTOMER'
  | 'RESOLVED'
  | 'CLOSED';

export type PulseTicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface PulseTicketItem {
  id: string;
  reference: string;
  title: string;
  description?: string | null;
  category?: string | null;
  priority: PulseTicketPriority | string;
  status: PulseTicketStatus | string;
  customerName: string;
  customerPhone?: string | null;
  customerEmail?: string | null;
  assignedAgentId?: string | null;
  assignedAgentName?: string | null;
  conversationId?: string | null;
  conversationStatus?: string | null;
  slaDueAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  handlingMode?: 'REMOTE' | 'IN_AGENCY' | 'HYBRID' | string | null;
  agencyArrivedAt?: string | null;
  shares?: Array<{ agentId: string; accessLevel: 'READ_ONLY' | 'CONTRIBUTE' | string }>;
  isShared?: boolean;
  myAccessLevel?: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY';
}

export interface SpatialAgentAnchor {
  id: string;
  name: string;
  shortName: string;
  initials: string;
  role: string;
  presence: string;
  availability: string;
  readiness: PulseAgentReadiness;
  readinessLabel: string;
  activeConversations: number;
  activeTickets: number;
  maxCapacity: number;
  canReceiveAuto: boolean;
  x: number;
  y: number;
}

export interface SpatialConversationNode {
  id: string;
  conversation: AgentConversationItem;
  zone: PulseZoneId;
  gravityScore: number; // 0..100 derived strictly from real business signals
  isPriority: boolean;
  isUnassigned: boolean;
  isHandoffPending: boolean;
  isAiActive: boolean;
  isProposedToMe: boolean;
  aiSupervisionState: string | null;
  proposedAgentId: string | null;
  proposedAgentName: string | null;
  isResolved: boolean;
  isWaitingCustomer: boolean;
  needsMyReply: boolean;
  isSharedWithMe: boolean;
  myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY';
  waitMinutes: number;
  unreadCount: number;
  isTyping: boolean;
  assignedAgentId: string | null;
  assignedAgentName: string | null;
  sharedAgentIds: string[];
  ticketRef: string | null;
  ticketPriority: string | null;
  initials: string;
  x: number;
  y: number;
}

export interface SpatialTicketNode {
  id: string;
  ticket: PulseTicketItem;
  zone: PulseZoneId;
  gravityScore: number; // 0..100 derived strictly from real ticket fields
  isPriority: boolean;
  isUnassigned: boolean;
  isUrgent: boolean;
  isHighPriority: boolean;
  isResolved: boolean;
  isWaitingCustomer: boolean;
  isOverdue: boolean;
  isDueSoon: boolean;
  hasClosedConversation: boolean;
  waitMinutes: number;
  assignedAgentId: string | null;
  assignedAgentName: string | null;
  sharedAgentIds: string[];
  isSharedWithMe: boolean;
  myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY';
  conversationId: string | null;
  linkedConversationExistsInPulse: boolean;
  x: number;
  y: number;
}

export interface SpatialRelationEdge {
  id: string;
  conversationId: string | null;
  ticketId?: string | null;
  agentId: string | null;
  kind:
    | 'primary'
    | 'shared'
    | 'proposed'
    | 'ticket-primary'
    | 'ticket-shared'
    | 'conversation-ticket';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  path: string;
}

export interface SpatialZoneRegion {
  id: PulseZoneId;
  label: string;
  subtitle: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  count: number;
}

export interface PulseSpatialLayout {
  mode: PulseContextMode;
  worldWidth: number;
  worldHeight: number;
  zones: SpatialZoneRegion[];
  agents: SpatialAgentAnchor[];
  selfAgent: SpatialAgentAnchor | null;
  unassignedAnchor: { x: number; y: number };
  nodes: SpatialConversationNode[];
  ticketNodes: SpatialTicketNode[];
  edges: SpatialRelationEdge[];
}

export const PULSE_WORLD_WIDTH = 1520;
export const PULSE_WORLD_HEIGHT = 940;

const WORKSPACE_ZONE_CENTERS: Record<PulseZoneId, { cx: number; cy: number; rx: number; ry: number }> = {
  priority: { cx: 360, cy: 440, rx: 280, ry: 270 },
  active: { cx: 930, cy: 410, rx: 320, ry: 265 },
  secondary: { cx: 880, cy: 790, rx: 400, ry: 120 },
};

const AGENT_ZONE_CENTERS: Record<PulseZoneId, { cx: number; cy: number; rx: number; ry: number }> = {
  priority: { cx: 370, cy: 360, rx: 280, ry: 235 },
  active: { cx: 1150, cy: 360, rx: 280, ry: 235 },
  secondary: { cx: 760, cy: 775, rx: 440, ry: 125 },
};

const AGENT_SELF_HUB = { x: 760, y: 445 };

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export function getInitials(name?: string | null): string {
  const clean = (name || 'Client').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function formatAgentFullName(agent?: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  email?: string | null;
  user?: { firstName?: string | null; lastName?: string | null; email?: string | null } | null;
} | null): string | null {
  if (!agent) return null;
  if (agent.name && agent.name.trim()) return agent.name.trim();
  const direct = [agent.firstName, agent.lastName].filter(Boolean).join(' ').trim();
  if (direct) return direct;
  if (agent.user) {
    const nested = [agent.user.firstName, agent.user.lastName].filter(Boolean).join(' ').trim();
    if (nested) return nested;
    if (agent.user.email) return agent.user.email;
  }
  return agent.email || null;
}

export function formatShortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]} ${parts[1].charAt(0)}.`;
  }
  return parts[0] || fullName;
}

export function computeAgentReadiness(member: PulseTeamMember): {
  readiness: PulseAgentReadiness;
  label: string;
  canReceiveAuto: boolean;
} {
  const presence = String(member.presence || 'OFFLINE').toUpperCase();
  const availability = String(member.availability || 'AVAILABLE').toUpperCase();
  const maxCap = Math.max(1, Number(member.maxCapacity || 10));
  const active = Math.max(0, Number(member.activeConversations || 0));

  if (presence === 'OFFLINE') {
    return { readiness: 'OFFLINE', label: 'Hors ligne', canReceiveAuto: false };
  }
  if (presence === 'AWAY') {
    return { readiness: 'AWAY', label: 'Absent', canReceiveAuto: false };
  }
  if (availability === 'DND') {
    return { readiness: 'BUSY_OR_FULL', label: 'Ne pas déranger', canReceiveAuto: false };
  }
  if (availability === 'BUSY') {
    return { readiness: 'BUSY_OR_FULL', label: 'Occupé', canReceiveAuto: false };
  }
  if (active >= maxCap) {
    return { readiness: 'BUSY_OR_FULL', label: 'Capacité atteinte', canReceiveAuto: false };
  }
  return { readiness: 'READY', label: 'Disponible', canReceiveAuto: true };
}

function extractTicketPriority(conv: AgentConversationItem): string | null {
  if (Array.isArray(conv.tickets) && conv.tickets.length > 0) {
    const order = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'];
    for (const p of order) {
      if (conv.tickets.some((t) => String(t.priority || '').toUpperCase() === p)) {
        return p;
      }
    }
  }
  return null;
}

function isLatestPublicMessageFromCustomer(conv: AgentConversationItem): boolean {
  const msgs = Array.isArray(conv.messages)
    ? conv.messages.filter((m) => !m.isInternalNote)
    : [];
  if (msgs.length === 0) return false;
  const latest = getLatestConversationMessage({ ...conv, messages: msgs });
  return String(latest?.senderType || '').toUpperCase() === 'CUSTOMER';
}

/**
 * Classifies a conversation strictly from verified business state.
 * Supports both Workspace supervision gravity and Agent personal treatment gravity.
 * Invariant: RESOLVED / CLOSED conversations NEVER enter the priority zone.
 */
export function classifyConversationGravity(
  conv: AgentConversationItem,
  unreadCount: number,
  isTyping: boolean,
  nowMs: number,
  options?: { mode?: PulseContextMode; currentUserId?: string | null }
): {
  zone: PulseZoneId;
  gravityScore: number;
  isPriority: boolean;
  isUnassigned: boolean;
  isHandoffPending: boolean;
  isResolved: boolean;
  isWaitingCustomer: boolean;
  needsMyReply: boolean;
  isSharedWithMe: boolean;
  myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY';
  waitMinutes: number;
  ticketPriority: string | null;
} {
  const mode: PulseContextMode = options?.mode || 'workspace';
  const currentUserId = options?.currentUserId || null;

  const status = String(conv.status || 'ACTIVE').toUpperCase();
  const sup = conv.aiSupervision || null;
  const isResolved = status === 'RESOLVED' || status === 'CLOSED';
  const isWaitingCustomer = status === 'WAITING_CUSTOMER' && !sup?.needsHumanIntervention;
  const isUnassigned = !conv.assignedAgentId;
  const isAiActive = Boolean(!isResolved && isUnassigned && sup?.aiActive);
  const isProposedToMe = Boolean(!isResolved && sup?.isProposedToMe);
  const isHandoffPending = Boolean(
    !isResolved &&
      isUnassigned &&
      (sup?.needsHumanIntervention || status === 'WAITING_ASSIGNMENT' || conv.aiPaused)
  );
  const ticketPriority = extractTicketPriority(conv);

  const isAssignedToMe = Boolean(currentUserId && conv.assignedAgentId === currentUserId);
  const shareEntryForMe =
    currentUserId && Array.isArray(conv.shares)
      ? conv.shares.find((s) => s.agentId === currentUserId) || null
      : null;
  const isSharedWithMe = Boolean(
    !isAssignedToMe && (conv.isShared || shareEntryForMe)
  );
  const myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY' = isAssignedToMe
    ? 'ASSIGNED'
    : conv.myAccessLevel === 'READ_ONLY' || shareEntryForMe?.accessLevel === 'READ_ONLY'
    ? 'READ_ONLY'
    : 'CONTRIBUTE';

  const lastTs = getConversationLastTimestamp(conv);
  const waitMinutes = lastTs > 0 ? Math.max(0, Math.floor((nowMs - lastTs) / 60000)) : 0;
  const latestFromCustomer = isLatestPublicMessageFromCustomer(conv);
  const needsMyReply =
    !isResolved &&
    !isWaitingCustomer &&
    myAccessLevel !== 'READ_ONLY' &&
    (unreadCount > 0 || isTyping || latestFromCustomer || Boolean(conv.aiPaused));

  if (isResolved) {
    return {
      zone: 'secondary',
      gravityScore: 5,
      isPriority: false,
      isUnassigned,
      isHandoffPending: false,
      isResolved: true,
      isWaitingCustomer: false,
      needsMyReply: false,
      isSharedWithMe,
      myAccessLevel,
      waitMinutes,
      ticketPriority,
    };
  }

  if (isWaitingCustomer) {
    return {
      zone: 'secondary',
      gravityScore: 18,
      isPriority: false,
      isUnassigned,
      isHandoffPending: false,
      isResolved: false,
      isWaitingCustomer: true,
      needsMyReply: false,
      isSharedWithMe,
      myAccessLevel,
      waitMinutes,
      ticketPriority,
    };
  }

  // --- AGENT PERSONAL TREATMENT CLASSIFICATION ---
  if (mode === 'agent') {
    let score = 25;
    if (unreadCount > 0) score += Math.min(30, 14 + unreadCount * 5);
    if (isTyping) score += 12;
    if (latestFromCustomer) score += 16;
    if (conv.aiPaused && isAssignedToMe) score += 18;
    if (ticketPriority === 'URGENT') score += 28;
    else if (ticketPriority === 'HIGH') score += 16;
    if (needsMyReply && waitMinutes >= 5) score += Math.min(14, Math.floor(waitMinutes / 4));

    const gravityScore = Math.min(100, Math.max(10, score));
    const isPriority =
      isProposedToMe ||
      needsMyReply ||
      ticketPriority === 'URGENT' ||
      ticketPriority === 'HIGH';

    // AI read-only conversations or shared conversations live cleanly in 'active' unless proposed to me!
    if (
      !isProposedToMe &&
      (isAiActive || (isSharedWithMe && !(myAccessLevel === 'CONTRIBUTE' && unreadCount > 0 && ticketPriority === 'URGENT')))
    ) {
      return {
        zone: 'active',
        gravityScore,
        isPriority: Boolean(unreadCount > 0 && myAccessLevel === 'CONTRIBUTE'),
        isUnassigned,
        isHandoffPending: false,
        isResolved: false,
        isWaitingCustomer: false,
        needsMyReply,
        isSharedWithMe,
        myAccessLevel,
        waitMinutes,
        ticketPriority,
      };
    }

    return {
      zone: isPriority ? 'priority' : 'secondary',
      gravityScore: isProposedToMe ? Math.max(gravityScore, 88) : gravityScore,
      isPriority,
      isUnassigned,
      isHandoffPending: Boolean(isProposedToMe || (conv.aiPaused && isAssignedToMe)),
      isResolved: false,
      isWaitingCustomer: false,
      needsMyReply,
      isSharedWithMe,
      myAccessLevel,
      waitMinutes,
      ticketPriority,
    };
  }

  // --- WORKSPACE SUPERVISION CLASSIFICATION ---
  let score = 25;
  if (isHandoffPending) score += 38;
  if (isUnassigned && !isAiActive) score += 26;
  if (ticketPriority === 'URGENT') score += 30;
  else if (ticketPriority === 'HIGH') score += 18;
  if (unreadCount > 0) score += Math.min(20, 8 + unreadCount * 4);
  if (isTyping) score += 6;
  if (isUnassigned && !isAiActive && waitMinutes >= 5) score += Math.min(18, Math.floor(waitMinutes / 3));

  const gravityScore = Math.min(100, Math.max(10, score));

  const isPriority =
    isHandoffPending ||
    (isUnassigned && !isAiActive) ||
    ticketPriority === 'URGENT' ||
    ticketPriority === 'HIGH' ||
    (unreadCount > 0 && waitMinutes >= 15);

  return {
    zone: isPriority ? 'priority' : 'active',
    gravityScore,
    isPriority,
    isUnassigned,
    isHandoffPending,
    isResolved: false,
    isWaitingCustomer: false,
    needsMyReply,
    isSharedWithMe,
    myAccessLevel,
    waitMinutes,
    ticketPriority,
  };
}

/**
 * Classifies a Ticket strictly from real PostgreSQL fields.
 * Invariant: RESOLVED / CLOSED tickets NEVER enter the priority zone.
 * Note: slaDueAt is treated strictly as an optional due date when explicitly set, never as a synthetic SLA engine.
 */
export function classifyTicketGravity(
  ticket: PulseTicketItem,
  nowMs: number,
  options?: {
    mode?: PulseContextMode;
    currentUserId?: string | null;
    conversationStatusById?: Map<string, string>;
  }
): {
  zone: PulseZoneId;
  gravityScore: number;
  isPriority: boolean;
  isUnassigned: boolean;
  isUrgent: boolean;
  isHighPriority: boolean;
  isResolved: boolean;
  isWaitingCustomer: boolean;
  isOverdue: boolean;
  isDueSoon: boolean;
  hasClosedConversation: boolean;
  waitMinutes: number;
  isSharedWithMe: boolean;
  myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY';
} {
  const mode: PulseContextMode = options?.mode || 'workspace';
  const currentUserId = options?.currentUserId || null;
  const status = String(ticket.status || 'OPEN').toUpperCase();
  const priority = String(ticket.priority || 'MEDIUM').toUpperCase();

  const isResolved = status === 'RESOLVED' || status === 'CLOSED';
  const isWaitingCustomer = status === 'WAITING_CUSTOMER';
  const isUnassigned = status === 'PENDING_ASSIGNMENT' || !ticket.assignedAgentId;
  const isUrgent = priority === 'URGENT';
  const isHighPriority = priority === 'HIGH';

  const isAssignedToMe = Boolean(currentUserId && ticket.assignedAgentId === currentUserId);
  const shareEntryForMe =
    currentUserId && Array.isArray(ticket.shares)
      ? ticket.shares.find((s) => s.agentId === currentUserId) || null
      : null;
  const isSharedWithMe = Boolean(!isAssignedToMe && (ticket.isShared || shareEntryForMe));
  const myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY' = isAssignedToMe
    ? 'ASSIGNED'
    : ticket.myAccessLevel === 'READ_ONLY' || shareEntryForMe?.accessLevel === 'READ_ONLY'
    ? 'READ_ONLY'
    : 'CONTRIBUTE';

  // Real due date check only when slaDueAt is genuinely present
  let isOverdue = false;
  let isDueSoon = false;
  if (!isResolved && ticket.slaDueAt) {
    const dueMs = new Date(ticket.slaDueAt).getTime();
    if (Number.isFinite(dueMs)) {
      if (nowMs > dueMs) {
        isOverdue = true;
      } else if (dueMs - nowMs <= 4 * 60 * 60 * 1000) {
        isDueSoon = true;
      }
    }
  }

  // Real check: ticket still open while linked conversation is RESOLVED / CLOSED
  const linkedConvStatus =
    (ticket.conversationId && options?.conversationStatusById?.get(ticket.conversationId)) ||
    ticket.conversationStatus ||
    null;
  const normalizedConvStatus = linkedConvStatus ? String(linkedConvStatus).toUpperCase() : null;
  const hasClosedConversation = Boolean(
    !isResolved &&
      ticket.conversationId &&
      (normalizedConvStatus === 'RESOLVED' || normalizedConvStatus === 'CLOSED')
  );

  const refTimeRaw = isUnassigned ? ticket.createdAt || ticket.updatedAt : ticket.updatedAt || ticket.createdAt;
  const refTs = refTimeRaw ? new Date(refTimeRaw).getTime() : 0;
  const waitMinutes = Number.isFinite(refTs) && refTs > 0 ? Math.max(0, Math.floor((nowMs - refTs) / 60000)) : 0;

  if (isResolved) {
    return {
      zone: 'secondary',
      gravityScore: 4,
      isPriority: false,
      isUnassigned,
      isUrgent,
      isHighPriority,
      isResolved: true,
      isWaitingCustomer: false,
      isOverdue: false,
      isDueSoon: false,
      hasClosedConversation: false,
      waitMinutes,
      isSharedWithMe,
      myAccessLevel,
    };
  }

  if (isWaitingCustomer && !isUrgent && !isOverdue) {
    return {
      zone: 'secondary',
      gravityScore: 20,
      isPriority: false,
      isUnassigned,
      isUrgent,
      isHighPriority,
      isResolved: false,
      isWaitingCustomer: true,
      isOverdue: false,
      isDueSoon,
      hasClosedConversation,
      waitMinutes,
      isSharedWithMe,
      myAccessLevel,
    };
  }

  let score = 26;
  if (isUnassigned) score += 36;
  if (isUrgent) score += 32;
  else if (isHighPriority) score += 18;
  if (isOverdue) score += 26;
  else if (isDueSoon) score += 12;
  if (hasClosedConversation) score += 14;
  if (isUnassigned && waitMinutes >= 10) score += Math.min(18, Math.floor(waitMinutes / 5));

  const gravityScore = Math.min(100, Math.max(12, score));

  if (mode === 'agent') {
    if (isSharedWithMe && !isUrgent && !isOverdue) {
      return {
        zone: 'active',
        gravityScore,
        isPriority: false,
        isUnassigned,
        isUrgent,
        isHighPriority,
        isResolved: false,
        isWaitingCustomer,
        isOverdue,
        isDueSoon,
        hasClosedConversation,
        waitMinutes,
        isSharedWithMe,
        myAccessLevel,
      };
    }

    const isPriority =
      isUrgent || isHighPriority || isOverdue || isDueSoon || hasClosedConversation || status === 'OPEN' || status === 'IN_PROGRESS';

    return {
      zone: isPriority ? 'priority' : 'secondary',
      gravityScore,
      isPriority,
      isUnassigned,
      isUrgent,
      isHighPriority,
      isResolved: false,
      isWaitingCustomer,
      isOverdue,
      isDueSoon,
      hasClosedConversation,
      waitMinutes,
      isSharedWithMe,
      myAccessLevel,
    };
  }

  // Workspace supervision
  const isPriority =
    isUnassigned || isUrgent || isHighPriority || isOverdue || isDueSoon || hasClosedConversation;

  return {
    zone: isPriority ? 'priority' : 'active',
    gravityScore,
    isPriority,
    isUnassigned,
    isUrgent,
    isHighPriority,
    isResolved: false,
    isWaitingCustomer,
    isOverdue,
    isDueSoon,
    hasClosedConversation,
    waitMinutes,
    isSharedWithMe,
    myAccessLevel,
  };
}

function buildSmoothCurve(x1: number, y1: number, x2: number, y2: number, bend: number): string {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const cx = mx + nx * bend;
  const cy = my + ny * bend;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

/**
 * Deterministic 2D spatial layout engine shared by Workspace (collective supervision)
 * and Espace Agent (personal radial treatment).
 */
export function computePulseSpatialLayout(params: {
  conversations: AgentConversationItem[];
  tickets?: PulseTicketItem[];
  teamMembers: PulseTeamMember[];
  unreadCounts: Record<string, number>;
  typingMap: Record<string, boolean>;
  mode?: PulseContextMode;
  currentUserId?: string | null;
  currentUserDisplayName?: string | null;
  myPresence?: string;
  myAvailability?: string;
  nowMs?: number;
}): PulseSpatialLayout {
  const {
    conversations,
    tickets = [],
    teamMembers,
    unreadCounts,
    typingMap,
    currentUserId = null,
    currentUserDisplayName = null,
    myPresence = 'ONLINE',
    myAvailability,
  } = params;
  const mode: PulseContextMode = params.mode || 'workspace';
  const nowMs = params.nowMs ?? Date.now();

  // Defense-in-depth: in Agent mode, strictly limit rendered nodes to conversations
  // assigned to currentUserId or explicitly shared with them (mirroring server RBAC).
  const scopedConversations =
    mode === 'agent' && currentUserId
      ? conversations.filter((conv) => {
          if (conv.assignedAgentId === currentUserId) return true;
          if (conv.isShared) return true;
          if (Array.isArray(conv.shares) && conv.shares.some((s) => s.agentId === currentUserId)) {
            return true;
          }
          if (conv.aiSupervision?.isProposedToMe || conv.aiSupervision?.aiActive) {
            return true;
          }
          return false;
        })
      : conversations;

  // Deduplicate tickets strictly by ID + defense-in-depth Agent RBAC scoping
  const uniqueTicketsMap = new Map<string, PulseTicketItem>();
  for (const t of tickets) {
    if (!t || !t.id) continue;
    uniqueTicketsMap.set(t.id, t);
  }
  const dedupedTickets = Array.from(uniqueTicketsMap.values());
  const scopedTickets =
    mode === 'agent' && currentUserId
      ? dedupedTickets.filter((t) => {
          if (t.assignedAgentId === currentUserId) return true;
          if (t.isShared) return true;
          if (Array.isArray(t.shares) && t.shares.some((s) => s.agentId === currentUserId)) {
            return true;
          }
          return false;
        })
      : dedupedTickets;

  const conversationStatusById = new Map<string, string>();
  for (const conv of scopedConversations) {
    if (conv.id && conv.status) {
      conversationStatusById.set(conv.id, String(conv.status));
    }
  }

  const liveAssignedByAgent = new Map<string, number>();
  for (const conv of scopedConversations) {
    if (conv.assignedAgentId && conv.status !== 'RESOLVED' && conv.status !== 'CLOSED') {
      liveAssignedByAgent.set(
        conv.assignedAgentId,
        (liveAssignedByAgent.get(conv.assignedAgentId) || 0) + 1
      );
    }
  }

  const liveActiveTicketsByAgent = new Map<string, number>();
  for (const t of scopedTickets) {
    const st = String(t.status || '').toUpperCase();
    if (t.assignedAgentId && st !== 'RESOLVED' && st !== 'CLOSED') {
      liveActiveTicketsByAgent.set(
        t.assignedAgentId,
        (liveActiveTicketsByAgent.get(t.assignedAgentId) || 0) + 1
      );
    }
  }

  // =========================================================================
  // MODE B — ESPACE AGENT (Personal Radial Treatment Constellation)
  // =========================================================================
  if (mode === 'agent') {
    const meFromTeam = currentUserId
      ? teamMembers.find((m) => m.id === currentUserId) || null
      : null;

    const myActiveCount =
      typeof meFromTeam?.activeConversations === 'number'
        ? meFromTeam.activeConversations
        : currentUserId
        ? liveAssignedByAgent.get(currentUserId) || 0
        : scopedConversations.filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED').length;
    const myMaxCap = Math.max(1, Number(meFromTeam?.maxCapacity || 10));
    const effectivePresence = String(myPresence || meFromTeam?.presence || 'ONLINE').toUpperCase();
    const effectiveAvailability = String(
      myAvailability || meFromTeam?.availability || 'AVAILABLE'
    ).toUpperCase();
    const myReadiness = computeAgentReadiness({
      id: currentUserId || 'me',
      presence: effectivePresence,
      availability: effectiveAvailability,
      activeConversations: myActiveCount,
      maxCapacity: myMaxCap,
    });
    const myFullName =
      formatAgentFullName(meFromTeam) || currentUserDisplayName || 'Mon poste';

    const selfAgent: SpatialAgentAnchor = {
      id: currentUserId || 'me',
      name: myFullName,
      shortName: formatShortName(myFullName),
      initials: getInitials(myFullName),
      role: 'AGENT',
      presence: effectivePresence,
      availability: effectiveAvailability,
      readiness: myReadiness.readiness,
      readinessLabel: myReadiness.label,
      activeConversations: myActiveCount,
      activeTickets: currentUserId
        ? liveActiveTicketsByAgent.get(currentUserId) || 0
        : scopedTickets.filter((t) => t.status !== 'RESOLVED' && t.status !== 'CLOSED').length,
      maxCapacity: myMaxCap,
      canReceiveAuto: myReadiness.canReceiveAuto,
      x: AGENT_SELF_HUB.x,
      y: AGENT_SELF_HUB.y,
    };

    const byZone: Record<PulseZoneId, SpatialConversationNode[]> = {
      priority: [],
      active: [],
      secondary: [],
    };

    for (const conv of scopedConversations) {
      const unreadCount = unreadCounts[conv.id] || 0;
      const isTyping = Boolean(typingMap[conv.id]);
      const metrics = classifyConversationGravity(conv, unreadCount, isTyping, nowMs, {
        mode: 'agent',
        currentUserId,
      });
      const assignedAgentName =
        conv.assignedAgentId === currentUserId
          ? selfAgent.shortName
          : formatAgentFullName(conv.assignedAgent as any);
      const ticketRef = conv.ticket?.reference || conv.tickets?.[0]?.reference || null;

      byZone[metrics.zone].push({
        id: conv.id,
        conversation: conv,
        zone: metrics.zone,
        gravityScore: metrics.gravityScore,
        isPriority: metrics.isPriority,
        isUnassigned: metrics.isUnassigned,
        isHandoffPending: metrics.isHandoffPending,
        isAiActive: Boolean(conv.aiSupervision?.aiActive),
        isProposedToMe: Boolean(conv.aiSupervision?.isProposedToMe),
        aiSupervisionState: conv.aiSupervision?.state || null,
        proposedAgentId: conv.aiSupervision?.proposedAgent?.id || null,
        proposedAgentName: conv.aiSupervision?.proposedAgent?.name || null,
        isResolved: metrics.isResolved,
        isWaitingCustomer: metrics.isWaitingCustomer,
        needsMyReply: metrics.needsMyReply,
        isSharedWithMe: metrics.isSharedWithMe,
        myAccessLevel: metrics.myAccessLevel,
        waitMinutes: metrics.waitMinutes,
        unreadCount,
        isTyping,
        assignedAgentId: conv.assignedAgentId || null,
        assignedAgentName,
        sharedAgentIds: [],
        ticketRef,
        ticketPriority: metrics.ticketPriority,
        initials: getInitials(conv.customerName),
        x: AGENT_ZONE_CENTERS[metrics.zone].cx,
        y: AGENT_ZONE_CENTERS[metrics.zone].cy,
      });
    }

    byZone.priority.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
    byZone.active.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
    byZone.secondary.sort(
      (a, b) =>
        Number(a.isResolved) - Number(b.isResolved) ||
        getConversationLastTimestamp(b.conversation) - getConversationLastTimestamp(a.conversation) ||
        a.id.localeCompare(b.id)
    );

    // 1. Place "À répondre" nodes on an organic arc left of the Personal Hub (closer = higher urgency)
    byZone.priority.forEach((node, idx) => {
      const { cx, cy } = AGENT_ZONE_CENTERS.priority;
      if (idx === 0) {
        node.x = cx + 70;
        node.y = cy + 25;
      } else {
        const angle = idx * 2.39996 + stableHash(node.id) * 0.45;
        const pull = 1 - Math.min(0.35, (node.gravityScore - 35) / 170);
        const r = (92 + Math.sqrt(idx) * 74) * pull;
        node.x = cx + Math.cos(angle) * r * 1.05;
        node.y = cy + Math.sin(angle) * r * 0.85;
      }
    });

    // 2. Place "Partagées avec moi" nodes on an organic arc right of the Personal Hub
    byZone.active.forEach((node, idx) => {
      const { cx, cy } = AGENT_ZONE_CENTERS.active;
      if (idx === 0) {
        node.x = cx - 50;
        node.y = cy + 15;
      } else {
        const angle = idx * 2.39996 + stableHash(node.id) * 0.5;
        const r = 90 + Math.sqrt(idx) * 74;
        node.x = cx + Math.cos(angle) * r * 1.02;
        node.y = cy + Math.sin(angle) * r * 0.82;
      }
    });

    // 3. Place "En attente & Suivi" calmly below the Personal Hub
    byZone.secondary.forEach((node, idx) => {
      const { cx, cy } = AGENT_ZONE_CENTERS.secondary;
      const cols = Math.max(1, Math.min(4, byZone.secondary.length));
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const spanX = (cols - 1) * 245;
      const jitterY = (stableHash(node.id) - 0.5) * 24;
      node.x = cx - spanX / 2 + col * 245;
      node.y = cy - 18 + row * 94 + jitterY;
    });

    const allNodes = [...byZone.priority, ...byZone.active, ...byZone.secondary];
    const convNodeById = new Map(allNodes.map((n) => [n.id, n]));

    // Build Agent Ticket Nodes
    const ticketsByZone: Record<PulseZoneId, SpatialTicketNode[]> = {
      priority: [],
      active: [],
      secondary: [],
    };
    for (const t of scopedTickets) {
      const metrics = classifyTicketGravity(t, nowMs, {
        mode: 'agent',
        currentUserId,
        conversationStatusById,
      });
      const assignedAgentName =
        t.assignedAgentId === currentUserId
          ? selfAgent.shortName
          : t.assignedAgentName || null;
      const sharedAgentIds = Array.isArray(t.shares)
        ? t.shares.map((s) => s.agentId).filter((id): id is string => Boolean(id))
        : [];
      const linkedConv = t.conversationId ? convNodeById.get(t.conversationId) || null : null;

      ticketsByZone[metrics.zone].push({
        id: t.id,
        ticket: t,
        zone: metrics.zone,
        gravityScore: metrics.gravityScore,
        isPriority: metrics.isPriority,
        isUnassigned: metrics.isUnassigned,
        isUrgent: metrics.isUrgent,
        isHighPriority: metrics.isHighPriority,
        isResolved: metrics.isResolved,
        isWaitingCustomer: metrics.isWaitingCustomer,
        isOverdue: metrics.isOverdue,
        isDueSoon: metrics.isDueSoon,
        hasClosedConversation: metrics.hasClosedConversation,
        waitMinutes: metrics.waitMinutes,
        assignedAgentId: t.assignedAgentId || null,
        assignedAgentName,
        sharedAgentIds,
        isSharedWithMe: metrics.isSharedWithMe,
        myAccessLevel: metrics.myAccessLevel,
        conversationId: t.conversationId || null,
        linkedConversationExistsInPulse: Boolean(linkedConv),
        x: AGENT_ZONE_CENTERS[metrics.zone].cx,
        y: AGENT_ZONE_CENTERS[metrics.zone].cy,
      });
    }

    ticketsByZone.priority.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
    ticketsByZone.active.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
    ticketsByZone.secondary.sort(
      (a, b) => Number(a.isResolved) - Number(b.isResolved) || b.gravityScore - a.gravityScore || a.id.localeCompare(b.id)
    );

    const seedAgentTicket = (tNode: SpatialTicketNode, idx: number, zoneOffset: number) => {
      const linkedConv = tNode.conversationId ? convNodeById.get(tNode.conversationId) : null;
      if (linkedConv && linkedConv.zone === tNode.zone) {
        const angle = (stableHash(tNode.id) - 0.5) * 1.4;
        tNode.x = linkedConv.x + Math.cos(angle) * 195;
        tNode.y = linkedConv.y + 84 + Math.sin(angle) * 40;
        return;
      }
      const { cx, cy } = AGENT_ZONE_CENTERS[tNode.zone];
      if (tNode.zone === 'secondary') {
        const totalIdx = byZone.secondary.length + idx;
        const cols = Math.max(1, Math.min(4, byZone.secondary.length + ticketsByZone.secondary.length));
        const col = totalIdx % cols;
        const row = Math.floor(totalIdx / cols);
        const spanX = (cols - 1) * 245;
        tNode.x = cx - spanX / 2 + col * 245;
        tNode.y = cy - 18 + row * 94;
      } else {
        const effIdx = zoneOffset + idx + 1;
        const angle = effIdx * 2.39996 + stableHash(tNode.id) * 0.55;
        const r = 98 + Math.sqrt(effIdx) * 76;
        tNode.x = cx + Math.cos(angle) * r * 1.02;
        tNode.y = cy + Math.sin(angle) * r * 0.82;
      }
    };

    ticketsByZone.priority.forEach((n, idx) => seedAgentTicket(n, idx, byZone.priority.length));
    ticketsByZone.active.forEach((n, idx) => seedAgentTicket(n, idx, byZone.active.length));
    ticketsByZone.secondary.forEach((n, idx) => seedAgentTicket(n, idx, byZone.secondary.length));

    const allTicketNodes = [
      ...ticketsByZone.priority,
      ...ticketsByZone.active,
      ...ticketsByZone.secondary,
    ];
    const unifiedBodies: Array<{ id: string; zone: PulseZoneId; x: number; y: number }> = [
      ...allNodes,
      ...allTicketNodes,
    ];

    // Unified anti-overlap relaxation across Conversations + Tickets around Personal Hub
    const minDistX = 234;
    const minDistY = 102;
    for (let iter = 0; iter < 16; iter++) {
      for (let i = 0; i < unifiedBodies.length; i++) {
        const n = unifiedBodies[i];
        const hdx = n.x - AGENT_SELF_HUB.x;
        const hdy = n.y - AGENT_SELF_HUB.y;
        const hubClearX = 250;
        const hubClearY = 124;
        const hOverlapX = hubClearX - Math.abs(hdx);
        const hOverlapY = hubClearY - Math.abs(hdy);
        if (hOverlapX > 0 && hOverlapY > 0) {
          if (hOverlapX < hOverlapY) {
            const sign = hdx === 0 ? (n.zone === 'active' ? 1 : -1) : Math.sign(hdx);
            n.x += sign * hOverlapX * 0.85;
          } else {
            const sign = hdy === 0 ? (n.zone === 'secondary' ? 1 : -1) : Math.sign(hdy);
            n.y += sign * hOverlapY * 0.85;
          }
        }

        for (let j = i + 1; j < unifiedBodies.length; j++) {
          const a = unifiedBodies[i];
          const b = unifiedBodies[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const overlapX = minDistX - Math.abs(dx);
          const overlapY = minDistY - Math.abs(dy);
          if (overlapX > 0 && overlapY > 0) {
            if (overlapX < overlapY) {
              const sign = dx === 0 ? (a.id < b.id ? 1 : -1) : Math.sign(dx);
              const push = overlapX * 0.52;
              a.x -= sign * push;
              b.x += sign * push;
            } else {
              const sign = dy === 0 ? (a.id < b.id ? 1 : -1) : Math.sign(dy);
              const push = overlapY * 0.52;
              a.y -= sign * push;
              b.y += sign * push;
            }
          }
        }
      }

      for (const node of unifiedBodies) {
        node.x = Math.max(145, Math.min(1375, node.x));
        node.y =
          node.zone === 'secondary'
            ? Math.max(660, Math.min(885, node.y))
            : Math.max(135, Math.min(610, node.y));
      }
    }

    // Connect agent's own active & shared conversations + tickets to Personal Hub & Conversation↔Ticket links
    const edges: SpatialRelationEdge[] = allNodes
      .filter((n) => !n.isResolved)
      .map((node) => {
        const isShared = node.isSharedWithMe;
        const bend = (stableHash(node.id) - 0.5) * 32;
        return {
          id: `${isShared ? 'shared' : 'primary'}-${node.id}-${selfAgent.id}`,
          conversationId: node.id,
          ticketId: null,
          agentId: selfAgent.id,
          kind: isShared ? 'shared' : 'primary',
          x1: node.x,
          y1: node.y,
          x2: selfAgent.x,
          y2: selfAgent.y,
          path: buildSmoothCurve(node.x, node.y, selfAgent.x, selfAgent.y, bend),
        };
      });

    for (const tNode of allTicketNodes) {
      if (!tNode.isResolved) {
        const isShared = tNode.isSharedWithMe;
        const bend = (stableHash(`t-${tNode.id}`) - 0.5) * 28;
        edges.push({
          id: `${isShared ? 'ticket-shared' : 'ticket-primary'}-${tNode.id}-${selfAgent.id}`,
          conversationId: null,
          ticketId: tNode.id,
          agentId: selfAgent.id,
          kind: isShared ? 'ticket-shared' : 'ticket-primary',
          x1: tNode.x,
          y1: tNode.y,
          x2: selfAgent.x,
          y2: selfAgent.y,
          path: buildSmoothCurve(tNode.x, tNode.y, selfAgent.x, selfAgent.y, bend),
        });
      }
      if (tNode.conversationId) {
        const linkedConv = convNodeById.get(tNode.conversationId);
        if (linkedConv) {
          edges.push({
            id: `conv-ticket-${linkedConv.id}-${tNode.id}`,
            conversationId: linkedConv.id,
            ticketId: tNode.id,
            agentId: null,
            kind: 'conversation-ticket',
            x1: linkedConv.x,
            y1: linkedConv.y,
            x2: tNode.x,
            y2: tNode.y,
            path: buildSmoothCurve(linkedConv.x, linkedConv.y, tNode.x, tNode.y, 22),
          });
        }
      }
    }

    const zones: SpatialZoneRegion[] = [
      {
        id: 'priority',
        label: 'À traiter',
        subtitle: 'Réponses attendues & tickets ouverts',
        ...AGENT_ZONE_CENTERS.priority,
        count: byZone.priority.length + ticketsByZone.priority.length,
      },
      {
        id: 'active',
        label: 'Partagés avec moi',
        subtitle: 'Conversations & tickets partagés',
        ...AGENT_ZONE_CENTERS.active,
        count: byZone.active.length + ticketsByZone.active.length,
      },
      {
        id: 'secondary',
        label: 'En attente & suivi',
        subtitle: 'Attente client et dossiers résolus',
        ...AGENT_ZONE_CENTERS.secondary,
        count: byZone.secondary.length + ticketsByZone.secondary.length,
      },
    ];

    return {
      mode: 'agent',
      worldWidth: PULSE_WORLD_WIDTH,
      worldHeight: PULSE_WORLD_HEIGHT,
      zones,
      agents: [], // Never expose colleagues' workload anchors in Agent Space
      selfAgent,
      unassignedAnchor: { x: 165, y: 170 },
      nodes: allNodes,
      ticketNodes: allTicketNodes,
      edges,
    };
  }

  // =========================================================================
  // MODE A — WORKSPACE (Collective Supervision Constellation)
  // =========================================================================
  const activeMembers = teamMembers
    .filter((m) => m.accountStatus !== 'SUSPENDED' && m.accountStatus !== 'ARCHIVED')
    .sort((a, b) => {
      const ra = computeAgentReadiness(a);
      const rb = computeAgentReadiness(b);
      const rank = { READY: 0, BUSY_OR_FULL: 1, AWAY: 2, OFFLINE: 3 };
      if (rank[ra.readiness] !== rank[rb.readiness]) {
        return rank[ra.readiness] - rank[rb.readiness];
      }
      return (formatAgentFullName(a) || '').localeCompare(formatAgentFullName(b) || '');
    });

  const agents: SpatialAgentAnchor[] = activeMembers.map((m, idx) => {
    const count = activeMembers.length;
    const activeCount =
      typeof m.activeConversations === 'number'
        ? m.activeConversations
        : liveAssignedByAgent.get(m.id) || 0;
    const maxCapacity = Math.max(1, Number(m.maxCapacity || 10));
    const { readiness, label, canReceiveAuto } = computeAgentReadiness({
      ...m,
      activeConversations: activeCount,
      maxCapacity,
    });
    const fullName = formatAgentFullName(m) || 'Conseiller';

    const t = count <= 1 ? 0.5 : idx / (count - 1);
    const yStart = 185;
    const yEnd = Math.min(720, 185 + Math.max(240, (count - 1) * 96));
    const y = count <= 1 ? 390 : yStart + t * (yEnd - yStart);
    const arcOffset = Math.sin(t * Math.PI) * 34;
    const x = 1345 + arcOffset;

    return {
      id: m.id,
      name: fullName,
      shortName: formatShortName(fullName),
      initials: getInitials(fullName),
      role: m.role || 'AGENT',
      presence: String(m.presence || 'OFFLINE').toUpperCase(),
      availability: String(m.availability || 'AVAILABLE').toUpperCase(),
      readiness,
      readinessLabel: label,
      activeConversations: activeCount,
      activeTickets: liveActiveTicketsByAgent.get(m.id) || 0,
      maxCapacity,
      canReceiveAuto,
      x,
      y,
    };
  });

  const agentAnchorMap = new Map(agents.map((a) => [a.id, a]));
  const unassignedAnchor = { x: 165, y: 170 };

  const byZone: Record<PulseZoneId, SpatialConversationNode[]> = {
    priority: [],
    active: [],
    secondary: [],
  };

  for (const conv of scopedConversations) {
    const unreadCount = unreadCounts[conv.id] || 0;
    const isTyping = Boolean(typingMap[conv.id]);
    const metrics = classifyConversationGravity(conv, unreadCount, isTyping, nowMs, {
      mode: 'workspace',
      currentUserId,
    });
    const assignedAgentName =
      (conv.assignedAgentId ? agentAnchorMap.get(conv.assignedAgentId)?.name : null) ||
      formatAgentFullName(conv.assignedAgent as any);
    const sharedAgentIds = Array.isArray(conv.shares)
      ? conv.shares.map((s) => s.agentId).filter((id): id is string => Boolean(id))
      : [];
    const ticketRef = conv.ticket?.reference || conv.tickets?.[0]?.reference || null;

    byZone[metrics.zone].push({
      id: conv.id,
      conversation: conv,
      zone: metrics.zone,
      gravityScore: metrics.gravityScore,
      isPriority: metrics.isPriority,
      isUnassigned: metrics.isUnassigned,
      isHandoffPending: metrics.isHandoffPending,
      isAiActive: Boolean(conv.aiSupervision?.aiActive),
      isProposedToMe: Boolean(conv.aiSupervision?.isProposedToMe),
      aiSupervisionState: conv.aiSupervision?.state || null,
      proposedAgentId: conv.aiSupervision?.proposedAgent?.id || null,
      proposedAgentName: conv.aiSupervision?.proposedAgent?.name || null,
      isResolved: metrics.isResolved,
      isWaitingCustomer: metrics.isWaitingCustomer,
      needsMyReply: metrics.needsMyReply,
      isSharedWithMe: metrics.isSharedWithMe,
      myAccessLevel: metrics.myAccessLevel,
      waitMinutes: metrics.waitMinutes,
      unreadCount,
      isTyping,
      assignedAgentId: conv.assignedAgentId || null,
      assignedAgentName,
      sharedAgentIds,
      ticketRef,
      ticketPriority: metrics.ticketPriority,
      initials: getInitials(conv.customerName),
      x: WORKSPACE_ZONE_CENTERS[metrics.zone].cx,
      y: WORKSPACE_ZONE_CENTERS[metrics.zone].cy,
    });
  }

  byZone.priority.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
  byZone.active.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
  byZone.secondary.sort(
    (a, b) =>
      Number(a.isResolved) - Number(b.isResolved) ||
      getConversationLastTimestamp(b.conversation) - getConversationLastTimestamp(a.conversation) ||
      a.id.localeCompare(b.id)
  );

  byZone.priority.forEach((node, idx) => {
    const { cx, cy } = WORKSPACE_ZONE_CENTERS.priority;
    if (idx === 0) {
      node.x = cx;
      node.y = cy - 10;
    } else {
      const goldenAngle = idx * 2.39996 + stableHash(node.id) * 0.45;
      const gravityPull = 1 - Math.min(0.42, (node.gravityScore - 35) / 160);
      const radius = (95 + Math.sqrt(idx) * 78) * gravityPull;
      node.x = cx + Math.cos(goldenAngle) * radius * 1.05;
      node.y = cy + Math.sin(goldenAngle) * radius * 0.88;
    }
  });

  byZone.active.forEach((node, idx) => {
    const { cx, cy } = WORKSPACE_ZONE_CENTERS.active;
    const anchor = node.assignedAgentId ? agentAnchorMap.get(node.assignedAgentId) : null;
    const angle = idx * 2.39996 + stableHash(node.id) * 0.6;

    if (anchor) {
      node.x = anchor.x - 270 - (idx % 3) * 95;
      node.y = anchor.y + Math.sin(angle) * 85;
    } else {
      const radius = 60 + Math.sqrt(idx) * 84;
      node.x = cx + Math.cos(angle) * radius * 1.05;
      node.y = cy + Math.sin(angle) * radius * 0.85;
    }
  });

  byZone.secondary.forEach((node, idx) => {
    const { cx, cy } = WORKSPACE_ZONE_CENTERS.secondary;
    const cols = Math.max(1, Math.min(4, byZone.secondary.length));
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const spanX = (cols - 1) * 235;
    const jitterY = (stableHash(node.id) - 0.5) * 26;
    node.x = cx - spanX / 2 + col * 235;
    node.y = cy - 20 + row * 94 + jitterY;
  });

  const allNodes = [...byZone.priority, ...byZone.active, ...byZone.secondary];
  const convNodeById = new Map(allNodes.map((n) => [n.id, n]));

  // Build Workspace Ticket Nodes
  const ticketsByZone: Record<PulseZoneId, SpatialTicketNode[]> = {
    priority: [],
    active: [],
    secondary: [],
  };

  for (const t of scopedTickets) {
    const metrics = classifyTicketGravity(t, nowMs, {
      mode: 'workspace',
      currentUserId,
      conversationStatusById,
    });
    const assignedAgentName =
      (t.assignedAgentId ? agentAnchorMap.get(t.assignedAgentId)?.name : null) ||
      t.assignedAgentName ||
      null;
    const sharedAgentIds = Array.isArray(t.shares)
      ? t.shares.map((s) => s.agentId).filter((id): id is string => Boolean(id))
      : [];
    const linkedConv = t.conversationId ? convNodeById.get(t.conversationId) || null : null;

    ticketsByZone[metrics.zone].push({
      id: t.id,
      ticket: t,
      zone: metrics.zone,
      gravityScore: metrics.gravityScore,
      isPriority: metrics.isPriority,
      isUnassigned: metrics.isUnassigned,
      isUrgent: metrics.isUrgent,
      isHighPriority: metrics.isHighPriority,
      isResolved: metrics.isResolved,
      isWaitingCustomer: metrics.isWaitingCustomer,
      isOverdue: metrics.isOverdue,
      isDueSoon: metrics.isDueSoon,
      hasClosedConversation: metrics.hasClosedConversation,
      waitMinutes: metrics.waitMinutes,
      assignedAgentId: t.assignedAgentId || null,
      assignedAgentName,
      sharedAgentIds,
      isSharedWithMe: metrics.isSharedWithMe,
      myAccessLevel: metrics.myAccessLevel,
      conversationId: t.conversationId || null,
      linkedConversationExistsInPulse: Boolean(linkedConv),
      x: WORKSPACE_ZONE_CENTERS[metrics.zone].cx,
      y: WORKSPACE_ZONE_CENTERS[metrics.zone].cy,
    });
  }

  ticketsByZone.priority.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
  ticketsByZone.active.sort((a, b) => b.gravityScore - a.gravityScore || a.id.localeCompare(b.id));
  ticketsByZone.secondary.sort(
    (a, b) => Number(a.isResolved) - Number(b.isResolved) || b.gravityScore - a.gravityScore || a.id.localeCompare(b.id)
  );

  // Seed Workspace Ticket positions (cluster smoothly near linked conversation when in same zone, or near assigned agent)
  ticketsByZone.priority.forEach((tNode, idx) => {
    const linkedConv = tNode.conversationId ? convNodeById.get(tNode.conversationId) : null;
    if (linkedConv && linkedConv.zone === 'priority') {
      const offsetAngle = (stableHash(tNode.id) - 0.5) * 1.2;
      tNode.x = linkedConv.x + Math.cos(offsetAngle) * 185;
      tNode.y = linkedConv.y + 82 + Math.sin(offsetAngle) * 35;
      return;
    }
    const { cx, cy } = WORKSPACE_ZONE_CENTERS.priority;
    const effIdx = byZone.priority.length + idx + 1;
    const goldenAngle = effIdx * 2.39996 + stableHash(tNode.id) * 0.45;
    const gravityPull = 1 - Math.min(0.42, (tNode.gravityScore - 35) / 160);
    const radius = (96 + Math.sqrt(effIdx) * 78) * gravityPull;
    tNode.x = cx + Math.cos(goldenAngle) * radius * 1.05;
    tNode.y = cy + Math.sin(goldenAngle) * radius * 0.88;
  });

  ticketsByZone.active.forEach((tNode, idx) => {
    const linkedConv = tNode.conversationId ? convNodeById.get(tNode.conversationId) : null;
    if (linkedConv && linkedConv.zone === 'active') {
      tNode.x = linkedConv.x - 40 + (stableHash(tNode.id) - 0.5) * 80;
      tNode.y = linkedConv.y + 88;
      return;
    }
    const { cx, cy } = WORKSPACE_ZONE_CENTERS.active;
    const anchor = tNode.assignedAgentId ? agentAnchorMap.get(tNode.assignedAgentId) : null;
    const effIdx = byZone.active.length + idx;
    const angle = effIdx * 2.39996 + stableHash(tNode.id) * 0.6;
    if (anchor) {
      tNode.x = anchor.x - 270 - (effIdx % 3) * 95;
      tNode.y = anchor.y + Math.sin(angle) * 88;
    } else {
      const radius = 64 + Math.sqrt(effIdx + 1) * 84;
      tNode.x = cx + Math.cos(angle) * radius * 1.05;
      tNode.y = cy + Math.sin(angle) * radius * 0.85;
    }
  });

  ticketsByZone.secondary.forEach((tNode, idx) => {
    const { cx, cy } = WORKSPACE_ZONE_CENTERS.secondary;
    const totalIdx = byZone.secondary.length + idx;
    const cols = Math.max(1, Math.min(4, byZone.secondary.length + ticketsByZone.secondary.length));
    const col = totalIdx % cols;
    const row = Math.floor(totalIdx / cols);
    const spanX = (cols - 1) * 235;
    const jitterY = (stableHash(tNode.id) - 0.5) * 24;
    tNode.x = cx - spanX / 2 + col * 235;
    tNode.y = cy - 20 + row * 94 + jitterY;
  });

  const allTicketNodes = [
    ...ticketsByZone.priority,
    ...ticketsByZone.active,
    ...ticketsByZone.secondary,
  ];
  const unifiedBodies: Array<{ id: string; zone: PulseZoneId; x: number; y: number }> = [
    ...allNodes,
    ...allTicketNodes,
  ];

  const minDistX = 228;
  const minDistY = 98;
  for (let iter = 0; iter < 16; iter++) {
    for (let i = 0; i < unifiedBodies.length; i++) {
      for (let j = i + 1; j < unifiedBodies.length; j++) {
        const a = unifiedBodies[i];
        const b = unifiedBodies[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = minDistX - Math.abs(dx);
        const overlapY = minDistY - Math.abs(dy);

        if (overlapX > 0 && overlapY > 0) {
          if (overlapX < overlapY) {
            const sign = dx === 0 ? (a.id < b.id ? 1 : -1) : Math.sign(dx);
            const push = overlapX * 0.52;
            a.x -= sign * push;
            b.x += sign * push;
          } else {
            const sign = dy === 0 ? (a.id < b.id ? 1 : -1) : Math.sign(dy);
            const push = overlapY * 0.52;
            a.y -= sign * push;
            b.y += sign * push;
          }
        }
      }
    }

    for (const node of unifiedBodies) {
      const minX = 145;
      const maxX = agents.length > 0 ? 1155 : 1360;
      const minY = node.zone === 'secondary' ? 685 : 135;
      const maxY = node.zone === 'secondary' ? 885 : 640;
      node.x = Math.max(minX, Math.min(maxX, node.x));
      node.y = Math.max(minY, Math.min(maxY, node.y));
    }
  }

  const edges: SpatialRelationEdge[] = [];
  for (const node of allNodes) {
    if (node.assignedAgentId) {
      const target = agentAnchorMap.get(node.assignedAgentId);
      if (target) {
        const bend = (stableHash(node.id) - 0.5) * 34;
        edges.push({
          id: `primary-${node.id}-${target.id}`,
          conversationId: node.id,
          ticketId: null,
          agentId: target.id,
          kind: 'primary',
          x1: node.x,
          y1: node.y,
          x2: target.x,
          y2: target.y,
          path: buildSmoothCurve(node.x, node.y, target.x, target.y, bend),
        });
      }
    } else if (node.proposedAgentId) {
      const target = agentAnchorMap.get(node.proposedAgentId);
      if (target) {
        edges.push({
          id: `proposed-${node.id}-${target.id}`,
          conversationId: node.id,
          ticketId: null,
          agentId: target.id,
          kind: 'proposed',
          x1: node.x,
          y1: node.y,
          x2: target.x,
          y2: target.y,
          path: buildSmoothCurve(node.x, node.y, target.x, target.y, -24),
        });
      }
    }

    for (const sharedId of node.sharedAgentIds) {
      if (sharedId === node.assignedAgentId) continue;
      const target = agentAnchorMap.get(sharedId);
      if (target) {
        edges.push({
          id: `shared-${node.id}-${target.id}`,
          conversationId: node.id,
          ticketId: null,
          agentId: target.id,
          kind: 'shared',
          x1: node.x,
          y1: node.y,
          x2: target.x,
          y2: target.y,
          path: buildSmoothCurve(node.x, node.y, target.x, target.y, 26),
        });
      }
    }
  }

  // Ticket → Agent & Conversation ↔ Ticket edges
  for (const tNode of allTicketNodes) {
    if (tNode.assignedAgentId && !tNode.isResolved) {
      const target = agentAnchorMap.get(tNode.assignedAgentId);
      if (target) {
        const bend = (stableHash(`t-${tNode.id}`) - 0.5) * 30;
        edges.push({
          id: `ticket-primary-${tNode.id}-${target.id}`,
          conversationId: null,
          ticketId: tNode.id,
          agentId: target.id,
          kind: 'ticket-primary',
          x1: tNode.x,
          y1: tNode.y,
          x2: target.x,
          y2: target.y,
          path: buildSmoothCurve(tNode.x, tNode.y, target.x, target.y, bend),
        });
      }
    }

    for (const sharedId of tNode.sharedAgentIds) {
      if (sharedId === tNode.assignedAgentId) continue;
      const target = agentAnchorMap.get(sharedId);
      if (target) {
        edges.push({
          id: `ticket-shared-${tNode.id}-${target.id}`,
          conversationId: null,
          ticketId: tNode.id,
          agentId: target.id,
          kind: 'ticket-shared',
          x1: tNode.x,
          y1: tNode.y,
          x2: target.x,
          y2: target.y,
          path: buildSmoothCurve(tNode.x, tNode.y, target.x, target.y, 24),
        });
      }
    }

    if (tNode.conversationId) {
      const linkedConv = convNodeById.get(tNode.conversationId);
      if (linkedConv) {
        edges.push({
          id: `conv-ticket-${linkedConv.id}-${tNode.id}`,
          conversationId: linkedConv.id,
          ticketId: tNode.id,
          agentId: null,
          kind: 'conversation-ticket',
          x1: linkedConv.x,
          y1: linkedConv.y,
          x2: tNode.x,
          y2: tNode.y,
          path: buildSmoothCurve(linkedConv.x, linkedConv.y, tNode.x, tNode.y, 22),
        });
      }
    }
  }

  const zones: SpatialZoneRegion[] = [
    {
      id: 'priority',
      label: 'Zone prioritaire',
      subtitle: 'En attente de prise en charge & urgences',
      ...WORKSPACE_ZONE_CENTERS.priority,
      count: byZone.priority.length + ticketsByZone.priority.length,
    },
    {
      id: 'active',
      label: 'Zone active',
      subtitle: 'Conversations & tickets en traitement',
      ...WORKSPACE_ZONE_CENTERS.active,
      count: byZone.active.length + ticketsByZone.active.length,
    },
    {
      id: 'secondary',
      label: 'Zone secondaire',
      subtitle: 'En attente client & clôturés',
      ...WORKSPACE_ZONE_CENTERS.secondary,
      count: byZone.secondary.length + ticketsByZone.secondary.length,
    },
  ];

  return {
    mode: 'workspace',
    worldWidth: PULSE_WORLD_WIDTH,
    worldHeight: PULSE_WORLD_HEIGHT,
    zones,
    agents,
    selfAgent: null,
    unassignedAnchor,
    nodes: allNodes,
    ticketNodes: allTicketNodes,
    edges,
  };
}
