/**
 * Capabilities an API key can hold. Keys are deliberately narrower than a
 * user role: they are meant for one automation or one AI client, not for a
 * human session.
 */
export const API_KEY_SCOPES = [
  "campaigns:read",
  "campaigns:write",
  "conversations:read",
  "conversations:write",
  "contacts:read",
  "tracking:write",
  "inventory:read",
  "inventory:manage",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export function apiKeyHasScope(
  scopes: readonly string[],
  scope: string,
): boolean {
  return scopes.includes("*") || scopes.includes(scope);
}
