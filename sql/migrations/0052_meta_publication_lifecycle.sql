-- Meta publication lifecycle hardening:
--  * explicit terminal states (rejected/failed/cancelled) distinct from the
--    ambiguous 'unknown' (provider may have accepted; must reconcile first)
--  * one ACTIVE publication per plan (partial unique), so a rejected/failed
--    attempt no longer bricks the plan forever via UNIQUE(plan_id)
--  * retry bookkeeping (attempt_count, last_error, next_attempt_at)
ALTER TABLE meta_ad_publications DROP CONSTRAINT IF EXISTS meta_ad_publications_status_check;
ALTER TABLE meta_ad_publications ADD CONSTRAINT meta_ad_publications_status_check
  CHECK (status IN ('awaiting_approval','queued','creating','unknown','paused_verified','rejected','failed','cancelled'));
ALTER TABLE meta_ad_publications DROP CONSTRAINT IF EXISTS meta_ad_publications_plan_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_meta_publications_one_active_per_plan
  ON meta_ad_publications (plan_id)
  WHERE status IN ('awaiting_approval','queued','creating','unknown');
ALTER TABLE meta_ad_publications ADD COLUMN IF NOT EXISTS attempt_count int NOT NULL DEFAULT 0;
ALTER TABLE meta_ad_publications ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE meta_ad_publications ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;

INSERT INTO schema_migrations (id) VALUES ('0052_meta_publication_lifecycle') ON CONFLICT (id) DO NOTHING;
