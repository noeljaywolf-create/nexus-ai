-- Migration 0012: tenant-scoped inventory catalog for AI-aware sales/support.

CREATE TABLE inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  sku text,
  description text,
  category text,
  unit_price_cents integer CHECK (unit_price_cents IS NULL OR unit_price_cents >= 0),
  currency char(3) NOT NULL DEFAULT 'USD',
  stock_quantity integer NOT NULL DEFAULT 0,
  track_stock boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, sku)
);

CREATE INDEX inventory_items_org_status_idx ON inventory_items (organization_id, status, updated_at DESC);
CREATE INDEX inventory_items_org_name_idx ON inventory_items (organization_id, lower(name));

ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_items FORCE ROW LEVEL SECURITY;
CREATE POLICY inventory_items_tenant ON inventory_items
  USING (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory_items TO nexus_app;

INSERT INTO schema_migrations (id) VALUES ('0012_inventory') ON CONFLICT (id) DO NOTHING;
