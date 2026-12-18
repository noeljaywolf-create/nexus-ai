-- API-key authentication happens BEFORE tenant context exists (the key is how
-- the tenant is resolved), but 0039 enabled FORCE RLS on api_keys, so a
-- context-less lookup sees zero rows and every API key/MCP request fails with
-- 401. Keep RLS on the table and expose one controlled SECURITY DEFINER
-- lookup by the unguessable 256-bit hash (same trust model as session tokens),
-- plus a best-effort usage timestamp helper.
CREATE OR REPLACE FUNCTION api_key_lookup(p_key_hash text)
RETURNS TABLE (id uuid, organization_id uuid, name text, scopes text[])
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT k.id, k.organization_id, k.name, COALESCE(k.scopes, ARRAY[]::text[])
  FROM api_keys k
  WHERE k.key_hash = p_key_hash AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now());
$$;
REVOKE ALL ON FUNCTION api_key_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_key_lookup(text) TO nexus_app;

CREATE OR REPLACE FUNCTION api_key_touch(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE api_keys SET last_used_at = now() WHERE id = p_id;
$$;
REVOKE ALL ON FUNCTION api_key_touch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_key_touch(uuid) TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0058_api_key_lookup') ON CONFLICT (id) DO NOTHING;
