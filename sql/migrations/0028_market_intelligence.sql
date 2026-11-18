-- 0028_market_intelligence: governed, compliant market/competitor intelligence intake
-- Stores user-provided/manual observations and permitted-source notes (no scraping).

CREATE TABLE market_intel_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'note', -- review, competitor, price, promo, trend, note
  subject text,
  title text,
  content text NOT NULL,
  source_type text NOT NULL DEFAULT 'manual', -- manual, url, import, document
  source_url text,
  sentiment text,
  tags text[] NOT NULL DEFAULT '{}'::text[],
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  captured_at timestamptz,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX market_intel_items_org_created_idx ON market_intel_items (organization_id, created_at DESC);
CREATE INDEX market_intel_items_org_kind_idx ON market_intel_items (organization_id, kind);

ALTER TABLE market_intel_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE market_intel_items FORCE ROW LEVEL SECURITY;
CREATE POLICY market_intel_items_tenant ON market_intel_items
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON market_intel_items TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0028_market_intelligence') ON CONFLICT (id) DO NOTHING;
