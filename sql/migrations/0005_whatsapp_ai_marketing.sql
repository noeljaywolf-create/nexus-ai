-- Migration 0005: WhatsApp channel, AI agent, marketing tracking, API keys.
-- Run with: npm run migrate (the runner owns the transaction).
--
-- Every tenant-scoped table gets RLS + FORCE RLS and the same
-- NULLIF(current_setting(...), '') tenant guard used by migrations 0001/0003.
-- api_keys deliberately has NO RLS: it is a credential lookup by an
-- unguessable hash that happens before any tenant context exists (same
-- trade-off as sessions).

-- ---------------------------------------------------------------------------
-- 1. WhatsApp accounts (one row per connected phone number)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  phone_number_id text NOT NULL UNIQUE,
  waba_id text,
  display_phone varchar(30),
  access_token_encrypted text NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_accounts_org_idx
  ON whatsapp_accounts (organization_id);

-- ---------------------------------------------------------------------------
-- 2. Contacts (WhatsApp identity + lightweight lead record)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  wa_id text,
  name varchar(200),
  phone varchar(30),
  email varchar(255),
  tags text[] NOT NULL DEFAULT '{}',
  opt_out boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, wa_id)
);

CREATE INDEX IF NOT EXISTS contacts_org_phone_idx
  ON contacts (organization_id, phone);
CREATE INDEX IF NOT EXISTS contacts_org_email_idx
  ON contacts (organization_id, lower(email));

-- ---------------------------------------------------------------------------
-- 3. Campaigns + lead pipeline
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(200) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'paused', 'completed')),
  goal text,
  external_ref text,
  budget_cents integer,
  starts_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, external_ref)
);

CREATE INDEX IF NOT EXISTS campaigns_org_idx ON campaigns (organization_id);

CREATE TABLE IF NOT EXISTS campaign_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  conversation_id uuid,
  status varchar(20) NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'contacted', 'qualified', 'handoff', 'converted', 'lost')),
  score integer NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  source text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, campaign_id, contact_id)
);

CREATE INDEX IF NOT EXISTS campaign_leads_campaign_idx
  ON campaign_leads (campaign_id, status);

-- ---------------------------------------------------------------------------
-- 4. Conversations + messages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  channel varchar(20) NOT NULL DEFAULT 'whatsapp',
  status varchar(20) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'pending', 'handoff', 'closed')),
  assigned_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, contact_id, channel)
);

CREATE INDEX IF NOT EXISTS conversations_org_recent_idx
  ON conversations (organization_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction varchar(10) NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender varchar(10) NOT NULL CHECK (sender IN ('contact', 'ai', 'agent', 'system')),
  provider_message_id text,
  type varchar(30) NOT NULL DEFAULT 'text',
  body text,
  status varchar(20) NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed', 'draft')),
  ai_generated boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, provider_message_id)
);

CREATE INDEX IF NOT EXISTS messages_conversation_idx
  ON messages (conversation_id, created_at);

-- ---------------------------------------------------------------------------
-- 5. Marketing tracking events
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tracking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  event_type varchar(30) NOT NULL CHECK (event_type IN (
    'impression', 'click', 'lead', 'message_sent', 'reply',
    'qualified', 'handoff', 'converted'
  )),
  external_id text,
  metadata jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, event_type, external_id)
);

CREATE INDEX IF NOT EXISTS tracking_events_campaign_idx
  ON tracking_events (campaign_id, event_type);
CREATE INDEX IF NOT EXISTS tracking_events_org_time_idx
  ON tracking_events (organization_id, occurred_at DESC);

-- ---------------------------------------------------------------------------
-- 6. AI configuration (one per organization)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_configs (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  auto_reply boolean NOT NULL DEFAULT true,
  provider varchar(20) NOT NULL DEFAULT 'fallback'
    CHECK (provider IN ('fallback', 'openai', 'anthropic', 'ollama')),
  model text,
  api_key_encrypted text,
  base_url text,
  system_prompt text,
  knowledge text,
  temperature numeric(3, 2) NOT NULL DEFAULT 0.30,
  handoff_threshold integer NOT NULL DEFAULT 40,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 7. API keys for third-party AI agents / automations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  key_prefix varchar(16) NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_keys_org_idx ON api_keys (organization_id);

-- ---------------------------------------------------------------------------
-- 8. Row-Level Security
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  tenant_tables text[] := ARRAY[
    'whatsapp_accounts', 'contacts', 'campaigns', 'campaign_leads',
    'conversations', 'messages', 'tracking_events'
  ];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

DROP POLICY IF EXISTS whatsapp_accounts_tenant ON whatsapp_accounts;
CREATE POLICY whatsapp_accounts_tenant ON whatsapp_accounts
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS contacts_tenant ON contacts;
CREATE POLICY contacts_tenant ON contacts
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS campaigns_tenant ON campaigns;
CREATE POLICY campaigns_tenant ON campaigns
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS campaign_leads_tenant ON campaign_leads;
CREATE POLICY campaign_leads_tenant ON campaign_leads
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS conversations_tenant ON conversations;
CREATE POLICY conversations_tenant ON conversations
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS messages_tenant ON messages;
CREATE POLICY messages_tenant ON messages
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

DROP POLICY IF EXISTS tracking_events_tenant ON tracking_events;
CREATE POLICY tracking_events_tenant ON tracking_events
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

-- ai_configs is keyed by organization_id itself.
ALTER TABLE ai_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_configs_tenant ON ai_configs;
CREATE POLICY ai_configs_tenant ON ai_configs
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

-- ---------------------------------------------------------------------------
-- 9. SECURITY DEFINER resolver: map an inbound webhook's phone_number_id to
--    its tenant BEFORE any tenant context exists. Pinned search_path.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION whatsapp_org_for_phone(p_phone_number_id text)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT organization_id
  FROM whatsapp_accounts
  WHERE phone_number_id = p_phone_number_id
    AND status = 'active'
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION whatsapp_org_for_phone(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION whatsapp_org_for_phone(text) TO nexus_app;

-- ---------------------------------------------------------------------------
-- 10. Grants for the restricted app role
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  app_tables text[] := ARRAY[
    'whatsapp_accounts', 'contacts', 'campaigns', 'campaign_leads',
    'conversations', 'messages', 'tracking_events', 'ai_configs', 'api_keys'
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

-- ---------------------------------------------------------------------------
-- 11. Record the migration.
-- ---------------------------------------------------------------------------
INSERT INTO schema_migrations (id)
VALUES ('0005_whatsapp_ai_marketing')
ON CONFLICT (id) DO NOTHING;
