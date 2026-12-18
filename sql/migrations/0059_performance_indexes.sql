-- Indexes justified by measured scan statistics (pg_stat_user_tables):
--  * customers: 5,717 seq scans / 0 index scans. The list query filters by the
--    RLS tenant and sorts by created_at DESC, but only (organization_id) was
--    indexed, so every page sorted all tenant rows.
--  * domain_events: 1,581 seq scans / 502k rows read. The consumer backfill
--    filters by occurred_at only; the existing index leads with organization_id.
CREATE INDEX IF NOT EXISTS customers_org_created_idx
  ON customers (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_domain_events_occurred
  ON domain_events (occurred_at DESC);

INSERT INTO schema_migrations (id) VALUES ('0059_performance_indexes') ON CONFLICT (id) DO NOTHING;
