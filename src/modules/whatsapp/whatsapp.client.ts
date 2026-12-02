import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";

export interface SendTextInput {
  phoneNumberId: string;
  accessToken: string;
  /** Recipient in international format without "+" (WhatsApp wa_id). */
  to: string;
  text: string;
  callbackData?: string | undefined;
  sendMode?: 'log' | 'live';
}

export type WhatsAppMediaType = "image" | "audio" | "video" | "document";

export interface SendMediaInput {
  sendMode?: 'log' | 'live';
  phoneNumberId: string;
  accessToken: string;
  to: string;
  type: WhatsAppMediaType;
  /** Public HTTPS URL. Meta downloads it server-side. */
  link: string;
  caption?: string | null | undefined;
  filename?: string | null | undefined;
  callbackData?: string | undefined;
}

export interface SendTemplateInput {
  sendMode?: 'log' | 'live';
  phoneNumberId: string;
  accessToken: string;
  to: string;
  name: string;
  languageCode: string;
  components?: Record<string, unknown>[] | undefined;
  callbackData?: string | undefined;
}

export interface SendResult {
  providerMessageId: string;
  mode: "log" | "live";
}

interface GraphMessageResponse {
  messages?: Array<{ id?: string }>;
}

export class WhatsAppSendError extends Error {
  constructor(message: string, public readonly outcome: "retry" | "failed" | "unknown") {
    super(message);
    this.name = "WhatsAppSendError";
  }
}

function logModeSummary(kind: string, input: { phoneNumberId: string; to: string; sendMode?: 'log' | 'live' }): void {
  if (env.WHATSAPP_SEND_MODE !== "log" && input.sendMode !== "log") return;
  console.log(`[whatsapp:log] kind=${kind}`);
}

async function postMessage(
  phoneNumberId: string,
  accessToken: string,
  payload: Record<string, unknown>,
  mode: 'log' | 'live' = env.WHATSAPP_SEND_MODE,
): Promise<SendResult> {
  // The environment is a hard kill switch: a stale per-workspace live setting
  // must never turn a log-mode demo into a real provider call.
  if (env.WHATSAPP_SEND_MODE === "log" || mode === "log") {
    return { providerMessageId: `log_${randomUUID()}`, mode: "log" };
  }

  const baseUrl = env.WHATSAPP_GRAPH_URL.replace(/\/+$/, "");
  const url = `${baseUrl}/${env.WHATSAPP_API_VERSION}/${phoneNumberId}/messages`;

  let response: Response;
  try {
    response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
    });
  } catch {
    // A connection error/timeout does not prove that Meta rejected the send.
    throw new WhatsAppSendError("WhatsApp send outcome is unknown (transport error)", "unknown");
  }

  if (!response.ok) {
    // Only an explicit rate-limit rejection is automatically retried. A 5xx
    // can be returned after acceptance; do not risk a duplicate by retrying it.
    const outcome = response.status === 429 ? "retry" : response.status >= 500 ? "unknown" : "failed";
    throw new WhatsAppSendError(`WhatsApp send returned HTTP ${response.status}`, outcome);
  }

  let data: GraphMessageResponse;
  try {
    data = (await response.json()) as GraphMessageResponse;
  } catch {
    throw new WhatsAppSendError("WhatsApp acceptance response was unreadable", "unknown");
  }
  const providerMessageId = data.messages?.[0]?.id;
  if (typeof providerMessageId !== "string" || !providerMessageId) {
    throw new WhatsAppSendError("WhatsApp send returned no message id", "unknown");
  }

  return { providerMessageId, mode: "live" };
}

/**
 * Sends a plain text WhatsApp message through Meta's Cloud API.
 *
 * WHATSAPP_SEND_MODE=log (the default) records the intent and returns a
 * synthetic id without touching the network — safe for development,
 * CI, and demos. Set it to "live" to call Meta for real.
 */
export async function sendWhatsAppText(
  input: SendTextInput,
): Promise<SendResult> {
  logModeSummary("text", input);
  return postMessage(input.phoneNumberId, input.accessToken, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: "text",
    ...(input.callbackData ? { biz_opaque_callback_data: input.callbackData } : {}),
    text: { body: input.text, preview_url: false },
  }, input.sendMode);
}

export async function sendWhatsAppMedia(
  input: SendMediaInput,
): Promise<SendResult> {
  logModeSummary(input.type, input);

  const media: Record<string, unknown> = { link: input.link };
  if (input.caption && input.type !== "audio") {
    media.caption = input.caption;
  }
  if (input.filename && input.type === "document") {
    media.filename = input.filename;
  }

  return postMessage(input.phoneNumberId, input.accessToken, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: input.type,
    ...(input.callbackData ? { biz_opaque_callback_data: input.callbackData } : {}),
    [input.type]: media,
  }, input.sendMode);
}

export async function sendWhatsAppTemplate(
  input: SendTemplateInput,
): Promise<SendResult> {
  logModeSummary("template", input);

  const template: Record<string, unknown> = {
    name: input.name,
    language: { code: input.languageCode },
  };
  if (input.components && input.components.length > 0) {
    template.components = input.components;
  }

  return postMessage(input.phoneNumberId, input.accessToken, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: input.to,
    type: "template",
    ...(input.callbackData ? { biz_opaque_callback_data: input.callbackData } : {}),
    template,
  }, input.sendMode);
}
