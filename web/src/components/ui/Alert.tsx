import { type HTMLAttributes, type ReactNode } from "react";

export type AlertVariant = "error" | "success" | "warning" | "info";

const variantStyles: Record<AlertVariant, string> = {
  error: "border-red-200 bg-red-50 text-red-800",
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  info: "border-teal-200 bg-teal-50 text-teal-800",
};

const dismissStyles: Record<AlertVariant, string> = {
  error: "text-red-600 hover:bg-red-100 focus-visible:outline-red-600",
  success: "text-emerald-600 hover:bg-emerald-100 focus-visible:outline-emerald-600",
  warning: "text-amber-600 hover:bg-amber-100 focus-visible:outline-amber-600",
  info: "text-teal-600 hover:bg-teal-100 focus-visible:outline-teal-600",
};

export interface AlertProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  variant?: AlertVariant;
  title?: ReactNode;
  children?: ReactNode;
  dismissible?: boolean;
  onDismiss?: () => void;
  action?: ReactNode;
}

export function Alert({
  variant = "info",
  title,
  children,
  dismissible = false,
  onDismiss,
  action,
  className = "",
  ...props
}: AlertProps) {
  const role = variant === "error" || variant === "warning" ? "alert" : "status";
  const live = role === "alert" ? "assertive" : "polite";

  return (
    <div
      role={role}
      aria-live={live}
      aria-atomic="true"
      className={`relative rounded-xl border px-4 py-3 text-sm ${variantStyles[variant]} ${className}`.trim()}
      {...props}
    >
      <div className="flex gap-3">
        <div className="min-w-0 flex-1">
          {title ? <p className="font-semibold">{title}</p> : null}
          {children ? <div className={title ? "mt-1" : ""}>{children}</div> : null}
          {action ? <div className="mt-3">{action}</div> : null}
        </div>
        {dismissible ? (
          <button
            type="button"
            aria-label="Dismiss"
            onClick={onDismiss}
            className={`-mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg focus-visible:outline focus-visible:outline-2 ${dismissStyles[variant]}`}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        ) : null}
      </div>
    </div>
  );
}
