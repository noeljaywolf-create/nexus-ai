import { z } from "zod";

export const createCustomerSchema = z.object({
  name: z.string().min(1).max(200),
  phone: z.string().min(3).max(30).optional(),
  email: z.email().max(320).optional(),
});

export const updateCustomerSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  phone: z.string().min(3).max(30).nullable().optional(),
  email: z.email().max(320).nullable().optional(),
});

export const listCustomersQuerySchema = z.object({
  search: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;
