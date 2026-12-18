-- Shared (cross-instance) fixed-window rate limiting for paid AI operations.
-- System table with no tenant data: bucket keys are opaque strings such as
-- "org:<uuid>|/api/v1/ai/test". Classified pre-tenant in src/config/startup.ts.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  request_count int NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_window
  ON rate_limit_buckets (window_start);

GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_buckets TO nexus_app;
