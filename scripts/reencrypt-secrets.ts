/**
 * Re-encrypt stored tenant secrets onto the current SECRETS_ENCRYPTION_KEY.
 *
 * Usage:
 *   npx tsx scripts/reencrypt-secrets.ts            # dry-run: counts only
 *   npx tsx scripts/reencrypt-secrets.ts --apply    # rewrite rotated rows
 *
 * Rotation procedure: set a new SECRETS_ENCRYPTION_KEY, put the old one(s)
 * in SECRETS_ENCRYPTION_KEY_PREVIOUS (comma-separated), restart the API,
 * run this with --apply, then remove the previous keys and restart again.
 * Rows that fail decryption under every configured key are left untouched
 * and reported — their tenants must re-enter those secrets in Settings.
 */
import "dotenv/config";
import pg from "pg";
import { decryptSecret, encryptSecret, encryptedWithCurrentKey, isEncryptedSecret } from "../src/utils/crypto.js";

const apply = process.argv.includes("--apply");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });

interface Target {
  table: string;
  column: string;
  pkColumns: string[];
}

const TARGETS: Target[] = [
  { table: "ai_configs", column: "api_key_encrypted", pkColumns: ["organization_id"] },
  { table: "ai_capability_configs", column: "api_key_encrypted", pkColumns: ["id"] },
  { table: "whatsapp_accounts", column: "access_token_encrypted", pkColumns: ["id"] },
  { table: "whatsapp_setup", column: "app_secret_encrypted", pkColumns: ["organization_id"] },
  { table: "whatsapp_setup", column: "verify_token_encrypted", pkColumns: ["organization_id"] },
  { table: "marketing_integrations", column: "secrets_encrypted", pkColumns: ["organization_id", "provider"] },
];

for (const t of TARGETS) {
  const { rows } = await pool.query(
    `SELECT ${t.pkColumns.join(", ")}, "${t.column}" AS v FROM ${t.table} WHERE "${t.column}" IS NOT NULL AND "${t.column}" <> ''`,
  );
  let current = 0, rotated = 0, failed = 0, foreign = 0;
  for (const row of rows) {
    const value = row.v as string;
    if (!isEncryptedSecret(value)) { foreign++; continue; }
    if (encryptedWithCurrentKey(value)) { current++; continue; }
    let plain: string;
    try { plain = decryptSecret(value); }
    catch { failed++; continue; }
    if (apply) {
      const where = t.pkColumns.map((c, i) => `"${c}" = $${i + 2}`).join(" AND ");
      await pool.query(
        `UPDATE ${t.table} SET "${t.column}" = $1 WHERE ${where}`,
        [encryptSecret(plain), ...t.pkColumns.map((c) => row[c])],
      );
    }
    rotated++;
  }
  console.log(
    `${apply ? "apply" : "dry-run"} ${t.table}.${t.column}: rows=${rows.length} current=${current} ${apply ? "rotated" : "rotatable"}=${rotated} undecryptable=${failed} foreign-format=${foreign}`,
  );
}
await pool.end();
