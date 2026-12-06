"use client";

import React from "react";
import { motion, HTMLMotionProps } from "motion/react";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...inputs: any[]) {
  return twMerge(clsx(inputs));
}

interface PressableProps extends HTMLMotionProps<"button"> {
  variant?: "primary" | "secondary" | "ghost" | "dark" | "outline" | "danger";
  size?: "sm" | "md" | "lg";
  children: React.ReactNode;
}

export const Pressable = React.forwardRef<HTMLButtonElement, PressableProps>(
  (
    {
      className,
      variant = "secondary",
      size = "md",
      disabled,
      children,
      ...props
    },
    ref
  ) => {
    return (
      <motion.button
        ref={ref}
        disabled={disabled}
        whileTap={disabled ? undefined : { scale: 0.97 }}
        transition={{ type: "spring", stiffness: 520, damping: 32 }}
        style={{
          WebkitTapHighlightColor: "transparent",
          touchAction: "manipulation",
          userSelect: "none",
        }}
        className={cn(
          "inline-flex items-center justify-center font-semibold rounded-xl transition-all duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D1B3D]/30 focus-visible:ring-offset-1",
          // Sizes
          size === "sm" && "text-xs px-3 h-8 gap-1.5",
          size === "md" && "text-xs px-3.5 h-9 gap-1.5",
          size === "lg" && "text-[13px] px-4.5 h-10 gap-2",

          // Variants — Apple tactile elevation + Zalisk Midnight Navy craft
          variant === "primary" &&
            "bg-[#0D1B3D] text-white hover:bg-[#152C61] border border-[#0D1B3D] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_8px_-2px_rgba(13,27,61,0.34)] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_16px_-4px_rgba(13,27,61,0.38)]",
          variant === "secondary" &&
            "bg-white/95 text-[#0D1B3D] border border-[#0D1B3D]/10 shadow-[0_1px_2px_rgba(13,27,61,0.05),inset_0_1px_0_rgba(255,255,255,0.9)] hover:bg-white hover:border-[#0D1B3D]/18",
          variant === "ghost" &&
            "bg-transparent text-slate-600 hover:bg-[#0D1B3D]/5 hover:text-[#0D1B3D]",
          variant === "dark" &&
            "bg-[#0D1B3D] text-white hover:bg-[#152C61] border border-[#0D1B3D] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_8px_-2px_rgba(13,27,61,0.34)]",
          variant === "outline" &&
            "bg-transparent text-[#0D1B3D] border border-[#0D1B3D]/14 hover:bg-white/70",
          variant === "danger" &&
            "bg-rose-600 text-white hover:bg-rose-700 border border-rose-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_8px_-2px_rgba(225,29,72,0.34)]",

          className
        )}
        {...props}
      >
        {children}
      </motion.button>
    );
  }
);

Pressable.displayName = "Pressable";
