import { withTenantTransaction } from "../../db.js";
import { roleHasPermission } from "../../rbac/permissions.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";

// Recorded workspace data only. These figures do not assert provider delivery,
// settled payments, campaign publication or authorized ad spend.
export async function getCommandCenter(organizationId: string, userId: string, role: string) {
  return withTenantTransaction(organizationId, userId, async client => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const approvals = roleHasPermission(role, "approval:read")
      ? (await client.query<{ pending: number }>(`SELECT count(*)::int AS pending FROM approval_requests WHERE status = 'pending'`)).rows[0]
      : null;
    const sales = roleHasPermission(role, "sales:read")
      ? (await client.query<{ open: number }>(`SELECT count(*)::int AS open FROM opportunities o
          WHERE o.status = 'open' AND ($1::uuid IS NULL OR o.owner_user_id = $1 OR o.conversation_id IN
            (SELECT id FROM conversations WHERE assigned_user_id = $1))`, [agentId])).rows[0]
      : null;
    const commerce = roleHasPermission(role, "order:read")
      ? (await client.query<{ recorded: number; fulfilled: number }>(`SELECT
          count(*) FILTER (WHERE status IN ('pending','paid','fulfilled'))::int AS recorded,
          count(*) FILTER (WHERE status = 'fulfilled')::int AS fulfilled
          FROM orders WHERE coalesce(placed_at, created_at) >= now() - interval '30 days'`)).rows[0]
      : null;
    const inventory = roleHasPermission(role, "inventory:read")
      ? (await client.query<{ outOfStock: number }>(`SELECT count(*)::int AS "outOfStock" FROM inventory_items
          WHERE status = 'active' AND track_stock AND stock_quantity <= 0`)).rows[0]
      : null;
    const campaigns = roleHasPermission(role, "campaign:read")
      ? (await client.query<{ drafts: number }>(`SELECT count(*)::int AS drafts FROM campaigns WHERE status = 'draft'`)).rows[0]
      : null;
    return { asOf: new Date().toISOString(), conversationScope: agentId ? "assigned" : "workspace", approvals, sales, commerce, inventory, campaigns };
  });
}
