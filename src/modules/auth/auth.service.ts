import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { pool, withTenantTransaction, withTransaction } from "../../db.js";
import { env } from "../../config/env.js";
import { badRequest, conflict, unauthorized } from "../../errors.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";
import { signAccessToken } from "../../utils/jwt.js";
import { generateOpaqueToken, hashToken } from "../../utils/tokens.js";
import { recordAudit } from "../audit/audit.service.js";
import * as sessions from "./session.service.js";
import { enqueueRecoveryEmail, invalidateRecovery, enqueueEmailChange, cancelEmailChanges } from "./recovery-email.service.js";
import type {
  ChangePasswordInput,
  ForgotPasswordInput,
  LoginInput,
  RefreshInput,
  RegisterInput,
  ResetPasswordInput,
  UpdateProfileInput,
  RequestEmailChangeInput,
} from "./auth.schemas.js";

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

// Never expose identity-verification tokens through an internet-facing preview.
// Tests and strictly local development can still exercise the one-time flows.
function canReturnDevIdentityToken(): boolean {
  if (env.NODE_ENV === "production") return false;
  try {
    const host = new URL(env.APP_PUBLIC_URL).hostname;
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

export interface MembershipSummary {
  organizationId: string;
  organizationName: string;
  role: string;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string;
  user: { id: string; fullName: string; email: string };
  memberships: MembershipSummary[];
}

/**
 * Creates the user, their organization, and an owner membership
 * in ONE transaction. Either everything is created, or nothing is.
 */
export async function register(
  input: RegisterInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<AuthResult> {
  const email = input.email.toLowerCase().trim();

  const existing = await pool.query(
    "SELECT id FROM users WHERE lower(email) = $1",
    [email],
  );
  if (existing.rows.length > 0) {
    throw conflict("An account with this email already exists");
  }

  const userId = randomUUID();
  const orgId = randomUUID();
  const passwordHash = hashPassword(input.password);

  const session = await withTenantTransaction(orgId, userId, async (client) => {
    await client.query(
      `INSERT INTO users (id, full_name, email, password_hash)
       VALUES ($1, $2, $3, $4)`,
      [userId, input.fullName.trim(), email, passwordHash],
    );

    await client.query(
      `INSERT INTO organizations (id, name)
       VALUES ($1, $2)`,
      [orgId, input.organizationName.trim()],
    );

    await client.query(
      `INSERT INTO memberships (organization_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [orgId, userId],
    );

    await recordAudit(
      {
        organizationId: orgId,
        actorUserId: userId,
        action: "auth.register",
        resourceType: "organization",
        resourceId: orgId,
        metadata: { organizationName: input.organizationName.trim() },
        ...audit,
      },
      client,
    );

    return sessions.createSession(userId, client);
  });

  return {
    accessToken: signAccessToken({ sub: userId, email, sid: session.sessionId }),
    refreshToken: session.refreshToken,
    refreshExpiresAt: session.refreshExpiresAt.toISOString(),
    user: { id: userId, fullName: input.fullName.trim(), email },
    memberships: [
      {
        organizationId: orgId,
        organizationName: input.organizationName.trim(),
        role: "owner",
      },
    ],
  };
}

export async function login(
  input: LoginInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<AuthResult> {
  const email = input.email.toLowerCase().trim();

  // Serialize session creation with password changes/resets. Otherwise a
  // login checked against the old hash could create a session after revocation.
  let failedUserId: string | null = null;
  const attempt = await (async () => {
    try {
      return { ok: true as const, value: await withTransaction(async (client) => {
        const { rows } = await client.query(
          "SELECT id, full_name, email, password_hash FROM users WHERE lower(email) = $1 FOR UPDATE",
          [email],
        );
        const user = rows[0];
        if (!user || !verifyPassword(input.password, user.password_hash as string)) {
          failedUserId = user?.id ?? null;
          throw unauthorized("Invalid email or password");
        }
        return { user, session: await sessions.createSession(user.id as string, client) };
      }) };
    } catch (error) {
      return { ok: false as const, error };
    }
  })();
  if (!attempt.ok) {
    // Never log the raw email (PII): a short hash still correlates attempts.
    const emailHash = createHash("sha256").update(email).digest("hex").slice(0, 12);
    console.warn(JSON.stringify({ event: "auth.login_failed", emailHash }));
    // Durable security telemetry for alerting; must never lock a user out.
    await recordAudit({ organizationId: null, actorUserId: failedUserId, action: "auth.login_failed", metadata: {}, ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null }, pool).catch(() => undefined);
    throw attempt.error;
  }
  const { user, session } = attempt.value;
  const userId = user.id as string;

  // Pre-tenant audit event (organization_id NULL) — invisible to tenants.
  // Audit failure must NOT lock a user out of their own account, so we
  // log it and continue. (Failures are monitored in production.)
  try {
    await recordAudit(
      {
        organizationId: null,
        actorUserId: userId,
        action: "auth.login",
        metadata: {},
        ipAddress: audit?.ipAddress ?? null,
        userAgent: audit?.userAgent ?? null,
      },
      pool,
    );
  } catch (e) {
    console.error("audit.login failed:", (e as Error).message);
  }

  return {
    accessToken: signAccessToken({
      sub: userId,
      email: user.email as string,
      sid: session.sessionId,
    }),
    refreshToken: session.refreshToken,
    refreshExpiresAt: session.refreshExpiresAt.toISOString(),
    user: {
      id: userId,
      fullName: user.full_name as string,
      email: user.email as string,
    },
    memberships: await listMemberships(userId),
  };
}

/**
 * Rotates the refresh token and issues a new access token.
 * The old refresh token is dead the moment this succeeds.
 */
export async function refresh(
  input: RefreshInput,
): Promise<{ accessToken: string; refreshToken: string; refreshExpiresAt: string }> {
  const rotated = await sessions.rotateSession(input.refreshToken);

  const { rows } = await pool.query(
    "SELECT email FROM users WHERE id = $1",
    [rotated.userId],
  );
  const email = rows[0]?.email as string | undefined;
  if (!email) throw unauthorized("Invalid or expired refresh token");

  return {
    accessToken: signAccessToken({
      sub: rotated.userId,
      email,
      sid: rotated.sessionId,
    }),
    refreshToken: rotated.refreshToken,
    refreshExpiresAt: rotated.refreshExpiresAt.toISOString(),
  };
}

/**
 * Revokes the session behind a refresh token (logout).
 * Idempotent: calling logout with an already-dead token still succeeds,
 * so clients can always clear their state.
 */
export async function logout(
  input: RefreshInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<void> {
  await withTransaction(async (client) => {
    const candidate = await client.query("SELECT user_id FROM sessions WHERE refresh_token_hash = $1", [hashToken(input.refreshToken)]);
    if (!candidate.rows[0]) return;
    // Audit inserts also reference users. Keep user -> session lock order to
    // avoid deadlocking with concurrent password changes/resets.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [candidate.rows[0].user_id]);
    const { rows } = await client.query(
      `UPDATE sessions SET revoked_at = now()
       WHERE refresh_token_hash = $1 AND revoked_at IS NULL RETURNING id, user_id`,
      [hashToken(input.refreshToken)],
    );
    const session = rows[0];
    if (!session) return;
    await recordAudit({
      organizationId: null,
      actorUserId: session.user_id as string,
      action: "auth.logout",
      metadata: {},
      ...audit,
    }, client);
  });
}

/**
 * Changes the password for the authenticated user and revokes every
 * OTHER session (the current device stays signed in).
 */
export async function changePassword(
  userId: string,
  currentSessionId: string,
  input: ChangePasswordInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<void> {
  await withTransaction(async (client) => {
    const { rows } = await client.query("SELECT password_hash FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const stored = rows[0]?.password_hash as string | undefined;
    if (!stored || !verifyPassword(input.currentPassword, stored)) throw unauthorized("Current password is incorrect");
    const current = await client.query(
      `SELECT id FROM sessions WHERE id = $1 AND user_id = $2
       AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`, [currentSessionId, userId],
    );
    if (!current.rows[0]) throw unauthorized("Invalid or expired session");
    await client.query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2", [hashPassword(input.newPassword), userId]);
    await sessions.revokeAllUserSessions(userId, client, currentSessionId);
    await invalidateRecovery(client, userId);
    await cancelEmailChanges(client, userId);
    await recordAudit({
      organizationId: null, actorUserId: userId, action: "auth.change_password", metadata: {}, ...audit,
    }, client);
  });
}

/**
 * Starts password recovery. ALWAYS returns success to the client so
 * attackers cannot probe which emails have accounts.
 *
 * In development the reset token is returned in the response body.
 * Production queues encrypted recovery mail instead — never returns the token.
 */
export async function forgotPassword(
  input: ForgotPasswordInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<{ ok: true; devResetToken?: string }> {
  const email = input.email.toLowerCase().trim();
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT id FROM users WHERE lower(email) = $1 FOR UPDATE", [email]);
    const user = rows[0];
    if (!user) return { ok: true };
    const userId = user.id as string;
    const resetToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

    const inserted = await client.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3) RETURNING id`,
      [userId, hashToken(resetToken), expiresAt],
    );
    await enqueueRecoveryEmail(client, userId, inserted.rows[0].id as string, email, resetToken);

    await recordAudit({
      organizationId: null,
      actorUserId: userId,
      action: "auth.forgot_password_requested",
      metadata: {},
      ...audit,
    }, client);

    if (canReturnDevIdentityToken()) {
      return { ok: true, devResetToken: resetToken };
    }
    return { ok: true };
  });
}

/** Consumes a single-use reset token and sets the new password. */
export async function resetPassword(
  input: ResetPasswordInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<void> {
  const tokenHash = hashToken(input.resetToken);
  await withTransaction(async (client) => {
    const token = await client.query("SELECT user_id FROM password_reset_tokens WHERE token_hash = $1", [tokenHash]);
    const userId = token.rows[0]?.user_id as string | undefined;
    if (!userId) throw badRequest("Invalid or expired reset token", "INVALID_RESET_TOKEN");
    // Consistent lock order: user first, then tokens/sessions. Serializes reset
    // against login, password change, and other outstanding reset links.
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const consumed = await client.query(
      `UPDATE password_reset_tokens SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING id`, [tokenHash],
    );
    if (!consumed.rows[0]) throw badRequest("Invalid or expired reset token", "INVALID_RESET_TOKEN");
    await client.query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2", [hashPassword(input.newPassword), userId]);
    await sessions.revokeAllUserSessions(userId, client);
    await invalidateRecovery(client, userId);
    await cancelEmailChanges(client, userId);
    await recordAudit({
      organizationId: null, actorUserId: userId, action: "auth.password_reset_completed", metadata: {}, ...audit,
    }, client);
  });
}

export async function listMemberships(
  userId: string,
  client: pg.Pool | pg.PoolClient = pool,
): Promise<MembershipSummary[]> {
  const { rows } = await client.query(
    `SELECT organization_id::text AS organization_id,
            role,
            organization_name
     FROM auth_list_memberships($1)`,
    [userId],
  );
  return rows.map((r) => ({
    organizationId: r.organization_id as string,
    organizationName: r.organization_name as string,
    role: r.role as string,
  }));
}

export async function getMe(userId: string): Promise<{
  id: string;
  fullName: string;
  email: string;
  memberships: MembershipSummary[];
}> {
  const { rows } = await pool.query(
    "SELECT id, full_name, email FROM users WHERE id = $1",
    [userId],
  );
  const user = rows[0];
  if (!user) throw unauthorized();

  return {
    id: user.id as string,
    fullName: user.full_name as string,
    email: user.email as string,
    memberships: await listMemberships(userId),
  };
}

/** Identity-only self-service update; workspace settings and other users are untouched. */
export async function updateProfile(
  userId: string,
  input: UpdateProfileInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<{ id: string; fullName: string; email: string }> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      "UPDATE users SET full_name = $1, updated_at = now() WHERE id = $2 RETURNING id, full_name, email",
      [input.fullName, userId],
    );
    if (!rows[0]) throw unauthorized();
    await recordAudit({ organizationId: null, actorUserId: userId, action: "auth.profile_updated", metadata: {}, ...audit }, client);
    return { id: rows[0].id, fullName: rows[0].full_name, email: rows[0].email };
  });
}

/** Current password proves account control; a one-use link proves control of the new inbox. */
export async function requestEmailChange(
  userId: string, input: RequestEmailChangeInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<{ ok: true; devConfirmToken?: string }> {
  const newEmail = input.newEmail.trim().toLowerCase();
  return withTransaction(async (client) => {
    const { rows } = await client.query("SELECT email, password_hash FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const user = rows[0];
    if (!user || !verifyPassword(input.currentPassword, user.password_hash)) throw unauthorized("Current password is incorrect");
    if (user.email === newEmail) throw badRequest("This is already your email address");
    const exists = await client.query("SELECT 1 FROM users WHERE lower(email)=$1", [newEmail]);
    if (exists.rows.length) throw conflict("This email address is already in use");
    await cancelEmailChanges(client, userId);
    const token = generateOpaqueToken(32);
    const { rows: inserted } = await client.query(
      `INSERT INTO email_change_tokens (user_id,new_email,token_hash,expires_at)
       VALUES ($1,$2,$3,now()+interval '15 minutes') RETURNING id`,
      [userId, newEmail, hashToken(token)],
    );
    await enqueueEmailChange(client, userId, inserted[0].id, newEmail, token);
    await recordAudit({ organizationId: null, actorUserId: userId, action: "auth.email_change_requested", metadata: {}, ...audit }, client);
    return canReturnDevIdentityToken() ? { ok: true, devConfirmToken: token } : { ok: true };
  });
}

export async function confirmEmailChange(
  token: string, audit?: { ipAddress: string; userAgent: string | null },
): Promise<void> {
  await withTransaction(async (client) => {
    const tokenHash = hashToken(token);
    const candidate = await client.query("SELECT user_id FROM email_change_tokens WHERE token_hash=$1", [tokenHash]);
    const userId = candidate.rows[0]?.user_id as string | undefined;
    if (!userId) throw badRequest("Invalid or expired confirmation link");
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const { rows } = await client.query(
      `UPDATE email_change_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL
       AND expires_at>clock_timestamp() RETURNING new_email`, [tokenHash],
    );
    if (!rows[0]) throw badRequest("Invalid or expired confirmation link");
    try {
      await client.query("UPDATE users SET email=$1, updated_at=now() WHERE id=$2", [rows[0].new_email, userId]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw conflict("This email address is already in use");
      throw error;
    }
    await sessions.revokeAllUserSessions(userId, client);
    await invalidateRecovery(client, userId);
    await cancelEmailChanges(client, userId);
    await recordAudit({ organizationId: null, actorUserId: userId, action: "auth.email_change_confirmed", metadata: {}, ...audit }, client);
  });
}

export { badRequest };
