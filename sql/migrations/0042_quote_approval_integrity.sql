-- Migration 0042: Honest quote send states, approval governance hardening, and quote-approval integrity.
-- Additive/idempotent where possible. Forward-only.

-- 1) Quote status: replace dishonest 'sent' with honest 'send_recorded'.
--    'send_recorded' means the send was approved and recorded internally; no automatic external delivery occurred.
DO $$
DECLARE
  chk_name text;
BEGIN
  -- Migrate existing data first so new CHECK can be applied.
  UPDATE quotes SET status = 'send_recorded', updated_at = now() WHERE status = 'sent';

  SELECT c.conname INTO chk_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'quotes' AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%status%'
    AND pg_get_constraintdef(c.oid) LIKE '%draft%'
  LIMIT 1;

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE quotes DROP CONSTRAINT %I', chk_name);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_status_check') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_status_check
      CHECK (status IN ('draft','pending_approval','approved','send_recorded','accepted','rejected','expired','cancelled'));
  END IF;
END $$;

-- 2) Approval status: add 'executing' for CAS/idempotent execution guards.
DO $$
DECLARE
  chk_name text;
BEGIN
  SELECT c.conname INTO chk_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'approval_requests' AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%status%'
    AND pg_get_constraintdef(c.oid) LIKE '%pending%'
  LIMIT 1;

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE approval_requests DROP CONSTRAINT %I', chk_name);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_requests_status_check') THEN
    ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_status_check
      CHECK (status IN ('pending','approved','executing','executed','failed','rejected','expired','cancelled'));
  END IF;
END $$;

-- 3) One active pending approval per quote resource. Prevents duplicate pending
--    send approvals from stranding quote state or creating ambiguous decisions.
CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_one_pending_quote_uidx
  ON approval_requests (organization_id, resource_id)
  WHERE status = 'pending' AND resource_type = 'quote' AND resource_id IS NOT NULL;

-- 4) Helpful index for executor/status transition guards.
CREATE INDEX IF NOT EXISTS approval_requests_org_resource_status_idx
  ON approval_requests (organization_id, resource_type, resource_id, status, created_at DESC);

INSERT INTO schema_migrations (id) VALUES ('0042_quote_approval_integrity') ON CONFLICT (id) DO NOTHING;
