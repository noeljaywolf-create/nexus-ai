-- Migration 0017: conversation productivity (tags, notes) and follow-up already handled separately.

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS notes text;

INSERT INTO schema_migrations (id) VALUES ('0017_conversation_productivity') ON CONFLICT (id) DO NOTHING;
