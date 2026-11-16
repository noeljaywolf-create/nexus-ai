import type pg from "pg";
import { pool } from "../../db.js";
import { unauthorized } from "../../errors.js";
import { generateOpaqueToken, hashToken } from "../../utils/tokens.js";

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface SessionRow {
  id: string;
  user_id: string;
  expires_at: Date;
}

/**
 * Creates a server-side session and returns the plaintext refresh token.
 * Only the SHA-256 hash is stored — the plaintext exists once, in the
 * HTTP response to the client.
 */
export async function createSession(
  userId: string,
  client: pg.Pool | pg.PoolClient = pool,
): Promise<{ sessionId: string; refreshToken: string; refreshExpiresAt: Date }> {
  const refreshToken = generateOpaqueToken(32);
  const refreshTokenHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

  const { rows } = await client.query(
    `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, $3)
     RETURNING id, expires_at`,
    [userId, refreshTokenHash, expiresAt],
  );

  return {
    sessionId: rows[0].id as string,
    refreshToken,
    refreshExpiresAt: rows[0].expires_at as Date,
  };
}

/**
 * Validates a refresh token, rotates it (new secret, old one dies),
 * and returns the session + new refresh token.
 *
 * Rotation means a stolen refresh token only works once — after the
 * legitimate client refreshes, the stolen copy is already revoked.
 */
export async function rotateSession(
  refreshToken: string,
): Promise<{
  sessionId: string;
  userId: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}> {
  const refreshTokenHash = hashToken(refreshToken);

  const newRefreshToken = generateOpaqueToken(32);
  const newHash = hashToken(newRefreshToken);
  // Extend lifetime on each successful refresh (sliding window).
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

  const { rows } = await pool.query(
    `UPDATE sessions
     SET refresh_token_hash = $1,
         expires_at = $2,
         last_used_at = now()
      WHERE refresh_token_hash = $3 AND revoked_at IS NULL AND expires_at > now()
      RETURNING id, user_id`,
    [newHash, expiresAt, refreshTokenHash],
  );
  const session = rows[0];
  if (!session) throw unauthorized("Invalid or expired refresh token");

  return {
    sessionId: session.id as string,
    userId: session.user_id as string,
    refreshToken: newRefreshToken,
    refreshExpiresAt: expiresAt,
  };
}

/** Revokes one session by id. Idempotent: revoking twice is fine. */
export async function revokeSession(sessionId: string): Promise<void> {
  await pool.query(
    `UPDATE sessions SET revoked_at = now()
     WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId],
  );
}

/** Revokes every active session for a user (password change / compromise). */
export async function revokeAllUserSessions(
  userId: string,
  client: pg.Pool | pg.PoolClient = pool,
  exceptSessionId?: string,
): Promise<void> {
  if (exceptSessionId) {
    await client.query(
      `UPDATE sessions SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL AND id <> $2`,
      [userId, exceptSessionId],
    );
  } else {
    await client.query(
      `UPDATE sessions SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }
}
