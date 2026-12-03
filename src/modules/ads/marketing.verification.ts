import { env } from '../../config/env.js';
import type { MarketingProvider } from './marketing.schemas.js';

export type Verification = {ok:boolean; checkedAt:string; message:string; checks:Array<{name:string; ok:boolean; detail:string}>};
type Credentials = Record<string,string>;
class CheckFailure extends Error {}

async function providerJson(url:string, init:RequestInit = {}):Promise<any> {
  let response:Response;
  try {response = await fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(12000)});}
  catch {throw new CheckFailure('Provider could not be reached within 12 seconds. Check network access and retry.');}
  let body:any;
  try {body = await response.json();} catch {throw new CheckFailure('Provider returned an unreadable response. No connection was confirmed.');}
  if (!response.ok) {
    const code = body?.error?.code;
    const oauth = body?.error;
    const adsCodes=(body?.error?.details??[]).flatMap((d:any)=>(d.errors??[]).flatMap((e:any)=>Object.values(e.errorCode??{})));
    const knownAdsErrors:Record<string,string>={
      DEVELOPER_TOKEN_NOT_APPROVED:'Developer token is not approved for this account type. Use an eligible test account or obtain production API access.',
      DEVELOPER_TOKEN_PROHIBITED:'Google prohibits this developer token for the request. Check the API Center access status.',
      DEVELOPER_TOKEN_INVALID:'Google rejected the developer token. Check its value in API Center.',
      USER_PERMISSION_DENIED:'The OAuth user cannot access this advertiser through the saved Manager. Check account linkage and user permissions.',
      CUSTOMER_NOT_ENABLED:'Google reports this advertiser account is not enabled. Check account setup and restrictions.',
      LOGIN_CUSTOMER_ID_PARAMETER_MISSING:'Google requires the Manager login customer ID for this request.',
      INVALID_LOGIN_CUSTOMER_ID_SERVING_CUSTOMER_ID_COMBINATION:'The Manager login customer ID cannot access this advertiser customer ID.',
      NOT_ADS_USER:'The OAuth Google user is not a Google Ads user. Grant the appropriate account access first.',
    };
    const adsHint=adsCodes.map((code:any)=>knownAdsErrors[String(code)]).find(Boolean);
    const message = adsHint ?? (oauth === 'invalid_grant' ? 'Google refresh token was rejected or revoked. Authorize this OAuth client again.'
      : oauth === 'invalid_client' ? 'Google OAuth client credentials were rejected. Check the client ID and secret.'
      : code === 190 || response.status === 401 ? 'Provider rejected authorization. Replace the expired/invalid token and verify again.'
      : code === 10 || code === 200 || response.status === 403 ? 'Provider denied access. Check API enablement, permissions, asset access, developer-token approval, and Manager-account linkage.'
      : response.status === 404 ? 'The resource or API version was not found. Check the saved IDs, asset access, and API version.'
      : response.status === 429 ? 'Provider rate limit reached. Wait before verifying again.'
      : 'Provider rejected the check. Review account access and API configuration in the provider dashboard.');
    throw new CheckFailure(`${message} (HTTP ${response.status})`);
  }
  return body;
}

/** Explicit user-triggered read checks only. Never creates ads, uploads events, or changes budgets. */
export async function verifyMarketingAccess(provider:MarketingProvider, config:Record<string,any>, secrets:Credentials):Promise<Verification> {
  const checks:Verification['checks'] = [];
  const check = (name:string,ok:boolean,detail:string) => {checks.push({name,ok,detail:ok?'Check succeeded.':detail}); if (!ok) throw new CheckFailure(detail);};
  try {
    if (provider === 'ga4') {
      const clientId = (config.clientId || env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
      const clientSecret = (secrets.clientSecret || env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
      const refreshToken = (secrets.refreshToken || "").trim();
      const hasRefresh = Boolean(clientId && clientSecret && refreshToken);
      const hasDirect = Boolean(secrets.accessToken);
      check('Read-only access details', hasRefresh || hasDirect,'Read access to Google Analytics reports is required to show GA4 data in NEXUS. Use Connect with Google or add read-only access details.');
      let accessToken = secrets.accessToken || '';
      if (hasRefresh) {
        const auth=await providerJson('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken,grant_type:'refresh_token'})});
        check('Google sign-in connection',typeof auth.access_token==='string' && !!auth.access_token,'Google did not confirm the saved sign-in details. Reconnect with Google and try again.');
        accessToken = auth.access_token;
      }
      let pageToken:string|undefined;
      let found = false;
      for (let page=0;page<5;page++) {
        const url=new URL(`https://analyticsadmin.googleapis.com/v1beta/properties/${config.propertyId}/dataStreams`);
        url.searchParams.set('pageSize','200'); if(pageToken) url.searchParams.set('pageToken',pageToken);
        const data=await providerJson(url.toString(),{headers:{authorization:`Bearer ${accessToken}`}});
        found=(data.dataStreams??[]).some((s:any)=>s.webStreamData?.measurementId===config.measurementId);
        pageToken=data.nextPageToken;
        if(found || !pageToken) break;
      }
      check('Property and measurement ID match',found,pageToken && !found ? 'Could not confirm the measurement ID for this property. Double-check the property number and measurement ID (G-...).' : 'The measurement ID must belong to a website data stream in this property. Double-check the numbers and that the account has access.');
      checks[checks.length-1]!.detail='Property access confirmed and the measurement ID matches a website stream. Website tracking installation, consent, and actual event delivery were not checked.';
    } else if (provider === 'google_ads') {
      const clientId=config.clientId || env.GOOGLE_OAUTH_CLIENT_ID;
      const clientSecret=secrets.clientSecret || env.GOOGLE_OAUTH_CLIENT_SECRET;
      const developerToken=process.env.GOOGLE_ADS_DEVELOPER_TOKEN || secrets.developerToken;
      check('Platform and account access',Boolean(clientId && clientSecret && secrets.refreshToken && developerToken),'Connect with Google and select an advertiser account. The NEXUS operator must configure its Google Ads developer token; do not ask the user to enter one.');
      const auth=await providerJson('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId!,client_secret:clientSecret!,refresh_token:secrets.refreshToken!,grant_type:'refresh_token'})});
      check('Sign-in connection',typeof auth.access_token==='string' && !!auth.access_token,'Google did not confirm the saved sign-in details. A technical helper may need to refresh them.');
      const headers:Record<string,string>={authorization:`Bearer ${auth.access_token}`,'developer-token':developerToken!,'content-type':'application/json'};
      if(config.loginCustomerId) headers['login-customer-id']=config.loginCustomerId;
      const query=await providerJson(`https://googleads.googleapis.com/${config.apiVersion}/customers/${config.customerId}/googleAds:search`,{method:'POST',headers,body:JSON.stringify({query:'SELECT customer.id, customer.manager, customer.conversion_tracking_setting.google_ads_conversion_customer FROM customer WHERE customer.manager = FALSE LIMIT 1'})});
      const customer=query.results?.[0]?.customer;
      check('Ads account access',String(customer?.id)===config.customerId,'Could not confirm access to the saved Ads account number. Check the number and account permissions.');
      // Proto JSON may omit a default false boolean; the query itself excludes Managers.
      check('Correct account type',!!customer && customer.manager!==true,'This looks like a manager-only account. Use the advertiser account number that runs ads, and add the manager number separately if needed.');
      checks[checks.length-1]!.detail='Ads account access confirmed. No campaigns or budgets were changed.';
      if (config.mappings?.length) {
        const conversionCustomer=config.conversionCustomerId ?? config.customerId;
        const actualOwner=customer?.conversionTrackingSetting?.googleAdsConversionCustomer;
        check('Conversion owner account',!actualOwner || actualOwner===`customers/${conversionCustomer}`,'Conversions are managed in a different account. Add that account number as the conversion owner if needed.');
        const actions=await providerJson(`https://googleads.googleapis.com/${config.apiVersion}/customers/${conversionCustomer}/googleAds:search`,{method:'POST',headers,body:JSON.stringify({query:`SELECT conversion_action.id, conversion_action.status, conversion_action.type FROM conversion_action WHERE conversion_action.id IN (${config.mappings.map((m:any)=>m.destination).join(',')})`})});
        const list=actions.results??[];
        check('Conversion actions found',config.mappings.every((m:any)=>list.some((r:any)=>String(r.conversionAction?.id)===m.destination && r.conversionAction?.status==='ENABLED')),'One or more conversion action numbers could not be found, accessed, or are not active in the selected account.');
        checks[checks.length-1]!.detail='Mapped conversion actions are readable and active. Actual conversion sending, click matching, and website tracking were not tested.';
      }
    } else if (provider === 'search_console') {
      const clientId = (config.clientId || env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
      const clientSecret = (secrets.clientSecret || env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
      const refreshToken = (secrets.refreshToken || "").trim();
      const hasRefresh = Boolean(clientId && clientSecret && refreshToken);
      const hasDirect = Boolean(secrets.accessToken);
      check('Read-only access details', hasRefresh || hasDirect, 'Connect Google with Search Console permission, or add read-only access details from a technical helper.');
      let accessToken = secrets.accessToken || '';
      if (hasRefresh) {
        const auth=await providerJson('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken,grant_type:'refresh_token'})});
        check('Google sign-in connection', typeof auth.access_token==='string' && !!auth.access_token, 'Google did not confirm the saved sign-in details. Reconnect with Google and try again.');
        accessToken = auth.access_token;
      }
      const body = await providerJson('https://www.googleapis.com/webmasters/v3/sites', { headers: { authorization: `Bearer ${accessToken}` } });
      const sites = (body?.siteEntry ?? []).map((s:any) => s.siteUrl);
      check('Search Console site access', sites.includes(config.siteUrl), 'The selected Search Console site was not found in this Google account. Select a site you have access to.');
      checks[checks.length-1]!.detail = 'Search Console read access confirmed for the selected site. This check is read-only and does not change Search Console.';
    } else if (provider === 'bigquery') {
      checks.push({ name: 'BigQuery advanced scaffold', ok: true, detail: 'BigQuery is configured as an advanced/enterprise scaffold only. Live BigQuery querying is not enabled in NEXUS by this setup. Configure GA4 BigQuery export and warehouse access separately.' });
      return { ok: true, checkedAt: new Date().toISOString(), message: 'BigQuery scaffold saved. Live warehouse querying is not enabled by this check.', checks };
    } else {
      check('Read-only access details',Boolean(secrets.accessToken),'Automatic check needs a one-time access token from a technical helper with permission to read this Meta ad account. You can save your account details without this and add it later.');
      const account=await providerJson(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/act_${config.adAccountId}?fields=id,account_id,account_status`,{headers:{authorization:`Bearer ${secrets.accessToken}`}});
      check('Meta ad account access',String(account.account_id)===config.adAccountId,'Could not confirm the saved Meta ad account number. Check the number and account permissions.');
      check('Meta ad account active',account.account_status===1,'Meta reports that this ad account is not active. Check Account Quality, billing, and restrictions in Ads Manager.');
      checks[checks.length-1]!.detail='Ad account is readable and active. This does not verify a WhatsApp account or allow NEXUS to publish ads.';
      if(config.datasetId) {
        const dataset=await providerJson(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${config.datasetId}?fields=id`,{headers:{authorization:`Bearer ${secrets.conversionsToken || secrets.accessToken}`}});
        check('Dataset / Pixel access',String(dataset.id)===config.datasetId,'Could not confirm access to this Dataset/Pixel ID. Check the ID and asset permissions in Events Manager.');
        checks[checks.length-1]!.detail='Dataset/Pixel ID is readable. Pixel installation and event sending were not tested.';
      }
    }
    return {ok:true,checkedAt:new Date().toISOString(),message:'Read access verified. Event delivery, reporting sync, and ad publishing are not enabled by this check.',checks};
  } catch(error) {
    return {ok:false,checkedAt:new Date().toISOString(),message:error instanceof CheckFailure ? error.message : 'Verification could not complete. Check credentials and provider configuration.',checks};
  }
}
