"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";

export default function Home() {
  const router = useRouter();
  const { auth, ready } = useAuth();
  useEffect(() => {
    if (ready) router.replace(auth ? "/dashboard" : "/login");
  }, [auth, ready, router]);
  return <div role="status" aria-live="polite" className="flex min-h-screen items-center justify-center text-slate-500">Loading NEXUS AI…</div>;
}
