import { z } from "zod";
import { pool, withTenantTransaction } from "../src/db.js";
import { getWhatsappSetup } from "../src/modules/whatsapp/whatsapp.setup.js";
import { verifyWhatsAppAccount } from "../src/modules/whatsapp/whatsapp.verification.js";
import { decryptSecret } from "../src/utils/crypto.js";

// Read-only diagnostics. Never print secrets, token bodies, URLs or raw provider errors.
const organizationId = z.string().uuid().parse(process.argv[2]);
const accountId = z.string().uuid().parse(process.argv[3]);
try {
  const setup = await getWhatsappSetup(organizationId);
  const account = await withTenantTransaction(organizationId, null, async client => {
    const { rows } = await client.query("SELECT * FROM whatsapp_accounts WHERE id=$1", [accountId]);
    return rows[0];
  });
  if (!account) throw new Error("Account not found in the requested workspace");
  console.log(JSON.stringify({ stage: "configuration", source: setup.source,
    appIdPresent: Boolean(setup.appId), appSecretPresent: Boolean(setup.appSecret),
    accessTokenStored: Boolean(account.access_token_encrypted), wabaProvided: Boolean(account.waba_id) }));
  try {
    await verifyWhatsAppAccount({ phoneNumberId: account.phone_number_id,
      accessToken: decryptSecret(account.access_token_encrypted),
      ...(account.waba_id ? { wabaId: account.waba_id } : {}),
    }, { force: true, appId: setup.appId, appSecret: setup.appSecret });
    console.log(JSON.stringify({ verified: true, readOnly: true, message: "Meta access checks passed; no messages sent or account records changed" }));
  } catch (error: any) {
    console.log(JSON.stringify({ verified: false, status: error.statusCode ?? 500,
      code: error.code ?? "DIAGNOSTIC_FAILED", message: error.code ? error.message : "Diagnostic failed; inspect server configuration" }));
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
