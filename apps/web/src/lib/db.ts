import { neon } from '@neondatabase/serverless';
import { OpportunitySchema, type Opportunity, type OpportunityFilter } from '@pkg/shared/schemas';
import type { Env } from '../env.js';
import type { OpportunityCursor } from './cursor.js';
import { z } from 'zod';

const DatabaseOpportunitySchema = OpportunitySchema.extend({
  estimated_value: z.number().nonnegative().nullable().optional(),
  deadline: z.string().nullable().optional(),
  notion_page_id: z.string().nullable().optional(),
});

export async function listOpportunities(
  env: Env,
  filters: OpportunityFilter & { status: NonNullable<OpportunityFilter['status']> },
  cursor: OpportunityCursor | null,
): Promise<Opportunity[]> {
  const sql = neon(env.DATABASE_URL);
  const status = filters.status ?? 'verified';
  const cursorId = cursor?.id ?? null;
  const cursorValue = cursor?.value ?? null;

  // Every dynamic value below is a bound SQL parameter in Neon’s tagged-template API.
  // No user-controlled text is concatenated into SQL source.
  const rawRows: unknown = await sql`
    SELECT
      id::text AS id,
      title,
      description,
      source_url,
      category,
      value_type,
      estimated_value::float8 AS estimated_value,
      effort_score::int AS effort_score,
      jsonb_build_object(
        'wallet', false,
        'account', false,
        'kyc', false,
        'region', COALESCE(region_codes, ARRAY[]::text[]),
        'tasks', CASE
          WHEN jsonb_typeof(eligibility) = 'array' THEN eligibility
          ELSE '[]'::jsonb
        END
      ) AS eligibility,
      COALESCE(claim_method, 'Visit the official source for claim instructions.') AS claim_method,
      COALESCE(source_reputation, 50)::int AS source_reputation,
      COALESCE(risk_score, 50)::int AS risk_score,
      CASE
        WHEN risk_score IS NULL THEN 'unknown'
        WHEN risk_score <= 25 THEN 'low'
        WHEN risk_score <= 60 THEN 'medium'
        ELSE 'high'
      END AS risk_level,
      verification_status,
      notion_page_id,
      CASE WHEN deadline IS NULL THEN NULL ELSE
        to_char(deadline AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      END AS deadline,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
    FROM opportunities
    WHERE verification_status = ${status}
      AND deleted_at IS NULL
      AND char_length(description) BETWEEN 20 AND 5000
      AND (${filters.category ?? null}::text IS NULL OR category = ${filters.category ?? null})
      AND (${filters.value_type ?? null}::text IS NULL OR value_type = ${filters.value_type ?? null})
      AND (${filters.region ?? null}::text IS NULL OR region_codes @> ARRAY[${filters.region ?? ''}]::text[])
      AND (${filters.min_value ?? null}::numeric IS NULL OR estimated_value >= ${filters.min_value ?? null})
      AND (${filters.max_value ?? null}::numeric IS NULL OR estimated_value <= ${filters.max_value ?? null})
      AND (${filters.max_effort ?? null}::smallint IS NULL OR effort_score <= ${filters.max_effort ?? null})
      AND (
        ${filters.deadline_within ?? null}::int IS NULL
        OR (
          deadline IS NOT NULL
          AND deadline > now()
          AND deadline <= now() + (${filters.deadline_within ?? null}::int * interval '1 day')
        )
      )
      AND (
        ${filters.q ?? null}::text IS NULL
        OR search_tsv @@ plainto_tsquery('simple', ${filters.q ?? null})
      )
      AND (
        ${cursor === null}
        OR (
          ${cursor?.sort === 'newest'}
          AND (
            created_at < ${cursorValue}::timestamptz
            OR (created_at = ${cursorValue}::timestamptz AND id < ${cursorId}::uuid)
          )
        )
        OR (
          ${cursor?.sort === 'deadline_soon'}
          AND (
            (${cursorValue === null} AND deadline IS NULL AND id > ${cursorId}::uuid)
            OR (
              ${cursorValue !== null}
              AND (
                deadline IS NULL
                OR deadline > ${cursorValue}::timestamptz
                OR (deadline = ${cursorValue}::timestamptz AND id > ${cursorId}::uuid)
              )
            )
          )
        )
        OR (
          ${cursor?.sort === 'value_desc'}
          AND (
            (${cursorValue === null} AND estimated_value IS NULL AND id > ${cursorId}::uuid)
            OR (
              ${cursorValue !== null}
              AND (
                estimated_value IS NULL
                OR estimated_value < ${cursorValue}::numeric
                OR (estimated_value = ${cursorValue}::numeric AND id > ${cursorId}::uuid)
              )
            )
          )
        )
        OR (
          ${cursor?.sort === 'effort_asc'}
          AND (
            (${cursorValue === null} AND effort_score IS NULL AND id > ${cursorId}::uuid)
            OR (
              ${cursorValue !== null}
              AND (
                effort_score IS NULL
                OR effort_score > ${cursorValue}::smallint
                OR (effort_score = ${cursorValue}::smallint AND id > ${cursorId}::uuid)
              )
            )
          )
        )
      )
    ORDER BY
      CASE WHEN ${filters.sort} = 'newest' THEN created_at END DESC,
      CASE WHEN ${filters.sort} = 'deadline_soon' THEN (deadline IS NULL)::int END ASC,
      CASE WHEN ${filters.sort} = 'deadline_soon' THEN deadline END ASC,
      CASE WHEN ${filters.sort} = 'value_desc' THEN (estimated_value IS NULL)::int END ASC,
      CASE WHEN ${filters.sort} = 'value_desc' THEN estimated_value END DESC,
      CASE WHEN ${filters.sort} = 'effort_asc' THEN (effort_score IS NULL)::int END ASC,
      CASE WHEN ${filters.sort} = 'effort_asc' THEN effort_score END ASC,
      CASE WHEN ${filters.sort} = 'newest' THEN id END DESC,
      CASE WHEN ${filters.sort} <> 'newest' THEN id END ASC
    LIMIT ${filters.limit + 1}
  `;

  const rows = z.array(DatabaseOpportunitySchema).parse(rawRows);
  return rows.map((row) => OpportunitySchema.parse({
    ...row,
    estimated_value: row.estimated_value ?? undefined,
    deadline: row.deadline ?? undefined,
    notion_page_id: row.notion_page_id ?? undefined,
  }));
}
