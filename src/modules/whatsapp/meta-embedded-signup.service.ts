import { env } from "../../config/env.js";
import { badRequest, conflict, forbidden } from "../../errors.js";
import { withTenantTransaction } from "../../db.js";
import { encryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import { verifyWhatsAppAccount } from "./whatsapp.verification.js";

type GraphResult = { ok: boolean; status: number; body: any };

async function graph(path: string, init: RequestInit & { accessToken?: string } = {}): Promise<GraphResult> {
  const base = env.WHATSAPP_GRAPH_URL.replace(/\/+$/, "");
  const url = `${base}/${env.WHATSAPP_API_VERSION}/${path.replace(/^\/+/, "")}`;
  const headers: Record<string, string> = { ...(init.headers as any || {}) };
  if (init.accessToken) headers.authorization = `Bearer ${init.accessToken}`;
  let res: Response;
  try { res = await fetch(url, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(15000) }); }
  catch { return { ok: false, status: 0, body: { error: { message: "Meta could not be reached. Check network and try again." } } }; }
  let body: any; try { body = await res.json(); } catch { body = {}; }
  return { ok: res.ok, status: res.status, body };
}

function appId() { return (env.WHATSAPP_APP_ID || "").trim(); }
function appSecret() { return (env.WHATSAPP_APP_SECRET || "").trim(); }

export function embeddedSignupAvailable() {
  return Boolean(appId() && appSecret() && env.META_EMBEDDED_SIGNUP_CONFIG_ID);
}

export async function exchangeEmbeddedSignupCode(code: string, redirectUri?: string) {
  const id = appId(); const secret = appSecret();
  if (!id || !secret) throw badRequest("Meta app is not configured on this server.");
  const params = new URLSearchParams({ client_id: id, client_secret: secret, code });
  if (redirectUri) params.set("redirect_uri", redirectUri);
  const r = await graph(`oauth/access_token?${params.toString()}`);
  if (!r.ok || typeof r.body?.access_token !== "string") {
    throw badRequest(String(r.body?.error?.message || "Could not complete Meta sign-in.").slice(0, 300));
  }
  return { accessToken: r.body.access_token as string, tokenType: r.body.token_type ?? null, expiresIn: r.body.expires_in ?? null };
}

export async function inspectEmbeddedSignupToken(accessToken: string) {
  const id = appId(); const secret = appSecret();
  if (!id || !secret) throw badRequest("Meta app is not configured on this server.");
  const appToken = `${id}|${secret}`;
  const r = await graph(`debug_token?input_token=${encodeURIComponent(accessToken)}`, { accessToken: appToken });
  if (!r.ok) throw badRequest(String(r.body?.error?.message || "Could not inspect Meta access.").slice(0, 300));
  const data = r.body?.data ?? {};
  const granular = Array.isArray(data.granular_scopes) ? data.granular_scopes : [];
  const wabaIds = new Set<string>();
  for (const g of granular) {
    if (["whatsapp_business_management", "whatsapp_business_messaging"].includes(g.scope)) {
      for (const id of g.target_ids ?? []) if (typeof id === "string") wabaIds.add(id);
    }
  }
  return { appId: data.app_id, type: data.type, expiresAt: data.expires_at, scopes: data.scopes ?? [], granularScopes: granular, wabaIds: Array.from(wabaIds) };
}

export async function listSharedWabaPhoneNumbers(accessToken: string, wabaId: string) {
  if (!/^\d{1,30}$/.test(wabaId)) throw badRequest("Invalid WABA ID.");
  const r = await graph(`${encodeURIComponent(wabaId)}/phone_numbers?fields=id,verified_name,display_phone_number,quality_rating,platform_type,code_verification_status`, { accessToken });
  if (!r.ok) throw badRequest(String(r.body?.error?.message || "Could not read WhatsApp phone numbers.").slice(0, 300));
  return (r.body?.data ?? []).map((p: any) => ({
    phoneNumberId: String(p.id || ""),
    verifiedName: p.verified_name ?? null,
    displayPhone: p.display_phone_number ?? null,
    qualityRating: p.quality_rating ?? null,
    platformType: p.platform_type ?? null,
    codeVerificationStatus: p.code_verification_status ?? null,
  })).filter((p: any) => p.phoneNumberId);
}

export async function subscribeWabaApp(accessToken: string, wabaId: string) {
  if (!/^\d{1,30}$/.test(wabaId)) throw badRequest("Invalid WABA ID.");
  const r = await graph(`${encodeURIComponent(wabaId)}/subscribed_apps`, { method: "POST", accessToken });
  if (!r.ok) {
    // Non-fatal in UI? but better report clearly.
    throw badRequest(String(r.body?.error?.message || "Could not subscribe app to WhatsApp Business Account.").slice(0, 300));
  }
  return r.body;
}

export async function registerPhoneNumber(accessToken: string, phoneNumberId: string, pin: string) {
  if (!/^\d{1,30}$/.test(phoneNumberId)) throw badRequest("Invalid phone number ID.");
  if (!/^\d{6}$/.test(pin)) throw badRequest("Registration requires an explicit six-digit PIN.");
  // Registration may be required for Cloud API numbers; ignore "already registered" style errors by reporting.
  const r = await graph(`${encodeURIComponent(phoneNumberId)}/register`, {
    method: "POST",
    accessToken,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", pin }),
  });
  return { ok: r.ok, status: r.status, body: r.body };
}

export async function completeEmbeddedSignup(organizationId: string, userId: string, input: { code: string; wabaId: string; phoneNumberId: string; redirectUri?: string | undefined }) {
  if (!embeddedSignupAvailable()) throw badRequest("WhatsApp Embedded Signup needs one-time platform configuration.");
  const { accessToken } = await exchangeEmbeddedSignupCode(input.code, input.redirectUri);
  await verifyWhatsAppAccount({ phoneNumberId: input.phoneNumberId, wabaId: input.wabaId, accessToken }, { force: true, appId: appId(), appSecret: appSecret() });
  const inspected = await inspectEmbeddedSignupToken(accessToken);
  if (!inspected.wabaIds.includes(input.wabaId)) throw forbidden("The selected WhatsApp Business Account was not granted to NEXUS during Meta sign-in.");

  const phones = await listSharedWabaPhoneNumbers(accessToken, input.wabaId);
  const selected = phones.find((p: any) => p.phoneNumberId === input.phoneNumberId);
  if (!selected) throw badRequest("The selected phone number was not found in the granted WhatsApp Business Account.");

  // Best-effort subscribe/register; do not claim success if critical save fails.
  let subscribed = false; let subscribeError: string | null = null;
  try { await subscribeWabaApp(accessToken, input.wabaId); subscribed = true; } catch (e: any) { subscribeError = e?.message?.slice(0, 200) || "Could not subscribe app."; }
  // Registration changes number state and requires deliberate PIN management.
  // Do not silently register with a shared/default PIN in this foundation flow.
  const registered = false;
  const registerError = "Number registration is not performed automatically. Confirm registration in Meta before live sending.";

  const account = await withTenantTransaction(organizationId, userId, async (client) => {
    const encrypted = encryptSecret(accessToken);
    const { rows } = await client.query(
      `INSERT INTO whatsapp_accounts (organization_id, phone_number_id, waba_id, display_phone, access_token_encrypted, status, verified_at, verified_app_id)
       VALUES ($1,$2,$3,$4,$5,'active',now(),$6)
       ON CONFLICT (phone_number_id) DO UPDATE SET
          waba_id=EXCLUDED.waba_id, display_phone=EXCLUDED.display_phone,
          access_token_encrypted=EXCLUDED.access_token_encrypted, status='active', verified_at=now(), verified_app_id=EXCLUDED.verified_app_id, updated_at=now()
       WHERE whatsapp_accounts.organization_id=EXCLUDED.organization_id
       RETURNING id, phone_number_id, waba_id, display_phone, status, verified_at, verified_app_id`,
      [organizationId, input.phoneNumberId, input.wabaId, selected.displayPhone, encrypted, appId() || null],
    );
    if (!rows[0]) throw conflict("This WhatsApp number is already connected to another workspace.");
    await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.embedded_signup_connected", resourceType: "whatsapp_account", resourceId: rows[0].id, metadata: { wabaId: input.wabaId, phoneNumberId: input.phoneNumberId, subscribed, registered } }, client);
    return rows[0];
  });

  return { account, selected, subscribed, subscribeError, registered, registerError, grantedWabaIds: inspected.wabaIds };
}
