-- Approval integrity: bind each request to an immutable payload hash and the
-- automation-policy version in force at request time. The executor refuses to
-- run if the payload or the policy changed after approval (stale approval).
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS payload_sha256 text;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS policy_version timestamptz;

INSERT INTO schema_migrations (id) VALUES ('0057_approval_integrity') ON CONFLICT (id) DO NOTHING;
