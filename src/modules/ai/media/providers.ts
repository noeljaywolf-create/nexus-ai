import { badRequest } from "../../../errors.js";
import { env } from "../../../config/env.js";
import { normalizeBaseUrl, parseBaseUrls } from "../../../config/outbound-urls.js";
import { catalogueById, PROVIDER_CATALOGUE } from "../../../config/provider-catalogue.js";

export interface MediaResult {
  kind: "image" | "video";
  url: string; // data URL or https URL
  mimeType?: string | undefined;
  provider: string;
  model?: string | null;
  metadata?: Record<string, unknown> | undefined;
}

export interface ImageGenInput {
  prompt: string;
  size?: string | undefined;
  provider: string;
  model?: string | null;
  apiKey?: string | null;
  baseUrl?: string | null;
}

export interface VideoGenInput {
  prompt: string;
  durationSeconds?: number | undefined;
  aspectRatio?: string | undefined;
  imageUrl?: string | null; // for image-to-video
  provider: string;
  model?: string | null;
  apiKey?: string | null;
  baseUrl?: string | null;
}

/**
 * Media routes go through the same operator-approved catalogue as chat:
 * tenant-supplied base URLs must exactly match a catalogue route for this
 * media kind or an operator env allowlist entry. No arbitrary fetch targets.
 */
function approvedMediaBase(provider: string, requested?: string | null, fallback?: string): string {
  const kind = provider === "runway" ? "runway" : "openai";
  const allowed = new Set<string>();
  for (const e of PROVIDER_CATALOGUE) {
    const k = e.id === "runway" ? "runway" : e.adapterKind;
    if (k === kind && e.baseUrl) {
      try { allowed.add(normalizeBaseUrl(e.baseUrl)); } catch { /* skip malformed catalogue entry */ }
    }
  }
  if (kind === "openai") for (const u of parseBaseUrls(env.LLM_OPENAI_BASE_URLS)) allowed.add(u);
  const raw = requested || catalogueById(provider)?.baseUrl || fallback || "";
  let normalized: string;
  try { normalized = normalizeBaseUrl(raw); }
  catch { throw badRequest("Invalid media provider base URL"); }
  if (!allowed.has(normalized)) throw badRequest("Media provider endpoint is not approved by the operator");
  return normalized;
}

export async function generateImage(input: ImageGenInput): Promise<MediaResult> {
  const provider = input.provider || "openai_compatible";
  if (provider === "runway") {
    return generateRunwayImage(input);
  }
  // openai-compatible (OpenAI, self-hosted SD/ComfyUI bridges, etc.)
  const apiKey = input.apiKey;
  if (!apiKey) throw badRequest("Image generation requires an API key for the configured image provider.");
  const base = approvedMediaBase(provider, input.baseUrl, "https://api.openai.com");
  const model = (input.model && input.model.trim()) ? input.model.trim() : "gpt-image-1";
  const body: any = { model, prompt: input.prompt, size: input.size || "1024x1024" };
  // gpt-image-1 always returns b64_json and rejects response_format; only
  // DALL·E models accept it. Other compatible bridges use their defaults.
  if (/^dall-e/i.test(model)) body.response_format = "b64_json";
  if (model === "dall-e-3") body.n = 1;
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    res = await fetch(`${base}/v1/images/generations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e: any) {
    const msg = e?.name === "AbortError" ? "request timed out" : (e?.message || "network error");
    throw badRequest(`Could not reach image provider at ${base}: ${msg}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || text || `Image generation failed (${res.status})`;
    throw badRequest(`Image generation failed: ${String(msg).slice(0, 300)}`);
  }
  const item = data?.data?.[0];
  if (!item) throw badRequest("Image provider returned no image.");
  const url = item.b64_json ? `data:image/png;base64,${item.b64_json}` : item.url;
  if (!url) throw badRequest("Image provider returned no usable image data.");
  return { kind: "image", url, ...(item.b64_json ? { mimeType: "image/png" } : {}), provider, model, metadata: { baseUrl: base } };
}

/** Runway takes aspect ratios ("16:9"), our UI/services pass pixel sizes ("1024x1024"). */
function runwayRatio(size?: string): string {
  const s = (size || "").trim();
  if (/^\d+:\d+$/.test(s)) return s;
  const m = s.match(/^(\d+)x(\d+)$/i);
  if (!m) return "1:1";
  const w = Number(m[1]), h = Number(m[2]);
  if (w === h) return "1:1";
  return w > h ? "16:9" : "9:16";
}

async function runwayHeaders(apiKey: string) {
  return { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Runway-Version": "2024-11-06" };
}

async function pollRunwayTask(base: string, apiKey: string, taskId: string, timeoutMs = 180000): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const res = await fetch(`${base}/v1/tasks/${taskId}`, { headers: await runwayHeaders(apiKey), signal: ctrl.signal });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) throw badRequest(`Runway task check failed: ${data?.error || data?.message || res.status}`);
      const status = data?.status || data?.state;
      if (status === "SUCCEEDED" || status === "succeeded" || status === "completed") return data;
      if (status === "FAILED" || status === "failed" || status === "CANCELED" || status === "cancelled") {
        throw badRequest(`Runway generation failed: ${data?.failure || data?.error || status}`);
      }
    } finally {
      clearTimeout(timer);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw badRequest("Runway generation timed out waiting for result.");
}

export async function generateRunwayImage(input: ImageGenInput): Promise<MediaResult> {
  const apiKey = input.apiKey;
  if (!apiKey) throw badRequest("Runway image generation requires an API key.");
  const base = approvedMediaBase("runway", input.baseUrl, "https://api.dev.runwayml.com");
  const model = (input.model && input.model.trim()) ? input.model.trim() : "gen4_image";
  const body: any = { model, promptText: input.prompt, ratio: runwayRatio(input.size) };
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    res = await fetch(`${base}/v1/text_to_image`, { method: "POST", headers: await runwayHeaders(apiKey), body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e: any) {
    const msg = e?.name === "AbortError" ? "request timed out" : (e?.message || "network error");
    throw badRequest(`Could not reach Runway: ${msg}`);
  } finally {
    clearTimeout(timer);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw badRequest(`Runway image generation failed: ${data?.error || data?.message || res.status}`);
  const taskId = data?.id || data?.task?.id;
  let out = data;
  if (taskId && !(data?.output?.length || data?.output?.[0])) out = await pollRunwayTask(base, apiKey, taskId);
  const url = out?.output?.[0] || out?.result?.[0]?.url || out?.assets?.[0]?.uri || out?.image;
  if (!url) throw badRequest("Runway did not return an image output.");
  return { kind: "image", url, provider: "runway", model, metadata: { taskId, baseUrl: base } };
}

export async function generateVideo(input: VideoGenInput): Promise<MediaResult> {
  const provider = input.provider || "runway";
  if (provider === "openai_compatible") {
    return generateOpenAICompatibleVideo(input);
  }
  return generateRunwayVideo(input);
}

export async function generateRunwayVideo(input: VideoGenInput): Promise<MediaResult> {
  const apiKey = input.apiKey;
  if (!apiKey) throw badRequest("Runway video generation requires an API key.");
  const base = approvedMediaBase("runway", input.baseUrl, "https://api.dev.runwayml.com");
  const model = (input.model && input.model.trim()) ? input.model.trim() : "gen4_turbo";
  const endpoint = input.imageUrl ? `${base}/v1/image_to_video` : `${base}/v1/text_to_video`;
  const body: any = input.imageUrl
    ? { model, promptImage: input.imageUrl, promptText: input.prompt, ratio: input.aspectRatio || "1280:720", duration: input.durationSeconds || 5 }
    : { model, promptText: input.prompt, ratio: input.aspectRatio || "1280:720", duration: input.durationSeconds || 5 };
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    res = await fetch(endpoint, { method: "POST", headers: await runwayHeaders(apiKey), body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e: any) {
    const msg = e?.name === "AbortError" ? "request timed out" : (e?.message || "network error");
    throw badRequest(`Could not reach Runway: ${msg}`);
  } finally {
    clearTimeout(timer);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw badRequest(`Runway video generation failed: ${data?.error || data?.message || res.status}`);
  const taskId = data?.id || data?.task?.id;
  let out = data;
  if (taskId && !(data?.output?.length || data?.output?.[0])) out = await pollRunwayTask(base, apiKey, taskId, 300000);
  const url = out?.output?.[0] || out?.result?.[0]?.url || out?.assets?.[0]?.uri || out?.video;
  if (!url) throw badRequest("Runway did not return a video output.");
  return { kind: "video", url, mimeType: "video/mp4", provider: "runway", model, metadata: { taskId, baseUrl: base } };
}

export async function generateOpenAICompatibleVideo(input: VideoGenInput): Promise<MediaResult> {
  const apiKey = input.apiKey;
  if (!apiKey) throw badRequest("Video generation requires an API key for the configured video provider.");
  const base = approvedMediaBase("openai_compatible", input.baseUrl, "https://api.openai.com");
  const model = (input.model && input.model.trim()) ? input.model.trim() : "sora";
  // Best-effort OpenAI-compatible video endpoint shape; providers may differ.
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);
  try {
    res = await fetch(`${base}/v1/videos/generations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: input.prompt, duration: input.durationSeconds || 5, aspect_ratio: input.aspectRatio || "16:9", ...(input.imageUrl ? { image_url: input.imageUrl } : {}) }),
      signal: ctrl.signal,
    });
  } catch (e: any) {
    const msg = e?.name === "AbortError" ? "request timed out" : (e?.message || "network error");
    throw badRequest(`Could not reach video provider at ${base}: ${msg}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw badRequest(`Video generation failed: ${data?.error?.message || data?.message || text || res.status}`);
  const url = data?.data?.[0]?.url || data?.output?.[0] || data?.url;
  if (!url) throw badRequest("Video provider returned no usable video output (expected OpenAI-compatible {data:[{url}]}/{output:[url]}). ");
  return { kind: "video", url, mimeType: "video/mp4", provider: "openai_compatible", model, metadata: { baseUrl: base } };
}
