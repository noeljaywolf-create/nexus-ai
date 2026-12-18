import { z } from "zod";

const digits = z.string().regex(/^\d{1,30}$/);
const country = z.string().regex(/^[A-Z]{2}$/);
const copy = z.string().trim().min(1).max(500);
const common = {
  pageId: digits,
  imageHash: z.string().regex(/^[a-fA-F0-9]{32}$/, "Use an image hash already uploaded to the selected Meta ad account"),
  headline: z.string().trim().min(1).max(150),
  primaryText: copy,
  countries: z.array(country).min(1).max(10),
  lifetimeBudgetCents: z.number().int().positive().max(1_000_000_00),
  startAt: z.iso.datetime({ offset: true }),
  endAt: z.iso.datetime({ offset: true }),
};

export const metaAdSpecSchema = z.discriminatedUnion("destination", [
  z.object({ ...common, destination: z.literal("website"), landingUrl: z.url().refine(v => {
    const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password && !['localhost','127.0.0.1'].includes(u.hostname);
  }, "Landing page must be a public HTTPS URL") }).strict(),
  z.object({ ...common, destination: z.literal("whatsapp"), whatsappAccountId: z.uuid() }).strict(),
]).refine(v => {
  const duration = Date.parse(v.endAt) - Date.parse(v.startAt);
  return duration >= 25 * 60 * 60 * 1000 && duration <= 14 * 24 * 60 * 60 * 1000;
}, "Campaign duration must be between 25 hours and 14 days");

export type MetaAdSpec = z.infer<typeof metaAdSpecSchema>;
export type MetaStage = "campaign" | "adset" | "creative" | "ad";
type Payload = Record<string, unknown>;

/** All provider objects start PAUSED. Creating objects must never start spend. */
export function buildMetaAdPayloads(input: {
  name: string; spec: MetaAdSpec; adAccountId: string; whatsappDisplayPhone?: string;
}) {
  const { name, spec } = input;
  if (!/^\d{1,30}$/.test(input.adAccountId)) throw new Error("Meta ad account ID must be numeric");
  if (spec.destination === "whatsapp" && !/^\+?\d{7,20}$/.test(input.whatsappDisplayPhone ?? ""))
    throw new Error("WhatsApp ad destination needs a verified number linked to the selected Meta Page");
  const campaign: Payload = {
    name, objective: spec.destination === "whatsapp" ? "OUTCOME_ENGAGEMENT" : "OUTCOME_TRAFFIC",
    special_ad_categories: [], status: "PAUSED",
  };
  const adset: Payload = {
    name: `${name} · ad set`, billing_event: "IMPRESSIONS",
    optimization_goal: spec.destination === "whatsapp" ? "CONVERSATIONS" : "LINK_CLICKS",
    destination_type: spec.destination === "whatsapp" ? "WHATSAPP" : "WEBSITE",
    lifetime_budget: spec.lifetimeBudgetCents, start_time: Math.floor(Date.parse(spec.startAt) / 1000),
    end_time: Math.floor(Date.parse(spec.endAt) / 1000),
    targeting: { geo_locations: { countries: spec.countries } }, status: "PAUSED",
    ...(spec.destination === "whatsapp" ? { promoted_object: {
      page_id: spec.pageId, whatsapp_phone_number: input.whatsappDisplayPhone,
    } } : {}),
  };
  const linkData: Payload = {
    name: spec.headline, message: spec.primaryText, image_hash: spec.imageHash,
    ...(spec.destination === "website" ? { link: spec.landingUrl, call_to_action: { type: "LEARN_MORE", value: { link: spec.landingUrl } } }
      : { link: "https://api.whatsapp.com/send", call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } }),
  };
  const creative: Payload = { name: `${name} · creative`, object_story_spec: { page_id: spec.pageId, link_data: linkData } };
  return { campaign, adset, creative, ad: { name: `${name} · ad`, status: "PAUSED" } };
}

/**
 * A classified Meta publishing failure.
 * definitive=true: Meta responded with a non-retryable client error, so NO
 * object was created and a corrected retry is safe.
 * definitive=false: the outcome is ambiguous (network, timeout, 5xx, rate
 * limit) and may have succeeded — reconcile before any retry.
 */
export class MetaPublishError extends Error {
  constructor(message: string, readonly definitive: boolean, readonly status?: number | undefined, readonly providerCode?: string | undefined) {
    super(message);
    this.name = "MetaPublishError";
  }
}

// Meta error codes meaning "try later", not "your request is invalid".
const TRANSIENT_META_CODES = new Set([1, 2, 4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006]);

/** HTTPS-only Meta endpoint; caller persists each ID before proceeding. Never retry an unknown POST. */
export async function postMetaAdObject(path: string, body: Payload, token: string): Promise<string> {
  if (!/^(?:act_\d{1,30}\/)?(?:campaigns|adsets|adcreatives|ads)$/.test(path)) throw new Error("Invalid Meta publishing path");
  if (!path.endsWith('/adcreatives') && body.status !== 'PAUSED') throw new Error('Only PAUSED Meta objects may be created');
  const { env } = await import("../../config/env.js");
  const url = `https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path}`;
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15000) });
  } catch {
    throw new MetaPublishError("Meta publishing outcome unknown; reconcile in Ads Manager before any retry", false);
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    let providerCode: string | undefined;
    let providerMessage = "";
    try {
      const parsed = JSON.parse(raw) as { error?: { code?: unknown; error_subcode?: unknown; message?: unknown } };
      if (parsed.error?.code != null) providerCode = String(parsed.error.code);
      if (parsed.error?.error_subcode != null) providerCode = `${providerCode ?? ""}/${String(parsed.error.error_subcode)}`;
      if (typeof parsed.error?.message === "string") providerMessage = parsed.error.message.slice(0, 200);
    } catch { /* non-JSON body: treat as ambiguous */ }
    const code = providerCode ? Number(providerCode.split("/")[0]) : NaN;
    const transient = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500
      || TRANSIENT_META_CODES.has(code);
    const definitive = !transient && response.status >= 400 && response.status < 500;
    // Never echo tokens; the provider message is bounded and carries no secret.
    throw new MetaPublishError(
      definitive
        ? `Meta rejected ad creation (HTTP ${response.status}${providerCode ? `, code ${providerCode}` : ""})${providerMessage ? `: ${providerMessage}` : ""}. Nothing was created; fix the issue and request again.`
        : `Meta publishing outcome unknown (HTTP ${response.status}${providerCode ? `, code ${providerCode}` : ""}); reconcile in Ads Manager before any retry`,
      definitive, response.status, providerCode,
    );
  }
  const data = await response.json().catch(() => null) as { id?: unknown } | null;
  if (typeof data?.id !== "string" || !/^\d{1,30}$/.test(data.id))
    throw new MetaPublishError("Meta publishing outcome unknown: no valid ID returned; reconcile before retry", false);
  return data.id;
}

export async function createPausedMetaAd(input: {
  name: string; spec: MetaAdSpec; adAccountId: string; whatsappDisplayPhone?: string;
  post: (path: string, body: Payload) => Promise<string>;
  checkpoint: (stage: MetaStage, id: string) => Promise<void>;
}) {
  const payloads = buildMetaAdPayloads(input);
  const prefix = `act_${input.adAccountId}`;
  const campaign = await input.post(`${prefix}/campaigns`, payloads.campaign);
  await input.checkpoint("campaign", campaign);
  const adset = await input.post(`${prefix}/adsets`, { ...payloads.adset, campaign_id: campaign });
  await input.checkpoint("adset", adset);
  const creative = await input.post(`${prefix}/adcreatives`, payloads.creative);
  await input.checkpoint("creative", creative);
  const ad = await input.post(`${prefix}/ads`, { ...payloads.ad, adset_id: adset, creative: { creative_id: creative } });
  await input.checkpoint("ad", ad);
  return { campaign, adset, creative, ad, state: "PAUSED" as const };
}
