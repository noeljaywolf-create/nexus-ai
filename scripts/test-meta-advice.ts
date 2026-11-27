import assert from "node:assert/strict";
import { metaAdvisory } from "../src/modules/optimization/meta-advice.js";

assert.deepEqual(metaAdvisory({ reportingAvailable: false, reports: { overview: { spend: 100, clicks: 50, leads: 0, purchases: 0 } } }), []);
assert.deepEqual(metaAdvisory({ reportingAvailable: true, reports: { overview: { spend: 100, clicks: 5, leads: 0, purchases: 0 } } }), []);
const result = metaAdvisory({ reportingAvailable: true, reports: { overview: { spend: 100, clicks: 50, leads: 0, purchases: 0, dateStart: "2026-10-01", dateStop: "2026-10-28" } } });
assert.equal(result.length, 1);
assert.match(result[0].why, /Source: Meta Ads/);
assert.match(result[0].message, /no reported leads or purchases/);
assert.doesNotMatch(result[0].message, /ROI|profit|failed/);
console.log("PASS: Meta advice is evidence-labeled, thresholded, and never asserts ROI from incomplete data");
