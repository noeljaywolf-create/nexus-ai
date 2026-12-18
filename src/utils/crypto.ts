import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { env } from "../config/env.js";

/**
 * AES-256-GCM encryption for per-tenant secrets (WhatsApp access tokens,
 * LLM API keys). Format: v1:<iv>:<tag>:<ciphertext> (base64url).
 *
 * The key comes from SECRETS_ENCRYPTION_KEY (32 bytes: 64 hex chars or
 * base64). In production the variable is mandatory. In development we
 * derive a stable key from JWT_SECRET so `npm run dev` works out of the
 * box — never rely on that fallback outside local development.
 */

let cachedKeys: Buffer[] | null = null;

function parseKey(raw: string, label: string): Buffer {
  const key = /^[0-9a-f]{64}$/i.test(raw.trim())
    ? Buffer.from(raw.trim(), "hex")
    : Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) {
    throw new Error(`${label} must be 32 bytes (64 hex chars or base64).`);
  }
  return key;
}

/**
 * Keyring: [current, ...previous]. Encryption always uses the current key;
 * decryption tries current first, then each previous key, so rotating
 * SECRETS_ENCRYPTION_KEY (with the old value in
 * SECRETS_ENCRYPTION_KEY_PREVIOUS, comma-separated for multiple rotations)
 * never bricks existing tenant secrets. Run scripts/reencrypt-secrets.ts
 * to migrate ciphertexts onto the current key, then drop the old entry.
 */
function encryptionKeys(): Buffer[] {
  if (cachedKeys) return cachedKeys;

  const keys: Buffer[] = [];
  const raw = env.SECRETS_ENCRYPTION_KEY;
  if (raw) {
    keys.push(parseKey(raw, "SECRETS_ENCRYPTION_KEY"));
  } else if (env.NODE_ENV === "production") {
    throw new Error("SECRETS_ENCRYPTION_KEY is required in production.");
  } else {
    console.warn(
      "[crypto] SECRETS_ENCRYPTION_KEY is not set — deriving a development " +
        "key from JWT_SECRET. Set a real key before deploying.",
    );
    keys.push(createHash("sha256")
      .update(`nexus-dev-secrets:${env.JWT_SECRET}`)
      .digest());
  }

  const previous = env.SECRETS_ENCRYPTION_KEY_PREVIOUS;
  if (previous) {
    for (const part of previous.split(",").map((s) => s.trim()).filter(Boolean)) {
      keys.push(parseKey(part, "SECRETS_ENCRYPTION_KEY_PREVIOUS"));
    }
  }

  cachedKeys = keys;
  return keys;
}

function encryptionKey(): Buffer {
  return encryptionKeys()[0]!;
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    "v1",
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
}

function tryDecryptWithKey(payload: string, key: Buffer): string {
  const parts = payload.split(":");
  const [, ivB64, tagB64, ciphertextB64] = parts;
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64!, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64!, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64!, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported secret format.");
  }
  const [, ivB64, tagB64, ciphertextB64] = parts;
  if (!ivB64 || !tagB64 || !ciphertextB64) {
    throw new Error("Malformed encrypted secret.");
  }
  let lastError: unknown = null;
  for (const key of encryptionKeys()) {
    try {
      return tryDecryptWithKey(payload, key);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to decrypt secret.");
}

/** True when the value decrypts under the current key (no rotation needed). */
export function encryptedWithCurrentKey(payload: string): boolean {
  try {
    tryDecryptWithKey(payload, encryptionKey());
    return true;
  } catch {
    return false;
  }
}

/** True when a value looks like an encrypted secret produced by this module. */
export function isEncryptedSecret(value: string): boolean {
  return value.startsWith("v1:") && value.split(":").length === 4;
}
