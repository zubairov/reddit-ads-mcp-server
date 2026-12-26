import { describe, expect, it } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import { RedditAdsApi, dayToTimestamp, normalizeMoney } from '../src/reddit/api.js';
import { RedditApiError, RedditHttpClient, retryDelayMs } from '../src/reddit/http.js';
import { TOKEN_OK, fakeFetch, testConfig } from './helpers.js';

const isToken = (url: string) => url.includes('/api/v1/access_token');

function client(route: Parameters<typeof fakeFetch>[0]) {
  const cfg = testConfig();
  const f = fakeFetch(route);
  const http = new RedditHttpClient(cfg, new TokenManager(cfg, f.impl), f.impl, async () => {});
  return { api: new RedditAdsApi(http), http, calls: f.calls };
}

describe('dayToTimestamp', () => {
  it('produces hour-aligned UTC timestamps', () => {
    expect(dayToTimestamp('2026-12-01')).toBe('2026-12-01T00:00:00Z');
    expect(dayToTimestamp('2026-12-31', 1)).toBe('2027-01-01T00:00:00Z');
  });
  it('rejects other formats', () => {
    expect(() => dayToTimestamp('12/01/2026')).toThrow(/YYYY-MM-DD/);
  });
});

describe('normalizeMoney', () => {
  it('converts micro and centi metrics and leaves the rest', () => {
    expect(
      normalizeMoney({
        spend: 51036973,
        cpc: 510369.73,
        ecpm: 2_500_000,
        key_conversion_ecpa: 12_000_000,
        conversion_purchase_total_value: 12345,
        impressions: 100,
        ctr: 0.008,
        currency: 'EUR',
        date: '2026-12-01',
        cpv: null,
      }),
    ).toEqual({
      spend: 51.036973,
      cpc: 0.51036973,
      ecpm: 2.5,
      key_conversion_ecpa: 12,
      conversion_purchase_total_value: 123.45,
      impressions: 100,
      ctr: 0.008,
      currency: 'EUR',
      date: '2026-12-01',
      cpv: null,
    });
  });
});

describe('retryDelayMs', () => {
  it('uses the reset time of an exhausted RateLimit policy', () => {
    const h = new Headers({ ratelimit: '"ads-reporting";r=0;t=7, "other";r=12;t=40' });
    expect(retryDelayMs(h, 0)).toBe(7000);
  });
  it('falls back to capped exponential backoff', () => {
    const d = retryDelayMs(new Headers(), 2);
    expect(d).toBeGreaterThanOrEqual(4000);
    expect(d).toBeLessThanOrEqual(5000);
  });
});

describe('getReport', () => {
  it('posts the wrapped body with the end day as-is and normalizes rows', async () => {
    const { api, calls } = client((c) =>
      isToken(c.url)
        ? TOKEN_OK
        : {
            json: {
              data: {
                metrics: [{ date: '2026-12-01', impressions: 10, spend: 2_000_000 }],
                metrics_updated_at: '2026-12-26T02:16:44Z',
              },
              pagination: { next_url: null },
            },
          },
    );
    const r = await api.getReport({
      accountId: 'a2_abc',
      startDate: '2026-12-01',
      endDate: '2026-12-07',
      fields: ['impressions', 'Spend'],
      breakdowns: ['date'],
      timeZoneId: 'Europe/Berlin',
      limit: 500,
    });

    const token = calls[0]!;
    expect(token.headers.Authorization).toBe(
      `Basic ${Buffer.from('cid:secret').toString('base64')}`,
    );
    expect(token.body).toBe('grant_type=refresh_token&refresh_token=refresh-1');

    const report = calls[1]!;
    expect(report.method).toBe('POST');
    expect(report.url).toBe(
      'https://ads-api.reddit.com/api/v3/ad_accounts/a2_abc/reports?page.size=500',
    );
    expect(report.headers.Authorization).toBe('Bearer access-1');
    expect(report.headers['User-Agent']).toBe('test:reddit-ads-mcp-server:v0');
    expect(JSON.parse(report.body!)).toEqual({
      data: {
        starts_at: '2026-12-01T00:00:00Z',
        ends_at: '2026-12-07T00:00:00Z',
        fields: ['IMPRESSIONS', 'SPEND'],
        breakdowns: ['DATE'],
        time_zone_id: 'Europe/Berlin',
      },
    });
    expect(r.rows).toEqual([{ date: '2026-12-01', impressions: 10, spend: 2 }]);
    expect(r.metrics_updated_at).toBe('2026-12-26T02:16:44Z');
    expect(r.truncated).toBe(false);
  });

  it('follows next_url with GET and flags truncation at the limit', async () => {
    const next = 'https://ads-api.reddit.com/api/v3/ad_accounts/a/reports?page.token=p2';
    const { api, calls } = client((c) => {
      if (isToken(c.url)) return TOKEN_OK;
      if (c.url === next) {
        return { json: { data: { metrics: [{ clicks: 3 }, { clicks: 4 }] }, pagination: {} } };
      }
      return {
        json: { data: { metrics: [{ clicks: 1 }, { clicks: 2 }] }, pagination: { next_url: next } },
      };
    });
    const r = await api.getReport({
      accountId: 'a',
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      fields: ['CLICKS'],
      limit: 3,
    });
    expect(calls.map((c) => c.method)).toEqual(['POST', 'POST', 'GET']);
    expect(r.rows).toEqual([{ clicks: 1 }, { clicks: 2 }, { clicks: 3 }]);
    expect(r.truncated).toBe(true);
  });

  it('rejects an end date before the start date', async () => {
    const { api } = client(() => TOKEN_OK);
    await expect(
      api.getReport({
        accountId: 'a',
        startDate: '2026-12-05',
        endDate: '2026-12-01',
        fields: ['CLICKS'],
        limit: 10,
      }),
    ).rejects.toThrow(/end_date/);
  });
});

describe('RedditHttpClient', () => {
  it('refreshes the token once after a 401', async () => {
    let tokens = 0;
    const { http, calls } = client((c) => {
      if (isToken(c.url)) {
        tokens++;
        return {
          json: { access_token: `access-${tokens}`, token_type: 'bearer', expires_in: 3600 },
        };
      }
      return c.headers.Authorization === 'Bearer access-1'
        ? { status: 401 }
        : { json: { data: { id: 'u1' } } };
    });
    const page = await http.request<{ id: string }>('GET', '/me');
    expect(page.data).toEqual({ id: 'u1' });
    expect(tokens).toBe(2);
    expect(calls).toHaveLength(4);
  });

  it('retries 429 and then succeeds', async () => {
    let n = 0;
    const { http } = client((c) => {
      if (isToken(c.url)) return TOKEN_OK;
      return n++ === 0
        ? { status: 429, headers: { ratelimit: '"x";r=0;t=1' } }
        : { json: { data: [] } };
    });
    await expect(http.request('GET', '/me/businesses')).resolves.toEqual({
      data: [],
      nextUrl: undefined,
    });
  });

  it('surfaces API errors with status and body', async () => {
    const { http } = client((c) =>
      isToken(c.url) ? TOKEN_OK : { status: 400, json: { error: { message: 'bad breakdown' } } },
    );
    const err = await http.request('POST', '/ad_accounts/a/reports', { body: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(RedditApiError);
    expect(err.status).toBe(400);
    expect(err.message).toContain('bad breakdown');
  });

  it('refuses to send the token to another origin', async () => {
    const { http } = client(() => TOKEN_OK);
    await expect(http.request('GET', 'https://evil.example/steal')).rejects.toThrow(/Refusing/);
  });
});

describe('listAdAccounts', () => {
  it('walks businesses and tags accounts with their business', async () => {
    const { api } = client((c) => {
      if (isToken(c.url)) return TOKEN_OK;
      if (c.url.includes('/me/businesses')) return { json: { data: [{ id: 'b1', name: 'Biz' }] } };
      return { json: { data: [{ id: 'a2_1', name: 'Main', currency: 'EUR' }] } };
    });
    const r = await api.listAdAccounts(50);
    expect(r.items).toEqual([
      { id: 'a2_1', name: 'Main', currency: 'EUR', business_id: 'b1', business_name: 'Biz' },
    ]);
  });
});
