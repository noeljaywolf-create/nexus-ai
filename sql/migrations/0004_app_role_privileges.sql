-- Migration 0004: Application role privileges.
-- Run with: npm run migrate (the runner owns the transaction).
--
-- WHY THIS FILE EXISTS: table-level GRANTs for the restricted app role
-- (nexus_app) used to live only in sql/setup-app-role.sql, which is
-- order-dependent — if it ran before the tables existed, the app role
-- ended up with NO privileges at all and the API failed with
-- "permission denied for table users".
--
-- The migration system is the single source of truth for privileges.
-- Setup order is now:
--   1. psql -f sql/setup-app-role.sql   (creates the ROLE — must be first)
--   2. npm run migrate                  (creates tables AND grants)
--
-- All statements are idempotent.

DO $$
DECLARE
  t text;
  app_tables text[] := ARRAY[
    'users', 'organizations', 'memberships', 'customers',
    'sessions', 'password_reset_tokens', 'audit_events'
  ];
BEGIN
  FOREACH t IN ARRAY app_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO nexus_app', t
      );
    END IF;
  END LOOP;
END
$$;

-- The app must never read or write the migration history.
DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    REVOKE ALL ON public.schema_migrations FROM nexus_app;
  END IF;
END
$$;

-- The app must never be able to create objects in the public schema.
REVOKE CREATE ON SCHEMA public FROM nexus_app;

INSERT INTO schema_migrations (id)
VALUES ('0004_app_role_privileges')
ON CONFLICT (id) DO NOTHING;
