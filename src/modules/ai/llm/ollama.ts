import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

const DEFAULT_MODEL = "llama3.1";

interface OllamaChatResponse {
  model?: string;
  message?: { content?: string };
}

/**
 * Local Ollama adapter. Needs no API key; `baseUrl` points at the Ollama
 * daemon (default http://127.0.0.1:11434).
 */
export const ollamaAdapter: LlmAdapter = {
  provider: "ollama",

  async complete(request: LlmRequest): Promise<LlmResult> {
    const model = request.model ?? DEFAULT_MODEL;

    const data = await postLlmJson<OllamaChatResponse>("ollama", request.baseUrl, "/api/chat", {}, {
        model,
        stream: false,
        format: "json",
        options: { temperature: request.temperature ?? 0.3 },
        messages: [
          { role: "system", content: request.system },
          ...request.messages,
        ],
      }, 30_000);
    const text = data.message?.content;
    if (!text) {
      throw new Error("Ollama returned an empty completion");
    }

    return { text, provider: "ollama", model: data.model ?? model };
  },
};
