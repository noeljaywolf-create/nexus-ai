-- Migration 0001: Harden identity tables and enable tenant isolation on customers.
-- Run with: npm run migrate (the runner owns the transaction).
-- 1. Add password storage to users.
-- scrypt hash string, e.g. "scrypt$32768$8$1$<salt-hex>$<hash-hex>"
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password_hash text NOT NULL,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Email uniqueness should be case-insensitive.
-- Drop the CONSTRAINT (not just the index — PostgreSQL backs unique
-- constraints with an index and refuses to drop the index alone).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- 2. Add timestamps to memberships.
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 3. Useful indexes for tenant-scoped lookups.
CREATE INDEX IF NOT EXISTS customers_organization_id_idx
  ON customers (organization_id);

CREATE INDEX IF NOT EXISTS memberships_user_id_idx
  ON memberships (user_id);

-- 4. Organizations: unique name per tenant is NOT required globally
--    (two companies can share a name), but email should be unique for billing.
CREATE UNIQUE INDEX IF NOT EXISTS organizations_email_key
  ON organizations (lower(email))
  WHERE email IS NOT NULL;

-- 5. Enable Row-Level Security on customers.
--    The application connects as nexus_app (NOT the table owner),
--    so Postgres enforces these policies on every query.
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;

-- Policy: a row is visible/writable only when its organization_id matches
-- the tenant context set by the application inside a transaction.
-- current_setting(..., true) returns NULL instead of throwing when unset,
-- and NULL::uuid comparison yields NULL (not TRUE), so an unset context
-- correctly sees zero rows.
DROP POLICY IF EXISTS customer_tenant_isolation ON customers;
CREATE POLICY customer_tenant_isolation ON customers
  USING (
    organization_id = current_setting('app.current_org_id', true)::uuid
  )
  WITH CHECK (
    organization_id = current_setting('app.current_org_id', true)::uuid
  );

-- 6. Enable RLS on memberships and organizations for defense in depth.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS membership_tenant_isolation ON memberships;
CREATE POLICY membership_tenant_isolation ON memberships
  USING (
    organization_id = current_setting('app.current_org_id', true)::uuid
  )
  WITH CHECK (
    organization_id = current_setting('app.current_org_id', true)::uuid
  );

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS organization_self_isolation ON organizations;
CREATE POLICY organization_self_isolation ON organizations
  USING (
    id = current_setting('app.current_org_id', true)::uuid
  );

-- users table: keep RLS off for now.
-- Reason: login must look up a user by email BEFORE any tenant context
-- exists. We protect users through application-layer authorization and
-- by never exposing a "list all users" endpoint.
-- (A SECURITY DEFINER login function is the next hardening step.)

-- 7. SECURITY DEFINER helper so login can list a user's memberships
--    BEFORE any tenant context exists. The function runs as its owner
--    (table owner), which bypasses RLS — but it is locked down to a
--    single user_id parameter and granted only to nexus_app.
CREATE OR REPLACE FUNCTION auth_list_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, role text, organization_name text)
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT m.organization_id, m.role::text, o.name
  FROM memberships m
  JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id
$$;

REVOKE ALL ON FUNCTION auth_list_memberships(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_list_memberships(uuid) TO nexus_app;

-- 8. Record the migration.
CREATE TABLE IF NOT EXISTS schema_migrations (
  id text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO schema_migrations (id)
VALUES ('0001_identity_and_rls')
ON CONFLICT (id) DO NOTHING;

