-- Fair webhook claiming across tenants: stamp the owning organization on
-- each queued event (routing metadata only — payloads are still processed
-- inside per-org tenant transactions downstream). Null = unresolved at
-- enqueue time; those jobs share one "unassigned" fairness bucket.
ALTER TABLE webhook_events
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_webhook_events_org_due
  ON webhook_events (organization_id, next_attempt_at, id);

GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_events TO nexus_app;

-- Backfill WhatsApp rows from the first phone_number_id in the payload.
UPDATE webhook_events w
SET organization_id = a.organization_id
FROM whatsapp_accounts a
WHERE w.organization_id IS NULL
  AND w.provider = 'whatsapp'
  AND a.phone_number_id = w.payload->'entry'->0->'changes'->0->'value'->'metadata'->>'phone_number_id';

-- Backfill Meta rows from the first entry id via the channel-account resolver.
UPDATE webhook_events w
SET organization_id = channel_account_org(
  CASE WHEN w.payload->>'object' = 'instagram' THEN 'instagram' ELSE 'messenger' END,
  w.payload->'entry'->0->>'id')
WHERE w.organization_id IS NULL
  AND w.provider = 'meta'
  AND w.payload->'entry'->0->>'id' IS NOT NULL
  AND channel_account_org(
    CASE WHEN w.payload->>'object' = 'instagram' THEN 'instagram' ELSE 'messenger' END,
    w.payload->'entry'->0->>'id') IS NOT NULL;
