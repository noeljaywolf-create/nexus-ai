# NEXUS AI — HTTP 500 Forensic Report (AI Assist / Integrations)

**Date:** 2026-12-17  
**Status:** **RESOLVED** for every reproduced HTTP 500 (see “Evidence gap” below)  
**Environment:** local `nexus_ai` PostgreSQL, API `dist/server.js`, web `next start -p 3001`, ngrok public URL. No production deployment was changed.

---

## 1. Incident summary

The UI displayed `Request failed (500)` after the earlier connection-pool fixes. Investigation established that the assistant endpoints were **not** the remaining source. A full authenticated sweep of workspace `12345` (the workspace named in the report) reproduced three real HTTP 500s, all caused by **stored integration credentials that can no longer be decrypted with the current keyring** and by provider-state errors being thrown as untyped `Error` objects.

The previous fixes were correct but addressed a different failure mode:

| Previous fix | Why it did not resolve this incident |
|---|---|
| Settings discovery reuses one tenant transaction | The failing calls are in `ads`/`marketing` services, not settings discovery |
| Assistant tools bounded to 2 | `/ai/assistant` and `/conversations/:id/assist` both returned 200 under test |
| Pool exhaustion → 503 `SERVICE_BUSY` | No pool timeout occurred; the exception was AES-GCM authentication failure |
| 8 simultaneous assistant requests → 200 | Confirmed again; those requests are not the failing path |

---

## 2. Exact failing endpoints (reproduced)

All calls used a temporary owner membership in workspace `12345` (`b54dec11-…`), created for the test and removed afterwards. No customer data or secrets were printed.

| Endpoint | Before | Exception |
|---|---|---|
| `GET /api/v1/ads/configuration` | **500** | `Error: Unsupported state or unable to authenticate data` in `marketing.service.ts:unpack → publicRow` |
| `GET /api/v1/ads/meta/accounts` | **500** | Same AES-GCM error in `meta-discovery.service.ts:snapshot → listMetaAdAccounts` |
| `GET /api/v1/ads/google/ga4/properties` | **500** | `Error: Google read access is required. Connect Google access first.` in `google-oauth.service.ts → google-discovery.service.ts:listGa4Properties` |

`/conversations/:id/assist` itself returned **200** before and after the fix (provider `ollama`, honest fallback behaviour); it was not the failing path.

### Sanitized original stack traces

```text
Error: Unsupported state or unable to authenticate data
  at Decipheriv.final (node:internal/crypto/cipher:170:29)
  at tryDecryptWithKey (src/utils/crypto.ts:96)
  at decryptSecret (src/utils/crypto.ts:112)
  at unpack (src/modules/ads/marketing.service.ts:10)
  at publicRow (src/modules/ads/marketing.service.ts:12)
  at Array.map (src/modules/ads/marketing.service.ts:32)
  at withTenantTransaction (src/db.ts:102)          -> GET /ads/configuration 500
```

```text
Error: Unsupported state or unable to authenticate data
  at Decipheriv.final (node:internal/crypto/cipher:170:29)
  at tryDecryptWithKey (src/utils/crypto.ts:96)
  at decryptSecret (src/utils/crypto.ts:112)
  at snapshot (src/modules/ads/meta-discovery.service.ts:42)
  at listMetaAdAccounts (src/modules/ads/meta-discovery.service.ts:48)  -> GET /ads/meta/accounts 500
```

```text
Error: Google read access is required. Connect Google access first.
  at getGoogleAccessTokenFromSecrets (src/modules/ads/google-oauth.service.ts:172)
  at getGa4Token (src/modules/ads/google-discovery.service.ts:45)
  at listGa4Properties (src/modules/ads/google-discovery.service.ts:79) -> GET /ads/google/ga4/properties 500
```

---

## 3. Confirmed root cause

1. **Strict decryption without isolation.** `marketing.service.ts:unpack()` and `meta-discovery.service.ts:snapshot()` called `decryptSecret()` directly. Workspace `12345` holds `meta_ads`, `ga4` and `search_console` credential rows whose ciphertext does not authenticate under the configured keyring (and an `ollama` AI key with the same condition). AES-256-GCM therefore throws `Unsupported state or unable to authenticate data`; the global error handler correctly classified it as an unexpected internal error and returned 500.
2. **Expected connection states thrown as untyped errors.** `getGoogleAccessTokenFromSecrets()` threw plain `Error` for “no read access”, expired grant, rate limits and network timeouts. Those are recoverable states, not internal faults, so they surfaced as 500.
3. **No safe “invalid credential” state existed for integrations.** The UI had no honest way to represent an undecryptable credential, so the only possible outcome was an exception.

`SECRETS_ENCRYPTION_KEY` is configured; `SECRETS_ENCRYPTION_KEY_PREVIOUS` is **not**. Historical ciphertext cannot be recovered with the current keyring — this is an operator credential-recovery issue, not a code defect, and is documented separately.

---

## 4. Evidence from workspace `12345` (redacted)

| Record | Result |
|---|---|
| `ai_configs` (`ollama`, model `qwen2.5:0.5b`) | ciphertext present, decrypt **FAIL** |
| `marketing_integrations.search_console` | decrypt **FAIL** |
| `marketing_integrations.meta_ads` | decrypt **FAIL** |
| `marketing_integrations.ga4` | decrypt **FAIL** |
| `ai_capability_configs` (`content_text`, `image`, `video`) | no key stored; unaffected |
| Conversations | 1 (`status=handoff`); AI Assist succeeded on it |
| Members | owner account; temporary test membership added and removed |

No plaintext, ciphertext, key material, JWT or message body was written to logs or this report.

---

## 5. Strict-decryption call-site inventory

| File / function | Caller | Credential | Failure behavior after fix |
|---|---|---|---|
| `ads/marketing.service.ts:unpack` | `GET/PUT/POST /ads/configuration…` | All marketing provider secrets | Isolated to `{secrets:{}, keyError:true}`; read returns `status:credentials_invalid`, verify/save return controlled 409. Never silently empty. |
| `ads/meta-discovery.service.ts:snapshot` | `/ads/meta/accounts`, `/ads/meta/select` | Meta access token | 409 `Stored Meta credentials cannot be read…`; no provider call. |
| `ads/google-oauth.service.ts:getGoogleAccessTokenFromSecrets` | GA4 / Search Console / Google Ads discovery & reports | Google tokens | AppError 409/429/503 with safe messages; network errors no longer 500. |
| `ads/google-discovery.service.ts:googleJson` | `/ads/google/*` discovery | Google API responses | 401→409, 403→403, 429→429, 5xx/network→503, other→409. |
| `ads/meta-publication.service.ts:readPublishingToken` | publication execution / reconciliation | Meta publishing token | 409 fail-closed; no ad action taken. |
| `whatsapp/whatsapp.accounts.ts:verifyAccount`, `accountAccessToken` | verification / send / media | WhatsApp access token, app secret | 409 controlled failure; outbound still fails closed before send. |
| `whatsapp/whatsapp.diagnostics.ts` trace | `/whatsapp/accounts/:id/trace` | WhatsApp access token | Adds a diagnostic finding instead of throwing. |
| `whatsapp/whatsapp.setup.ts:tryDecryptSecret` | setup/health/accounts | Meta app secret | Already safe (`secretError` flag). |
| `whatsapp/whatsapp.inbound.ts` / `outbound.service.ts` | inbound/outbound worker | WhatsApp token | Already catches strict-decrypt failure and fails closed. |
| `ai/ai.service.ts:tryDecryptSecret`, `resolveCapabilitySafe` | assistant, AI config | LLM keys | Already safe (`keyError`, no key). |
| `ads/ga4-reports.service.ts` | `/analytics/ga4` | GA4 tokens | Already catches token errors and returns `reportingAvailable:false`. |
| `ads/google-ads-discovery.service.ts:snapshot`, `ads/meta-insights`, `ads/search-console`, `ads/capi` | reporting | Provider tokens | Already wrap decrypt in try/catch. |
| `auth/recovery-email.service.ts` | email worker | Recovery email payload | Caught by worker loop; job marked failed, no plaintext persisted. |

---

## 6. Fixes implemented

- `src/errors.ts`: added `rateLimited()` (429) and `serviceUnavailable()` (503); `conflict()` now accepts an explicit code.
- `src/modules/ads/marketing.service.ts`: `unpack()` is fault-isolated; public rows expose `keyError`, `credentialState`, `status:credentials_invalid`; saving requires explicit re-entry to repair; verification refuses unreadable credentials; repair is audited with `credentialRepair`.
- `src/modules/ads/meta-discovery.service.ts`: unreadable Meta token → 409, never a provider call.
- `src/modules/ads/google-oauth.service.ts`: all expected token/network states mapped to 409/429/503.
- `src/modules/ads/google-discovery.service.ts`: provider status mapping to 403/409/429/503.
- `src/modules/ads/meta-publication.service.ts`: publishing token read fails closed with 409.
- `src/modules/whatsapp/whatsapp.accounts.ts`: strict decrypt wrapped; controlled 409 on verify/send.
- `src/modules/whatsapp/whatsapp.diagnostics.ts`: unreadable token becomes a diagnostic finding.

No encryption key was rotated, no ciphertext was rewritten, and no credential records were deleted. Existing ciphertext remains preserved for operator recovery.

---

## 7. Regression test

`scripts/test-credential-decryption-regressions.ts` (also `npm run test:credential-decryption`, included in `test:all`) inserts deliberately invalid ciphertext into a disposable workspace and asserts:

1. `/ads/configuration` → **200** with `keyError:true`, `status:credentials_invalid`, no secret flags set.
2. `/ads/meta/accounts` → **409**, no provider call.
3. `/ads/google/ga4/properties` → **409**, no 500.
4. `/ads/configuration/meta_ads/verify` → **409** (no verification with empty credentials).
5. Saving without replacement → **409** and original ciphertext unchanged.
6. Explicit re-entry repairs the record and writes `credentialRepair:true` audit metadata.
7. Provider 401 after repair → controlled 4xx, and the second workspace sees no credentials.

Result: **7/7 checks passed**.

---

## 8. Before / after

| Check | Before | After |
|---|---|---|
| `GET /ads/configuration` (workspace 12345) | 500 | 200, honest `credentials_invalid` |
| `GET /ads/meta/accounts` | 500 | 409, actionable reconnect message |
| `GET /ads/google/ga4/properties` | 500 | 409 `GOOGLE_ACCESS_REQUIRED` |
| `GET /conversations/:id/assist` | 200 | 200 |
| `POST /ai/assistant` | 200 | 200 |
| Full 50-endpoint sweep | 3× 500 | **0× 500** |

Suites executed green: `test:unit`, `test:marketing-configuration`, `test:adversarial`, `test:concurrency`, `test:mcp-security`, `test:approval-integrity`, `test:credential-decryption`, `test:tenant-isolation`, `test:tenant-context`, `test:rbac-adversarial`. `tsc` build passes.

`test:marketing-slice` was **BLOCKED** by the absent `WHATSAPP_APP_SECRET` environment variable; this is a missing-credential condition, not a regression.

---

## 9. Runtime verification

- Running API process: `node dist/server.js`, PID `15544`, listening on `127.0.0.1:3002`; restarted after `npm run build` at 2026-12-17.
- Commit SHA: `81cecf2` (working tree contains the uncommitted fixes described here).
- Live HTTP requests against the restarted process, using a temporary owner membership in workspace `12345`:

```text
GET /ads/configuration                       -> 200
GET /ads/meta/accounts                       -> 409 {"error":"Stored Meta credentials cannot be read..."}
GET /ads/google/ga4/properties               -> 409 {"error":"Google read access is required...","code":"GOOGLE_ACCESS_REQUIRED"}
GET /conversations/<id>/assist               -> 200
```

No residual 500 or AES error was present in `logs/api.err.log` after the restart and requests.

---

## 10. Affected scope and security

- **Affected:** workspace `12345` and any workspace with rotated/legacy/corrupt integration ciphertext; endpoints under `/ads/configuration`, `/ads/meta/*`, `/ads/google/*`.
- **Not affected:** tenant isolation (RLS + membership checks unchanged), assistant endpoints, approval integrity, WhatsApp send mode (`log`, platform gate unarmed), AI budget metering.
- **Security:** decryption failures fail closed. No empty credential is presented as connected; no provider request is made with an unreadable token; no ad spend or publication action can proceed; cross-workspace reads remain denied.

---

## 11. Remaining risks / evidence gap

1. The original browser click that produced the literal string `Request failed (500)` was not captured: `logs/api.*.log` had been rotated by an earlier API restart. The server-side 500s were reproduced directly against the affected workspace and fixed; the exact UI action cannot be retroactively attributed with certainty.
2. Historical ciphertext in workspace `12345` remains undecryptable until an operator re-enters credentials or supplies the correct previous key in `SECRETS_ENCRYPTION_KEY_PREVIOUS` and runs the sanctioned re-encryption procedure. This is a recovery task, not an application defect.
3. Untested provider states (for example an exotic Google 4xx body) are mapped conservatively to 409 rather than 500; they are not independently verified without live credentials.
4. No production deployment was authorized or performed.

---

## 12. Files changed

`src/errors.ts`, `src/modules/ads/marketing.service.ts`, `src/modules/ads/meta-discovery.service.ts`, `src/modules/ads/google-oauth.service.ts`, `src/modules/ads/google-discovery.service.ts`, `src/modules/ads/meta-publication.service.ts`, `src/modules/whatsapp/whatsapp.accounts.ts`, `src/modules/whatsapp/whatsapp.diagnostics.ts`, `package.json`, `scripts/test-credential-decryption-regressions.ts`, this report and `docs/security/CREDENTIAL_ENCRYPTION_INTEGRITY_REPORT.md`.
