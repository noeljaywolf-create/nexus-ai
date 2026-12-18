import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

interface OllamaChatResponse {
  model?: string;
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
}

/**
 * Local Ollama adapter. Needs no API key; `baseUrl` points at the Ollama
 * daemon (default http://127.0.0.1:11434).
 */
export const ollamaAdapter: LlmAdapter = {
  provider: "ollama",

  async complete(request: LlmRequest): Promise<LlmResult> {
    const model = request.model?.trim();
    if (!model) throw new Error("Ollama model name is missing. Select an installed model in Settings.");

    const provider = request.provider ?? "ollama";
    const data = await postLlmJson<OllamaChatResponse>(provider, request.baseUrl, "/api/chat", {}, {
        model,
        stream: false,
        format: "json",
        // Keep the model resident so repeat calls don't pay cold-load latency
        // against the 60s request timeout (local single-tenant-host tradeoff).
        keep_alive: "30m",
        options: { temperature: request.temperature ?? 0.3, num_predict: request.maxTokens ?? 600 },
        messages: [
          { role: "system", content: request.system },
          ...request.messages,
        ],
      }, 60_000, request.signal);
    const text = data.message?.content;
    if (!text) {
      throw new Error("Ollama returned an empty completion");
    }

    return {
      text, provider, model: data.model ?? model,
      usage: (data.prompt_eval_count != null || data.eval_count != null)
        ? { promptTokens: data.prompt_eval_count, completionTokens: data.eval_count, totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0) }
        : undefined,
    };
  },
};
