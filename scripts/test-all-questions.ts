import { buildApp } from '../src/app.js';
const app = buildApp();
await app.ready();

// Register a test user
const reg = await app.inject({method:'POST',url:'/api/v1/auth/register',payload:{organizationName:'TestBiz',fullName:'Test User',email:'test@test.test',password:'TestPassword123!'}});
const b = JSON.parse(reg.body);
const token = b.accessToken;
const orgId = b.memberships[0].organizationId;
const headers = {authorization:'Bearer '+token, 'x-org-id': orgId};

const questions = [
  'How is my business performing this month?',
  'How many people visited my website?',
  'Which customers need follow-ups?',
  'Are all my integrations working?',
  'What problems require my attention?',
];

const results: Array<{q: string; status: number; body: string; mode?: string; factsCount?: number; note?: string}> = [];

for (const q of questions) {
  const r = await app.inject({method:'POST',url:'/api/v1/ai/assistant',headers,payload:{question:q}});
  const body = r.body;
  const json = r.statusCode === 200 ? JSON.parse(body) : null;
  
  results.push({
    q,
    status: r.statusCode,
    body,
    mode: json?.mode,
    factsCount: json?.facts?.length,
    note: json?.note,
  });
  
  process.stdout.write('Q: ' + q.substring(0, 40) + '\n');
  process.stdout.write('  status: ' + r.statusCode + '\n');
  if (r.statusCode !== 200) {
    process.stdout.write('  body: ' + body.substring(0, 200) + '\n');
  } else {
    process.stdout.write('  mode: ' + json?.mode + '\n');
    process.stdout.write('  facts: ' + (json?.facts?.length || 0) + '\n');
    if (json?.note) process.stdout.write('  note: ' + json.note.substring(0, 150) + '\n');
    process.stdout.write('  tools: ' + (json?.tools||[]).map((t:any)=>t.name+':'+(t.ok?'ok':'fail')).join(',') + '\n');
  }
}

process.stdout.write('\n=== SUMMARY ===\n');
results.forEach(r => {
  process.stdout.write('Q: ' + r.q.substring(0, 40) + ' -> status=' + r.status + '\n');
});
