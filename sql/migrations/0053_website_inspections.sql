-- Website inspection engine: persisted crawl runs + per-URL results.
-- Crawls are tenant-owned, bounded, cancellable and keep history. They never
-- modify website content.
CREATE TABLE IF NOT EXISTS website_inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  start_url text NOT NULL,
  origin text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','cancelled','failed')),
  pages_crawled int NOT NULL DEFAULT 0,
  links_checked int NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_website_inspections_org_created
  ON website_inspections (organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS website_inspection_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  inspection_id uuid NOT NULL REFERENCES website_inspections(id) ON DELETE CASCADE,
  url text NOT NULL,
  -- confirmed_broken | redirected | temporarily_unavailable | access_restricted | inconclusive | ok
  classification text NOT NULL,
  status_code int,
  redirect_chain jsonb NOT NULL DEFAULT '[]'::jsonb,
  title text,
  meta_description text,
  canonical text,
  has_analytics boolean,
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  checked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inspection_id, url)
);
CREATE INDEX IF NOT EXISTS idx_website_inspection_pages_inspection
  ON website_inspection_pages (inspection_id, classification);

ALTER TABLE website_inspections ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_inspections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS website_inspections_tenant ON website_inspections;
CREATE POLICY website_inspections_tenant ON website_inspections
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON website_inspections TO nexus_app;

ALTER TABLE website_inspection_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_inspection_pages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS website_inspection_pages_tenant ON website_inspection_pages;
CREATE POLICY website_inspection_pages_tenant ON website_inspection_pages
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON website_inspection_pages TO nexus_app;

-- Cross-tenant worker claim. The tables are FORCE RLS, so a worker with no
-- tenant context can never see queued rows; this SECURITY DEFINER function is
-- the single controlled exception (same pattern as followup_due_organizations).
-- It also self-heals inspections abandoned by a worker crash.
CREATE OR REPLACE FUNCTION website_inspection_claim() RETURNS TABLE (inspection_id uuid, org_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH healed AS (
    UPDATE website_inspections SET status = 'failed', error = 'Inspection interrupted by a worker restart', finished_at = now(), updated_at = now()
    WHERE status = 'running' AND started_at < now() - interval '20 minutes'
    RETURNING id
  ), claimed AS (
    UPDATE website_inspections SET status = 'running', started_at = now(), updated_at = now()
    WHERE id = (SELECT id FROM website_inspections WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id, organization_id
  )
  SELECT id, organization_id FROM claimed;
$$;
REVOKE ALL ON FUNCTION website_inspection_claim() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION website_inspection_claim() TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0053_website_inspections') ON CONFLICT (id) DO NOTHING;
