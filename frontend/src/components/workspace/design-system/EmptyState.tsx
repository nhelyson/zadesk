"use client";

import React from "react";
import { LucideIcon } from "lucide-react";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  className,
}) => {
  return (
    <div
      className={cn(
        "relative rounded-lg border border-[#E5E4DF] bg-white p-7 sm:p-9 text-center flex flex-col items-center justify-center",
        className
      )}
    >
      {Icon && (
        <div className="w-9 h-9 rounded-lg bg-[#F5F4F0] border border-[#E5E4DF] flex items-center justify-center text-slate-500 mb-3 shrink-0">
          <Icon className="w-4 h-4" />
        </div>
      )}

      <h4 className="text-[13.5px] font-semibold text-[#0D1B3D] tracking-tight mb-1">
        {title}
      </h4>
      <p className="text-xs text-slate-500 max-w-md leading-relaxed mb-3.5">
        {description}
      </p>

      {action && <div className="mt-0.5">{action}</div>}
    </div>
  );
};
