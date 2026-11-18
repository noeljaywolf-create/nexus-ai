import { z } from "zod";

export const createFeedbackSchema = z.object({
  kind: z.enum(["assist_rating", "reply_correction", "assist_used", "outcome", "note"]).default("note"),
  signal: z.string().max(50).optional().nullable(),
  conversationId: z.string().uuid().optional().nullable(),
  messageId: z.string().uuid().optional().nullable(),
  assistSnapshotId: z.string().uuid().optional().nullable(),
  originalText: z.string().max(4000).optional().nullable(),
  finalText: z.string().max(4000).optional().nullable(),
  outcome: z.string().max(100).optional().nullable(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const listFeedbackQuerySchema = z.object({
  conversationId: z.string().uuid().optional(),
  kind: z.string().max(50).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const createKnowledgeItemSchema = z.object({
  itemType: z.enum(["knowledge", "playbook", "example", "policy_note"]),
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(8000),
  source: z.enum(["manual", "feedback", "assist", "outcome", "import"]).default("manual"),
  sourceFeedbackId: z.string().uuid().optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  requestApproval: z.boolean().optional().default(false),
});

export const listKnowledgeQuerySchema = z.object({
  status: z.enum(["proposed", "approved", "active", "rejected", "archived"]).optional(),
  itemType: z.enum(["knowledge", "playbook", "example", "policy_note"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const requestKnowledgeApprovalSchema = z.object({
  reason: z.string().max(1000).optional(),
});
