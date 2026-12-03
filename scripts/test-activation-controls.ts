import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {buildApp} from '../src/app.js';
import {pool} from '../src/db.js';
import {env} from '../src/config/env.js';

assert.equal(env.WHATSAPP_SEND_MODE,'log','No live WhatsApp sends in test');
assert.equal(env.EMAIL_SEND_MODE,'log','No live email sends in test');
assert.notEqual(process.env.META_AD_PUBLISH_MODE,'paused_only','No provider publishing in test');
const app=buildApp();
const admin=new pg.Pool({connectionString:process.env.DATABASE_URL});
let orgId:string|undefined,userId:string|undefined;
try {
  await app.ready();
  const response=await app.inject({method:'POST',url:'/api/v1/auth/register',payload:{organizationName:'Activation controls test',fullName:'Activation test',email:`activation-${randomUUID()}@test.invalid`,password:'TestPassword123!'}});
  assert.equal(response.statusCode,201,response.body);
  const data=response.json();orgId=data.memberships[0].organizationId;userId=data.user.id;
  const headers={authorization:`Bearer ${data.accessToken}`,'x-org-id':orgId!};
  const initial=await app.inject({method:'GET',url:'/api/v1/ai/config',headers});
  assert.equal(initial.json().config.autoReply,false,'Default must be off');
  const bypass=await app.inject({method:'PUT',url:'/api/v1/ai/config',headers,payload:{autoReply:true,provider:'fallback'}});
  assert.equal(bypass.statusCode,400,'Saving configuration must not bypass provider verification');
  const enable=await app.inject({method:'POST',url:'/api/v1/ai/auto-reply',headers,payload:{enabled:true}});
  assert.equal(enable.statusCode,400,'Fallback must not enable automatic replies');
  assert.match(enable.body,/working AI chat provider/);
  const off=await app.inject({method:'POST',url:'/api/v1/ai/auto-reply',headers,payload:{enabled:false}});
  assert.equal(off.statusCode,200,off.body);
  assert.equal(off.json().enabled,false);
  const meta=await app.inject({method:'PUT',url:'/api/v1/ads/meta/publishing-controls',headers,payload:{enabled:true}});
  assert.equal(meta.statusCode,400,'Server-disabled Meta publication cannot be enabled by a workspace');
  const status=await app.inject({method:'GET',url:'/api/v1/ads/meta/publishing-controls',headers});
  assert.equal(status.statusCode,200,status.body);
  assert.equal(status.json().workspaceEnabled,false);
  const priorGoogleToken=process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  try {
    delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    const google=await app.inject({method:'GET',url:'/api/v1/ads/google/ads/accounts',headers});
    assert.equal(google.statusCode,400,'Missing platform Google Ads token must not start discovery');
    assert.match(google.body,/users should not enter one/);
  } finally {
    if(priorGoogleToken===undefined)delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
    else process.env.GOOGLE_ADS_DEVELOPER_TOKEN=priorGoogleToken;
  }
  console.log('PASS activation buttons fail closed and expose actionable API errors (no provider calls)');
} finally {
  if(orgId && userId){
    await admin.query('DELETE FROM audit_events WHERE organization_id=$1 OR actor_user_id=$2',[orgId,userId]);
    await admin.query('DELETE FROM sessions WHERE user_id=$1',[userId]);
    await admin.query('DELETE FROM memberships WHERE user_id=$1',[userId]);
    await admin.query('DELETE FROM organizations WHERE id=$1',[orgId]);
    await admin.query('DELETE FROM users WHERE id=$1',[userId]);
  }
  await app.close();await pool.end();await admin.end();
}
