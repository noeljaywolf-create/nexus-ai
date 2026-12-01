"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, type AlertVariant } from "./Alert";

export interface ToastOptions {
  variant?: AlertVariant;
  title?: ReactNode;
  description?: ReactNode;
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
}

interface ToastContextValue {
  toast: (options: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within a ToastProvider");
  return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((options: ToastOptions) => {
    const id = ++idRef.current;
    setItems((prev) => [...prev, { ...options, id }]);
    const duration = options.duration ?? 5000;
    if (duration > 0) window.setTimeout(() => dismiss(id), duration);
    return id;
  }, [dismiss]);

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-label="Notifications"
        className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex flex-col items-end gap-2 p-4 sm:inset-x-auto sm:right-0 sm:w-full sm:max-w-sm"
      >
        {items.map((item) => (
          <div key={item.id} className="pointer-events-auto w-full shadow-lg">
            <Alert
              variant={item.variant ?? "info"}
              title={item.title}
              dismissible
              onDismiss={() => dismiss(item.id)}
            >
              {item.description}
            </Alert>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
