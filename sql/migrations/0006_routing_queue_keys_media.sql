-- Migration 0006: routing, durable webhooks, key expiry, media.
-- Run with: npm run migrate (the runner owns the transaction).

-- ---------------------------------------------------------------------------
-- 1. WhatsApp routing + 24h service window
--    Replies must go out from the number that received the message, and
--    free-form messages are only allowed within 24h of the last inbound.
-- ---------------------------------------------------------------------------
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS whatsapp_account_id uuid
    REFERENCES whatsapp_accounts(id) ON DELETE SET NULL;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz;

CREATE INDEX IF NOT EXISTS conversations_account_idx
  ON conversations (whatsapp_account_id);

-- ---------------------------------------------------------------------------
-- 2. Durable inbound webhook queue (platform-level, pre-tenant)
--    Deliberately NO RLS: rows are claimed before any tenant context exists,
--    exactly like api_keys/sessions. The payload is immutable; processing
--    state is the only mutable part.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider varchar(20) NOT NULL DEFAULT 'whatsapp',
  payload_hash text NOT NULL,
  payload jsonb NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'processed', 'failed', 'dead')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (provider, payload_hash)
);

CREATE INDEX IF NOT EXISTS webhook_events_due_idx
  ON webhook_events (status, next_attempt_at);

-- ---------------------------------------------------------------------------
-- 3. API key expiry
-- ---------------------------------------------------------------------------
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- ---------------------------------------------------------------------------
-- 4. Media attachments on messages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS message_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  provider_media_id text,
  media_type varchar(20) NOT NULL,
  mime_type text,
  file_name text,
  byte_size integer,
  storage_path text,
  sha256 text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS message_media_message_idx
  ON message_media (message_id);

ALTER TABLE message_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_media FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS message_media_tenant ON message_media;
CREATE POLICY message_media_tenant ON message_media
  USING (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );

-- ---------------------------------------------------------------------------
-- 5. Grants for the restricted app role
-- ---------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON public.message_media TO nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_events TO nexus_app;

-- ---------------------------------------------------------------------------
-- 6. Record the migration
-- ---------------------------------------------------------------------------
INSERT INTO schema_migrations (id)
VALUES ('0006_routing_queue_keys_media')
ON CONFLICT (id) DO NOTHING;
