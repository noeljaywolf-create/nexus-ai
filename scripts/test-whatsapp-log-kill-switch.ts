// A workspace may retain a live setting from an earlier run. The environment
// log switch must still prevent every outbound Meta network request.
process.env.WHATSAPP_SEND_MODE = "log";

const { sendWhatsAppText } = await import("../src/modules/whatsapp/whatsapp.client.js");
const previousFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => {
  networkCalls++;
  throw new Error("WhatsApp log mode attempted a network call");
};

try {
  for (const sendMode of ["live", "log"] as const) {
    const result = await sendWhatsAppText({
      phoneNumberId: "test-phone-id",
      accessToken: "test-token",
      to: "test-recipient",
      text: "test-only",
      sendMode,
    });
    if (result.mode !== "log" || !result.providerMessageId.startsWith("log_")) {
      throw new Error(`Unexpected ${sendMode} result in environment log mode`);
    }
  }
  if (networkCalls !== 0) throw new Error("Meta network was called in log mode");
  console.log("PASS WhatsApp environment log kill switch overrides workspace live mode");
} finally {
  globalThis.fetch = previousFetch;
}
