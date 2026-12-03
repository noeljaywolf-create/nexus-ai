-- Immutable approved Meta creation scope. No activation or budget update is permitted here.
CREATE TABLE meta_ad_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL UNIQUE REFERENCES ad_campaign_plans(id),
  approval_request_id uuid NOT NULL UNIQUE REFERENCES approval_requests(id),
  account_id text NOT NULL CHECK (account_id ~ '^[0-9]{1,30}$'),
  specification jsonb NOT NULL,
  specification_sha256 text NOT NULL CHECK (specification_sha256 ~ '^[0-9a-f]{64}$'),
  destination_phone text,
  status text NOT NULL DEFAULT 'awaiting_approval' CHECK (status IN ('awaiting_approval','creating','unknown','paused_verified')),
  in_flight_stage text CHECK (in_flight_stage IN ('campaign','adset','creative','ad')),
  campaign_id text CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  adset_id text CHECK (adset_id ~ '^[0-9]{1,30}$'),
  creative_id text CHECK (creative_id ~ '^[0-9]{1,30}$'),
  ad_id text CHECK (ad_id ~ '^[0-9]{1,30}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE meta_ad_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE meta_ad_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY meta_ad_publications_tenant ON meta_ad_publications
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON meta_ad_publications TO nexus_app;
INSERT INTO schema_migrations (id) VALUES ('0045_meta_ad_publications') ON CONFLICT (id) DO NOTHING;
