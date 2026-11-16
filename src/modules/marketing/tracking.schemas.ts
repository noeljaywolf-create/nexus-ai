import { z } from "zod";

export const TRACKING_EVENT_TYPES = [
  "impression",
  "click",
  "lead",
  "message_sent",
  "reply",
  "qualified",
  "handoff",
  "converted",
  "spend",
  "refunded",
] as const;

export type TrackingEventType = (typeof TRACKING_EVENT_TYPES)[number];

export const trackingEventSchema = z
  .object({
    eventType: z.enum(TRACKING_EVENT_TYPES),
    /** Attribution target: either an id or the campaign's external ref. */
    campaignId: z.uuid().optional(),
    externalRef: z.string().trim().min(1).max(200).optional(),
    /** Idempotency key. Reusing it never double-counts an event. */
    externalId: z.string().trim().min(1).max(200).optional(),
    contactId: z.uuid().optional(),
    waId: z.string().trim().min(1).max(40).optional(),
    phone: z.string().trim().min(3).max(30).optional(),
    email: z.email().max(255).optional(),
    contactName: z.string().trim().min(1).max(200).optional(),
    score: z.number().int().min(0).max(100).optional(),
    /** Monetary value in cents (revenue for converted, cost for spend/click/impression). */
    valueCents: z.number().int().min(0).max(2_000_000_000).optional(),
    currency: z.string().trim().toUpperCase().length(3).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    occurredAt: z.iso.datetime().optional(),
  })
  .refine((value) => !(value.campaignId && value.externalRef), {
    message: "Send campaignId or externalRef, not both",
    path: ["externalRef"],
  });

export type TrackingEventInput = z.infer<typeof trackingEventSchema>;
