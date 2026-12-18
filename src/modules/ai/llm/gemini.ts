import type { LlmAdapter, LlmRequest, LlmResult } from "./types.js";
import { postLlmJson } from "./safe-http.js";

const DEFAULT_MODEL = "gemini-3.8-flash";

interface GenerateContentResponse {
  modelVersion?: string;
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
}

export const geminiAdapter: LlmAdapter = {
  provider: "gemini",

  async complete(request: LlmRequest): Promise<LlmResult> {
    if (!request.apiKey) {
      throw new Error("Gemini API key is missing");
    }

    const model = request.model ?? DEFAULT_MODEL;
    if (!/^[a-zA-Z0-9._-]{1,120}$/.test(model)) {
      throw new Error("Gemini model name is invalid");
    }

    const provider = request.provider ?? "gemini";
    const data = await postLlmJson<GenerateContentResponse>(
      provider,
      request.baseUrl,
      `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": request.apiKey },
      {
        systemInstruction: { parts: [{ text: request.system }] },
        contents: request.messages.map((message) => ({
          role: message.role === "assistant" ? "model" : "user",
          parts: [{ text: message.content }],
        })),
        generationConfig: {
          temperature: request.temperature ?? 0.3,
          maxOutputTokens: request.maxTokens ?? 600,
          responseMimeType: "application/json",
        },
      },
      15_000,
      request.signal,
    );

    const text = data.candidates
      ?.flatMap((candidate) => candidate.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();

    if (!text) {
      throw new Error("Gemini returned an empty completion");
    }

    return {
      text, provider, model: data.modelVersion ?? model,
      usage: data.usageMetadata ? { promptTokens: data.usageMetadata.promptTokenCount, completionTokens: data.usageMetadata.candidatesTokenCount, totalTokens: data.usageMetadata.totalTokenCount } : undefined,
    };
  },
};
