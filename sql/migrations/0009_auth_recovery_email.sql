-- Pre-tenant identity queue, intentionally no RLS, like sessions/reset tokens.
-- Reset links are encrypted, never plaintext database fields or worker logs.
CREATE TABLE auth_email_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reset_token_id uuid NOT NULL UNIQUE REFERENCES password_reset_tokens(id) ON DELETE CASCADE,
  encrypted_payload text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'retry', 'sent', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX auth_email_jobs_due_idx ON auth_email_jobs (status, next_attempt_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_email_jobs TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0009_auth_recovery_email')
ON CONFLICT (id) DO NOTHING;
