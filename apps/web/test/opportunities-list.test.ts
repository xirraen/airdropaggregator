import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupServer } from 'msw/node';
import type { Opportunity } from '@pkg/shared/schemas';
import type { Env } from '../src/env.js';

const mocks = vi.hoisted(() => ({
  listOpportunities: vi.fn(),
  getCache: vi.fn(),
  setCache: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('../src/lib/db.js', () => ({
  listOpportunities: mocks.listOpportunities,
}));

vi.mock('../src/lib/cache.js', () => ({
  getCache: mocks.getCache,
  setCache: mocks.setCache,
  rateLimit: mocks.rateLimit,
}));

import { handleListOpportunities } from '../src/routes/public/opportunities-list.js';

// The handler must not call external services directly. Any outbound request
// becomes an unhandled MSW request and fails the test.
const server = setupServer();

const createAuditPublisher = () => ({
  publish: vi.fn(async (_event: string) => undefined),
});

const env: Env = {
  DATABASE_URL: 'postgresql://unit-test.invalid/db',
  UPSTASH_REDIS_URL: 'https://redis.unit-test.invalid',
  UPSTASH_REDIS_TOKEN: 'unit-test-token',
  AUDIT_LOG_PUBLISHER: createAuditPublisher(),
};

function opportunity(id: string, createdAt: string, overrides: Partial<Opportunity> = {}): Opportunity {
  return {
    id,
    title: 'Example verified opportunity',
    description: 'A verified opportunity with a sufficiently long description.',
    source_url: 'https://example.com/campaign',
    category: 'web3',
    value_type: 'token',
    estimated_value: 125,
    effort_score: 2,
    eligibility: {
      wallet: false,
      account: false,
      kyc: false,
      region: ['ID'],
      tasks: ['Complete the campaign tasks'],
    },
    claim_method: 'Visit the official source and follow its instructions.',
    source_reputation: 80,
    risk_score: 12,
    risk_level: 'low',
    verification_status: 'verified',
    created_at: createdAt,
    updated_at: createdAt,
    ...overrides,
  };
}

function request(path = '/api/opportunities'): Request {
  return new Request(`https://unit.test${path}`, {
    headers: { 'CF-Connecting-IP': '192.0.2.12' },
  });
}

function responseBody(response: Response): Promise<{
  data: { items: Opportunity[]; next_cursor: string | null } | null;
  meta: { request_id: string; cached: boolean; took_ms: number };
  error?: { code: string; message: string };
}> {
  return response.json() as Promise<{
    data: { items: Opportunity[]; next_cursor: string | null } | null;
    meta: { request_id: string; cached: boolean; took_ms: number };
    error?: { code: string; message: string };
  }>;
}

const defaultRows = [
  opportunity('00000000-0000-4000-8000-000000000001', '2026-12-05T10:00:00.000Z'),
];

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listOpportunities.mockResolvedValue(defaultRows);
  mocks.getCache.mockResolvedValue(null);
  mocks.setCache.mockResolvedValue(undefined);
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfter: 60 });
});

describe('GET /api/opportunities', () => {
  it('validates inputs, defaults limit to 20, rejects limit=0 and min_value > max_value', async () => {
    const defaultResponse = await handleListOpportunities(request(), env);
    expect(defaultResponse.status).toBe(200);
    expect(mocks.listOpportunities).toHaveBeenCalledWith(
      env,
      expect.objectContaining({ limit: 20 }),
      null,
    );

    const invalidLimit = await handleListOpportunities(request('/api/opportunities?limit=0'), env);
    expect(invalidLimit.status).toBe(400);

    const invalidRange = await handleListOpportunities(
      request('/api/opportunities?min_value=200&max_value=100'),
      env,
    );
    expect(invalidRange.status).toBe(400);
  });

  it('serves an identical second request from cache without calling the DB again', async () => {
    const cache = new Map<string, unknown>();
    mocks.getCache.mockImplementation(async (_env: Env, key: string) => cache.get(key) ?? null);
    mocks.setCache.mockImplementation(async (_env: Env, key: string, value: unknown) => {
      cache.set(key, value);
    });

    const first = await handleListOpportunities(request('/api/opportunities?limit=2'), env);
    const second = await handleListOpportunities(request('/api/opportunities?limit=2'), env);
    const body = await responseBody(second);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(body.meta.cached).toBe(true);
    expect(second.headers.get('X-Cache')).toBe('HIT');
    expect(mocks.listOpportunities).toHaveBeenCalledTimes(1);
    expect(second.headers.get('Cache-Control')).toBe(
      'public, max-age=60, stale-while-revalidate=300',
    );
  });

  it('trims limit+1 rows and returns a decodable cursor for the next page', async () => {
    const firstPageRows = [
      opportunity('00000000-0000-4000-8000-000000000001', '2026-12-05T10:00:00.000Z'),
      opportunity('00000000-0000-4000-8000-000000000002', '2026-12-05T09:00:00.000Z'),
      opportunity('00000000-0000-4000-8000-000000000003', '2026-12-05T08:00:00.000Z'),
    ];
    const secondPageRows = [
      opportunity('00000000-0000-4000-8000-000000000004', '2026-12-05T07:00:00.000Z'),
    ];
    mocks.listOpportunities.mockImplementation(
      async (_env: Env, _filters: unknown, cursor: unknown) =>
        cursor === null ? firstPageRows : secondPageRows,
    );

    const first = await handleListOpportunities(request('/api/opportunities?limit=2'), env);
    const firstBody = await responseBody(first);
    expect(firstBody.data?.items).toHaveLength(2);
    expect(firstBody.data?.next_cursor).toBeTruthy();

    const nextCursor = firstBody.data?.next_cursor;
    if (!nextCursor) throw new Error('Expected next_cursor from the first page.');
    const decoded = JSON.parse(
      atob(nextCursor.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(nextCursor.length / 4) * 4, '=')),
    ) as { id: string; sort: string; value: string | null };
    expect(decoded.id).toBe('00000000-0000-4000-8000-000000000002');
    expect(decoded.sort).toBe('newest');

    const second = await handleListOpportunities(
      request(`/api/opportunities?limit=2&cursor=${encodeURIComponent(nextCursor)}`),
      env,
    );
    const secondBody = await responseBody(second);
    expect(secondBody.data?.items).toHaveLength(1);
    expect(secondBody.data?.items[0]?.id).toBe('00000000-0000-4000-8000-000000000004');
    expect(mocks.listOpportunities).toHaveBeenCalledTimes(2);
  });

  it('returns 429 with Retry-After on the 31st request in a 60-second window', async () => {
    let count = 0;
    mocks.rateLimit.mockImplementation(async () => {
      count += 1;
      return { allowed: count <= 30, retryAfter: 37 };
    });

    let lastResponse: Response | undefined;
    for (let index = 0; index < 31; index += 1) {
      lastResponse = await handleListOpportunities(request(), env);
    }

    expect(lastResponse?.status).toBe(429);
    expect(lastResponse?.headers.get('Retry-After')).toBe('37');
    expect(lastResponse?.headers.get('X-Request-Id')).toBeTruthy();
  });

  it('defaults the SQL status filter to verified when status is omitted', async () => {
    await handleListOpportunities(request('/api/opportunities?limit=20'), env);
    const filters = mocks.listOpportunities.mock.calls[0]?.[1] as { status?: string } | undefined;
    expect(filters?.status).toBe('verified');
  });

  it('uses the same request_id for an error response and its audit event', async () => {
    mocks.listOpportunities.mockRejectedValue(new Error('database unavailable'));

    const response = await handleListOpportunities(request(), env);
    const body = await responseBody(response);
    const publisher = env.AUDIT_LOG_PUBLISHER;

    expect(response.status).toBe(500);
    expect(publisher?.publish).toHaveBeenCalledTimes(1);
    const publishMock = publisher?.publish as unknown as { mock: { calls: unknown[][] } };
    const serialized = String(publishMock.mock.calls[0]?.[0]);
    const event = JSON.parse(serialized) as { request_id: string };
    expect(event.request_id).toBe(body.meta.request_id);
  });
});
