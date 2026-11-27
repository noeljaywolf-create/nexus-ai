-- Identity-scoped, single-use new-address confirmation. The queued URL is encrypted.
CREATE TABLE email_change_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  new_email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_change_tokens_user_idx ON email_change_tokens (user_id);
CREATE TABLE email_change_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  change_token_id uuid NOT NULL UNIQUE REFERENCES email_change_tokens(id) ON DELETE CASCADE,
  encrypted_payload text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','retry','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  leased_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX email_change_jobs_due_idx ON email_change_jobs (status, next_attempt_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON email_change_tokens, email_change_jobs TO nexus_app;
INSERT INTO schema_migrations (id) VALUES ('0034_email_change') ON CONFLICT (id) DO NOTHING;
