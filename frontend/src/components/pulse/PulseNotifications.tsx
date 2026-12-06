'use client';

import React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  MessageSquare,
  Inbox,
  X,
  ChevronRight,
  Layers,
  ShieldAlert,
  FolderKanban,
} from 'lucide-react';
import { PulseNotificationItem } from '@/hooks/usePulseStream';

interface PulseNotificationsProps {
  notifications: PulseNotificationItem[];
  onSelectNotification: (notif: PulseNotificationItem, openPulse?: boolean) => void;
  onDismiss: (id: string) => void;
}

export const PulseNotifications: React.FC<PulseNotificationsProps> = ({
  notifications,
  onSelectNotification,
  onDismiss,
}) => {
  const prefersReducedMotion = useReducedMotion();

  return (
    <div className="fixed top-[62px] inset-x-3 sm:inset-x-auto sm:right-5 z-50 flex flex-col gap-2 sm:max-w-[356px] sm:w-full pointer-events-none select-none">
      <AnimatePresence initial={false}>
        {notifications.map((notif) => {
          const isNewConv = notif.type === 'NEW_CONVERSATION';
          const isAlert = notif.type === 'ALERT' || notif.severity === 'CRITICAL';
          const isTicket = notif.type === 'TICKET';

          return (
            <motion.div
              key={notif.id}
              layout
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: 24, scale: 0.97 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, x: 0, scale: 1 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, x: 24, scale: 0.96 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : { type: 'spring', bounce: 0, duration: 0.3 }
              }
              onClick={() => onSelectNotification(notif, false)}
              className="pointer-events-auto group cursor-pointer zalisk-popover-glass hover:border-[#0D1B3D]/22 p-3.5 rounded-2xl transition-colors flex items-start gap-2.5 text-[#0D1B3D] overflow-hidden relative"
            >
              {/* Liseré d'accent discret */}
              <div
                className={`absolute top-0 left-0 bottom-0 w-1 ${
                  isAlert
                    ? 'bg-rose-600'
                    : isNewConv
                    ? 'bg-[#0D1B3D]'
                    : 'bg-[#22C55E]'
                }`}
              />

              {/* Icône avec point live Pulse */}
              <div
                className={`relative p-2 rounded-xl shrink-0 flex items-center justify-center ml-1 border ${
                  isAlert
                    ? 'bg-rose-50 text-rose-600 border-rose-200'
                    : isTicket
                    ? 'bg-[#F4F3EE] text-[#0D1B3D] border-[#0D1B3D]/10'
                    : isNewConv
                    ? 'bg-[#0D1B3D] text-white border-[#0D1B3D]'
                    : 'bg-emerald-50 text-[#15803D] border-emerald-200'
                }`}
              >
                {isAlert ? (
                  <ShieldAlert className="w-3.5 h-3.5" />
                ) : isTicket ? (
                  <FolderKanban className="w-3.5 h-3.5" />
                ) : isNewConv ? (
                  <Inbox className="w-3.5 h-3.5" />
                ) : (
                  <MessageSquare className="w-3.5 h-3.5" />
                )}
                {!isAlert && (
                  <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#22C55E] ring-2 ring-white" />
                )}
              </div>

              {/* Contenu */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1.5 mb-0.5">
                  <span className="text-[12.5px] font-bold text-[#0D1B3D] truncate">
                    {notif.customerName}
                  </span>
                  {notif.category && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#F4F3EE] text-slate-600 border border-[#0D1B3D]/8 shrink-0">
                      {notif.category}
                    </span>
                  )}
                </div>
                {notif.preview && (
                  <p className="text-[11.5px] text-slate-600 line-clamp-2 leading-relaxed">
                    {notif.preview}
                  </p>
                )}
                <div className="flex items-center justify-between gap-2 mt-2 pt-1.5 border-t border-[#0D1B3D]/7 text-[10.5px]">
                  <div className="flex items-center gap-2">
                    <span className="text-[#0D1B3D] flex items-center gap-0.5 font-semibold group-hover:underline">
                      Ouvrir <ChevronRight className="w-3 h-3" />
                    </span>
                    {notif.pulseNodeId && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectNotification(notif, true);
                        }}
                        className="px-2 py-0.5 rounded-md bg-[#F4F3EE] hover:bg-[#EAE8E1] border border-[#0D1B3D]/8 text-[#0D1B3D] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Layers className="w-2.5 h-2.5" />
                        <span>Pulse</span>
                      </button>
                    )}
                  </div>
                  <span className="text-slate-400">À l&apos;instant</span>
                </div>
              </div>

              {/* Fermer */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDismiss(notif.id);
                }}
                className="text-slate-400 hover:text-[#0D1B3D] p-1 rounded-lg hover:bg-[#F4F3EE] transition-colors shrink-0 cursor-pointer"
                title="Fermer"
                aria-label="Fermer la notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
};
