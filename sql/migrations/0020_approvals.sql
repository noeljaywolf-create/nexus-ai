-- Migration 0020: approval/policy engine for AI/operator actions.
-- Enforces "ask for approval only for important decisions" with auditability.

CREATE TABLE automation_policies (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  -- JSON map of action_type -> { mode: 'auto'|'approval'|'blocked', spendCapCents?, note? }
  action_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Global thresholds (used by evaluators when applicable)
  approval_spend_threshold_cents bigint NOT NULL DEFAULT 0 CHECK (approval_spend_threshold_cents >= 0),
  auto_publish_content boolean NOT NULL DEFAULT false,
  auto_send_broadcasts boolean NOT NULL DEFAULT false,
  auto_manage_ads boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  action_type text NOT NULL,
  risk_level text NOT NULL CHECK (risk_level IN ('low','medium','high','critical')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','executed','failed','expired','cancelled')),
  title text NOT NULL,
  reason text,
  resource_type text,
  resource_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result jsonb,
  requested_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_by_source text NOT NULL DEFAULT 'user' CHECK (requested_by_source IN ('user','ai','system')),
  decided_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decision_reason text,
  decided_at timestamptz,
  executed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX approval_requests_org_status_idx ON approval_requests (organization_id, status, created_at DESC, id DESC);
CREATE INDEX approval_requests_org_action_idx ON approval_requests (organization_id, action_type, created_at DESC);

ALTER TABLE automation_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY automation_policies_tenant ON automation_policies
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_requests_tenant ON approval_requests
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON automation_policies TO nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON approval_requests TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0020_approvals') ON CONFLICT (id) DO NOTHING;
