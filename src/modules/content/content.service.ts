import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";
import { aiBudgetExceeded, getAiConfigRow, getResolvedCapabilities, recordAiUsage, resolvedToAgentConfig } from "../ai/ai.service.js";
import { mediaMonthlyLimitReached, recordMediaUsage } from "../ai/ai-budget.js";
import { generateImage, generateVideo } from "../ai/media/providers.js";

function map(row: any) {
  const metadata = row.metadata ?? {};
  // Scaffold/log publishes carry a synthetic log_* external id: they were
  // recorded locally, never posted externally. Never surface them (including
  // legacy rows already stored as 'published') as published.
  const isLogRecord = typeof row.external_post_id === "string" && row.external_post_id.startsWith("log_");
  const displayStatus = isLogRecord && (row.status === "published" || row.status === "approved") ? "recorded" : row.status;
  // Template fallbacks (metadata.mode='template') are string interpolation,
  // not AI generation, even on legacy rows stored with ai_generated=true.
  const aiGenerated = Boolean(row.ai_generated) && metadata?.mode !== "template";
  return { id: row.id, title: row.title, channel: row.channel, status: displayStatus, body: row.body, media: row.media ?? [], target: row.target ?? {}, scheduledAt: row.scheduled_at?.toISOString?.() ?? row.scheduled_at ?? null, publishedAt: isLogRecord ? null : row.published_at?.toISOString?.() ?? row.published_at ?? null, approvalRequestId: row.approval_request_id, externalPostId: row.external_post_id, recorded: isLogRecord, result: row.result ?? null, aiGenerated, metadata, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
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
  const { legacy, cap, campaignCtx, cost, budgetExceeded } = await withTenantTransaction(organizationId, userId, async (client) => {
    const legacy = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilities(organizationId, client);
    const campaignCtx = await getCampaignBudgetContext(client, input.campaignId);
    const cost = ensureBudgetAllows(campaignCtx, input.estimatedCostCents);
    const budgetExceeded = await aiBudgetExceeded(client, organizationId);
    return { legacy, cap: caps.find((c) => c.capability === "content_text") || caps.find((c) => c.capability === "chat")!, campaignCtx, cost, budgetExceeded };
  });

  let variants: Array<any> | null = null;
  let llmUsage: { promptTokens?: number | undefined; completionTokens?: number | undefined; totalTokens?: number | undefined } | undefined;
  let llmLatencyMs: number | null = null;
  let llmAttempted = false;
  try {
    if (!budgetExceeded && cap && cap.enabled && cap.provider !== "fallback") {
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
      const llmStartedAt = Date.now();
      llmAttempted = true;
      const result = await adapter.complete({ system, messages: [{ role: "user", content: prompt }], model: cfg.model, apiKey: cfg.apiKey, baseUrl: cfg.baseUrl, temperature: Math.min(0.8, (cfg.temperature ?? 0.7)), maxTokens: 1000, provider: cfg.provider });
      llmUsage = result.usage;
      llmLatencyMs = Date.now() - llmStartedAt;
      const cleaned = result.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
      const start = cleaned.indexOf("{"); const end = cleaned.lastIndexOf("}");
      const parsed = JSON.parse(start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned);
      const arr = Array.isArray(parsed?.variants) ? parsed.variants : [];
      if (arr.length) {
        variants = arr.slice(0, variantsCount).map((v: any, i: number) => {
          const llmBody = String(v?.body || "").trim().slice(0, 10000);
          // An LLM variant with an empty body gets a template sentence: it must
          // not be labelled AI-generated (the UI "AI" badge consumes this flag).
          return {
            title: String(v?.title || `${input.topic} (${i + 1})`).slice(0, 200),
            channel: input.channel,
            body: llmBody || `${input.topic}. Reply to learn more.`,
            aiGenerated: Boolean(llmBody),
            metadata: { generated: Boolean(llmBody), topic: input.topic, type: "text", mode: llmBody ? "llm" : "template", provider: cap.provider, model: cap.model || null, hook: v?.hook, cta: v?.cta, ...(campaignCtx ? { campaignId: campaignCtx.id } : {}) },
          };
        });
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
      // Template fallback is deterministic interpolation, not AI output:
      // aiGenerated must be false (the UI "AI" badge consumes this flag) and
      // metadata.mode='template' records how it was actually produced.
      return { title: `${input.topic} (${i + 1})`, channel: input.channel, body: `${tone}${input.topic}${audience}${budgetNote}.${offer} Reply to learn more or book now.`.trim(), aiGenerated: false, metadata: { generated: false, templateFallback: true, topic: input.topic, type: "text", mode: "template", ...(campaignCtx ? { campaignId: campaignCtx.id } : {}) } };
    });
  }

  const created = [];
  for (const v of variants) created.push(await createContent(organizationId, userId, v));
  // Charge recorded spend only when the provider actually produced content;
  // a deterministic template fallback incurred no provider cost.
  if (campaignCtx && cost > 0 && variants.some((v: any) => v.aiGenerated)) {
    await withTenantTransaction(organizationId, userId, async (client) => recordAiSpend(client, organizationId, campaignCtx.id, cost, "content_text", { variants: variantsCount, estimated: true }));
  }
  if (llmAttempted) {
    await withTenantTransaction(organizationId, userId, async (client) => recordAiUsage(client, {
      organizationId, userId, capability: "content_text", provider: cap.provider, model: cap.model,
      usage: llmUsage, latencyMs: llmLatencyMs, source: "content", forceRecord: true,
    }));
  }
  return { items: created, campaign: campaignCtx ? { id: campaignCtx.id, budgetCents: campaignCtx.budgetCents, spentCents: campaignCtx.spentCents + cost, remainingCents: campaignCtx.remainingCents == null ? null : Math.max(0, campaignCtx.remainingCents - cost) } : null };
}

export async function generateImageContent(organizationId: string, userId: string, input: { channel: string; prompt: string; title?: string | undefined; size?: string | undefined; campaignId?: string | undefined; estimatedCostCents?: number | undefined }) {
  const { cap, campaignCtx, cost, budgetExceeded, mediaCapped } = await withTenantTransaction(organizationId, userId, async (client) => {
    const caps = await getResolvedCapabilities(organizationId, client);
    const cap = caps.find((c) => c.capability === "image")!;
    const campaignCtx = await getCampaignBudgetContext(client, input.campaignId);
    const cost = ensureBudgetAllows(campaignCtx, input.estimatedCostCents);
    const budgetExceeded = await aiBudgetExceeded(client, organizationId);
    const mediaCapped = await mediaMonthlyLimitReached(client, organizationId);
    return { cap, campaignCtx, cost, budgetExceeded, mediaCapped };
  });
  if (budgetExceeded) throw badRequest("Monthly AI token budget exceeded for this workspace. Generation is paused until the budget resets or the operator raises it.");
  if (mediaCapped) throw badRequest("Monthly media generation limit reached for this workspace. Increase AI_MEDIA_MAX_EVENTS_PER_ORG_PER_MONTH or wait for the monthly reset.");
  if (!cap || !cap.enabled || !cap.apiKey) throw badRequest("Image generation is not configured. Configure the 'image' capability (provider, API key, and base URL/model if needed) in Settings → Advanced AI options → Image generation card.");
  const imageStartedAt = Date.now();
  const res = await generateImage({ prompt: input.prompt, size: input.size, provider: cap.provider, model: cap.model, apiKey: cap.apiKey, baseUrl: cap.baseUrl });
  const imageLatencyMs = Date.now() - imageStartedAt;
  const title = input.title?.trim() || `Generated image: ${input.prompt.slice(0, 60)}`;
  const item = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO content_items (organization_id,title,channel,status,body,media,target,created_by_user_id,ai_generated,metadata)
       VALUES ($1,$2,$3,'draft',$4,$5::jsonb,'{}'::jsonb,$6,true,$7::jsonb) RETURNING *`,
      [organizationId, title, input.channel, input.prompt, JSON.stringify([{ type: "image", url: res.url, mimeType: res.mimeType || "image/png", prompt: input.prompt, provider: res.provider, model: res.model }]), userId, JSON.stringify({ generated: true, type: "image", prompt: input.prompt, model: res.model, size: input.size || "1024x1024", provider: res.provider, ...(campaignCtx ? { campaignId: campaignCtx.id } : {}), ...(res.metadata || {}) })],
    );
    if (campaignCtx && cost > 0) await recordAiSpend(client, organizationId, campaignCtx.id, cost, "image", { provider: res.provider, model: res.model, estimated: true });
    await recordAiUsage(client, { organizationId, userId, capability: "image", provider: res.provider, model: res.model, usage: undefined, forceRecord: true, latencyMs: imageLatencyMs, source: "content" });
    // Media metering: one unit per successfully generated asset (only after
    // the provider succeeded and the item was stored).
    await recordMediaUsage(client, { organizationId, userId, kind: "image_generated", units: 1, source: "content_image" });
    await recordAudit({ organizationId, actorUserId: userId, action: "content.image_generated", resourceType: "content_item", resourceId: rows[0].id, metadata: { channel: input.channel, provider: res.provider, model: res.model, campaignId: campaignCtx?.id } }, client);
    return map(rows[0]);
  });
  return { item, campaign: campaignCtx ? { id: campaignCtx.id, budgetCents: campaignCtx.budgetCents, spentCents: campaignCtx.spentCents + cost, remainingCents: campaignCtx.remainingCents == null ? null : Math.max(0, campaignCtx.remainingCents - cost) } : null };
}

export async function generateVideoContent(organizationId: string, userId: string, input: { channel: string; prompt: string; title?: string | undefined; durationSeconds?: number | undefined; aspectRatio?: string | undefined; imageUrl?: string | undefined; campaignId?: string | undefined; estimatedCostCents?: number | undefined }) {
  const { cap, campaignCtx, cost, budgetExceeded, mediaCapped } = await withTenantTransaction(organizationId, userId, async (client) => {
    const caps = await getResolvedCapabilities(organizationId, client);
    const cap = caps.find((c) => c.capability === "video")!;
    const campaignCtx = await getCampaignBudgetContext(client, input.campaignId);
    const cost = ensureBudgetAllows(campaignCtx, input.estimatedCostCents);
    const budgetExceeded = await aiBudgetExceeded(client, organizationId);
    const mediaCapped = await mediaMonthlyLimitReached(client, organizationId);
    return { cap, campaignCtx, cost, budgetExceeded, mediaCapped };
  });
  if (budgetExceeded) throw badRequest("Monthly AI token budget exceeded for this workspace. Generation is paused until the budget resets or the operator raises it.");
  if (mediaCapped) throw badRequest("Monthly media generation limit reached for this workspace. Increase AI_MEDIA_MAX_EVENTS_PER_ORG_PER_MONTH or wait for the monthly reset.");
  if (!cap || !cap.enabled || !cap.apiKey) throw badRequest("Video generation is not configured. Configure the 'video' capability (e.g. Runway) with provider, API key, and model in Settings → Advanced AI options → Video generation card.");
  const videoStartedAt = Date.now();
  const res = await generateVideo({ prompt: input.prompt, durationSeconds: input.durationSeconds, aspectRatio: input.aspectRatio, imageUrl: input.imageUrl ?? null, provider: cap.provider, model: cap.model, apiKey: cap.apiKey, baseUrl: cap.baseUrl });
  const videoLatencyMs = Date.now() - videoStartedAt;
  const title = input.title?.trim() || `Generated video: ${input.prompt.slice(0, 60)}`;
  const item = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO content_items (organization_id,title,channel,status,body,media,target,created_by_user_id,ai_generated,metadata)
       VALUES ($1,$2,$3,'draft',$4,$5::jsonb,'{}'::jsonb,$6,true,$7::jsonb) RETURNING *`,
      [organizationId, title, input.channel, input.prompt, JSON.stringify([{ type: "video", url: res.url, mimeType: res.mimeType || "video/mp4", prompt: input.prompt, provider: res.provider, model: res.model }]), userId, JSON.stringify({ generated: true, type: "video", prompt: input.prompt, model: res.model, provider: res.provider, ...(campaignCtx ? { campaignId: campaignCtx.id } : {}), ...(res.metadata || {}) })],
    );
    if (campaignCtx && cost > 0) await recordAiSpend(client, organizationId, campaignCtx.id, cost, "video", { provider: res.provider, model: res.model, estimated: true });
    await recordAiUsage(client, { organizationId, userId, capability: "video", provider: res.provider, model: res.model, usage: undefined, forceRecord: true, latencyMs: videoLatencyMs, source: "content" });
    await recordMediaUsage(client, { organizationId, userId, kind: "video_generated", units: 1, source: "content_video" });
    await recordAudit({ organizationId, actorUserId: userId, action: "content.video_generated", resourceType: "content_item", resourceId: rows[0].id, metadata: { channel: input.channel, provider: res.provider, model: res.model, campaignId: campaignCtx?.id } }, client);
    return map(rows[0]);
  });
  return { item, campaign: campaignCtx ? { id: campaignCtx.id, budgetCents: campaignCtx.budgetCents, spentCents: campaignCtx.spentCents + cost, remainingCents: campaignCtx.remainingCents == null ? null : Math.max(0, campaignCtx.remainingCents - cost) } : null };
}

async function performContentPublish(organizationId: string, userId: string, id: string, opts: { mode: "publish_now" | "schedule"; scheduledAt?: string | null; approvalRequestId?: string | null }, client: any) {
  // No live publishing connector exists in this path: the external id is
  // synthetic (log_<ts>), so this must never claim 'published'. publish_now
  // is stored as 'approved' (approved and recorded locally, awaiting a live
  // connector) with published_at NULL, metadata.mode='log'/published=false
  // and result.delivery='scaffold-log'; map() surfaces log records as
  // status='recorded'. 'recorded' is not a storable content status (CHECK
  // constraint has draft/pending_approval/approved/scheduled/published/
  // failed/cancelled) and adding one would need a migration.
  const externalPostId = `log_${Date.now()}`;
  const isSchedule = opts.mode === "schedule";
  // CAS transition: only an item still awaiting this step (draft / pending
  // this approval / scheduled) may be recorded. A second approval for the
  // same item (orphaned by a re-request) or a double-click execution finds
  // status='approved' or a different approval_request_id and is refused
  // instead of overwriting the first record with a new synthetic id.
  const { rows } = await client.query(`UPDATE content_items SET status=$2, published_at=NULL, scheduled_at=COALESCE($3, scheduled_at), external_post_id=$4, result=$5::jsonb, metadata=metadata || $6::jsonb, updated_at=now() WHERE id=$1 AND status IN ('draft','pending_approval','scheduled') AND ($7::uuid IS NULL OR approval_request_id=$7) RETURNING *`,
    [id, isSchedule ? "scheduled" : "approved", opts.scheduledAt ? new Date(opts.scheduledAt) : null, externalPostId, JSON.stringify({ delivery: "scaffold-log", mode: "log", published: false, recorded: true, note: "Recorded locally via scaffold-log; not posted externally. Connect Meta Page/IG publishing API for live posting." }), JSON.stringify({ mode: "log", delivery: "scaffold-log", published: false, recorded: true, externalPostId }), opts.approvalRequestId ?? null]);
  if (!rows[0]) throw badRequest("Content is no longer in a publishable state (already recorded, superseded approval, or changed). Refresh and try again.");
  await recordAudit({ organizationId, actorUserId: userId, action: isSchedule ? "content.scheduled" : "content.publish_recorded_log", resourceType: "content_item", resourceId: id, metadata: { approvedOrAuto: true, mode: "log", delivery: "scaffold-log", published: false, externalPostId } }, client);
  return { item: map(rows[0]) };
}

export async function executeApprovedContentPublish(organizationId: string, userId: string, id: string, payload: any, approvalRequestId?: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM content_items WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Content item not found");
    const mode = payload?.mode === "schedule" || payload?.scheduledAt ? "schedule" : "publish_now";
    return performContentPublish(organizationId, userId, id, { mode, scheduledAt: payload?.scheduledAt ?? null, approvalRequestId: approvalRequestId ?? null }, client);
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
