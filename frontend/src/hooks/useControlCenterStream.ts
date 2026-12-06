'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { controlCenterApi } from '@/lib/api';
import {
  ControlCenterEvent,
  ControlCenterStreamConnectionState,
} from '@/types/controlCenter';

interface SyncRequiredPayload {
  reason: 'REPLAY_LIMIT_EXCEEDED' | 'CURSOR_EXPIRED_BY_RETENTION' | 'STREAM_BACKPRESSURE_OVERFLOW' | string;
  fromSeq?: string;
  latestCursor?: string;
  minAvailableCommitSeq?: string;
}

interface UseControlCenterStreamOptions {
  workspaceId?: string;
  enabled: boolean;
  initialCursorSeq?: string | null;
  onEvent: (event: ControlCenterEvent) => void;
  onResyncedEvents?: (events: ControlCenterEvent[]) => void;
  onCursorExpired?: (info: SyncRequiredPayload) => Promise<void> | void;
  onAccessRevoked?: () => void;
}

export function useControlCenterStream({
  workspaceId,
  enabled,
  initialCursorSeq = null,
  onEvent,
  onResyncedEvents,
  onCursorExpired,
  onAccessRevoked,
}: UseControlCenterStreamOptions) {
  const [connectionState, setConnectionState] = useState<ControlCenterStreamConnectionState>('idle');
  const [lastCursorSeq, setLastCursorSeq] = useState<string | null>(initialCursorSeq);
  const [notice, setNotice] = useState<string | null>(null);

  const highWatermarkRef = useRef<bigint>(0n);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const abortControllerRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const resyncingRef = useRef(false);

  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const onResyncedEventsRef = useRef(onResyncedEvents);
  onResyncedEventsRef.current = onResyncedEvents;
  const onCursorExpiredRef = useRef(onCursorExpired);
  onCursorExpiredRef.current = onCursorExpired;
  const onAccessRevokedRef = useRef(onAccessRevoked);
  onAccessRevokedRef.current = onAccessRevoked;

  const updateCursor = useCallback((seqStr?: string | null) => {
    if (!seqStr || !/^\d+$/.test(seqStr)) return;
    const seqBig = BigInt(seqStr);
    if (seqBig > highWatermarkRef.current) {
      highWatermarkRef.current = seqBig;
      setLastCursorSeq(seqStr);
    }
  }, []);

  useEffect(() => {
    if (initialCursorSeq && /^\d+$/.test(initialCursorSeq)) {
      const val = BigInt(initialCursorSeq);
      if (val > highWatermarkRef.current) {
        highWatermarkRef.current = val;
        setLastCursorSeq(initialCursorSeq);
      }
    }
  }, [initialCursorSeq]);

  const performSnapshotResync = useCallback(
    async (targetWorkspaceId: string, fromSeq: string, latestCursor: string) => {
      if (resyncingRef.current) return;
      resyncingRef.current = true;
      setConnectionState('resyncing');

      try {
        let currentAfter = /^\d+$/.test(fromSeq) ? fromSeq : '0';
        const boundedBefore = /^\d+$/.test(latestCursor) ? latestCursor : undefined;
        const collected: ControlCenterEvent[] = [];

        for (let page = 0; page < 20; page++) {
          const res = await controlCenterApi.getEvents(targetWorkspaceId, {
            afterCommitSeq: currentAfter,
            beforeCommitSeq: boundedBefore,
            limit: 100,
          });
          const batch = res.events || [];
          for (const evt of batch) {
            if (!seenIdsRef.current.has(evt.id)) {
              seenIdsRef.current.add(evt.id);
              collected.push(evt);
            }
            if (evt.commitSeq && /^\d+$/.test(evt.commitSeq)) {
              currentAfter = evt.commitSeq;
              updateCursor(evt.commitSeq);
            }
          }
          if (batch.length < 100 || (boundedBefore && currentAfter === boundedBefore)) {
            break;
          }
        }

        if (collected.length > 0) {
          onResyncedEventsRef.current?.(collected);
        }
        setNotice(null);
      } catch (err: any) {
        if (err?.status === 403 || err?.status === 401) {
          setConnectionState('revoked');
          onAccessRevokedRef.current?.();
          return;
        }
      } finally {
        resyncingRef.current = false;
      }
    },
    [updateCursor]
  );

  useEffect(() => {
    // Nettoyage strict à chaque changement de workspace ou désactivation
    highWatermarkRef.current = initialCursorSeq && /^\d+$/.test(initialCursorSeq) ? BigInt(initialCursorSeq) : 0n;
    seenIdsRef.current.clear();
    retryAttemptRef.current = 0;
    setLastCursorSeq(initialCursorSeq);
    setNotice(null);

    if (!workspaceId || !enabled) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      setConnectionState('idle');
      return;
    }

    let disposed = false;

    const handleFrame = async (eventName: string, dataRaw: string, idStr?: string) => {
      if (disposed) return;

      if (eventName === 'connected') {
        try {
          const payload = JSON.parse(dataRaw);
          retryAttemptRef.current = 0;
          if (payload.cursor) updateCursor(String(payload.cursor));
          setConnectionState(
            payload.mode === 'degraded_sql' || payload.redisAvailable === false
              ? 'connected_degraded'
              : 'connected_realtime'
          );
          if (payload.mode === 'degraded_sql') {
            setNotice('Mode SQL dégradé actif (rattrapage automatique toutes les 4s).');
          } else {
            setNotice(null);
          }
        } catch {}
        return;
      }

      if (eventName === 'stream_status') {
        try {
          const payload = JSON.parse(dataRaw);
          const degraded = payload.mode === 'degraded_sql' || payload.redisAvailable === false;
          setConnectionState(degraded ? 'connected_degraded' : 'connected_realtime');
          setNotice(degraded ? 'Mode SQL dégradé actif (Redis momentanément indisponible).' : null);
        } catch {}
        return;
      }

      if (eventName === 'CONTROL_CENTER_ACTIVITY') {
        try {
          const evt: ControlCenterEvent = JSON.parse(dataRaw);
          if (!evt?.id) return;
          const seqStr = evt.commitSeq || idStr;
          if (seqStr && /^\d+$/.test(seqStr)) {
            const seqBig = BigInt(seqStr);
            if (seqBig <= highWatermarkRef.current && seenIdsRef.current.has(evt.id)) {
              return;
            }
            updateCursor(seqStr);
          } else if (seenIdsRef.current.has(evt.id)) {
            return;
          }

          seenIdsRef.current.add(evt.id);
          if (seenIdsRef.current.size > 600) {
            const first = seenIdsRef.current.values().next().value;
            if (first) seenIdsRef.current.delete(first);
          }

          onEventRef.current(evt);
        } catch {}
        return;
      }

      if (eventName === 'sync_required') {
        try {
          const payload: SyncRequiredPayload = JSON.parse(dataRaw);
          if (payload.reason === 'CURSOR_EXPIRED_BY_RETENTION') {
            seenIdsRef.current.clear();
            if (payload.latestCursor && /^\d+$/.test(payload.latestCursor)) {
              highWatermarkRef.current = BigInt(payload.latestCursor);
              setLastCursorSeq(payload.latestCursor);
            }
            setNotice(
              'Votre curseur précédent dépassait la période de rétention ; historique récent rechargé.'
            );
            await onCursorExpiredRef.current?.(payload);
            return;
          }

          const fromSeq = payload.fromSeq || String(highWatermarkRef.current);
          const latestCursor = payload.latestCursor || fromSeq;
          await performSnapshotResync(workspaceId, fromSeq, latestCursor);
          setConnectionState('connected_realtime');
        } catch {}
        return;
      }

      if (eventName === 'access_revoked') {
        disposed = true;
        seenIdsRef.current.clear();
        highWatermarkRef.current = 0n;
        setConnectionState('revoked');
        abortControllerRef.current?.abort();
        onAccessRevokedRef.current?.();
      }
    };

    const connectLoop = async () => {
      if (disposed) return;

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setConnectionState((prev) =>
        prev === 'connected_realtime' || prev === 'connected_degraded' ? prev : 'connecting'
      );

      const cursorParam = highWatermarkRef.current > 0n ? String(highWatermarkRef.current) : null;
      const url = controlCenterApi.getStreamUrl(workspaceId, cursorParam);

      try {
        const res = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          headers: {
            Accept: 'text/event-stream',
            ...(cursorParam ? { 'Last-Event-ID': cursorParam } : {}),
          },
          signal: controller.signal,
        });

        if (res.status === 403 || res.status === 401) {
          disposed = true;
          seenIdsRef.current.clear();
          highWatermarkRef.current = 0n;
          setConnectionState('revoked');
          onAccessRevokedRef.current?.();
          return;
        }

        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!disposed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

          let boundaryIdx = buffer.indexOf('\n\n');
          while (boundaryIdx !== -1) {
            const rawBlock = buffer.slice(0, boundaryIdx);
            buffer = buffer.slice(boundaryIdx + 2);
            boundaryIdx = buffer.indexOf('\n\n');

            const trimmed = rawBlock.trim();
            if (!trimmed || trimmed.startsWith(':')) continue;

            let idStr: string | undefined;
            let eventName = 'message';
            const dataLines: string[] = [];

            for (const line of rawBlock.split('\n')) {
              if (line.startsWith(':')) continue;
              if (line.startsWith('id:')) idStr = line.slice(3).trim();
              else if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }

            if (dataLines.length > 0) {
              await handleFrame(eventName, dataLines.join('\n'), idStr);
            }
          }
        }
      } catch (err: any) {
        if (disposed || err?.name === 'AbortError') return;
        setConnectionState('error');
      }

      if (!disposed) {
        const delayMs = Math.min(15000, 1000 * Math.pow(2, retryAttemptRef.current));
        retryAttemptRef.current = Math.min(retryAttemptRef.current + 1, 5);
        retryTimerRef.current = setTimeout(() => {
          void connectLoop();
        }, delayMs);
      }
    };

    void connectLoop();

    return () => {
      disposed = true;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      seenIdsRef.current.clear();
    };
  }, [workspaceId, enabled, performSnapshotResync, updateCursor]);

  return {
    connectionState,
    lastCursorSeq,
    notice,
  };
}
