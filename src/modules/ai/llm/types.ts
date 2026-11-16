export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  model?: string | null;
  apiKey?: string | null;
  baseUrl?: string | null;
  temperature?: number;
  maxTokens?: number;
}

export interface LlmResult {
  text: string;
  provider: string;
  model: string;
}

export interface LlmAdapter {
  readonly provider: string;
  complete(request: LlmRequest): Promise<LlmResult>;
}
