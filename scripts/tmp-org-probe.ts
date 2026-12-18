import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { decryptSecret } from "../src/utils/crypto.js";

const envFile: Record<string, string> = {};
for (const line of fs.readFileSync(path.join(process.cwd(), ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m && m[1] && m[2] !== undefined) envFile[m[1].trim()] = m[2].trim().replace(/^['"]|['"]$/g, "");
}
const client = new pg.Client({ connectionString: envFile.DATABASE_URL });
await client.connect();
const org = (await client.query("SELECT id, name FROM organizations WHERE name = '12345' ORDER BY created_at LIMIT 1")).rows[0];
console.log("org:", JSON.stringify({ id: org?.id, name: org?.name }));
if (!org) { await client.end(); process.exit(0); }
const id = org.id as string;
const dec = (v: unknown) => { if (!v) return "none"; try { decryptSecret(String(v)); return "ok"; } catch { return "FAIL"; } };
const conv = await client.query("SELECT count(*)::int n FROM conversations WHERE organization_id=$1", [id]);
console.log("conversations:", conv.rows[0].n, "sample:", JSON.stringify((await client.query("SELECT id, status FROM conversations WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 3", [id])).rows));
const ai = await client.query("SELECT provider, model, base_url, enabled, auto_reply, api_key_encrypted FROM ai_configs WHERE organization_id=$1", [id]);
console.log("ai_config:", ai.rows.map(r => ({ provider: r.provider, model: r.model, enabled: r.enabled, autoReply: r.auto_reply, key: dec(r.api_key_encrypted) })));
const caps = await client.query("SELECT capability, provider, model, enabled, api_key_encrypted FROM ai_capability_configs WHERE organization_id=$1", [id]);
console.log("capabilities:", caps.rows.map(r => ({ cap: r.capability, provider: r.provider, enabled: r.enabled, key: dec(r.api_key_encrypted) })));
const integ = await client.query("SELECT provider, config, secrets_encrypted FROM marketing_integrations WHERE organization_id=$1", [id]);
console.log("integrations:", integ.rows.map(r => ({ provider: r.provider, secrets: dec(r.secrets_encrypted), configKeys: Object.keys(r.config ?? {}) })));
const members = await client.query(`SELECT u.id, u.email, m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 LIMIT 10`, [id]);
console.log("members:", members.rows.map(r => ({ id: String(r.id).slice(0,8), email: String(r.email).replace(/^(.{2}).*(@.*)$/, "$1***$2"), role: r.role })));
await client.end();
