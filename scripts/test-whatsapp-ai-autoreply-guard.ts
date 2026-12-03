import assert from "node:assert/strict";
import { needsHumanReview, ruleBasedDecision } from "../src/modules/ai/agent.js";
import { ollamaAdapter } from "../src/modules/ai/llm/ollama.js";

await assert.rejects(
  ollamaAdapter.complete({ system: 'test', messages: [], model: null, apiKey: null, baseUrl: null, temperature: 0.3, maxTokens: 20 }),
  /Select an installed model/,
);

const base = {
  organizationName: "Example", contactName: "Customer", campaignGoal: null,
  config: { provider: "fallback", model: null, apiKey: null, baseUrl: null,
    systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 },
  history: [],
};
const partnership = ruleBasedDecision({ ...base, latestMessage: "I said I'm looking for a partnership" });
if (partnership.intent !== "partnership" || !partnership.handoff || partnership.reply.includes("quantity"))
  throw new Error("Partnership must not be treated as shipping or purchase qualification");
const frustrated = ruleBasedDecision({ ...base, latestMessage: "Are you crazy" });
if (!frustrated.handoff) throw new Error("Frustrated customers must be handed to a person");
const fallback = ruleBasedDecision({ ...base, latestMessage: "Hello" });
if (!needsHumanReview("Hello", { ...fallback, source: "fallback" }, []))
  throw new Error("A failed LLM must never cause a fallback live auto-reply");
if (!needsHumanReview("Hello", { ...fallback, source: "llm" }, [{ role: "assistant", content: fallback.reply }]))
  throw new Error("Repeated answers must not be sent again");
if (needsHumanReview("Hello", { ...fallback, source: "llm" }, []))
  throw new Error("A normal fresh LLM answer should remain eligible");
for (const enquiry of ["Do you have two 5L paint tins in stock?", "What is the price?", "Can you reserve it for pickup?", "Do you deliver?"]) {
  if (!needsHumanReview(enquiry, { ...fallback, source: "llm", reply: "Yes, we have it." }, []))
    throw new Error(`Transactional enquiry must require human review: ${enquiry}`);
}
console.log("PASS WhatsApp auto-reply fail-closed, partnership, frustration and repetition guards");
