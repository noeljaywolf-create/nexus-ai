import { buildMetaAdPayloads, createPausedMetaAd, metaAdSpecSchema, postMetaAdObject } from "../src/modules/ads/meta-publisher.js";

const base = {
  pageId: "123456789", imageHash: "a".repeat(32), headline: "Talk to us", primaryText: "Learn more",
  countries: ["ZW"], lifetimeBudgetCents: 5000,
  startAt: "2026-12-08T12:00:00Z", endAt: "2026-12-10T12:00:00Z",
};
const website = metaAdSpecSchema.parse({ ...base, destination: "website", landingUrl: "https://example.com/offer" });
const whatsapp = metaAdSpecSchema.parse({ ...base, destination: "whatsapp", whatsappAccountId: "11111111-1111-4111-8111-111111111111" });
const webPayload = buildMetaAdPayloads({ name: "Website pilot", spec: website, adAccountId: "98765" });
const waPayload = buildMetaAdPayloads({ name: "WhatsApp pilot", spec: whatsapp, adAccountId: "98765", whatsappDisplayPhone: "+263771234567" });
if (webPayload.campaign.objective !== "OUTCOME_TRAFFIC" || webPayload.adset.destination_type !== "WEBSITE") throw Error("Wrong website destination");
if (waPayload.campaign.objective !== "OUTCOME_ENGAGEMENT" || waPayload.adset.destination_type !== "WHATSAPP") throw Error("Wrong WhatsApp destination");
if (webPayload.campaign.status !== "PAUSED" || webPayload.adset.status !== "PAUSED" || webPayload.ad.status !== "PAUSED") throw Error("Meta objects must start paused");
if (metaAdSpecSchema.safeParse({ ...base, destination: "website", landingUrl: "http://127.0.0.1/" }).success) throw Error("Unsafe landing URL accepted");
const steps: string[] = [];
const result = await createPausedMetaAd({ name: "Pilot", spec: website, adAccountId: "98765",
  post: async (path, body) => { steps.push(`post:${path}`); if (path.endsWith("/campaigns") && body.status !== "PAUSED") throw Error("Campaign active before approval"); return String(steps.length); },
  checkpoint: async (stage, id) => { steps.push(`saved:${stage}:${id}`); },
});
if (result.state !== "PAUSED" || steps.length !== 8 || !steps[1]?.startsWith("saved:campaign:") || !steps[7]?.startsWith("saved:ad:"))
  throw Error("Meta campaign stages were not checkpointed in order");
const waSteps:string[]=[];
await createPausedMetaAd({name:'WhatsApp',spec:whatsapp,adAccountId:'98765',whatsappDisplayPhone:'+263771234567',
  post:async (path,body)=>{waSteps.push(path); if(path.endsWith('/adsets') && (body.destination_type !== 'WHATSAPP' || body.status !== 'PAUSED')) throw Error('Incorrect WhatsApp adset'); return String(waSteps.length);},
  checkpoint:async (stage)=>{waSteps.push(`saved:${stage}`);},
});
if(waSteps.length !== 8) throw Error('WhatsApp stages missing');
const originalFetch=globalThis.fetch;
let postCount=0;
try {
  globalThis.fetch=async (_url,opts)=>{postCount++; if(opts?.method !== 'POST' || !String(opts.headers && (opts.headers as Record<string,string>).authorization).startsWith('Bearer ')) throw Error('Not a bearer POST'); return new Response(JSON.stringify({id:'556677'}),{status:200});};
  if(await postMetaAdObject('act_98765/campaigns',{status:'PAUSED'},'offline-token') !== '556677') throw Error('Missing Meta receipt');
  globalThis.fetch=async()=>{postCount++; throw Error('Network outcome unknown');};
  await postMetaAdObject('act_98765/campaigns',{status:'PAUSED'},'offline-token').then(()=>{throw Error('Unexpected retry/success');},e=>{
    if(!String(e.message).includes('outcome unknown')) throw e;
  });
  if(postCount !== 2) throw Error('Unknown POST was retried');
} finally {globalThis.fetch=originalFetch;}
console.log("PASS Meta website and WhatsApp paused ad payloads and checkpoints (no network)");
