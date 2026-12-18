import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

const DEFAULT_MODEL = "claude-3-5-sonnet-latest";
const ANTHROPIC_VERSION = "2023-06-01";

interface MessagesResponse {
  model?: string;
  content?: Array<{ type?: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export const anthropicAdapter: LlmAdapter = {
  provider: "anthropic",

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!request.apiKey) {
      throw new Error("Anthropic API key is missing");
    }

    const model = request.model ?? DEFAULT_MODEL;
    const provider = request.provider ?? "anthropic";

    // Anthropic requires strictly alternating roles starting with user.
    // Coalesce consecutive same-role turns and fold any leading assistant
    // turn(s) into the first user turn instead of letting the API 400.
    const coalesced: Array<{ role: string; content: string }> = [];
    for (const m of request.messages) {
      const last = coalesced[coalesced.length - 1];
      if (last && last.role === m.role) last.content = `${last.content}\n${m.content}`;
      else coalesced.push({ role: m.role, content: m.content });
    }
    while (coalesced.length > 1 && coalesced[0]!.role === "assistant") {
      const first = coalesced.shift()!;
      coalesced[0]!.content = `${first.content}\n${coalesced[0]!.content}`;
    }
    if (coalesced.length === 1 && coalesced[0]!.role === "assistant") coalesced[0]!.role = "user";

    const data = await postLlmJson<MessagesResponse>(provider, request.baseUrl, "/v1/messages", {
        "x-api-key": request.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      }, {
        model,
        max_tokens: request.maxTokens ?? 600,
        temperature: request.temperature ?? 0.3,
        system: request.system,
        messages: coalesced,
      }, 15_000, request.signal);
    const text = data.content
      ?.filter((part) => part.type === "text" && part.text)
      .map((part) => part.text)
      .join("");

    if (!text) {
      throw new Error("Anthropic returned an empty completion");
    }

    return {
      text, provider, model: data.model ?? model,
      usage: data.usage ? { promptTokens: data.usage.input_tokens, completionTokens: data.usage.output_tokens, totalTokens: (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0) } : undefined,
    };
  },
};
