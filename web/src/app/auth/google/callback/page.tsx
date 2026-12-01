"use client";

import { useEffect, useState } from "react";
import { api, applyAuthResult, type AuthResult } from "@/lib/api";
import { Alert, LoadingState } from "@/components/ui";

export default function GoogleCallbackPage() {
  const [error, setError] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const handoff = params.get("handoff");
    const returnTo = params.get("returnTo") || "/dashboard";
    window.history.replaceState(null, "", "/auth/google/callback");
    if (!handoff) { setError("Missing Google sign-in response. Please try again."); return; }
    (async () => {
      try {
        const result = await api<AuthResult>("/auth/browser/google/exchange", {
          method: "POST", auth: false, org: false, body: JSON.stringify({ code: handoff }),
        });
        applyAuthResult(result);
        window.location.replace(returnTo.startsWith("/") && !returnTo.startsWith("//") && !returnTo.startsWith("/\\") ? returnTo : "/dashboard");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Google sign-in could not be completed. Please try again.");
      }
    })();
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="card w-full max-w-md space-y-4 p-8 text-center">
        {!error ? (
          <LoadingState label="Completing Google sign-in…" />
        ) : (
          <>
            <Alert variant="error">{error}</Alert>
            <a className="btn-primary inline-flex" href="/login">Back to sign in</a>
          </>
        )}
      </div>
    </main>
  );
}
