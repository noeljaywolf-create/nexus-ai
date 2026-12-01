import { type HTMLAttributes } from "react";

export interface LoadingStateProps {
  label?: string;
  className?: string;
  size?: "sm" | "md" | "lg";
}

const sizes = {
  sm: "h-4 w-4 border-2",
  md: "h-6 w-6 border-2",
  lg: "h-10 w-10 border-[3px]",
} as const;

export function LoadingState({ label = "Loading...", className = "", size = "md" }: LoadingStateProps) {
  return (
    <div role="status" aria-live="polite" className={`flex items-center justify-center gap-3 p-6 text-sm text-slate-600 ${className}`.trim()}>
      <span
        aria-hidden="true"
        className={`inline-block animate-spin rounded-full border-slate-200 border-t-teal-700 ${sizes[size]}`}
      />
      <span>{label}</span>
    </div>
  );
}

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  lines?: number;
}

export function Skeleton({ className = "", lines = 1, ...props }: SkeletonProps) {
  return (
    <div role="status" aria-live="polite" aria-label="Loading content" className={`space-y-2 ${className}`.trim()} {...props}>
      {Array.from({ length: lines }).map((_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={`h-4 animate-pulse rounded bg-slate-200 ${i === lines - 1 && lines > 1 ? "w-2/3" : "w-full"}`}
        />
      ))}
      <span className="sr-only">Loading content</span>
    </div>
  );
}
