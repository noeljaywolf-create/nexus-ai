-- Migration 0040: Harden Stage 4 sales tables (0036) with additive integrity guards.
-- Uses NOT VALID where existing data might violate new invariants; validate
-- constraints in a follow-up once data is verified clean.
-- Additive/idempotent: safe to re-run.

-- Supporting unique indexes for same-org composite FKs. PK (id) already implies
-- uniqueness, but (organization_id, id) is required by composite references.
CREATE UNIQUE INDEX IF NOT EXISTS contacts_org_id_uidx ON contacts (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS campaigns_org_id_uidx ON campaigns (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS conversations_org_id_uidx ON conversations (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_items_org_id_uidx ON inventory_items (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_org_id_uidx ON approval_requests (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS opportunities_org_id_uidx ON opportunities (organization_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS quotes_org_id_uidx ON quotes (organization_id, id);

-- Currency format guard (ISO-like 3 uppercase letters).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_currency_format_chk') THEN
    ALTER TABLE opportunities ADD CONSTRAINT opportunities_currency_format_chk
      CHECK (currency ~ '^[A-Z]{3}$') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_currency_format_chk') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_currency_format_chk
      CHECK (currency ~ '^[A-Z]{3}$') NOT VALID;
  END IF;
END $$;

-- Quote totals invariant.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_total_consistency_chk') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_total_consistency_chk
      CHECK (total_cents = subtotal_cents + tax_cents) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quote_items_line_total_chk') THEN
    ALTER TABLE quote_items ADD CONSTRAINT quote_items_line_total_chk
      CHECK (line_total_cents = quantity * unit_price_cents) NOT VALID;
  END IF;
END $$;

-- Opportunity stage/status consistency.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_stage_status_chk') THEN
    ALTER TABLE opportunities ADD CONSTRAINT opportunities_stage_status_chk
      CHECK (
        (stage IN ('new','qualified','proposal','negotiation') AND status = 'open') OR
        (stage = 'won' AND status = 'won') OR
        (stage = 'lost' AND status = 'lost') OR
        (stage = 'closed' AND status IN ('closed','won','lost'))
      ) NOT VALID;
  END IF;
END $$;

-- Same-org composite FKs. NOT VALID avoids failing on legacy inconsistent rows;
-- new/updated rows are enforced. users have no organization_id, so owner/creator
-- user refs remain plain FKs (membership is enforced at application layer).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_org_contact_fk') THEN
    ALTER TABLE opportunities ADD CONSTRAINT opportunities_org_contact_fk
      FOREIGN KEY (organization_id, contact_id) REFERENCES contacts(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_org_campaign_fk') THEN
    ALTER TABLE opportunities ADD CONSTRAINT opportunities_org_campaign_fk
      FOREIGN KEY (organization_id, campaign_id) REFERENCES campaigns(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opportunities_org_conversation_fk') THEN
    ALTER TABLE opportunities ADD CONSTRAINT opportunities_org_conversation_fk
      FOREIGN KEY (organization_id, conversation_id) REFERENCES conversations(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_org_opportunity_fk') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_org_opportunity_fk
      FOREIGN KEY (organization_id, opportunity_id) REFERENCES opportunities(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_org_contact_fk') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_org_contact_fk
      FOREIGN KEY (organization_id, contact_id) REFERENCES contacts(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_org_conversation_fk') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_org_conversation_fk
      FOREIGN KEY (organization_id, conversation_id) REFERENCES conversations(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_org_approval_request_fk') THEN
    ALTER TABLE quotes ADD CONSTRAINT quotes_org_approval_request_fk
      FOREIGN KEY (organization_id, approval_request_id) REFERENCES approval_requests(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quote_items_org_quote_fk') THEN
    ALTER TABLE quote_items ADD CONSTRAINT quote_items_org_quote_fk
      FOREIGN KEY (organization_id, quote_id) REFERENCES quotes(organization_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quote_items_org_inventory_item_fk') THEN
    ALTER TABLE quote_items ADD CONSTRAINT quote_items_org_inventory_item_fk
      FOREIGN KEY (organization_id, inventory_item_id) REFERENCES inventory_items(organization_id, id) ON DELETE SET NULL NOT VALID;
  END IF;
END $$;

-- Helpful lookup indexes for common sales queries.
CREATE INDEX IF NOT EXISTS opportunities_org_conversation_idx ON opportunities (organization_id, conversation_id);
CREATE INDEX IF NOT EXISTS quotes_org_conversation_idx ON quotes (organization_id, conversation_id);
CREATE INDEX IF NOT EXISTS quotes_org_approval_request_idx ON quotes (organization_id, approval_request_id);
CREATE INDEX IF NOT EXISTS quote_items_org_inventory_item_idx ON quote_items (organization_id, inventory_item_id);

INSERT INTO schema_migrations (id) VALUES ('0040_sales_integrity_hardening') ON CONFLICT (id) DO NOTHING;
