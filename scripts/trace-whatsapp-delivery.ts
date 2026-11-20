import { z } from "zod";
import { pool, withTenantTransaction } from "../src/db.js";
import { env } from "../src/config/env.js";
import { getWhatsappSetup } from "../src/modules/whatsapp/whatsapp.setup.js";
import { decryptSecret } from "../src/utils/crypto.js";

// Read-only Meta subscription diagnostics. Never send messages or print credentials.
const organizationId = z.string().uuid().parse(process.argv[2]);
const accountId = z.string().uuid().parse(process.argv[3]);
async function graph(path: string, token: string) {
  try {
    const response = await fetch(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${path}`, {
      headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json() as any;
    if (!response.ok) return { ok: false as const, status: response.status, metaCode: body?.error?.code ?? null };
    return { ok: true as const, body };
  } catch { return { ok: false as const, message: "Meta subscription query unavailable" }; }
}
try {
  const setup = await getWhatsappSetup(organizationId);
  const account = await withTenantTransaction(organizationId, null, async client => {
    const { rows } = await client.query("SELECT * FROM whatsapp_accounts WHERE id=$1", [accountId]);
    return rows[0];
  });
  if (!account) throw new Error("Account not found");
  console.log(JSON.stringify({ sendMode: env.WHATSAPP_SEND_MODE,
    accountVerified: Boolean(account.verified_at) && account.verified_app_id === setup.appId }));
  if (setup.appId && setup.appSecret) {
    const subscription = await graph(`${setup.appId}/subscriptions`, `${setup.appId}|${setup.appSecret}`);
    if (subscription.ok) {
      const whatsapp = subscription.body?.data?.filter((s: any) => s.object === "whatsapp_business_account") ?? [];
      console.log(JSON.stringify({ appWebhookSubscriptions: whatsapp.map((s: any) => {
        let callbackHost: string | null = null;
        let callbackMatchesWorkspacePath = false;
        let https = false;
        try {
          const url = new URL(s.callback_url);
          callbackHost = url.hostname; https = url.protocol === "https:";
          callbackMatchesWorkspacePath = url.pathname === `/webhooks/whatsapp/${organizationId}`;
        } catch { /* Only expose safe URL facts, never the raw callback query. */ }
        return { active: s.active, fields: (s.fields ?? []).map((f: any) => f.name),
          callbackHost, https, callbackMatchesWorkspacePath };
      }) }));
    } else console.log(JSON.stringify({ appWebhookQuery: subscription }));
  }
  if (account.waba_id) {
    const subscribed = await graph(`${account.waba_id}/subscribed_apps`, decryptSecret(account.access_token_encrypted));
    if (subscribed.ok) {
      const apps = subscribed.body?.data ?? [];
      console.log(JSON.stringify({ wabaSubscribedApps: apps.length,
        thisAppSubscribed: apps.some((a: any) => String(a.whatsapp_business_api_data?.id ?? a.id) === setup.appId) }));
    } else console.log(JSON.stringify({ wabaSubscriptionQuery: subscribed }));
  }
} finally { await pool.end(); }
