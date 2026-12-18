import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Password hashing with Node's built-in scrypt.
 * Format: scrypt$N$r$p$saltHex$hashHex
 *
 * scrypt is a memory-hard KDF: it is expensive to attack with GPUs,
 * unlike plain SHA-256. No native addon dependency is required.
 */
const N = 16384;
const r = 8;
const p = 1;
const KEY_LENGTH = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LENGTH, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (typeof password !== "string" || typeof stored !== "string" || !stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
  if (!nStr || !rStr || !pStr || !saltHex || !hashHex) return false;
  // Strict format gate: only hashes this module produces are verifiable.
  // Buffer.from(x, "hex") silently decodes non-hex input to empty buffers,
  // which previously made degenerate stored values compare equal to anything.
  if (!/^\d+$/.test(nStr) || !/^\d+$/.test(rStr) || !/^\d+$/.test(pStr)) return false;
  if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(hashHex)) return false;
  const N = Number(nStr), r = Number(rStr), p = Number(pStr);
  if (!Number.isInteger(N) || N <= 1 || (N & (N - 1)) !== 0 || N > 2 ** 20) return false;
  if (!Number.isInteger(r) || r <= 0 || r > 64) return false;
  if (!Number.isInteger(p) || p <= 0 || p > 16) return false;

  try {
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    if (salt.length !== 16 || expected.length !== KEY_LENGTH) return false;
    const actual = scryptSync(password, salt, expected.length, { N, r, p });
    // timingSafeEqual avoids leaking hash bits through response-time differences.
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
