import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

const DEFAULT_MODEL = "gpt-4o-mini";

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export const openAiAdapter: LlmAdapter = {
  provider: "openai",

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!request.apiKey) {
      throw new Error("OpenAI API key is missing");
    }

    const model = request.model ?? DEFAULT_MODEL;
    // Catalogue provider id (groq/openrouter/...) drives allowlists + attribution,
    // not the shared OpenAI-compatible kind.
    const provider = request.provider ?? "openai";

    const data = await postLlmJson<ChatCompletionResponse>(provider, request.baseUrl, "/v1/chat/completions",
      { authorization: `Bearer ${request.apiKey}` }, {
        model,
        temperature: request.temperature ?? 0.3,
        max_tokens: request.maxTokens ?? 600,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: request.system },
          ...request.messages,
        ],
      }, 15_000, request.signal);
    const text = data.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error("OpenAI returned an empty completion");
    }

    return {
      text, provider, model: data.model ?? model,
      usage: data.usage ? { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens, totalTokens: data.usage.total_tokens } : undefined,
    };
  },
};
