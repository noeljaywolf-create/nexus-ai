CREATE TABLE whatsapp_controls (
 organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
 send_mode text NOT NULL CHECK (send_mode IN ('log','live')),
 receive_enabled boolean NOT NULL DEFAULT true,
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE whatsapp_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_controls FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_controls_tenant ON whatsapp_controls
 USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
 WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_controls TO nexus_app;
INSERT INTO schema_migrations (id) VALUES ('0031_whatsapp_controls') ON CONFLICT (id) DO NOTHING;
