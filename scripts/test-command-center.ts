import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { env } from '../src/config/env.js';

assert.equal(env.WHATSAPP_SEND_MODE, 'log');
assert.equal(env.EMAIL_SEND_MODE, 'log');
const admin = new pg.Pool({connectionString:process.env.DATABASE_URL});
const app = buildApp();
const created: Array<{org:string;user:string}> = [];
try {
  await app.ready();
  async function register() {
    const res=await app.inject({method:'POST',url:'/api/v1/auth/register',payload:{organizationName:'Command center test',fullName:'Dashboard test',email:`dashboard-${randomUUID()}@test.invalid`,password:'TestPassword123!'}});
    assert.equal(res.statusCode,201,res.body);
    const body=res.json();
    const org=body.memberships[0].organizationId as string;
    created.push({org,user:body.user.id});
    return {org,user:body.user.id as string,headers:{authorization:`Bearer ${body.accessToken}`,'x-org-id':org}};
  }
  const first=await register();
  const second=await register();
  const agent=await register();
  await admin.query(`INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,'agent')`,[first.org,agent.user]);
  await admin.query(`INSERT INTO approval_requests(organization_id,action_type,risk_level,title) VALUES($1,'test.review','high','Test approval')`,[first.org]);
  await admin.query(`INSERT INTO opportunities(organization_id,title) VALUES($1,'Test opportunity')`,[first.org]);
  await admin.query(`INSERT INTO orders(organization_id,status,total_cents) VALUES($1,'fulfilled',300),($1,'pending',100)`,[first.org]);
  await admin.query(`INSERT INTO inventory_items(organization_id,name,stock_quantity) VALUES($1,'Test item',0)`,[first.org]);
  await admin.query(`INSERT INTO campaigns(organization_id,name) VALUES($1,'Test draft')`,[first.org]);
  async function read(headers:Record<string,string>) {
    const res=await app.inject({method:'GET',url:'/api/v1/operations/command-center',headers});
    assert.equal(res.statusCode,200,res.body);
    assert.equal(res.headers['cache-control'],'no-store');
    return res.json();
  }
  const a=await read(first.headers);
  assert.equal(a.approvals.pending,1); assert.equal(a.sales.open,1);
  assert.deepEqual(a.commerce,{recorded:2,fulfilled:1});
  assert.equal(a.inventory.outOfStock,1); assert.equal(a.campaigns.drafts,1);
  const b=await read(second.headers);
  assert.deepEqual([b.approvals.pending,b.sales.open,b.commerce.recorded,b.inventory.outOfStock,b.campaigns.drafts],[0,0,0,0,0]);
  const scoped=await read({...agent.headers,'x-org-id':first.org});
  assert.equal(scoped.conversationScope,'assigned');
  assert.equal(scoped.approvals,null,'Agents must not see approval counts');
  assert.equal(scoped.sales.open,0,'Agents must not see unassigned opportunities');
  assert.equal(scoped.commerce.recorded,2,'Commerce remains workspace-scoped for permitted roles');
  const cross=await app.inject({method:'GET',url:'/api/v1/operations/command-center',headers:{...first.headers,'x-org-id':second.org}});
  assert.notEqual(cross.statusCode,200,'An unjoined workspace must not be readable');
  console.log('PASS command center counts, tenant isolation and no-store (no provider calls)');
} finally {
  for(const {org,user} of created.reverse()) {
    await admin.query('DELETE FROM audit_events WHERE organization_id=$1 OR actor_user_id=$2',[org,user]);
    await admin.query('DELETE FROM sessions WHERE user_id=$1',[user]);
    await admin.query('DELETE FROM memberships WHERE user_id=$1',[user]);
    await admin.query('DELETE FROM organizations WHERE id=$1',[org]);
    await admin.query('DELETE FROM users WHERE id=$1',[user]);
  }
  await app.close(); await pool.end(); await admin.end();
}
