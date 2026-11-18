-- 0029_whatsapp_templates: managed/saved WhatsApp message templates (names/languages/components metadata)
CREATE TABLE IF NOT EXISTS whatsapp_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  language_code text NOT NULL DEFAULT 'en_US',
  category text,
  status text NOT NULL DEFAULT 'unknown', -- unknown, approved, pending, rejected (as known/provided)
  body_preview text,
  components jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name, language_code)
);

CREATE INDEX IF NOT EXISTS whatsapp_templates_org_updated_idx ON whatsapp_templates (organization_id, updated_at DESC);

ALTER TABLE whatsapp_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_templates_tenant ON whatsapp_templates;
CREATE POLICY whatsapp_templates_tenant ON whatsapp_templates
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_templates TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0029_whatsapp_templates') ON CONFLICT (id) DO NOTHING;
