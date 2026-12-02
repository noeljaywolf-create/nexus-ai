-- Pin pg_temp last for SECURITY DEFINER name resolution. The runtime role
-- may only execute this helper to revoke, never to arm platform live.
ALTER FUNCTION whatsapp_revoke_platform_live() SET search_path = public, pg_temp;
INSERT INTO schema_migrations (id) VALUES ('0044_whatsapp_platform_gate_helper_hardening') ON CONFLICT (id) DO NOTHING;
