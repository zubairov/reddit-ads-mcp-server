import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import {
  RedditApiError,
  RedditHttpClient,
  pathId,
  resolveApiUrl,
  retryDelayMs,
} from '../src/reddit/http.js';
import {
  type RecordedCall,
  type Reply,
  coreConfig,
  isTokenCall,
  stubFetch,
  tokenReply,
} from './fixtures-core.js';

const BASE = 'https://ads-api.reddit.com/api/v3';

/**
 * A client whose token endpoint always answers and whose API answers come from
 * `route`. Waits are recorded instead of slept.
 */
function harness(route: (call: RecordedCall, n: number) => Reply) {
  const cfg = coreConfig();
  let tokenCalls = 0;
  let apiN = 0;
  const api: RecordedCall[] = [];
  const f = stubFetch((call) => {
    if (isTokenCall(call)) return tokenReply({ access_token: `access-${++tokenCalls}` });
    api.push(call);
    return route(call, ++apiN);
  });
  const waits: number[] = [];
  const http = new RedditHttpClient(cfg, new TokenManager(cfg, f.impl), f.impl, async (ms) => {
    waits.push(ms);
  });
  return { http, api, waits, all: f.calls, tokenCalls: () => tokenCalls };
}

afterEach(() => vi.restoreAllMocks());

/** The client logs every retry to stderr; keep the test output clean. */
const quiet = () => vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

describe('RedditHttpClient URL handling', () => {
  it('joins a path to the API base with or without a leading slash', async () => {
    const h = harness(() => ({ json: { data: {} } }));
    await h.http.request('GET', '/me');
    await h.http.request('GET', 'me');
    await h.http.request('GET', '//me');
    expect(h.api.map((c) => c.url)).toEqual([`${BASE}/me`, `${BASE}/me`, `${BASE}/me`]);
  });

  it('adds query parameters, encodes them and skips undefined ones', async () => {
    const h = harness(() => ({ json: { data: [] } }));
    await h.http.request('GET', '/ad_accounts/a/ads', {
      query: { 'page.size': 100, campaign_id: 'c 1&x', ad_group_id: undefined, zero: 0 },
    });
    const url = new URL(h.api[0]!.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/ad_accounts/a/ads`);
    expect([...url.searchParams]).toEqual([
      ['page.size', '100'],
      ['campaign_id', 'c 1&x'],
      ['zero', '0'],
    ]);
  });

  it('keeps a query string already in the path and overrides a repeated key', async () => {
    const h = harness(() => ({ json: { data: [] } }));
    await h.http.request('GET', '/x?page.token=abc&page.size=5', { query: { 'page.size': 50 } });
    expect(h.api[0]!.url).toBe(`${BASE}/x?page.token=abc&page.size=50`);
  });

  it('follows an absolute URL on the API origin with the bearer token', async () => {
    const h = harness(() => ({ json: { data: [] } }));
    const next = 'https://ads-api.reddit.com/api/v3/ad_accounts/a/campaigns?page.token=p2';
    await h.http.request('GET', next);
    expect(h.api[0]!.url).toBe(next);
    expect(h.api[0]!.headers.Authorization).toBe('Bearer access-1');
  });

  it.each([
    'https://evil.example/api/v3/me',
    'http://ads-api.reddit.com/api/v3/me',
    'https://ads-api.reddit.com:8443/api/v3/me',
    'https://ads-api.reddit.com.evil.example/api/v3/me',
    'HTTPS://EVIL.example/api/v3/me',
  ])('refuses %s before any request, including the token request', async (url) => {
    const h = harness(() => ({ json: { data: {} } }));
    await expect(h.http.request('GET', url)).rejects.toThrow(
      'Refusing to follow a URL outside https://ads-api.reddit.com',
    );
    expect(h.all).toHaveLength(0);
  });

  it('honours a custom API base URL and its origin', async () => {
    const cfg = coreConfig({ apiBaseUrl: 'http://127.0.0.1:9/api/v3' });
    const f = stubFetch((call) => (isTokenCall(call) ? tokenReply() : { json: { data: 1 } }));
    const http = new RedditHttpClient(cfg, new TokenManager(cfg, f.impl), f.impl);
    await http.request('GET', '/me');
    await http.request('GET', 'http://127.0.0.1:9/elsewhere');
    expect(f.calls.slice(1).map((c) => c.url)).toEqual([
      'http://127.0.0.1:9/api/v3/me',
      'http://127.0.0.1:9/elsewhere',
    ]);
    await expect(http.request('GET', 'https://ads-api.reddit.com/api/v3/me')).rejects.toThrow(
      /Refusing/,
    );
  });
});

describe('RedditHttpClient requests and responses', () => {
  it('sends auth, accept and user agent, and no content type without a body', async () => {
    const h = harness(() => ({ json: { data: {} } }));
    await h.http.request('GET', '/me');
    expect(h.api[0]).toEqual({
      url: `${BASE}/me`,
      method: 'GET',
      headers: {
        Authorization: 'Bearer access-1',
        Accept: 'application/json',
        'User-Agent': 'test:reddit-ads-mcp-server:v0',
      },
      body: undefined,
    });
  });

  it.each(['POST', 'PATCH'] as const)('sends a JSON body with %s', async (method) => {
    const h = harness(() => ({ json: { data: { id: 'c1' } } }));
    const page = await h.http.request(method, '/campaigns/c1', { body: { data: { name: 'n' } } });
    expect(page).toEqual({ data: { id: 'c1' }, nextUrl: undefined });
    expect(h.api[0]!.method).toBe(method);
    expect(h.api[0]!.headers['Content-Type']).toBe('application/json');
    expect(h.api[0]!.body).toBe('{"data":{"name":"n"}}');
  });

  it('unwraps data and pagination.next_url', async () => {
    const h = harness(() => ({
      json: { data: [{ id: 1 }], pagination: { next_url: `${BASE}/x?page.token=2` } },
    }));
    expect(await h.http.request('GET', '/x')).toEqual({
      data: [{ id: 1 }],
      nextUrl: `${BASE}/x?page.token=2`,
    });
  });

  it.each([
    ['null next_url', { data: [], pagination: { next_url: null } }],
    ['empty pagination', { data: [], pagination: {} }],
    ['no pagination', { data: [] }],
  ])('reports no next page for %s', async (_label, json) => {
    const h = harness(() => ({ json }));
    expect((await h.http.request('GET', '/x')).nextUrl).toBeUndefined();
  });

  it('treats an empty 200 body as an empty envelope', async () => {
    const h = harness(() => ({ status: 200, text: '' }));
    expect(await h.http.request('PATCH', '/ads/a1', { body: {} })).toEqual({
      data: undefined,
      nextUrl: undefined,
    });
  });

  it('turns a 2xx body that is not JSON into a RedditApiError with status and url', async () => {
    const h = harness(() => ({ status: 200, text: '<html>proxy login</html>' }));
    const err = await h.http.request('GET', '/me').catch((e) => e);
    expect(err).toBeInstanceOf(RedditApiError);
    expect(err).toMatchObject({ status: 200, method: 'GET', url: `${BASE}/me` });
    expect(err.message).toContain('not JSON');
    expect(err.body).toContain('proxy login');
  });

  it('throws RedditApiError with status, method, url and the full body', async () => {
    const long = 'e'.repeat(800);
    const h = harness(() => ({ status: 403, text: long }));
    const err = await h.http.request('GET', '/me', { query: { a: 1 } }).catch((e) => e);
    expect(err).toBeInstanceOf(RedditApiError);
    expect(err).toMatchObject({
      name: 'RedditApiError',
      status: 403,
      method: 'GET',
      url: `${BASE}/me?a=1`,
      body: long,
    });
    expect(err.message).toBe(
      `Reddit Ads API GET ${BASE}/me?a=1 failed with HTTP 403: ${'e'.repeat(500)}`,
    );
    expect(h.waits).toEqual([]);
  });

  it.each([400, 403, 404, 422])('does not retry HTTP %i', async (status) => {
    const h = harness(() => ({ status, json: { error: 'x' } }));
    await expect(h.http.request('GET', '/me')).rejects.toMatchObject({ status });
    expect(h.api).toHaveLength(1);
  });
});

describe('RedditHttpClient 401 handling', () => {
  it('refreshes once and surfaces a second 401', async () => {
    const h = harness(() => ({ status: 401, text: 'token expired' }));
    const err = await h.http.request('GET', '/me').catch((e) => e);
    expect(err).toBeInstanceOf(RedditApiError);
    expect(err.status).toBe(401);
    expect(err.body).toBe('token expired');
    expect(h.api.map((c) => c.headers.Authorization)).toEqual([
      'Bearer access-1',
      'Bearer access-2',
    ]);
    expect(h.tokenCalls()).toBe(2);
    expect(h.waits).toEqual([]);
  });

  it('retries with the fresh token and returns the answer', async () => {
    const h = harness((c) =>
      c.headers.Authorization === 'Bearer access-1'
        ? { status: 401 }
        : { json: { data: { id: 'u' } } },
    );
    expect((await h.http.request('GET', '/me')).data).toEqual({ id: 'u' });
    expect(h.tokenCalls()).toBe(2);
  });

  it('keeps the full retry budget after a 401 refresh', async () => {
    quiet();
    const h = harness((_c, n) => {
      if (n === 1) return { status: 401 };
      return n <= 4 ? { status: 429, headers: { 'retry-after': '0' } } : { json: { data: 'ok' } };
    });
    expect((await h.http.request('GET', '/me')).data).toBe('ok');
  });
});

describe('RedditHttpClient retries', () => {
  it.each([429, 500, 502, 503, 504])(
    'retries HTTP %i three times, then gives up with the error',
    async (status) => {
      quiet();
      const h = harness(() => ({ status, text: 'nope', headers: { 'retry-after': '2' } }));
      const err = await h.http.request('GET', '/me').catch((e) => e);
      expect(err).toBeInstanceOf(RedditApiError);
      expect(err.status).toBe(status);
      expect(h.api).toHaveLength(4);
      expect(h.waits).toEqual([2000, 2000, 2000]);
      expect(h.tokenCalls()).toBe(1);
    },
  );

  it('succeeds when the third retry is answered', async () => {
    quiet();
    const h = harness((_c, n) =>
      n <= 3 ? { status: 503, headers: { 'retry-after': '1' } } : { json: { data: 'ok' } },
    );
    expect((await h.http.request('GET', '/me')).data).toBe('ok');
    expect(h.api).toHaveLength(4);
    expect(h.waits).toEqual([1000, 1000, 1000]);
  });

  it('waits for the RateLimit reset of the exhausted policy', async () => {
    quiet();
    const h = harness((_c, n) =>
      n === 1
        ? { status: 429, headers: { ratelimit: '"ads";r=0;t=12' } }
        : { json: { data: 'ok' } },
    );
    await h.http.request('GET', '/me');
    expect(h.waits).toEqual([12_000]);
  });

  it('logs each retry to stderr without the bearer token', async () => {
    const stderr = quiet();
    const h = harness((_c, n) =>
      n === 1 ? { status: 429, headers: { 'retry-after': '0' } } : { json: { data: 1 } },
    );
    await h.http.request('GET', '/me');
    const lines = stderr.mock.calls.map((c) => JSON.parse(String(c[0])));
    expect(lines).toEqual([
      expect.objectContaining({
        level: 'warn',
        msg: 'reddit ads api retry',
        status: 429,
        attempt: 0,
        waitMs: 0,
        url: `${BASE}/me`,
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain('access-1');
  });

  it('retries a PATCH and a read POST on 5xx', async () => {
    quiet();
    for (const method of ['PATCH', 'POST'] as const) {
      const h = harness((_c, n) =>
        n === 1 ? { status: 500, headers: { 'retry-after': '0' } } : { json: { data: 'ok' } },
      );
      expect((await h.http.request(method, '/x', { body: { data: {} } })).data).toBe('ok');
      expect(h.api.map((c) => c.body)).toEqual(['{"data":{}}', '{"data":{}}']);
    }
  });

  it('never replays a non-idempotent request on 5xx', async () => {
    const h = harness(() => ({ status: 502, text: 'bad gateway' }));
    const err = await h.http
      .request('POST', '/ad_accounts/a/campaigns', { body: { data: {} }, idempotent: false })
      .catch((e) => e);
    expect(err.status).toBe(502);
    expect(h.api).toHaveLength(1);
    expect(h.waits).toEqual([]);
  });

  it('still retries a non-idempotent request on 429', async () => {
    quiet();
    const h = harness((_c, n) =>
      n <= 2 ? { status: 429, headers: { 'retry-after': '3' } } : { json: { data: { id: 'c' } } },
    );
    const page = await h.http.request('POST', '/ad_accounts/a/campaigns', {
      body: { data: {} },
      idempotent: false,
    });
    expect(page.data).toEqual({ id: 'c' });
    expect(h.waits).toEqual([3000, 3000]);
  });

  it('really waits between retries when no wait function is injected', async () => {
    quiet();
    vi.useFakeTimers();
    try {
      const cfg = coreConfig();
      let n = 0;
      const f = stubFetch((call) => {
        if (isTokenCall(call)) return tokenReply();
        return ++n === 1
          ? { status: 429, headers: { 'retry-after': '5' } }
          : { json: { data: 'ok' } };
      });
      const http = new RedditHttpClient(cfg, new TokenManager(cfg, f.impl), f.impl);
      const pending = http.request('GET', '/me');
      await vi.advanceTimersByTimeAsync(4999);
      expect(n).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending).data).toBe('ok');
      expect(n).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('retryDelayMs', () => {
  const delay = (headers: Record<string, string>, attempt = 0) =>
    retryDelayMs(new Headers(headers), attempt);

  it.each([
    ['7', 7000],
    ['1.5', 1500],
    ['0', 0],
    ['120', 30_000],
  ])('honours Retry-After: %s', (value, expected) => {
    expect(delay({ 'retry-after': value })).toBe(expected);
  });

  it('prefers Retry-After over RateLimit', () => {
    expect(delay({ 'retry-after': '2', ratelimit: '"a";r=0;t=9' })).toBe(2000);
  });

  it.each([
    ['a single exhausted policy', '"ads";r=0;t=7', 7000],
    ['spaces after the semicolons', '"ads"; r=0; t=3', 3000],
    ['a fractional reset', '"ads";r=0;t=2.5', 2500],
    ['the longest of several exhausted policies', '"a";r=0;t=4, "b";r=0;t=11, "c";r=0;t=6', 11_000],
    ['only the exhausted policy among several', '"a";r=5;t=60, "b";r=0;t=8', 8000],
    ['parameters in another order', '"ads";t=5;r=0', 5000],
    ['a reset beyond the cap', '"ads";r=0;t=600', 30_000],
    ['a zero reset', '"ads";r=0;t=0', 0],
  ])('reads RateLimit with %s', (_label, value, expected) => {
    expect(delay({ ratelimit: value })).toBe(expected);
  });

  it.each([
    ['no headers', {}],
    ['a RateLimit policy with requests left', { ratelimit: '"ads";r=3;t=50' }],
    ['a RateLimit entry without t', { ratelimit: '"ads";r=0' }],
    ['an unparsable RateLimit', { ratelimit: 'garbage' }],
    ['a Retry-After HTTP date', { 'retry-after': 'Sat, 26 Dec 2026 10:00:00 GMT' }],
    ['a negative Retry-After', { 'retry-after': '-5' }],
  ] as [string, Record<string, string>][])(
    'falls back to exponential backoff with jitter for %s',
    (_label, headers) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      expect(delay(headers, 0)).toBe(1500);
      expect(delay(headers, 1)).toBe(2500);
      expect(delay(headers, 2)).toBe(4500);
    },
  );

  it('caps the backoff at 30 seconds', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    expect(delay({}, 4)).toBeLessThanOrEqual(30_000);
    expect(delay({}, 5)).toBe(30_000);
    expect(delay({}, 20)).toBe(30_000);
  });
});

describe('RedditHttpClient.list', () => {
  const page = (ids: number[], next?: string) => ({
    json: { data: ids.map((id) => ({ id })), pagination: { next_url: next ?? null } },
  });
  const p2 = `${BASE}/ad_accounts/a/campaigns?page.token=p2`;
  const p3 = `${BASE}/ad_accounts/a/campaigns?page.token=p3`;
  const threePages = (c: RecordedCall) => {
    if (c.url === p2) return page([3, 4], p3);
    if (c.url === p3) return page([5]);
    return page([1, 2], p2);
  };

  it('walks three pages, following each next_url verbatim', async () => {
    const h = harness(threePages);
    const r = await h.http.list('GET', '/ad_accounts/a/campaigns', {
      query: { 'page.size': 100 },
      limit: 500,
    });
    expect(r).toEqual({ items: [1, 2, 3, 4, 5].map((id) => ({ id })), truncated: false });
    expect(h.api.map((c) => [c.method, c.url])).toEqual([
      ['GET', `${BASE}/ad_accounts/a/campaigns?page.size=100`],
      ['GET', p2],
      ['GET', p3],
    ]);
    expect(h.tokenCalls()).toBe(1);
  });

  it('stops fetching at the limit and flags truncation when more pages exist', async () => {
    const h = harness(threePages);
    const r = await h.http.list('GET', '/ad_accounts/a/campaigns', { limit: 4 });
    expect(r).toEqual({ items: [1, 2, 3, 4].map((id) => ({ id })), truncated: true });
    expect(h.api).toHaveLength(2);
  });

  it('cuts a page that overshoots the limit and flags truncation', async () => {
    const h = harness(threePages);
    const r = await h.http.list('GET', '/ad_accounts/a/campaigns', { limit: 3 });
    expect(r).toEqual({ items: [1, 2, 3].map((id) => ({ id })), truncated: true });
  });

  it('flags truncation when the last page itself overshoots', async () => {
    const h = harness(() => page([1, 2, 3]));
    expect(await h.http.list('GET', '/x', { limit: 2 })).toEqual({
      items: [{ id: 1 }, { id: 2 }],
      truncated: true,
    });
  });

  it('does not flag truncation when the limit is met exactly on the last page', async () => {
    const h = harness(threePages);
    const r = await h.http.list('GET', '/ad_accounts/a/campaigns', { limit: 5 });
    expect(r.items).toHaveLength(5);
    expect(r.truncated).toBe(false);
    expect(h.api).toHaveLength(3);
  });

  it('returns an empty untruncated list for an empty or non-array data', async () => {
    for (const json of [{ data: [] }, { data: { unexpected: true } }, {}]) {
      const h = harness(() => ({ json }));
      expect(await h.http.list('GET', '/x', { limit: 10 })).toEqual({
        items: [],
        truncated: false,
      });
    }
  });

  it('uses pick to pull the items out of a wrapped data object', async () => {
    const h = harness(() => ({ json: { data: { rows: [{ n: 1 }, { n: 2 }] } } }));
    const r = await h.http.list<{ n: number }>('GET', '/x', {
      limit: 10,
      pick: (d) => (d as { rows: { n: number }[] }).rows,
    });
    expect(r.items).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('refuses a next_url that points off the API origin', async () => {
    const h = harness(() => page([1], 'https://evil.example/api/v3/x?page.token=2'));
    await expect(h.http.list('GET', '/x', { limit: 10 })).rejects.toThrow(/Refusing to follow/);
    expect(h.api).toHaveLength(1);
  });

  it('surfaces an error from a later page', async () => {
    const h = harness((c) => (c.url === p2 ? { status: 403, text: 'forbidden' } : page([1], p2)));
    await expect(h.http.list('GET', '/x', { limit: 10 })).rejects.toMatchObject({ status: 403 });
  });
});

describe('RedditHttpClient.list for the POST report endpoint', () => {
  const first = `${BASE}/ad_accounts/a/reports?page.size=2`;
  const next = `${BASE}/ad_accounts/a/reports?page.token=p2`;
  const body = { data: { fields: ['CLICKS'] } };
  const rows = (ids: number[], nextUrl?: string) => ({
    json: { data: { metrics: ids.map((id) => ({ id })) }, pagination: { next_url: nextUrl } },
  });
  const pick = (d: unknown) => (d as { metrics: { id: number }[] }).metrics;
  const list = (h: ReturnType<typeof harness>) =>
    h.http.list('POST', '/ad_accounts/a/reports', {
      query: { 'page.size': 2 },
      body,
      limit: 10,
      pick,
    });

  it('follows next_url with a body-less GET', async () => {
    const h = harness((c) => (c.url === next ? rows([3]) : rows([1, 2], next)));
    expect((await list(h)).items).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(h.api.map((c) => [c.method, c.url, c.body])).toEqual([
      ['POST', first, JSON.stringify(body)],
      ['GET', next, undefined],
    ]);
  });

  it.each([400, 404, 405])(
    're-posts the original body to next_url when the GET answers %i',
    async (status) => {
      const h = harness((c) => {
        if (c.url !== next) return rows([1, 2], next);
        return c.method === 'GET' ? { status, text: 'use POST' } : rows([3]);
      });
      const r = await list(h);
      expect(r).toEqual({ items: [{ id: 1 }, { id: 2 }, { id: 3 }], truncated: false });
      expect(h.api.map((c) => [c.method, c.url, c.body])).toEqual([
        ['POST', first, JSON.stringify(body)],
        ['GET', next, undefined],
        ['POST', next, JSON.stringify(body)],
      ]);
    },
  );

  it.each([401, 403])('does not fall back to POST when the GET answers %i', async (status) => {
    const h = harness((c) => (c.url === next ? { status, text: 'denied' } : rows([1, 2], next)));
    await expect(list(h)).rejects.toMatchObject({ status });
    expect(h.api.filter((c) => c.url === next).every((c) => c.method === 'GET')).toBe(true);
  });

  it('does not fall back to POST after the GET exhausted its 5xx retries', async () => {
    quiet();
    const h = harness((c) =>
      c.url === next ? { status: 500, headers: { 'retry-after': '0' } } : rows([1, 2], next),
    );
    await expect(list(h)).rejects.toMatchObject({ status: 500 });
    expect(h.api.map((c) => c.method)).toEqual(['POST', 'GET', 'GET', 'GET', 'GET']);
  });

  it('surfaces the error of the POST fallback itself', async () => {
    const h = harness((c) => {
      if (c.url !== next) return rows([1, 2], next);
      return c.method === 'GET' ? { status: 405 } : { status: 400, text: 'bad page token' };
    });
    const err = await list(h).catch((e) => e);
    expect(err).toMatchObject({ status: 400, method: 'POST', body: 'bad page token' });
  });
});

describe('resolveApiUrl', () => {
  it('builds the URL the client requests, including dot-segment collapsing', () => {
    expect(resolveApiUrl(BASE, '/campaigns/c1')).toBe(`${BASE}/campaigns/c1`);
    expect(resolveApiUrl(BASE, 'me', { 'page.size': 5, skip: undefined })).toBe(
      `${BASE}/me?page.size=5`,
    );
    // Why ids go through pathId: the URL parser removes ".." segments.
    expect(resolveApiUrl(BASE, '/ads/..')).toBe(`${BASE}/`);
  });

  it('refuses an absolute URL on another origin', () => {
    expect(() => resolveApiUrl(BASE, 'https://evil.example/api/v3/me')).toThrow(/Refusing/);
  });
});

describe('pathId', () => {
  it('encodes an id as one path segment', () => {
    expect(pathId('a2_abc', 'account_id')).toBe('a2_abc');
    expect(pathId('  c1 ', 'campaign_id')).toBe('c1');
    expect(pathId('../campaigns/9?x#y', 'id')).toBe('..%2Fcampaigns%2F9%3Fx%23y');
    expect(pathId('...', 'id')).toBe('...');
  });

  it.each(['', '   ', '.', '..', ' .. '])('rejects %j', (value) => {
    expect(() => pathId(value, 'campaign_id')).toThrow(/campaign_id/);
  });

  it('rejects a value that is not a string', () => {
    expect(() => pathId(undefined as unknown as string, 'id')).toThrow(/id is required/);
  });
});
