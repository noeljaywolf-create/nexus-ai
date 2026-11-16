-- Migration 0018: persist agent assist snapshots/history.

CREATE TABLE conversation_assist_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  provider text,
  fallback boolean NOT NULL DEFAULT false,
  intent text,
  confidence text,
  summary text NOT NULL,
  next_best_action text NOT NULL,
  suggested_replies jsonb NOT NULL DEFAULT '[]'::jsonb,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX conversation_assist_snapshots_conv_idx ON conversation_assist_snapshots (conversation_id, created_at DESC, id DESC);

ALTER TABLE conversation_assist_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_assist_snapshots FORCE ROW LEVEL SECURITY;
CREATE POLICY conversation_assist_snapshots_tenant ON conversation_assist_snapshots
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT ON conversation_assist_snapshots TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0018_assist_history') ON CONFLICT (id) DO NOTHING;
