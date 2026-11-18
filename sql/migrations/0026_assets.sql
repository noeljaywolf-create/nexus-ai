-- 0026_assets: reusable media/content assets (uploaded or linked) for campaigns, content, and ads
CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text,
  kind text NOT NULL DEFAULT 'file', -- image, video, audio, file
  source text NOT NULL DEFAULT 'upload', -- upload, url, generated, external
  url text NOT NULL,
  mime_type text,
  size_bytes bigint,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assets_org_created ON assets (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_org_kind ON assets (organization_id, kind);

ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS assets_tenant ON assets;
CREATE POLICY assets_tenant ON assets
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON assets TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0026_assets') ON CONFLICT (id) DO NOTHING;
