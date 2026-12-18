import { createHash } from "node:crypto";
import { withTenantTransaction } from "../../db.js";
import { badRequest, conflict } from "../../errors.js";
import { decryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";
import { buildMetaAdPayloads, createPausedMetaAd, MetaPublishError, metaAdSpecSchema, postMetaAdObject, type MetaAdSpec, type MetaStage } from "./meta-publisher.js";
import { env } from "../../config/env.js";

const enabled = () => process.env.META_AD_PUBLISH_MODE === "paused_only";
const numeric = (s: unknown) => typeof s === "string" && /^\d{1,30}$/.test(s);

/** Unreadable publishing credentials fail closed with a controlled state, never a 500. */
function readPublishingToken(row: { secrets_encrypted?: unknown }): string {
  let secrets: any;
  try { secrets = JSON.parse(decryptSecret(String(row.secrets_encrypted ?? ""))); }
  catch { throw conflict("Meta publishing credentials cannot be read. Reconnect Meta before attempting a publication action."); }
  if (!secrets || typeof secrets.publishingAccessToken !== "string")
    throw conflict("Meta publishing credentials cannot be read. Reconnect Meta before attempting a publication action.");
  return secrets.publishingAccessToken as string;
}

export async function getMetaPublishingControls(orgId:string,userId:string) {
  return withTenantTransaction(orgId,userId,async client => {
    const control=(await client.query('SELECT paused_creation_enabled FROM meta_publishing_controls WHERE organization_id=$1',[orgId])).rows[0];
    const integration=(await client.query(`SELECT config,secrets_encrypted FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'`,[orgId])).rows[0];
    let hasPublishingToken=false;
    try {hasPublishingToken=typeof JSON.parse(decryptSecret(integration?.secrets_encrypted)).publishingAccessToken==='string';} catch { /* missing or invalid credentials */ }
    const expiresAt=integration?.config?.publishingTokenExpiresAt ?? null;
    return {serverAvailable:enabled(),workspaceEnabled:!!control?.paused_creation_enabled,
      publishingAuthorized:hasPublishingToken && !!expiresAt && Date.parse(expiresAt)>Date.now()+3600_000,
      selectedAccountId:integration?.config?.adAccountId ?? null,
      activationAvailable:false,
      blockers:[...(!enabled()?['This server has not enabled PAUSED Meta ad creation (META_AD_PUBLISH_MODE).']:[]),
        ...(!control?.paused_creation_enabled?['An owner/admin must enable PAUSED ad creation for this workspace.']:[]),
        ...(!hasPublishingToken || !expiresAt || Date.parse(expiresAt)<=Date.now()+3600_000?['Connect a separate Meta publishing authorization; read-only access is not enough.']:[]),
        ...(!integration?.config?.adAccountId?['Select a Meta ad account in connection setup.']:[])],
    };
  });
}

export async function setMetaPublishingControls(orgId:string,userId:string,allow:boolean) {
  if(allow && !enabled()) throw badRequest('This server has not enabled PAUSED Meta ad creation. No workspace setting changed.');
  return withTenantTransaction(orgId,userId,async client => {
    if(allow) {
      const connection=(await client.query(`SELECT config,secrets_encrypted FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'`,[orgId])).rows[0];
      let token:string|undefined;
      try {token=JSON.parse(decryptSecret(connection?.secrets_encrypted)).publishingAccessToken;} catch { /* absent */ }
      if(!connection?.config?.adAccountId || typeof token!=='string' || !connection.config.publishingTokenExpiresAt || Date.parse(connection.config.publishingTokenExpiresAt)<=Date.now()+3600_000)
        throw badRequest('Select a Meta ad account and connect an unexpired publishing authorization before enabling PAUSED creation.');
    }
    await client.query(`INSERT INTO meta_publishing_controls(organization_id,paused_creation_enabled) VALUES($1,$2)
      ON CONFLICT(organization_id) DO UPDATE SET paused_creation_enabled=$2,updated_at=now()`,[orgId,allow]);
    await recordAudit({organizationId:orgId,actorUserId:userId,action:allow?'ads.paused_creation_enabled':'ads.paused_creation_disabled',resourceType:'meta_publishing_controls',resourceId:orgId,metadata:{activationAvailable:false}},client);
    return {workspaceEnabled:allow,activationAvailable:false,message:allow?'PAUSED Meta creation enabled for this workspace. Every plan still requires a separate approval; no spend authorized.':'PAUSED Meta creation disabled for new requests and executions.'};
  });
}

export async function listMetaPublications(orgId: string,userId: string) {
  return withTenantTransaction(orgId,userId,async client => {
    const {rows}=await client.query(`SELECT plan_id,approval_request_id,status,in_flight_stage,campaign_id,adset_id,creative_id,ad_id,created_at,updated_at
      FROM meta_ad_publications WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100`,[orgId]);
    return {publications:rows.map(r=>({planId:r.plan_id,approvalRequestId:r.approval_request_id,status:r.status,
      inFlightStage:r.in_flight_stage,campaignId:r.campaign_id,adSetId:r.adset_id,creativeId:r.creative_id,adId:r.ad_id,
      createdAt:r.created_at,updatedAt:r.updated_at})),activationEnabled:false};
  });
}

/** No POST is possible from a preview. An explicit deployment gate + separate approval are mandatory. */
export async function requestPausedMetaPublication(orgId: string, userId: string, planId: string, input: MetaAdSpec) {
  if (!enabled()) throw badRequest("Meta paused creation is disabled on this server; no provider action was requested");
  const spec = metaAdSpecSchema.parse(input);
  if (Date.parse(spec.startAt) <= Date.now() + 60 * 60_000) throw badRequest("Start must be at least one hour in the future");
  return withTenantTransaction(orgId, userId, async client => {
    const gate=(await client.query('SELECT paused_creation_enabled FROM meta_publishing_controls WHERE organization_id=$1',[orgId])).rows[0];
    if(!gate?.paused_creation_enabled) throw badRequest('PAUSED Meta creation is off for this workspace; enable it in Ads first.');
    const plan = (await client.query(`SELECT p.name,p.status,p.provider,p.external_campaign_id,a.external_id,a.currency,a.spend_cap_cents
      FROM ad_campaign_plans p JOIN ad_accounts a ON a.id=p.ad_account_id AND a.organization_id=p.organization_id AND a.provider='meta'
      WHERE p.id=$1 AND p.organization_id=$2 FOR UPDATE OF p`, [planId, orgId])).rows[0];
    if (!plan || plan.provider !== 'meta' || plan.status !== 'draft' || plan.external_campaign_id)
      throw badRequest("Only a local draft linked to this workspace's Meta ad account can request publication");
    const accountId = String(plan.external_id).replace(/^act_/, '');
    if (!numeric(accountId) || plan.currency !== 'USD') throw badRequest('Publishing currently requires a numeric USD Meta account (budget in USD cents)');
    if (plan.spend_cap_cents === null || spec.lifetimeBudgetCents > Number(plan.spend_cap_cents))
      throw badRequest('A finite account spend cap must cover the complete approved lifetime budget');
    let phone: string | undefined;
    if (spec.destination === 'whatsapp') {
      const wa = (await client.query(`SELECT display_phone FROM whatsapp_accounts WHERE id=$1 AND organization_id=$2 AND status='active' AND verified_at IS NOT NULL`, [spec.whatsappAccountId, orgId])).rows[0];
      if (!wa) throw badRequest('WhatsApp destination must be a verified phone in this workspace');
      phone = String(wa.display_phone ?? '').replace(/[^+\d]/g, '');
    }
    buildMetaAdPayloads({ name: plan.name, spec, adAccountId: accountId, ...(phone ? { whatsappDisplayPhone: phone } : {}) });
    const token = (await client.query(`SELECT config,secrets_encrypted FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'`, [orgId])).rows[0];
    if (!token || token.config?.adAccountId !== accountId ||
        typeof JSON.parse(decryptSecret(token.secrets_encrypted)).publishingAccessToken !== 'string' ||
        !token.config?.publishingTokenExpiresAt || Date.parse(token.config.publishingTokenExpiresAt) <= Date.now() + 3600_000)
      throw badRequest('A separate, unexpired Meta publishing authorization is required');
    const decision = await evaluateAction(orgId, userId, {actionType:'ads.meta_publish',riskLevel:'critical',spendCents:spec.lifetimeBudgetCents,requestedBySource:'user'},client);
    if (decision.decision === 'blocked') throw badRequest(decision.reason);
    const frozen = JSON.stringify(spec);
    const hash = createHash('sha256').update(frozen).digest('hex');
    const approval = await createApprovalRequest(orgId,userId,{actionType:'ads.meta_publish',riskLevel:'critical',
      title:`Create PAUSED Meta ${spec.destination} ad: ${plan.name}`, reason:`Explicit PAUSED-object creation only. USD ${ (spec.lifetimeBudgetCents/100).toFixed(2) } lifetime cap; ${spec.startAt} – ${spec.endAt}. Activation requires separate authorization.`,
      resourceType:'ad_campaign_plan',resourceId:planId,requestedBySource:'user',
      payload:{specificationSha256:hash,accountId,destination:spec.destination,budgetCents:spec.lifetimeBudgetCents,specification:spec}},client);
    await client.query(`INSERT INTO meta_ad_publications (organization_id,plan_id,approval_request_id,account_id,specification,specification_sha256,destination_phone)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`, [orgId,planId,approval.id,accountId,frozen,hash,phone ?? null]);
    await recordAudit({organizationId:orgId,actorUserId:userId,action:'ad_plan.meta_creation_requested',resourceType:'ad_campaign_plan',resourceId:planId,metadata:{approvalId:approval.id,hash,destination:spec.destination,spendAuthorized:false}},client);
    return {approval,providerObjectsCreated:false,spendAuthorized:false};
  });
}

async function graphRead(id: string, fields: string, token: string): Promise<any> {
  if (!/^(?:act_)?\d{1,30}$/.test(id)) throw badRequest('Invalid Meta ID');
  const url = new URL(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${id}`);
  url.searchParams.set('fields',fields);
  let response: Response;
  try { response = await fetch(url,{headers:{authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(15000)}); }
  catch { throw badRequest('Meta verification unavailable; reconciliation required before any retry'); }
  if (!response.ok) throw badRequest(`Meta verification failed (HTTP ${response.status}); reconcile in Ads Manager`);
  return response.json();
}

async function graphCollection(path: string, params: Record<string,string>, token: string): Promise<any> {
  if (!/^(?:me\/accounts|act_\d{1,30}\/adimages)$/.test(path)) throw badRequest('Invalid Meta verification path');
  const url=new URL(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path}`);
  for(const [key,value] of Object.entries(params)) url.searchParams.set(key,value);
  let response:Response;
  try {response=await fetch(url,{headers:{authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch {throw badRequest('Meta asset/Page verification unavailable; no ad creation attempted');}
  if(!response.ok) throw badRequest(`Meta asset/Page verification failed (HTTP ${response.status}); no ad creation attempted`);
  return response.json();
}

/** Invoked only from a claimed approval. Every stage is marked unknown before its non-idempotent POST. */
export async function executeApprovedMetaPublication(orgId: string,userId: string,planId: string,approvalId: string,payload: any) {
  if (!enabled()) throw badRequest('Meta paused creation is disabled; no Meta request made');
  const prepared = await withTenantTransaction(orgId,userId,async client => {
    const gate=(await client.query('SELECT paused_creation_enabled FROM meta_publishing_controls WHERE organization_id=$1',[orgId])).rows[0];
    if(!gate?.paused_creation_enabled) throw badRequest('PAUSED Meta creation is off for this workspace; no provider call made');
    const row = (await client.query(`SELECT m.*,p.name,p.status AS plan_status,a.external_id,a.currency,a.spend_cap_cents,
      i.config,i.secrets_encrypted,r.status AS approval_status,r.payload AS approval_payload
      FROM meta_ad_publications m JOIN ad_campaign_plans p ON p.id=m.plan_id AND p.organization_id=m.organization_id
      JOIN ad_accounts a ON a.id=p.ad_account_id AND a.organization_id=m.organization_id AND a.provider='meta'
      JOIN approval_requests r ON r.id=m.approval_request_id AND r.organization_id=m.organization_id
      JOIN marketing_integrations i ON i.organization_id=m.organization_id AND i.provider='meta_ads'
      WHERE m.organization_id=$1 AND m.plan_id=$2 AND m.approval_request_id=$3 FOR UPDATE OF m`,[orgId,planId,approvalId])).rows[0];
    if (!row || row.status !== 'awaiting_approval' || row.approval_status !== 'executing' || row.plan_status !== 'draft' ||
      row.external_id.replace(/^act_/,'') !== row.account_id || row.config?.adAccountId !== row.account_id || row.currency !== 'USD' ||
      row.spend_cap_cents === null) throw badRequest('Approved Meta creation scope is stale or has already been attempted; reconcile before retry');
    const spec = metaAdSpecSchema.parse(row.specification);
    const hash = createHash('sha256').update(JSON.stringify(spec)).digest('hex');
    const approvedSpec = metaAdSpecSchema.safeParse(payload?.specification);
    if (hash !== row.specification_sha256 || payload?.specificationSha256 !== hash || row.approval_payload?.specificationSha256 !== hash ||
      payload?.accountId !== row.account_id || row.approval_payload?.accountId !== row.account_id ||
      !approvedSpec.success || JSON.stringify(approvedSpec.data) !== JSON.stringify(spec) ||
      spec.lifetimeBudgetCents > Number(row.spend_cap_cents) || Date.parse(spec.startAt) <= Date.now() + 3600_000)
      throw badRequest('Approved creative, targeting, schedule or capped budget changed; no Meta request made');
    if (!row.config?.publishingTokenExpiresAt || Date.parse(row.config.publishingTokenExpiresAt) <= Date.now()+3600_000)
      throw badRequest('Meta publishing authorization has expired');
    const token = readPublishingToken(row);
    let phone: string | undefined;
    if (spec.destination === 'whatsapp') {
      const wa = (await client.query(`SELECT display_phone FROM whatsapp_accounts WHERE id=$1 AND organization_id=$2 AND status='active' AND verified_at IS NOT NULL`,[spec.whatsappAccountId,orgId])).rows[0];
      if (!wa) throw badRequest('Approved WhatsApp destination is no longer verified');
      phone = String(wa.display_phone ?? '').replace(/[^+\d]/g,'');
      if (phone !== row.destination_phone) throw badRequest('Approved WhatsApp number changed; no Meta request made');
    }
    buildMetaAdPayloads({name:row.name,spec,adAccountId:row.account_id,...(phone ? {whatsappDisplayPhone:phone}:{})});
    return {name:row.name,spec,accountId:row.account_id,token,...(phone ? {whatsappDisplayPhone:phone}:{})};
  });
  // Read-only account verification before any POST. Do not trust a local account row.
  const account = await graphRead(`act_${prepared.accountId}`,'id,currency,account_status',prepared.token);
  if ((account.id !== `act_${prepared.accountId}` && account.id !== prepared.accountId) || account.currency !== 'USD' || account.account_status !== 1)
    throw badRequest('Meta account is not active or its currency differs from the approved USD budget');
  const pages=await graphCollection('me/accounts',{fields:'id,tasks',limit:'100'},prepared.token);
  const page=(pages.data ?? []).find((p:any)=>p.id === prepared.spec.pageId);
  if(!page || !Array.isArray(page.tasks) || !page.tasks.includes('ADVERTISE'))
    throw badRequest('Approved Page must grant ADVERTISE task to this Meta authorization; no ad creation attempted');
  const assets=await graphCollection(`act_${prepared.accountId}/adimages`,{hashes:JSON.stringify([prepared.spec.imageHash]),fields:'hash',limit:'10'},prepared.token);
  if(!(assets.data ?? []).some((image:any)=>image.hash === prepared.spec.imageHash))
    throw badRequest('Approved image hash was not found in the selected Meta ad account; no ad creation attempted');
  if(prepared.spec.destination === 'whatsapp') {
    const linked=await graphRead(prepared.spec.pageId,'id,whatsapp_number',prepared.token);
    const pagePhone=String(linked.whatsapp_number ?? '').replace(/[^\d]/g,'');
    if(linked.id !== prepared.spec.pageId || !pagePhone || pagePhone !== prepared.whatsappDisplayPhone?.replace(/[^\d]/g,''))
      throw badRequest('Meta Page does not confirm the approved WhatsApp destination; no ad creation attempted');
  }
  const checkpoint = async (stage:MetaStage,id:string) => withTenantTransaction(orgId,userId,async client => {
    if (!numeric(id)) throw badRequest('Invalid Meta receipt; reconcile before retry');
    const col = {campaign:'campaign_id',adset:'adset_id',creative:'creative_id',ad:'ad_id'}[stage];
    const updated = await client.query(`UPDATE meta_ad_publications SET ${col}=$4,in_flight_stage=NULL,status='creating',updated_at=now()
      WHERE organization_id=$1 AND plan_id=$2 AND approval_request_id=$3 AND in_flight_stage=$5 AND ${col} IS NULL RETURNING id`,[orgId,planId,approvalId,id,stage]);
    if (!updated.rows[0]) throw badRequest('Meta receipt checkpoint failed; reconcile before retry');
  });
  const paths:Record<MetaStage,string> = {campaign:'campaigns',adset:'adsets',creative:'adcreatives',ad:'ads'};
  const stages:MetaStage[] = ['campaign','adset','creative','ad'];
  let index=0;
  let receipt: Awaited<ReturnType<typeof createPausedMetaAd>>;
  try {
    receipt = await createPausedMetaAd({...prepared,adAccountId:prepared.accountId,
      post:async (path,body) => {
        const stage=stages[index++];
        if (!stage || path !== `act_${prepared.accountId}/${paths[stage]}` || (stage !== 'creative' && body.status !== 'PAUSED'))
          throw badRequest('Invalid paused Meta creation stage');
        await withTenantTransaction(orgId,userId,async client => {
          const prior = stage === 'campaign' ? 'TRUE' : `${{adset:'campaign_id',creative:'adset_id',ad:'creative_id'}[stage]} IS NOT NULL`;
          const result=await client.query(`UPDATE meta_ad_publications SET status='unknown',in_flight_stage=$4,attempt_count=attempt_count+1,updated_at=now()
            WHERE organization_id=$1 AND plan_id=$2 AND approval_request_id=$3 AND status IN ('awaiting_approval','creating') AND in_flight_stage IS NULL AND ${prior} RETURNING id`,[orgId,planId,approvalId,stage]);
          if (!result.rows[0]) throw badRequest('Meta stage already attempted; reconcile before retry');
        });
        return postMetaAdObject(path,body,prepared.token);
      },checkpoint});
  } catch (error) {
    // A definitive provider rejection means no object was created: record a
    // terminal failure (plan stays draft, so a corrected request is possible
    // thanks to the partial unique index). Ambiguous outcomes stay 'unknown'
    // and require reconciliation before anything else.
    if (error instanceof MetaPublishError && error.definitive) {
      await withTenantTransaction(orgId,userId,async client => {
        await client.query(`UPDATE meta_ad_publications SET status='failed',last_error=$4,updated_at=now()
          WHERE organization_id=$1 AND plan_id=$2 AND approval_request_id=$3 AND status IN ('creating','unknown') AND in_flight_stage IS NULL`,
          [orgId,planId,approvalId,`${error.message}`.slice(0,500)]);
        await recordAudit({organizationId:orgId,actorUserId:userId,action:'ad_plan.meta_creation_failed',resourceType:'ad_campaign_plan',resourceId:planId,metadata:{approvalId,definitive:true,providerStatus:error.status ?? null,providerCode:error.providerCode ?? null,spendAuthorized:false}},client);
      });
    }
    throw error;
  }
  // Verify provider statuses, not merely POST success. If any GET fails, leave creation as non-retryable.
  for (const id of [receipt.campaign,receipt.adset,receipt.ad]) {
    const item = await graphRead(id,'id,status',prepared.token);
    if (item.id !== id || item.status !== 'PAUSED') throw badRequest('Meta object not verified PAUSED; reconcile in Ads Manager');
  }
  await withTenantTransaction(orgId,userId,async client => {
    await client.query(`UPDATE meta_ad_publications SET status='paused_verified',in_flight_stage=NULL,updated_at=now() WHERE organization_id=$1 AND plan_id=$2 AND approval_request_id=$3 AND ad_id=$4`,[orgId,planId,approvalId,receipt.ad]);
    // Sync the plan with the real provider objects (PAUSED), so the plan list
    // and insights reflect them instead of a permanent 'draft'.
    await client.query(`UPDATE ad_campaign_plans SET status='paused',external_campaign_id=$3,last_synced_at=now(),updated_at=now()
      WHERE id=$1 AND organization_id=$2 AND status='draft' AND external_campaign_id IS NULL`,[planId,orgId,receipt.campaign]);
    await recordAudit({organizationId:orgId,actorUserId:userId,action:'ad_plan.meta_paused_verified',resourceType:'ad_campaign_plan',resourceId:planId,metadata:{approvalId,providerIds:receipt,spendAuthorized:false}},client);
  });
  return {status:'paused_verified',providerIds:receipt,spendAuthorized:false,note:'PAUSED in Meta; not activated or delivering'};
}

/**
 * Read-only reconciliation of an ambiguous ('unknown') publication: the
 * operator supplies the object IDs they see in Ads Manager; each is read from
 * Meta and must be PAUSED before it is recorded locally. Never creates or
 * activates anything, and never guesses IDs.
 */
export async function reconcileMetaPublication(orgId: string, userId: string, planId: string, input: { campaignId?: string | undefined; adsetId?: string | undefined; creativeId?: string | undefined; adId?: string | undefined }) {
  return withTenantTransaction(orgId, userId, async client => {
    const row = (await client.query(`SELECT m.*,i.config,i.secrets_encrypted FROM meta_ad_publications m
      JOIN marketing_integrations i ON i.organization_id=m.organization_id AND i.provider='meta_ads'
      WHERE m.organization_id=$1 AND m.plan_id=$2 ORDER BY m.created_at DESC LIMIT 1`,[orgId,planId])).rows[0];
    if (!row) throw badRequest('No Meta publication exists for this plan');
    if (!['unknown','creating'].includes(row.status)) throw badRequest(`Publication is '${row.status}'; reconciliation only applies to unknown/creating outcomes`);
    if (!row.config?.publishingTokenExpiresAt || Date.parse(row.config.publishingTokenExpiresAt) <= Date.now()) throw badRequest('Meta publishing authorization has expired; reconnect first');
    const token = readPublishingToken(row);
    const supplied: Array<[string, string | undefined, boolean]> = [
      ['campaign_id', input.campaignId, true], ['adset_id', input.adsetId, true],
      ['creative_id', input.creativeId, false], ['ad_id', input.adId, true],
    ];
    let verifiedAny = false;
    for (const [column, value, needsPaused] of supplied) {
      if (!value) continue;
      if (!numeric(value)) throw badRequest(`Invalid Meta ID for ${column}`);
      if (row[column] && row[column] !== value) throw badRequest(`Local record already has a different ${column}; refusing to overwrite`);
      const item = await graphRead(value, needsPaused ? 'id,status' : 'id', token);
      if (item.id !== value) throw badRequest(`Meta did not confirm ${column}`);
      if (needsPaused && item.status !== 'PAUSED') throw badRequest(`${column} ${value} is '${item.status}', not PAUSED; nothing recorded`);
      await client.query(`UPDATE meta_ad_publications SET ${column}=$2,updated_at=now() WHERE id=$1 AND organization_id=$3`, [row.id, value, orgId]);
      verifiedAny = true;
    }
    if (!verifiedAny) throw badRequest('Provide at least one Meta object ID to reconcile');
    const fresh = (await client.query(`SELECT campaign_id,adset_id,creative_id,ad_id FROM meta_ad_publications WHERE id=$1`,[row.id])).rows[0];
    const complete = fresh.campaign_id && fresh.adset_id && fresh.creative_id && fresh.ad_id;
    if (complete) {
      await client.query(`UPDATE meta_ad_publications SET status='paused_verified',in_flight_stage=NULL,updated_at=now() WHERE id=$1`,[row.id]);
      await client.query(`UPDATE ad_campaign_plans SET status='paused',external_campaign_id=$3,last_synced_at=now(),updated_at=now() WHERE id=$1 AND organization_id=$2 AND external_campaign_id IS NULL`,[planId,orgId,fresh.campaign_id]);
    }
    await recordAudit({organizationId:orgId,actorUserId:userId,action:'ad_plan.meta_publication_reconciled',resourceType:'ad_campaign_plan',resourceId:planId,metadata:{approvalId:row.approval_request_id,verifiedProviderIds:true,complete:Boolean(complete),spendAuthorized:false}},client);
    return { status: complete ? 'paused_verified' : 'unknown', verifiedIds: {campaignId:fresh.campaign_id,adsetId:fresh.adset_id,creativeId:fresh.creative_id,adId:fresh.ad_id}, spendAuthorized:false, note: complete ? 'All objects verified PAUSED in Meta and recorded.' : 'Some objects are still unverified; provide the remaining IDs from Ads Manager.' };
  });
}
