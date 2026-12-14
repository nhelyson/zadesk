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
  className,
}) => {
  return (
    <div
      className={cn(
        'flex flex-col justify-between p-3.5 rounded-lg bg-white border border-[#E5E4DF] transition-colors',
        className
      )}
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-1.5 min-w-0">
          {icon && <span className="text-slate-400 shrink-0">{icon}</span>}
          <span className="text-[11.5px] font-medium text-slate-500 truncate">{label}</span>
        </div>
        {trend && (
          <span
            className={cn(
              'text-[11px] font-medium tabular-nums shrink-0',
              trend.isNeutral
                ? 'text-slate-500'
                : trend.isPositive
                ? 'text-[#15803D]'
                : 'text-amber-700'
            )}
          >
            {trend.value}
          </span>
        )}
      </div>

      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <span
          className={cn(
            'text-[22px] sm:text-[24px] font-semibold font-display zalisk-kpi-numeral',
            tone === 'champagne'
              ? 'text-amber-700'
              : tone === 'forest'
              ? 'text-[#15803D]'
              : 'text-[#0D1B3D]'
          )}
        >
          {value}
        </span>
        {subtext && (
          <span className="text-[11px] text-slate-400 truncate tabular-nums">{subtext}</span>
        )}
      </div>
    </div>
  );
};
