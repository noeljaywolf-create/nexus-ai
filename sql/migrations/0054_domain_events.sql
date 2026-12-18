-- Durable domain-event log (transactional outbox pattern, Postgres only):
-- events are emitted INSIDE the business transaction that caused them, so an
-- event exists iff its business change committed. Consumers record deliveries
-- idempotently (PK event_id+consumer) with retries and dead-lettering.
CREATE TABLE IF NOT EXISTS domain_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  event_version int NOT NULL DEFAULT 1 CHECK (event_version > 0),
  aggregate_type text NOT NULL,
  aggregate_id text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  correlation_id uuid,
  actor_user_id uuid,
  replayed_from_id uuid REFERENCES domain_events(id),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_domain_events_org_occurred ON domain_events (organization_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_domain_events_type ON domain_events (event_type, occurred_at DESC);
ALTER TABLE domain_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE domain_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS domain_events_tenant ON domain_events;
CREATE POLICY domain_events_tenant ON domain_events
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT ON domain_events TO nexus_app;

CREATE TABLE IF NOT EXISTS domain_event_deliveries (
  event_id uuid NOT NULL REFERENCES domain_events(id) ON DELETE CASCADE,
  consumer text NOT NULL,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','processed','retry','dead')),
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  leased_until timestamptz,
  processed_at timestamptz,
  PRIMARY KEY (event_id, consumer)
);
CREATE INDEX IF NOT EXISTS idx_domain_event_deliveries_pending ON domain_event_deliveries (consumer, status, next_attempt_at);
ALTER TABLE domain_event_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE domain_event_deliveries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS domain_event_deliveries_tenant ON domain_event_deliveries;
CREATE POLICY domain_event_deliveries_tenant ON domain_event_deliveries
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON domain_event_deliveries TO nexus_app;

-- Cross-tenant consumer claim for the background worker (RLS hides deliveries
-- from a context-less worker). Returns only what the consumer needs; the
-- worker then runs the handler and marks the delivery inside the tenant tx.
CREATE OR REPLACE FUNCTION domain_event_claim(p_consumer text, p_limit int DEFAULT 5)
RETURNS TABLE (event_id uuid, org_id uuid, event_type text, event_version int,
               aggregate_type text, aggregate_id text, payload jsonb, attempts int)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH candidates AS (
    SELECT d.event_id FROM domain_event_deliveries d
    WHERE d.consumer = p_consumer AND d.attempts < 5
      AND ((d.status IN ('retry') AND d.next_attempt_at <= now())
        OR (d.status = 'processing' AND d.leased_until < now()))
    ORDER BY d.next_attempt_at
    FOR UPDATE OF d SKIP LOCKED
    LIMIT p_limit
  ), claimed AS (
    UPDATE domain_event_deliveries d
    SET status = 'processing', attempts = d.attempts + 1, leased_until = now() + interval '2 minutes'
    FROM candidates c WHERE d.event_id = c.event_id AND d.consumer = p_consumer
    RETURNING d.event_id, d.attempts
  )
  SELECT e.id, e.organization_id, e.event_type, e.event_version, e.aggregate_type, e.aggregate_id, e.payload, c.attempts
  FROM claimed c JOIN domain_events e ON e.id = c.event_id;
$$;
REVOKE ALL ON FUNCTION domain_event_claim(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION domain_event_claim(text, int) TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0054_domain_events') ON CONFLICT (id) DO NOTHING;
