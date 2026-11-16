import { randomBytes } from "node:crypto";
import { pool, withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";
import { hashToken } from "../../utils/tokens.js";
import { recordAudit } from "../audit/audit.service.js";
import type { CreateApiKeyInput } from "./api-keys.schemas.js";

export interface ApiKeyDto {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface CreatedApiKey {
  apiKey: ApiKeyDto;
  /** Returned exactly once. The server only stores its SHA-256 hash. */
  token: string;
}

export interface AuthenticatedApiKey {
  id: string;
  organizationId: string;
  name: string;
  scopes: string[];
}

const TOKEN_PREFIX = "nx_";

function toDto(row: Record<string, unknown>): ApiKeyDto {
  return {
    id: row.id as string,
    name: row.name as string,
    keyPrefix: row.key_prefix as string,
    scopes: (row.scopes as string[] | null) ?? [],
    lastUsedAt: row.last_used_at
      ? (row.last_used_at as Date).toISOString()
      : null,
    revokedAt: row.revoked_at
      ? (row.revoked_at as Date).toISOString()
      : null,
    expiresAt: row.expires_at ? (row.expires_at as Date).toISOString() : null,
    createdAt: (row.created_at as Date).toISOString(),
  };
}

export async function createApiKey(
  organizationId: string,
  userId: string,
  input: CreateApiKeyInput,
): Promise<CreatedApiKey> {
  // 32 random bytes = 256 bits. The prefix makes keys recognizable in
  // logs and lets users identify one without revealing the secret.
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const keyHash = hashToken(token);
  const keyPrefix = token.slice(0, 12);

  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO api_keys
         (organization_id, name, key_prefix, key_hash, scopes, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, key_prefix, scopes, last_used_at, revoked_at, expires_at, created_at`,
      [organizationId, input.name, keyPrefix, keyHash, input.scopes, userId, input.expiresAt ?? null],
    );
    const apiKey = toDto(rows[0] as Record<string, unknown>);

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "api_key.created",
        resourceType: "api_key",
        resourceId: apiKey.id,
        metadata: { name: input.name, scopes: input.scopes },
      },
      client,
    );

    return { apiKey, token };
  });
}

export async function listApiKeys(
  organizationId: string,
  userId: string,
): Promise<ApiKeyDto[]> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
       `SELECT id, name, key_prefix, scopes, last_used_at, revoked_at, expires_at, created_at
       FROM api_keys
       WHERE organization_id = $1
       ORDER BY created_at DESC`,
      [organizationId],
    );
    return rows.map(toDto);
  });
}

export async function revokeApiKey(
  organizationId: string,
  userId: string,
  apiKeyId: string,
): Promise<void> {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE api_keys
       SET revoked_at = now()
       WHERE id = $1 AND organization_id = $2 AND revoked_at IS NULL`,
      [apiKeyId, organizationId],
    );
    if (!rowCount) throw notFound("API key not found or already revoked");

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "api_key.revoked",
        resourceType: "api_key",
        resourceId: apiKeyId,
        metadata: {},
      },
      client,
    );
  });
}

/**
 * Resolves a bearer token to its key + tenant BEFORE any tenant context
 * exists. api_keys deliberately has no RLS for this reason (the lookup is by
 * an unguessable 256-bit hash, the same trade-off as session tokens).
 * Returns null for unknown, revoked, or malformed tokens.
 */
export async function authenticateApiKey(
  token: string,
): Promise<AuthenticatedApiKey | null> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length < 20) return null;

  const keyHash = hashToken(token);
  const { rows } = await pool.query(
    `SELECT id, organization_id, name, scopes
     FROM api_keys
      WHERE key_hash = $1 AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())`,
    [keyHash],
  );
  const row = rows[0];
  if (!row) return null;

  // Best-effort usage timestamp; never block the request on it.
  void pool
    .query("UPDATE api_keys SET last_used_at = now() WHERE id = $1", [row.id])
    .catch(() => undefined);

  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    name: row.name as string,
    scopes: (row.scopes as string[] | null) ?? [],
  };
}

/** Replace a key atomically; concurrent rotations cannot both succeed. */
export async function rotateApiKey(
  organizationId: string,
  userId: string,
  apiKeyId: string,
  expiresAt?: string | null,
): Promise<CreatedApiKey> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const old = await client.query(
      `SELECT name, scopes, expires_at FROM api_keys
       WHERE id = $1 AND organization_id = $2 AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE`,
      [apiKeyId, organizationId],
    );
    if (!old.rows[0]) throw notFound("Active API key not found");
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const { rows } = await client.query(
      `INSERT INTO api_keys (organization_id, name, key_prefix, key_hash, scopes, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [organizationId, old.rows[0].name, token.slice(0, 12), hashToken(token),
        old.rows[0].scopes, userId, expiresAt === undefined ? old.rows[0].expires_at : expiresAt],
    );
    await client.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND organization_id = $2", [apiKeyId, organizationId]);
    await recordAudit({ organizationId, actorUserId: userId, action: "api_key.rotated",
      resourceType: "api_key", resourceId: apiKeyId, metadata: { replacementId: rows[0].id } }, client);
    return { apiKey: toDto(rows[0]), token };
  });
}
