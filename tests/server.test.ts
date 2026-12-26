import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAuthorizeUrl } from '../src/auth/login.js';
import { TokenManager } from '../src/auth/tokens.js';
import { buildServer } from '../src/server.js';
import { TOKEN_OK, fakeFetch, testConfig } from './helpers.js';

async function connect(cfg = testConfig()) {
  const server = buildServer(cfg, new TokenManager(cfg));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

afterEach(() => vi.unstubAllGlobals());

describe('MCP server', () => {
  it('exposes only read-only tools', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'reddit_ads_get_performance_report',
      'reddit_ads_list_accounts',
      'reddit_ads_list_ad_groups',
      'reddit_ads_list_ads',
      'reddit_ads_list_campaigns',
      'reddit_ads_whoami',
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('returns a performance report through a tool call', async () => {
    const f = fakeFetch((c) =>
      c.url.includes('access_token')
        ? TOKEN_OK
        : { json: { data: { metrics: [{ campaign_id: 'c1', clicks: 5, spend: 1_500_000 }] } } },
    );
    vi.stubGlobal('fetch', f.impl);
    const client = await connect(testConfig({ defaultAccountId: 'a2_default' }));
    const res = await client.callTool({
      name: 'reddit_ads_get_performance_report',
      arguments: { start_date: '2026-12-01', end_date: '2026-12-07', breakdowns: ['campaign_id'] },
    });
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(text(res));
    expect(out).toMatchObject({
      account_id: 'a2_default',
      breakdowns: ['CAMPAIGN_ID'],
      row_count: 1,
      truncated: false,
      rows: [{ campaign_id: 'c1', clicks: 5, spend: 1.5 }],
    });
    expect(f.calls[1]!.url).toContain('/ad_accounts/a2_default/reports');
  });

  it('reports a missing account and an unknown breakdown as tool errors', async () => {
    const client = await connect();
    const noAccount = await client.callTool({
      name: 'reddit_ads_list_campaigns',
      arguments: {},
    });
    expect(noAccount.isError).toBe(true);
    expect(text(noAccount)).toContain('REDDIT_ADS_ACCOUNT_ID');

    const bad = await client.callTool({
      name: 'reddit_ads_get_performance_report',
      arguments: {
        account_id: 'a',
        start_date: '2026-12-01',
        end_date: '2026-12-02',
        breakdowns: ['AGE'],
      },
    });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('Unknown breakdown');
  });
});

describe('buildAuthorizeUrl', () => {
  it('requests a permanent grant with the configured scope and redirect', () => {
    const url = new URL(
      buildAuthorizeUrl(testConfig({ scopes: ['adsread', 'adsconversions'] }), 'st8'),
    );
    expect(url.origin + url.pathname).toBe('https://www.reddit.com/api/v1/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid',
      response_type: 'code',
      state: 'st8',
      redirect_uri: 'http://localhost:8787/callback',
      duration: 'permanent',
      scope: 'adsread,adsconversions',
    });
  });
});
