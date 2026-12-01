-- Pre-tenant, single-use Google login handoff. Never store credentials in redirect URLs.
CREATE TABLE google_login_handoffs (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transport text NOT NULL CHECK (transport IN ('browser', 'api')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX google_login_handoffs_expires_idx ON google_login_handoffs (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON google_login_handoffs TO nexus_app;
INSERT INTO schema_migrations (id) VALUES ('0035_google_login_handoffs') ON CONFLICT (id) DO NOTHING;
