-- Migration 0039: Reconcile tenant RLS coverage and harden pre-tenant handoff table.
-- Additive/idempotent: safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. api_keys had organization_id but no RLS in 0005; enforce tenant isolation.
-- ---------------------------------------------------------------------------
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS api_keys_tenant ON api_keys;
CREATE POLICY api_keys_tenant ON api_keys
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
REVOKE ALL ON api_keys FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON api_keys TO nexus_app;

-- ---------------------------------------------------------------------------
-- 2. Reconcile RLS/FORCE RLS/policies for tenant tables that were enabled via
--    dynamic SQL in 0005. Explicit statements keep schema-driven startup checks
--    and operator audits simple; they are idempotent.
-- ---------------------------------------------------------------------------
ALTER TABLE whatsapp_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS whatsapp_accounts_tenant ON whatsapp_accounts;
CREATE POLICY whatsapp_accounts_tenant ON whatsapp_accounts
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS contacts_tenant ON contacts;
CREATE POLICY contacts_tenant ON contacts
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS campaigns_tenant ON campaigns;
CREATE POLICY campaigns_tenant ON campaigns
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE campaign_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_leads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS campaign_leads_tenant ON campaign_leads;
CREATE POLICY campaign_leads_tenant ON campaign_leads
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS conversations_tenant ON conversations;
CREATE POLICY conversations_tenant ON conversations
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS messages_tenant ON messages;
CREATE POLICY messages_tenant ON messages
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE tracking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tracking_events_tenant ON tracking_events;
CREATE POLICY tracking_events_tenant ON tracking_events
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- 3. Harden google_login_handoffs (pre-tenant, no org_id). Keep it functional
--    for OAuth login handoff but restrict grants and document retention.
--    No RLS: access is by unguessable token hash; table is classified as
--    pre-tenant in startup checks.
-- ---------------------------------------------------------------------------
REVOKE ALL ON google_login_handoffs FROM PUBLIC;
REVOKE ALL ON google_login_handoffs FROM nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON google_login_handoffs TO nexus_app;
CREATE INDEX IF NOT EXISTS google_login_handoffs_consumed_expires_idx
  ON google_login_handoffs (consumed_at, expires_at);
COMMENT ON TABLE google_login_handoffs IS
  'Pre-tenant single-use Google OAuth login handoff. Contains no credentials; rows should be cleaned up after expiry/consumption by an operational retention job.';

INSERT INTO schema_migrations (id) VALUES ('0039_security_rls_reconcile') ON CONFLICT (id) DO NOTHING;
