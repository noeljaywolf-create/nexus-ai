import assert from "node:assert/strict";
import { buildReadiness, profiles, simulateProfile, type ReadinessFacts } from "../src/modules/onboarding/onboarding.model.js";

const missing: ReadinessFacts = { setupSource: "platform", appConfigured: false, accountVerified: false, knowledgePresent: false, inventoryPresent: false, aiConfigured: false, autoReply: true, sendMode: "log", receiveEnabled: true };
const configured: ReadinessFacts = { ...missing, appConfigured: true, accountVerified: true, knowledgePresent: true, inventoryPresent: true, aiConfigured: true };
let assertions = 0;
for (const profile of profiles) {
  const empty = buildReadiness(profile.id, missing);
  assert.equal(empty.configurationComplete, false);
  assert.equal(empty.liveReadiness, "not_verified");
  assert.equal(empty.activation.availableInGuide, false);
  assert.equal(empty.checklist.find(c => c.id === "app")?.responsibility, "platform");
  const ready = buildReadiness(profile.id, configured);
  assert.equal(ready.configurationComplete, true);
  assert.equal(ready.liveReadiness, "not_verified");
  assert.equal(ready.checklist.filter(c => c.status === "review_required").length, 2);
  assert.equal(ready.checklist.some(c => c.id === "inventory"), profile.id === "retail");
  const before = JSON.stringify(configured);
  const sample = simulateProfile(profile.id);
  assert.equal(sample.mode, "static_sample");
  assert.equal(sample.sent, false);
  assert.equal(sample.writes, false);
  assert.equal(sample.providerCalled, false);
  assert.equal(sample.steps.length, 4);
  assert.equal(JSON.stringify(configured), before);
  assert.deepEqual(sample, simulateProfile(profile.id));
  assert.equal(JSON.stringify(sample).includes("sample-secret"), false);
  assertions += 16;
}
assert.equal(buildReadiness("service", { ...configured, inventoryPresent: false }).configurationComplete, true);
assert.equal(buildReadiness("retail", { ...configured, inventoryPresent: false }).configurationComplete, false);
assert.equal(buildReadiness("general", { ...configured, sendMode: "live" }).activation.sendMode, "live");
assert.equal(buildReadiness("general", { ...configured, setupSource: "workspace" }).checklist.find(c => c.id === "app")?.responsibility, "workspace");
console.log(`PASS onboarding isolated model: ${assertions + 4} assertions; no database/environment/provider imports.`);
