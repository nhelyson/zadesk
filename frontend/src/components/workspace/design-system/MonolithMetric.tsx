'use client';

import React from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

interface MonolithMetricProps {
  label: string;
  value: string | number;
  subtext?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'white' | 'navy-mist' | 'stone' | 'champagne' | 'forest';
  trend?: {
    value: string;
    isPositive?: boolean;
    isNeutral?: boolean;
  };
  highlight?: boolean;
  className?: string;
}

export const MonolithMetric: React.FC<MonolithMetricProps> = ({
  label,
  value,
  subtext,
  icon,
  tone = 'white',
  trend,
  highlight = false,
  className,
}) => {
  const accentStripClasses: Record<NonNullable<MonolithMetricProps['tone']>, string> = {
    white: highlight ? 'bg-[#0D1B3D]' : 'bg-transparent',
    'navy-mist': 'bg-[#0D1B3D]',
    stone: 'bg-[#0D1B3D]/25',
    champagne: 'bg-amber-500',
    forest: 'bg-[#22C55E]',
  };

  const iconAccentClasses: Record<NonNullable<MonolithMetricProps['tone']>, string> = {
    white: 'bg-[#F4F3EE] border border-[#0D1B3D]/8 text-slate-600',
    'navy-mist': 'bg-[#0D1B3D]/8 border border-[#0D1B3D]/14 text-[#0D1B3D]',
    stone: 'bg-[#F4F3EE] border border-[#0D1B3D]/8 text-[#0D1B3D]',
    champagne: 'bg-amber-50/90 border border-amber-200/80 text-amber-700',
    forest: 'bg-emerald-50/90 border border-emerald-200/80 text-[#15803D]',
  };

  return (
    <div
      className={cn(
        'relative overflow-hidden flex flex-col justify-between p-4 sm:p-5 rounded-2xl zalisk-surface zalisk-surface-interactive',
        className
      )}
    >
      {/* Subtle architectural light accent on top edge */}
      <span
        aria-hidden="true"
        className={cn('absolute inset-x-4 top-0 h-[2px] rounded-b-full', accentStripClasses[tone])}
      />

      <div className="flex items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          {icon && (
            <span
              className={cn(
                'w-8 h-8 rounded-xl flex items-center justify-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)]',
                iconAccentClasses[tone]
              )}
            >
              {icon}
            </span>
          )}
          <span className="text-[12.5px] font-medium text-slate-600 truncate">{label}</span>
        </div>
        {trend && (
          <span
            className={cn(
              'text-[11px] font-semibold px-2 py-0.5 rounded-full shrink-0',
              trend.isNeutral
                ? 'bg-[#F4F3EE] text-slate-600 border border-[#0D1B3D]/6'
                : trend.isPositive
                ? 'bg-emerald-50/90 text-[#15803D] border border-emerald-200/60'
                : 'bg-amber-50/90 text-amber-800 border border-amber-200/70'
            )}
          >
            {trend.value}
          </span>
        )}
      </div>

      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <span className="text-[30px] sm:text-[32px] font-bold text-[#0D1B3D] zalisk-kpi-numeral">
          {value}
        </span>
        {subtext && (
          <span className="text-[11.5px] font-medium text-slate-400 truncate">{subtext}</span>
        )}
      </div>
    </div>
  );
};
