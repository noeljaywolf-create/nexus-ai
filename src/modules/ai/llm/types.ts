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
  /** Catalogue provider id (e.g. "groq"), so allowlists/attribution use the
   *  configured provider — not the shared adapter kind ("openai"). */
  provider?: string;
  /** Caller deadline: aborting cancels the underlying HTTP request. */
  signal?: AbortSignal | undefined;
}

export interface LlmUsage {
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  totalTokens?: number | undefined;
}

export interface LlmResult {
  text: string;
  provider: string;
  model: string;
  usage?: LlmUsage | undefined;
}

export interface LlmAdapter {
  readonly provider: string;
  complete(request: LlmRequest): Promise<LlmResult>;
}
