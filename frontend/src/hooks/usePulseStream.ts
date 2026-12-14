'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { agentApi } from '@/lib/api';
import { pulseAudio } from '@/lib/pulseAudio';
import type { WorkspaceNotificationItem } from '@/types/notifications';

export interface PulseEventData {
  id: string;
  type: string;
  workspaceId: string;
  timestamp: string;
  conversationId?: string;
  messageId?: string;
  senderType?: string;
  senderName?: string;
  contentPreview?: string;
  isInternalNote?: boolean;
  assignedAgentId?: string | null;
  assignedAgentName?: string | null;
  previousAgentId?: string | null;
  ticketId?: string;
  reference?: string | null;
  title?: string | null;
  description?: string | null;
  customerName?: string;
  customerPhone?: string | null;
  customerEmail?: string | null;
  category?: string;
  isClientMessage?: boolean;
  status?: string;
  priority?: string;
  slaDueAt?: string | null;
  resolvedAt?: string | null;
  closedAt?: string | null;
  sharedAgentId?: string | null;
  accessLevel?: string | null;
  actorType?: 'CUSTOMER' | 'AGENT' | string;
  actorId?: string | null;
  actorName?: string | null;
  isTyping?: boolean;
  targetUserId?: string;
  notification?: WorkspaceNotificationItem;
  notificationId?: string;
  unreadCount?: number;
  unreadConversationsCount?: number;
  badge?: any;
}

export interface PulseNotificationItem {
  id: string;
  notificationId?: string;
  eventId: string;
  type: 'NEW_CONVERSATION' | 'NEW_MESSAGE' | 'ALERT' | 'TICKET';
  severity?: 'INFO' | 'WARNING' | 'CRITICAL' | string;
  conversationId: string;
  pulseNodeId?: string | null;
  actionUrl?: string | null;
  customerName: string;
  preview: string;
  category?: string;
  timestamp: string;
}

interface UsePulseStreamOptions {
  workspaceId?: string;
  onEvent?: (event: PulseEventData) => void;
  onFullSyncNeeded?: () => Promise<void>;
  shouldSuppressNotification?: (event: PulseEventData) => boolean;
  enabled?: boolean;
}

export function usePulseStream({
  workspaceId,
  onEvent,
  onFullSyncNeeded,
  shouldSuppressNotification,
  enabled = true,
}: UsePulseStreamOptions) {
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('disconnected');
  const [notifications, setNotifications] = useState<PulseNotificationItem[]>([]);
  const processedEventIds = useRef<Set<string>>(new Set());
  const processedToastNotifIds = useRef<Set<string>>(new Set());
  const lastEventIdRef = useRef<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimeoutRef = useRef<any>(null);
  const retryCountRef = useRef(0);

  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const onFullSyncNeededRef = useRef(onFullSyncNeeded);
  onFullSyncNeededRef.current = onFullSyncNeeded;
  const shouldSuppressRef = useRef(shouldSuppressNotification);
  shouldSuppressRef.current = shouldSuppressNotification;

  const dismissNotification = useCallback((id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const dismissConversationNotifications = useCallback((conversationId: string) => {
    if (!conversationId) return;
    setNotifications((prev) => prev.filter((n) => n.conversationId !== conversationId));
  }, []);

  const connect = useCallback(() => {
    if (!workspaceId || !enabled) return;

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    setStatus('connecting');

    const streamUrl = agentApi.getPulseStreamUrl(workspaceId);
    const url = new URL(streamUrl, window.location.origin);
    if (lastEventIdRef.current) {
      url.searchParams.set('lastEventId', lastEventIdRef.current);
    }

    const es = new EventSource(url.toString(), { withCredentials: true });
    eventSourceRef.current = es;

    es.addEventListener('open', () => {
      setStatus('connected');
      retryCountRef.current = 0;
      if (onFullSyncNeededRef.current) {
        onFullSyncNeededRef.current().catch(() => {});
      }
    });

    es.addEventListener('connected', () => {
      setStatus('connected');
    });

    const handleMessageEvent = (_type: string, dataStr: string) => {
      try {
        const payload: PulseEventData = JSON.parse(dataStr);
        if (!payload || !payload.id) return;

        // Événement éphémère de saisie
        if (payload.type === 'CONVERSATION_TYPING') {
          onEventRef.current?.(payload);
          return;
        }

        // Déduplication stricte des événements SSE
        if (processedEventIds.current.has(payload.id)) {
          return;
        }
        processedEventIds.current.add(payload.id);
        lastEventIdRef.current = payload.id;

        if (processedEventIds.current.size > 300) {
          const firstVal = processedEventIds.current.values().next().value;
          if (firstVal) processedEventIds.current.delete(firstVal);
        }

        // Toasts temporaires pilotés uniquement par NOTIFICATION_CREATED persistée & autorisée
        // (zéro doublon, zéro fuite cross-agent, uniquement lorsque requiresToast === true)
        if (payload.type === 'NOTIFICATION_CREATED' && payload.notification) {
          const n = payload.notification;
          const suppressed = shouldSuppressRef.current ? shouldSuppressRef.current(payload) : false;

          if (n.requiresToast && !suppressed && !processedToastNotifIds.current.has(n.id)) {
            processedToastNotifIds.current.add(n.id);
            if (processedToastNotifIds.current.size > 200) {
              const firstToast = processedToastNotifIds.current.values().next().value;
              if (firstToast) processedToastNotifIds.current.delete(firstToast);
            }

            if (n.type === 'CONVERSATION_MESSAGE') {
              pulseAudio.playMessagePulse();
            } else {
              pulseAudio.playNewNodeChime();
            }

            const toastType: PulseNotificationItem['type'] =
              n.category === 'CONTROL_CENTER' ||
              n.category === 'CRITICAL_ALERT' ||
              n.severity === 'CRITICAL'
                ? 'ALERT'
                : n.category === 'TICKET'
                ? 'TICKET'
                : n.type === 'CONVERSATION_MESSAGE'
                ? 'NEW_MESSAGE'
                : 'NEW_CONVERSATION';

            const toastId = `toast-${n.id}`;
            setNotifications((prev) => [
              {
                id: toastId,
                notificationId: n.id,
                eventId: payload.id,
                type: toastType,
                severity: n.severity,
                conversationId: n.conversationId || '',
                pulseNodeId: n.pulseNodeId || null,
                actionUrl: n.actionUrl || null,
                customerName: n.title,
                preview: n.body || '',
                category: n.metadata?.category || undefined,
                timestamp: n.createdAt || payload.timestamp || new Date().toISOString(),
              },
              ...prev.slice(0, 3),
            ]);

            setTimeout(() => {
              setNotifications((prev) => prev.filter((item) => item.id !== toastId));
            }, 12000);
          }
        }

        onEventRef.current?.(payload);
      } catch (err) {
        console.warn('[Pulse:SSE] Erreur traitement événement:', err);
      }
    };

    const subscribedEventNames = [
      'PULSE_MESSAGE_CREATED',
      'PULSE_CONVERSATION_CREATED',
      'PULSE_CONVERSATION_UPDATED',
      'PULSE_CONVERSATION_READ',
      'CONVERSATION_ASSIGNED',
      'CONVERSATION_REASSIGNED',
      'CONVERSATION_SHARED',
      'CONVERSATION_UNASSIGNED',
      'HELP_REQUESTED',
      'CONVERSATION_TYPING',
      'NOTIFICATION_CREATED',
      'NOTIFICATION_READ',
      'NOTIFICATION_READ_ALL',
      'CONVERSATION_READ_UPDATED',
      'CONTROL_CENTER_BADGE_UPDATED',
      'AI_SUPERVISION_UPDATED',
      'AI_HANDOFF_PROPOSED',
      'AI_HANDOFF_ACCEPTED',
      'AI_HANDOFF_DECLINED',
      'AI_HUMAN_TAKEOVER',
      'TICKET_CREATED',
      'TICKET_UPDATED',
      'TICKET_STATUS_CHANGED',
      'TICKET_PRIORITY_CHANGED',
      'TICKET_ASSIGNED',
      'TICKET_REASSIGNED',
      'TICKET_SHARED',
    ];
    subscribedEventNames.forEach((evtName) => {
      es.addEventListener(evtName, (e: MessageEvent) => {
        handleMessageEvent(evtName, e.data);
      });
    });

    es.onerror = () => {
      setStatus('disconnected');
      es.close();
      eventSourceRef.current = null;

      const delay = Math.min(Math.pow(2, retryCountRef.current) * 2000, 15000);
      retryCountRef.current += 1;

      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = setTimeout(() => {
        connect();
      }, delay);
    };
  }, [workspaceId, enabled]);

  useEffect(() => {
    connect();

    return () => {
      clearTimeout(reconnectTimeoutRef.current);
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };
  }, [connect]);

  return {
    status,
    notifications,
    dismissNotification,
    dismissConversationNotifications,
  };
}
