-- One-time setup: create the restricted application database role.
-- Run as a superuser/owner via psql, e.g.:
--   psql -U postgres -d nexus_ai -f sql/setup-app-role.sql
--
-- WHY: the table owner (your DATABASE_URL user) BYPASSES Row-Level Security.
-- The app must connect as a DIFFERENT, non-owner role for RLS policies
-- to actually protect tenant data.
--
-- SETUP ORDER (important):
--   1. Run THIS script  -> creates the role
--   2. npm run migrate  -> creates the schema and grants privileges
--
-- Table privileges are owned by the migration system (see
-- sql/migrations/0004_app_role_privileges.sql) so that they always
-- match the current schema. This script only deals with the role itself.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nexus_app') THEN
    CREATE ROLE nexus_app LOGIN PASSWORD 'change_me_locally';
  END IF;
END
$$;

-- Schema-level privileges only: usage to read objects, never create.
GRANT USAGE ON SCHEMA public TO nexus_app;
REVOKE CREATE ON SCHEMA public FROM nexus_app;
