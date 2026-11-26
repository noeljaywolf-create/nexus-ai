-- Expand marketing integration providers for Search Console and BigQuery (advanced scaffold)
DO $$
DECLARE
  c_name text;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'marketing_integrations'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%provider%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE marketing_integrations DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

ALTER TABLE marketing_integrations
  ADD CONSTRAINT marketing_integrations_provider_check
  CHECK (provider IN ('ga4','google_ads','meta_ads','search_console','bigquery'));

INSERT INTO schema_migrations (id) VALUES ('0033_marketing_provider_expansion') ON CONFLICT (id) DO NOTHING;
