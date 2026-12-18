-- Atomic AI budget reservations (concurrency-safe enforcement) and per-tenant
-- media usage metering. Reservations serialize per organization via a row lock
-- on organizations during the reserve transaction (see ai-budget.ts), so two
-- concurrent requests can never both pass against the same remaining budget.
CREATE TABLE IF NOT EXISTS ai_budget_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid,
  capability text NOT NULL,
  provider text NOT NULL,
  model text,
  reserved_tokens int NOT NULL CHECK (reserved_tokens > 0),
  actual_tokens int CHECK (actual_tokens IS NULL OR actual_tokens >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','settled','released','expired')),
  idempotency_key text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_budget_reservations_idem
  ON ai_budget_reservations (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_budget_reservations_org_status
  ON ai_budget_reservations (organization_id, status, expires_at);
ALTER TABLE ai_budget_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_budget_reservations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_budget_reservations_tenant ON ai_budget_reservations;
CREATE POLICY ai_budget_reservations_tenant ON ai_budget_reservations
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_budget_reservations TO nexus_app;

-- Media consumption metering, attributed per tenant. dedupe_key carries the
-- provider media id (inbound) so duplicate webhook deliveries cannot double
-- count; generated media has no provider id and records units=1 without a key.
CREATE TABLE IF NOT EXISTS media_usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid,
  kind text NOT NULL,
  bytes bigint CHECK (bytes IS NULL OR bytes >= 0),
  units int NOT NULL DEFAULT 1 CHECK (units > 0),
  source text NOT NULL,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_usage_dedupe
  ON media_usage_events (organization_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_usage_org_created
  ON media_usage_events (organization_id, created_at DESC);
ALTER TABLE media_usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_usage_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS media_usage_tenant ON media_usage_events;
CREATE POLICY media_usage_tenant ON media_usage_events
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON media_usage_events TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0051_ai_budget_reservations_media_usage') ON CONFLICT (id) DO NOTHING;
