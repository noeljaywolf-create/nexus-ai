import { env } from "../../config/env.js";
import { AppError, badRequest } from "../../errors.js";
import type { ConnectAccountInput } from "./whatsapp.schemas.js";

interface TokenData {
  is_valid?: boolean;
  app_id?: string;
  scopes?: string[];
  expires_at?: number;
  data_access_expires_at?: number;
}

async function graphJson<T>(url: URL, accessToken: string): Promise<T> {
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { code?: number } } | null;
      const code = body?.error?.code;
      // Only known, fixed messages: never echo provider response bodies or credential-bearing URLs.
      const hint = code === 190 ? "Meta rejected or expired the access token. Generate a new token in Meta API Setup."
        : code === 10 || code === 200 ? "Meta denied access. Check WhatsApp management and messaging permissions and account assignment."
        : code === 100 ? "Meta could not access the supplied ID. Check the App ID, Phone Number ID and optional WABA ID."
        : "Meta could not verify account access. Check the matching App ID, App Secret and access token.";
      throw new AppError(response.status >= 500 || response.status === 429 ? 503 : 400,
        hint, "WHATSAPP_VERIFICATION_FAILED");
    }
    return await response.json() as T;
  } catch (error) {
    if (error instanceof AppError) throw error;
    // URLs contain the inspected credential; never surface fetch error details.
    throw new AppError(503, "Meta account verification is unavailable", "WHATSAPP_VERIFICATION_UNAVAILABLE");
  }
}

/** Real token/app/scope and WABA membership checks precede routing activation. */
export async function verifyWhatsAppAccount(input: ConnectAccountInput, options?: {
  force?: boolean;
  appId: string | null;
  appSecret: string | null;
}): Promise<{
  verifiedAt: Date | null; appId: string | null; displayPhone: string | null;
}> {
  if (env.WHATSAPP_SEND_MODE === "log" && !options?.force) {
    return { verifiedAt: null, appId: null, displayPhone: input.displayPhone ?? null };
  }
  const appId = options ? options.appId : env.WHATSAPP_APP_ID;
  const appSecret = options ? options.appSecret : env.WHATSAPP_APP_SECRET;
  if (!appId || !appSecret) {
    const missing = [!appId ? "Meta App ID" : null, !appSecret ? "Meta App Secret" : null].filter(Boolean).join(" and ");
    throw new AppError(503, `${missing} is missing from the saved configuration. Open Meta app setup, save the matching App ID and App Secret, then verify again. No request was sent to Meta.`, "WHATSAPP_VERIFICATION_UNAVAILABLE");
  }
  if (!/^\d+$/.test(input.phoneNumberId) || (input.wabaId && !/^\d+$/.test(input.wabaId))) {
    throw badRequest("Phone Number ID and optional WABA ID must contain only digits", "WHATSAPP_VERIFICATION_FAILED");
  }
  const root = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}`;
  const debug = new URL(`${root}/debug_token`);
  debug.searchParams.set("input_token", input.accessToken);
  const debugResult = await graphJson<{ data?: TokenData }>(debug, `${appId}|${appSecret}`);
  const data = debugResult?.data;
  const now = Date.now() / 1000;
  const expired = (value: number | undefined): boolean => value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || (value !== 0 && value <= now));
  if (data?.is_valid !== true || String(data.app_id) !== appId ||
      !Array.isArray(data.scopes) || !data.scopes.includes("whatsapp_business_management") || !data.scopes.includes("whatsapp_business_messaging") ||
      typeof data.expires_at !== "number" ||
      expired(data.expires_at) || expired(data.data_access_expires_at)) {
    throw badRequest("Token must be valid for this Meta app with WhatsApp management and messaging permissions", "WHATSAPP_VERIFICATION_FAILED");
  }
  if (!input.wabaId) {
    // WABA is genuinely optional: prove the token can access this exact phone.
    const phoneUrl = new URL(`${root}/${input.phoneNumberId}`);
    phoneUrl.searchParams.set("fields", "id,display_phone_number");
    const phone = await graphJson<{ id?: string; display_phone_number?: string }>(phoneUrl, input.accessToken);
    if (phone.id !== input.phoneNumberId) throw badRequest("Token cannot access this WhatsApp Phone Number ID", "WHATSAPP_VERIFICATION_FAILED");
    return { verifiedAt: new Date(), appId, displayPhone: phone.display_phone_number ?? null };
  }
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const url = new URL(`${root}/${input.wabaId}/phone_numbers`);
    url.searchParams.set("fields", "id,display_phone_number");
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("after", cursor);
    const result = await graphJson<{
      data?: Array<{ id?: string; display_phone_number?: string }>;
      paging?: { next?: string; cursors?: { after?: string } };
    }>(url, input.accessToken);
    if (!Array.isArray(result?.data)) throw new AppError(503, "Meta account response was incomplete", "WHATSAPP_VERIFICATION_UNAVAILABLE");
    const phone = result.data.find((entry) => entry?.id === input.phoneNumberId);
    if (phone) return { verifiedAt: new Date(), appId, displayPhone: phone.display_phone_number ?? null };
    const after = result.paging?.cursors?.after;
    if (!result.paging?.next || !after || after === cursor) break;
    // Never follow a credential-bearing or arbitrary paging URL from a body.
    cursor = after;
  }
  throw badRequest("Phone number is not accessible in the supplied WhatsApp Business Account", "WHATSAPP_VERIFICATION_FAILED");
}
