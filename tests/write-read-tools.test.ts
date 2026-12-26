import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import type { ResolvedConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import {
  type Call,
  TOKEN_OK,
  apiCalls,
  bodyOf,
  fakeFetch,
  isTokenCall,
  testConfig,
} from './helpers.js';

// The read tools that came with the write feature, exercised on a read-only
// server: they must work without REDDIT_ADS_ENABLE_WRITES.

const BASE = 'https://ads-api.reddit.com/api/v3';
const NEW_READ_TOOLS = [
  'reddit_ads_get_ad_group',
  'reddit_ads_get_bid_suggestion',
  'reddit_ads_get_campaign',
  'reddit_ads_list_funding_instruments',
];

type Reply = ReturnType<Parameters<typeof fakeFetch>[0]>;

function stubFetch(route: (call: Call, n: number) => Reply) {
  const f = fakeFetch((c, n) => (isTokenCall(c) ? TOKEN_OK : route(c, n)));
  vi.stubGlobal('fetch', f.impl);
  return f;
}

async function connect(cfg: ResolvedConfig = testConfig({ defaultAccountId: 'a2_acct' })) {
  const server = buildServer(cfg, new TokenManager(cfg));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  try {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]?.text ?? '';
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    // biome-ignore lint/suspicious/noExplicitAny: parsed tool output, asserted field by field
    return { isError: res.isError === true, text, json: json as any };
  } catch (err) {
    return {
      isError: true,
      text: err instanceof Error ? err.message : String(err),
      // biome-ignore lint/suspicious/noExplicitAny: same shape as the success branch
      json: undefined as any,
    };
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('new read tools', () => {
  it.each([false, true])('are registered and read-only (writes enabled: %s)', async (writes) => {
    const client = await connect(testConfig({ writesEnabled: writes }));
    const { tools } = await client.listTools();
    for (const name of NEW_READ_TOOLS) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.annotations?.readOnlyHint, name).toBe(true);
      expect(tool!.annotations?.destructiveHint, name).not.toBe(true);
    }
  });
});

describe('reddit_ads_get_campaign', () => {
  it('GETs the campaign and adds spend_cap_amount next to the raw field', async () => {
    const campaign = {
      id: 'c1',
      name: 'Launch',
      objective: 'CLICKS',
      configured_status: 'ACTIVE',
      effective_status: 'ACTIVE',
      spend_cap: 2_500_000_000,
      goal_type: null,
      goal_value: null,
      funding_instrument_id: 'fi_1',
    };
    const f = stubFetch(() => ({ json: { data: campaign } }));
    const res = await call(await connect(), 'reddit_ads_get_campaign', { campaign_id: 'c1' });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('GET');
    expect(sent[0]!.url).toBe(`${BASE}/campaigns/c1`);
    expect(res.json).toEqual({ campaign: { ...campaign, spend_cap_amount: 2500 } });
  });

  it('escapes the id and requires it', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'x' } } }));
    const client = await connect();
    await call(client, 'reddit_ads_get_campaign', { campaign_id: 'c/1?x' });
    expect(apiCalls(f.calls)[0]!.url).toBe(`${BASE}/campaigns/c%2F1%3Fx`);
    expect((await call(client, 'reddit_ads_get_campaign', {})).isError).toBe(true);
    expect((await call(client, 'reddit_ads_get_campaign', { campaign_id: '' })).isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(1);
  });

  it("surfaces a 404 as an isError result with Reddit's message", async () => {
    stubFetch(() => ({ status: 404, json: { error: { message: 'campaign c404 not found' } } }));
    const res = await call(await connect(), 'reddit_ads_get_campaign', { campaign_id: 'c404' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('HTTP 404');
    expect(res.text).toContain('campaign c404 not found');
  });
});

describe('reddit_ads_get_ad_group', () => {
  it('GETs the ad group and adds goal_value_amount and bid_value_amount', async () => {
    const adGroup = {
      id: 'ag1',
      campaign_id: 'c1',
      bid_strategy: 'MANUAL_BIDDING',
      bid_value: 450_000,
      goal_type: 'DAILY_SPEND',
      goal_value: 37_500_000,
      optimization_goal: 'CLICKS',
      start_time: '2026-12-01T00:00:00Z',
      end_time: null,
      targeting: { communities: ['salesforce'], geolocations: ['DE'], locations: ['FEED'] },
    };
    const f = stubFetch(() => ({ json: { data: adGroup } }));
    const res = await call(await connect(), 'reddit_ads_get_ad_group', { ad_group_id: 'ag1' });
    expect(res.isError).toBe(false);
    const [sent] = apiCalls(f.calls);
    expect(sent!.method).toBe('GET');
    expect(sent!.url).toBe(`${BASE}/ad_groups/ag1`);
    expect(res.json).toEqual({
      ad_group: { ...adGroup, goal_value_amount: 37.5, bid_value_amount: 0.45 },
    });
  });

  it('adds no bid_value_amount for a bidless ad group', async () => {
    stubFetch(() => ({
      json: {
        data: {
          id: 'ag1',
          bid_strategy: 'BIDLESS',
          bid_value: null,
          goal_type: 'LIFETIME_SPEND',
          goal_value: 900_000_000,
        },
      },
    }));
    const res = await call(await connect(), 'reddit_ads_get_ad_group', { ad_group_id: 'ag1' });
    expect(res.json.ad_group.goal_value_amount).toBe(900);
    expect(res.json.ad_group.bid_value).toBeNull();
    expect(res.json.ad_group).not.toHaveProperty('bid_value_amount');
  });
});

describe('_amount siblings on the list tools', () => {
  it('adds them to campaigns without changing the raw fields', async () => {
    const campaigns = [
      { id: 'c1', name: 'One', spend_cap: 100_000_000, goal_type: 'DAILY_SPEND', goal_value: 5e6 },
      { id: 'c2', name: 'Two', spend_cap: null, goal_type: null, goal_value: null },
    ];
    stubFetch(() => ({ json: { data: campaigns } }));
    const res = await call(await connect(), 'reddit_ads_list_campaigns', {});
    expect(res.json).toEqual({
      count: 2,
      truncated: false,
      campaigns: [{ ...campaigns[0], spend_cap_amount: 100, goal_value_amount: 5 }, campaigns[1]],
    });
  });

  it('adds them to ad groups without changing the raw fields', async () => {
    const adGroups = [
      { id: 'ag1', goal_type: 'DAILY_SPEND', goal_value: 37_500_000, bid_value: 10_000 },
      { id: 'ag2', goal_type: 'LIFETIME_SPEND', goal_value: 1_234_560_000, bid_value: null },
    ];
    const f = stubFetch(() => ({ json: { data: adGroups } }));
    const res = await call(await connect(), 'reddit_ads_list_ad_groups', { campaign_id: 'c1' });
    expect(new URL(apiCalls(f.calls)[0]!.url).searchParams.get('campaign_id')).toBe('c1');
    expect(res.json.ad_groups).toEqual([
      { ...adGroups[0], goal_value_amount: 37.5, bid_value_amount: 0.01 },
      { ...adGroups[1], goal_value_amount: 1234.56 },
    ]);
  });
});

describe('reddit_ads_list_funding_instruments', () => {
  const instruments = [
    { id: 'fi_1', name: 'Card', currency: 'EUR', billable_amount: 12_340_000, credit_limit: 500 },
    { id: 'fi_2', name: 'Invoice', currency: 'EUR', billable_amount: null, credit_limit: null },
  ];

  it('GETs the instruments of the default account', async () => {
    const f = stubFetch(() => ({ json: { data: instruments } }));
    const res = await call(await connect(), 'reddit_ads_list_funding_instruments', {});
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('GET');
    const url = new URL(sent[0]!.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/ad_accounts/a2_acct/funding_instruments`);
    expect(url.searchParams.has('mode')).toBe(false);
    expect(res.json).toEqual({
      count: 2,
      truncated: false,
      // credit_limit has no documented unit, so it gets no _amount sibling.
      funding_instruments: [{ ...instruments[0], billable_amount_amount: 12.34 }, instruments[1]],
    });
  });

  it('passes account_id and mode through', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    await call(await connect(), 'reddit_ads_list_funding_instruments', {
      account_id: 'a2_other',
      mode: 'ALL',
    });
    const url = new URL(apiCalls(f.calls)[0]!.url);
    expect(url.pathname).toBe('/api/v3/ad_accounts/a2_other/funding_instruments');
    expect(url.searchParams.get('mode')).toBe('ALL');
  });

  it('follows pagination and honours limit', async () => {
    const f = stubFetch((c) =>
      c.url.includes('cursor=2')
        ? { json: { data: [{ id: 'fi_3' }, { id: 'fi_4' }] } }
        : {
            json: {
              data: [{ id: 'fi_1' }, { id: 'fi_2' }],
              pagination: { next_url: `${BASE}/ad_accounts/a2_acct/funding_instruments?cursor=2` },
            },
          },
    );
    const res = await call(await connect(), 'reddit_ads_list_funding_instruments', { limit: 3 });
    expect(res.json.count).toBe(3);
    expect(res.json.truncated).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(2);
  });

  it('rejects an unknown mode and a missing account', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const bad = await call(await connect(), 'reddit_ads_list_funding_instruments', {
      mode: 'EXPIRED',
    });
    expect(bad.isError).toBe(true);
    const noAccount = await call(
      await connect(testConfig()),
      'reddit_ads_list_funding_instruments',
      {},
    );
    expect(noAccount.isError).toBe(true);
    expect(noAccount.text).toContain('REDDIT_ADS_ACCOUNT_ID');
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_get_bid_suggestion', () => {
  it('POSTs the planned setup with the budget in microcurrency', async () => {
    const f = stubFetch(() => ({
      json: {
        data: {
          min_bid_value: 200_000,
          bid_suggestion_min: 350_000,
          bid_suggestion_median: 500_000,
          bid_suggestion_max: 1_250_000,
          currency: 'EUR',
        },
      },
    }));
    const res = await call(await connect(), 'reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00Z',
      end_time: '2027-02-15T00:00:00Z',
      bid_type: 'CPC',
      bid_strategy: 'MANUAL_BIDDING',
      campaign_objective: 'CLICKS',
      optimization_goal: 'CLICKS',
      budget_type: 'daily',
      budget: 37.5,
      targeting: { geolocations: ['DE'], communities: ['salesforce'] },
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.url).toBe(`${BASE}/forecasting/bid_suggestions`);
    expect(bodyOf(sent[0]!)).toEqual({
      data: {
        duration: { start_time: '2027-01-15T00:00:00Z', end_time: '2027-02-15T00:00:00Z' },
        ad_account_id: 'a2_acct',
        bid_type: 'CPC',
        bid_strategy: 'MANUAL_BIDDING',
        campaign_objective: 'CLICKS',
        optimization_goal: 'CLICKS',
        goal_type: 'DAILY_SPEND',
        goal_value: 37_500_000,
        targeting: { geolocations: ['DE'], communities: ['salesforce'] },
      },
    });
    expect(res.json).toEqual({
      bid_suggestion: {
        min_bid_value: 200_000,
        min_bid_value_amount: 0.2,
        bid_suggestion_min: 350_000,
        bid_suggestion_min_amount: 0.35,
        bid_suggestion_median: 500_000,
        bid_suggestion_median_amount: 0.5,
        bid_suggestion_max: 1_250_000,
        bid_suggestion_max_amount: 1.25,
        currency: 'EUR',
      },
    });
  });

  it('sends only the duration when nothing else is given and no account is configured', async () => {
    const f = stubFetch(() => ({ json: { data: { min_bid_value: 200_000 } } }));
    const res = await call(await connect(testConfig()), 'reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00+01:00',
    });
    expect(res.isError).toBe(false);
    expect(bodyOf(apiCalls(f.calls)[0]!)).toEqual({
      data: { duration: { start_time: '2027-01-15T00:00:00+01:00' } },
    });
  });

  it('maps a lifetime budget to LIFETIME_SPEND', async () => {
    const f = stubFetch(() => ({ json: { data: {} } }));
    await call(await connect(), 'reddit_ads_get_bid_suggestion', {
      account_id: 'a2_other',
      start_time: '2027-01-15T00:00:00Z',
      budget_type: 'lifetime',
      budget: 1200,
    });
    expect(bodyOf(apiCalls(f.calls)[0]!)).toMatchObject({
      data: { ad_account_id: 'a2_other', goal_type: 'LIFETIME_SPEND', goal_value: 1_200_000_000 },
    });
  });

  it('is a read: a 5xx is retried even though it is a POST', async () => {
    let n = 0;
    const f = stubFetch(() =>
      ++n === 1
        ? { status: 503, headers: { 'retry-after': '0' } }
        : { json: { data: { min_bid_value: 200_000 } } },
    );
    const res = await call(await connect(), 'reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00Z',
    });
    expect(res.isError).toBe(false);
    expect(apiCalls(f.calls)).toHaveLength(2);
  });

  it.each([
    ['a missing start_time', { start_time: undefined }],
    ['a start_time without a time zone', { start_time: '2027-01-15T00:00:00' }],
    ['a budget without budget_type', { budget: 50 }],
    ['a budget_type without budget', { budget_type: 'daily' }],
    ['a budget with 3 decimals', { budget_type: 'daily', budget: 1.005 }],
    ['a negative budget', { budget_type: 'daily', budget: -5 }],
    ['an unknown bid_type', { bid_type: 'CPA' }],
    ['an unknown bid_strategy', { bid_strategy: 'AUTO' }],
    ['an unknown campaign_objective', { campaign_objective: 'TRAFFIC' }],
    ['an unknown budget_type', { budget_type: 'weekly', budget: 5 }],
    ['an unknown targeting key', { targeting: { age: ['18-24'] } }],
  ])('rejects %s without calling the API', async (_what, over) => {
    const f = stubFetch(() => ({ json: { data: {} } }));
    const res = await call(await connect(), 'reddit_ads_get_bid_suggestion', {
      start_time: '2027-01-15T00:00:00Z',
      ...over,
    });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('ids that would change the request path', () => {
  it.each([
    ['reddit_ads_get_campaign', { campaign_id: '..' }],
    ['reddit_ads_get_ad_group', { ad_group_id: '.' }],
    ['reddit_ads_list_campaigns', { account_id: '..' }],
    ['reddit_ads_list_funding_instruments', { account_id: '..' }],
    [
      'reddit_ads_get_performance_report',
      { account_id: '..', start_date: '2026-12-01', end_date: '2026-12-02' },
    ],
  ])('%s refuses %j without calling the API', async (name, args) => {
    const f = stubFetch(() => ({ json: { data: {} } }));
    const res = await call(await connect(), name, args);
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/not a valid id/);
    expect(f.calls.filter((c) => !isTokenCall(c))).toHaveLength(0);
  });
});
