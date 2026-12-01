import type { ReactNode, SVGProps } from "react";

export type AppIconName =
  | "dashboard"
  | "inbox"
  | "approvals"
  | "campaigns"
  | "contacts"
  | "orders"
  | "sales"
  | "inventory"
  | "content"
  | "ads"
  | "analysis"
  | "learning"
  | "intelligence"
  | "settings";

const shapes: Record<AppIconName, ReactNode> = {
  dashboard: <><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="11" width="7" height="10" rx="1.5" /><rect x="3" y="14" width="8" height="7" rx="1.5" /></>,
  inbox: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 13h4l2 3h6l2-3h4" /></>,
  approvals: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16.5 9" /></>,
  campaigns: <><path d="M3 11v2a2 2 0 0 0 2 2h2l9 4V5l-9 4H5a2 2 0 0 0-2 2Z" /><path d="M7 15.2 9 21h4l-2.2-4.8M16 9l4-2v10l-4-2" /></>,
  contacts: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20v-1.5A4.5 4.5 0 0 1 7 14h4a4.5 4.5 0 0 1 4.5 4.5V20" /><path d="M16 4.8a3.5 3.5 0 0 1 0 6.5M18 14.3a4.5 4.5 0 0 1 3.5 4.4V20" /></>,
  orders: <><path d="M6 3h12v18l-3-1.8L12 21l-3-1.8L6 21V3Z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  sales: <><path d="M3 17l6-6 4 4 7-7" /><path d="M14 4h6v6" /><path d="M21 21H3" /></>,
  inventory: <><path d="M21 8.5 12 3 3 8.5 12 14l9-5.5Z" /><path d="M3 8.5v7L12 21l9-5.5v-7" /><path d="M12 14v7" /><path d="M7.5 5.75 16.5 11.25" /></>,
  content: <><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7" /><path d="M13 3v6h6" /><path d="M13 3 19 9" /><path d="m14 17 4.8-4.8a1.8 1.8 0 0 1 2.5 2.5L16.5 20.5 13 21l.5-3.5Z" /></>,
  ads: <><path d="M3 3v18h18" /><path d="m7 14 4-4 3 3 6-7" /><path d="M16 6h4v4" /></>,
  analysis: <><path d="M3 3v18h18" /><rect x="7" y="12" width="3" height="6" rx="1" /><rect x="12" y="9" width="3" height="9" rx="1" /><rect x="17" y="6" width="3" height="12" rx="1" /></>,
  learning: <><path d="M9 18h6" /><path d="M10 22h4" /><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V18h6v-1.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2Z" /></>,
  intelligence: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /><path d="M11 8v6M8 11h6" /></>,
  settings: <><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" /><path d="m19.4 15 .1.1a1.8 1.8 0 0 1-2.5 2.5l-.1-.1a1.8 1.8 0 0 0-3 .9v.2a1.8 1.8 0 0 1-3.6 0v-.2a1.8 1.8 0 0 0-3-.9l-.1.1a1.8 1.8 0 0 1-2.5-2.5l.1-.1a1.8 1.8 0 0 0-.9-3h-.2a1.8 1.8 0 0 1 0-3.6h.2a1.8 1.8 0 0 0 .9-3l-.1-.1a1.8 1.8 0 0 1 2.5-2.5l.1.1a1.8 1.8 0 0 0 3-.9v-.2a1.8 1.8 0 0 1 3.6 0v.2a1.8 1.8 0 0 0 3 .9l.1-.1a1.8 1.8 0 0 1 2.5 2.5l-.1.1a1.8 1.8 0 0 0 .9 3h.2a1.8 1.8 0 0 1 0 3.6h-.2a1.8 1.8 0 0 0-.9 3Z" /></>,
};

type AppIconProps = Omit<SVGProps<SVGSVGElement>, "name"> & { name: AppIconName };

export function AppIcon({ name, ...props }: AppIconProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {shapes[name]}
    </svg>
  );
}
