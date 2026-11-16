-- Migration 0000: Baseline schema.
-- Run with: npm run migrate
--
-- WHY THIS FILE EXISTS: the core tables (users, organizations, memberships,
-- customers) were originally created ad-hoc, before the migration system
-- existed. Migration 0001 only *hardens* them, so a fresh database could
-- not be built from the migration history alone.
--
-- Every statement is IF NOT EXISTS, so this file is a NO-OP on databases
-- that already have the tables and a complete CREATE on fresh ones.
--
-- The shape below matches the live database exactly (verified with
-- pg_dump against the development database).

CREATE TABLE IF NOT EXISTS organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(200) NOT NULL,
  email varchar(255),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name varchar(200) NOT NULL,
  email varchar(255) NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role varchar(30) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id),
  CONSTRAINT memberships_role_check
    CHECK (role IN ('owner', 'admin', 'manager', 'agent', 'viewer'))
);

CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  phone varchar(30),
  email varchar(255),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customers_organization_id_idx
  ON customers (organization_id);
CREATE INDEX IF NOT EXISTS memberships_user_id_idx
  ON memberships (user_id);

INSERT INTO schema_migrations (id)
VALUES ('0000_baseline_schema')
ON CONFLICT (id) DO NOTHING;
