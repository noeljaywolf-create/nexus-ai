-- Per-workspace AI usage metering: every LLM call (inbound reply, assist,
-- content generation, provider test) records provider/model/token usage so
-- tenants can be budgeted and abuse detected. Token counts are provider-
-- reported where available; latency is wall-clock around the provider call.
CREATE TABLE IF NOT EXISTS ai_usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid,
  capability text NOT NULL,
  provider text NOT NULL,
  model text,
  prompt_tokens int,
  completion_tokens int,
  total_tokens int,
  latency_ms int,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_events_org_created
  ON ai_usage_events (organization_id, created_at DESC);

ALTER TABLE ai_usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_usage_events_tenant ON ai_usage_events;
CREATE POLICY ai_usage_events_tenant ON ai_usage_events
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON ai_usage_events TO nexus_app;
