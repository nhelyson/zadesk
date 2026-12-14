import type { AgentConversationItem } from '@/types/workspace';
import type { PulseTicketItem } from './pulseSpatialLayout';

export interface PulseReadStore {
  readAt: Record<string, number>;
  unreadCounts: Record<string, number>;
}

const EMPTY_STORE: PulseReadStore = {
  readAt: {},
  unreadCounts: {},
};

export function getPulseReadStorageKey(workspaceId?: string | null, userId?: string | null): string | null {
  if (!workspaceId) return null;
  return `zadesk:pulse-read:${workspaceId}:${userId || 'anon'}`;
}

export function loadPulseReadStore(storageKey: string | null): PulseReadStore {
  if (!storageKey || typeof window === 'undefined') {
    return { readAt: {}, unreadCounts: {} };
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return { readAt: {}, unreadCounts: {} };
    const parsed = JSON.parse(raw);
    return {
      readAt: parsed?.readAt && typeof parsed.readAt === 'object' ? { ...parsed.readAt } : {},
      unreadCounts:
        parsed?.unreadCounts && typeof parsed.unreadCounts === 'object' ? { ...parsed.unreadCounts } : {},
    };
  } catch {
    return { readAt: {}, unreadCounts: {} };
  }
}

export function savePulseReadStore(storageKey: string | null, store: PulseReadStore): void {
  if (!storageKey || typeof window === 'undefined') return;
  try {
    // Keep store bounded to latest 300 entries to prevent unbounded storage growth
    const entries = Object.entries(store.readAt);
    if (entries.length > 300) {
      entries.sort((a, b) => b[1] - a[1]);
      store.readAt = Object.fromEntries(entries.slice(0, 300));
    }
    window.localStorage.setItem(storageKey, JSON.stringify(store));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function getLatestConversationMessage(conv: AgentConversationItem): {
  content?: string;
  senderType?: string;
  createdAt?: string;
  isInternalNote?: boolean;
} | null {
  const msgs = Array.isArray(conv.messages) ? conv.messages : [];
  if (msgs.length === 0) return null;
  if (msgs.length === 1) return msgs[0];

  let latest = msgs[0];
  let latestMs = latest.createdAt ? new Date(latest.createdAt).getTime() : 0;
  for (let i = 1; i < msgs.length; i++) {
    const ms = msgs[i].createdAt ? new Date(msgs[i].createdAt).getTime() : 0;
    if (ms >= latestMs) {
      latestMs = ms;
      latest = msgs[i];
    }
  }
  return latest;
}

function stripInlineMarkers(raw: string): string {
  return raw
    .replace(/\n?<!--ZALISK_ATTACHMENTS:[\s\S]*?-->\s*/g, '')
    .replace(/\n?<!--ZALISK_REPLY:[\s\S]*?-->\s*/g, '')
    .trim();
}

export function getConversationPreview(conv: AgentConversationItem): string {
  if (conv.lastMessage && conv.lastMessage.trim()) {
    const cleaned = stripInlineMarkers(conv.lastMessage);
    if (cleaned) return cleaned;
  }
  const latest = getLatestConversationMessage(conv) as any;
  if (latest?.content && latest.content.trim()) {
    const cleaned = stripInlineMarkers(latest.content);
    if (cleaned) return cleaned;
  }
  if (Array.isArray(latest?.attachments) && latest.attachments.length > 0) {
    return latest.attachments.some((a: any) => a.isImage) ? '📷 Photo' : `📎 ${latest.attachments.length} pièce(s) jointe(s)`;
  }
  return '';
}

export function getConversationLastTimestamp(conv: AgentConversationItem): number {
  const latest = getLatestConversationMessage(conv);
  const raw = conv.lastMessageAt || latest?.createdAt;
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function computeConversationUnreadCount(
  conv: AgentConversationItem,
  store: PulseReadStore = EMPTY_STORE
): number {
  if (conv.status === 'RESOLVED' || conv.status === 'CLOSED') {
    return 0;
  }

  const lastMsgTime = getConversationLastTimestamp(conv);
  const readAt = store.readAt[conv.id] || 0;
  const storedUnread = Math.max(0, Number(store.unreadCounts[conv.id] || 0));
  const backendUnread =
    typeof (conv as any).unreadCount === 'number' && Number.isFinite((conv as any).unreadCount)
      ? Math.max(0, (conv as any).unreadCount)
      : 0;

  // If the user explicitly read this conversation after or at the latest message timestamp
  if (readAt > 0 && lastMsgTime > 0 && readAt >= lastMsgTime && storedUnread === 0) {
    return 0;
  }

  if (storedUnread > 0) {
    return Math.max(storedUnread, backendUnread);
  }

  if (backendUnread > 0) {
    return backendUnread;
  }

  const latest = getLatestConversationMessage(conv);
  if (latest?.senderType === 'CUSTOMER') {
    // Only consider unread if never read or a customer message arrived after last read
    if (readAt === 0 || lastMsgTime > readAt) {
      return 1;
    }
  }

  return 0;
}

export function markConversationAsReadInStore(
  store: PulseReadStore,
  conversationId: string,
  timestampMs?: number,
  nowMs: number = Date.now()
): PulseReadStore {
  const readTs = Math.max(nowMs, timestampMs || 0, store.readAt[conversationId] || 0);
  const nextUnread = { ...store.unreadCounts };
  delete nextUnread[conversationId];
  return {
    readAt: {
      ...store.readAt,
      [conversationId]: readTs,
    },
    unreadCounts: nextUnread,
  };
}

export function markConversationAsUnreadInStore(
  store: PulseReadStore,
  conversationId: string
): PulseReadStore {
  return {
    readAt: store.readAt,
    unreadCounts: {
      ...store.unreadCounts,
      [conversationId]: Math.max(1, store.unreadCounts[conversationId] || 0),
    },
  };
}

export function incrementConversationUnreadInStore(
  store: PulseReadStore,
  conversationId: string
): PulseReadStore {
  return {
    readAt: store.readAt,
    unreadCounts: {
      ...store.unreadCounts,
      [conversationId]: (store.unreadCounts[conversationId] || 0) + 1,
    },
  };
}

export function matchesConversationFilter(
  conv: AgentConversationItem,
  unreadCount: number,
  statusFilter: string
): boolean {
  if (!statusFilter || statusFilter === 'ALL') return true;
  if (statusFilter === 'UNREAD') return unreadCount > 0;
  if (statusFilter === 'RESOLVED') return conv.status === 'RESOLVED' || conv.status === 'CLOSED';
  if (statusFilter === 'ACTIVE') {
    const rawStatus = conv.status as string;
    return rawStatus === 'ACTIVE' || rawStatus === 'ASSIGNED' || rawStatus === 'OPEN';
  }
  if (statusFilter === 'WAITING_CUSTOMER') return conv.status === 'WAITING_CUSTOMER';
  return conv.status === statusFilter;
}

export function matchesConversationSearch(conv: AgentConversationItem, searchTerm: string): boolean {
  const q = searchTerm.trim().toLowerCase();
  if (!q) return true;
  const preview = getConversationPreview(conv).toLowerCase();
  const hasTicketMatch =
    Boolean(conv.ticket?.reference && conv.ticket.reference.toLowerCase().includes(q)) ||
    (Array.isArray(conv.tickets) &&
      conv.tickets.some((t) => (t.reference || '').toLowerCase().includes(q) || (t.title || '').toLowerCase().includes(q)));
  const hasMessageMatch =
    Array.isArray(conv.messages) &&
    conv.messages.some((m) => stripInlineMarkers(m.content || '').toLowerCase().includes(q));
  return (
    conv.customerName.toLowerCase().includes(q) ||
    Boolean(conv.customerPhone && conv.customerPhone.toLowerCase().includes(q)) ||
    Boolean(conv.customerEmail && conv.customerEmail.toLowerCase().includes(q)) ||
    Boolean(conv.category && conv.category.toLowerCase().includes(q)) ||
    hasTicketMatch ||
    preview.includes(q) ||
    hasMessageMatch
  );
}

export function formatRelativeTimeFr(raw?: string | number | null, nowMs: number = Date.now()): string {
  if (!raw) return '';
  const ts = typeof raw === 'number' ? raw : new Date(raw).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return "À l'instant";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `il y a ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `il y a ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Hier';
  if (diffDays < 7) return `il y a ${diffDays} j`;
  return new Date(ts).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
}

export function formatClockTimeFr(raw?: string | number | null): string {
  if (!raw) return '';
  const ts = typeof raw === 'number' ? raw : new Date(raw).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return '';
  return new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function applyIncomingPulseEventToConversations(
  prev: AgentConversationItem[],
  event: {
    type: string;
    conversationId?: string;
    messageId?: string;
    senderType?: string;
    senderName?: string;
    contentPreview?: string;
    isInternalNote?: boolean;
    timestamp?: string;
    customerName?: string;
    category?: string;
    status?: string;
  }
): AgentConversationItem[] {
  if (!event.conversationId) return prev;
  const idx = prev.findIndex((c) => c.id === event.conversationId);

  if (event.type === 'PULSE_MESSAGE_CREATED') {
    if (idx === -1) return prev;
    const existing = prev[idx];
    const msgTimestamp = event.timestamp || new Date().toISOString();
    const isClient = event.senderType === 'CUSTOMER';
    const nextStatus =
      isClient && (existing.status === 'WAITING_CUSTOMER' || existing.status === 'RESOLVED' || existing.status === 'CLOSED')
        ? ('OPEN' as const)
        : !isClient && !event.isInternalNote && existing.status !== 'RESOLVED' && existing.status !== 'CLOSED'
        ? ('WAITING_CUSTOMER' as const)
        : existing.status;

    const previewText = event.contentPreview || existing.lastMessage || '';
    const updatedConv: AgentConversationItem = {
      ...existing,
      status: (event.status as AgentConversationItem['status']) || nextStatus,
      lastMessage: event.isInternalNote ? existing.lastMessage : previewText,
      lastMessageAt: msgTimestamp,
      messages: [
        {
          id: event.messageId || `sse-${Date.now()}`,
          senderType: (event.senderType as any) || 'CUSTOMER',
          senderName: event.senderName || existing.customerName,
          content: previewText,
          isInternalNote: Boolean(event.isInternalNote),
          createdAt: msgTimestamp,
        },
      ],
    };

    const next = [...prev];
    next[idx] = updatedConv;
    return next;
  }

  if (event.type === 'PULSE_CONVERSATION_CREATED') {
    if (idx !== -1) return prev;
    const nowIso = event.timestamp || new Date().toISOString();
    const createdConv: AgentConversationItem = {
      id: event.conversationId,
      customerName: event.customerName || 'Nouveau client',
      category: event.category || 'Général',
      status: (event.status as AgentConversationItem['status']) || 'OPEN',
      lastMessage: event.contentPreview || 'Nouvelle demande client',
      lastMessageAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      messages: [
        {
          id: `sse-init-${Date.now()}`,
          senderType: 'CUSTOMER',
          senderName: event.customerName || 'Client',
          content: event.contentPreview || 'Nouvelle demande client',
          isInternalNote: false,
          createdAt: nowIso,
        },
      ],
    };
    return [createdConv, ...prev];
  }

  if (
    event.type === 'PULSE_CONVERSATION_UPDATED' ||
    event.type === 'AI_SUPERVISION_UPDATED' ||
    event.type === 'AI_HANDOFF_PROPOSED' ||
    event.type === 'AI_HANDOFF_ACCEPTED' ||
    event.type === 'AI_HANDOFF_DECLINED' ||
    event.type === 'AI_HUMAN_TAKEOVER'
  ) {
    if (idx === -1) return prev;
    const existing = prev[idx];
    const evtAny = event as any;
    const prevSup = existing.aiSupervision || null;
    const nextSupervisionStatus =
      evtAny.supervisionStatus ||
      (event.type === 'AI_HANDOFF_PROPOSED'
        ? 'HANDOFF_PROPOSED'
        : event.type === 'AI_HANDOFF_ACCEPTED' || event.type === 'AI_HUMAN_TAKEOVER'
          ? 'HUMAN_ASSIGNED'
          : event.type === 'AI_HANDOFF_DECLINED'
            ? 'WAITING_ASSIGNMENT'
            : prevSup?.state);

    const nextAssignedAgentId =
      evtAny.assignedAgentId !== undefined ? evtAny.assignedAgentId : existing.assignedAgentId;
    const nextAiPaused =
      evtAny.aiPaused !== undefined ? Boolean(evtAny.aiPaused) : existing.aiPaused;

    const updatedConv: AgentConversationItem = {
      ...existing,
      status: (evtAny.status as AgentConversationItem['status']) || existing.status,
      assignedAgentId: nextAssignedAgentId,
      aiPaused: nextAiPaused,
      aiPausedReason:
        evtAny.aiPausedReason !== undefined ? evtAny.aiPausedReason : existing.aiPausedReason,
      aiAutoReplyCount:
        typeof evtAny.aiAutoReplyCount === 'number'
          ? evtAny.aiAutoReplyCount
          : existing.aiAutoReplyCount,
      aiSupervision: prevSup
        ? {
            ...prevSup,
            state: nextSupervisionStatus || prevSup.state,
            aiActive: nextSupervisionStatus === 'AI_ACTIVE',
            aiPaused: Boolean(nextAiPaused),
            needsHumanIntervention:
              nextSupervisionStatus === 'HANDOFF_PROPOSED' ||
              nextSupervisionStatus === 'WAITING_ASSIGNMENT',
            waitingAssignment: nextSupervisionStatus === 'WAITING_ASSIGNMENT',
            proposedAgent:
              event.type === 'AI_HANDOFF_PROPOSED' && evtAny.proposedAgentId
                ? {
                    id: evtAny.proposedAgentId,
                    name: evtAny.proposedAgentName || 'Conseiller pressenti',
                    proposalId: evtAny.proposalId || null,
                    reasonLabel: evtAny.reasonLabel || null,
                  }
                : event.type === 'AI_HANDOFF_ACCEPTED' ||
                    event.type === 'AI_HUMAN_TAKEOVER' ||
                    event.type === 'AI_HANDOFF_DECLINED'
                  ? null
                  : prevSup.proposedAgent || null,
          }
        : prevSup,
    };

    const next = [...prev];
    next[idx] = updatedConv;
    return next;
  }

  return prev;
}

export function normalizeWorkspaceTicketToPulse(raw: any): PulseTicketItem | null {
  const id = raw?.ticketId || raw?.id;
  if (!id) return null;
  const agentName =
    raw?.assignedAgentInfo
      ? [raw.assignedAgentInfo.firstName, raw.assignedAgentInfo.lastName].filter(Boolean).join(' ').trim() ||
        raw.assignedAgentInfo.email
      : typeof raw?.assignedAgent === 'string' && raw.assignedAgent !== 'Non assigné'
      ? raw.assignedAgent
      : null;

  return {
    id: String(id),
    reference: String(raw.reference || raw.id || ''),
    title: String(raw.title || raw.subject || 'Ticket sans titre'),
    description: raw.description ?? raw.aiSummary ?? '',
    category: raw.category || 'Général',
    priority: String(raw.priority || 'MEDIUM').toUpperCase(),
    status: String(raw.status || 'OPEN').toUpperCase(),
    customerName: String(raw.customerName || 'Client'),
    customerPhone: raw.customerPhone || null,
    customerEmail: raw.customerEmail || null,
    assignedAgentId: raw.assignedAgentId || raw.assignedAgentInfo?.id || null,
    assignedAgentName: agentName,
    conversationId: raw.conversationId || raw.conversation?.id || null,
    conversationStatus: raw.conversation?.status || null,
    slaDueAt: raw.slaDueAt || null,
    createdAt: raw.createdAtIso || raw.createdAt || null,
    updatedAt: raw.updatedAtIso || raw.updatedAt || null,
    resolvedAt: raw.resolvedAt || null,
    closedAt: raw.closedAt || null,
    handlingMode: raw.handlingMode || 'REMOTE',
    agencyArrivedAt: raw.agencyArrivedAt || null,
    shares: Array.isArray(raw.shares) ? raw.shares : [],
    isShared: false,
  };
}

export function normalizeAgentTicketToPulse(
  raw: any,
  opts?: { isShared?: boolean; currentUserId?: string | null }
): PulseTicketItem | null {
  const id = raw?.id || raw?.ticketId;
  if (!id) return null;
  const agentObj = raw?.assignedAgent;
  const agentName =
    agentObj && typeof agentObj === 'object'
      ? [agentObj.firstName, agentObj.lastName].filter(Boolean).join(' ').trim() || agentObj.email || null
      : typeof agentObj === 'string' && agentObj !== 'Non assigné'
      ? agentObj
      : null;

  const isAssignedToMe = Boolean(opts?.currentUserId && raw.assignedAgentId === opts.currentUserId);
  const shareAccess = raw?.shareInfo?.accessLevel;
  const myAccessLevel: 'ASSIGNED' | 'CONTRIBUTE' | 'READ_ONLY' = isAssignedToMe
    ? 'ASSIGNED'
    : shareAccess === 'READ_ONLY'
    ? 'READ_ONLY'
    : 'CONTRIBUTE';

  return {
    id: String(id),
    reference: String(raw.reference || id),
    title: String(raw.title || 'Ticket sans titre'),
    description: raw.description ?? '',
    category: raw.category || 'Général',
    priority: String(raw.priority || 'MEDIUM').toUpperCase(),
    status: String(raw.status || 'OPEN').toUpperCase(),
    customerName: String(raw.customerName || 'Client'),
    customerPhone: raw.customerPhone || null,
    customerEmail: raw.customerEmail || null,
    assignedAgentId: raw.assignedAgentId || agentObj?.id || null,
    assignedAgentName: agentName,
    conversationId: raw.conversationId || raw.conversation?.id || null,
    conversationStatus: raw.conversation?.status || null,
    slaDueAt: raw.slaDueAt || null,
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
    resolvedAt: raw.resolvedAt || null,
    closedAt: raw.closedAt || null,
    handlingMode: raw.handlingMode || 'REMOTE',
    agencyArrivedAt: raw.agencyArrivedAt || null,
    shares: Array.isArray(raw.shares) ? raw.shares : [],
    isShared: Boolean(opts?.isShared || raw?.shareInfo),
    myAccessLevel,
  };
}

export function matchesTicketFilter(ticket: PulseTicketItem, statusFilter: string): boolean {
  if (!statusFilter || statusFilter === 'ALL') return true;
  const st = String(ticket.status || 'OPEN').toUpperCase();
  if (statusFilter === 'UNREAD') return false; // Unread is conversation-specific
  if (statusFilter === 'RESOLVED') return st === 'RESOLVED' || st === 'CLOSED';
  if (statusFilter === 'ACTIVE') return st === 'OPEN' || st === 'IN_PROGRESS' || st === 'PENDING_ASSIGNMENT';
  if (statusFilter === 'WAITING_CUSTOMER') return st === 'WAITING_CUSTOMER';
  if (statusFilter === 'PENDING_ASSIGNMENT') return st === 'PENDING_ASSIGNMENT' || !ticket.assignedAgentId;
  if (statusFilter === 'IN_PROGRESS') return st === 'IN_PROGRESS';
  return st === statusFilter;
}

export function matchesTicketSearch(ticket: PulseTicketItem, searchTerm: string): boolean {
  const q = searchTerm.trim().toLowerCase();
  if (!q) return true;
  return (
    ticket.reference.toLowerCase().includes(q) ||
    ticket.title.toLowerCase().includes(q) ||
    Boolean(ticket.description && ticket.description.toLowerCase().includes(q)) ||
    ticket.customerName.toLowerCase().includes(q) ||
    Boolean(ticket.customerPhone && ticket.customerPhone.toLowerCase().includes(q)) ||
    Boolean(ticket.customerEmail && ticket.customerEmail.toLowerCase().includes(q)) ||
    Boolean(ticket.category && ticket.category.toLowerCase().includes(q)) ||
    Boolean(ticket.assignedAgentName && ticket.assignedAgentName.toLowerCase().includes(q))
  );
}

export function applyIncomingPulseEventToTickets(
  prev: PulseTicketItem[],
  event: any
): PulseTicketItem[] {
  if (!event?.ticketId) return prev;
  const idx = prev.findIndex((t) => t.id === event.ticketId);
  const nowIso = event.updatedAt || event.timestamp || new Date().toISOString();

  if (event.type === 'TICKET_CREATED') {
    if (idx !== -1) return prev;
    const created: PulseTicketItem = {
      id: String(event.ticketId),
      reference: String(event.reference || event.ticketId),
      title: String(event.title || 'Nouveau ticket'),
      description: event.description || '',
      category: event.category || 'Général',
      priority: String(event.priority || 'MEDIUM').toUpperCase(),
      status: String(event.status || 'OPEN').toUpperCase(),
      customerName: String(event.customerName || 'Client'),
      customerPhone: event.customerPhone || null,
      customerEmail: event.customerEmail || null,
      assignedAgentId: event.assignedAgentId || null,
      assignedAgentName: event.assignedAgentName || null,
      conversationId: event.conversationId || null,
      slaDueAt: event.slaDueAt || null,
      createdAt: event.createdAt || nowIso,
      updatedAt: nowIso,
      shares: [],
    };
    return [created, ...prev];
  }

    if (
      [
        'TICKET_UPDATED',
        'TICKET_STATUS_CHANGED',
        'TICKET_PRIORITY_CHANGED',
        'TICKET_ASSIGNED',
        'TICKET_REASSIGNED',
        'TICKET_SHARED',
        'TICKET_SHARE_REVOKED',
        'TICKET_AGENCY_ARRIVED',
        'TICKET_REOPENED',
        'TICKET_AUTO_CLOSED',
      ].includes(event.type)
    ) {
    if (idx === -1) return prev;
    const existing = prev[idx];
    const nextShares =
      event.type === 'TICKET_SHARED' && event.sharedAgentId
        ? [
            ...(existing.shares || []).filter((s) => s.agentId !== event.sharedAgentId),
            { agentId: event.sharedAgentId, accessLevel: event.accessLevel || 'READ_ONLY' },
          ]
        : existing.shares;

    const updated: PulseTicketItem = {
      ...existing,
      status: event.status ? String(event.status).toUpperCase() : existing.status,
      priority: event.priority ? String(event.priority).toUpperCase() : existing.priority,
      assignedAgentId:
        event.assignedAgentId !== undefined ? event.assignedAgentId : existing.assignedAgentId,
      assignedAgentName:
        event.assignedAgentName !== undefined ? event.assignedAgentName : existing.assignedAgentName,
      conversationId:
        event.conversationId !== undefined ? event.conversationId : existing.conversationId,
      slaDueAt: event.slaDueAt !== undefined ? event.slaDueAt : existing.slaDueAt,
      resolvedAt: event.resolvedAt !== undefined ? event.resolvedAt : existing.resolvedAt,
      closedAt: event.closedAt !== undefined ? event.closedAt : existing.closedAt,
      handlingMode: event.handlingMode !== undefined ? event.handlingMode : existing.handlingMode,
      agencyArrivedAt:
        event.agencyArrivedAt !== undefined ? event.agencyArrivedAt : existing.agencyArrivedAt,
      updatedAt: nowIso,
      shares: nextShares,
    };

    const next = [...prev];
    next[idx] = updated;
    return next;
  }

  return prev;
}
