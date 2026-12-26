import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAuthorizeUrl } from '../src/auth/login.js';
import { TokenManager } from '../src/auth/tokens.js';
import { DEFAULT_USER_AGENT } from '../src/config.js';
import { buildServer, VERSION } from '../src/server.js';
import { fakeFetch, TOKEN_OK, testConfig } from './helpers.js';

async function connect(cfg = testConfig()) {
  const server = buildServer(cfg, new TokenManager(cfg));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const READ_TOOLS = [
  'reddit_ads_get_ad_group',
  'reddit_ads_get_bid_suggestion',
  'reddit_ads_get_campaign',
  'reddit_ads_get_communities',
  'reddit_ads_get_performance_report',
  'reddit_ads_list_accounts',
  'reddit_ads_list_ad_groups',
  'reddit_ads_list_ads',
  'reddit_ads_list_campaigns',
  'reddit_ads_list_custom_audiences',
  'reddit_ads_list_funding_instruments',
  'reddit_ads_list_interests',
  'reddit_ads_search_communities',
  'reddit_ads_search_locations',
  'reddit_ads_suggest_communities',
  'reddit_ads_suggest_keywords',
  'reddit_ads_whoami',
];
const WRITE_TOOLS = [
  'reddit_ads_create_ad_group',
  'reddit_ads_create_campaign',
  'reddit_ads_set_status',
  'reddit_ads_update_ad_group',
  'reddit_ads_update_ad_group_budget',
  'reddit_ads_update_campaign',
];

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;

afterEach(() => vi.unstubAllGlobals());

describe('MCP server', () => {
  it('exposes only read-only tools', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(READ_TOOLS);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('adds the six write tools only when writes are enabled', async () => {
    const client = await connect(testConfig({ writesEnabled: true }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOLS, ...WRITE_TOOLS].sort());
    const writes = tools.filter((t) => WRITE_TOOLS.includes(t.name));
    expect(writes.every((t) => t.annotations?.readOnlyHint === false)).toBe(true);
    // Unknown arguments must be rejected, or a misspelled dry_run would send.
    expect(writes.every((t) => t.inputSchema.additionalProperties === false)).toBe(true);
  });

  it('reports the version of package.json', async () => {
    const client = await connect();
    expect(client.getServerVersion()).toEqual({ name: 'reddit-ads-mcp-server', version: VERSION });
    expect(VERSION).toBe(JSON.parse(readFileSync('package.json', 'utf8')).version);
    expect(DEFAULT_USER_AGENT).toBe(`node:reddit-ads-mcp-server:v${VERSION}`);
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
