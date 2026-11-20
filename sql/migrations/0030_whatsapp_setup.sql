CREATE TABLE whatsapp_setup (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  app_id text NOT NULL,
  app_secret_encrypted text NOT NULL,
  verify_token_encrypted text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE whatsapp_setup ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_setup FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_setup_tenant ON whatsapp_setup
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_setup TO nexus_app;
INSERT INTO schema_migrations (id) VALUES ('0030_whatsapp_setup') ON CONFLICT (id) DO NOTHING;
