import { createHash, randomBytes } from "node:crypto";

/**
 * Cryptographically random opaque token (base64url, no padding).
 * Used for refresh tokens and password-reset tokens.
 */
export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * SHA-256 hex digest of a token.
 * We only ever STORE the hash. If the database leaks, the attacker
 * cannot recover usable refresh/reset tokens from the hashes.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
