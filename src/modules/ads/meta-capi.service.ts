import { createHash } from "node:crypto";
import { withTenantTransaction } from "../../db.js";
import { decryptSecret } from "../../utils/crypto.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { env } from "../../config/env.js";

type CapiInput = {
  eventName: string;
  eventTime: number;
  eventId: string;
  actionSource: "website" | "app" | "email" | "phone_call" | "chat" | "physical_store" | "system_generated" | "business_messaging";
  eventSourceUrl?: string | undefined;
  userData?: { em?: string | undefined; ph?: string | undefined; external_id?: string | undefined; client_ip_address?: string | undefined; client_user_agent?: string | undefined; fbc?: string | undefined; fbp?: string | undefined } | undefined;
  customData?: Record<string, unknown> | undefined;
  testEventCode?: string | undefined;
  consentGranted: boolean;
};

const ALLOWED_EVENTS = new Set(["Lead", "Purchase", "Contact", "CompleteRegistration", "SubmitApplication", "InitiateCheckout", "ViewContent"]);

function sha256(v: string) { return createHash("sha256").update(v).digest("hex"); }
function normEmail(v?: string) { const s = String(v || "").trim().toLowerCase(); return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? sha256(s) : undefined; }
function normPhone(v?: string) { const digits = String(v || "").replace(/[^\d]/g, ""); return digits.length >= 6 ? sha256(digits) : undefined; }
function normId(v?: string) { const s = String(v || "").trim().toLowerCase(); return s ? sha256(s) : undefined; }

export function buildMetaCapiPayload(input: CapiInput) {
  if (!input.consentGranted) throw badRequest("Consent is required before sending CAPI events.");
  if (!ALLOWED_EVENTS.has(input.eventName)) throw badRequest("Unsupported CAPI event name.");
  if (!Number.isInteger(input.eventTime) || input.eventTime < 0) throw badRequest("eventTime must be a unix timestamp (seconds).");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.eventId)) throw badRequest("eventId must be an opaque ID (letters/numbers/_/-), max 128 chars.");
  const userData: Record<string, string> = {};
  const em = normEmail(input.userData?.em); if (em) userData.em = em;
  const ph = normPhone(input.userData?.ph); if (ph) userData.ph = ph;
  const external_id = normId(input.userData?.external_id); if (external_id) userData.external_id = external_id;
  if (input.userData?.client_ip_address) userData.client_ip_address = String(input.userData.client_ip_address).trim().slice(0, 64);
  if (input.userData?.client_user_agent) userData.client_user_agent = String(input.userData.client_user_agent).trim().slice(0, 512);
  if (input.userData?.fbc) userData.fbc = String(input.userData.fbc).trim().slice(0, 500);
  if (input.userData?.fbp) userData.fbp = String(input.userData.fbp).trim().slice(0, 500);
  if (!Object.keys(userData).length) throw badRequest("At least one customer matching field is required (email, phone, external_id, fbc/fbp, or IP+UA where appropriate).");

  const data: any = {
    event_name: input.eventName,
    event_time: input.eventTime,
    event_id: input.eventId,
    action_source: input.actionSource,
    user_data: userData,
  };
  if (input.eventSourceUrl) data.event_source_url = String(input.eventSourceUrl).trim().slice(0, 2048);
  if (input.customData && typeof input.customData === "object") data.custom_data = input.customData;
  const body: any = { data: [data] };
  if (input.testEventCode) body.test_event_code = String(input.testEventCode).trim().slice(0, 100);
  return body;
}

export async function sendMetaCapiTestEvent(organizationId: string, userId: string, input: CapiInput & { dryRun?: boolean }) {
  const row = await withTenantTransaction(organizationId, userId, async (c) =>
    (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'", [organizationId])).rows[0]);
  if (!row) throw notFound("Meta Ads is not configured.");
  const config = row.config && typeof row.config === "object" ? row.config as any : {};
  let secrets: Record<string, string> = {};
  try { secrets = row.secrets_encrypted ? JSON.parse(decryptSecret(row.secrets_encrypted)) : {}; } catch { secrets = {}; }
  const datasetId = String(config.datasetId || "").trim();
  const token = String(secrets.conversionsToken || secrets.accessToken || "").trim();
  if (!datasetId) throw badRequest("Meta dataset/pixel ID is required for CAPI.");
  if (!token) throw badRequest("Meta access token or conversions token is required for CAPI.");
  const payload = buildMetaCapiPayload(input);

  if (input.dryRun !== false) {
    await withTenantTransaction(organizationId, userId, async (c) => {
      await recordAudit({ organizationId, actorUserId: userId, action: "marketing.meta_capi_dry_run", resourceType: "marketing_integration", metadata: { provider: "meta_ads", eventName: input.eventName, eventId: input.eventId, dispatched: false } }, c);
    });
    return { dispatched: false, dryRun: true, datasetId, payloadPreview: { ...payload, data: payload.data.map((d: any) => ({ ...d, user_data: Object.keys(d.user_data || {}) })) }, message: "CAPI dry-run only. No event was sent to Meta." };
  }

  // Explicit live send path - only when dryRun=false. Still requires consent and valid config.
  const url = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${encodeURIComponent(datasetId)}/events`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  let body: any; try { body = await res.json(); } catch { body = {}; }
  const ok = res.ok;
  await withTenantTransaction(organizationId, userId, async (c) => {
    await recordAudit({ organizationId, actorUserId: userId, action: ok ? "marketing.meta_capi_sent" : "marketing.meta_capi_failed", resourceType: "marketing_integration", metadata: { provider: "meta_ads", eventName: input.eventName, eventId: input.eventId, dispatched: ok, status: res.status, eventsReceived: body?.events_received ?? null, fbtrace_id: body?.fbtrace_id ?? null } }, c);
  });
  if (!ok) throw badRequest(body?.error?.message ? String(body.error.message).slice(0, 300) : `Meta CAPI request failed (HTTP ${res.status}).`);
  return { dispatched: true, dryRun: false, datasetId, result: { eventsReceived: body?.events_received ?? null, messages: body?.messages ?? null, fbtrace_id: body?.fbtrace_id ?? null }, message: "CAPI event sent to Meta. Verify in Events Manager/Test Events." };
}
