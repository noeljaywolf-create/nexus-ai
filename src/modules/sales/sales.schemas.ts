import { z } from "zod";

export const opportunityStageSchema = z.enum(["new", "qualified", "proposal", "negotiation", "won", "lost", "closed"]);
export const opportunityStatusSchema = z.enum(["open", "won", "lost", "closed"]);

export const createOpportunitySchema = z.object({
  contactId: z.string().uuid().nullable().optional(),
  campaignId: z.string().uuid().nullable().optional(),
  conversationId: z.string().uuid().nullable().optional(),
  ownerUserId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  stage: opportunityStageSchema.default("new"),
  status: opportunityStatusSchema.default("open"),
  valueCents: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("USD"),
  expectedCloseDate: z.string().date().nullable().optional(),
  source: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateOpportunitySchema = createOpportunitySchema.partial().extend({
  title: z.string().trim().min(1).max(200).optional(),
});

export const listOpportunitiesQuerySchema = z.object({
  stage: opportunityStageSchema.optional(),
  status: opportunityStatusSchema.optional(),
  contactId: z.string().uuid().optional(),
  ownerUserId: z.string().uuid().optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const quoteStatusSchema = z.enum(["draft", "pending_approval", "approved", "send_recorded", "accepted", "rejected", "expired", "cancelled"]);

export const quoteItemSchema = z.object({
  inventoryItemId: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(1).max(300),
  sku: z.string().trim().max(100).nullable().optional(),
  quantity: z.number().int().min(1).max(100000).default(1),
  unitPriceCents: z.number().int().min(0).max(2_000_000_000),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const createQuoteSchema = z.object({
  opportunityId: z.string().uuid().nullable().optional(),
  contactId: z.string().uuid().nullable().optional(),
  conversationId: z.string().uuid().nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("USD"),
  taxCents: z.number().int().min(0).max(2_000_000_000).default(0),
  validUntil: z.string().date().nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  terms: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  items: z.array(quoteItemSchema).min(1).max(100),
});

export const updateQuoteSchema = z.object({
  opportunityId: z.string().uuid().nullable().optional(),
  contactId: z.string().uuid().nullable().optional(),
  conversationId: z.string().uuid().nullable().optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  taxCents: z.number().int().min(0).max(2_000_000_000).optional(),
  validUntil: z.string().date().nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  terms: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  items: z.array(quoteItemSchema).min(1).max(100).optional(),
  status: z.enum(["draft", "accepted", "rejected", "expired", "cancelled"]).optional(),
});

export const listQuotesQuerySchema = z.object({
  status: quoteStatusSchema.optional(),
  opportunityId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateOpportunityInput = z.infer<typeof createOpportunitySchema>;
export type UpdateOpportunityInput = z.infer<typeof updateOpportunitySchema>;
export type CreateQuoteInput = z.infer<typeof createQuoteSchema>;
export type UpdateQuoteInput = z.infer<typeof updateQuoteSchema>;
