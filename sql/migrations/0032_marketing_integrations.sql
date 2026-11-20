CREATE TABLE marketing_integrations (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('ga4','google_ads','meta_ads')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  secrets_encrypted text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  verified_at timestamptz,
  last_checked_at timestamptz,
  verification jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, provider)
);
ALTER TABLE marketing_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketing_integrations FORCE ROW LEVEL SECURITY;
CREATE POLICY marketing_integrations_tenant ON marketing_integrations
 USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
 WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON marketing_integrations TO nexus_app;
INSERT INTO schema_migrations (id) VALUES ('0032_marketing_integrations') ON CONFLICT (id) DO NOTHING;
