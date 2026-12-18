/**
 * Application-level verification against a RESTORED database copy.
 * Imported by scripts/test-disaster-recovery.ts AFTER DATABASE_URL is pointed
 * at the restored database. Proves the restored system actually works: auth
 * tables, login, tenant-scoped writes and cross-tenant isolation.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";

export async function runAppCheck(): Promise<number> {
  if (process.env.DR_DRILL !== "1") throw new Error("runAppCheck runs only inside the DR drill");

  const app = buildApp();
  const stamp = randomUUID();
  const orgIds: string[] = [];
  let passed = 0;
  const check = (condition: unknown, label: string): void => {
    assert.ok(condition, label);
    passed++;
    console.log(`  PASS  ${label} (restored DB)`);
  };

  try {
    await app.ready();
    const make = async (label: string) => {
      const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `DR ${label} ${stamp}`, fullName: `DR ${label}`, email: `dr-${label}-${stamp}@dr.test`, password: "TestPassword123!" } });
      assert.equal(res.statusCode, 201, res.body);
      const body = res.json();
      orgIds.push(body.memberships[0].organizationId);
      return { headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId as string }, email: `dr-${label}-${stamp}@dr.test` };
    };
    const a = await make("a");
    const b = await make("b");
    check(true, "Registration works on the restored database");

    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: a.email, password: "TestPassword123!" } });
    check(login.statusCode === 200, "Login works on the restored database");

    const customer = await app.inject({ method: "POST", url: "/api/v1/customers", headers: a.headers, payload: { name: `DR customer ${stamp}` } });
    check(customer.statusCode === 201, "Tenant-scoped write works");
    const crossRead = await app.inject({ method: "GET", url: `/api/v1/customers/${customer.json().customer.id}`, headers: b.headers });
    if (crossRead.statusCode !== 404) console.log("DEBUG cross:", crossRead.statusCode, crossRead.body.slice(0, 300));
    check(crossRead.statusCode === 404, "RLS tenant isolation holds on the restored database");

    // organizations is RLS-guarded (no tenant context = no rows, by design),
    // so presence of restored data is verified on the non-RLS users table.
    const existingData = await pool.query("SELECT count(*)::int AS n FROM users WHERE email NOT LIKE $1", [`dr-%-${stamp}@dr.test`]);
    check(existingData.rows[0].n > 0, "Pre-existing restored data is present and readable");
    const noContextOrgs = await pool.query("SELECT count(*)::int AS n FROM organizations");
    check(noContextOrgs.rows[0].n === 0, "Without tenant context the restricted role sees no organizations (RLS)")

    console.log("APP CHECK OK");
    return passed;
  } finally {
    const { Pool } = await import("pg");
    const cleanup = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    await cleanup.query("DELETE FROM customers WHERE organization_id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
    await cleanup.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
    await cleanup.query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)", [`dr-%-${stamp}@dr.test`]).catch(() => undefined);
    await cleanup.query("DELETE FROM memberships WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)", [`dr-%-${stamp}@dr.test`]).catch(() => undefined);
    await cleanup.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
    await cleanup.query("DELETE FROM users WHERE email LIKE $1", [`dr-%-${stamp}@dr.test`]).catch(() => undefined);
    await cleanup.end();
    await app.close();
    await pool.end();
  }
}
