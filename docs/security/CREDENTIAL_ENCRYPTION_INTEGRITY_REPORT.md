# Credential Encryption Integrity Report

**Date:** 2026-12-17  
**Scope:** local `nexus_ai` deployment; no production credentials or ciphertext were modified.

## 1. Encryption architecture

- Utility: `src/utils/crypto.ts`
- Algorithm: **AES-256-GCM** (authenticated encryption; integrity is verified on every decrypt).
- Ciphertext format: `v1:<iv-base64url>:<tag-base64url>:<ciphertext-base64url>`.
- Key source: `SECRETS_ENCRYPTION_KEY` (32 bytes, 64 hex chars or base64). Production requires it explicitly; local development derives a stable key from `JWT_SECRET` with a visible warning.
- Keyring: `[current, ...previous]`. `SECRETS_ENCRYPTION_KEY_PREVIOUS` is a comma-separated list for rotations. Decryption tries each key; encryption always uses the current key.
- Tenant isolation: ciphertext is stored in per-organization rows; RLS and membership checks remain the authorization boundary. Key material is never tenant supplied.

## 2. Current runtime configuration (values redacted)

| Setting | State |
|---|---|
| `SECRETS_ENCRYPTION_KEY` | set, 32-byte key accepted by parser |
| `SECRETS_ENCRYPTION_KEY_PREVIOUS` | **not set** |
| `NODE_ENV` | `development` |
| Derived fallback key | not used because a real key is configured |

## 3. Ciphertext versions and compatibility

Only `v1` is implemented. `decryptSecret()` rejects malformed, unsupported-version, or unauthenticated payloads with an explicit error; there is **no insecure fallback** and no plaintext passthrough. `isEncryptedSecret()` and `encryptedWithCurrentKey()` are available for migration tooling.

Workspace `12345` contains `v1`-shaped records that fail GCM authentication under the current keyring (`ai_configs.ollama`, `marketing_integrations.search_console`, `.meta_ads`, `.ga4`). The key used when those rows were written is not present in the environment, so recovery requires operator action. Records were **preserved unchanged**.

## 4. Rotation and migration behavior

1. Set `SECRETS_ENCRYPTION_KEY` to the new key and `SECRETS_ENCRYPTION_KEY_PREVIOUS` to the old key(s).
2. Run the sanctioned migration utility `scripts/reencrypt-secrets.ts` to rewrite ciphertext under the current key.
3. Verify with `encryptedWithCurrentKey()`, then remove previous keys.

No rotation was performed during this investigation. Blind rotation was explicitly avoided.

## 5. Undecryptable record handling (after this fix)

| Surface | Behavior |
|---|---|
| Integration settings read | 200 with `keyError:true`, `credentialState:'invalid'`, `status:'credentials_invalid'`; no credential appears present. |
| Integration verification | 409 with an actionable reconnect message; no provider call. |
| Provider discovery (Meta / Google) | 409 with no outbound provider request when the token cannot be read. |
| Meta publishing / reconciliation | 409 fail-closed; no ad object is created or changed. |
| WhatsApp verify / send / media | 409 controlled failure; outbound path already fails closed before any send. |
| AI chat / assist | Safe resolver degrades to `keyError` + no key; rule-based fallback is attributed to `fallback`, never to the paid provider. |
| Reporting (GA4 / Search Console / Meta insights) | Returns honest `reportingAvailable:false` / partial state with errors; never invents zero metrics. |

Empty credentials are **never** silently substituted for unreadable ones. All exceptions are isolated to the affected credential or integration.

## 6. Recovery procedure for workspace `12345`

1. Do **not** delete the stored records and do not rotate keys blindly.
2. Locate the historical key used when the records were created. If available, configure it in `SECRETS_ENCRYPTION_KEY_PREVIOUS` and run `scripts/reencrypt-secrets.ts`.
3. If the historical key is unavailable, ask the workspace owner to re-enter/reconnect each affected integration through the UI (`/ads/configuration`, AI settings). Explicit re-entry repairs the record atomically and is audited with `credentialRepair:true`.
4. Re-run `npm run test:credential-decryption` and verify the workspace-specific endpoints return 200/409 rather than 500.
5. Keep WhatsApp live send disabled until an explicitly approved staging acceptance test is performed.

## 7. Verification evidence

- `npm run test:credential-decryption` — 7/7 checks pass, including preservation of original ciphertext when repair is not explicitly requested.
- 50-endpoint authenticated sweep of workspace `12345`: **0** HTTP 500s after the fix (3 before).
- `npm run build` (`tsc`) passes; running API confirmed on the corrected build (`node dist/server.js`, PID 15544).

## 8. Recommendations

- Add an operator runbook step that captures `SECRETS_ENCRYPTION_KEY_PREVIOUS` before any rotation.
- Add a startup integrity probe that reports counts of undecryptable records **without** printing values, and surface it in `/operations/health`.
- Require explicit operator confirmation for credential repair actions and record them in the audit log (already implemented for marketing configuration saves).
- Do not treat a missing key as zero-value data anywhere in analytics or billing views.
