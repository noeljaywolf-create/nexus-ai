import { effectiveWhatsappSendMode, outboundModeForJob } from "../src/modules/whatsapp/whatsapp.controls.js";

const activation = new Date("2026-01-01T12:00:00Z");
function check(value: unknown, expected: unknown, label: string) {
  if (value !== expected) throw new Error(`${label}: expected ${expected}, got ${value}`);
}

check(effectiveWhatsappSendMode("live", null, false), "log", "new workspaces default log");
check(effectiveWhatsappSendMode("live", "live", false), "log", "legacy live settings require reactivation");
check(effectiveWhatsappSendMode("live", "log", true), "log", "workspace log overrides platform live");
check(effectiveWhatsappSendMode("log", "live", true), "log", "platform log kills live");
check(effectiveWhatsappSendMode("live", "live", false), "log", "old activation cannot survive kill-switch restoration");
check(effectiveWhatsappSendMode("live", "live", true), "live", "explicit activation works");
check(outboundModeForJob({sendMode: "live", receiveEnabled: true, liveEnabledAt: activation}, false), "log", "old jobs stay log");
check(outboundModeForJob({sendMode: "live", receiveEnabled: true, liveEnabledAt: activation}, true), "live", "new jobs can send live");
check(outboundModeForJob({sendMode: "log", receiveEnabled: true, liveEnabledAt: activation}, true), "log", "rollback is log");
console.log("PASS WhatsApp per-workspace activation and pre-activation backlog guard");
