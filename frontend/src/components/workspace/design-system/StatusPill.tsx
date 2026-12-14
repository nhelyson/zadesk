'use client';

import React from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

interface StatusPillProps {
  status:
    | 'ONLINE'
    | 'BUSY'
    | 'AWAY'
    | 'OFFLINE'
    | 'ASSIGNED'
    | 'RESOLVED'
    | 'OPEN'
    | 'URGENT'
    | 'WAITING_CUSTOMER'
    | 'WAITING_AGENT'
    | 'CLOSED'
    | 'IN_PROGRESS'
    | 'IN_AGENCY'
    | (string & {});
  label?: string;
  pulse?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

export const StatusPill: React.FC<StatusPillProps> = ({
  status,
  label,
  size = 'md',
  className,
}) => {
  const config = {
    ONLINE: {
      text: 'text-[#0D1B3D]',
      dot: 'bg-[#16A34A]',
      defaultLabel: 'En ligne',
      urgent: false,
    },
    BUSY: {
      text: 'text-slate-700',
      dot: 'bg-amber-500',
      defaultLabel: 'Occupé',
      urgent: false,
    },
    AWAY: {
      text: 'text-slate-500',
      dot: 'bg-slate-400',
      defaultLabel: 'Absent',
      urgent: false,
    },
    OFFLINE: {
      text: 'text-slate-500',
      dot: 'bg-slate-300',
      defaultLabel: 'Hors ligne',
      urgent: false,
    },
    ASSIGNED: {
      text: 'text-[#0D1B3D]',
      dot: 'bg-[#0D1B3D]',
      defaultLabel: 'Assigné',
      urgent: false,
    },
    RESOLVED: {
      text: 'text-slate-700',
      dot: 'bg-[#16A34A]',
      defaultLabel: 'Résolu',
      urgent: false,
    },
    CLOSED: {
      text: 'text-slate-500',
      dot: 'bg-slate-400',
      defaultLabel: 'Clôturé',
      urgent: false,
    },
    WAITING_CUSTOMER: {
      text: 'text-amber-800',
      dot: 'bg-amber-500',
      defaultLabel: 'Attente client',
      urgent: false,
    },
    WAITING_AGENT: {
      text: 'text-amber-800',
      dot: 'bg-amber-500',
      defaultLabel: 'À assigner',
      urgent: false,
    },
    IN_PROGRESS: {
      text: 'text-[#0D1B3D]',
      dot: 'bg-[#0D1B3D]',
      defaultLabel: 'En cours',
      urgent: false,
    },
    OPEN: {
      text: 'text-[#0D1B3D]',
      dot: 'bg-[#0D1B3D]',
      defaultLabel: 'Ouvert',
      urgent: false,
    },
    URGENT: {
      text: 'text-rose-700 font-semibold',
      dot: 'bg-rose-600',
      defaultLabel: 'Urgent',
      urgent: true,
    },
  }[status as string] || {
    text: 'text-slate-600',
    dot: 'bg-slate-400',
    defaultLabel: status,
    urgent: false,
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 font-medium shrink-0 whitespace-nowrap',
        size === 'sm' ? 'text-[11.5px]' : 'text-xs',
        config.urgent && 'px-1.5 py-0.5 rounded bg-rose-50/90',
        config.text,
        className
      )}
    >
      <span className={cn('inline-block rounded-full h-1.5 w-1.5 shrink-0', config.dot)} />
      <span>{label || config.defaultLabel}</span>
    </span>
  );
};
