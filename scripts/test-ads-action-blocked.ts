import { executeApprovedAdAction, performAdAction } from "../src/modules/ads/ads.service.js";
import { requestPausedMetaPublication } from "../src/modules/ads/meta-publication.service.js";

const id = "11111111-1111-4111-8111-111111111111";
for (const action of ["launch", "pause", "update_budget"]) {
  try { await performAdAction(id, id, id, { action }); throw new Error(`Fake ${action} unexpectedly succeeded`); }
  catch (error) {
    if (!(error instanceof Error) || !error.message.includes("not connected to Meta")) throw error;
  }
}
try { await executeApprovedAdAction(id, id, id, { action: "launch" }); throw new Error("Historical fake approval unexpectedly executed"); }
catch (error) {
  if (!(error instanceof Error) || !error.message.includes("no ad was published")) throw error;
}
console.log("PASS ad actions and historical approvals never claim synthetic Meta delivery");
if (process.env.META_AD_PUBLISH_MODE !== 'paused_only') {
  try { await requestPausedMetaPublication(id,id,id,{} as never); throw new Error('Publisher gate unexpectedly open'); }
  catch(error) { if(!(error instanceof Error) || !error.message.includes('disabled')) throw error; }
}
