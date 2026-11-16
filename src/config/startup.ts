import type { DbClient } from "../db.js";

const tenantTables = ["organizations", "memberships", "customers", "audit_events", "whatsapp_accounts",
  "contacts", "campaigns", "campaign_leads", "conversations", "messages", "tracking_events", "ai_configs",
  "message_media", "outbound_jobs", "whatsapp_delivery_receipts", "contact_consent_events", "inventory_items",
  "orders", "order_items", "conversation_assist_snapshots", "automation_policies", "approval_requests",
  "channel_accounts", "contact_identities", "content_items", "ad_accounts", "ad_campaign_plans"];
const helpers = ["auth_list_memberships", "whatsapp_org_for_phone", "whatsapp_org_for_verified_phone", "outbound_due_organizations", "followup_due_organizations", "channel_account_org"];

/** Run BEFORE listening or starting workers. No writes or privileged connection. */
export async function assertRuntimeDatabaseSecurity(db: DbClient): Promise<void> {
  const role = await db.query(
    `SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication,
       current_setting('row_security') AS row_security,
       has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
       has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
       EXISTS (SELECT 1 FROM pg_roles privileged
         WHERE (privileged.rolsuper OR privileged.rolbypassrls OR privileged.rolcreaterole OR privileged.rolcreatedb OR privileged.rolreplication
           OR privileged.rolname IN ('pg_execute_server_program', 'pg_read_server_files', 'pg_write_server_files', 'pg_read_all_data', 'pg_write_all_data'))
           AND pg_has_role(current_user, privileged.oid, 'MEMBER')) AS privileged_membership
     FROM pg_roles r WHERE r.rolname = current_user`,
  );
  const r = role.rows[0];
  if (!r || r.rolsuper || r.rolbypassrls || r.rolcreaterole || r.rolcreatedb || r.rolreplication ||
      r.privileged_membership || r.schema_create || r.database_create || r.row_security !== "on") {
    throw new Error("Unsafe runtime database role: privileged, schema-creating, or RLS-bypassing access is forbidden");
  }
  const ownership = await db.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       AND pg_has_role(current_user, c.relowner, 'MEMBER') LIMIT 1`,
  );
  if (ownership.rows[0]) throw new Error("Runtime role must not own or assume ownership of application tables");
  const tables = await db.query(
    `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) AND c.relkind IN ('r', 'p')`, [tenantTables],
  );
  if (tenantTables.some((name) => !tables.rows.some((table) => table.relname === name && table.relrowsecurity && table.relforcerowsecurity))) {
    throw new Error("Required tenant tables or FORCE RLS protection are missing; apply migrations before startup");
  }
  const functions = await db.query(
    `SELECT p.proname, p.prosecdef, p.proconfig, owner.rolsuper, owner.rolbypassrls,
       pg_has_role(current_user, p.proowner, 'MEMBER') AS can_assume_owner
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles owner ON owner.oid = p.proowner
     WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])`, [helpers],
  );
  if (helpers.some((name) => !functions.rows.some((fn) => fn.proname === name && fn.prosecdef &&
      (fn.rolsuper || fn.rolbypassrls) && !fn.can_assume_owner &&
      (fn.proconfig as string[] | null)?.includes("search_path=public, pg_temp")))) {
    throw new Error("Required pre-tenant helpers need protected ownership, pinned search paths, and RLS-bypass capability");
  }
}
