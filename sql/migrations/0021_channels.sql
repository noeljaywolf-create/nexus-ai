-- Migration 0021: unified channel/account primitives (Meta-first scaffolding).

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS channel_account_id uuid,
  ADD COLUMN IF NOT EXISTS external_thread_id text;

-- Generic channel accounts (WhatsApp, Messenger, Instagram, etc.)
CREATE TABLE channel_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('whatsapp','messenger','instagram','facebook','email','sms','webchat')),
  name text,
  external_id text, -- page id / ig id / phone number id / etc
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','error','pending')),
  credentials_encrypted text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, channel, external_id)
);

CREATE INDEX channel_accounts_org_channel_idx ON channel_accounts (organization_id, channel);

-- External identities linked to contacts for cross-channel resolution (basic).
CREATE TABLE contact_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  channel text NOT NULL,
  external_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, channel, external_id)
);
CREATE INDEX contact_identities_contact_idx ON contact_identities (contact_id);

ALTER TABLE channel_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY channel_accounts_tenant ON channel_accounts
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE contact_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_identities FORCE ROW LEVEL SECURITY;
CREATE POLICY contact_identities_tenant ON contact_identities
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON channel_accounts, contact_identities TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0021_channels') ON CONFLICT (id) DO NOTHING;
