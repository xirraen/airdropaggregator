import { z } from 'zod';
import { SORT_OPTIONS, UUIDSchema, type SortOption } from '@pkg/shared/schemas';
import type { Opportunity } from '@pkg/shared/schemas';

const CursorSchema = z
  .object({
    sort: z.enum(SORT_OPTIONS),
    id: UUIDSchema,
    value: z.string().max(64).nullable(),
  })
  .strict()
  .superRefine((cursor, context) => {
    if (cursor.value === null) return;
    if (cursor.sort === 'newest' || cursor.sort === 'deadline_soon') {
      if (!Number.isFinite(Date.parse(cursor.value))) {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid timestamp cursor.' });
      }
      return;
    }
    if (!Number.isFinite(Number(cursor.value)) || Number(cursor.value) < 0) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid numeric cursor.' });
    }
    if (cursor.sort === 'effort_asc' && !Number.isInteger(Number(cursor.value))) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid effort cursor.' });
    }
  });

export type OpportunityCursor = z.infer<typeof CursorSchema>;

export function encodeCursor(cursor: OpportunityCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeCursor(token: string, expectedSort: SortOption): OpportunityCursor {
  if (token.length > 500) throw new Error('Cursor is too long.');

  const base64 = token.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const json = new TextDecoder().decode(bytes);
  const input: unknown = JSON.parse(json);
  const parsed = CursorSchema.parse(input);

  if (parsed.sort !== expectedSort) throw new Error('Cursor sort does not match request sort.');
  return parsed;
}

export function cursorFromOpportunity(
  opportunity: Opportunity,
  sort: SortOption,
): OpportunityCursor {
  let value: string | null;
  switch (sort) {
    case 'newest':
      value = opportunity.created_at;
      break;
    case 'deadline_soon':
      value = opportunity.deadline ?? null;
      break;
    case 'value_desc':
      value = opportunity.estimated_value === undefined
        ? null
        : String(opportunity.estimated_value);
      break;
    case 'effort_asc':
      value = String(opportunity.effort_score);
      break;
  }

  return CursorSchema.parse({ sort, id: opportunity.id, value });
}
