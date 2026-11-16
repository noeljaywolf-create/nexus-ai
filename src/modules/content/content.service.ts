import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";
import { getAiConfigRow, getResolvedCapabilities, resolvedToAgentConfig } from "../ai/ai.service.js";
import { generateImage, generateVideo } from "../ai/media/providers.js";

function map(row: any) {
  return { id: row.id, title: row.title, channel: row.channel, status: row.status, body: row.body, media: row.media ?? [], target: row.target ?? {}, scheduledAt: row.scheduled_at?.toISOString?.() ?? row.scheduled_at ?? null, publishedAt: row.published_at?.toISOString?.() ?? row.published_at ?? null, approvalRequestId: row.approval_request_id, externalPostId: row.external_post_id, result: row.result ?? null, aiGenerated: Boolean(row.ai_generated), metadata: row.metadata ?? {}, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

async function getCampaignBudgetContext(client: any, campaignId?: string | null) {
  if (!campaignId) return null;
  const { rows } = await client.query(`SELECT id, name, goal, budget_cents FROM campaigns WHERE id=$1`, [campaignId]);
  const c = rows[0];
  if (!c) throw notFound("Campaign not found");
  const spentRes = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN event_type = 'spend' THEN COALESCE((metadata->>'valueCents')::bigint,(metadata->>'costCents')::bigint,0)
                              WHEN event_type IN ('click','impression') THEN COALESCE((metadata->>'costCents')::bigint,0)
                              ELSE 0 END),0)::bigint AS spend_cents
     FROM tracking_events WHERE campaign_id=$1`, [campaignId],
  );
  const spentCents = Number(spentRes.rows[0]?.spend_cents ?? 0);
  const budgetCents = c.budget_cents == null ? null : Number(c.budget_cents);
  const remainingCents = budgetCents == null ? null : Math.max(0, budgetCents - spentCents);
  return { id: c.id as string, name: c.name as string, goal: (c.goal as string | null) ?? null, budgetCents, spentCents, remainingCents };
}

function ensureBudgetAllows(ctx: any, estimatedCostCents?: number) {
  const cost = Number(estimatedCostCents ?? 0);
  if (!ctx || ctx.budgetCents == null || cost <= 0) return cost;
  const remaining = Math.max(0, Number(ctx.budgetCents) - Number(ctx.spentCents ?? 0));
  if (Number(ctx.spentCents ?? 0) + cost > Number(ctx.budgetCents)) {
    throw badRequest(`Campaign budget exceeded: need ${(cost/100).toFixed(2)} but only ${(remaining/100).toFixed(2)} remaining of ${(Number(ctx.budgetCents)/100).toFixed(2)}. Reduce cost, increase budget, or run without charging this campaign.`);
  }
  return cost;
}

async function recordAiSpend(client: any, organizationId: string, campaignId: string, costCents: number, kind: string, meta: Record<string, unknown> = {}) {
  if (costCents <= 0) return;
  await client.query(
    `INSERT INTO tracking_events (organization_id, campaign_id, event_type, external_id, metadata, occurred_at)
     VALUES ($1,$2,'spend',$3,$4::jsonb,now()) ON CONFLICT (organization_id, event_type, external_id) DO NOTHING`,
    [organizationId, campaignId, `ai_${kind}_${Date.now()}_${Math.random().toString(36).slice(2,8)}`, JSON.stringify({ valueCents: costCents, costCents, source: "ai_generation", kind, ...meta })],
  );
}

export async function listContent(organizationId: string, userId: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM content_items ORDER BY created_at DESC LIMIT 100`);
    return { items: rows.map(map) };
  });
}

export async function createContent(organizationId: string, userId: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO content_items (organization_id,title,channel,status,body,media,target,scheduled_at,created_by_user_id,ai_generated,metadata)
       VALUES ($1,$2,$3,'draft',$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10::jsonb) RETURNING *`,
      [organizationId, input.title ?? null, input.channel, input.body ?? null, JSON.stringify(input.media ?? []), JSON.stringify(input.target ?? {}), input.scheduledAt ? new Date(input.scheduledAt) : null, userId, Boolean(input.aiGenerated), JSON.stringify(input.metadata ?? {})],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "content.created", resourceType: "content_item", resourceId: rows[0].id, metadata: { channel: input.channel } }, client);
    return map(rows[0]);
  });
}

export async function generateContent(organizationId: string, userId: string, input: any) {
  const variantsCount = input.variants ?? 1;
  const { legacy, cap, campaignCtx, cost } = await withTenantTransaction(organizationId, userId, async (client) => {
    const legacy = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilities(organizationId, client);
    const campaignCtx = await getCampaignBudgetContext(client, input.campaignId);
    const cost = ensureBudgetAllows(campaignCtx, input.estimatedCostCents);
    return { legacy, cap: caps.find((c) => c.capability === "content_text") || caps.find((c) => c.capability === "chat")!, campaignCtx, cost };
  });

  let variants: Array<any> | null = null;
  try {
    if (cap && cap.enabled && cap.provider !== "fallback") {
      const cfg = resolvedToAgentConfig(legacy, cap);
      const llmProvider = cfg.provider === "openai_compatible" ? "openai" : cfg.provider;
      const { getLlmAdapter } = await import("../ai/llm/registry.js");
      const adapter = getLlmAdapter(llmProvider);
      const system = [
        "You are NEXUS AI, an expert ad and marketing strategist/copywriter.",
        "Generate high-quality, channel-appropriate content: strong hook, clear value, and a specific CTA.",
        "Be useful and concrete. Do not invent facts, prices, guarantees, or claims not provided. Respect compliance and consent.",
        campaignCtx?.goal ? `Campaign goal: ${campaignCtx.goal}` : "",
        (campaignCtx && campaignCtx.budgetCents != null) ? `Campaign budget: ${(campaignCtx.budgetCents/100).toFixed(2)} total, ${(campaignCtx.spentCents/100).toFixed(2)} spent, ${((campaignCtx.remainingCents ?? Math.max(0, campaignCtx.budgetCents - campaignCtx.spentCents))/100).toFixed(2)} remaining. Plan creative/calls-to-action that are efficient within this budget; do not assume spend beyond it.` : "",
        `Return ONLY a JSON object: {"variants":[{"title":"...","body":"...","hook":"...","cta":"..."}]} with ${variantsCount} variant(s).`,
      ].filter(Boolean).join(" ");
      const prompt = [
        `Channel: ${input.channel}`,
        `Topic/goal: ${input.topic}`,
        input.audience ? `Audience: ${input.audience}` : null,
        input.tone ? `Tone: ${input.tone}` : null,
        input.offer ? `Offer/details: ${input.offer}` : null,
        "Optimize for engagement and conversion while staying accurate, safe, and cost-aware.",
      ].filter(Boolean).join("\n");
      const result = await adapter.complete({ system, messages: [{ role: "user", content: prompt }], model: cfg.model, apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, temperature: Math.min(0.8, (cfg.temperature ?? 0.7)), maxTokens: 1000 });
      const cleaned = result.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
      const start = cleaned.indexOf("{"); const end = cleaned.lastIndexOf("}");
      const parsed = JSON.parse(start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned);
      const arr = Array.isArray(parsed?.variants) ? parsed.variants : [];
      if (arr.length) {
        variants = arr.slice(0, variantsCount).map((v: any, i: number) => ({
          title: String(v?.title || `${input.topic} (${i + 1})`).slice(0, 200),
          channel: input.channel,
          body: String(v?.body || "").trim().slice(0, 10000) || `${input.topic}. Reply to learn more.`,
          aiGenerated: true,
          metadata: { generated: true, topic: input.topic, type: "text", mode: "llm", provider: cap.provider, model: cap.model || null, hook: v?.hook, cta: v?.cta, ...(campaignCtx ? { campaignId: campaignCtx.id } : {}) },
        }));
      }
    }
  } catch {
    variants = null;
  }

  if (!variants) {
    variants = Array.from({ length: variantsCount }).map((_, i) => {
      const tone = input.tone ? `${input.tone} tone. ` : "";
      const offer = input.offer ? ` ${input.offer}` : "";
      const audience = input.audience ? ` for ${input.audience}` : "";
      const budgetNote = campaignCtx?.goal ? ` (${campaignCtx.goal})` : "";
      return { title: `${input.topic} (${i + 1})`, channel: input.channel, body: `${tone}${input.topic}${audience}${budgetNote}.${offer} Reply to learn more or book now.`.trim(), aiGenerated: true, metadata: { generated: true, topic: input.topic, type: "text", mode: "template", ...(campaignCtx ? { campaignId: campaignCtx.id } : {}) } };
    });
  }

  const created = [];
  for (const v of variants) created.push(await createContent(organizationId, userId, v));
  if (campaignCtx && cost > 0) {
    await withTenantTransaction(organizationId, userId, async (client) => recordAiSpend(client, organizationId, campaignCtx.id, cost, "content_text", { variants: variantsCount }));
  }
  return { items: created, campaign: campaignCtx ? { id: campaignCtx.id, budgetCents: campaignCtx.budgetCents, spentCents: campaignCtx.spentCents + cost, remainingCents: campaignCtx.remainingCents == null ? null : Math.max(0, campaignCtx.remainingCents - cost) } : null };
}

export async function generateImageContent(organizationId: string, userId: string, input: { channel: string; prompt: string; title?: string | undefined; size?: string | undefined; campaignId?: string | undefined; estimatedCostCents?: number | undefined }) {
  const { cap, campaignCtx, cost } = await withTenantTransaction(organizationId, userId, async (client) => {
    const caps = await getResolvedCapabilities(organizationId, client);
    const cap = caps.find((c) => c.capability === "image")!;
    const campaignCtx = await getCampaignBudgetContext(client, input.campaignId);
    const cost = ensureBudgetAllows(campaignCtx, input.estimatedCostCents);
    return { cap, campaignCtx, cost };
  });
  if (!cap || !cap.enabled || !cap.apiKey) throw badRequest("Image generation is not configured. Configure the 'image' capability (provider, API key, and base URL/model if needed) in Settings → AI providers.");
  const res = await generateImage({ prompt: input.prompt, size: input.size, provider: cap.provider, model: cap.model, apiKey: cap.apiKey, baseUrl: cap.baseUrl });
  const title = input.title?.trim() || `Generated image: ${input.prompt.slice(0, 60)}`;
  const item = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO content_items (organization_id,title,channel,status,body,media,target,created_by_user_id,ai_generated,metadata)
       VALUES ($1,$2,$3,'draft',$4,$5::jsonb,'{}'::jsonb,$6,true,$7::jsonb) RETURNING *`,
      [organizationId, title, input.channel, input.prompt, JSON.stringify([{ type: "image", url: res.url, mimeType: res.mimeType || "image/png", prompt: input.prompt, provider: res.provider, model: res.model }]), userId, JSON.stringify({ generated: true, type: "image", prompt: input.prompt, model: res.model, size: input.size || "1024x1024", provider: res.provider, ...(campaignCtx ? { campaignId: campaignCtx.id } : {}), ...(res.metadata || {}) })],
    );
    if (campaignCtx && cost > 0) await recordAiSpend(client, organizationId, campaignCtx.id, cost, "image", { provider: res.provider, model: res.model });
    await recordAudit({ organizationId, actorUserId: userId, action: "content.image_generated", resourceType: "content_item", resourceId: rows[0].id, metadata: { channel: input.channel, provider: res.provider, model: res.model, campaignId: campaignCtx?.id } }, client);
    return map(rows[0]);
  });
  return { item, campaign: campaignCtx ? { id: campaignCtx.id, budgetCents: campaignCtx.budgetCents, spentCents: campaignCtx.spentCents + cost, remainingCents: campaignCtx.remainingCents == null ? null : Math.max(0, campaignCtx.remainingCents - cost) } : null };
}

export async function generateVideoContent(organizationId: string, userId: string, input: { channel: string; prompt: string; title?: string | undefined; durationSeconds?: number | undefined; aspectRatio?: string | undefined; imageUrl?: string | undefined; campaignId?: string | undefined; estimatedCostCents?: number | undefined }) {
  const { cap, campaignCtx, cost } = await withTenantTransaction(organizationId, userId, async (client) => {
    const caps = await getResolvedCapabilities(organizationId, client);
    const cap = caps.find((c) => c.capability === "video")!;
    const campaignCtx = await getCampaignBudgetContext(client, input.campaignId);
    const cost = ensureBudgetAllows(campaignCtx, input.estimatedCostCents);
    return { cap, campaignCtx, cost };
  });
  if (!cap || !cap.enabled || !cap.apiKey) throw badRequest("Video generation is not configured. Configure the 'video' capability (e.g. Runway) with provider, API key, and model in Settings → AI providers.");
  const res = await generateVideo({ prompt: input.prompt, durationSeconds: input.durationSeconds, aspectRatio: input.aspectRatio, imageUrl: input.imageUrl ?? null, provider: cap.provider, model: cap.model, apiKey: cap.apiKey, baseUrl: cap.baseUrl });
  const title = input.title?.trim() || `Generated video: ${input.prompt.slice(0, 60)}`;
  const item = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO content_items (organization_id,title,channel,status,body,media,target,created_by_user_id,ai_generated,metadata)
       VALUES ($1,$2,$3,'draft',$4,$5::jsonb,'{}'::jsonb,$6,true,$7::jsonb) RETURNING *`,
      [organizationId, title, input.channel, input.prompt, JSON.stringify([{ type: "video", url: res.url, mimeType: res.mimeType || "video/mp4", prompt: input.prompt, provider: res.provider, model: res.model }]), userId, JSON.stringify({ generated: true, type: "video", prompt: input.prompt, model: res.model, provider: res.provider, ...(campaignCtx ? { campaignId: campaignCtx.id } : {}), ...(res.metadata || {}) })],
    );
    if (campaignCtx && cost > 0) await recordAiSpend(client, organizationId, campaignCtx.id, cost, "video", { provider: res.provider, model: res.model });
    await recordAudit({ organizationId, actorUserId: userId, action: "content.video_generated", resourceType: "content_item", resourceId: rows[0].id, metadata: { channel: input.channel, provider: res.provider, model: res.model, campaignId: campaignCtx?.id } }, client);
    return map(rows[0]);
  });
  return { item, campaign: campaignCtx ? { id: campaignCtx.id, budgetCents: campaignCtx.budgetCents, spentCents: campaignCtx.spentCents + cost, remainingCents: campaignCtx.remainingCents == null ? null : Math.max(0, campaignCtx.remainingCents - cost) } : null };
}

async function performContentPublish(organizationId: string, userId: string, id: string, opts: { mode: "publish_now" | "schedule"; scheduledAt?: string | null }, client: any) {
  const externalPostId = `log_${Date.now()}`;
  const { rows } = await client.query(`UPDATE content_items SET status=$2, published_at=CASE WHEN $2='published' THEN now() ELSE published_at END, scheduled_at=COALESCE($3, scheduled_at), external_post_id=$4, result=$5::jsonb, updated_at=now() WHERE id=$1 RETURNING *`,
    [id, opts.mode === "schedule" ? "scheduled" : "published", opts.scheduledAt ? new Date(opts.scheduledAt) : null, externalPostId, JSON.stringify({ delivery: "scaffold-log", note: "Connect Meta Page/IG publishing API for live posting." })]);
  await recordAudit({ organizationId, actorUserId: userId, action: opts.mode === "schedule" ? "content.scheduled" : "content.published", resourceType: "content_item", resourceId: id, metadata: { approvedOrAuto: true } }, client);
  return { item: map(rows[0]) };
}

export async function executeApprovedContentPublish(organizationId: string, userId: string, id: string, payload: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM content_items WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Content item not found");
    const mode = payload?.mode === "schedule" || payload?.scheduledAt ? "schedule" : "publish_now";
    return performContentPublish(organizationId, userId, id, { mode, scheduledAt: payload?.scheduledAt ?? null }, client);
  });
}

export async function requestPublishContent(organizationId: string, userId: string, id: string, opts: { mode: "publish_now" | "schedule"; scheduledAt?: string | undefined }) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM content_items WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Content item not found");
    const item = cur.rows[0];
    const actionType = opts.mode === "schedule" || opts.scheduledAt ? "content.schedule" : "content.publish";
    const evaluation = await evaluateAction(organizationId, userId, {
      actionType, riskLevel: "high", title: `Publish content: ${item.title ?? id}`, reason: "Publishing/scheduling public content is an important action.", resourceType: "content_item", resourceId: id,
      payload: { channel: item.channel, mode: opts.mode, scheduledAt: opts.scheduledAt ?? null }, requestedBySource: "user",
    }, client);
    if (evaluation.decision === "blocked") throw badRequest(evaluation.reason);
    if (evaluation.decision === "require_approval") {
      const req = await createApprovalRequest(organizationId, userId, { actionType, riskLevel: evaluation.riskLevel, title: `Approve ${opts.mode === "schedule" ? "scheduling" : "publishing"}: ${item.title ?? item.channel}`, reason: evaluation.reason, resourceType: "content_item", resourceId: id, payload: { channel: item.channel, mode: opts.mode, scheduledAt: opts.scheduledAt ?? null, bodyPreview: String(item.body ?? "").slice(0, 200) }, requestedBySource: "user" }, client);
      const { rows } = await client.query(`UPDATE content_items SET status='pending_approval', approval_request_id=$2, scheduled_at=COALESCE($3, scheduled_at), updated_at=now() WHERE id=$1 RETURNING *`, [id, req.id, opts.scheduledAt ? new Date(opts.scheduledAt) : null]);
      await recordAudit({ organizationId, actorUserId: userId, action: "content.publish_approval_requested", resourceType: "content_item", resourceId: id, metadata: { approvalRequestId: req.id } }, client);
      return { item: map(rows[0]), approval: req, executed: false };
    }
    const res = await performContentPublish(organizationId, userId, id, { mode: opts.mode, scheduledAt: opts.scheduledAt ?? null }, client);
    return { ...res, approval: null, executed: true };
  });
}
