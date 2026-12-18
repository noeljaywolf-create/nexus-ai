import Link from "next/link";
import { AppIcon, type AppIconName } from "@/components/app-icon";

export function displayStatus(value: string) {
  return ({
    opted_in: "Opted in", opted_out: "Opted out", needs_reply: "Needs reply", unknown: "Unknown",
    recorded: "Recorded only · not delivered",
  } as Record<string, string>)[value] ?? value.replace(/_/g, " ").replace(/^./, char => char.toUpperCase());
}

export function Status({ value, tone }: { value: string; tone?: "wa" | "attention" | "ai" | "neutral" }) {
  const variant = tone ?? (["failed", "pending", "handoff", "opted_out", "recorded"].includes(value) ? "attention" : "neutral");
  return <span className={`ws-status ws-status-${variant}`}><span aria-hidden="true" />{displayStatus(value)}</span>;
}

export function Avatar({ name, size = "" }: { name: string; size?: "large" | "" }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const variant = Array.from(name).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
  return <span aria-hidden="true" className={`ws-avatar ws-avatar-${variant} ${size ? "ws-avatar-large" : ""}`}>{initials}</span>;
}

export function Channel({ label = true }: { label?: boolean }) {
  return <span className="ws-channel"><AppIcon name="inbox" />{label && "WhatsApp"}{!label && <span className="sr-only">WhatsApp</span>}</span>;
}

export function ErrorState({ error, retry }: { error: string; retry?: () => void }) {
  return <div className="ws-error" role="alert"><span>{error}</span>{retry && <button type="button" className="ws-control" onClick={retry}>Try again</button>}</div>;
}

export function apiError(error: unknown) {
  if (error instanceof Error && "status" in error && error.status === 403) return `Access restricted. ${error.message}`;
  return error instanceof Error ? error.message : "The request failed. Try again.";
}

/**
 * Unified empty state: what belongs here + a single next action.
 * The action is optional and must point at a real route the caller owns —
 * never render an action that implies data or delivery that does not exist.
 */
export function Empty({ title, description, icon = "inbox", actionHref, actionLabel, onAction }: { title: string; description: string; icon?: AppIconName; actionHref?: string; actionLabel?: string; onAction?: () => void }) {
  return <div className="ws-empty"><AppIcon name={icon} /><strong>{title}</strong><p>{description}</p>
    {onAction && actionLabel && <button type="button" className="ws-control ws-empty-action" onClick={onAction}>{actionLabel}</button>}
    {!onAction && actionHref && actionLabel && <Link href={actionHref} className="ws-control ws-empty-action">{actionLabel}</Link>}</div>;
}

export function Time({ date, short }: { date: string; short?: boolean }) {
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return <time dateTime={date}>{date || "—"}</time>;
  const today = new Date().toDateString() === value.toDateString();
  return <time dateTime={date} title={value.toLocaleString()}>{short
    ? today ? value.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
      : value.toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : value.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>;
}

export function explicitMoney(totalCents: number | string, currency: string) {
  try {
    const cents = typeof totalCents === "number" ? BigInt(Math.trunc(totalCents)) : BigInt(totalCents);
    const scale = BigInt(100);
    const sign = cents < BigInt(0) ? "-" : "";
    const abs = cents < BigInt(0) ? -cents : cents;
    const whole = new Intl.NumberFormat().format(abs / scale);
    return `${sign}${currency} ${whole}.${(abs % scale).toString().padStart(2, "0")}`;
  } catch {
    return `${currency} ${totalCents}`;
  }
}
