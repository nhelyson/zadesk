'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Check, ChevronDown, Plus } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useWorkspace } from './WorkspaceContext';
import { Logo } from '@/components/ui/Logo';
import { Role } from '@/types/workspace';

interface WorkspaceSwitcherProps {
  collapsed?: boolean;
  darkSurface?: boolean;
}

export const WorkspaceSwitcher: React.FC<WorkspaceSwitcherProps> = ({
  collapsed = false,
  darkSurface = false,
}) => {
  const { workspaces, currentWorkspace, setCurrentWorkspace } = useWorkspace();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const getRoleLabel = (role: Role) => {
    switch (role) {
      case 'OWNER':
        return 'Propriétaire';
      case 'ADMIN':
        return 'Admin';
      case 'MANAGER':
        return 'Manager';
      default:
        return 'Agent';
    }
  };

  return (
    <div className={`relative ${collapsed ? 'flex justify-center' : 'flex-1 min-w-0'}`} ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        title={collapsed ? currentWorkspace?.name || 'Changer d’espace' : undefined}
        aria-expanded={isOpen}
        aria-haspopup="true"
        className={`group flex items-center transition-colors cursor-pointer active:scale-[0.98] touch-manipulation focus-visible:outline-none focus-visible:ring-2 ${
          collapsed
            ? 'w-9 h-9 justify-center rounded-xl'
            : 'w-full justify-between gap-2 px-2 h-9 rounded-xl text-left'
        } ${
          darkSurface
            ? 'hover:bg-white/[0.08] text-white focus-visible:ring-white/30'
            : 'hover:bg-[#0D1B3D]/[0.055] text-[#0D1B3D] focus-visible:ring-[#0D1B3D]/25'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Logo isDark={darkSurface} size="sm" showText={false} className="shrink-0" />
          {!collapsed && (
            <span className="text-[13.5px] font-semibold tracking-[-0.015em] truncate">
              {currentWorkspace?.name || 'Zalisk'}
            </span>
          )}
        </div>

        {!collapsed && (
          <ChevronDown
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
              darkSurface
                ? 'text-white/45 group-hover:text-white/80'
                : 'text-[#0D1B3D]/42 group-hover:text-[#0D1B3D]'
            } ${isOpen ? 'rotate-180' : ''}`}
          />
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            key="ws-switcher-popover"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : collapsed
                ? { opacity: 0, x: -4, scale: 0.97 }
                : { opacity: 0, y: -4, scale: 0.97 }
            }
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, x: 0, y: 0, scale: 1 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : collapsed
                ? { opacity: 0, x: -4, scale: 0.97 }
                : { opacity: 0, y: -4, scale: 0.97 }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { type: 'spring', bounce: 0, duration: 0.22 }
            }
            className={`absolute z-50 w-60 rounded-2xl zalisk-popover-glass p-1.5 space-y-1 text-[#0D1B3D] ${
              collapsed ? 'left-full top-0 ml-3 origin-top-left' : 'top-full left-0 mt-1.5 origin-top-left'
            }`}
          >
            <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.05em] text-slate-400">
              Espaces de travail
            </div>

            <div className="max-h-56 overflow-y-auto overscroll-contain space-y-0.5">
              {workspaces.map((ws) => {
                const isSelected = currentWorkspace?.id === ws.id;
                return (
                  <button
                    type="button"
                    key={ws.id}
                    onClick={() => {
                      setCurrentWorkspace(ws);
                      setIsOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-2 min-h-[36px] rounded-xl text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#0D1B3D]/[0.06] text-[#0D1B3D] font-semibold'
                        : 'hover:bg-[#F4F3EE] text-slate-700 font-medium'
                    }`}
                  >
                    <span className="text-xs truncate pr-2">{ws.name}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] text-slate-400 font-medium">
                        {getRoleLabel(ws.role)}
                      </span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-[#0D1B3D]" />}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="pt-1 border-t border-[#0D1B3D]/8">
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  window.location.href = '/app/onboarding';
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 min-h-[36px] rounded-xl text-xs font-medium text-[#0D1B3D] hover:bg-[#F4F3EE] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nouvel espace</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default WorkspaceSwitcher;
