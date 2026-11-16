ALTER TABLE conversations ADD COLUMN automation_paused boolean NOT NULL DEFAULT false;
ALTER TABLE conversations ADD COLUMN automation_revision bigint NOT NULL DEFAULT 0;
UPDATE conversations SET automation_paused = true WHERE status = 'handoff';
ALTER TABLE contacts ADD COLUMN consent_status text NOT NULL DEFAULT 'unknown'
  CHECK (consent_status IN ('unknown', 'opted_in', 'opted_out'));
UPDATE contacts SET consent_status = 'opted_out' WHERE opt_out;

CREATE TABLE contact_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('opted_in', 'opted_out')),
  source text NOT NULL CHECK (source IN ('manual', 'whatsapp_stop')),
  reason text NOT NULL,
  evidence text,
  event_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, event_key)
);
CREATE INDEX contact_consent_events_contact_idx ON contact_consent_events (contact_id, created_at DESC, id DESC);
ALTER TABLE contact_consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_consent_events FORCE ROW LEVEL SECURITY;
CREATE POLICY contact_consent_events_tenant ON contact_consent_events
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT ON contact_consent_events TO nexus_app;

ALTER TABLE messages ADD COLUMN idempotency_key text;
ALTER TABLE messages ADD COLUMN idempotency_actor text;
ALTER TABLE messages ADD COLUMN idempotency_fingerprint text;
CREATE UNIQUE INDEX messages_outbound_idempotency_idx
  ON messages (organization_id, idempotency_actor, idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE messages DROP CONSTRAINT messages_status_check;
ALTER TABLE messages ADD CONSTRAINT messages_status_check
  CHECK (status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed', 'draft', 'unknown', 'cancelled'));
ALTER TABLE outbound_jobs DROP CONSTRAINT outbound_jobs_status_check;
ALTER TABLE outbound_jobs ADD CONSTRAINT outbound_jobs_status_check
  CHECK (status IN ('pending', 'claimed', 'sending', 'retry', 'sent', 'failed', 'unknown', 'cancelled'));
ALTER TABLE outbound_jobs ADD COLUMN automation_revision bigint;
UPDATE outbound_jobs j SET automation_revision = c.automation_revision
FROM messages m JOIN conversations c ON c.id = m.conversation_id
WHERE j.message_id = m.id AND m.sender = 'ai';
WITH cancelled AS (
  UPDATE outbound_jobs j SET status = 'cancelled', lease_token = NULL, leased_until = NULL,
    last_error = 'AI_PAUSED', updated_at = now()
  FROM messages m JOIN conversations c ON c.id = m.conversation_id
  WHERE j.message_id = m.id AND m.sender = 'ai' AND c.automation_paused
    AND j.status IN ('pending', 'retry', 'claimed') RETURNING j.message_id
)
UPDATE messages SET status = 'cancelled' WHERE id IN (SELECT message_id FROM cancelled) AND status = 'queued';
CREATE INDEX messages_cursor_idx ON messages (conversation_id, created_at DESC, id DESC);

INSERT INTO schema_migrations (id) VALUES ('0011_conversation_controls') ON CONFLICT (id) DO NOTHING;
