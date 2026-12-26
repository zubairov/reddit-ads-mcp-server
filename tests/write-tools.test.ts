import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import type { ResolvedConfig } from '../src/config.js';
import { RedditHttpClient } from '../src/reddit/http.js';
import { RedditAdsWriteApi } from '../src/reddit/write.js';
import { buildServer } from '../src/server.js';
import { registerWriteTools } from '../src/tools/write.js';
import {
  apiCalls,
  bodyOf,
  type Call,
  fakeFetch,
  isTokenCall,
  TOKEN_OK,
  TOKEN_WRITE,
  testConfig,
} from './helpers.js';

const BASE = 'https://ads-api.reddit.com/api/v3';

const WRITE_TOOLS = [
  'reddit_ads_create_ad_group',
  'reddit_ads_create_campaign',
  'reddit_ads_set_status',
  'reddit_ads_update_ad_group',
  'reddit_ads_update_ad_group_budget',
  'reddit_ads_update_campaign',
];

const writeConfig = (over: Partial<ResolvedConfig> = {}) =>
  testConfig({
    writesEnabled: true,
    scopes: ['adsread', 'adsedit'],
    defaultAccountId: 'a2_acct',
    ...over,
  });

type Route = Parameters<typeof fakeFetch>[0];
type Reply = ReturnType<Route>;

/** Stubs global fetch: token calls are answered here, everything else by `route`. */
function stubFetch(
  route: (call: Call, n: number) => Reply = () => ({}),
  token: Reply = TOKEN_WRITE,
) {
  const f = fakeFetch((c, n) => (isTokenCall(c) ? token : route(c, n)));
  vi.stubGlobal('fetch', f.impl);
  return f;
}

async function connect(cfg: ResolvedConfig = writeConfig()) {
  const server = buildServer(cfg, new TokenManager(cfg));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

interface Outcome {
  isError: boolean;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: parsed tool output, asserted field by field
  json: any;
}

/** Calls a tool. A rejected call and an `isError` result both count as an error. */
async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Outcome> {
  try {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0]?.text ?? '';
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: res.isError === true, text, json };
  } catch (err) {
    return {
      isError: true,
      text: err instanceof Error ? err.message : String(err),
      json: undefined,
    };
  }
}

const AD_GROUP_ARGS = {
  campaign_id: 'camp1',
  name: 'Ad group one',
  budget_type: 'daily',
  budget: 37.5,
  bid_strategy: 'BIDLESS',
  bid_type: 'CPC',
};

afterEach(() => vi.unstubAllGlobals());

describe('write gate', () => {
  it('registers no write tool when writes are disabled', async () => {
    const client = await connect(testConfig());
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of WRITE_TOOLS) expect(names).not.toContain(name);
    expect(names.filter((n) => /create|update|set_status|delete|archive/.test(n))).toEqual([]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('registers the six write tools when writes are enabled, next to the read tools', async () => {
    const off = await (await connect(testConfig())).listTools();
    const on = await (await connect()).listTools();
    const offNames = off.tools.map((t) => t.name).sort();
    const onNames = on.tools.map((t) => t.name).sort();
    expect(onNames.filter((n) => !offNames.includes(n))).toEqual(WRITE_TOOLS);
    expect(offNames.filter((n) => !onNames.includes(n))).toEqual([]);
  });

  it('refuses a write tool call when writes are disabled, without touching the network', async () => {
    const f = stubFetch();
    const client = await connect(testConfig({ defaultAccountId: 'a2_acct' }));
    for (const name of WRITE_TOOLS) {
      const res = await call(client, name, {
        name: 'Launch',
        objective: 'CLICKS',
        campaign_id: 'c1',
        ad_group_id: 'ag1',
        entity: 'campaign',
        id: 'c1',
        status: 'PAUSED',
        budget: 5,
      });
      expect(res.isError).toBe(true);
    }
    expect(f.calls).toHaveLength(0);
  });

  it('keeps the write module closed for a config that did not opt in', () => {
    const cfg = testConfig();
    const tokens = new TokenManager(cfg);
    const server = new McpServer({ name: 't', version: '0' });
    const api = new RedditAdsWriteApi(new RedditHttpClient(cfg, tokens));
    expect(() => registerWriteTools(server, cfg, tokens, api)).toThrow(/REDDIT_ADS_ENABLE_WRITES/);
    // Truthy but not `true`: a hand-built config must not open the gate.
    const sloppy = testConfig({ writesEnabled: 'false' as unknown as boolean });
    expect(() => registerWriteTools(server, sloppy, tokens, api)).toThrow();
  });

  it('describes the mode in the server instructions', async () => {
    const off = (await connect(testConfig())).getInstructions() ?? '';
    expect(off).toMatch(/read-only/);
    expect(off).toContain('REDDIT_ADS_ENABLE_WRITES');
    const on =
      (
        await connect(writeConfig({ maxDailyBudget: 55, maxLifetimeBudget: 777, maxBid: 3.25 }))
      ).getInstructions() ?? '';
    expect(on).not.toMatch(/read-only/);
    expect(on).toMatch(/PAUSED/);
    expect(on).toMatch(/dry_run/);
    expect(on).toContain('55');
    expect(on).toContain('777');
    expect(on).toContain('bids above 3.25');
  });

  it('reports writes_enabled in whoami', async () => {
    stubFetch(() => ({ json: { data: { id: 'u1' } } }));
    const off = await call(await connect(testConfig()), 'reddit_ads_whoami', {});
    expect(off.json.writes_enabled).toBe(false);
    const on = await call(await connect(), 'reddit_ads_whoami', {});
    expect(on.json.writes_enabled).toBe(true);
  });
});

describe('tool annotations', () => {
  it('marks read tools read-only and write tools not', async () => {
    const { tools } = await (await connect()).listTools();
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(!WRITE_TOOLS.includes(t.name));
    }
  });

  it('marks creates non-idempotent and PATCH-style updates idempotent', async () => {
    const { tools } = await (await connect()).listTools();
    const ann = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    expect(ann.reddit_ads_create_campaign?.idempotentHint).toBe(false);
    expect(ann.reddit_ads_create_ad_group?.idempotentHint).toBe(false);
    expect(ann.reddit_ads_update_campaign?.idempotentHint).toBe(true);
    expect(ann.reddit_ads_update_ad_group?.idempotentHint).toBe(true);
    expect(ann.reddit_ads_update_ad_group_budget?.idempotentHint).toBe(true);
    expect(ann.reddit_ads_set_status?.idempotentHint).toBe(true);
  });

  it('marks only the tool that can archive or delete as destructive', async () => {
    const { tools } = await (await connect()).listTools();
    const destructive = tools.filter((t) => t.annotations?.destructiveHint === true);
    expect(destructive.map((t) => t.name)).toEqual(['reddit_ads_set_status']);
    for (const t of tools.filter((x) => WRITE_TOOLS.includes(x.name))) {
      // The MCP default for destructiveHint is true, so it has to be set explicitly.
      expect(typeof t.annotations?.destructiveHint, t.name).toBe('boolean');
    }
  });

  it('gives every write tool a dry_run argument', async () => {
    const { tools } = await (await connect()).listTools();
    for (const t of tools.filter((x) => WRITE_TOOLS.includes(x.name))) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, { type?: string }>;
      expect(props.dry_run?.type, t.name).toBe('boolean');
      expect(t.inputSchema.required ?? [], t.name).not.toContain('dry_run');
    }
  });

  it('lets only set_status archive or delete', async () => {
    const { tools } = await (await connect()).listTools();
    const statusEnum = (name: string) =>
      (
        tools.find((t) => t.name === name)!.inputSchema.properties as Record<
          string,
          { enum?: string[] }
        >
      ).status?.enum;
    for (const name of [
      'reddit_ads_create_campaign',
      'reddit_ads_update_campaign',
      'reddit_ads_create_ad_group',
      'reddit_ads_update_ad_group',
    ]) {
      expect([...(statusEnum(name) ?? [])].sort(), name).toEqual(['ACTIVE', 'PAUSED']);
    }
    expect([...(statusEnum('reddit_ads_set_status') ?? [])].sort()).toEqual([
      'ACTIVE',
      'ARCHIVED',
      'DELETED',
      'PAUSED',
    ]);
  });
});

describe('reddit_ads_create_campaign', () => {
  it('POSTs the campaign, PAUSED by default, and returns the entity with _amount siblings', async () => {
    const f = stubFetch(() => ({
      status: 201,
      json: {
        data: {
          id: 'c9',
          name: 'Launch',
          objective: 'CLICKS',
          configured_status: 'PAUSED',
          effective_status: 'PAUSED',
          spend_cap: 250_000_000,
        },
      },
    }));
    const res = await call(await connect(), 'reddit_ads_create_campaign', {
      name: 'Launch',
      objective: 'CLICKS',
      funding_instrument_id: 'fi_1',
      spend_cap: 250,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.url).toBe(`${BASE}/ad_accounts/a2_acct/campaigns`);
    expect(bodyOf(sent[0]!)).toEqual({
      data: {
        name: 'Launch',
        objective: 'CLICKS',
        configured_status: 'PAUSED',
        funding_instrument_id: 'fi_1',
        spend_cap: 250_000_000,
      },
    });
    expect(res.json).toEqual({
      dry_run: false,
      sent: true,
      request: {
        method: 'POST',
        url: `${BASE}/ad_accounts/a2_acct/campaigns`,
        body: bodyOf(sent[0]!),
      },
      campaign: {
        id: 'c9',
        name: 'Launch',
        objective: 'CLICKS',
        configured_status: 'PAUSED',
        effective_status: 'PAUSED',
        spend_cap: 250_000_000,
        spend_cap_amount: 250,
      },
    });
  });

  it('sends only the required fields when nothing optional is given', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'c9' } } }));
    await call(await connect(), 'reddit_ads_create_campaign', {
      account_id: 'a2_other',
      name: 'Launch',
      objective: 'IMPRESSIONS',
    });
    const [sent] = apiCalls(f.calls);
    expect(sent!.url).toBe(`${BASE}/ad_accounts/a2_other/campaigns`);
    expect(bodyOf(sent!)).toEqual({
      data: { name: 'Launch', objective: 'IMPRESSIONS', configured_status: 'PAUSED' },
    });
  });

  it('activates only on an explicit status', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'c9' } } }));
    await call(await connect(), 'reddit_ads_create_campaign', {
      name: 'Launch',
      objective: 'CLICKS',
      status: 'ACTIVE',
    });
    expect(bodyOf(apiCalls(f.calls)[0]!)).toMatchObject({ data: { configured_status: 'ACTIVE' } });
  });

  it('returns the exact request for a dry run and calls nothing', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_campaign', {
      name: 'Launch',
      objective: 'CLICKS',
      spend_cap: 37.5,
      dry_run: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual({
      dry_run: true,
      sent: false,
      request: {
        method: 'POST',
        url: `${BASE}/ad_accounts/a2_acct/campaigns`,
        body: {
          data: {
            name: 'Launch',
            objective: 'CLICKS',
            configured_status: 'PAUSED',
            spend_cap: 37_500_000,
          },
        },
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it('refuses a spend cap above the lifetime cap before any API call', async () => {
    const f = stubFetch();
    const client = await connect(writeConfig({ maxLifetimeBudget: 500 }));
    for (const dry_run of [false, true]) {
      const res = await call(client, 'reddit_ads_create_campaign', {
        name: 'Launch',
        objective: 'CLICKS',
        spend_cap: 500.01,
        dry_run,
      });
      expect(res.isError).toBe(true);
      expect(res.text).toContain('REDDIT_ADS_MAX_LIFETIME_BUDGET');
      expect(res.text).toContain('500');
    }
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('accepts a spend cap exactly at the cap', async () => {
    stubFetch();
    const res = await call(
      await connect(writeConfig({ maxLifetimeBudget: 500 })),
      'reddit_ads_create_campaign',
      { name: 'Launch', objective: 'CLICKS', spend_cap: 500, dry_run: true },
    );
    expect(res.json.request.body.data.spend_cap).toBe(500_000_000);
  });

  it.each([
    ['an unknown objective', { objective: 'TRAFFIC' }],
    ['a lower-case objective', { objective: 'clicks' }],
    ['status ARCHIVED', { status: 'ARCHIVED' }],
    ['status DELETED', { status: 'DELETED' }],
    ['an unknown status', { status: 'ENABLED' }],
    ['a zero spend cap', { spend_cap: 0 }],
    ['a negative spend cap', { spend_cap: -5 }],
    ['a spend cap with 3 decimals', { spend_cap: 10.005 }],
    ['a spend cap given as a string', { spend_cap: '250' }],
    ['a 2-character name', { name: 'ab' }],
    ['a dry_run that is not a boolean', { dry_run: 'yes' }],
  ])('rejects %s without calling the API', async (_what, over) => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_campaign', {
      name: 'Launch',
      objective: 'CLICKS',
      ...over,
    });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('rejects a call with required arguments missing', async () => {
    const f = stubFetch();
    const client = await connect();
    expect((await call(client, 'reddit_ads_create_campaign', { name: 'Launch' })).isError).toBe(
      true,
    );
    expect(
      (await call(client, 'reddit_ads_create_campaign', { objective: 'CLICKS' })).isError,
    ).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('asks for an account when none is given or configured', async () => {
    const f = stubFetch();
    const res = await call(
      await connect(writeConfig({ defaultAccountId: undefined })),
      'reddit_ads_create_campaign',
      { name: 'Launch', objective: 'CLICKS' },
    );
    expect(res.isError).toBe(true);
    expect(res.text).toContain('REDDIT_ADS_ACCOUNT_ID');
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_update_campaign', () => {
  it.each([
    [{ name: 'Renamed' }, { name: 'Renamed' }],
    [{ spend_cap: 99.99 }, { spend_cap: 99_990_000 }],
    [{ status: 'PAUSED' }, { configured_status: 'PAUSED' }],
    [{ status: 'ACTIVE' }, { configured_status: 'ACTIVE' }],
    [
      { name: 'Renamed', spend_cap: 0.01, status: 'ACTIVE' },
      { name: 'Renamed', spend_cap: 10_000, configured_status: 'ACTIVE' },
    ],
  ])('PATCHes only what was given: %j', async (args, data) => {
    const f = stubFetch(() => ({ json: { data: { id: 'c1', spend_cap: 99_990_000 } } }));
    const res = await call(await connect(), 'reddit_ads_update_campaign', {
      campaign_id: 'c1',
      ...args,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('PATCH');
    expect(sent[0]!.url).toBe(`${BASE}/campaigns/c1`);
    expect(bodyOf(sent[0]!)).toEqual({ data });
    expect(res.json).toMatchObject({
      dry_run: false,
      sent: true,
      request: { method: 'PATCH', url: `${BASE}/campaigns/c1`, body: { data } },
      campaign: { id: 'c1', spend_cap: 99_990_000, spend_cap_amount: 99.99 },
    });
  });

  it('returns the exact request for a dry run and calls nothing', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_update_campaign', {
      campaign_id: 'c1',
      spend_cap: 1200,
      dry_run: true,
    });
    expect(res.json).toEqual({
      dry_run: true,
      sent: false,
      request: {
        method: 'PATCH',
        url: `${BASE}/campaigns/c1`,
        body: { data: { spend_cap: 1_200_000_000 } },
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it('refuses a spend cap above the lifetime cap before any API call', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_update_campaign', {
      campaign_id: 'c1',
      spend_cap: 20000.01,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('REDDIT_ADS_MAX_LIFETIME_BUDGET');
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('refuses an update with nothing to change, and cannot archive', async () => {
    const f = stubFetch();
    const client = await connect();
    const empty = await call(client, 'reddit_ads_update_campaign', { campaign_id: 'c1' });
    expect(empty.isError).toBe(true);
    expect(empty.text).toMatch(/Nothing to update/);
    const archive = await call(client, 'reddit_ads_update_campaign', {
      campaign_id: 'c1',
      status: 'ARCHIVED',
    });
    expect(archive.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_create_ad_group', () => {
  it('POSTs the ad group, PAUSED by default, with the budget in microcurrency', async () => {
    const f = stubFetch(() => ({
      status: 201,
      json: {
        data: {
          id: 'ag9',
          campaign_id: 'camp1',
          configured_status: 'PAUSED',
          goal_type: 'DAILY_SPEND',
          goal_value: 37_500_000,
          bid_strategy: 'BIDLESS',
          bid_value: null,
        },
      },
    }));
    const res = await call(await connect(), 'reddit_ads_create_ad_group', AD_GROUP_ARGS);
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.url).toBe(`${BASE}/ad_accounts/a2_acct/ad_groups`);
    const body = {
      data: {
        campaign_id: 'camp1',
        name: 'Ad group one',
        configured_status: 'PAUSED',
        bid_strategy: 'BIDLESS',
        bid_type: 'CPC',
        goal_type: 'DAILY_SPEND',
        goal_value: 37_500_000,
      },
    };
    expect(bodyOf(sent[0]!)).toEqual(body);
    expect(res.json).toEqual({
      dry_run: false,
      sent: true,
      request: { method: 'POST', url: `${BASE}/ad_accounts/a2_acct/ad_groups`, body },
      ad_group: {
        id: 'ag9',
        campaign_id: 'camp1',
        configured_status: 'PAUSED',
        goal_type: 'DAILY_SPEND',
        goal_value: 37_500_000,
        goal_value_amount: 37.5,
        bid_strategy: 'BIDLESS',
        bid_value: null,
      },
    });
  });

  it('sends every optional field it is given', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'ag9' } } }));
    const targeting = {
      geolocations: ['DE', 'AT'],
      excluded_geolocations: ['CH'],
      communities: ['salesforce', 'revops'],
      excluded_communities: ['memes'],
      interests: ['int_1'],
      keywords: ['crm'],
      excluded_keywords: ['free'],
      locations: ['FEED', 'COMMENTS_PAGE'],
      platforms: ['DESKTOP'],
      devices: [{ type: 'MOBILE', os: 'IOS', min_version: '17' }],
      languages: ['EN', 'DE'],
      gender: 'FEMALE',
      expand_targeting: false,
    };
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      account_id: 'a2_other',
      campaign_id: 'camp1',
      name: 'Lifetime group',
      budget_type: 'lifetime',
      budget: 1500,
      bid_strategy: 'TARGET_CPX',
      bid_type: 'CPC',
      bid: 0.45,
      optimization_goal: 'LEAD',
      start_time: '2027-01-15T00:00:00Z',
      end_time: '2027-02-15T00:00:00Z',
      targeting,
      conversion_pixel_id: 'px_1',
      status: 'ACTIVE',
    });
    expect(res.isError).toBe(false);
    const [sent] = apiCalls(f.calls);
    expect(sent!.url).toBe(`${BASE}/ad_accounts/a2_other/ad_groups`);
    expect(bodyOf(sent!)).toEqual({
      data: {
        campaign_id: 'camp1',
        name: 'Lifetime group',
        configured_status: 'ACTIVE',
        bid_strategy: 'TARGET_CPX',
        bid_type: 'CPC',
        goal_type: 'LIFETIME_SPEND',
        goal_value: 1_500_000_000,
        bid_value: 450_000,
        optimization_goal: 'LEAD',
        start_time: '2027-01-15T00:00:00Z',
        end_time: '2027-02-15T00:00:00Z',
        targeting,
        conversion_pixel_id: 'px_1',
      },
    });
  });

  it('returns the exact request for a dry run and calls nothing', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      targeting: { geolocations: ['US'] },
      dry_run: true,
    });
    expect(res.json).toEqual({
      dry_run: true,
      sent: false,
      request: {
        method: 'POST',
        url: `${BASE}/ad_accounts/a2_acct/ad_groups`,
        body: {
          data: {
            campaign_id: 'camp1',
            name: 'Ad group one',
            configured_status: 'PAUSED',
            bid_strategy: 'BIDLESS',
            bid_type: 'CPC',
            goal_type: 'DAILY_SPEND',
            goal_value: 37_500_000,
            targeting: { geolocations: ['US'] },
          },
        },
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it('refuses a daily budget above the daily cap before any API call', async () => {
    const f = stubFetch();
    const client = await connect(writeConfig({ maxDailyBudget: 50 }));
    for (const dry_run of [false, true]) {
      const res = await call(client, 'reddit_ads_create_ad_group', {
        ...AD_GROUP_ARGS,
        budget: 50.01,
        dry_run,
      });
      expect(res.isError).toBe(true);
      expect(res.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
      expect(res.text).not.toContain('REDDIT_ADS_MAX_LIFETIME_BUDGET');
    }
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('accepts a bid exactly at the bid cap', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'ag1', bid_value: 50_000_000 } } }));
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      bid_strategy: 'MANUAL_BIDDING',
      bid: 50,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0]!)).toMatchObject({ data: { bid_value: 50_000_000 } });
  });

  it.each(['MANUAL_BIDDING', 'TARGET_CPX', 'MAXIMIZE_VOLUME'])(
    'refuses a %s bid above the bid cap before any API call, also in a dry run',
    async (bid_strategy) => {
      const f = stubFetch();
      const client = await connect();
      for (const dry_run of [false, true]) {
        const res = await call(client, 'reddit_ads_create_ad_group', {
          ...AD_GROUP_ARGS,
          bid_strategy,
          bid: 50.01,
          dry_run,
        });
        expect(res.isError).toBe(true);
        expect(res.text).toContain(
          'BudgetLimitError: Refused: bid of 50.01 exceeds the bid cap of 50 set by REDDIT_ADS_MAX_BID. Nothing was sent to Reddit.',
        );
        expect(res.text).not.toContain('BUDGET');
      }
      expect(f.calls).toHaveLength(0);
    },
  );

  it('stops a bid with a slipped decimal point (500 for 0.50) under the default cap', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      bid_strategy: 'MANUAL_BIDDING',
      bid: 500,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('REDDIT_ADS_MAX_BID');
    expect(f.calls).toHaveLength(0);
  });

  it('applies a configured bid cap in both directions', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'ag1' } } }));
    const args = { ...AD_GROUP_ARGS, bid_strategy: 'MANUAL_BIDDING' };
    const low = await connect(writeConfig({ maxBid: 1.5 }));
    expect((await call(low, 'reddit_ads_create_ad_group', { ...args, bid: 1.51 })).isError).toBe(
      true,
    );
    expect(apiCalls(f.calls)).toHaveLength(0);
    expect((await call(low, 'reddit_ads_create_ad_group', { ...args, bid: 1.5 })).isError).toBe(
      false,
    );
    const high = await connect(writeConfig({ maxBid: 500 }));
    expect((await call(high, 'reddit_ads_create_ad_group', { ...args, bid: 500 })).isError).toBe(
      false,
    );
    expect(apiCalls(f.calls)).toHaveLength(2);
  });

  it('names the bid cap and its variable in the descriptions of both bid tools', async () => {
    const { tools } = await (await connect(writeConfig({ maxBid: 3.25 }))).listTools();
    for (const name of ['reddit_ads_create_ad_group', 'reddit_ads_update_ad_group']) {
      const description = tools.find((t) => t.name === name)?.description ?? '';
      expect(description, name).toContain('3.25');
      expect(description, name).toContain('REDDIT_ADS_MAX_BID');
    }
  });

  it('refuses a lifetime budget above the lifetime cap before any API call', async () => {
    const f = stubFetch();
    const res = await call(
      await connect(writeConfig({ maxLifetimeBudget: 300 })),
      'reddit_ads_create_ad_group',
      {
        ...AD_GROUP_ARGS,
        budget_type: 'lifetime',
        budget: 301,
        start_time: '2027-01-15T00:00:00Z',
        end_time: '2027-02-15T00:00:00Z',
      },
    );
    expect(res.isError).toBe(true);
    expect(res.text).toContain('REDDIT_ADS_MAX_LIFETIME_BUDGET');
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('allows a lifetime budget above the daily cap but within the lifetime cap', async () => {
    stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      budget_type: 'lifetime',
      budget: 5000,
      start_time: '2027-01-15T00:00:00Z',
      end_time: '2027-02-15T00:00:00Z',
      dry_run: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json.request.body.data).toMatchObject({
      goal_type: 'LIFETIME_SPEND',
      goal_value: 5_000_000_000,
    });
  });

  it.each([
    ['an unknown budget_type', { budget_type: 'weekly' }],
    ['an unknown bid_strategy', { bid_strategy: 'AUTO' }],
    ['an unknown bid_type', { bid_type: 'CPA' }],
    ['an unknown optimization_goal', { optimization_goal: 'SALES' }],
    ['status ARCHIVED', { status: 'ARCHIVED' }],
    ['a zero budget', { budget: 0 }],
    ['a negative budget', { budget: -37.5 }],
    ['a budget with 3 decimals', { budget: 37.555 }],
    ['a bid with BIDLESS', { bid: 0.5 }],
    ['MANUAL_BIDDING without a bid', { bid_strategy: 'MANUAL_BIDDING' }],
    ['TARGET_CPX without a bid', { bid_strategy: 'TARGET_CPX' }],
    ['a negative bid', { bid_strategy: 'MANUAL_BIDDING', bid: -1 }],
    ['a lifetime budget without an end', { budget_type: 'lifetime' }],
    ['an end without a start', { end_time: '2027-02-15T00:00:00Z' }],
    ['a start without a time zone', { start_time: '2027-01-15T00:00:00' }],
    [
      'an end before the start',
      { start_time: '2027-02-15T00:00:00Z', end_time: '2027-01-15T00:00:00Z' },
    ],
    ['an unknown targeting key', { targeting: { geolocations: ['US'], age: ['18-24'] } }],
    ['an unknown placement', { targeting: { locations: ['SIDEBAR'] } }],
    ['an unknown device type', { targeting: { devices: [{ type: 'TABLET' }] } }],
    ['an unknown language', { targeting: { languages: ['XX'] } }],
    ['an unknown gender', { targeting: { gender: 'OTHER' } }],
  ])('rejects %s without calling the API', async (_what, over) => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      ...over,
    });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it.each(['campaign_id', 'name', 'budget_type', 'budget', 'bid_strategy', 'bid_type'])(
    'requires %s',
    async (field) => {
      const f = stubFetch();
      const args: Record<string, unknown> = { ...AD_GROUP_ARGS };
      delete args[field];
      const res = await call(await connect(), 'reddit_ads_create_ad_group', args);
      expect(res.isError).toBe(true);
      expect(apiCalls(f.calls)).toHaveLength(0);
    },
  );
});

describe('reddit_ads_update_ad_group', () => {
  it.each([
    [{ name: 'Renamed' }, { name: 'Renamed' }],
    [{ status: 'PAUSED' }, { configured_status: 'PAUSED' }],
    [{ bid: 0.75 }, { bid_value: 750_000 }],
    [{ end_time: null }, { end_time: null }],
    [
      { targeting: { geolocations: ['FR'], communities: ['sales'] } },
      { targeting: { geolocations: ['FR'], communities: ['sales'] } },
    ],
  ])('PATCHes only what was given: %j', async (args, data) => {
    const f = stubFetch(() => ({
      json: { data: { id: 'ag1', goal_type: 'DAILY_SPEND', goal_value: 20_000_000 } },
    }));
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      ...args,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('PATCH');
    expect(sent[0]!.url).toBe(`${BASE}/ad_groups/ag1`);
    expect(bodyOf(sent[0]!)).toEqual({ data });
    expect(res.json).toMatchObject({
      dry_run: false,
      sent: true,
      ad_group: { id: 'ag1', goal_value: 20_000_000, goal_value_amount: 20 },
    });
  });

  it('returns the exact request for a dry run and calls nothing', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      name: 'Renamed',
      bid: 1.5,
      dry_run: true,
    });
    expect(res.json).toEqual({
      dry_run: true,
      sent: false,
      request: {
        method: 'PATCH',
        url: `${BASE}/ad_groups/ag1`,
        body: { data: { name: 'Renamed', bid_value: 1_500_000 } },
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it('accepts a new bid exactly at the bid cap', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'ag1', bid_value: 50_000_000 } } }));
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      bid: 50,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0]!)).toEqual({ data: { bid_value: 50_000_000 } });
  });

  it('refuses a new bid above the bid cap before any API call, also in a dry run', async () => {
    const f = stubFetch();
    const client = await connect();
    for (const dry_run of [false, true]) {
      // With a schedule change too, the refusal still comes before the guard read.
      for (const extra of [{}, { end_time: '2027-02-15T00:00:00Z' }]) {
        const res = await call(client, 'reddit_ads_update_ad_group', {
          ad_group_id: 'ag1',
          bid: 50.01,
          ...extra,
          dry_run,
        });
        expect(res.isError).toBe(true);
        expect(res.text).toContain(
          'BudgetLimitError: Refused: bid of 50.01 exceeds the bid cap of 50 set by REDDIT_ADS_MAX_BID. Nothing was sent to Reddit.',
        );
      }
    }
    expect(f.calls).toHaveLength(0);
  });

  it('applies a configured bid cap to a bid change', async () => {
    const f = stubFetch(() => ({ json: { data: { id: 'ag1' } } }));
    const low = await connect(writeConfig({ maxBid: 0.8 }));
    const over = await call(low, 'reddit_ads_update_ad_group', { ad_group_id: 'ag1', bid: 0.81 });
    expect(over.isError).toBe(true);
    expect(over.text).toContain('bid cap of 0.8 set by REDDIT_ADS_MAX_BID');
    expect(apiCalls(f.calls)).toHaveLength(0);
    const high = await connect(writeConfig({ maxBid: 500 }));
    const ok = await call(high, 'reddit_ads_update_ad_group', { ad_group_id: 'ag1', bid: 500 });
    expect(ok.isError).toBe(false);
    expect(apiCalls(f.calls)).toHaveLength(1);
  });

  it('has no way to change the budget', async () => {
    const f = stubFetch();
    const client = await connect();
    const { tools } = await client.listTools();
    const props = Object.keys(
      tools.find((t) => t.name === 'reddit_ads_update_ad_group')!.inputSchema.properties ?? {},
    );
    expect(props).not.toContain('budget');
    expect(props).not.toContain('goal_value');
    // A budget smuggled in next to a real change must not reach Reddit.
    await call(client, 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      name: 'Renamed',
      budget: 999_999,
      goal_value: 999_999_000_000,
      dry_run: false,
    });
    for (const c of apiCalls(f.calls)) {
      expect(bodyOf(c)).toEqual({ data: { name: 'Renamed' } });
    }
  });

  it.each([
    ['nothing to change', {}],
    ['status ARCHIVED', { status: 'ARCHIVED' }],
    ['a zero bid', { bid: 0 }],
    ['a bid with 3 decimals', { bid: 0.125 }],
    ['a start without a time zone', { start_time: '2027-01-15' }],
    [
      'an end before the start',
      { start_time: '2027-02-15T00:00:00Z', end_time: '2027-01-15T00:00:00Z' },
    ],
    ['an unknown targeting key', { targeting: { subreddits: ['sales'] } }],
  ])('rejects %s without calling the API', async (_what, over) => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      ...over,
    });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_update_ad_group schedule guard', () => {
  // A lifetime budget of 6000 from 2027-01-01 to 2027-01-31: 200 a day, well under the cap of 1000.
  const adGroup = (over: Record<string, unknown> = {}) => ({
    id: 'ag1',
    goal_type: 'LIFETIME_SPEND',
    goal_value: 6_000_000_000,
    start_time: '2027-01-01T00:00:00Z',
    end_time: '2027-01-31T00:00:00Z',
    ...over,
  });
  const route =
    (existing: Record<string, unknown>) =>
    (c: Call): Reply => ({
      json: {
        data:
          c.method === 'GET' ? existing : { ...existing, ...(bodyOf(c) as { data: object }).data },
      },
    });
  const methods = (f: { calls: Call[] }) => apiCalls(f.calls).map((c) => c.method);

  it.each([
    [{ start_time: '2027-01-15T00:00:00Z' }],
    [{ end_time: '2027-03-01T00:00:00Z' }],
    [{ start_time: '2027-01-10T00:00:00Z', end_time: '2027-01-20T00:00:00Z' }],
  ])('reads the ad group, then PATCHes a schedule that keeps the pace: %j', async (args) => {
    const f = stubFetch(route(adGroup()));
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      ...args,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/ad_groups/ag1`,
      `PATCH ${BASE}/ad_groups/ag1`,
    ]);
    expect(bodyOf(sent[1]!)).toEqual({ data: args });
  });

  it.each([
    ['an earlier end', { end_time: '2027-01-03T00:00:00Z' }],
    ['a later start', { start_time: '2027-01-30T00:00:00Z' }],
    [
      'a new one-hour flight',
      { start_time: '2027-02-01T00:00:00Z', end_time: '2027-02-01T01:00:00Z' },
    ],
  ])('refuses %s that squeezes a lifetime budget above the daily cap', async (_what, args) => {
    const f = stubFetch(route(adGroup()));
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      name: 'Renamed too',
      ...args,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('BudgetLimitError');
    expect(res.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    expect(res.text).toContain('Nothing was changed');
    expect(methods(f)).toEqual(['GET']);
  });

  it('allows a flight in which the budget averages exactly the daily cap', async () => {
    const f = stubFetch(route(adGroup()));
    // 6000 over 6 days is 1000 a day.
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      end_time: '2027-01-07T00:00:00Z',
    });
    expect(res.isError).toBe(false);
    expect(methods(f)).toEqual(['GET', 'PATCH']);
  });

  it.each([
    ['a daily budget', adGroup({ goal_type: 'DAILY_SPEND' })],
    ['no budget of its own', adGroup({ goal_type: null, goal_value: null })],
    ['no stored start', adGroup({ start_time: null })],
  ])('does not apply the pace check to an ad group with %s', async (_what, existing) => {
    const f = stubFetch(route(existing));
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      end_time: '2027-01-02T00:00:00Z',
    });
    expect(res.isError).toBe(false);
    expect(methods(f)).toEqual(['GET', 'PATCH']);
  });

  it('does not read the ad group when the schedule is untouched or the end is cleared', async () => {
    const f = stubFetch(route(adGroup()));
    const client = await connect();
    for (const args of [{ bid: 0.5 }, { end_time: null }, { status: 'PAUSED' }]) {
      expect(
        (await call(client, 'reddit_ads_update_ad_group', { ad_group_id: 'ag1', ...args })).isError,
      ).toBe(false);
    }
    expect(methods(f)).toEqual(['PATCH', 'PATCH', 'PATCH']);
  });

  it('says in a dry run that the pace check needs a real call, and reads nothing', async () => {
    const f = stubFetch(route(adGroup()));
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      end_time: '2027-01-03T00:00:00Z',
      dry_run: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json.sent).toBe(false);
    expect(JSON.stringify(res.json.notes)).toMatch(/lifetime budget.*daily cap \(1000\)/);
    expect(f.calls).toHaveLength(0);
  });

  it('explains a missing edit scope when the guard read is refused', async () => {
    stubFetch(() => ({ status: 403, json: { error: 'forbidden' } }), TOKEN_OK);
    const res = await call(await connect(), 'reddit_ads_update_ad_group', {
      ad_group_id: 'ag1',
      end_time: '2027-01-03T00:00:00Z',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('adsedit');
  });
});

describe('unknown arguments', () => {
  // One valid call per write tool; each must work as a dry run and fail with a stray key.
  const VALID: [string, Record<string, unknown>][] = [
    ['reddit_ads_create_campaign', { name: 'Launch', objective: 'CLICKS', status: 'ACTIVE' }],
    ['reddit_ads_update_campaign', { campaign_id: 'c1', status: 'ACTIVE' }],
    ['reddit_ads_create_ad_group', { ...AD_GROUP_ARGS, status: 'ACTIVE' }],
    ['reddit_ads_update_ad_group', { ad_group_id: 'ag1', status: 'ACTIVE' }],
    ['reddit_ads_update_ad_group_budget', { ad_group_id: 'ag1', budget: 5 }],
    ['reddit_ads_set_status', { entity: 'campaign', id: 'c1', status: 'DELETED' }],
  ];

  it.each(VALID)('%s accepts its own arguments as a dry run', async (name, args) => {
    const f = stubFetch();
    const res = await call(await connect(), name, { ...args, dry_run: true });
    expect(res.isError).toBe(false);
    expect(res.json.sent).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  describe.each(VALID)('%s', (name, args) => {
    it.each(['dryRun', 'dryrun', 'DRY_RUN', 'dry-run'])(
      'refuses a misspelled dry_run (%s) instead of sending',
      async (key) => {
        const f = stubFetch();
        const res = await call(await connect(), name, { ...args, [key]: true });
        expect(res.isError).toBe(true);
        expect(res.text).toContain(key);
        expect(f.calls).toHaveLength(0);
      },
    );
  });

  it.each([
    [
      'reddit_ads_create_campaign',
      { name: 'Launch', objective: 'CLICKS', status: 'ACTIVE' },
      'spendCap',
      50,
    ],
    ['reddit_ads_update_campaign', { campaign_id: 'c1', status: 'ACTIVE' }, 'spendCap', 50],
    ['reddit_ads_create_ad_group', AD_GROUP_ARGS, 'startTime', '2027-01-15T00:00:00Z'],
    ['reddit_ads_update_ad_group', { ad_group_id: 'ag1', status: 'ACTIVE' }, 'budget', 5],
    ['reddit_ads_update_ad_group_budget', { ad_group_id: 'ag1', budget: 5 }, 'budgetType', 'daily'],
    ['reddit_ads_set_status', { entity: 'ad', id: 'ad1', status: 'PAUSED' }, 'account_id', 'a2_x'],
  ])(
    '%s refuses the unknown argument %s (%j) instead of dropping it',
    async (name, args, key, value) => {
      const f = stubFetch();
      const res = await call(await connect(), name, { ...args, [key]: value });
      expect(res.isError).toBe(true);
      expect(res.text).toContain(key);
      expect(f.calls).toHaveLength(0);
    },
  );

  it('declares additionalProperties false on every write tool', async () => {
    const { tools } = await (await connect()).listTools();
    for (const tool of tools.filter((t) => WRITE_TOOLS.includes(t.name))) {
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });
});

describe('ids that would change the request path', () => {
  it.each([
    ['reddit_ads_set_status', { entity: 'ad', id: '..', status: 'PAUSED' }],
    ['reddit_ads_set_status', { entity: 'campaign', id: '.', status: 'PAUSED' }],
    ['reddit_ads_create_campaign', { account_id: '..', name: 'Launch', objective: 'CLICKS' }],
    ['reddit_ads_update_campaign', { campaign_id: ' .. ', name: 'Renamed' }],
    ['reddit_ads_create_ad_group', { ...AD_GROUP_ARGS, campaign_id: '..' }],
    ['reddit_ads_update_ad_group', { ad_group_id: '..', name: 'Renamed' }],
    ['reddit_ads_update_ad_group_budget', { ad_group_id: '..', budget: 5 }],
  ])('%s refuses %j, live and as a dry run', async (name, args) => {
    const f = stubFetch();
    const client = await connect();
    for (const dry_run of [false, true]) {
      const res = await call(client, name, { ...args, dry_run });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/not a valid id/);
    }
    expect(f.calls).toHaveLength(0);
  });

  it('shows in a dry run the URL the client would really request', async () => {
    stubFetch();
    const res = await call(await connect(), 'reddit_ads_set_status', {
      entity: 'ad',
      id: '../campaigns/9',
      status: 'PAUSED',
      dry_run: true,
    });
    expect(res.json.request.url).toBe(`${BASE}/ads/..%2Fcampaigns%2F9`);
  });
});

describe('lifetime budgets and the daily cap', () => {
  const lifetime = (over: Record<string, unknown>) => ({
    ...AD_GROUP_ARGS,
    budget_type: 'lifetime',
    start_time: '2027-01-15T00:00:00Z',
    ...over,
  });

  it('refuses the whole lifetime cap in a one-hour flight', async () => {
    const f = stubFetch();
    const res = await call(
      await connect(),
      'reddit_ads_create_ad_group',
      lifetime({ budget: 20000, end_time: '2027-01-15T01:00:00Z' }),
    );
    expect(res.isError).toBe(true);
    expect(res.text).toContain('BudgetLimitError');
    expect(res.text).toMatch(/1 day\(s\) averages 20000 per day/);
    expect(res.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    [20000, '2027-02-04T00:00:00Z', false],
    [20000, '2027-02-03T23:59:59Z', false],
    [20000, '2027-02-03T00:00:00Z', true],
    [1000, '2027-01-15T01:00:00Z', false],
    [1000.01, '2027-01-15T01:00:00Z', true],
  ])('budget %d until %s: refused %s', async (budget, end_time, refused) => {
    const f = stubFetch();
    const res = await call(
      await connect(),
      'reddit_ads_create_ad_group',
      lifetime({ budget, end_time, dry_run: true }),
    );
    expect(res.isError).toBe(refused);
    expect(f.calls).toHaveLength(0);
  });

  it('holds a new lifetime budget to the daily cap over the stored flight', async () => {
    const f = stubFetch((c) => ({
      json: {
        data: {
          id: 'ag1',
          goal_type: 'LIFETIME_SPEND',
          start_time: '2027-01-01T00:00:00Z',
          end_time: '2027-01-03T00:00:00Z',
          ...(c.method === 'GET' ? {} : (bodyOf(c) as { data: object }).data),
        },
      },
    }));
    const client = await connect();
    const ok = await call(client, 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 2000,
    });
    expect(ok.isError).toBe(false);
    const over = await call(client, 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 2000.01,
      budget_type: 'lifetime',
    });
    expect(over.isError).toBe(true);
    expect(over.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    expect(apiCalls(f.calls).map((c) => c.method)).toEqual(['GET', 'PATCH', 'GET']);
  });
});

describe('a daily cap set above the lifetime cap', () => {
  const cfg = () => writeConfig({ maxDailyBudget: 500, maxLifetimeBudget: 100 });
  const route = (c: Call): Reply => ({
    json: {
      data: {
        id: 'ag1',
        goal_type: 'DAILY_SPEND',
        ...(c.method === 'GET' ? {} : (bodyOf(c) as { data: object }).data),
      },
    },
  });

  it('lets a daily budget between the two caps through', async () => {
    const f = stubFetch(route);
    const res = await call(await connect(cfg()), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 300,
    });
    expect(res.isError).toBe(false);
    expect(apiCalls(f.calls).map((c) => c.method)).toEqual(['GET', 'PATCH']);
  });

  it('still refuses above the larger cap before any API call, naming it', async () => {
    const f = stubFetch(route);
    const client = await connect(cfg());
    const live = await call(client, 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 500.01,
    });
    expect(live.isError).toBe(true);
    expect(live.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    const dry = await call(client, 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 300,
      dry_run: true,
    });
    expect(JSON.stringify(dry.json.notes)).toMatch(/the daily one/);
    expect(f.calls).toHaveLength(0);
  });
});

describe('catalog sales and app install ad groups', () => {
  it('sends product_set_id, view_through_conversion_type and app_id when given', async () => {
    stubFetch();
    const res = await call(await connect(), 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      optimization_goal: 'PURCHASE',
      product_set_id: 'ebb0698a-fef2-4373-ae75-8ec44ba4d037',
      view_through_conversion_type: 'SEVEN_DAY_CLICKS_ONE_DAY_VIEW',
      app_id: 'com.reddit.frontpage',
      dry_run: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json.request.body.data).toMatchObject({
      optimization_goal: 'PURCHASE',
      product_set_id: 'ebb0698a-fef2-4373-ae75-8ec44ba4d037',
      view_through_conversion_type: 'SEVEN_DAY_CLICKS_ONE_DAY_VIEW',
      app_id: 'com.reddit.frontpage',
    });
  });

  it('leaves them out of the body when not given, and rejects an unknown attribution window', async () => {
    const f = stubFetch();
    const client = await connect();
    const plain = await call(client, 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      dry_run: true,
    });
    for (const key of ['product_set_id', 'view_through_conversion_type', 'app_id']) {
      expect(plain.json.request.body.data).not.toHaveProperty(key);
    }
    const bad = await call(client, 'reddit_ads_create_ad_group', {
      ...AD_GROUP_ARGS,
      view_through_conversion_type: 'ONE_DAY_VIEW',
    });
    expect(bad.isError).toBe(true);
    expect(f.calls).toHaveLength(0);
  });
});

describe('reddit_ads_update_ad_group_budget', () => {
  const adGroupRoute =
    (goalType: unknown) =>
    (c: Call): Reply =>
      c.method === 'GET'
        ? { json: { data: { id: 'ag1', goal_type: goalType, goal_value: 20_000_000 } } }
        : {
            json: {
              data: { id: 'ag1', goal_type: goalType, ...(bodyOf(c) as { data: object }).data },
            },
          };

  it('reads the ad group, then PATCHes goal_value only', async () => {
    const f = stubFetch(adGroupRoute('DAILY_SPEND'));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 37.5,
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/ad_groups/ag1`,
      `PATCH ${BASE}/ad_groups/ag1`,
    ]);
    expect(sent[0]!.body).toBeUndefined();
    expect(bodyOf(sent[1]!)).toEqual({ data: { goal_value: 37_500_000 } });
    expect(res.json).toMatchObject({
      dry_run: false,
      sent: true,
      budget_type: 'daily',
      request: {
        method: 'PATCH',
        url: `${BASE}/ad_groups/ag1`,
        body: { data: { goal_value: 37_500_000 } },
      },
      ad_group: { id: 'ag1', goal_value: 37_500_000, goal_value_amount: 37.5 },
    });
  });

  it('applies the daily cap to a daily-budget ad group even when budget_type is omitted', async () => {
    const f = stubFetch(adGroupRoute('DAILY_SPEND'));
    // 1500 is above the daily cap (1000) and below the lifetime cap (20000).
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 1500,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    expect(apiCalls(f.calls).filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('applies the lifetime cap to a lifetime-budget ad group', async () => {
    const f = stubFetch(adGroupRoute('LIFETIME_SPEND'));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 1500,
      budget_type: 'lifetime',
    });
    expect(res.isError).toBe(false);
    expect(res.json.budget_type).toBe('lifetime');
    expect(bodyOf(apiCalls(f.calls)[1]!)).toEqual({ data: { goal_value: 1_500_000_000 } });
  });

  it('refuses an amount above the lifetime cap before any API call', async () => {
    const f = stubFetch(adGroupRoute('LIFETIME_SPEND'));
    const client = await connect();
    for (const budget_type of [undefined, 'lifetime', 'daily']) {
      const res = await call(client, 'reddit_ads_update_ad_group_budget', {
        ad_group_id: 'ag1',
        budget: 20000.01,
        ...(budget_type ? { budget_type } : {}),
      });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/REDDIT_ADS_MAX_(DAILY|LIFETIME)_BUDGET/);
    }
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('refuses a claimed daily budget above the daily cap before any API call', async () => {
    const f = stubFetch(adGroupRoute('DAILY_SPEND'));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 1500,
      budget_type: 'daily',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('refuses when budget_type does not match the ad group, and changes nothing', async () => {
    const f = stubFetch(adGroupRoute('DAILY_SPEND'));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 800,
      budget_type: 'lifetime',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/has a daily budget/);
    expect(apiCalls(f.calls).filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('refuses an ad group that has no budget of its own', async () => {
    const f = stubFetch(adGroupRoute(null));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 50,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/Nothing was changed/);
    expect(apiCalls(f.calls).filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('returns the exact request for a dry run and calls nothing, not even the read', async () => {
    const f = stubFetch(adGroupRoute('DAILY_SPEND'));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 12.34,
      budget_type: 'daily',
      dry_run: true,
    });
    expect(res.isError).toBe(false);
    expect(res.json).toMatchObject({
      dry_run: true,
      sent: false,
      request: {
        method: 'PATCH',
        url: `${BASE}/ad_groups/ag1`,
        body: { data: { goal_value: 12_340_000 } },
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it('checks the claimed cap in a dry run', async () => {
    const f = stubFetch();
    const client = await connect();
    const daily = await call(client, 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 1500,
      budget_type: 'daily',
      dry_run: true,
    });
    expect(daily.isError).toBe(true);
    expect(daily.text).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
    const unknown = await call(client, 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      budget: 1500,
      dry_run: true,
    });
    expect(unknown.isError).toBe(false);
    // The dry run cannot know the type, and must say which cap was (not) checked.
    expect(JSON.stringify(unknown.json.notes)).toMatch(/only the larger cap \(the lifetime one\)/);
    expect(JSON.stringify(unknown.json.notes)).toContain('1000 daily');
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    ['a zero budget', { budget: 0 }],
    ['a negative budget', { budget: -1 }],
    ['a budget with 3 decimals', { budget: 1.005 }],
    ['a missing budget', { budget: undefined }],
    ['an unknown budget_type', { budget: 5, budget_type: 'weekly' }],
  ])('rejects %s without calling the API', async (_what, over) => {
    const f = stubFetch(adGroupRoute('DAILY_SPEND'));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'ag1',
      ...over,
    });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_set_status', () => {
  it.each([
    ['campaign', 'campaigns'],
    ['ad_group', 'ad_groups'],
    ['ad', 'ads'],
  ])('PATCHes a %s under /%s and returns it under its own key', async (entity, segment) => {
    for (const status of ['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED']) {
      const f = stubFetch(() => ({
        json: { data: { id: 'x1', configured_status: status, bid_value: 500_000 } },
      }));
      const res = await call(await connect(), 'reddit_ads_set_status', {
        entity,
        id: 'x1',
        status,
      });
      expect(res.isError).toBe(false);
      const sent = apiCalls(f.calls);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.method).toBe('PATCH');
      expect(sent[0]!.url).toBe(`${BASE}/${segment}/x1`);
      expect(bodyOf(sent[0]!)).toEqual({ data: { configured_status: status } });
      expect(res.json).toEqual({
        dry_run: false,
        sent: true,
        request: {
          method: 'PATCH',
          url: `${BASE}/${segment}/x1`,
          body: { data: { configured_status: status } },
        },
        [entity]: {
          id: 'x1',
          configured_status: status,
          bid_value: 500_000,
          bid_value_amount: 0.5,
        },
      });
      vi.unstubAllGlobals();
    }
  });

  it('returns the exact request for a dry run and calls nothing', async () => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_set_status', {
      entity: 'ad',
      id: 'ad7',
      status: 'ARCHIVED',
      dry_run: true,
    });
    expect(res.json).toEqual({
      dry_run: true,
      sent: false,
      request: {
        method: 'PATCH',
        url: `${BASE}/ads/ad7`,
        body: { data: { configured_status: 'ARCHIVED' } },
      },
    });
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    ['an unknown entity', { entity: 'account' }],
    ['a plural entity', { entity: 'campaigns' }],
    ['an unknown status', { status: 'REMOVED' }],
    ['a lower-case status', { status: 'paused' }],
    ['an empty id', { id: '' }],
    ['a missing status', { status: undefined }],
  ])('rejects %s without calling the API', async (_what, over) => {
    const f = stubFetch();
    const res = await call(await connect(), 'reddit_ads_set_status', {
      entity: 'campaign',
      id: 'c1',
      status: 'PAUSED',
      ...over,
    });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('API failures through a tool call', () => {
  it("surfaces a 4xx as an isError result with Reddit's message", async () => {
    const f = stubFetch(() => ({
      status: 400,
      json: {
        error: { code: 400, message: 'funding_instrument_id is not valid for this account' },
      },
    }));
    const res = await call(await connect(), 'reddit_ads_create_campaign', {
      name: 'Launch',
      objective: 'CLICKS',
      funding_instrument_id: 'fi_bad',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('HTTP 400');
    expect(res.text).toContain('funding_instrument_id is not valid for this account');
    expect(apiCalls(f.calls)).toHaveLength(1);
  });

  it.each([
    ['reddit_ads_update_campaign', { campaign_id: 'c404', name: 'Renamed' }, 404],
    ['reddit_ads_update_ad_group', { ad_group_id: 'ag1', bid: 0.01 }, 422],
    ['reddit_ads_set_status', { entity: 'ad', id: 'ad1', status: 'ACTIVE' }, 409],
    ['reddit_ads_create_ad_group', AD_GROUP_ARGS, 400],
  ])('surfaces a failed %s as an error, once', async (name, args, status) => {
    const f = stubFetch(() => ({
      status,
      json: { error: { message: `reddit says no ${status}` } },
    }));
    const res = await call(await connect(), name, args);
    expect(res.isError).toBe(true);
    expect(res.text).toContain(`reddit says no ${status}`);
    expect(res.text).toContain(`HTTP ${status}`);
    expect(apiCalls(f.calls)).toHaveLength(1);
  });

  it('surfaces a failed read of the ad group in the budget tool and sends no PATCH', async () => {
    const f = stubFetch(() => ({
      status: 404,
      json: { error: { message: 'ad group not found' } },
    }));
    const res = await call(await connect(), 'reddit_ads_update_ad_group_budget', {
      ad_group_id: 'missing',
      budget: 10,
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('ad group not found');
    expect(apiCalls(f.calls).map((c) => c.method)).toEqual(['GET']);
  });

  it('tells a user whose login lacks adsedit to log in again with writes enabled', async () => {
    stubFetch(
      () => ({ status: 403, json: { error: { message: 'insufficient scope' } } }),
      TOKEN_OK,
    );
    const res = await call(await connect(), 'reddit_ads_set_status', {
      entity: 'campaign',
      id: 'c1',
      status: 'PAUSED',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('insufficient scope');
    expect(res.text).toContain('adsedit');
    expect(res.text).toContain('REDDIT_ADS_ENABLE_WRITES');
    expect(res.text).toMatch(/login/);
  });

  it('does not blame the scope when the login has adsedit', async () => {
    stubFetch(() => ({ status: 403, json: { error: { message: 'not your campaign' } } }));
    const res = await call(await connect(), 'reddit_ads_set_status', {
      entity: 'campaign',
      id: 'c1',
      status: 'PAUSED',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('not your campaign');
    expect(res.text).not.toMatch(/login/);
  });

  it.each([
    ['reddit_ads_create_campaign', { name: 'Launch', objective: 'CLICKS' }],
    ['reddit_ads_create_ad_group', AD_GROUP_ARGS],
  ])('does not retry %s after HTTP 500', async (name, args) => {
    const f = stubFetch(() => ({ status: 500, json: { error: { message: 'internal error' } } }));
    const res = await call(await connect(), name, args);
    expect(res.isError).toBe(true);
    expect(res.text).toContain('HTTP 500');
    expect(apiCalls(f.calls)).toHaveLength(1);
  });

  it.each([
    ['reddit_ads_create_campaign', { name: 'Launch', objective: 'CLICKS' }, 'campaign'],
    ['reddit_ads_create_ad_group', AD_GROUP_ARGS, 'ad_group'],
  ])('retries %s after HTTP 429 and then succeeds', async (name, args, key) => {
    let n = 0;
    const f = stubFetch(() =>
      ++n === 1
        ? {
            status: 429,
            headers: { 'retry-after': '0' },
            json: { error: { message: 'slow down' } },
          }
        : { status: 201, json: { data: { id: 'new1' } } },
    );
    const res = await call(await connect(), name, args);
    expect(res.isError).toBe(false);
    expect(res.json[key]).toEqual({ id: 'new1' });
    const sent = apiCalls(f.calls);
    expect(sent.map((c) => c.method)).toEqual(['POST', 'POST']);
    expect(sent[0]!.body).toBe(sent[1]!.body);
  });

  it('retries a PATCH after HTTP 503', async () => {
    let n = 0;
    const f = stubFetch(() =>
      ++n === 1
        ? { status: 503, headers: { 'retry-after': '0' } }
        : { json: { data: { id: 'c1', configured_status: 'PAUSED' } } },
    );
    const res = await call(await connect(), 'reddit_ads_set_status', {
      entity: 'campaign',
      id: 'c1',
      status: 'PAUSED',
    });
    expect(res.isError).toBe(false);
    expect(apiCalls(f.calls).map((c) => c.method)).toEqual(['PATCH', 'PATCH']);
  });
});
