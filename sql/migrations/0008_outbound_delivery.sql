ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_status_check;
ALTER TABLE messages ADD CONSTRAINT messages_status_check
  CHECK (status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed', 'draft', 'unknown'));

CREATE TABLE outbound_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  message_id uuid NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
  whatsapp_account_id uuid NOT NULL REFERENCES whatsapp_accounts(id),
  recipient text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'sending', 'retry', 'sent', 'failed', 'unknown')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  last_error text,
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbound_jobs_due_idx ON outbound_jobs (status, next_attempt_at);

CREATE TABLE whatsapp_delivery_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  whatsapp_account_id uuid NOT NULL REFERENCES whatsapp_accounts(id),
  provider_message_id text NOT NULL,
  callback_message_id text,
  delivery_status text NOT NULL CHECK (delivery_status IN ('sent', 'delivered', 'read', 'failed')),
  provider_timestamp text NOT NULL DEFAULT '',
  recipient text,
  errors jsonb NOT NULL DEFAULT '[]',
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, whatsapp_account_id, provider_message_id, delivery_status, provider_timestamp)
);
CREATE INDEX whatsapp_receipts_unmatched_idx
  ON whatsapp_delivery_receipts (organization_id, provider_message_id) WHERE message_id IS NULL;

ALTER TABLE outbound_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY outbound_jobs_tenant ON outbound_jobs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
ALTER TABLE whatsapp_delivery_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_delivery_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_delivery_receipts_tenant ON whatsapp_delivery_receipts
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON outbound_jobs, whatsapp_delivery_receipts TO nexus_app;

-- Like whatsapp_org_for_phone, only discover tenant IDs pre-context. All
-- claiming, payload reads, recovery and updates then run under tenant RLS.
CREATE FUNCTION outbound_due_organizations()
RETURNS TABLE (organization_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = public, pg_temp
AS $$
  SELECT organization_id FROM outbound_jobs
  WHERE (status IN ('pending', 'retry') AND next_attempt_at <= now())
     OR (status IN ('claimed', 'sending') AND leased_until < now())
  GROUP BY organization_id ORDER BY min(next_attempt_at) LIMIT 100
$$;
REVOKE ALL ON FUNCTION outbound_due_organizations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbound_due_organizations() TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0008_outbound_delivery')
ON CONFLICT (id) DO NOTHING;
