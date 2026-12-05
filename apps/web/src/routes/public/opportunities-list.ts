import {
  OpportunityFilterSchema,
  OpportunityListResponseSchema,
  type Opportunity,
  type OpportunityFilter,
  type SortOption,
} from '@pkg/shared/schemas';
import type { Env } from '../../env.js';
import { getCache, rateLimit, setCache, type RateLimitResult } from '../../lib/cache.js';
import { cursorFromOpportunity, decodeCursor, encodeCursor, type OpportunityCursor } from '../../lib/cursor.js';
import { listOpportunities } from '../../lib/db.js';
import { logError } from '../../lib/logger.js';

const CACHE_TTL_SECONDS = 300;
const RATE_LIMIT = 30;
const RATE_WINDOW_SECONDS = 60;
const CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=300';

type PageData = {
  items: Opportunity[];
  next_cursor: string | null;
};

type NormalizedFilters = OpportunityFilter & {
  status: NonNullable<OpportunityFilter['status']>;
};

function createHeaders(requestId: string, cacheStatus?: 'HIT' | 'MISS' | 'BYPASS'): Headers {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Request-Id': requestId,
  });
  if (cacheStatus) headers.set('X-Cache', cacheStatus);
  return headers;
}

function createErrorResponse(
  env: Env,
  requestId: string,
  startedAt: number,
  status: number,
  code: 'BAD_REQUEST' | 'RATE_LIMITED' | 'INTERNAL' | 'UNAVAILABLE',
  message: string,
  eventName: string,
  retryAfter?: number,
): Response {
  logError(env, {
    request_id: requestId,
    event_name: eventName,
    message,
    error_code: code,
  });

  const body = {
    data: null,
    meta: {
      request_id: requestId,
      cached: false,
      took_ms: Math.max(0, Math.round(performance.now() - startedAt)),
    },
    error: { code, message },
  };
  const parsed = OpportunityListResponseSchema.safeParse(body);
  const headers = createHeaders(requestId);
  if (retryAfter !== undefined) headers.set('Retry-After', String(retryAfter));

  return new Response(JSON.stringify(parsed.success ? parsed.data : body), {
    status,
    headers,
  });
}

async function hashFilters(filters: NormalizedFilters): Promise<string> {
  const { cursor: _cursor, ...normalized } = filters;
  const bytes = new TextEncoder().encode(JSON.stringify(normalized));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 12), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

function createPageCursor(items: Opportunity[], sort: SortOption, hasMore: boolean): string | null {
  if (!hasMore || items.length === 0) return null;
  const lastItem = items[items.length - 1];
  if (!lastItem) return null;
  return encodeCursor(cursorFromOpportunity(lastItem, sort));
}

function createSuccessResponse(
  page: PageData,
  requestId: string,
  startedAt: number,
  cached: boolean,
  cacheStatus: 'HIT' | 'MISS' | 'BYPASS',
): Response {
  const body = {
    data: page,
    meta: {
      request_id: requestId,
      cached,
      took_ms: Math.max(0, Math.round(performance.now() - startedAt)),
    },
  };
  const parsed = OpportunityListResponseSchema.parse(body);
  const headers = createHeaders(requestId, cacheStatus);
  headers.set('Cache-Control', CACHE_CONTROL);

  return new Response(JSON.stringify(parsed), { status: 200, headers });
}

async function handleListOpportunitiesInternal(
  req: Request,
  env: Env,
  requestId: string,
  startedAt: number,
): Promise<Response> {
  const url = new URL(req.url);
  const rawQuery = Object.fromEntries(url.searchParams.entries());
  const validation = OpportunityFilterSchema.safeParse(rawQuery);

  if (!validation.success) {
    return createErrorResponse(
      env,
      requestId,
      startedAt,
      400,
      'BAD_REQUEST',
      'Query parameters are invalid.',
      'opportunities.list.validation_failed',
    );
  }

  const filters: NormalizedFilters = {
    ...validation.data,
    status: validation.data.status ?? 'verified',
  };

  let cursor: OpportunityCursor | null = null;
  if (filters.cursor) {
    try {
      cursor = decodeCursor(filters.cursor, filters.sort);
    } catch {
      return createErrorResponse(
        env,
        requestId,
        startedAt,
        400,
        'BAD_REQUEST',
        'Cursor is invalid or does not match the requested sort.',
        'opportunities.list.cursor_invalid',
      );
    }
  }

  const clientIp = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  let limitResult: RateLimitResult;
  try {
    limitResult = await rateLimit(
      env,
      clientIp,
      '/api/opportunities',
      RATE_LIMIT,
      RATE_WINDOW_SECONDS,
    );
  } catch {
    return createErrorResponse(
      env,
      requestId,
      startedAt,
      503,
      'UNAVAILABLE',
      'Rate-limit service is temporarily unavailable.',
      'opportunities.list.rate_limit_unavailable',
      RATE_WINDOW_SECONDS,
    );
  }

  if (!limitResult.allowed) {
    return createErrorResponse(
      env,
      requestId,
      startedAt,
      429,
      'RATE_LIMITED',
      'Too many requests. Retry after the rate-limit window.',
      'opportunities.list.rate_limited',
      limitResult.retryAfter,
    );
  }

  let cacheKey: string;
  try {
    const filterHash = await hashFilters(filters);
    const pageToken = filters.cursor ?? 'first';
    cacheKey = `feed:${pageToken}:${filterHash}`;
  } catch {
    return createErrorResponse(
      env,
      requestId,
      startedAt,
      500,
      'INTERNAL',
      'Unable to prepare the opportunity cache key.',
      'opportunities.list.cache_key_failed',
    );
  }

  let cacheReadFailed = false;
  try {
    const cachedPage = await getCache<PageData>(env, cacheKey);
    if (cachedPage) {
      return createSuccessResponse(cachedPage, requestId, startedAt, true, 'HIT');
    }
  } catch {
    cacheReadFailed = true;
    logError(env, {
      request_id: requestId,
      event_name: 'opportunities.list.cache_read_failed',
      message: 'Feed cache read failed; serving from Neon.',
      error_code: 'CACHE_READ_FAILED',
    });
  }

  let rows: Opportunity[];
  try {
    rows = await listOpportunities(env, filters, cursor);
  } catch {
    return createErrorResponse(
      env,
      requestId,
      startedAt,
      500,
      'INTERNAL',
      'Unable to load opportunities.',
      'opportunities.list.database_query_failed',
    );
  }

  const hasMore = rows.length > filters.limit;
  const items = rows.slice(0, filters.limit);
  const page: PageData = {
    items,
    next_cursor: createPageCursor(items, filters.sort, hasMore),
  };

  let cacheStatus: 'MISS' | 'BYPASS' = cacheReadFailed ? 'BYPASS' : 'MISS';
  try {
    await setCache(env, cacheKey, page, CACHE_TTL_SECONDS);
  } catch {
    cacheStatus = 'BYPASS';
    logError(env, {
      request_id: requestId,
      event_name: 'opportunities.list.cache_write_failed',
      message: 'Feed cache write failed; returning the database result.',
      error_code: 'CACHE_WRITE_FAILED',
    });
  }

  return createSuccessResponse(page, requestId, startedAt, false, cacheStatus);
}

export async function handleListOpportunities(req: Request, env: Env): Promise<Response> {
  const requestId = crypto.randomUUID();
  const startedAt = performance.now();
  try {
    return await handleListOpportunitiesInternal(req, env, requestId, startedAt);
  } catch {
    return createErrorResponse(
      env,
      requestId,
      startedAt,
      500,
      'INTERNAL',
      'Unexpected error while loading opportunities.',
      'opportunities.list.unhandled_error',
    );
  }
}
