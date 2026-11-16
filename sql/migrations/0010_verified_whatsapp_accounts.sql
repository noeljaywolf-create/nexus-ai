ALTER TABLE whatsapp_accounts ADD COLUMN verified_at timestamptz;
ALTER TABLE whatsapp_accounts ADD COLUMN verified_app_id text;

CREATE FUNCTION whatsapp_org_for_verified_phone(p_phone_number_id text, p_app_id text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = public, pg_temp
AS $$
  SELECT organization_id FROM whatsapp_accounts
  WHERE phone_number_id = p_phone_number_id AND status = 'active'
    AND verified_at IS NOT NULL AND verified_app_id = p_app_id LIMIT 1
$$;
REVOKE ALL ON FUNCTION whatsapp_org_for_verified_phone(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION whatsapp_org_for_verified_phone(text, text) TO nexus_app;
ALTER FUNCTION auth_list_memberships(uuid) SET search_path = public, pg_temp;

INSERT INTO schema_migrations (id) VALUES ('0010_verified_whatsapp_accounts')
ON CONFLICT (id) DO NOTHING;
