-- Edge fix: a consumer crash after its 5th attempt leaves the delivery in
-- 'processing' with attempts = max. The claim filter (attempts < 5) can never
-- pick it up again, so it would stay stuck forever. Sweep such lease-expired
-- rows to 'dead' (durable failure, visible in operations/health) before
-- claiming, and keep the rest of the claim contract identical.
CREATE OR REPLACE FUNCTION domain_event_claim(p_consumer text, p_limit int DEFAULT 5)
RETURNS TABLE (event_id uuid, org_id uuid, event_type text, event_version int,
               aggregate_type text, aggregate_id text, payload jsonb, attempts int)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH swept AS (
    UPDATE domain_event_deliveries d
    SET status = 'dead', leased_until = NULL,
        last_error = COALESCE(d.last_error, 'Lease expired after the final attempt')
    WHERE d.consumer = p_consumer AND d.status = 'processing' AND d.leased_until < now() AND d.attempts >= 5
    RETURNING d.event_id
  ), candidates AS (
    -- Data-modifying CTEs always run to completion, so `swept` executes even
    -- though candidates does not read it.
    SELECT d.event_id FROM domain_event_deliveries d
    WHERE d.consumer = p_consumer AND d.attempts < 5
      AND ((d.status = 'retry' AND d.next_attempt_at <= now())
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

INSERT INTO schema_migrations (id) VALUES ('0056_domain_event_dead_sweep') ON CONFLICT (id) DO NOTHING;
