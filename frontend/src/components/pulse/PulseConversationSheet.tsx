'use client';

import React, { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { X, MessageSquare } from 'lucide-react';
import {
  ConversationThreadPane,
  ConversationThreadPaneProps,
} from '@/components/conversations/ConversationThreadPane';
import {
  ConversationContextDrawer,
  ConversationContextDrawerProps,
} from '@/components/conversations/ConversationContextDrawer';

export interface PulseConversationSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSwitchToClassic: (conversationId: string) => void;
  threadProps: ConversationThreadPaneProps;
  contextProps: ConversationContextDrawerProps;
}

/**
 * Panneau latéral rétractable pour traiter une conversation directement dans Pulse.
 * Réutilise intégralement ConversationThreadPane et ConversationContextDrawer
 * (messages, pièces jointes, notes internes, Copilote IA, dossier client, attribution, tickets)
 * sans aucune duplication de logique métier ou d'UI.
 */
export const PulseConversationSheet: React.FC<PulseConversationSheetProps> = ({
  isOpen,
  onClose,
  onSwitchToClassic,
  threadProps,
  contextProps,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const convId = threadProps.conversation?.id || null;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && threadProps.conversation && (
        <div
          className="fixed inset-0 z-40 flex justify-end pointer-events-none"
          role="dialog"
          aria-modal="false"
          aria-label={`Conversation avec ${threadProps.conversation.customerName}`}
        >
          {/* Voile léger pour fermer en cliquant sur la carte Pulse, sans bloquer visuellement l'espace */}
          <motion.div
            key="pulse-sheet-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.18 }}
            onClick={onClose}
            aria-hidden="true"
            className="fixed inset-0 bg-[#0D1B3D]/12 pointer-events-auto"
          />

          {/* Volet coulissant symétrique (entrée droite -> sortie droite, Apple HIG) */}
          <motion.aside
            key="pulse-sheet-panel"
            initial={prefersReducedMotion ? { opacity: 0 } : { x: '100%' }}
            animate={prefersReducedMotion ? { opacity: 1 } : { x: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { x: '100%' }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { type: 'spring', bounce: 0, duration: 0.3 }
            }
            className={`relative z-10 h-full bg-white border-l border-[#E5E5E0] shadow-[0_0_40px_rgba(13,27,61,0.14)] flex flex-col min-h-0 pointer-events-auto transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
              contextProps.isOpen
                ? 'w-full sm:w-[92vw] xl:w-[980px] max-w-[1040px]'
                : 'w-full sm:w-[620px] lg:w-[680px]'
            }`}
          >
            {/* Barre supérieure ultra-discrète de continuité Pulse ↔ Messagerie */}
            <div className="h-9 px-3.5 bg-[#FAFAF8] border-b border-[#E5E5E0] flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-medium text-[#6B7280] truncate">
                Traitement direct depuis Pulse
              </span>

              <div className="flex items-center gap-1.5 shrink-0">
                {convId && (
                  <button
                    type="button"
                    onClick={() => onSwitchToClassic(convId)}
                    className="h-6 px-2 rounded-md bg-white border border-[#E5E5E0] hover:border-[#0D1B3D]/35 hover:bg-[#F3F3EF] text-[11px] font-medium text-[#0D1B3D] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <MessageSquare className="w-3 h-3 text-[#6B7280]" />
                    <span>Ouvrir dans Messagerie</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  title="Fermer le panneau (Échap)"
                  aria-label="Fermer le panneau de conversation"
                  className="w-6 h-6 rounded-md text-[#6B7280] hover:text-[#0D1B3D] hover:bg-[#F3F3EF] flex items-center justify-center transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Réutilisation directe et intégrale de la messagerie + Copilote IA + Dossier */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <ConversationThreadPane
                {...threadProps}
                onBackMobile={onClose}
                onOpenPulseForConv={onClose}
              />
              <ConversationContextDrawer {...contextProps} />
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
};
