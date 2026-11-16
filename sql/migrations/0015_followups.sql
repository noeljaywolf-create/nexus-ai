-- Migration 0015: scheduled follow-up automation settings and state.

ALTER TABLE ai_configs
  ADD COLUMN followup_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN followup_delay_minutes integer NOT NULL DEFAULT 1440 CHECK (followup_delay_minutes >= 5),
  ADD COLUMN followup_max_attempts integer NOT NULL DEFAULT 2 CHECK (followup_max_attempts >= 1 AND followup_max_attempts <= 10),
  ADD COLUMN followup_template_name text,
  ADD COLUMN followup_template_language text NOT NULL DEFAULT 'en_US',
  ADD COLUMN followup_text text;

ALTER TABLE conversations
  ADD COLUMN followup_count integer NOT NULL DEFAULT 0,
  ADD COLUMN last_followup_at timestamptz,
  ADD COLUMN next_followup_at timestamptz;

CREATE INDEX IF NOT EXISTS conversations_followup_due_idx
  ON conversations (organization_id, next_followup_at)
  WHERE next_followup_at IS NOT NULL;

CREATE OR REPLACE FUNCTION followup_due_organizations()
RETURNS TABLE (organization_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE
SET search_path = public, pg_temp
AS $$
  SELECT organization_id
  FROM ai_configs
  WHERE followup_enabled = true
    AND (followup_template_name IS NOT NULL OR followup_text IS NOT NULL)
  ORDER BY organization_id
$$;
REVOKE ALL ON FUNCTION followup_due_organizations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION followup_due_organizations() TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0015_followups') ON CONFLICT (id) DO NOTHING;
