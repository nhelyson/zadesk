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
  variant?: 'segmented' | 'underline';
  className?: string;
}> = ({ tabs, activeId, onChange, variant = 'segmented', className }) => {
  const stripId = useId();
  const prefersReducedMotion = useReducedMotion();

  if (variant === 'underline') {
    return (
      <div
        role="tablist"
        className={cn(
          'flex items-center gap-1 border-b border-[#E5E4DF] overflow-x-auto max-w-full no-scrollbar',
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
                'relative inline-flex items-center gap-1.5 px-2.5 h-9 text-[12.5px] whitespace-nowrap transition-colors cursor-pointer shrink-0',
                active
                  ? 'text-[#0D1B3D] font-semibold'
                  : 'text-slate-500 font-medium hover:text-[#0D1B3D]'
              )}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded text-[10.5px] leading-none tabular-nums',
                    active
                      ? 'bg-[#ECEBE6] text-[#0D1B3D] font-semibold'
                      : 'bg-[#F4F3EF] text-slate-500'
                  )}
                >
                  {tab.count}
                </span>
              )}
              {active && (
                <motion.span
                  layoutId={`zalisk-tab-line-${stripId}`}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.01 }
                      : { type: 'spring', bounce: 0, duration: 0.24 }
                  }
                  className="absolute inset-x-0 -bottom-px h-[2px] bg-[#0D1B3D]"
                />
              )}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      className={cn(
        'inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#F1F0EA] border border-[#E5E4DF] overflow-x-auto max-w-full no-scrollbar',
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
              'relative inline-flex items-center gap-1.5 px-2.5 h-7 rounded-md text-xs whitespace-nowrap transition-colors active:scale-[0.98] cursor-pointer shrink-0',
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
                    : { type: 'spring', bounce: 0, duration: 0.24 }
                }
                className="absolute inset-0 rounded-md bg-white border border-[#E2E0D8] shadow-[0_1px_1px_rgba(13,27,61,0.04)]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {tab.icon}
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && (
                <span
                  className={cn(
                    'text-[10.5px] leading-none tabular-nums',
                    active ? 'text-[#0D1B3D]/70 font-semibold' : 'text-slate-400'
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
      'flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-6 py-2 bg-white border-b border-[#E5E4DF] shrink-0',
      className
    )}
  >
    <div className="flex flex-wrap items-center gap-2 min-w-0">{left}</div>
    {right && <div className="flex flex-wrap items-center gap-2 shrink-0">{right}</div>}
  </div>
);

export const PageHeader: React.FC<{
  title: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}> = ({ title, meta, actions, className }) => (
  <div
    className={cn(
      'flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E5E4DF]',
      className
    )}
  >
    <div className="min-w-0 flex items-baseline gap-3 flex-wrap">
      <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#0D1B3D] font-display truncate">
        {title}
      </h2>
      {meta && <div className="text-xs text-slate-500 flex items-center gap-2">{meta}</div>}
    </div>
    {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
  </div>
);

export const SectionHeader: React.FC<{
  title: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}> = ({ title, meta, actions, className }) => (
  <div
    className={cn(
      'flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[#E5E4DF] bg-[#FAFAF8]/60',
      className
    )}
  >
    <div className="min-w-0 flex items-baseline gap-2.5">
      <h3 className="text-[13px] font-semibold text-[#0D1B3D] tracking-[-0.01em] truncate">
        {title}
      </h3>
      {meta && <span className="text-[11.5px] text-slate-500 tabular-nums truncate">{meta}</span>}
    </div>
    {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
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
      'grid bg-white border border-[#E5E4DF] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-[#E5E4DF] overflow-hidden',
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
        className="px-4 py-3 flex flex-col justify-between gap-1.5 min-w-0"
      >
        <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-slate-500">
          <span className="truncate">{item.label}</span>
          {item.icon && (
            <span className="text-slate-400 flex items-center justify-center shrink-0">
              {item.icon}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span
            className={cn(
              'text-[22px] font-semibold font-display zalisk-kpi-numeral',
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

export const DataTableShell: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className }) => (
  <div className={cn('bg-white border border-[#E5E4DF] rounded-lg overflow-hidden', className)}>
    {children}
  </div>
);
