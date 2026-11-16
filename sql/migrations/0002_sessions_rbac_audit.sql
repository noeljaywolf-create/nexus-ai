-- Migration 0002: Sessions (revocable auth), audit log, password reset tokens.
-- Run with: npm run migrate (the runner owns the transaction).
-- 1. Sessions: server-side record of every login.
--    The refresh_token_hash is what makes logout real: we can revoke the
--    row even though the client still holds an access JWT (JWTs cannot
--    be invalidated before expiry without a server-side check like this).
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

-- 2. Password reset tokens: single-use, short-lived, stored hashed.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_id_idx
  ON password_reset_tokens (user_id);

-- 3. Audit events: immutable security/business trail.
--    organization_id is NULL for pre-tenant events (login, register).
CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  resource_type text,
  resource_id text,
  metadata jsonb NOT NULL DEFAULT '{}',
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_events_org_created_idx
  ON audit_events (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_actor_idx
  ON audit_events (actor_user_id);

-- RLS on audit_events:
--  USING: tenants only read their own org's events (NULL-org events are
--         invisible to every tenant — they are platform-level only).
--  WITH CHECK: tenants may insert events for their own org; the app may
--         also insert NULL-org events (login/register) outside a tenant
--         transaction.
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS audit_tenant_isolation ON audit_events;
CREATE POLICY audit_tenant_isolation ON audit_events
  USING (
    organization_id = current_setting('app.current_org_id', true)::uuid
  )
  WITH CHECK (
    organization_id = current_setting('app.current_org_id', true)::uuid
    OR organization_id IS NULL
  );

-- 4. Sessions intentionally have NO RLS.
--    Lookup is by unguessable refresh_token_hash (the credential itself).
--    We never expose a "list all sessions" API; revoke only accepts a
--    token the caller already holds. Documented trade-off in code.

-- 5. Grants for the restricted app role.
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON password_reset_tokens TO nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_events TO nexus_app;

-- 6. Record the migration.
INSERT INTO schema_migrations (id)
VALUES ('0002_sessions_rbac_audit')
ON CONFLICT (id) DO NOTHING;

