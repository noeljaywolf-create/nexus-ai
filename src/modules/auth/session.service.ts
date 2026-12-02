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
 *
 * Reuse detection: if a previously-rotated (replaced) refresh token is
 * presented again, we treat it as replay/theft and revoke the entire
 * session family. This requires migration 0038 (family_id + history).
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

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows } = await client.query(
      `UPDATE sessions
       SET refresh_token_hash = $1,
           expires_at = $2,
           last_used_at = now()
        WHERE refresh_token_hash = $3 AND revoked_at IS NULL AND expires_at > now()
        RETURNING id, user_id, family_id`,
      [newHash, expiresAt, refreshTokenHash],
    );
    const session = rows[0];

    if (session) {
      // Record the replaced hash so a later replay can be detected.
      await client.query(
        `INSERT INTO session_refresh_token_history (token_hash, session_id, family_id, user_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (token_hash) DO NOTHING`,
        [refreshTokenHash, session.id, session.family_id, session.user_id],
      );
      await client.query("COMMIT");
      return {
        sessionId: session.id as string,
        userId: session.user_id as string,
        refreshToken: newRefreshToken,
        refreshExpiresAt: expiresAt,
      };
    }

    // Not active. A previously-rotated hash means replay/theft: revoke family.
    const reuse = await client.query(
      `SELECT family_id, user_id, session_id
       FROM session_refresh_token_history
       WHERE token_hash = $1
       LIMIT 1`,
      [refreshTokenHash],
    );
    const reused = reuse.rows[0];
    if (reused?.family_id) {
      await client.query(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE family_id = $1 AND revoked_at IS NULL`,
        [reused.family_id],
      );
      await client.query("COMMIT");
      console.warn(
        JSON.stringify({
          event: "auth.refresh_token_reuse_detected",
          userId: reused.user_id,
          sessionId: reused.session_id,
          familyId: reused.family_id,
        }),
      );
      throw unauthorized("Invalid or expired refresh token");
    }

    await client.query("ROLLBACK");
    throw unauthorized("Invalid or expired refresh token");
  } catch (error) {
    // ROLLBACK is harmless after COMMIT; ensures cleanup on unexpected errors.
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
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
