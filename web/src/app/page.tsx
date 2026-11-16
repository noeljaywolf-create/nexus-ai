"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getStoredAuth } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    const auth = getStoredAuth();
    router.replace(auth?.accessToken ? "/dashboard" : "/login");
  }, [router]);
  return <div className="flex min-h-screen items-center justify-center text-slate-500">Loading NEXUS AI…</div>;
}
