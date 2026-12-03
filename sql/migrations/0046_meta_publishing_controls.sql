CREATE TABLE meta_publishing_controls (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  paused_creation_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE meta_publishing_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE meta_publishing_controls FORCE ROW LEVEL SECURITY;
CREATE POLICY meta_publishing_controls_tenant ON meta_publishing_controls
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON meta_publishing_controls TO nexus_app;
INSERT INTO schema_migrations(id) VALUES ('0046_meta_publishing_controls') ON CONFLICT(id) DO NOTHING;
