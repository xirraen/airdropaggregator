import { z } from "zod";

const UuidSchema = z.string().uuid();
const IsoDateTimeSchema = z.string().datetime({ offset: true });
const SourceUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  }, "Only HTTP and HTTPS source URLs are allowed.");
const CategorySchema = z.string().trim().min(1).max(64);
const RegionCodeSchema = z.string().trim().min(2).max(8);

export const ValueTypeSchema = z.enum([
  "token",
  "cash",
  "points",
  "nft",
  "other",
  "unknown",
]);

export const OpportunityStatusSchema = z.enum([
  "pending",
  "needs_review",
  "verified",
  "rejected",
  "expired",
]);

export const EligibilityItemSchema = z
  .object({
    label: z.string().trim().min(1).max(240),
    required: z.boolean(),
  })
  .strict();

export const OpportunitySchema = z
  .object({
    id: UuidSchema,
    title: z.string().min(1).max(240),
    category: CategorySchema,
    description: z.string().max(12000).nullable(),
    source_url: SourceUrlSchema,
    value_type: ValueTypeSchema,
    estimated_value: z.number().nonnegative().nullable(),
    value_currency: z.string().trim().min(1).max(12).nullable(),
    effort_score: z.number().int().min(1).max(5).nullable(),
    risk_score: z.number().int().min(0).max(100).nullable(),
    deadline: IsoDateTimeSchema.nullable(),
    region_codes: z.array(RegionCodeSchema).max(100),
    eligibility: z.array(EligibilityItemSchema).max(50),
    status: OpportunityStatusSchema,
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();

export const FeedQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    category: CategorySchema.optional(),
    value_type: ValueTypeSchema.optional(),
    region: RegionCodeSchema.optional(),
    deadline_window: z.enum(["24h", "7d", "30d", "no_deadline"]).optional(),
    cursor: z.string().max(2048).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const SubmissionInputSchema = z
  .object({
    title: z.string().trim().min(4).max(240),
    category: CategorySchema,
    description: z.string().trim().max(12000).optional(),
    source_url: SourceUrlSchema,
    value_type: ValueTypeSchema,
    estimated_value: z.number().nonnegative().nullable().optional(),
    value_currency: z.string().trim().min(1).max(12).nullable().optional(),
    deadline: IsoDateTimeSchema.nullable().optional(),
    region_codes: z.array(RegionCodeSchema).max(100).default([]),
    eligibility: z.array(EligibilityItemSchema).max(50).default([]),
  })
  .strict();

export const ApiMetaSchema = z
  .object({
    request_id: UuidSchema,
    cached: z.boolean(),
    took_ms: z.number().int().nonnegative(),
  })
  .strict();

export const ApiErrorSchema = z
  .object({
    code: z.string().min(1).max(80),
    message: z.string().min(1).max(1000),
  })
  .strict();

export const ApiErrorEnvelopeSchema = z
  .object({
    data: z.null(),
    meta: ApiMetaSchema,
    error: ApiErrorSchema,
  })
  .strict();

export function createApiEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z
    .object({
      data: dataSchema.nullable(),
      meta: ApiMetaSchema,
      error: ApiErrorSchema.optional(),
    })
    .strict();
}

export const OpportunityPageSchema = z
  .object({
    items: z.array(OpportunitySchema).max(50),
    next_cursor: z.string().max(2048).nullable(),
  })
  .strict();

export const OpportunityListEnvelopeSchema =
  createApiEnvelopeSchema(OpportunityPageSchema);

export const OpportunityEnvelopeSchema =
  createApiEnvelopeSchema(OpportunitySchema);

export const QueuedJobDataSchema = z
  .object({
    job_id: z.string().min(1).max(256),
    status: z.literal("queued"),
  })
  .strict();

export const QueuedJobEnvelopeSchema =
  createApiEnvelopeSchema(QueuedJobDataSchema);

export const JobBaseSchema = z
  .object({
    idempotency_key: z.string().min(16).max(128),
    request_id: UuidSchema.optional(),
    issued_at: IsoDateTimeSchema,
  })
  .strict();

export const IngestSourceJobSchema = JobBaseSchema.extend({
  type: z.literal("ingest.source"),
  source_id: UuidSchema,
  source_key: z.string().trim().min(1).max(80),
  cursor: z.string().max(2048).nullable().optional(),
});

export const ExtractAiJobSchema = JobBaseSchema.extend({
  type: z.literal("extract.ai"),
  opportunity_id: UuidSchema,
});

export const SubmissionCreateJobSchema = JobBaseSchema.extend({
  type: z.literal("submission.create"),
  submission: SubmissionInputSchema,
  request_fingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
});

export const ReviewSyncJobSchema = JobBaseSchema.extend({
  type: z.literal("review.sync"),
  cursor: z.string().max(2048).nullable().optional(),
});

export const NotifyFanoutJobSchema = JobBaseSchema.extend({
  type: z.literal("notify.fanout"),
  batch_size: z.number().int().min(1).max(100),
  cursor: z.string().max(2048).nullable().optional(),
});

export const ExpireSweepJobSchema = JobBaseSchema.extend({
  type: z.literal("expire.sweep"),
  cutoff: IsoDateTimeSchema.optional(),
  batch_size: z.number().int().min(1).max(500).default(100),
});

export const AuditErrorJobSchema = JobBaseSchema.extend({
  type: z.literal("audit.error"),
  events: z
    .array(
      z
        .object({
          request_id: UuidSchema,
          service: z.string().min(1).max(32),
          message: z.string().min(1).max(1000),
          code: z.string().max(80).optional(),
        })
        .strict(),
    )
    .min(1)
    .max(100),
});

export const JobPayloadSchema = z.discriminatedUnion("type", [
  IngestSourceJobSchema,
  ExtractAiJobSchema,
  SubmissionCreateJobSchema,
  ReviewSyncJobSchema,
  NotifyFanoutJobSchema,
  ExpireSweepJobSchema,
  AuditErrorJobSchema,
]);

export type ValueType = z.infer<typeof ValueTypeSchema>;
export type OpportunityStatus = z.infer<typeof OpportunityStatusSchema>;
export type EligibilityItem = z.infer<typeof EligibilityItemSchema>;
export type Opportunity = z.infer<typeof OpportunitySchema>;
export type FeedQuery = z.infer<typeof FeedQuerySchema>;
export type SubmissionInput = z.infer<typeof SubmissionInputSchema>;
export type ApiMeta = z.infer<typeof ApiMetaSchema>;
export type ApiError = z.infer<typeof ApiErrorSchema>;
export type JobPayload = z.infer<typeof JobPayloadSchema>;
