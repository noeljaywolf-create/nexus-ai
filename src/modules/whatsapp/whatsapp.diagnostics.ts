import { pool, withTenantTransaction } from "../../db.js";
import { env } from "../../config/env.js";
import { decryptSecret } from "../../utils/crypto.js";
import { notFound } from "../../errors.js";
import { getWhatsappSetup } from "./whatsapp.setup.js";
import { getWhatsappControls } from './whatsapp.controls.js';
import { whatsappDeliveryFailure } from './whatsapp.delivery-errors.js';

type FindingLevel = "ok" | "info" | "warn" | "error";

interface Finding {
  level: FindingLevel;
  title: string;
  detail: string;
}

async function graphRead(path: string, token: string): Promise<{ ok: boolean; status?: number; metaCode?: number | null; body?: any; unavailable?: boolean }> {
  try {
    const response = await fetch(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${path}`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => null) as any;
    if (!response.ok) return { ok: false, status: response.status, metaCode: body?.error?.code ?? null };
    return { ok: true, body };
  } catch {
    return { ok: false, unavailable: true };
  }
}

export async function traceWhatsappAccount(organizationId: string, userId: string | null, accountId: string) {
  const setup = await getWhatsappSetup(organizationId);
  const controls = await getWhatsappControls(organizationId);
  const account = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM whatsapp_accounts WHERE id = $1`, [accountId]);
    if (!rows[0]) throw notFound("WhatsApp account not found");
    const row = rows[0];
    const inbound = await client.query(
      `SELECT count(*)::int AS total, max(created_at) AS latest
       FROM messages m
       WHERE m.organization_id = $1 AND m.direction = 'inbound'
         AND (m.metadata->>'phoneNumberId' = $2 OR EXISTS (
           SELECT 1 FROM conversations c WHERE c.id = m.conversation_id AND c.whatsapp_account_id = $3::uuid
         ))`,
      [organizationId, row.phone_number_id, accountId],
    );
    // Log-mode sends persist status='sent' with provider_message_id LIKE
    // 'log_%' (and metadata.mode='log'); they were never delivered, so they
    // must not inflate sent/delivered/read. They are reported separately as
    // logged/recorded. Null-safe predicates: provider_message_id is NULL
    // until a queued job is processed.
    const outbound = await client.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'queued')::int AS queued,
              count(*) FILTER (WHERE m.provider_message_id LIKE 'log_%' OR m.metadata->>'mode' = 'log')::int AS logged,
              count(*) FILTER (WHERE status = 'sent' AND (m.provider_message_id IS NULL OR m.provider_message_id NOT LIKE 'log_%') AND m.metadata->>'mode' IS DISTINCT FROM 'log')::int AS sent,
              count(*) FILTER (WHERE status = 'delivered' AND (m.provider_message_id IS NULL OR m.provider_message_id NOT LIKE 'log_%') AND m.metadata->>'mode' IS DISTINCT FROM 'log')::int AS delivered,
              count(*) FILTER (WHERE status = 'read' AND (m.provider_message_id IS NULL OR m.provider_message_id NOT LIKE 'log_%') AND m.metadata->>'mode' IS DISTINCT FROM 'log')::int AS read,
              count(*) FILTER (WHERE status = 'failed')::int AS failed,
              max(created_at) AS latest
       FROM messages m
       WHERE m.organization_id = $1 AND m.direction = 'outbound'
         AND (m.metadata->>'phoneNumberId' = $2 OR m.metadata->>'whatsappAccountId' = $3 OR EXISTS (
           SELECT 1 FROM conversations c WHERE c.id = m.conversation_id AND c.whatsapp_account_id = $3::uuid
         ))`,
      [organizationId, row.phone_number_id, accountId],
    );
    const conversations = await client.query(
      `SELECT count(*)::int AS total, max(last_inbound_at) AS last_inbound_at, max(updated_at) AS last_updated_at
       FROM conversations WHERE organization_id = $1 AND whatsapp_account_id = $2::uuid`,
      [organizationId, accountId],
    );
    const failed = await client.query(`SELECT errors FROM whatsapp_delivery_receipts
      WHERE whatsapp_account_id=$1 AND delivery_status='failed' ORDER BY received_at DESC LIMIT 1`, [accountId]);
    return { row, inbound: inbound.rows[0], outbound: outbound.rows[0], conversations: conversations.rows[0], latestDeliveryFailure:whatsappDeliveryFailure(failed.rows[0]?.errors) };
  });

  // webhook_events is a global queue table (no org_id). Filter strictly by this org's phone number.
  const phoneFragment = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: account.row.phone_number_id } } }] }] });
  const webhooks = await pool.query(
    `SELECT status, count(*)::int AS total, max(received_at) AS latest, max(processed_at) AS latest_processed
     FROM webhook_events
     WHERE provider = 'whatsapp' AND payload @> $1::jsonb
     GROUP BY status`,
    [phoneFragment],
  );
  const webhookRows = webhooks.rows as Array<{ status: string; total: number; latest: Date | null; latest_processed: Date | null }>;
  const webhookTotal = webhookRows.reduce((n, r) => n + Number(r.total || 0), 0);
  const webhookLatest = webhookRows.reduce<Date | null>((max, r) => {
    if (!r.latest) return max;
    const d = new Date(r.latest);
    return !max || d > max ? d : max;
  }, null);

  const findings: Finding[] = [];
  if (account.latestDeliveryFailure) findings.push({level:'error',title:`Latest Meta delivery failure: ${account.latestDeliveryFailure.code}`,detail:account.latestDeliveryFailure.message});
  const meta: any = { appWebhookSubscriptions: null, wabaSubscribedApps: null };
  const expectedPath = setup.source === "workspace" ? `/webhooks/whatsapp/${organizationId}` : "/webhooks/whatsapp";

  if (!controls.receiveEnabled) findings.push({level:'warn',title:'Receiving paused',detail:'Enable receiving in Settings → WhatsApp. Meta retries rejected webhooks only for a limited time.'});
  if (controls.sendMode !== "live") {
    findings.push({ level: "warn", title: "NEXUS sending mode is log/test", detail: "Messages sent through NEXUS are recorded locally and not delivered to WhatsApp while WHATSAPP_SEND_MODE is log. This does not explain messages sent from Meta's own tools." });
  } else {
    findings.push({ level: "ok", title: "NEXUS sending mode is live", detail: "Outbound delivery from NEXUS depends on valid credentials, account verification, templates/window rules, and Meta acceptance." });
  }

  if (!account.row.verified_at || account.row.verified_app_id !== setup.appId) {
    findings.push({ level: "warn", title: "Account not verified for current Meta app", detail: "Save the matching Meta App ID/App Secret and click Verify connection. Verification checks credentials (no message sent) but does not configure Meta webhooks." });
  } else {
    findings.push({ level: "ok", title: "Account credentials verified in NEXUS", detail: "NEXUS successfully checked access to this Phone Number ID (and WABA, if provided) with the saved Meta app credentials. This does not prove Meta can reach your webhook." });
  }

  if (webhookTotal === 0) {
    findings.push({ level: "error", title: "No WhatsApp webhook events received for this number", detail: `NEXUS has no stored webhook events matching phone number ID ${account.row.phone_number_id}. Inbound messages and delivery statuses cannot appear in Inbox until Meta sends webhooks to a publicly reachable HTTPS callback URL and the webhook is verified/subscribed.` });
  } else {
    const dead = webhookRows.find(r => r.status === "dead")?.total ?? 0;
    const failed = webhookRows.find(r => r.status === "failed")?.total ?? 0;
    findings.push({ level: dead > 0 || failed > 0 ? "warn" : "ok", title: "Webhook events received", detail: `${webhookTotal} webhook event(s) stored for this number${dead ? `, ${dead} dead` : ""}${failed ? `, ${failed} failed/retryable` : ""}. Latest: ${webhookLatest ? new Date(webhookLatest).toISOString() : "n/a"}.` });
  }

  if (Number(account.inbound?.total || 0) === 0) {
    findings.push({ level: "warn", title: "No inbound messages captured in NEXUS", detail: "If you sent a message but Inbox is empty, Meta likely has not delivered the webhook to this server (wrong callback URL/token, not subscribed to messages, app not subscribed to WABA, or server not publicly reachable)." });
  } else {
    findings.push({ level: "ok", title: "Inbound messages captured", detail: `${account.inbound.total} inbound message(s) recorded. Latest: ${account.inbound.latest ? new Date(account.inbound.latest).toISOString() : "n/a"}.` });
  }

  // Read-only Meta checks (best effort, no secrets exposed)
  if (setup.appId && setup.appSecret) {
    const sub = await graphRead(`${setup.appId}/subscriptions`, `${setup.appId}|${setup.appSecret}`);
    if (sub.ok) {
      const subs = (sub.body?.data || []).filter((s: any) => s.object === "whatsapp_business_account").map((s: any) => {
        let callbackHost: string | null = null;
        let https = false;
        let callbackMatchesWorkspacePath = false;
        let callbackIsLocal = false;
        try {
          const u = new URL(s.callback_url);
          callbackHost = u.hostname;
          https = u.protocol === "https:";
          callbackMatchesWorkspacePath = u.pathname === expectedPath;
          callbackIsLocal = ["localhost", "127.0.0.1", "::1"].includes(u.hostname);
        } catch { /* ignore */ }
        return { active: Boolean(s.active), fields: (s.fields || []).map((f: any) => f.name).filter(Boolean), callbackHost, https, callbackMatchesWorkspacePath, callbackIsLocal };
      });
      meta.appWebhookSubscriptions = subs;
      if (subs.length === 0) {
        findings.push({ level: "error", title: "No WhatsApp webhook subscription on this Meta app", detail: `Meta reports no whatsapp_business_account webhook subscription for app ${setup.appId}. In Meta → WhatsApp → Configuration, set Callback URL to your public HTTPS API host + ${expectedPath}, set Verify token to the value shown in NEXUS, then verify and subscribe to messages.` });
      } else {
        const good = subs.find((s: any) => s.active && s.callbackMatchesWorkspacePath && s.https && !s.callbackIsLocal && (s.fields.includes("messages") || s.fields.length === 0));
        if (good) {
          findings.push({ level: "ok", title: "Meta app webhook subscription found", detail: `Active subscription points to the expected workspace webhook path with HTTPS${good.fields.length ? ` (fields: ${good.fields.join(", ")})` : ""}. Meta must still be able to reach this URL from the internet.` });
        } else {
          findings.push({ level: "warn", title: "Meta app webhook subscription needs attention", detail: `Subscription(s) found but may not match: expected HTTPS path ${expectedPath}, active, reachable from internet, and subscribed to messages. Localhost/127.0.0.1 callbacks cannot receive Meta webhooks.` });
        }
      }
    } else {
      meta.appWebhookSubscriptions = { error: true, status: sub.status ?? null, metaCode: sub.metaCode ?? null, unavailable: !!sub.unavailable };
      findings.push({ level: "info", title: "Could not read Meta app webhook subscriptions", detail: "NEXUS could not confirm app webhook configuration via Meta API (permissions/network). Verify Callback URL, Verify token, and messages subscription in Meta manually." });
    }
  } else {
    findings.push({ level: "warn", title: "Meta app credentials not fully configured", detail: "Save Meta App ID and App Secret in Settings to enable subscription diagnostics and credential verification." });
  }

  if (account.row.waba_id) {
    let token: string;
    try { token = decryptSecret(account.row.access_token_encrypted); }
    catch {
      meta.wabaSubscribedApps = { error: true, reason: "Stored WhatsApp credentials cannot be read" };
      findings.push({ level: "warn", title: "WABA subscription not checked", detail: "The saved account access token cannot be read (key rotation or damaged record). Reconnect the WhatsApp account to restore this diagnostic." });
      token = "";
    }
    const apps = token ? await graphRead(`${encodeURIComponent(account.row.waba_id)}/subscribed_apps`, token) : { ok: false, status: null, metaCode: null, unavailable: false, body: {} };
    if (apps.ok) {
      const list = apps.body?.data || [];
      const thisAppSubscribed = list.some((a: any) => String(a.whatsapp_business_api_data?.id ?? a.id) === String(setup.appId));
      meta.wabaSubscribedApps = { total: list.length, thisAppSubscribed };
      if (setup.appId && !thisAppSubscribed) {
        findings.push({ level: "warn", title: "WABA not subscribed to this Meta app", detail: "The WhatsApp Business Account appears subscribed to app(s), but not to the app ID saved in NEXUS. Subscribe this WABA/number to the correct app so webhooks and messaging use the same app." });
      } else if (thisAppSubscribed) {
        findings.push({ level: "ok", title: "WABA subscribed to this Meta app", detail: "Subscribed apps check indicates this WABA is linked to the saved Meta app." });
      }
    } else {
      meta.wabaSubscribedApps = { error: true, status: apps.status ?? null, metaCode: apps.metaCode ?? null, unavailable: !!apps.unavailable };
      findings.push({ level: "info", title: "Could not read WABA subscribed apps", detail: "NEXUS could not confirm WABA app subscription. Ensure the WABA/phone number is subscribed to the same Meta app used here." });
    }
  } else {
    meta.wabaSubscribedApps = { skipped: true, reason: "No WABA ID saved for this account" };
    findings.push({ level: "info", title: "WABA subscription not checked", detail: "No WABA ID is saved for this account, so NEXUS cannot confirm subscribed apps. Add the WABA ID if you need that diagnostic." });
  }

  if (Number(account.outbound?.queued || 0) > 0 && controls.sendMode !== "live") {
    findings.push({ level: "info", title: "Outbound messages may remain queued in log mode", detail: `${account.outbound.queued} outbound message(s) are queued. In log/test mode NEXUS does not deliver to WhatsApp; switching to live requires correct server/webhook/Meta configuration.` });
  }

  return {
    tracedAt: new Date().toISOString(),
    sendMode: controls.sendMode,
    receiveEnabled: controls.receiveEnabled,
    latestDeliveryFailure: account.latestDeliveryFailure,
    account: {
      id: account.row.id,
      phoneNumberId: account.row.phone_number_id,
      wabaId: account.row.waba_id,
      displayPhone: account.row.display_phone,
      status: account.row.status,
      verified: Boolean(account.row.verified_at) && account.row.verified_app_id === setup.appId,
    },
    webhook: {
      expectedPath,
      verifyTokenConfigured: Boolean(setup.verifyToken),
      appConfigured: Boolean(setup.appId && setup.appSecret),
      eventsForPhoneNumber: {
        total: webhookTotal,
        byStatus: Object.fromEntries(webhookRows.map(r => [r.status, r.total])),
        latestReceivedAt: webhookLatest ? new Date(webhookLatest).toISOString() : null,
      },
    },
    capture: {
      conversations: { total: Number(account.conversations?.total || 0), lastInboundAt: account.conversations?.last_inbound_at ? new Date(account.conversations.last_inbound_at).toISOString() : null },
      inboundMessages: { total: Number(account.inbound?.total || 0), latestAt: account.inbound?.latest ? new Date(account.inbound.latest).toISOString() : null },
      outboundMessages: {
        // sent/delivered/read exclude log-mode records; logged/recorded (same
        // value, both names for consumers) counts log-only rows separately.
        total: Number(account.outbound?.total || 0), queued: Number(account.outbound?.queued || 0), logged: Number(account.outbound?.logged || 0), recorded: Number(account.outbound?.logged || 0), sent: Number(account.outbound?.sent || 0), delivered: Number(account.outbound?.delivered || 0), read: Number(account.outbound?.read || 0), failed: Number(account.outbound?.failed || 0), latestAt: account.outbound?.latest ? new Date(account.outbound.latest).toISOString() : null,
      },
    },
    meta,
    findings,
    important: [
      "Verification confirms NEXUS can access Meta APIs with saved credentials; it does not prove Meta webhooks are configured or reachable.",
      "If you send a test message from Meta's own tools and do not receive it on a phone, that is outside NEXUS log mode and depends on Meta/test-recipient setup and delivery status.",
      "NEXUS can capture inbound messages only when Meta delivers webhooks to this server's public HTTPS callback URL with the correct verify token and subscriptions.",
    ],
  };
}
