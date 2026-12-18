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
  "order:read",
  "order:manage",
  // Platform intelligence (read-only, redacted) and website inspection.
  "org:read",
  "events:read",
  "website:read",
  "website:inspect",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

const LEGACY_SCOPE_ALIASES: Record<string, readonly string[]> = {
  // Backcompat: order tools/routes previously piggybacked on inventory scopes.
  "order:read": ["inventory:read"],
  "order:manage": ["inventory:manage"],
};

export function apiKeyHasScope(
  scopes: readonly string[],
  scope: string,
): boolean {
  if (scopes.includes("*") || scopes.includes(scope)) return true;
  const legacy = LEGACY_SCOPE_ALIASES[scope];
  return legacy?.some((alias) => scopes.includes(alias)) ?? false;
}
