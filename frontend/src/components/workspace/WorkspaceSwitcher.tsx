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
  const { workspaces, currentWorkspace, setCurrentWorkspace, userRole } = useWorkspace();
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
        return 'Superviseur';
      default:
        return 'Conseiller';
    }
  };

  return (
    <div
      className={`relative ${collapsed ? 'flex justify-center' : 'flex-1 min-w-0'}`}
      ref={dropdownRef}
    >
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        title={collapsed ? currentWorkspace?.name || 'Changer d’espace' : undefined}
        aria-expanded={isOpen}
        aria-haspopup="true"
        className={`group flex items-center transition-colors cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 ${
          collapsed
            ? 'w-8 h-8 justify-center rounded-lg'
            : 'w-full justify-between gap-2 px-1 py-1 rounded-lg text-left'
        } ${
          darkSurface
            ? 'hover:bg-[#162A5C] text-[#FAFAF8] focus-visible:ring-[#FAFAF8]/25'
            : 'hover:bg-[#F4F4F5] text-[#111827] focus-visible:ring-[#0D1B3D]/15'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {/* Marque Zalisk dans un badge carré net façon Untitled UI / Alenn.design */}
          <div className="w-7 h-7 rounded-lg bg-[#0D1B3D] flex items-center justify-center shrink-0 shadow-[0_1px_2px_rgba(13,27,61,0.16)]">
            <Logo isDark={true} size="sm" showText={false} className="scale-[0.72]" />
          </div>

          {!collapsed && (
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold tracking-[-0.015em] text-[#111827] truncate leading-tight">
                {currentWorkspace?.name || 'Zalisk'}
              </p>
              <p className="text-[11px] text-[#6B7280] truncate leading-tight mt-0.5">
                {getRoleLabel(userRole)}
              </p>
            </div>
          )}
        </div>

        {!collapsed && (
          <ChevronDown
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
              darkSurface
                ? 'text-[#FAFAF8]/55 group-hover:text-white'
                : 'text-[#9CA3AF] group-hover:text-[#111827]'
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
                ? { opacity: 0, x: -4, scale: 0.98 }
                : { opacity: 0, y: -4, scale: 0.98 }
            }
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, x: 0, y: 0, scale: 1 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : collapsed
                ? { opacity: 0, x: -4, scale: 0.98 }
                : { opacity: 0, y: -4, scale: 0.98 }
            }
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.14 }}
            className={`absolute z-50 w-64 rounded-xl bg-white border border-[#E5E7EB] shadow-[0_12px_32px_-8px_rgba(13,27,61,0.14),0_2px_6px_rgba(13,27,61,0.04)] p-1.5 text-[#111827] ${
              collapsed
                ? 'left-full top-0 ml-2.5 origin-top-left'
                : 'top-full left-0 mt-1.5 origin-top-left'
            }`}
          >
            <div className="px-2.5 py-1.5 text-[11px] font-medium text-[#9CA3AF]">
              Espaces de travail
            </div>

            <div className="max-h-56 overflow-y-auto no-scrollbar space-y-0.5">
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
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#F4F4F5] text-[#0D1B3D] font-semibold'
                        : 'hover:bg-[#F9FAFB] text-[#374151] font-medium'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                          isSelected
                            ? 'border-[#0D1B3D] bg-[#0D1B3D]'
                            : 'border-[#D1D5DB] bg-white'
                        }`}
                      >
                        {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                      </span>
                      <div className="min-w-0">
                        <p className="text-[12.5px] truncate leading-tight">{ws.name}</p>
                        <p className="text-[10.5px] text-[#6B7280] font-normal leading-tight mt-0.5">
                          {getRoleLabel(ws.role)}
                        </p>
                      </div>
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-[#0D1B3D] shrink-0" />}
                  </button>
                );
              })}
            </div>

            <div className="mt-1 pt-1 border-t border-[#F0F0EE]">
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  window.location.href = '/app/onboarding';
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-medium text-[#374151] hover:text-[#0D1B3D] hover:bg-[#F4F4F5] transition-colors cursor-pointer"
              >
                <span className="w-4 h-4 rounded-full border border-dashed border-[#9CA3AF] flex items-center justify-center shrink-0">
                  <Plus className="w-2.5 h-2.5" />
                </span>
                <span>Nouvel espace</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
