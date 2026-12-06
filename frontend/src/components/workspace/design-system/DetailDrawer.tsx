'use client';

import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

export interface DetailDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  widthClass?: string;
  children: React.ReactNode;
}

export const DetailDrawer: React.FC<DetailDrawerProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  headerActions,
  footer,
  widthClass = 'max-w-[468px]',
  children,
}) => {
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
          <motion.div
            key="drawer-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.2, ease: 'easeOut' }}
            onClick={onClose}
            aria-hidden="true"
            className="fixed inset-0 bg-[#0D1B3D]/24 backdrop-blur-[3px]"
          />
          <motion.aside
            key="drawer-sheet"
            initial={prefersReducedMotion ? { opacity: 0 } : { x: '100%', opacity: 0.92 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { x: 0, opacity: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { x: '100%', opacity: 0.92 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { type: 'spring', bounce: 0, duration: 0.34 }
            }
            className={cn(
              'relative z-10 w-full h-full bg-white/95 backdrop-blur-2xl border-l border-[#0D1B3D]/10 shadow-[-16px_0_48px_-16px_rgba(13,27,61,0.22)] flex flex-col min-h-0',
              widthClass
            )}
          >
            <header className="h-[56px] px-5 bg-white/82 backdrop-blur-xl border-b border-[#0D1B3D]/8 flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="text-[14.5px] font-bold tracking-[-0.018em] text-[#0D1B3D] truncate">
                  {title}
                </div>
                {subtitle && (
                  <div className="text-[11.5px] text-slate-500 truncate mt-0.5">{subtitle}</div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {headerActions}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Fermer le panneau"
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-[#0D1B3D] hover:bg-[#F4F3EE] active:scale-95 transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </header>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-[#0D1B3D]/7">
              {children}
            </div>

            {footer && (
              <footer className="px-5 py-3.5 bg-[#F8F7F3]/90 backdrop-blur-md border-t border-[#0D1B3D]/8 shrink-0">
                {footer}
              </footer>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
};

export interface ActionModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}

export const ActionModal: React.FC<ActionModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-lg',
  children,
}) => {
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <motion.div
            key="modal-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.18 }}
            onClick={onClose}
            aria-hidden="true"
            className="fixed inset-0 bg-[#0D1B3D]/30 backdrop-blur-[4px]"
          />
          <motion.div
            key="modal-dialog"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: 10 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, scale: 1, y: 0 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.97, y: 6 }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { type: 'spring', bounce: 0, duration: 0.3 }
            }
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'relative z-10 w-full max-h-[90dvh] rounded-2xl zalisk-popover-glass flex flex-col overflow-hidden',
              maxWidthClass
            )}
          >
            <div className="px-5 py-4 border-b border-[#0D1B3D]/8 flex items-center justify-between gap-3 shrink-0 bg-white/80">
              <div className="min-w-0">
                <h3 className="text-[15px] font-bold tracking-[-0.018em] text-[#0D1B3D] truncate">
                  {title}
                </h3>
                {subtitle && (
                  <p className="text-xs text-slate-500 truncate mt-0.5">{subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Fermer la fenêtre"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-[#0D1B3D] hover:bg-[#F4F3EE] active:scale-95 transition-all cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5">
              {children}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
