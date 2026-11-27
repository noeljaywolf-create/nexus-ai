import assert from "node:assert/strict";
import { summarizeMetaActions } from "../src/modules/ads/meta-metrics.js";

assert.deepEqual(summarizeMetaActions([
  { action_type: "link_click", value: "500" },
  { action_type: "post_engagement", value: "300" },
  { action_type: "lead", value: "3" },
  { action_type: "purchase", value: "2" },
]), { leads: 3, purchases: 2, conversions: 5 });
assert.deepEqual(summarizeMetaActions(null), { leads: 0, purchases: 0, conversions: 0 });
assert.equal(summarizeMetaActions([{ action_type: "purchase", value: "not-a-number" }]).conversions, 0);
console.log("PASS: Meta engagement actions cannot inflate reported conversion events");
