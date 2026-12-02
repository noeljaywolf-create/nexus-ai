import { z } from "zod";

export const connectAccountSchema = z.object({
  phoneNumberId: z.string().min(1).max(100),
  wabaId: z.string().max(100).optional(),
  displayPhone: z.string().max(30).optional(),
  accessToken: z.string().min(5).max(2000),
});

export type ConnectAccountInput = z.infer<typeof connectAccountSchema>;

export const listConversationsQuerySchema = z.object({
  status: z
    .enum(["open", "pending", "handoff", "closed"])
    .optional(),
  channel: z.string().trim().min(1).max(30).optional(),
  search: z.string().trim().max(150).optional(),
  assignment: z.enum(["mine", "unassigned", "assigned"]).optional(),
  queue: z.enum(["needs-reply", "handoffs", "follow-ups"]).optional(),
  sort: z.enum(["recent", "oldest"]).default("recent"),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListConversationsQuery = z.infer<
  typeof listConversationsQuerySchema
>;

export const conversationMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

export type ConversationMessagesQuery = z.infer<typeof conversationMessagesQuerySchema>;

export const replySchema = z.object({
  text: z.string().min(1).max(4000),
});

export type ReplyInput = z.infer<typeof replySchema>;

export const handoffSchema = z.object({
  reason: z.string().max(500).optional(),
});

export type HandoffInput = z.infer<typeof handoffSchema>;

export const resumeSchema = z.object({
  reason: z.string().max(500).optional(),
});

export const updateConversationSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  notes: z.string().max(4000).nullable().optional(),
  assignedUserId: z.string().uuid().nullable().optional(),
});

export const assistReplySchema = z.object({
  text: z.string().min(1).max(4000),
  suggestionIndex: z.number().int().min(0).max(2).optional(),
  snapshotId: z.string().uuid().optional(),
});

export const templateSchema = z.object({
  name: z.string().regex(/^[a-z0-9_]+$/).max(512),
  languageCode: z.string().min(2).max(20),
  components: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
});
export type TemplateInput = z.infer<typeof templateSchema>;

export const mediaSchema = z.object({
  type: z.enum(["image", "audio", "video", "document"]),
  link: z.url().refine((value) => new URL(value).protocol === "https:", "Media link must use HTTPS"),
  caption: z.string().max(1024).optional(),
  filename: z.string().max(255).optional(),
}).superRefine((value, context) => {
  if (value.type === "audio" && value.caption) {
    context.addIssue({ code: "custom", message: "Audio does not support captions", path: ["caption"] });
  }
  if (value.type !== "document" && value.filename) {
    context.addIssue({ code: "custom", message: "Only documents support filenames", path: ["filename"] });
  }
});
export type MediaInput = z.infer<typeof mediaSchema>;
