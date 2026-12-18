import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { ToastProvider } from "@/components/ui/toast";
import { InteractiveBg } from "@/components/interactive-bg";
import { NavigationProgress } from "@/components/navigation-progress";

export const metadata: Metadata = {
  title: "NEXUS AI",
  description: "AI-powered CRM, marketing, and conversations for your business",
};

// Applies the saved theme before first paint (no flash). Kept tiny and inline.
const themeBootScript = `try{var t=localStorage.getItem('nexus-theme');var d=t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeBootScript }} /></head>
      <body className="min-h-screen antialiased">
        <InteractiveBg />
        <NavigationProgress />
        <AuthProvider>
          <ToastProvider><div className="relative z-10">{children}</div></ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
