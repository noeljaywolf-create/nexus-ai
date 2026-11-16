-- Migration 0023: ads planning/management scaffolding (Meta Ads), controlled & approval-gated.

CREATE TABLE ad_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'meta' CHECK (provider IN ('meta','google','tiktok','other')),
  external_id text NOT NULL,
  name text,
  status text NOT NULL DEFAULT 'active',
  currency text,
  spend_cap_cents bigint,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, provider, external_id)
);

CREATE TABLE ad_campaign_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ad_account_id uuid REFERENCES ad_accounts(id) ON DELETE SET NULL,
  provider text NOT NULL DEFAULT 'meta',
  name text NOT NULL,
  objective text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','active','paused','failed','cancelled')),
  daily_budget_cents bigint,
  lifetime_budget_cents bigint,
  targeting jsonb NOT NULL DEFAULT '{}'::jsonb,
  creatives jsonb NOT NULL DEFAULT '[]'::jsonb,
  schedule jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_request_id uuid REFERENCES approval_requests(id) ON DELETE SET NULL,
  external_campaign_id text,
  last_synced_at timestamptz,
  insights jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ad_campaign_plans_org_status_idx ON ad_campaign_plans (organization_id, status, created_at DESC);

ALTER TABLE ad_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY ad_accounts_tenant ON ad_accounts
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE ad_campaign_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE ad_campaign_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY ad_campaign_plans_tenant ON ad_campaign_plans
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON ad_accounts, ad_campaign_plans TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0023_ads') ON CONFLICT (id) DO NOTHING;
