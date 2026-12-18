/**
 * Assistant orchestration regression tests (offline: no DB, no providers).
 * Usage: npm run test:assistant
 *
 *  - deterministic tool routing per question (bounded, relevant)
 *  - numeric grounding guard (the anti-fabrication check)
 *  - tool input validation refuses malformed args before any execution
 *  - registry metadata completeness (permission + side-effect declared)
 */
import assert from "node:assert/strict";
import { selectToolsForQuestion } from "../src/modules/ai/assistant.service.js";
import { verifyNumbers } from "../src/modules/ai/grounding.js";
import { ASSISTANT_TOOLS, executeAssistantTool, getAssistantTool } from "../src/modules/ai/tools/registry.js";

let passed = 0;
function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

// --- routing ---
const website = selectToolsForQuestion("How many people visited my website this week?");
check(website.includes("get_website_analytics") && website.includes("get_website_health_report"), "Website questions route to GA4 analytics + website health");
check(!website.includes("get_orders"), "Website questions do not pull unrelated order data");
const ads = selectToolsForQuestion("Which advertisements are generating actual customers?");
check(ads.includes("get_marketing_performance"), "Advertising questions route to marketing performance");
const broad = selectToolsForQuestion("How is my business performing?");
check(broad.length > 0 && broad.length <= 4, "Broad question selects a bounded default tool set (≤ 4)");
for (const q of ["broken links", "tracking", "approvals", "settings", "inventory", "orders"]) {
  check(selectToolsForQuestion(q).length <= 4, `Routing stays bounded for "${q}"`);
}

// --- grounding guard ---
const facts = ["GA4: sessions 1,234; conversions 5. Top channel: Organic Search with 800 sessions (64.8% of 1,234 sessions)."];
check(verifyNumbers("Sessions were 1,234 with 5 conversions.", facts), "Draft using only fact numbers passes the guard");
check(verifyNumbers("Organic Search had 800 sessions (64.8%).", facts), "Percentages present in facts pass");
check(!verifyNumbers("Sessions grew to 9,999 this week.", facts), "Invented number is rejected");
check(!verifyNumbers("Conversions doubled to 10.", facts), "Changed number (5 → 10) is rejected");
check(!verifyNumbers("Sessions were 1234.4.", facts), "Non-rounding difference is rejected");

// --- tool validation ---
const campaignTool = getAssistantTool("get_campaign_insights")!;
const invalid = await executeAssistantTool(campaignTool, { organizationId: "00000000-0000-0000-0000-000000000000", userId: "00000000-0000-0000-0000-000000000000" }, { campaignId: "not-a-uuid" });
check(invalid.ok === false && invalid.error === "Invalid tool input", "Malformed tool args are refused before execution");
check(ASSISTANT_TOOLS.every((t) => t.permission && t.sideEffect && t.timeoutMs > 0), "Every registered tool declares permission, side-effect class and timeout");
check(ASSISTANT_TOOLS.every((t) => t.sideEffect === "read"), "This assistant increment registers read-only tools only (no hidden writes)");

console.log(`\n${passed} passed, 0 failed`);
