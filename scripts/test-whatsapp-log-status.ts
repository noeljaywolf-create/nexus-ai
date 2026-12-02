import { displayMessageStatus } from "../src/modules/whatsapp/conversations.service.js";

const cases = [
  [{ direction: "outbound", status: "sent", metadata: { mode: "log" } }, "recorded"],
  [{ direction: "outbound", status: "sent", provider_message_id: "log_test" }, "recorded"],
  [{ direction: "outbound", status: "sent", metadata: { mode: "live" }, provider_message_id: "wamid.test" }, "sent"],
  [{ direction: "outbound", status: "delivered", metadata: { mode: "live" } }, "delivered"],
  [{ direction: "outbound", status: "failed", metadata: { mode: "log" } }, "failed"],
  [{ direction: "inbound", status: "received" }, "received"],
] as const;

for (const [row, expected] of cases) {
  if (displayMessageStatus(row) !== expected) throw new Error(`Incorrect delivery status for ${JSON.stringify(row)}`);
}
console.log("PASS WhatsApp log-only replies never display as sent");
