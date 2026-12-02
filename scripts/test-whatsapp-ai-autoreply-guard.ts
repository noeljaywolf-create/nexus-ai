import { needsHumanReview, ruleBasedDecision } from "../src/modules/ai/agent.js";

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
console.log("PASS WhatsApp auto-reply fail-closed, partnership, frustration and repetition guards");
