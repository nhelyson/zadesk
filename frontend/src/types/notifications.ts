export interface WorkspaceNotificationItem {
  id: string;
  workspaceId: string;
  userId: string;
  type: string;
  category: 'CONVERSATION' | 'PULSE' | 'TICKET' | 'CONTROL_CENTER' | 'TEAM' | 'SYSTEM' | string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | string;
  title: string;
  body: string | null;
  actorUserId: string | null;
  actorName: string | null;
  entityType: string | null;
  entityId: string | null;
  conversationId: string | null;
  ticketId: string | null;
  auditLogId: string | null;
  pulseNodeId: string | null;
  actionUrl: string | null;
  requiresToast: boolean;
  dedupeKey: string | null;
  metadata: Record<string, any> | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface ControlCenterBadgeState {
  allowed: boolean;
  unseenEventsCount: number;
  unacknowledgedAlertsCount: number;
  latestCommitSeq: string;
}

export interface WorkspaceBadgesSummary {
  unreadNotificationsCount: number;
  unreadConversationsCount: number;
  controlCenter: ControlCenterBadgeState;
}

export const EMPTY_WORKSPACE_BADGES: WorkspaceBadgesSummary = {
  unreadNotificationsCount: 0,
  unreadConversationsCount: 0,
  controlCenter: {
    allowed: false,
    unseenEventsCount: 0,
    unacknowledgedAlertsCount: 0,
    latestCommitSeq: '0',
  },
};
