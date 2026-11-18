-- Per-capability AI provider configuration so different models/providers
-- (e.g. Ollama for chat, OpenAI for copy/images, Runway for video) can run
-- simultaneously. Falls back to legacy ai_configs when a capability has no row.
CREATE TABLE IF NOT EXISTS ai_capability_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  capability text NOT NULL, -- chat | content_text | image | video
  provider text NOT NULL DEFAULT 'fallback',
  model text,
  api_key_encrypted text,
  base_url text,
  enabled boolean NOT NULL DEFAULT true,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, capability)
);

CREATE INDEX IF NOT EXISTS idx_ai_capability_configs_org
  ON ai_capability_configs (organization_id);

ALTER TABLE ai_capability_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_capability_configs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_capability_configs_tenant ON ai_capability_configs;
CREATE POLICY ai_capability_configs_tenant ON ai_capability_configs
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON ai_capability_configs TO nexus_app;
