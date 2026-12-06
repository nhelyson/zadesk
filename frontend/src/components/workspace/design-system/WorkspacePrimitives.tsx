'use client';

import React, { useId } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

export interface WorkspaceTabItem {
  id: string;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

export const TabStrip: React.FC<{
  tabs: WorkspaceTabItem[];
  activeId: string;
  onChange: (id: string) => void;
  className?: string;
}> = ({ tabs, activeId, onChange, className }) => {
  const stripId = useId();
  const prefersReducedMotion = useReducedMotion();

  return (
    <div
      role="tablist"
      className={cn(
        'inline-flex items-center gap-0.5 p-1 rounded-xl bg-[#EAE8E1]/85 border border-[#0D1B3D]/7 shadow-[inset_0_1px_2px_rgba(13,27,61,0.05)] overflow-x-auto max-w-full no-scrollbar',
        className
      )}
    >
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              'relative inline-flex items-center gap-1.5 px-3 h-7 rounded-lg text-xs whitespace-nowrap transition-colors active:scale-[0.97] cursor-pointer shrink-0',
              active
                ? 'text-[#0D1B3D] font-semibold'
                : 'text-slate-600 font-medium hover:text-[#0D1B3D]'
            )}
          >
            {active && (
              <motion.span
                layoutId={`zalisk-tab-pill-${stripId}`}
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { type: 'spring', bounce: 0.08, duration: 0.32 }
                }
                className="absolute inset-0 rounded-lg bg-white border border-[#0D1B3D]/8 shadow-[0_1px_3px_rgba(13,27,61,0.08),inset_0_1px_0_rgba(255,255,255,0.95)]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {tab.icon}
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-full text-[10px] leading-none tabular-nums transition-colors',
                    active
                      ? 'bg-[#0D1B3D] text-white font-semibold'
                      : 'bg-white/75 text-slate-500'
                  )}
                >
                  {tab.count}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
};

export const WorkspaceToolbar: React.FC<{
  left?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}> = ({ left, right, className }) => (
  <div
    className={cn(
      'flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-6 py-2.5 zalisk-chrome-glass shrink-0',
      className
    )}
  >
    <div className="flex flex-wrap items-center gap-2 min-w-0">{left}</div>
    {right && <div className="flex flex-wrap items-center gap-2 shrink-0">{right}</div>}
  </div>
);

export interface MetricStripItem {
  label: string;
  value: string | number;
  hint?: string;
  tone?: 'default' | 'emerald' | 'amber' | 'rose';
  icon?: React.ReactNode;
}

export const MetricStrip: React.FC<{
  items: MetricStripItem[];
  className?: string;
}> = ({ items, className }) => (
  <div
    className={cn(
      'grid zalisk-surface rounded-2xl divide-y sm:divide-y-0 sm:divide-x divide-[#0D1B3D]/7 overflow-hidden',
      items.length === 2 && 'grid-cols-1 sm:grid-cols-2',
      items.length === 3 && 'grid-cols-1 sm:grid-cols-3',
      items.length === 4 && 'grid-cols-2 lg:grid-cols-4',
      items.length >= 5 && 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5',
      className
    )}
  >
    {items.map((item, idx) => (
      <div
        key={`${item.label}-${idx}`}
        className="px-4 sm:px-5 py-3.5 flex flex-col justify-between gap-2 min-w-0 hover:bg-[#FAFAF7]/70 transition-colors"
      >
        <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-slate-500">
          <span className="truncate">{item.label}</span>
          {item.icon && (
            <span className="w-6 h-6 rounded-lg bg-[#F4F3EE] border border-[#0D1B3D]/6 text-slate-500 flex items-center justify-center shrink-0">
              {item.icon}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span
            className={cn(
              'text-[24px] sm:text-[26px] font-bold zalisk-kpi-numeral',
              item.tone === 'emerald'
                ? 'text-[#15803D]'
                : item.tone === 'amber'
                ? 'text-amber-700'
                : item.tone === 'rose'
                ? 'text-rose-700'
                : 'text-[#0D1B3D]'
            )}
          >
            {item.value}
          </span>
          {item.hint && (
            <span className="text-[11px] text-slate-400 truncate tabular-nums">{item.hint}</span>
          )}
        </div>
      </div>
    ))}
  </div>
);
