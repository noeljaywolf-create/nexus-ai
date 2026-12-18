import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const envFile: Record<string, string> = {};
for (const line of fs.readFileSync(path.join(process.cwd(), ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m && m[1] && m[2] !== undefined) envFile[m[1].trim()] = m[2].trim().replace(/^['"]|['"]$/g, "");
}
const client = new pg.Client({ connectionString: envFile.DATABASE_URL });
await client.connect();
const orgs = await client.query("SELECT id, name FROM organizations ORDER BY created_at");
console.log("organizations:", orgs.rows.map((r) => `${r.name} (${String(r.id).slice(0, 8)})`).join(" | "));
const ai = await client.query(`SELECT organization_id, provider, model, base_url, enabled, auto_reply, (api_key_encrypted IS NOT NULL) AS has_key, temperature, handoff_threshold FROM ai_configs`);
console.log("ai_configs:", JSON.stringify(ai.rows));
const caps = await client.query(`SELECT organization_id, capability, provider, model, enabled, (api_key_encrypted IS NOT NULL) AS has_key FROM ai_capability_configs`);
console.log("capabilities:", JSON.stringify(caps.rows));
const integ = await client.query(`SELECT organization_id, provider, config, (secrets_encrypted IS NOT NULL) AS has_secrets FROM marketing_integrations`);
console.log("integrations:", integ.rows.map((r) => `${String(r.organization_id).slice(0, 8)} ${r.provider} secrets=${r.has_secrets} config=${JSON.stringify(r.config).slice(0, 80)}`));
await client.end();
