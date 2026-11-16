-- Migration 0024: helper for resolving org from channel account (pre-tenant routing).

CREATE OR REPLACE FUNCTION channel_account_org(p_channel text, p_external_id text)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT organization_id FROM channel_accounts
  WHERE channel = p_channel AND external_id = p_external_id AND status = 'active'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION channel_account_org(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION channel_account_org(text, text) TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0024_channel_helpers') ON CONFLICT (id) DO NOTHING;
