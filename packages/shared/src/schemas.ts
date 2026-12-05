import { z } from 'zod';

/* ============================================================
 * ENUMS (single source of truth — never redefine elsewhere)
 * ============================================================ */

export const CATEGORIES = [
  'web3', 'saas', 'gaming', 'voucher', 'grant',
  'bounty', 'education', 'gov', 'event', 'other',
] as const;
export type Category = typeof CATEGORIES[number];

export const VALUE_TYPES = [
  'token', 'credit', 'voucher', 'physical',
  'access', 'cash', 'nft', 'license', 'other',
] as const;
export type ValueType = typeof VALUE_TYPES[number];

export const SUBMISSION_STATUS = [
  'pending', 'extracting', 'needs_review',
  'verified', 'rejected', 'expired',
] as const;
export type SubmissionStatus = typeof SUBMISSION_STATUS[number];

export const RISK_LEVELS = ['low', 'medium', 'high', 'unknown'] as const;
export type RiskLevel = typeof RISK_LEVELS[number];

export const REPORT_REASONS = [
  'scam', 'phishing', 'expired', 'broken_link',
  'spam', 'misleading', 'other',
] as const;
export type ReportReason = typeof REPORT_REASONS[number];

export const SORT_OPTIONS = [
  'newest', 'deadline_soon', 'value_desc', 'effort_asc',
] as const;
export type SortOption = typeof SORT_OPTIONS[number];

export const API_ERROR_CODES = [
  'BAD_REQUEST', 'NOT_FOUND', 'RATE_LIMITED', 'UNAUTHORIZED',
  'FORBIDDEN', 'INTERNAL', 'UNAVAILABLE',
] as const;
export type ApiErrorCode = typeof API_ERROR_CODES[number];

/* ============================================================
 * CORE — Opportunity
 * ============================================================ */

export const EligibilitySchema = z.object({
  wallet:  z.boolean().default(false),
  account: z.boolean().default(false),
  kyc:     z.boolean().default(false),
  region:  z.array(z.string().length(2).toUpperCase()).max(50).default([]),
  tasks:   z.array(z.string().min(1).max(200)).max(20).default([]),
});
export type Eligibility = z.infer<typeof EligibilitySchema>;

export const OpportunityInputSchema = z.object({
  title:             z.string().trim().min(5).max(200),
  description:       z.string().trim().min(20).max(5000),
  source_url:        z.string().url().max(500),
  category:          z.enum(CATEGORIES),
  value_type:        z.enum(VALUE_TYPES),
  estimated_value:   z.number().nonnegative().max(1_000_000).optional(),
  effort_score:      z.number().int().min(1).max(5),
  eligibility:       EligibilitySchema,
  claim_method:      z.string().trim().min(5).max(500),
  deadline:          z.string().datetime({ offset: true }).nullable().optional(),
  source_reputation: z.number().int().min(0).max(100).default(50),
});
export type OpportunityInput = z.infer<typeof OpportunityInputSchema>;

export const OpportunitySchema = OpportunityInputSchema.extend({
  id:                  z.string().uuid(),
  risk_score:          z.number().int().min(0).max(100),
  risk_level:          z.enum(RISK_LEVELS),
  verification_status: z.enum(SUBMISSION_STATUS),
  notion_page_id:      z.string().nullable().optional(),
  created_at:          z.string().datetime(),
  updated_at:          z.string().datetime(),
});
export type Opportunity = z.infer<typeof OpportunitySchema>;

/* ============================================================
 * FILTERS & QUERY
 * ============================================================ */

export const OpportunityFilterSchema = z.object({
  category:        z.enum(CATEGORIES).optional(),
  value_type:      z.enum(VALUE_TYPES).optional(),
  region:          z.string().length(2).toUpperCase().optional(),
  status:          z.enum(SUBMISSION_STATUS).optional(),
  min_value:       z.coerce.number().nonnegative().optional(),
  max_value:       z.coerce.number().nonnegative().optional(),
  max_effort:      z.coerce.number().int().min(1).max(5).optional(),
  deadline_within: z.coerce.number().int().min(1).max(365).optional(),
  q:               z.string().trim().min(1).max(100).optional(),
  sort:            z.enum(SORT_OPTIONS).default('newest'),
  limit:           z.coerce.number().int().min(1).max(50).default(20),
  cursor:          z.string().max(500).optional(),
}).refine(
  d => d.min_value === undefined || d.max_value === undefined || d.min_value <= d.max_value,
  { message: 'min_value must be <= max_value', path: ['min_value'] },
);
export type OpportunityFilter = z.infer<typeof OpportunityFilterSchema>;

/* ============================================================
 * API ENVELOPE
 * ============================================================ */

export const ApiErrorSchema = z.object({
  code:    z.enum(API_ERROR_CODES),
  message: z.string(),
  details: z.record(z.unknown()).optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const ApiMetaSchema = z.object({
  request_id: z.string(),
  cached:     z.boolean(),
  took_ms:    z.number().int().nonnegative(),
});
export type ApiMeta = z.infer<typeof ApiMetaSchema>;

export const apiResponse = <T extends z.ZodType<unknown>>(data: T) =>
  z.object({
    data:  data.nullable(),
    meta:  ApiMetaSchema,
    error: ApiErrorSchema.optional(),
  });

export const paginated = <T extends z.ZodType<unknown>>(item: T) =>
  z.object({
    items:          z.array(item),
    next_cursor:    z.string().nullable(),
    total_estimate: z.number().int().nonnegative().optional(),
  });

export const OpportunityListResponseSchema = apiResponse(paginated(OpportunitySchema));
export const OpportunityDetailResponseSchema = apiResponse(OpportunitySchema);

/* ============================================================
 * SUBMISSIONS (async write path)
 * ============================================================ */

export const SubmissionAcceptedSchema = z.object({
  job_id:   z.string().regex(/^job_[a-zA-Z0-9]{20,}$/),
  status:   z.literal('queued'),
  poll_url: z.string().url().or(z.string().startsWith('/')),
});
export type SubmissionAccepted = z.infer<typeof SubmissionAcceptedSchema>;

export const SubmissionStatusSchema = z.object({
  job_id:          z.string(),
  status:          z.enum(SUBMISSION_STATUS),
  opportunity_id:  z.string().uuid().optional(),
  error_message:   z.string().optional(),
  submitted_at:    z.string().datetime(),
});
export type SubmissionStatusRecord = z.infer<typeof SubmissionStatusSchema>;

/* ============================================================
 * REPORTS
 * ============================================================ */

export const ReportInputSchema = z.object({
  opportunity_id: z.string().uuid(),
  reason:         z.enum(REPORT_REASONS),
  details:        z.string().max(1000).optional(),
  reporter_email: z.string().email().optional(),
});
export type ReportInput = z.infer<typeof ReportInputSchema>;

export const ReportAcceptedSchema = z.object({
  report_id: z.string().uuid(),
  status:    z.literal('received'),
});
export type ReportAccepted = z.infer<typeof ReportAcceptedSchema>;

/* ============================================================
 * CATEGORIES & STATS
 * ============================================================ */

export const CategoryStatSchema = z.object({
  category: z.enum(CATEGORIES),
  count:    z.number().int().nonnegative(),
});
export type CategoryStat = z.infer<typeof CategoryStatSchema>;

export const ValueTypeStatSchema = z.object({
  value_type: z.enum(VALUE_TYPES),
  count:      z.number().int().nonnegative(),
});
export type ValueTypeStat = z.infer<typeof ValueTypeStatSchema>;

export const StatsSchema = z.object({
  total_opportunities:  z.number().int().nonnegative(),
  active_opportunities: z.number().int().nonnegative(),
  by_category:          z.array(CategoryStatSchema),
  by_value_type:        z.array(ValueTypeStatSchema),
  updated_at:           z.string().datetime(),
});
export type Stats = z.infer<typeof StatsSchema>;

/* ============================================================
 * SEARCH SUGGEST
 * ============================================================ */

export const SuggestQuerySchema = z.object({
  q:     z.string().trim().min(2).max(50),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});
export type SuggestQuery = z.infer<typeof SuggestQuerySchema>;

export const SuggestResponseSchema = z.object({
  suggestions: z.array(z.object({
    text: z.string(),
    type: z.enum(['title', 'category', 'source']),
  })),
});
export type SuggestResponse = z.infer<typeof SuggestResponseSchema>;

/* ============================================================
 * HEALTH
 * ============================================================ */

export const HealthSchema = z.object({
  status: z.enum(['ok', 'degraded', 'down']),
  checks: z.object({
    db:    z.boolean(),
    cache: z.boolean(),
    queue: z.boolean(),
  }),
  version:   z.string(),
  timestamp: z.string().datetime(),
});
export type Health = z.infer<typeof HealthSchema>;

/* ============================================================
 * CONVENIENCE
 * ============================================================ */

export const UUIDSchema   = z.string().uuid();
export const JobIdSchema  = z.string().regex(/^job_[a-zA-Z0-9]{20,}$/);
