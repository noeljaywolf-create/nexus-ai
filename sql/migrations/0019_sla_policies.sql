-- Migration 0019: configurable SLA policy thresholds for attention/operations.

ALTER TABLE ai_configs
  ADD COLUMN sla_reply_due_minutes integer NOT NULL DEFAULT 30 CHECK (sla_reply_due_minutes >= 1),
  ADD COLUMN sla_reply_overdue_minutes integer NOT NULL DEFAULT 120 CHECK (sla_reply_overdue_minutes >= 1),
  ADD COLUMN sla_handoff_overdue_minutes integer NOT NULL DEFAULT 60 CHECK (sla_handoff_overdue_minutes >= 1);

INSERT INTO schema_migrations (id) VALUES ('0019_sla_policies') ON CONFLICT (id) DO NOTHING;
