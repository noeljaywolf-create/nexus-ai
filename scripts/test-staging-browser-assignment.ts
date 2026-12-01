/** No DB, provider network, or live sends. Run: npx tsx scripts/test-staging-browser-assignment.ts */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import Fastify from "fastify";

// Set a real HTTPS-shaped origin before importing env-dependent modules.
process.env.NODE_ENV = "test";
process.env.APP_PUBLIC_URL = "https://staging.example.test";
process.env.API_PUBLIC_URL = "https://api.staging.example.test";
process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1/unused";
process.env.JWT_SECRET ??= "unit-test-only-secret-with-more-than-thirty-two-characters";
process.env.WHATSAPP_SEND_MODE = "log";
process.env.EMAIL_SEND_MODE = "log";

const { ACCESS_COOKIE, REFRESH_COOKIE, browserOnly, readBrowserCookie, setBrowserSession, clearBrowserSession } =
  await import("../src/modules/auth/browser-session.js");
const { requireAuth } = await import("../src/middleware/auth.js");
const { signAccessToken } = await import("../src/utils/jwt.js");
const { assertConversationAccess, agentIdForConversationAccess } =
  await import("../src/modules/whatsapp/conversation-authorization.js");

const app = Fastify();
app.post("/browser", { preHandler: async (request, reply) => browserOnly(request, reply) }, async (_request, reply) => {
  setBrowserSession(reply, {
    accessToken: signAccessToken({ sub: randomUUID(), email: "agent@example.test", sid: randomUUID() }),
    refreshToken: "test-refresh-token", refreshExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  return { ok: true };
});
app.post("/clear", { preHandler: async (request, reply) => browserOnly(request, reply) }, async (_request, reply) => {
  clearBrowserSession(reply);
  return { ok: true };
});
// These fail in the pre-DB credential/origin checks; no connection is attempted.
app.post("/protected", { preHandler: requireAuth }, async () => ({ ok: true }));

try {
  await app.ready();
  const missingOrigin = await app.inject({ method: "POST", url: "/browser" });
  assert.equal(missingOrigin.statusCode, 403);
  const badOrigin = await app.inject({ method: "POST", url: "/browser", headers: { origin: "https://attacker.example.test" } });
  assert.equal(badOrigin.statusCode, 403);
  const bearer = await app.inject({ method: "POST", url: "/browser", headers: { origin: process.env.APP_PUBLIC_URL!, authorization: "Bearer fake" } });
  assert.equal(bearer.statusCode, 401);
  const login = await app.inject({ method: "POST", url: "/browser", headers: { origin: process.env.APP_PUBLIC_URL! } });
  assert.equal(login.statusCode, 200);
  const cookies = login.headers["set-cookie"];
  assert.ok(Array.isArray(cookies) && cookies.length === 2);
  for (const header of cookies) {
    assert.match(header, /; HttpOnly; SameSite=Lax; Path=\/api\/v1(?:\/auth\/browser)?; Max-Age=\d+; Secure$/);
  }
  assert.ok(cookies[0].startsWith(`${ACCESS_COOKIE}=`));
  assert.ok(cookies[1].startsWith(`${REFRESH_COOKIE}=`));
  assert.equal(login.headers["cache-control"], "no-store");
  const cleared = await app.inject({ method: "POST", url: "/clear", headers: { origin: process.env.APP_PUBLIC_URL! } });
  assert.equal(cleared.statusCode, 200);
  assert.ok((cleared.headers["set-cookie"] as string[]).every(c => c.includes("Max-Age=0")));

  const duplicate = await app.inject({ method: "POST", url: "/protected", headers: { cookie: `${ACCESS_COOKIE}=a; ${ACCESS_COOKIE}=b` } });
  assert.equal(duplicate.statusCode, 401);
  const conflicting = await app.inject({ method: "POST", url: "/protected", headers: { authorization: "Bearer invalid", cookie: `${ACCESS_COOKIE}=valid-looking` } });
  assert.equal(conflicting.statusCode, 401);
  const crossOrigin = await app.inject({ method: "POST", url: "/protected", headers: { cookie: `${ACCESS_COOKIE}=valid-looking`, origin: "https://attacker.example.test" } });
  assert.equal(crossOrigin.statusCode, 403);
  assert.equal(readBrowserCookie({ headers: { cookie: `${REFRESH_COOKIE}=refresh; ${ACCESS_COOKIE}=access` } } as never, ACCESS_COOKIE), "access");

  // Fake only the client query contract; the actual authorization helper remains under test.
  const org = randomUUID(), assigned = randomUUID(), other = randomUUID(), conversation = randomUUID();
  function client(role: string | null, owner: string | null) {
    const queries: { text: string; args: unknown[] }[] = [];
    const fake = { query: async (text: string, args: unknown[]) => {
      queries.push({ text, args });
      if (text.includes("FROM memberships")) return { rows: role ? [{ role }] : [] };
      if (text.includes("FROM conversations")) return { rows: owner !== null && (!text.includes("assigned_user_id") || args[1] === owner) ? [{ id: conversation }] : [] };
      throw new Error("Unexpected query");
    } } as unknown as pg.PoolClient;
    return { fake, queries };
  }
  const foreign = client("agent", assigned);
  await assert.rejects(assertConversationAccess(foreign.fake, org, other, conversation), { statusCode: 404 });
  assert.deepEqual(foreign.queries[1]?.args, [conversation, other]);
  assert.match(foreign.queries[1]!.text, /assigned_user_id = \$2/);
  const own = client("agent", assigned);
  await assertConversationAccess(own.fake, org, assigned, conversation);
  const manager = client("manager", assigned);
  await assertConversationAccess(manager.fake, org, other, conversation);
  assert.deepEqual(manager.queries[1]?.args, [conversation]);
  const system = client(null, assigned);
  await assertConversationAccess(system.fake, org, null, conversation);
  assert.equal(system.queries.length, 1);
  const nonMember = client(null, assigned);
  await assert.rejects(agentIdForConversationAccess(nonMember.fake, org, other), { statusCode: 403 });
  console.log("PASS browser cookie guards and assignment access helper (mocked, no DB/network)");
} finally {
  await app.close();
  const { pool } = await import("../src/db.js");
  await pool.end();
}
