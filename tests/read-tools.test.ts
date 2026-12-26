import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import type { ResolvedConfig } from '../src/config.js';
import { buildServer, SERVER_NAME, VERSION } from '../src/server.js';
import {
  coreConfig,
  isTokenCall,
  type RecordedCall,
  type Reply,
  stubFetch,
  tempDir,
  tokenReply,
} from './fixtures-core.js';

const BASE = 'https://ads-api.reddit.com/api/v3';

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

/** Tools that act on one ad account and fall back to REDDIT_ADS_ACCOUNT_ID. */
const ACCOUNT_TOOLS: [string, Record<string, unknown>][] = [
  ['reddit_ads_list_campaigns', {}],
  ['reddit_ads_list_ad_groups', {}],
  ['reddit_ads_list_ads', {}],
  ['reddit_ads_list_funding_instruments', {}],
  ['reddit_ads_list_custom_audiences', {}],
  ['reddit_ads_get_performance_report', { start_date: '2026-12-01', end_date: '2026-12-02' }],
];

interface Session {
  client: Client;
  /** Calls to the Ads API, without the token request. */
  api: RecordedCall[];
  all: RecordedCall[];
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolOutcome>;
}

interface ToolOutcome {
  isError: boolean;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: tool payloads are asserted field by field
  json: any;
}

const clients: Client[] = [];

/** Connects an in-memory MCP client to a server whose Reddit calls answer from `route`. */
async function session(
  route: (call: RecordedCall, n: number) => Reply = () => ({ json: { data: [] } }),
  over: Partial<ResolvedConfig> = {},
): Promise<Session> {
  const api: RecordedCall[] = [];
  const f = stubFetch((call) => {
    if (isTokenCall(call)) return tokenReply();
    api.push(call);
    return route(call, api.length);
  });
  // The server builds its HTTP client with the global fetch, so stub it first.
  vi.stubGlobal('fetch', f.impl);
  const cfg = coreConfig(over);
  const server = buildServer(cfg, new TokenManager(cfg));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'read-tools-test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  clients.push(client);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> => {
    const res = await client.callTool({ name, arguments: args }).catch((err: Error) => ({
      isError: true,
      content: [{ type: 'text', text: err.message }],
    }));
    const text = (res.content as { text: string }[])[0]?.text ?? '';
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: res.isError === true, text, json };
  };
  return { client, api, all: f.calls, call };
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const query = (call: RecordedCall) => Object.fromEntries(new URL(call.url).searchParams);
const path = (call: RecordedCall) => new URL(call.url).pathname.replace('/api/v3', '');

describe('tool catalogue in read-only mode', () => {
  it('registers exactly the read tools, all marked read-only', async () => {
    const { client } = await session();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(READ_TOOLS);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true });
      expect(tool.annotations?.destructiveHint, tool.name).not.toBe(true);
      expect(tool.description?.length, tool.name).toBeGreaterThan(20);
      expect(tool.inputSchema.type, tool.name).toBe('object');
    }
  });

  it('describes every argument of every read tool', async () => {
    const { client } = await session();
    const { tools } = await client.listTools();
    const undocumented: string[] = [];
    for (const tool of tools) {
      const props = (tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
      for (const [name, schema] of Object.entries(props)) {
        if (!schema.description) undocumented.push(`${tool.name}.${name}`);
      }
    }
    expect(undocumented).toEqual([]);
  });

  it('announces its name, version and read-only mode', async () => {
    const { client } = await session();
    expect(client.getServerVersion()).toMatchObject({ name: SERVER_NAME, version: VERSION });
    expect(client.getInstructions()).toMatch(/read-only/);
    expect(client.getInstructions()).toContain('REDDIT_ADS_ENABLE_WRITES');
  });

  it('answers an unknown tool with an error', async () => {
    const s = await session();
    const res = await s.call('reddit_ads_delete_everything');
    expect(res.isError).toBe(true);
    expect(s.all).toHaveLength(0);
  });
});

describe('reddit_ads_whoami', () => {
  it('returns the user, granted scopes and defaults', async () => {
    const s = await session(() => ({ json: { data: { id: 't2_me', name: 'someone' } } }));
    const res = await s.call('reddit_ads_whoami');
    expect(res.isError).toBe(false);
    expect(res.json).toEqual({
      me: { id: 't2_me', name: 'someone' },
      scopes: 'adsread',
      default_account_id: null,
      writes_enabled: false,
    });
    expect(s.api.map((c) => [c.method, c.url])).toEqual([['GET', `${BASE}/me`]]);
    expect(s.api[0]!.headers.Authorization).toBe('Bearer access-1');
  });

  it('reports the default account when one is configured', async () => {
    const s = await session(() => ({ json: { data: {} } }), { defaultAccountId: 'a2_default' });
    expect((await s.call('reddit_ads_whoami')).json.default_account_id).toBe('a2_default');
  });
});

describe('reddit_ads_list_accounts', () => {
  const route = (c: RecordedCall): Reply => {
    if (path(c) === '/me/businesses') {
      return {
        json: {
          data: [
            { id: 'b1', name: 'One' },
            { id: 'b/2', name: 'Two' },
          ],
        },
      };
    }
    if (path(c) === '/businesses/b1/ad_accounts') {
      return { json: { data: [{ id: 'a2_1', currency: 'EUR' }] } };
    }
    return { json: { data: [{ id: 'a2_2' }, { id: 'a2_3' }] } };
  };

  it('walks every business and tags each account with it', async () => {
    const s = await session(route);
    const res = await s.call('reddit_ads_list_accounts');
    expect(res.json).toEqual({
      count: 3,
      truncated: false,
      accounts: [
        { id: 'a2_1', currency: 'EUR', business_id: 'b1', business_name: 'One' },
        { id: 'a2_2', business_id: 'b/2', business_name: 'Two' },
        { id: 'a2_3', business_id: 'b/2', business_name: 'Two' },
      ],
    });
    expect(s.api.map((c) => c.url)).toEqual([
      `${BASE}/me/businesses?page.size=100`,
      `${BASE}/businesses/b1/ad_accounts?page.size=100`,
      `${BASE}/businesses/b%2F2/ad_accounts?page.size=100`,
    ]);
  });

  it('stops at the limit and flags truncation', async () => {
    const s = await session(route);
    const res = await s.call('reddit_ads_list_accounts', { limit: 2 });
    expect(res.json).toMatchObject({ count: 2, truncated: true });
    expect(res.json.accounts.map((a: { id: string }) => a.id)).toEqual(['a2_1', 'a2_2']);
  });

  it('flags truncation when the limit is reached before the last business', async () => {
    const s = await session(route);
    const res = await s.call('reddit_ads_list_accounts', { limit: 1 });
    expect(res.json).toMatchObject({ count: 1, truncated: true });
    expect(s.api.filter((c) => c.url.includes('/ad_accounts'))).toHaveLength(1);
  });
  it('skips the remaining businesses once the limit is filled', async () => {
    const s = await session(route);
    const res = await s.call('reddit_ads_list_accounts', { limit: 2 });
    expect(res.json.truncated).toBe(true);
    const filled = await session((c) =>
      path(c) === '/me/businesses' ? route(c) : { json: { data: [{ id: 'x1' }, { id: 'x2' }] } },
    );
    const out = await filled.call('reddit_ads_list_accounts', { limit: 2 });
    expect(out.json).toMatchObject({ count: 2, truncated: true });
    expect(filled.api.map((c) => path(c))).toEqual([
      '/me/businesses',
      '/businesses/b1/ad_accounts',
    ]);
  });
});

describe('reddit_ads_list_campaigns', () => {
  const campaigns = {
    json: {
      data: [
        { id: 'c1', name: 'One', objective: 'CLICKS', spend_cap: 37_500_000 },
        { id: 'c2', name: 'Two', objective: 'IMPRESSIONS', spend_cap: null },
      ],
    },
  };

  it('uses the default account and adds _amount siblings next to raw money', async () => {
    const s = await session(() => campaigns, { defaultAccountId: 'a2_default' });
    const res = await s.call('reddit_ads_list_campaigns');
    expect(res.json).toEqual({
      count: 2,
      truncated: false,
      campaigns: [
        {
          id: 'c1',
          name: 'One',
          objective: 'CLICKS',
          spend_cap: 37_500_000,
          spend_cap_amount: 37.5,
        },
        { id: 'c2', name: 'Two', objective: 'IMPRESSIONS', spend_cap: null },
      ],
    });
    expect(s.api.map((c) => [c.method, c.url])).toEqual([
      ['GET', `${BASE}/ad_accounts/a2_default/campaigns?page.size=100`],
    ]);
  });

  it('prefers an explicit account_id and URL-encodes it', async () => {
    const s = await session(() => campaigns, { defaultAccountId: 'a2_default' });
    await s.call('reddit_ads_list_campaigns', { account_id: 'a2/odd id' });
    expect(s.api[0]!.url).toBe(`${BASE}/ad_accounts/a2%2Fodd%20id/campaigns?page.size=100`);
  });

  it('cuts the result at limit and flags truncation', async () => {
    const s = await session(() => campaigns);
    const res = await s.call('reddit_ads_list_campaigns', { account_id: 'a', limit: 1 });
    expect(res.json).toMatchObject({ count: 1, truncated: true });
    expect(res.json.campaigns).toHaveLength(1);
  });

  it('follows pagination across pages', async () => {
    const next = `${BASE}/ad_accounts/a/campaigns?page.token=p2`;
    const s = await session((c) =>
      c.url === next
        ? { json: { data: [{ id: 'c3' }] } }
        : { json: { data: [{ id: 'c1' }, { id: 'c2' }], pagination: { next_url: next } } },
    );
    const res = await s.call('reddit_ads_list_campaigns', { account_id: 'a' });
    expect(res.json).toMatchObject({ count: 3, truncated: false });
    expect(s.api.map((c) => c.url)).toEqual([
      `${BASE}/ad_accounts/a/campaigns?page.size=100`,
      next,
    ]);
  });
});

describe('reddit_ads_list_ad_groups', () => {
  const adGroups = {
    json: {
      data: [
        {
          id: 'g1',
          goal_type: 'DAILY_SPEND',
          goal_value: 20_000_000,
          bid_strategy: 'MANUAL_BIDDING',
          bid_value: 450_000,
        },
        { id: 'g2', goal_type: 'LIFETIME_SPEND', goal_value: 990_000, bid_value: null },
      ],
    },
  };

  it('lists all ad groups of the account without a campaign filter', async () => {
    const s = await session(() => adGroups, { defaultAccountId: 'a2_d' });
    const res = await s.call('reddit_ads_list_ad_groups');
    expect(path(s.api[0]!)).toBe('/ad_accounts/a2_d/ad_groups');
    expect(query(s.api[0]!)).toEqual({ 'page.size': '100' });
    expect(res.json).toMatchObject({ count: 2, truncated: false });
    expect(res.json.ad_groups[0]).toMatchObject({
      goal_value: 20_000_000,
      goal_value_amount: 20,
      bid_value: 450_000,
      bid_value_amount: 0.45,
    });
    expect(res.json.ad_groups[1]).toEqual({
      id: 'g2',
      goal_type: 'LIFETIME_SPEND',
      goal_value: 990_000,
      goal_value_amount: 0.99,
      bid_value: null,
    });
  });

  it('passes campaign_id as a query parameter', async () => {
    const s = await session(() => adGroups);
    await s.call('reddit_ads_list_ad_groups', { account_id: 'a', campaign_id: 'c 9' });
    expect(query(s.api[0]!)).toEqual({ 'page.size': '100', campaign_id: 'c 9' });
  });
});

describe('reddit_ads_list_ads', () => {
  const ads = { json: { data: [{ id: 'ad1', name: 'Ad', bid_value: 5 }] } };

  it('returns ads as Reddit sent them', async () => {
    const s = await session(() => ads, { defaultAccountId: 'a2_d' });
    const res = await s.call('reddit_ads_list_ads');
    expect(res.json).toEqual({
      count: 1,
      truncated: false,
      ads: [{ id: 'ad1', name: 'Ad', bid_value: 5 }],
    });
    expect(path(s.api[0]!)).toBe('/ad_accounts/a2_d/ads');
    expect(query(s.api[0]!)).toEqual({ 'page.size': '100' });
  });

  it.each([
    [{ campaign_id: 'c1' }, { campaign_id: 'c1' }],
    [{ ad_group_id: 'g1' }, { ad_group_id: 'g1' }],
    [
      { campaign_id: 'c1', ad_group_id: 'g1' },
      { campaign_id: 'c1', ad_group_id: 'g1' },
    ],
  ])('passes the filters %j as query parameters', async (args, expected) => {
    const s = await session(() => ads);
    await s.call('reddit_ads_list_ads', { account_id: 'a', ...args });
    expect(query(s.api[0]!)).toEqual({ 'page.size': '100', ...expected });
  });
});

describe('reddit_ads_get_campaign and reddit_ads_get_ad_group', () => {
  it('gets one campaign by id with spend_cap_amount', async () => {
    const s = await session(() => ({
      json: { data: { id: 'c1', configured_status: 'ACTIVE', spend_cap: 1_000_000_000 } },
    }));
    const res = await s.call('reddit_ads_get_campaign', { campaign_id: 'c/1' });
    expect(res.json).toEqual({
      campaign: {
        id: 'c1',
        configured_status: 'ACTIVE',
        spend_cap: 1_000_000_000,
        spend_cap_amount: 1000,
      },
    });
    expect(s.api.map((c) => [c.method, c.url])).toEqual([['GET', `${BASE}/campaigns/c%2F1`]]);
  });

  it('gets one ad group by id with budget and bid amounts', async () => {
    const s = await session(() => ({
      json: {
        data: { id: 'g1', goal_type: 'DAILY_SPEND', goal_value: 5_250_000, bid_value: 100_000 },
      },
    }));
    const res = await s.call('reddit_ads_get_ad_group', { ad_group_id: 'g1' });
    expect(res.json.ad_group).toMatchObject({ goal_value_amount: 5.25, bid_value_amount: 0.1 });
    expect(s.api.map((c) => [c.method, c.url])).toEqual([['GET', `${BASE}/ad_groups/g1`]]);
  });

  it('does not read a non-spend goal as money', async () => {
    const s = await session(() => ({
      json: { data: { id: 'g1', goal_type: 'IMPRESSIONS', goal_value: 5_000_000 } },
    }));
    const res = await s.call('reddit_ads_get_ad_group', { ad_group_id: 'g1' });
    expect(res.json.ad_group).toEqual({
      id: 'g1',
      goal_type: 'IMPRESSIONS',
      goal_value: 5_000_000,
    });
  });

  it.each([
    ['reddit_ads_get_campaign', {}],
    ['reddit_ads_get_campaign', { campaign_id: '' }],
    ['reddit_ads_get_ad_group', {}],
    ['reddit_ads_get_ad_group', { ad_group_id: 7 }],
  ])('%s rejects %j without calling Reddit', async (tool, args) => {
    const s = await session();
    expect((await s.call(tool, args)).isError).toBe(true);
    expect(s.all).toHaveLength(0);
  });
});

describe('reddit_ads_list_funding_instruments', () => {
  const instruments = {
    json: { data: [{ id: 'f1', currency: 'EUR', billable_amount: 12_340_000, credit_limit: 500 }] },
  };

  it('lists instruments and converts only billable_amount', async () => {
    const s = await session(() => instruments, { defaultAccountId: 'a2_d' });
    const res = await s.call('reddit_ads_list_funding_instruments');
    expect(res.json).toEqual({
      count: 1,
      truncated: false,
      funding_instruments: [
        {
          id: 'f1',
          currency: 'EUR',
          billable_amount: 12_340_000,
          billable_amount_amount: 12.34,
          credit_limit: 500,
        },
      ],
    });
    expect(path(s.api[0]!)).toBe('/ad_accounts/a2_d/funding_instruments');
    expect(query(s.api[0]!)).toEqual({ 'page.size': '100' });
  });

  it('passes mode as a query parameter', async () => {
    const s = await session(() => instruments);
    await s.call('reddit_ads_list_funding_instruments', { account_id: 'a', mode: 'ALL' });
    expect(query(s.api[0]!)).toEqual({ 'page.size': '100', mode: 'ALL' });
  });

  it('rejects an unknown mode', async () => {
    const s = await session(() => instruments);
    const res = await s.call('reddit_ads_list_funding_instruments', {
      account_id: 'a',
      mode: 'EXPIRED',
    });
    expect(res.isError).toBe(true);
    expect(s.all).toHaveLength(0);
  });
});

describe('reddit_ads_get_bid_suggestion', () => {
  const suggestion = {
    json: { data: { min_bid_value: 100_000, bid_suggestion_median: 1_250_000, currency: 'EUR' } },
  };

  it('posts the wrapped forecasting request and converts the answer', async () => {
    const s = await session(() => suggestion, { defaultAccountId: 'a2_d' });
    const res = await s.call('reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00Z',
      end_time: '2027-01-31T00:00:00+01:00',
      bid_type: 'CPC',
      budget_type: 'daily',
      budget: 37.5,
      targeting: { geolocations: ['DE'], communities: ['saas'] },
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual({
      bid_suggestion: {
        min_bid_value: 100_000,
        min_bid_value_amount: 0.1,
        bid_suggestion_median: 1_250_000,
        bid_suggestion_median_amount: 1.25,
        currency: 'EUR',
      },
    });
    expect(s.api.map((c) => [c.method, c.url])).toEqual([
      ['POST', `${BASE}/forecasting/bid_suggestions`],
    ]);
    expect(JSON.parse(s.api[0]!.body!)).toEqual({
      data: {
        duration: { start_time: '2027-01-15T00:00:00Z', end_time: '2027-01-31T00:00:00+01:00' },
        ad_account_id: 'a2_d',
        bid_type: 'CPC',
        goal_type: 'DAILY_SPEND',
        goal_value: 37_500_000,
        targeting: { geolocations: ['DE'], communities: ['saas'] },
      },
    });
  });

  it('works without any ad account and sends only the duration', async () => {
    const s = await session(() => suggestion);
    const res = await s.call('reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00Z',
    });
    expect(res.isError).toBe(false);
    expect(JSON.parse(s.api[0]!.body!)).toEqual({
      data: { duration: { start_time: '2027-01-15T00:00:00Z' } },
    });
  });

  it.each([
    ['a budget without budget_type', { budget: 10 }, /budget and budget_type/],
    ['a timestamp without a time zone', { start_time: '2027-01-15T00:00:00' }, /time zone/],
    ['an unknown targeting key', { targeting: { age: ['18-24'] } }, /age/],
    ['a negative budget', { budget: -5, budget_type: 'daily' }, /budget/],
  ])('rejects %s without calling Reddit', async (_label, args, message) => {
    const s = await session(() => suggestion);
    const res = await s.call('reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00Z',
      ...args,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(message);
    expect(s.api).toHaveLength(0);
  });
});

describe('reddit_ads_get_performance_report', () => {
  const report = {
    json: {
      data: {
        metrics: [{ date: '2026-12-01', clicks: 4, spend: 51_036_973, cpc: 12_759_243.25 }],
        metrics_updated_at: '2026-12-26T02:16:44Z',
      },
    },
  };
  const range = { start_date: '2026-12-01', end_date: '2026-12-07' };

  it('requests the default fields for the default account', async () => {
    const s = await session(() => report, { defaultAccountId: 'a2_d' });
    const res = await s.call('reddit_ads_get_performance_report', range);
    expect(res.json).toEqual({
      account_id: 'a2_d',
      start_date: '2026-12-01',
      end_date: '2026-12-07',
      breakdowns: [],
      metrics_updated_at: '2026-12-26T02:16:44Z',
      row_count: 1,
      truncated: false,
      rows: [{ date: '2026-12-01', clicks: 4, spend: 51.036973, cpc: 12.75924325 }],
    });
    expect(s.api.map((c) => [c.method, c.url])).toEqual([
      ['POST', `${BASE}/ad_accounts/a2_d/reports?page.size=500`],
    ]);
    expect(JSON.parse(s.api[0]!.body!)).toEqual({
      data: {
        starts_at: '2026-12-01T00:00:00Z',
        ends_at: '2026-12-07T00:00:00Z',
        fields: ['IMPRESSIONS', 'CLICKS', 'SPEND', 'CTR', 'CPC', 'ECPM', 'CURRENCY'],
      },
    });
  });

  it('passes fields, breakdowns, time zone and filter through, upper-casing names', async () => {
    const s = await session(() => report);
    const res = await s.call('reddit_ads_get_performance_report', {
      ...range,
      account_id: 'a2_x',
      fields: ['clicks', 'Spend'],
      breakdowns: ['date', 'Campaign_Id'],
      time_zone_id: 'Europe/Berlin',
      filter: 'campaign:id==123',
    });
    expect(res.json).toMatchObject({ account_id: 'a2_x', breakdowns: ['DATE', 'CAMPAIGN_ID'] });
    expect(JSON.parse(s.api[0]!.body!).data).toEqual({
      starts_at: '2026-12-01T00:00:00Z',
      ends_at: '2026-12-07T00:00:00Z',
      fields: ['CLICKS', 'SPEND'],
      breakdowns: ['DATE', 'CAMPAIGN_ID'],
      time_zone_id: 'Europe/Berlin',
      filter: 'campaign:id==123',
    });
  });

  it.each([
    [1, '1'],
    [250, '250'],
    [1000, '1000'],
    [5000, '1000'],
  ])('asks Reddit for a page of min(limit, 1000): limit %i', async (limit, pageSize) => {
    const s = await session(() => report);
    await s.call('reddit_ads_get_performance_report', { ...range, account_id: 'a', limit });
    expect(query(s.api[0]!)).toEqual({ 'page.size': pageSize });
  });

  it('reports a null metrics_updated_at and an empty report', async () => {
    const s = await session(() => ({ json: { data: { metrics: [] } } }));
    const res = await s.call('reddit_ads_get_performance_report', { ...range, account_id: 'a' });
    expect(res.json).toMatchObject({ metrics_updated_at: null, row_count: 0, rows: [] });
  });

  it('accepts a single-day range', async () => {
    const s = await session(() => report);
    const res = await s.call('reddit_ads_get_performance_report', {
      account_id: 'a',
      start_date: '2026-12-01',
      end_date: '2026-12-01',
    });
    expect(res.isError).toBe(false);
  });

  it.each([
    ['a date in another format', { start_date: '01/12/2026' }, /start_date/],
    ['a missing end date', { end_date: undefined }, /end_date/],
    [
      'an end date before the start date',
      { end_date: '2026-11-30' },
      /end_date must not be before/,
    ],
    ['an unknown breakdown', { breakdowns: ['AGE'] }, /Unknown breakdown\(s\): AGE/],
    [
      'five breakdowns',
      { breakdowns: ['DATE', 'AD_ID', 'COUNTRY', 'REGION', 'HOUR'] },
      /breakdowns/,
    ],
    ['an empty field list', { fields: [] }, /fields/],
    ['an empty filter', { filter: '' }, /filter/],
  ])('rejects %s without calling Reddit', async (_label, args, message) => {
    const s = await session(() => report);
    const res = await s.call('reddit_ads_get_performance_report', {
      ...range,
      account_id: 'a',
      ...args,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(message);
    expect(s.api).toHaveLength(0);
  });
});

describe('limit bounds', () => {
  const LIMIT_TOOLS: [string, Record<string, unknown>][] = [
    ['reddit_ads_list_accounts', {}],
    ...ACCOUNT_TOOLS,
  ];

  it.each(LIMIT_TOOLS)('%s rejects limits outside 1..5000', async (tool, args) => {
    const s = await session(undefined, { defaultAccountId: 'a2_d' });
    for (const limit of [0, -1, 5001, 1.5, '10']) {
      const res = await s.call(tool, { ...args, limit });
      expect(res.isError, `limit ${limit}`).toBe(true);
      expect(res.text, `limit ${limit}`).toMatch(/limit/);
    }
    expect(s.all).toHaveLength(0);
  });

  it.each(LIMIT_TOOLS)('%s accepts the limits 1 and 5000', async (tool, args) => {
    const s = await session(undefined, { defaultAccountId: 'a2_d' });
    for (const limit of [1, 5000]) {
      expect((await s.call(tool, { ...args, limit })).isError, `limit ${limit}`).toBe(false);
    }
  });

  it('defaults to 500 rows', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ id: `c${i}` }));
    const s = await session((_c, n) => ({
      json: { data: many, pagination: { next_url: `${BASE}/ad_accounts/a/campaigns?p=${n}` } },
    }));
    const res = await s.call('reddit_ads_list_campaigns', { account_id: 'a' });
    expect(res.json).toMatchObject({ count: 500, truncated: true });
    expect(s.api).toHaveLength(5);
  });
});

describe('errors', () => {
  it.each(ACCOUNT_TOOLS)('%s needs an account when no default is set', async (tool, args) => {
    const s = await session();
    const res = await s.call(tool, args);
    expect(res.isError).toBe(true);
    expect(res.text).toContain('No ad account given');
    expect(res.text).toContain('REDDIT_ADS_ACCOUNT_ID');
    expect(s.all).toHaveLength(0);
  });

  it.each(ACCOUNT_TOOLS)('%s rejects an empty account_id', async (tool, args) => {
    const s = await session(undefined, { defaultAccountId: 'a2_d' });
    expect((await s.call(tool, { ...args, account_id: '' })).isError).toBe(true);
    expect(s.all).toHaveLength(0);
  });

  it('turns a Reddit API error into a tool error with status and body', async () => {
    const s = await session(() => ({ status: 403, json: { error: { message: 'no access' } } }));
    const res = await s.call('reddit_ads_list_campaigns', { account_id: 'a2_other' });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/^RedditApiError: Reddit Ads API GET .*failed with HTTP 403/);
    expect(res.text).toContain('no access');
    expect(res.text).not.toContain('access-1');
  });

  it('tells the user to log in when there is no refresh token', async () => {
    const dir = await tempDir();
    const s = await session(undefined, {
      envRefreshToken: undefined,
      tokenFile: `${dir}/credentials.json`,
    });
    const res = await s.call('reddit_ads_whoami');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/reddit-ads-mcp-server login/);
    expect(s.all).toHaveLength(0);
  });

  it('reports missing app credentials as a tool error', async () => {
    const s = await session(undefined, { clientId: undefined });
    const res = await s.call('reddit_ads_whoami');
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/^ConfigError: Missing REDDIT_ADS_CLIENT_ID/);
  });

  it('reports a refused token refresh as a tool error', async () => {
    const f = stubFetch(() => ({ status: 400, json: { error: 'invalid_grant' } }));
    vi.stubGlobal('fetch', f.impl);
    const cfg = coreConfig();
    const server = buildServer(cfg, new TokenManager(cfg));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    clients.push(client);
    const res = await client.callTool({ name: 'reddit_ads_whoami', arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toBe(
      'AuthError: Reddit token request failed (HTTP 400): invalid_grant',
    );
    expect(f.calls).toHaveLength(1);
  });
});
