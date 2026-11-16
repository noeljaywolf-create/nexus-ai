import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

const DEFAULT_MODEL = "claude-3-5-sonnet-latest";
const ANTHROPIC_VERSION = "2023-06-01";

interface MessagesResponse {
  model?: string;
  content?: Array<{ type?: string; text?: string }>;
}

export const anthropicAdapter: LlmAdapter = {
  provider: "anthropic",

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!request.apiKey) {
      throw new Error("Anthropic API key is missing");
    }

    const model = request.model ?? DEFAULT_MODEL;

    const data = await postLlmJson<MessagesResponse>("anthropic", request.baseUrl, "/v1/messages", {
        "x-api-key": request.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      }, {
        model,
        max_tokens: request.maxTokens ?? 600,
        temperature: request.temperature ?? 0.3,
        system: request.system,
        messages: request.messages,
      }, 15_000);
    const text = data.content
      ?.filter((part) => part.type === "text" && part.text)
      .map((part) => part.text)
      .join("");

    if (!text) {
      throw new Error("Anthropic returned an empty completion");
    }

    return { text, provider: "anthropic", model: data.model ?? model };
  },
};
