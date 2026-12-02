-- Migration 0038: Refresh-token reuse detection / session-family revocation.
-- Pragmatic additive change: each session gets a family_id, and rotated-out
-- refresh token hashes are retained so replay of an old token can revoke the
-- entire family. Sessions remain without RLS (lookup is by unguessable hash).

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS family_id uuid;
UPDATE sessions SET family_id = id WHERE family_id IS NULL;
ALTER TABLE sessions ALTER COLUMN family_id SET DEFAULT gen_random_uuid();
ALTER TABLE sessions ALTER COLUMN family_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS sessions_family_id_idx ON sessions (family_id);

CREATE TABLE IF NOT EXISTS session_refresh_token_history (
  token_hash text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  family_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS session_refresh_token_history_family_idx
  ON session_refresh_token_history (family_id);
CREATE INDEX IF NOT EXISTS session_refresh_token_history_user_idx
  ON session_refresh_token_history (user_id);

-- No RLS, same trade-off as sessions: access is only by unguessable token hash.
GRANT SELECT, INSERT, UPDATE, DELETE ON session_refresh_token_history TO nexus_app;

INSERT INTO schema_migrations (id)
VALUES ('0038_session_refresh_reuse_detection')
ON CONFLICT (id) DO NOTHING;
