/**
 * Deletes unambiguous test-fixture organizations created by test scripts.
 *
 * Dry-run by default (lists candidates with child counts):
 *   npx tsx scripts/cleanup-test-orgs.ts
 * Apply:
 *   npx tsx scripts/cleanup-test-orgs.ts --apply
 *
 * Patterns are exact/prefixed fixture names only. Real-seeming workspaces
 * (e.g. "12345", "wolf", "Demo Company", personal names) are never matched.
 * Organization deletion cascades to memberships and tenant rows; identity
 * users themselves are shared and remain.
 */
import "dotenv/config";
import pg from "pg";

const apply = process.argv.includes("--apply");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });

const { rows } = await pool.query(`
  SELECT o.id, o.name,
    (SELECT count(*)::int FROM memberships m WHERE m.organization_id = o.id) AS memberships,
    (SELECT count(*)::int FROM conversations c WHERE c.organization_id = o.id) AS conversations,
    (SELECT count(*)::int FROM messages m WHERE m.organization_id = o.id) AS messages
  FROM organizations o
  WHERE o.name LIKE 'Controls %'
     OR o.name IN ('Marketing Setup Test', 'WA Setup Test')
     OR o.name LIKE 'Ops a %'
     OR o.name LIKE 'Ops b %'
  ORDER BY o.name, o.created_at`);

console.log(`${apply ? "apply" : "dry-run"}: ${rows.length} candidate org(s)`);
for (const r of rows) {
  console.log(`  ${r.name} members=${r.memberships} conversations=${r.conversations} messages=${r.messages} id=${r.id}`);
}
if (apply && rows.length > 0) {
  const ids = rows.map((r) => r.id);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM memberships WHERE organization_id = ANY($1::uuid[])`, [ids]);
    const del = await client.query(`DELETE FROM organizations WHERE id = ANY($1::uuid[])`, [ids]);
    await client.query("COMMIT");
    console.log(`deleted ${del.rowCount} organization(s)`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
await pool.end();
