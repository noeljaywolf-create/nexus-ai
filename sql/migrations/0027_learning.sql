-- 0027_learning: governed feedback capture and knowledge/playbook/example learning

CREATE TABLE learning_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL, -- assist_rating, reply_correction, assist_used, outcome, note
  signal text,        -- helpful, not_helpful, used, edited, sent, resolved, handoff, converted, lost, no_response
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  assist_snapshot_id uuid REFERENCES conversation_assist_snapshots(id) ON DELETE SET NULL,
  original_text text,
  final_text text,
  outcome text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'captured', -- captured, reviewed, proposed, dismissed
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX learning_feedback_org_created_idx ON learning_feedback (organization_id, created_at DESC);
CREATE INDEX learning_feedback_conv_idx ON learning_feedback (conversation_id, created_at DESC);

CREATE TABLE knowledge_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  item_type text NOT NULL, -- knowledge, playbook, example, policy_note
  title text NOT NULL,
  content text NOT NULL,
  status text NOT NULL DEFAULT 'proposed', -- proposed, approved, active, rejected, archived
  source text NOT NULL DEFAULT 'manual', -- manual, feedback, assist, outcome, import
  source_feedback_id uuid REFERENCES learning_feedback(id) ON DELETE SET NULL,
  approval_request_id uuid REFERENCES approval_requests(id) ON DELETE SET NULL,
  proposed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  applied_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  applied_at timestamptz,
  rejected_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX knowledge_items_org_status_idx ON knowledge_items (organization_id, status, updated_at DESC);
CREATE INDEX knowledge_items_org_active_idx ON knowledge_items (organization_id, item_type) WHERE status = 'active';

ALTER TABLE learning_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY learning_feedback_tenant ON learning_feedback
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE knowledge_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_items FORCE ROW LEVEL SECURITY;
CREATE POLICY knowledge_items_tenant ON knowledge_items
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON learning_feedback TO nexus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_items TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0027_learning') ON CONFLICT (id) DO NOTHING;
