import assert from "node:assert/strict";
import type pg from "pg";
import { agentIdForConversationAccess, assertConversationAccess } from "../src/modules/whatsapp/conversation-authorization.js";

const org = "org";
const user = "agent";
const conversation = "conversation";

function client(role: string | null, assignee: string | null) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const fake = {
    async query(sql: string, params: unknown[]) {
      queries.push({ sql, params });
      if (sql.includes("FROM memberships")) return { rows: role ? [{ role }] : [] };
      if (sql.includes("FROM conversations")) return {
        rows: !role || (sql.includes("assigned_user_id") && assignee !== user) ? [] : [{ id: conversation }],
      };
      throw new Error(`Unexpected query: ${sql}`);
    },
  } as unknown as pg.PoolClient;
  return { fake, queries };
}

for (const assignee of [null, "someone-else"]) {
  const { fake, queries } = client("agent", assignee);
  await assert.rejects(assertConversationAccess(fake, org, user, conversation), (error: any) => error.statusCode === 404);
  assert.deepEqual(queries[1].params, [conversation, user]);
  assert.match(queries[1].sql, /assigned_user_id = \$2.*FOR SHARE/s);
}

const assigned = client("agent", user);
await assertConversationAccess(assigned.fake, org, user, conversation);
assert.equal(await agentIdForConversationAccess(assigned.fake, org, user), user);

for (const role of ["owner", "admin", "manager", "viewer"]) {
  const { fake, queries } = client(role, null);
  await assertConversationAccess(fake, org, user, conversation);
  assert.deepEqual(queries[1].params, [conversation], `${role} must retain unrestricted conversation reads`);
}

const absent = client(null, null);
await assert.rejects(agentIdForConversationAccess(absent.fake, org, user), (error: any) => error.statusCode === 403);
const apiKey = client(null, null);
assert.equal(await agentIdForConversationAccess(apiKey.fake, org, null), null);
assert.equal(apiKey.queries.length, 0);
console.log("Conversation assignment authorization checks passed");
