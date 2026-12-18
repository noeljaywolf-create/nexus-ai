-- Delivery backfill for a consumer runs at worker startup with no tenant
-- context, so (like the claim) it needs one controlled SECURITY DEFINER
-- function. Bounded to a recent window to avoid materialising full history.
CREATE OR REPLACE FUNCTION domain_event_backfill(p_consumer text, p_days int DEFAULT 7)
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH ins AS (
    INSERT INTO domain_event_deliveries (event_id, consumer, organization_id, status)
    SELECT e.id, p_consumer, e.organization_id, 'retry'
    FROM domain_events e
    WHERE e.occurred_at >= now() - make_interval(days => GREATEST(p_days, 0))
    ON CONFLICT (event_id, consumer) DO NOTHING
    RETURNING 1
  ) SELECT count(*)::int FROM ins;
$$;
REVOKE ALL ON FUNCTION domain_event_backfill(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION domain_event_backfill(text, int) TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0055_domain_event_backfill') ON CONFLICT (id) DO NOTHING;
