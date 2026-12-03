import { withTenantTransaction } from '../../db.js';
import { badRequest, conflict } from '../../errors.js';
import { decryptSecret } from '../../utils/crypto.js';
import { recordAudit } from '../audit/audit.service.js';
import { getGoogleAccessTokenFromSecrets } from './google-oauth.service.js';
import { googleAdsConfig } from './marketing.schemas.js';

const idPattern=/^\d{10}$/;
export function accessibleGoogleCustomerIds(value:unknown):string[] {
  const list=(value as {resourceNames?:unknown})?.resourceNames;
  return Array.isArray(list)?list.map(name=>typeof name==='string'?name.match(/^customers\/(\d{10})$/)?.[1]:null).filter((id):id is string=>typeof id==='string'):[];
}
export function googleManagerAdvertisers(value:unknown,managerId:string) {
  if(!idPattern.test(managerId)) return [];
  const list=(value as {results?:unknown})?.results;
  return (Array.isArray(list)?list:[]).flatMap((r:any)=>{
    const c=r?.customerClient;
    return idPattern.test(String(c?.id)) && c?.status==='ENABLED' && c?.manager!==true
      ? [{customerId:String(c.id),name:typeof c.descriptiveName==='string'?c.descriptiveName:`Account ${c.id}`,currency:typeof c.currencyCode==='string'?c.currencyCode:null,manager:false as const,loginCustomerId:managerId}]
      : [];
  });
}
const version=()=>/^v\d{1,2}$/.test(process.env.GOOGLE_ADS_API_VERSION??'')?process.env.GOOGLE_ADS_API_VERSION!:'v26';
export function googleAdsPlatformReady() {return Boolean(process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim());}

async function snapshot(org:string,user:string) {
  if(!googleAdsPlatformReady()) throw badRequest('Google Ads is awaiting platform API approval. The NEXUS operator must configure a Google Ads developer token; users should not enter one.');
  const row=await withTenantTransaction(org,user,async c=>(await c.query(`SELECT config,secrets_encrypted,revision FROM marketing_integrations WHERE organization_id=$1 AND provider='google_ads'`,[org])).rows[0]);
  if(!row) throw badRequest('Connect your Google Ads account with Google first.');
  let secrets:Record<string,string>;
  try {secrets=JSON.parse(decryptSecret(row.secrets_encrypted));}
  catch {throw badRequest('Saved Google Ads access cannot be read. Reconnect with Google; no account was selected.');}
  if(!secrets.refreshToken) throw badRequest('Google Ads access has not been granted. Use Connect with Google.');
  let token:string;
  try {token=await getGoogleAccessTokenFromSecrets(row.config??{},secrets);}
  catch {throw badRequest('Google Ads access expired or was revoked. Reconnect with Google; no account was selected.');}
  return {row,token};
}

async function googleAdsGet(path:string,token:string,loginCustomerId?:string) {
  if(path!=='customers:listAccessibleCustomers') throw badRequest('Invalid account discovery path');
  const url=`https://googleads.googleapis.com/${version()}/${path}`;
  const headers:Record<string,string>={authorization:`Bearer ${token}`,'developer-token':process.env.GOOGLE_ADS_DEVELOPER_TOKEN!.trim()};
  if(loginCustomerId) headers['login-customer-id']=loginCustomerId;
  let res:Response;
  try {res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch {throw badRequest('Google Ads account discovery timed out or is unreachable. No account was changed; retry later.');}
  if(!res.ok) throw badRequest(`Google Ads account discovery failed (HTTP ${res.status}). Check the platform developer-token access and this Google user's account permissions.`);
  return res.json().catch(()=>{throw badRequest('Google Ads returned an unreadable account list. No account was changed.');}) as Promise<any>;
}
async function customerSearch(customerId:string,query:string,token:string,loginCustomerId?:string) {
  if(!idPattern.test(customerId) || loginCustomerId && !idPattern.test(loginCustomerId)) throw badRequest('Invalid Google Ads customer ID');
  const headers:Record<string,string>={authorization:`Bearer ${token}`,'developer-token':process.env.GOOGLE_ADS_DEVELOPER_TOKEN!.trim(),'content-type':'application/json'};
  if(loginCustomerId) headers['login-customer-id']=loginCustomerId;
  let res:Response;
  try {res=await fetch(`https://googleads.googleapis.com/${version()}/customers/${customerId}/googleAds:search`,{
    method:'POST',headers,body:JSON.stringify({query}),redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch {throw badRequest('Google Ads account check timed out or is unreachable. No account was changed; retry later.');}
  if(!res.ok) throw badRequest(`Google Ads account verification failed (HTTP ${res.status}). Check the selected account, manager access and platform developer token. No ads were changed.`);
  return res.json().catch(()=>{throw badRequest('Google Ads returned an unreadable account check. No account was changed.');}) as Promise<any>;
}

export async function discoverGoogleAdAccounts(org:string,user:string) {
  const {token}=await snapshot(org,user);
  const listing=await googleAdsGet('customers:listAccessibleCustomers',token);
  const ids=accessibleGoogleCustomerIds(listing);
  const accounts:Array<{customerId:string;name:string;currency:string|null;manager:boolean;loginCustomerId:string|null}>=[];
  // Bound provider calls. Direct accounts and one level of MCC clients; never guess tenant IDs.
  for(const id of ids.slice(0,30)) {
    const data=await customerSearch(id,`SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager, customer.status FROM customer LIMIT 1`,token);
    const c=data.results?.[0]?.customer;
    if(!c || String(c.id)!==id) continue;
    if(c.manager) {
      const children=await customerSearch(id,`SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.level = 1 AND customer_client.manager = FALSE LIMIT 100`,token,id);
      accounts.push(...googleManagerAdvertisers(children,id));
    } else if(c.status==='ENABLED') accounts.push({customerId:id,name:c.descriptiveName||`Account ${id}`,currency:c.currencyCode||null,manager:false,loginCustomerId:null});
  }
  return {accounts:accounts.filter((a,i,all)=>all.findIndex(x=>x.customerId===a.customerId)===i),truncated:ids.length>30,
    note:ids.length>30?'Only the first 30 directly accessible accounts were checked. Ask the platform team to support a larger account portfolio.':'Read-only discovery. No campaign or spend was changed.'};
}

export async function selectGoogleAdAccount(org:string,user:string,customerId:string,loginCustomerId:string|null) {
  if(!idPattern.test(customerId) || loginCustomerId!==null && !idPattern.test(loginCustomerId)) throw badRequest('Choose an account shown in the Google list');
  const {row}=await snapshot(org,user);
  const choices=await discoverGoogleAdAccounts(org,user);
  const chosen=choices.accounts.find(a=>a.customerId===customerId && a.loginCustomerId===loginCustomerId);
  if(!chosen) throw badRequest('This account is not accessible to the connected Google user. Refresh the account list and try again.');
  const config=googleAdsConfig.parse({...(row.config??{}),customerId, ...(loginCustomerId?{loginCustomerId}:{})});
  await withTenantTransaction(org,user,async c=>{
    const {rows}=await c.query(`UPDATE marketing_integrations SET config=$3::jsonb,revision=revision+1,verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now()
      WHERE organization_id=$1 AND provider='google_ads' AND revision=$2 RETURNING revision`,[org,row.revision,JSON.stringify(config)]);
    if(!rows.length) throw conflict('Google connection changed. Refresh and select the account again.');
    await c.query(`INSERT INTO ad_accounts(organization_id,provider,external_id,name,currency)
      VALUES($1,'google',$2,$3,$4)
      ON CONFLICT(organization_id,provider,external_id) DO UPDATE SET name=EXCLUDED.name,currency=EXCLUDED.currency,updated_at=now()`,
      [org,customerId,chosen.name,chosen.currency]);
    await recordAudit({organizationId:org,actorUserId:user,action:'marketing.google_ads_account_selected',resourceType:'marketing_integration',metadata:{customerId,loginCustomerId,revision:rows[0].revision}},c);
  });
  return {account:chosen,publishingEnabled:false,message:'Google Ads account selected through read-only API discovery. No ad was created or authorized.'};
}
