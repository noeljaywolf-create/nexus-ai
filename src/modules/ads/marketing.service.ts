import { withTenantTransaction } from '../../db.js';
import { badRequest, conflict, notFound } from '../../errors.js';
import { encryptSecret, decryptSecret } from '../../utils/crypto.js';
import { recordAudit } from '../audit/audit.service.js';
import { marketingSaveSchema, parseMarketingConfig, secretNames, type MarketingProvider, conversionPreviewSchema } from './marketing.schemas.js';
import { verifyMarketingAccess } from './marketing.verification.js';
import type { z } from 'zod';

const providers:MarketingProvider[]=['ga4','google_ads','meta_ads','search_console','bigquery'];

/**
 * Stored credentials are isolated per integration. A rotated/legacy/corrupt
 * ciphertext must never crash an unrelated settings read: it is surfaced as
 * keyError/credentialState so the UI can ask for a reconnect. Empty secrets
 * are never presented as a valid connection.
 */
function unpack(row:any):{secrets:Record<string,string>;keyError:boolean} {
  if(!row?.secrets_encrypted) return {secrets:{},keyError:false};
  try {
    const parsed=JSON.parse(decryptSecret(row.secrets_encrypted));
    return {secrets:parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Record<string,string>:{},keyError:false};
  } catch {
    return {secrets:{},keyError:true};
  }
}

function publicRow(provider:MarketingProvider,row:any) {
  const {secrets,keyError}=unpack(row);
  const capabilities = {
    ga4: { liveSync:false, liveConversions:false, liveAdPublishing:false, readAccess:true, reporting:true, setup:'connect_google' },
    google_ads: { liveSync:false, liveConversions:false, liveAdPublishing:false, readAccess:true, reporting:'scaffold', setup:'manual_or_advanced' },
    meta_ads: { liveSync:false, liveConversions:false, liveAdPublishing:false, readAccess:true, reporting:'read_only', setup:'connect_meta_or_manual' },
    search_console: { liveSync:false, liveConversions:false, liveAdPublishing:false, readAccess:true, reporting:true, setup:'connect_google' },
    bigquery: { liveSync:false, liveConversions:false, liveAdPublishing:false, readAccess:false, reporting:'enterprise_scaffold', setup:'advanced' },
  } as const;
  const cap = capabilities[provider];
  const credentialState = !row ? 'not_configured' : keyError ? 'invalid' : secretNames[provider].some(k=>Boolean(secrets[k])) ? 'available' : 'missing';
  return {provider,config:row?.config??{},hasSecrets:Object.fromEntries(secretNames[provider].map(k=>[k,Boolean(secrets[k])])),
    keyError,credentialState,
    status:!row?'not_configured':keyError?'credentials_invalid':provider==='bigquery'?'configured_scaffold':row.verified_at?'read_access_verified':row.verification?'check_failed':'saved_unverified',
    verifiedAt:provider==='bigquery'||keyError?null:row?.verified_at?.toISOString()??null,lastCheckedAt:row?.last_checked_at?.toISOString()??null,
    verification:keyError?null:row?.verification??null,revision:row?.revision??0,
    liveSync:cap.liveSync,liveConversions:cap.liveConversions,liveAdPublishing:cap.liveAdPublishing,
    capabilities:cap};
}

export async function listMarketingConfigurations(org:string,user:string|null) {
  return withTenantTransaction(org,user,async c=>{
    const {rows}=await c.query('SELECT * FROM marketing_integrations WHERE organization_id=$1',[org]);
    return {integrations:providers.map(p=>publicRow(p,rows.find(r=>r.provider===p)))};
  });
}

export async function saveMarketingConfiguration(org:string,user:string,provider:MarketingProvider,input:z.infer<typeof marketingSaveSchema>) {
  let config:ReturnType<typeof parseMarketingConfig>;
  try {config=parseMarketingConfig(provider,input.config);} catch(e) {if (e instanceof Error && e.name!=='ZodError') throw badRequest(e.message); throw e;}
  const allowed=new Set<string>(secretNames[provider]);
  if([...Object.keys(input.secrets??{}),...input.clearSecrets].some(k=>!allowed.has(k))) throw badRequest('These credential fields do not belong to the selected provider');
  if(input.clearSecrets.some(k=>input.secrets?.[k])) throw badRequest('Do not replace and clear the same secret in one request');
  return withTenantTransaction(org,user,async c=>{
    // Serializes first inserts as well as updates, without holding a network transaction.
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${org}:marketing:${provider}`]);
    const old=(await c.query('SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider=$2 FOR UPDATE',[org,provider])).rows[0];
    const unpacked=unpack(old);
    // Never silently replace an unreadable credential with an empty one. An
    // explicit re-entry of at least one credential (or an explicit clear) is
    // required to repair the stored record.
    if(unpacked.keyError && input.clearSecrets.length===0 &&
       !Object.values(input.secrets??{}).some(v=>typeof v==='string'&&v.trim().length>0))
      throw conflict('Stored credentials cannot be read. Re-enter the credentials for this provider to repair the connection. Nothing was changed.');
    const secrets={...unpacked.secrets};
    for(const k of input.clearSecrets) delete secrets[k];
    Object.assign(secrets,input.secrets??{});
    const {rows}=await c.query(`INSERT INTO marketing_integrations (organization_id,provider,config,secrets_encrypted) VALUES ($1,$2,$3,$4)
      ON CONFLICT (organization_id,provider) DO UPDATE SET config=$3,secrets_encrypted=$4,revision=marketing_integrations.revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now() RETURNING *`,[org,provider,JSON.stringify(config),encryptSecret(JSON.stringify(secrets))]);
    await recordAudit({organizationId:org,actorUserId:user,action:'marketing.configuration_saved',resourceType:'marketing_integration',metadata:{provider,revision:rows[0].revision,clearedSecretNames:input.clearSecrets,credentialRepair:unpacked.keyError}},c);
    return {integration:publicRow(provider,rows[0])};
  });
}

export async function verifyMarketingConfiguration(org:string,user:string,provider:MarketingProvider) {
  const snapshot=await withTenantTransaction(org,user,async c=>(await c.query('SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider=$2',[org,provider])).rows[0]);
  if(!snapshot) throw notFound('Save provider configuration before verifying');
  if(provider==='meta_ads' && !snapshot.config?.adAccountId) throw badRequest('Choose your Meta ad account before checking read access.');
  if(provider==='search_console' && !snapshot.config?.siteUrl) throw badRequest('Choose your Search Console site before checking read access.');
  const unpacked=unpack(snapshot);
  if(unpacked.keyError) throw conflict('Stored credentials cannot be read. Re-enter the credentials for this provider before checking access.');
  const verification=await verifyMarketingAccess(provider,parseMarketingConfig(provider,snapshot.config),unpacked.secrets);
  return withTenantTransaction(org,user,async c=>{
    const {rows}=await c.query(`UPDATE marketing_integrations SET verification=$4,last_checked_at=$5,verified_at=CASE WHEN $6 THEN $5::timestamptz ELSE NULL END
      WHERE organization_id=$1 AND provider=$2 AND revision=$3 RETURNING *`,[org,provider,snapshot.revision,JSON.stringify(verification),verification.checkedAt,verification.ok]);
    if(!rows[0]) throw conflict('Configuration changed during verification. Verify the latest saved settings again.');
    await recordAudit({organizationId:org,actorUserId:user,action:'marketing.access_checked',resourceType:'marketing_integration',metadata:{provider,ok:verification.ok,revision:snapshot.revision}},c);
    return {integration:publicRow(provider,rows[0])};
  });
}

export async function previewMarketingConversion(org:string,user:string,provider:MarketingProvider,input:z.infer<typeof conversionPreviewSchema>) {
  return withTenantTransaction(org,user,async c=>{
    const row=(await c.query('SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider=$2',[org,provider])).rows[0];
    if(!row) throw notFound('Save a provider configuration and conversion mapping first');
    const config=parseMarketingConfig(provider,row.config) as Record<string,any>;
    const destination=config.mappings.find((m:any)=>m.sourceEvent===input.sourceEvent)?.destination;
    const issues:string[]=[];
    if(!destination) issues.push('No destination mapping is saved for this source event.');
    if(!input.consentGranted) issues.push('Consent has not been granted. Do not send this event to advertising/analytics providers.');
    if(input.sourceEvent==='purchase' && (input.value===undefined || !input.currency)) issues.push('Purchases require a value in major currency units and an explicit ISO 4217 currency.');
    if(input.value!==undefined && !input.currency) issues.push('A monetary value requires an explicit currency.');
    if(Date.parse(input.occurredAt)>Date.now()+300000) issues.push('The event timestamp is in the future.');
    const target=provider==='ga4'?config.measurementId:provider==='meta_ads'?config.datasetId:provider==='search_console'?config.siteUrl:provider==='bigquery'?config.dataset:`customers/${config.conversionCustomerId??config.customerId}`;
  if(!target && !['search_console','bigquery'].includes(provider)) issues.push('Save the destination dataset/pixel ID.');
  if (provider === 'search_console') issues.push('Search Console is a read-only search performance source. Conversion preview/sending is not applicable.');
  if (provider === 'bigquery') issues.push('BigQuery is an advanced read-only warehouse scaffold. Conversion preview/sending is not applicable and live querying is not enabled.');
  await recordAudit({organizationId:org,actorUserId:user,action:'marketing.conversion_previewed',resourceType:'marketing_integration',metadata:{provider,sourceEvent:input.sourceEvent,valid:issues.length===0,dispatched:false}},c);
  const remainingRequirements = provider==='ga4'?['Website tag or consent-aware server sender','GA4 client_id/session context','Measurement Protocol secret and debug validation for server delivery','Mark key events in GA4 and link/import to Google Ads if using GA4 attribution']:
    provider==='google_ads'?['Conversion source must match the action type (website, import, or offline click upload)','Consent and required click identifier (gclid, gbraid, or wbraid) for eligible offline uploads','Deduplication and attribution-window checks','A live uploader is not implemented by this preview']:
    provider==='meta_ads'?['Consent-aware Pixel / Conversions API sender','Required customer matching data handled under applicable privacy rules','Shared event_id for Pixel/CAPI deduplication','Events Manager Test Events confirmation; live uploader is not enabled']:
    provider==='search_console'?['Search Console is read-only. Use it for query/page performance, not event sending.']:
    ['BigQuery is an advanced enterprise scaffold. Configure export and warehouse access separately; live querying is not enabled in NEXUS.'];
  return {valid:issues.length===0,dispatched:false,mode:'local_preview',issues,
    preview:{provider,target:target??null,eventName:provider==='google_ads'&&destination?`${target}/conversionActions/${destination}`:destination??null,
      eventId:input.eventId,occurredAt:input.occurredAt,value:input.value??null,currency:input.currency??null},
    remainingRequirements,
    message:'Local schema/mapping preview only. No event was sent to a provider, no website tag was installed, and no campaign was changed.'};
  });
}
