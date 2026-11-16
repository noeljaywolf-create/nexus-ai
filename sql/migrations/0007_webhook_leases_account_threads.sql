-- Recovery leases fence stale workers after a process crash.
ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS lease_token uuid;
ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS leased_until timestamptz;
UPDATE webhook_events SET leased_until = now() WHERE status = 'processing' AND leased_until IS NULL;
CREATE INDEX IF NOT EXISTS webhook_events_lease_idx
  ON webhook_events (leased_until) WHERE status = 'processing';

-- One contact can independently contact multiple business numbers.
ALTER TABLE conversations
  DROP CONSTRAINT IF EXISTS conversations_organization_id_contact_id_channel_key;
CREATE UNIQUE INDEX IF NOT EXISTS conversations_account_thread_idx
  ON conversations (organization_id, contact_id, channel, whatsapp_account_id);

INSERT INTO schema_migrations (id) VALUES ('0007_webhook_leases_account_threads')
ON CONFLICT (id) DO NOTHING;
