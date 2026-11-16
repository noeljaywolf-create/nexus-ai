-- Migration 0022: content planner/scheduler (approval-gated publishing).

CREATE TABLE content_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title text,
  channel text NOT NULL, -- facebook, instagram, whatsapp, etc
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','scheduled','published','failed','cancelled')),
  body text,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  target jsonb NOT NULL DEFAULT '{}'::jsonb, -- page/account/audience hints
  scheduled_at timestamptz,
  published_at timestamptz,
  approval_request_id uuid REFERENCES approval_requests(id) ON DELETE SET NULL,
  external_post_id text,
  result jsonb,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ai_generated boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX content_items_org_status_idx ON content_items (organization_id, status, scheduled_at DESC NULLS LAST, created_at DESC);

ALTER TABLE content_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_items FORCE ROW LEVEL SECURITY;
CREATE POLICY content_items_tenant ON content_items
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON content_items TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0022_content') ON CONFLICT (id) DO NOTHING;
