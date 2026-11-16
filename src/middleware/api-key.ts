import type { FastifyReply, FastifyRequest } from "fastify";
import { forbidden, unauthorized } from "../errors.js";
import { authenticateApiKey } from "../modules/api-keys/api-keys.service.js";
import { apiKeyHasScope } from "../modules/api-keys/scopes.js";

/**
 * Authenticates a request with an org-scoped API key.
 *
 * Use this INSTEAD of requireAuth for server-to-server endpoints. It sets
 * req.apiKey (including organizationId), so handlers must read the tenant
 * from req.apiKey — never from a body field or header the caller controls.
 */
export async function requireApiKey(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const header = request.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    throw unauthorized("Missing API key");
  }

  const token = header.slice("Bearer ".length).trim();
  const apiKey = await authenticateApiKey(token);
  if (!apiKey) {
    throw unauthorized("Invalid or revoked API key");
  }

  request.apiKey = apiKey;
  request.authType = "api_key";
}

/**
 * Requires the authenticated API key to hold `scope`.
 * Must run AFTER requireApiKey.
 */
export function requireScope(scope: string) {
  return async (
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> => {
    const apiKey = request.apiKey;
    if (!apiKey) throw unauthorized();
    if (!apiKeyHasScope(apiKey.scopes, scope)) {
      throw forbidden(`API key is missing the "${scope}" scope`);
    }
  };
}
