import { z } from "zod";

export const ACTION_TYPES = [
  "conversation.reply",
  "conversation.followup",
  "lead.qualify",
  "lead.book",
  "content.generate",
  "content.schedule",
  "content.publish",
  "campaign.broadcast",
  "ads.create",
  "ads.manage",
  "ads.budget_change",
  "ads.meta_publish",
  "learning.apply",
  "quote.send",
] as const;

export type ActionType = (typeof ACTION_TYPES)[number];
export type ActionMode = "auto" | "approval" | "blocked";
export type RiskLevel = "low" | "medium" | "high" | "critical";

export const actionRuleSchema = z.object({
  mode: z.enum(["auto", "approval", "blocked"]),
  spendCapCents: z.number().int().min(0).max(10_000_000_000).optional(),
  note: z.string().max(500).optional(),
});

export const automationPolicySchema = z.object({
  actionRules: z.record(z.string(), actionRuleSchema).default({}),
  approvalSpendThresholdCents: z.number().int().min(0).max(10_000_000_000).default(0),
  autoPublishContent: z.boolean().default(false),
  autoSendBroadcasts: z.boolean().default(false),
  autoManageAds: z.boolean().default(false),
});

export const evaluateActionSchema = z.object({
  // Route-level validation only: executable action types are a closed set.
  // Internal domain services construct inputs directly (some legacy types are
  // handled by their own executors) and are unaffected by this schema.
  actionType: z.enum(ACTION_TYPES),
  riskLevel: z.enum(["low", "medium", "high", "critical"]).optional(),
  spendCents: z.number().int().min(0).max(10_000_000_000).optional(),
  title: z.string().min(1).max(200).optional(),
  reason: z.string().max(1000).optional(),
  resourceType: z.string().max(100).optional(),
  resourceId: z.string().uuid().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  requestedBySource: z.enum(["user", "ai", "system"]).default("ai"),
});

export const createApprovalRequestSchema = evaluateActionSchema.extend({
  title: z.string().min(1).max(200),
  riskLevel: z.enum(["low", "medium", "high", "critical"]),
});

export const listApprovalsQuerySchema = z.object({
  status: z.enum(["pending", "approved", "executing", "executed", "failed", "rejected", "expired", "cancelled"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const decisionSchema = z.object({
  reason: z.string().max(1000).optional(),
});

export type AutomationPolicyInput = z.infer<typeof automationPolicySchema>;
export type EvaluateActionInput = z.infer<typeof evaluateActionSchema>;
export type CreateApprovalRequestInput = z.infer<typeof createApprovalRequestSchema>;