import { Role, PresenceState, AvailabilityState, AccountStatus } from './workspace';

export type AuditActorType = 'HUMAN' | 'SYSTEM' | 'WORKER' | 'WEBHOOK';
export type AuditCategory =
  | 'AUTH'
  | 'PRESENCE'
  | 'CONVERSATION'
  | 'TICKET'
  | 'TEAM'
  | 'SECURITY'
  | 'BILLING'
  | 'SETTINGS'
  | 'SYSTEM';
export type AuditSeverity = 'INFO' | 'WARNING' | 'CRITICAL';
export type AuditRetentionClass = 'OPERATIONAL' | 'SENSITIVE';

export interface AuditAlertAcknowledgementInfo {
  id: string;
  acknowledgedById: string | null;
  note: string | null;
  acknowledgedAt: string;
}

export interface ControlCenterEvent {
  id: string;
  seq: string | null;
  commitSeq: string | null;
  workspaceId: string;
  userId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorType: AuditActorType;
  category: AuditCategory;
  action: string;
  entityType: string;
  entityId: string;
  severity: AuditSeverity;
  retentionClass: AuditRetentionClass;
  source: string | null;
  previousValue: Record<string, any> | null;
  newValue: Record<string, any> | null;
  details: Record<string, any> | null;
  ipAddress: string | null;
  userAgent: string | null;
  acknowledged: boolean;
  acknowledgement: AuditAlertAcknowledgementInfo | null;
  createdAt: string;
}

export interface ControlCenterEventsResponse {
  events: ControlCenterEvent[];
  hasMore: boolean;
  nextCursorCommitSeq: string | null;
  snapshotLatestCommitSeq: string;
  minAvailableCommitSeq: string;
}

export interface ControlCenterTeamMember {
  id: string;
  name: string;
  role: Role;
  accountStatus: AccountStatus;
  presence: PresenceState;
  presenceInfo?: {
    state: PresenceState;
    activeSessions: number;
    lastHeartbeatAt: string | null;
    lastActivityAt: string | null;
  };
  availability: AvailabilityState;
  autoAssignmentEnabled: boolean;
  activeConversations: number;
  maxCapacity: number;
  activeTickets: number;
  lastTransitions: {
    lastPresenceEvent: { action: string; at: string } | null;
    lastSessionStartedAt: string | null;
    lastAvailabilityChangedAt: string | null;
  };
}

export interface ActiveUnassignedConversationAlert {
  type: 'UNASSIGNED_CONVERSATION';
  conversationId: string;
  customerName: string;
  category: string | null;
  priority: string;
  status: string;
  waitingSince: string;
}

export interface ActiveHelpRequestAlert {
  type: 'ACTIVE_HELP_REQUEST';
  conversationId: string;
  customerName: string;
  status: string;
  assignedAgentId: string | null;
  requestedById: string | null;
  requestedAt: string;
}

export interface ControlCenterAlertsResponse {
  activeOperationalAlerts: {
    unassignedConversationsCount: number;
    unassignedConversations: ActiveUnassignedConversationAlert[];
    pendingHelpRequestsCount: number;
    pendingHelpRequests: ActiveHelpRequestAlert[];
  };
  historicalAlertEvents: ControlCenterEvent[];
}

export interface ControlCenterRetentionPolicy {
  operationalDays: number;
  sensitiveDays: number;
}

export interface ControlCenterDelegationMember {
  membershipId: string;
  userId: string;
  role: 'ADMIN' | 'MANAGER';
  status: AccountStatus;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  delegatedPermissions: string[];
  hasViewTeamActivity: boolean;
}

export type ControlCenterStreamConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected_realtime'
  | 'connected_degraded'
  | 'resyncing'
  | 'revoked'
  | 'error';

export interface ControlCenterEventsQuery {
  limit?: number;
  cursorCommitSeq?: string;
  afterCommitSeq?: string;
  beforeCommitSeq?: string;
  actorId?: string;
  actorType?: AuditActorType;
  category?: AuditCategory | '';
  action?: string;
  severity?: AuditSeverity | '';
  entityType?: string;
  entityId?: string;
  conversationId?: string;
  ticketId?: string;
  from?: string;
  to?: string;
  q?: string;
}
