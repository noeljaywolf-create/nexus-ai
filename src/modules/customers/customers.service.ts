import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import type {
  CreateCustomerInput,
  ListCustomersQuery,
  UpdateCustomerInput,
} from "./customers.schemas.js";

export interface CustomerDto {
  id: string;
  organizationId: string;
  name: string;
  phone: string | null;
  email: string | null;
  createdAt: string;
}

function toDto(row: Record<string, unknown>): CustomerDto {
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    name: row.name as string,
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
  };
}

/**
 * Every function below runs inside withTenantTransaction, so
 * app.current_org_id is set and the customers RLS policy limits
 * rows to this organization. Even if a bug passed another org's
 * customer id, Postgres would return zero rows.
 */
export async function listCustomers(
  organizationId: string,
  userId: string,
  query: ListCustomersQuery,
): Promise<{ customers: CustomerDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    let where = "";
    if (query.search) {
      params.push(`%${query.search}%`);
      where = `WHERE name ILIKE $1 OR email ILIKE $1 OR phone ILIKE $1`;
    }

    const countResult = await client.query(
      `SELECT count(*)::int AS total FROM customers ${where}`,
      params,
    );

    params.push(query.limit, query.offset);
    const { rows } = await client.query(
      `SELECT * FROM customers ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      customers: rows.map(toDto),
      total: countResult.rows[0].total as number,
    };
  });
}

export async function getCustomer(
  organizationId: string,
  userId: string,
  customerId: string,
): Promise<CustomerDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      "SELECT * FROM customers WHERE id = $1",
      [customerId],
    );
    const row = rows[0];
    if (!row) throw notFound("Customer not found");
    return toDto(row);
  });
}

export async function createCustomer(
  organizationId: string,
  userId: string,
  input: CreateCustomerInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<CustomerDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO customers (organization_id, name, phone, email)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [organizationId, input.name, input.phone ?? null, input.email ?? null],
    );
    const customer = toDto(rows[0] as Record<string, unknown>);

    // Audit commits in the SAME transaction as the write:
    // if the audit insert fails, the customer insert is rolled back too.
    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "customer.created",
        resourceType: "customer",
        resourceId: customer.id,
        metadata: { name: input.name },
        ...audit,
      },
      client,
    );

    return customer;
  });
}

export async function updateCustomer(
  organizationId: string,
  userId: string,
  customerId: string,
  input: UpdateCustomerInput,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<CustomerDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    // Dynamic SET clause: only fields the client actually sent are updated.
    const sets: string[] = [];
    const params: unknown[] = [customerId];

    if (input.name !== undefined) {
      params.push(input.name);
      sets.push(`name = $${params.length}`);
    }
    if (input.phone !== undefined) {
      params.push(input.phone);
      sets.push(`phone = $${params.length}`);
    }
    if (input.email !== undefined) {
      params.push(input.email);
      sets.push(`email = $${params.length}`);
    }

    if (sets.length === 0) {
      throw notFound("Customer not found"); // nothing to update; treat as missing
    }

    const { rows } = await client.query(
      `UPDATE customers SET ${sets.join(", ")}
       WHERE id = $1
       RETURNING *`,
      params,
    );
    const row = rows[0];
    if (!row) throw notFound("Customer not found");
    const customer = toDto(row);

    // Only field NAMES in metadata — values of sensitive fields
    // should be avoided or redacted per policy.
    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "customer.updated",
        resourceType: "customer",
        resourceId: customerId,
        metadata: { fields: Object.keys(input) },
        ...audit,
      },
      client,
    );

    return customer;
  });
}

export async function deleteCustomer(
  organizationId: string,
  userId: string,
  customerId: string,
  audit?: { ipAddress: string; userAgent: string | null },
): Promise<void> {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const result: pg.QueryResult = await client.query(
      "DELETE FROM customers WHERE id = $1",
      [customerId],
    );
    if (result.rowCount === 0) throw notFound("Customer not found");

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "customer.deleted",
        resourceType: "customer",
        resourceId: customerId,
        metadata: {},
        ...audit,
      },
      client,
    );
  });
}
