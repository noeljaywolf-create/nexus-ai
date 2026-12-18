import type { DbClient } from "../db.js";

/**
 * Pre-tenant / system tables that intentionally have no organization_id.
 * Every public table must either have organization_id (and therefore RLS+FORCE RLS)
 * or be explicitly listed here with a security rationale. Unknown tables fail startup.
 */
const PRE_TENANT_TABLES = new Set([
  "users", // identity root; access is by explicit id/email lookups, not tenant RLS
  "sessions", // pre-tenant auth; looked up by unguessable token hash
  "password_reset_tokens", // pre-tenant auth; looked up by unguessable token hash
  "schema_migrations", // migration bookkeeping; no app tenant data, restricted by grants
  "whatsapp_platform_live_gate", // global capability epoch; runtime can read/revoke but cannot arm
  "webhook_events", // pre-tenant ingress queue; org resolved during processing
  "auth_email_jobs", // pre-tenant auth email queue; no org scope
  "email_change_tokens", // pre-tenant auth; looked up by unguessable token hash
  "email_change_jobs", // pre-tenant auth email queue
  "google_login_handoffs", // pre-tenant single-use OAuth handoff; unguessable token hash
  "session_refresh_token_history", // pre-tenant auth; looked up by unguessable token hash
  "rate_limit_buckets", // shared fixed-window limiter state; opaque bucket keys, no tenant payloads
]);

const TENANT_ROOT_TABLES = new Set([
  "organizations", // tenant root table; must enforce RLS/FORCE RLS
]);

const REQUIRED_HELPERS = [
  "auth_list_memberships",
  "whatsapp_org_for_phone",
  "whatsapp_org_for_verified_phone",
  "outbound_due_organizations",
  "followup_due_organizations",
  "channel_account_org",
  "whatsapp_revoke_platform_live",
];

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

  // Schema-driven: every public table with organization_id must have RLS+FORCE RLS.
  // Every table without organization_id must be explicitly registered as pre-tenant/system.
  const tables = await db.query(
    `SELECT c.relname,
            c.relrowsecurity,
            c.relforcerowsecurity,
            EXISTS (
              SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = c.oid
                AND a.attname = 'organization_id'
                AND a.attnum > 0
                AND NOT a.attisdropped
            ) AS has_org_id
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
     ORDER BY c.relname`,
  );

  const missingRls: string[] = [];
  const unclassified: string[] = [];
  for (const table of tables.rows as Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; has_org_id: boolean }>) {
    // Pre-tenant/system tables win over the organization_id heuristic:
    // webhook_events carries organization_id only as queue-routing metadata
    // (stamped at enqueue for fair claiming); its payloads are still only
    // ever processed inside per-org tenant transactions downstream.
    if (PRE_TENANT_TABLES.has(table.relname)) continue;
    if (table.has_org_id || TENANT_ROOT_TABLES.has(table.relname)) {
      if (!table.relrowsecurity || !table.relforcerowsecurity) missingRls.push(table.relname);
      continue;
    }
    unclassified.push(table.relname);
  }
  if (missingRls.length > 0) {
    throw new Error(`Tenant tables missing RLS/FORCE RLS protection: ${missingRls.join(", ")}`);
  }
  if (unclassified.length > 0) {
    throw new Error(
      `Public tables without organization_id must be explicitly classified as pre-tenant/system: ${unclassified.join(", ")}`,
    );
  }

  const functions = await db.query(
    `SELECT p.proname, p.prosecdef, p.proconfig, owner.rolsuper, owner.rolbypassrls,
       pg_has_role(current_user, p.proowner, 'MEMBER') AS can_assume_owner
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles owner ON owner.oid = p.proowner
     WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])`,
    [REQUIRED_HELPERS],
  );
  if (REQUIRED_HELPERS.some((name) => !functions.rows.some((fn) => fn.proname === name && fn.prosecdef &&
      (fn.rolsuper || fn.rolbypassrls) && !fn.can_assume_owner &&
      (fn.proconfig as string[] | null)?.includes("search_path=public, pg_temp")))) {
    throw new Error("Required pre-tenant helpers need protected ownership, pinned search paths, and RLS-bypass capability");
  }
}
