import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { pool, withTenantTransaction } from '../src/db.js';
import { env } from '../src/config/env.js';
import { decryptSecret } from '../src/utils/crypto.js';

assert.equal(env.WHATSAPP_SEND_MODE,'log');
assert.equal(env.EMAIL_SEND_MODE,'log');
const app=buildApp();
const admin=new pg.Pool({connectionString:process.env.DATABASE_URL});
const originalFetch=globalThis.fetch;
const created:Array<{org:string;user:string}>=[];
let network=0;
let rejectAuth=false;
let managerTarget=false;
let conversionOwner='1234567890';
let race:(()=>Promise<void>)|undefined;
const secret='test-secret-DO-NOT-SEND';
globalThis.fetch=(async (input:any,init:any)=>{
  network++;
  const u=new URL(String(input));
  assert.ok(['analyticsadmin.googleapis.com','oauth2.googleapis.com','googleads.googleapis.com','graph.facebook.com'].includes(u.hostname),'Only fixed provider hosts allowed');
  assert.equal(init.redirect,'error');
  assert.ok(!u.searchParams.has('access_token'),'Tokens never in query strings');
  if(rejectAuth) return new Response(JSON.stringify({error:{code:190,message:secret}}),{status:401});
  if(u.hostname==='analyticsadmin.googleapis.com') {
    assert.ok(!init.method||init.method==='GET');
    if(race){const run=race;race=undefined;await run();}
    return new Response(JSON.stringify({dataStreams:[{webStreamData:{measurementId:'G-TEST123'}}]}));
  }
  if(u.hostname==='oauth2.googleapis.com') {
    assert.equal(u.pathname,'/token'); assert.equal(init.method,'POST');
    assert.equal(new URLSearchParams(init.body).get('grant_type'),'refresh_token');
    return new Response(JSON.stringify({access_token:'mock-access-token'}));
  }
  if(u.hostname==='googleads.googleapis.com') {
    assert.ok(u.pathname.endsWith('/googleAds:search'),'No Google mutates/uploads allowed');
    assert.equal(init.method,'POST');
    assert.equal(init.headers['login-customer-id'],'9876543210');
    const query=JSON.parse(init.body).query;
    assert.ok(query.startsWith('SELECT '));
    if(query.includes('FROM conversion_action')) {
      assert.ok(u.pathname.includes(`/customers/${conversionOwner}/`));
      return new Response(JSON.stringify({results:[{conversionAction:{id:'555',status:'ENABLED',type:'UPLOAD_CLICKS'}}]}));
    }
    return new Response(JSON.stringify({results:[{customer:{id:'1234567890',manager:managerTarget,conversionTrackingSetting:{googleAdsConversionCustomer:`customers/${conversionOwner}`}}}]}));
  }
  assert.ok(!init.method||init.method==='GET','Meta check never writes');
  if(u.pathname.includes('act_')) return new Response(JSON.stringify({account_id:'123456',account_status:1}));
  return new Response(JSON.stringify({id:'789012'}));
}) as typeof fetch;

try {
  await app.ready();
  const register=async()=>{
    const r=await app.inject({method:'POST',url:'/api/v1/auth/register',payload:{email:`marketing-${randomUUID()}@config.test`,password:'TestPassword123!',fullName:'Marketing Test',organizationName:'Marketing Setup Test'}});
    assert.equal(r.statusCode,201,r.body);const b=r.json();
    const org=b.memberships[0].organizationId;created.push({org,user:b.user.id});
    return {org,headers:{authorization:`Bearer ${b.accessToken}`,'x-org-id':org}};
  };
  const a=await register(), b=await register();
  const call=(method:'GET'|'PUT'|'POST',path:string,payload?:any,headers=a.headers)=>app.inject({method,url:`/api/v1/ads/configuration${path}`,headers,...(payload!==undefined?{payload}:{})});
  assert.equal((await app.inject({method:'GET',url:'/api/v1/ads/configuration'})).statusCode,401);
   assert.equal((await call('GET','')).json().integrations.length,5);
  const ga={config:{propertyId:'123',measurementId:'G-TEST123',mappings:[{sourceEvent:'purchase',destination:'purchase'}]},secrets:{accessToken:secret,apiSecret:secret}};
  const saved=await call('PUT','/ga4',ga);
  assert.equal(saved.statusCode,200,saved.body);assert.equal(network,0,'Save must make zero provider calls');
  assert.equal(saved.json().integration.status,'saved_unverified');
  assert.ok(!saved.body.includes(secret));
  const stored=(await admin.query('SELECT secrets_encrypted FROM marketing_integrations WHERE organization_id=$1 AND provider=$2',[a.org,'ga4'])).rows[0].secrets_encrypted;
  assert.ok(!stored.includes(secret));assert.equal(JSON.parse(decryptSecret(stored)).accessToken,secret);
  const isolated=await withTenantTransaction(b.org,null,c=>c.query('SELECT * FROM marketing_integrations WHERE organization_id=$1',[a.org]));
  assert.equal(isolated.rowCount,0);
  assert.equal((await call('GET','',undefined,b.headers)).json().integrations[0].status,'not_configured');
  assert.equal((await call('POST','/ga4/verify',{},b.headers)).statusCode,404);
  const check=await call('POST','/ga4/verify',{});
  assert.equal(check.json().integration.status,'read_access_verified',check.body);
  const beforePreview=network;
  const event={sourceEvent:'purchase',eventId:'opaque_test_001',occurredAt:new Date().toISOString(),consentGranted:true,value:12.5,currency:'EUR'};
  const preview=await call('POST','/ga4/conversions/preview',event);
  assert.equal(preview.json().valid,true,preview.body);assert.equal(preview.json().dispatched,false);assert.equal(network,beforePreview,'Preview must stay local');
  assert.equal((await call('POST','/ga4/conversions/preview',{...event,consentGranted:false})).json().valid,false);
  assert.equal((await call('POST','/ga4/conversions/preview',{...event,currency:undefined})).json().valid,false);
  assert.equal((await call('POST','/ga4/conversions/preview',{...event,eventId:'customer@example.com'})).statusCode,400);
  assert.equal((await call('PUT','/ga4',{...ga,secrets:{developerToken:secret}})).statusCode,400);
  assert.equal((await call('PUT','/ga4',{...ga,config:{...ga.config,url:'http://localhost'}})).statusCode,400);
  assert.equal((await call('PUT','/ga4',{...ga,config:{...ga.config,mappings:[{sourceEvent:'purchase',destination:'ga_reserved'}]}})).statusCode,400);
  const keep=await call('PUT','/ga4',{config:ga.config});assert.equal(keep.json().integration.status,'saved_unverified');assert.equal(keep.json().integration.hasSecrets.accessToken,true);
  rejectAuth=true;
  const failed=await call('POST','/ga4/verify',{});assert.equal(failed.json().integration.status,'check_failed');assert.ok(!failed.body.includes(secret));assert.equal(failed.json().integration.verifiedAt,null);
  rejectAuth=false;
  race=async()=>{assert.equal((await call('PUT','/ga4',{config:ga.config})).statusCode,200);};
  assert.equal((await call('POST','/ga4/verify',{})).statusCode,409,'A stale in-flight verification cannot verify changed credentials');
  const clear=await call('PUT','/ga4',{config:ga.config,clearSecrets:['accessToken']});assert.equal(clear.json().integration.hasSecrets.accessToken,false);
  const ads={config:{customerId:'123-456-7890',loginCustomerId:'987-654-3210',clientId:'test-client',mappings:[{sourceEvent:'purchase',destination:'555'}]},secrets:{developerToken:secret,clientSecret:secret,refreshToken:secret}};
  assert.equal((await call('PUT','/google_ads',ads)).statusCode,200);
  const adsCheck=await call('POST','/google_ads/verify',{});assert.equal(adsCheck.json().integration.status,'read_access_verified',adsCheck.body);
  managerTarget=true;assert.equal((await call('POST','/google_ads/verify',{})).json().integration.status,'check_failed');managerTarget=false;
  conversionOwner='9876543210';assert.equal((await call('POST','/google_ads/verify',{})).json().integration.status,'check_failed','Cross-account conversion owner mismatch detected');
  assert.equal((await call('PUT','/google_ads',{config:{...ads.config,conversionCustomerId:conversionOwner}})).statusCode,200);
  assert.equal((await call('POST','/google_ads/verify',{})).json().integration.status,'read_access_verified');
  const meta={config:{adAccountId:'act_123456',datasetId:'789012',mappings:[{sourceEvent:'purchase',destination:'Purchase'}]},secrets:{accessToken:secret,conversionsToken:secret}};
  assert.equal((await call('PUT','/meta_ads',meta)).statusCode,200);
  const metaCheck=await call('POST','/meta_ads/verify',{});assert.equal(metaCheck.json().integration.status,'read_access_verified',metaCheck.body);
  const audit=await admin.query("SELECT metadata FROM audit_events WHERE organization_id=$1 AND action LIKE 'marketing.%'",[a.org]);assert.ok(!JSON.stringify(audit.rows).includes(secret));
  await admin.query("UPDATE memberships SET role='agent' WHERE organization_id=$1 AND user_id=$2",[a.org,created[0]!.user]);
  assert.equal((await call('GET','')).statusCode,403);assert.equal((await call('PUT','/ga4',ga)).statusCode,403);assert.equal((await call('POST','/ga4/verify',{})).statusCode,403);
  console.log('PASS: marketing config encryption, RBAC/RLS, safe read checks, Manager context, conversion ownership, invalidation/races, secret removal, and local-only consent-aware previews');
} finally {
  globalThis.fetch=originalFetch;
  for(const row of created){
    await admin.query('DELETE FROM audit_events WHERE organization_id=$1 OR actor_user_id=$2',[row.org,row.user]);
    await admin.query('DELETE FROM memberships WHERE user_id=$1',[row.user]);
    await admin.query('DELETE FROM organizations WHERE id=$1',[row.org]);
    await admin.query('DELETE FROM users WHERE id=$1',[row.user]);
  }
  await app.close();await pool.end();await admin.end();
}
