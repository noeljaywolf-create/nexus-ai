-- Staff replies record the use of an assist draft in the queue transaction.
GRANT UPDATE (payload) ON conversation_assist_snapshots TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0041_assist_reply_snapshot_grant') ON CONFLICT (id) DO NOTHING;
