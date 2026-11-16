import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

const DEFAULT_MODEL = "gpt-4o-mini";

interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{ message?: { content?: string } }>;
}

export const openAiAdapter: LlmAdapter = {
  provider: "openai",

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!request.apiKey) {
      throw new Error("OpenAI API key is missing");
    }

    const model = request.model ?? DEFAULT_MODEL;

    const data = await postLlmJson<ChatCompletionResponse>("openai", request.baseUrl, "/v1/chat/completions",
      { authorization: `Bearer ${request.apiKey}` }, {
        model,
        temperature: request.temperature ?? 0.3,
        max_tokens: request.maxTokens ?? 600,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: request.system },
          ...request.messages,
        ],
      }, 15_000);
    const text = data.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error("OpenAI returned an empty completion");
    }

    return { text, provider: "openai", model: data.model ?? model };
  },
};
