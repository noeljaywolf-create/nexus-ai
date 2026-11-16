/**
 * TRUST_PROXY parsing tests (no database required).
 * Usage: npm run test:trust-proxy
 *
 * These guard the security-sensitive default: unless an operator opts in,
 * the API must IGNORE X-Forwarded-* headers so a directly-reachable client
 * cannot spoof request.ip and bypass per-IP rate limiting.
 */
import { parseTrustProxy } from "../src/config/trust-proxy.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string): void {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}`);
  }
}

function assertJson(actual: unknown, expected: unknown, label: string): void {
  assert(JSON.stringify(actual) === JSON.stringify(expected), label);
}

function assertThrows(fn: () => unknown, label: string): void {
  try {
    fn();
    failed += 1;
    console.error(`  FAIL  ${label}`);
  } catch {
    passed += 1;
    console.log(`  PASS  ${label}`);
  }
}

console.log("TRUST_PROXY parsing tests\n");

// --- Default / disabled -----------------------------------------------------
assert(parseTrustProxy(undefined) === false, "Unset defaults to false");
assert(parseTrustProxy("") === false, "Empty string is false");
assert(parseTrustProxy("false") === false, "'false' is false");
assert(parseTrustProxy("FALSE") === false, "'FALSE' is case-insensitive");
assert(parseTrustProxy("off") === false, "'off' is false");
assert(parseTrustProxy("no") === false, "'no' is false");
assert(parseTrustProxy("0") === false, "'0' is false");

// --- Trust-all --------------------------------------------------------------
assert(parseTrustProxy("true") === true, "'true' is true");
assert(parseTrustProxy(" TRUE ") === true, "' TRUE ' is trimmed and true");

// --- Hop counts are rejected (spoofable) -----------------------------------
assertThrows(() => parseTrustProxy("1"), "Hop count '1' is rejected");
assertThrows(() => parseTrustProxy("2"), "Hop count '2' is rejected");
assertThrows(() => parseTrustProxy("10"), "Multi-digit hop count is rejected");

// --- Addresses / named ranges ----------------------------------------------
assert(parseTrustProxy("loopback") === "loopback", "Named range 'loopback'");
assert(parseTrustProxy("127.0.0.1") === "127.0.0.1", "Single IPv4 address");
assert(parseTrustProxy("10.0.0.0/8") === "10.0.0.0/8", "Single CIDR");
assertJson(
  parseTrustProxy("127.0.0.1, 10.0.0.0/8"),
  ["127.0.0.1", "10.0.0.0/8"],
  "Comma-separated list is trimmed into an array",
);
assertJson(
  parseTrustProxy(" loopback ,::1,"),
  ["loopback", "::1"],
  "Empty entries in a list are dropped",
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
