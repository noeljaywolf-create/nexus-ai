import type pg from "pg";
import { badRequest } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { evaluateAction } from "../approvals/approvals.service.js";
import type { ActionType } from "../approvals/approvals.schemas.js";

export interface OutboundChannelMessage {
  channel: string;
  to: string; // external recipient id / wa_id / psid / etc
  text?: string;
  template?: { name: string; languageCode: string; components?: any[] };
  media?: any;
  metadata?: Record<string, unknown>;
}

export interface SendContext {
  organizationId: string;
  userId: string | null;
  client: pg.PoolClient;
  channelAccountId?: string | null;
}

export interface SendResult {
  status: "queued" | "sent" | "scaffold-logged" | "blocked" | "requires_approval";
  provider: string;
  detail: Record<string, unknown>;
}

export interface ChannelAdapter {
  channel: string;
  send(ctx: SendContext, msg: OutboundChannelMessage): Promise<SendResult>;
}

const scaffoldAdapter = (channel: string): ChannelAdapter => ({
  channel,
  async send(ctx, msg) {
    // Policy/consent hooks should be applied by callers per channel; scaffold logs delivery.
    await recordAudit({ organizationId: ctx.organizationId, actorUserId: ctx.userId, action: "channel.adapter_send_scaffold", resourceType: "channel", metadata: { channel, to: msg.to, mode: "scaffold-log" } }, ctx.client);
    return { status: "scaffold-logged", provider: channel, detail: { channel, to: msg.to, note: "Connect live provider API/token/webhook for real delivery." } };
  },
});

const adapters: Record<string, ChannelAdapter> = {
  whatsapp: scaffoldAdapter("whatsapp"), // primary WA sending remains in dedicated WhatsApp flows/outbox
  messenger: scaffoldAdapter("messenger"),
  instagram: scaffoldAdapter("instagram"),
  facebook: scaffoldAdapter("facebook"),
  email: scaffoldAdapter("email"),
  sms: scaffoldAdapter("sms"),
  webchat: scaffoldAdapter("webchat"),
};

export function getChannelAdapter(channel: string): ChannelAdapter {
  const a = adapters[channel];
  if (!a) throw badRequest(`Unsupported channel: ${channel}`);
  return a;
}

export async function sendViaAdapter(ctx: SendContext, msg: OutboundChannelMessage, policyAction: ActionType = "conversation.reply") {
  const evaluation = await evaluateAction(ctx.organizationId, ctx.userId, {
    actionType: policyAction,
    riskLevel: "low",
    title: `Send ${msg.channel} message`,
    resourceType: "channel_message",
    payload: { channel: msg.channel, to: msg.to },
    requestedBySource: ctx.userId ? "user" : "system",
  }, ctx.client);
  if (evaluation.decision === "blocked") return { status: "blocked" as const, provider: msg.channel, detail: { reason: evaluation.reason } };
  if (evaluation.decision === "require_approval") return { status: "requires_approval" as const, provider: msg.channel, detail: { reason: evaluation.reason, riskLevel: evaluation.riskLevel } };
  return getChannelAdapter(msg.channel).send(ctx, msg);
}