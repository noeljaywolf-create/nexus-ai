-- Migration 0016: support refunded tracking events for revenue reversals.

ALTER TABLE tracking_events DROP CONSTRAINT IF EXISTS tracking_events_event_type_check;
ALTER TABLE tracking_events ADD CONSTRAINT tracking_events_event_type_check
  CHECK (event_type IN ('impression', 'click', 'lead', 'message_sent', 'reply', 'qualified', 'handoff', 'converted', 'spend', 'refunded'));

INSERT INTO schema_migrations (id) VALUES ('0016_tracking_refunds') ON CONFLICT (id) DO NOTHING;
