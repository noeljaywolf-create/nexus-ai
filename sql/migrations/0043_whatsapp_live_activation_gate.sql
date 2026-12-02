-- Existing live settings are intentionally inactive until an owner/admin
-- explicitly reactivates them. A new workspace always starts in log mode.
ALTER TABLE whatsapp_controls
  ADD COLUMN IF NOT EXISTS live_enabled_at timestamptz;

-- Only operators with the migration/owner role may re-arm platform live.
-- Runtime may revoke the gate at startup in log mode but cannot re-arm it.
CREATE TABLE whatsapp_platform_live_gate (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  armed_at timestamptz
);
INSERT INTO whatsapp_platform_live_gate (id, armed_at) VALUES (true, NULL);
GRANT SELECT, UPDATE (armed_at) ON whatsapp_platform_live_gate TO nexus_app;
CREATE OR REPLACE FUNCTION whatsapp_revoke_platform_live() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE whatsapp_platform_live_gate SET armed_at = NULL WHERE id = true;
$$;
REVOKE ALL ON FUNCTION whatsapp_revoke_platform_live() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION whatsapp_revoke_platform_live() TO nexus_app;
REVOKE UPDATE (armed_at) ON whatsapp_platform_live_gate FROM nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0043_whatsapp_live_activation_gate') ON CONFLICT (id) DO NOTHING;
