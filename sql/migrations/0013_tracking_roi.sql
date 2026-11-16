-- Migration 0013: extend tracking for ROI (spend events and value metadata support).

ALTER TABLE tracking_events DROP CONSTRAINT IF EXISTS tracking_events_event_type_check;
ALTER TABLE tracking_events ADD CONSTRAINT tracking_events_event_type_check
  CHECK (event_type IN ('impression', 'click', 'lead', 'message_sent', 'reply', 'qualified', 'handoff', 'converted', 'spend'));

INSERT INTO schema_migrations (id) VALUES ('0013_tracking_roi') ON CONFLICT (id) DO NOTHING;
