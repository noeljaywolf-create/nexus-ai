"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { Alert, LoadingState, PageHeader } from "@/components/ui";

type ToolResult = { name: string; ok: boolean; error?: string };
type Answer = {
  mode: "ai_verified" | "retrieved" | "unavailable";
  answer: string;
  tools: ToolResult[];
  facts: string[];
  note?: string;
  provider?: string;
  model?: string | null;
  generatedAt: string;
};

const examples = [
  "How is my business performing this month?",
  "How many people visited my website?",
  "Are there broken links on my website?",
  "Which customers need follow-ups?",
  "Are all my integrations working?",
  "What problems require my attention?",
];

function getErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : "The request failed. Try again.";
}

export default function AssistantPage() {
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);

  const ask = async (text: string) => {
    const q = text.trim();
    if (q.length < 3 || asking) return;
    setAsking(true);
    setError(null);
    try {
      setAnswer(await api<Answer>("/ai/assistant", { method: "POST", body: JSON.stringify({ question: q }) }));
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setAsking(false);
    }
  };

  const badge = answer?.mode === "ai_verified"
    ? { label: `AI explanation · numbers verified${answer.provider ? ` · ${answer.provider}${answer.model ? ` / ${answer.model}` : ""}` : ""}`, className: "bg-emerald-100 text-emerald-800" }
    : answer?.mode === "retrieved"
      ? { label: "Retrieved data only (no AI text shown)", className: "bg-slate-200 text-slate-700" }
      : { label: "Unavailable", className: "bg-amber-100 text-amber-800" };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        title="NEXUS assistant"
        description="Ask about your business. Answers use only data from this workspace that your role can access; unavailable sources are stated, never invented."
      />
      <form className="card flex flex-col gap-2 p-4 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void ask(question); }}>
        <input
          className="input flex-1"
          value={question}
          maxLength={1000}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. Which advertisements are generating actual customers?"
          aria-label="Ask the NEXUS assistant a question"
        />
        <button className="btn-primary" type="submit" disabled={asking || question.trim().length < 3}>{asking ? "Thinking…" : "Ask"}</button>
      </form>
      <div className="flex flex-wrap gap-2">
        {examples.map((example) => (
          <button key={example} type="button" className="rounded-full border bg-white px-3 py-1.5 text-xs text-slate-700 shadow-sm transition hover:border-emerald-300 hover:text-emerald-800" onClick={() => { setQuestion(example); void ask(example); }}>
            {example}
          </button>
        ))}
      </div>
      {error && <Alert variant="error">{error}</Alert>}
      {asking && <div className="card p-4"><LoadingState label="Retrieving your workspace data and preparing an answer…" /></div>}
      {answer && !asking && (
        <section className="card space-y-3 p-5" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${badge.className}`}>{badge.label}</span>
            <span className="text-xs text-slate-500">{new Date(answer.generatedAt).toLocaleString()}</span>
          </div>
          <p className="whitespace-pre-line text-sm leading-relaxed text-slate-800">{answer.answer}</p>
          {answer.note && <p className="text-xs text-slate-600">{answer.note}</p>}
          {answer.tools.length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-xs">
              {answer.tools.map((tool) => (
                <span key={tool.name} className={`rounded-full px-2 py-0.5 font-medium ${tool.ok ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
                  {tool.ok ? "✓" : "!"} {tool.name}{!tool.ok && tool.error ? ` · ${tool.error.slice(0, 80)}` : ""}
                </span>
              ))}
            </div>
          )}
          {answer.facts.length > 0 && (
            <details className="text-xs text-slate-600">
              <summary className="cursor-pointer font-semibold text-slate-700">Retrieved facts ({answer.facts.length})</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">{answer.facts.map((fact, i) => <li key={i} className="break-words">{fact}</li>)}</ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
