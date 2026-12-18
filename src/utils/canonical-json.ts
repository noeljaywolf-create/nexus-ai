import { createHash } from "node:crypto";

/**
 * Deterministic JSON serialization (object keys sorted recursively) so a
 * payload hash is stable regardless of property order. Arrays keep order.
 */
export function canonicalJson(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, entry]) => entry !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, normalize(entry)]),
      );
    }
    return v;
  };
  return JSON.stringify(normalize(value)) ?? "null";
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Hash an approval payload so it cannot be modified after approval. */
export function payloadHash(payload: unknown): string {
  return sha256Hex(canonicalJson(payload ?? {}));
}
