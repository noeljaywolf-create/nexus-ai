-- Migration 0003: Harden RLS policies against empty tenant context.
-- Run with: npm run migrate (the runner owns the transaction).
--
-- WHY: after a tenant transaction commits, PostgreSQL leaves the custom
-- GUC 'app.current_org_id' DEFINED but EMPTY (""), not unset. Casting
-- ''::uuid throws "invalid input syntax for type uuid". We therefore
-- normalise the value with NULLIF(..., '') so an empty context becomes
-- NULL (matches nothing) instead of a runtime error.
--
-- This is a defence-in-depth fix: the application also resets the GUC
-- when returning a connection to the pool (src/db.ts).


DROP POLICY IF EXISTS customer_tenant_isolation ON customers;
CREATE POLICY customer_tenant_isolation ON customers
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS membership_tenant_isolation ON memberships;
CREATE POLICY membership_tenant_isolation ON memberships
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS organization_self_isolation ON organizations;
CREATE POLICY organization_self_isolation ON organizations
  USING (
    id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS audit_tenant_isolation ON audit_events;
CREATE POLICY audit_tenant_isolation ON audit_events
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
    OR organization_id IS NULL
  );

INSERT INTO schema_migrations (id)
VALUES ('0003_rls_empty_context_hardening')
ON CONFLICT (id) DO NOTHING;

