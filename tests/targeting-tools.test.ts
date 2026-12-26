import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenManager } from '../src/auth/tokens.js';
import type { ResolvedConfig } from '../src/config.js';
import { communityNames, rowMatches } from '../src/reddit/api.js';
import { buildServer } from '../src/server.js';
import {
  apiCalls,
  bodyOf,
  type Call,
  fakeFetch,
  isTokenCall,
  TOKEN_OK,
  testConfig,
} from './helpers.js';

// The targeting lookup tools: read-only, registered with or without
// REDDIT_ADS_ENABLE_WRITES, and answering from Reddit's targeting taxonomy.

const BASE = 'https://ads-api.reddit.com/api/v3';
const LOOKUP_TOOLS = [
  'reddit_ads_get_communities',
  'reddit_ads_list_custom_audiences',
  'reddit_ads_list_interests',
  'reddit_ads_search_communities',
  'reddit_ads_search_locations',
  'reddit_ads_suggest_communities',
  'reddit_ads_suggest_keywords',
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
}

const path = (c: Call) => new URL(c.url).pathname.replace('/api/v3', '');
const query = (c: Call) => Object.fromEntries(new URL(c.url).searchParams);

afterEach(() => vi.unstubAllGlobals());

const cats = {
  id: 't5_2qhta',
  name: 'cats',
  categories: ['Animals & Pets'],
  description: 'Furry friends.',
  icon_url: null,
  subscriber_count: 4_563_991,
};
const aww = { id: 't5_2qh1o', name: 'aww', categories: ['Animals & Pets'], subscriber_count: 9 };

describe('targeting lookup tools', () => {
  it.each([false, true])('are registered and read-only (writes enabled: %s)', async (writes) => {
    const client = await connect(testConfig({ writesEnabled: writes }));
    const { tools } = await client.listTools();
    for (const name of LOOKUP_TOOLS) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.annotations?.readOnlyHint, name).toBe(true);
      expect(tool!.annotations?.destructiveHint, name).not.toBe(true);
      expect(tool!.description, name).toMatch(/targeting\.[a-z_]+/);
    }
  });

  it('are pointed to from the targeting schema of the ad group tools', async () => {
    const client = await connect(testConfig({ writesEnabled: true }));
    const { tools } = await client.listTools();
    const schema = JSON.stringify(
      tools.find((t) => t.name === 'reddit_ads_create_ad_group')!.inputSchema,
    );
    for (const name of [
      'reddit_ads_search_communities',
      'reddit_ads_list_interests',
      'reddit_ads_search_locations',
      'reddit_ads_suggest_keywords',
      'reddit_ads_list_custom_audiences',
    ]) {
      expect(schema, name).toContain(name);
    }
  });
});

describe('reddit_ads_search_communities', () => {
  it('searches by query and returns the communities as Reddit sent them', async () => {
    const f = stubFetch(() => ({ json: { data: [cats, aww], pagination: { next_url: null } } }));
    const res = await call(await connect(), 'reddit_ads_search_communities', { query: ' cats ' });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('GET');
    expect(path(sent[0]!)).toBe('/targeting/communities/search');
    expect(query(sent[0]!)).toEqual({ query: 'cats', 'page.size': '50' });
    expect(res.json).toEqual({ count: 2, truncated: false, communities: [cats, aww] });
  });

  it('stops at the limit and says more exist', async () => {
    const f = stubFetch(() => ({
      json: { data: [cats, aww], pagination: { next_url: `${BASE}/targeting/x?page.token=2` } },
    }));
    const res = await call(await connect(), 'reddit_ads_search_communities', {
      query: 'pets',
      limit: 2,
    });
    expect(query(apiCalls(f.calls)[0]!)).toEqual({ query: 'pets', 'page.size': '2' });
    expect(apiCalls(f.calls)).toHaveLength(1);
    expect(res.json).toMatchObject({ count: 2, truncated: true });
  });

  it('follows next_url until the limit is reached', async () => {
    const next = `${BASE}/targeting/communities/search?page.token=t2`;
    const f = stubFetch((c) =>
      c.url === next
        ? { json: { data: [aww], pagination: {} } }
        : { json: { data: [cats], pagination: { next_url: next } } },
    );
    const res = await call(await connect(), 'reddit_ads_search_communities', { query: 'pets' });
    expect(apiCalls(f.calls).map((c) => c.url)).toEqual([
      `${BASE}/targeting/communities/search?query=pets&page.size=50`,
      next,
    ]);
    expect(res.json).toMatchObject({ count: 2, truncated: false });
  });

  it('caps page.size at 1000', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    await call(await connect(), 'reddit_ads_search_communities', { query: 'a', limit: 5000 });
    expect(query(apiCalls(f.calls)[0]!)['page.size']).toBe('1000');
  });

  it('requires a query and a valid limit', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const client = await connect();
    expect((await call(client, 'reddit_ads_search_communities', {})).isError).toBe(true);
    expect((await call(client, 'reddit_ads_search_communities', { query: '  ' })).isError).toBe(
      true,
    );
    expect(
      (await call(client, 'reddit_ads_search_communities', { query: 'a', limit: 0 })).isError,
    ).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it("surfaces Reddit's error", async () => {
    stubFetch(() => ({ status: 403, json: { error: { message: 'missing scope adsread' } } }));
    const res = await call(await connect(), 'reddit_ads_search_communities', { query: 'cats' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('HTTP 403');
    expect(res.text).toContain('missing scope adsread');
  });
});

describe('reddit_ads_get_communities', () => {
  it('looks names up in one request and reports the ones Reddit did not return', async () => {
    const f = stubFetch(() => ({ json: { data: [cats, aww], pagination: {} } }));
    const res = await call(await connect(), 'reddit_ads_get_communities', {
      names: ['r/Cats', ' aww ', '/r/nosuchsub', 'CATS'],
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(path(sent[0]!)).toBe('/targeting/communities');
    expect(query(sent[0]!)).toEqual({ names: 'Cats,aww,nosuchsub', 'page.size': '1000' });
    expect(res.json).toEqual({ count: 2, communities: [cats, aww], not_found: ['nosuchsub'] });
  });

  it('rejects names that cannot be a subreddit name before calling Reddit', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const client = await connect();
    for (const names of [['a,b'], ['two words'], ['r/'], ['a/b'], [], undefined]) {
      const res = await call(client, 'reddit_ads_get_communities', { names });
      expect(res.isError, JSON.stringify(names)).toBe(true);
    }
    const bad = await call(client, 'reddit_ads_get_communities', { names: ['a,b'] });
    expect(bad.text).toContain('Not a community name: "a,b"');
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('accepts at most 100 names', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const names = Array.from({ length: 101 }, (_, i) => `sub${i}`);
    const client = await connect();
    expect((await call(client, 'reddit_ads_get_communities', { names })).isError).toBe(true);
    const ok = await call(client, 'reddit_ads_get_communities', { names: names.slice(0, 100) });
    expect(ok.json.not_found).toHaveLength(100);
    expect(apiCalls(f.calls)).toHaveLength(1);
  });
});

describe('reddit_ads_suggest_communities', () => {
  it('sends keywords as comma-separated names and the website', async () => {
    const f = stubFetch(() => ({ json: { data: [cats], pagination: {} } }));
    const res = await call(await connect(), 'reddit_ads_suggest_communities', {
      keywords: ['crm', ' sales automation '],
      website_url: 'https://example.com/pricing',
      limit: 10,
    });
    const [sent] = apiCalls(f.calls);
    expect(path(sent!)).toBe('/targeting/communities/suggestions');
    expect(query(sent!)).toEqual({
      names: 'crm,sales automation',
      website_url: 'https://example.com/pricing',
      'page.size': '10',
    });
    expect(res.json).toEqual({ count: 1, truncated: false, communities: [cats] });
  });

  it('works with only keywords or only a website', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const client = await connect();
    await call(client, 'reddit_ads_suggest_communities', { keywords: ['crm'] });
    await call(client, 'reddit_ads_suggest_communities', { website_url: 'https://example.com' });
    const sent = apiCalls(f.calls);
    expect(query(sent[0]!)).toEqual({ names: 'crm', 'page.size': '50' });
    expect(query(sent[1]!)).toEqual({ website_url: 'https://example.com', 'page.size': '50' });
  });

  it('needs a seed, a real URL and comma-free keywords', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const client = await connect();
    const none = await call(client, 'reddit_ads_suggest_communities', {});
    expect(none.isError).toBe(true);
    expect(none.text).toContain('Give keywords, website_url or both');
    const comma = await call(client, 'reddit_ads_suggest_communities', { keywords: ['a,b'] });
    expect(comma.text).toContain('must not contain a comma');
    const url = await call(client, 'reddit_ads_suggest_communities', { website_url: 'example' });
    expect(url.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_list_interests', () => {
  const interests = [
    { id: 'animals_v2', name: 'Animals', category: 'Animals & Pets' },
    { id: 'pc_games', name: 'PC Games', category: 'Gaming' },
    { id: 'console_games', name: 'Console Games', category: 'Gaming' },
    { id: 'saas', name: 'Software', category: 'Technology' },
  ];

  it('lists every interest without query parameters', async () => {
    const f = stubFetch(() => ({ json: { data: interests } }));
    const res = await call(await connect(), 'reddit_ads_list_interests', {});
    const sent = apiCalls(f.calls);
    expect(sent.map((c) => [c.method, c.url])).toEqual([['GET', `${BASE}/targeting/interests`]]);
    expect(res.json).toEqual({ count: 4, truncated: false, interests });
  });

  it('filters on id, name and category, case-insensitively', async () => {
    stubFetch(() => ({ json: { data: interests } }));
    const client = await connect();
    const ids = async (q: string) =>
      (await call(client, 'reddit_ads_list_interests', { query: q })).json.interests.map(
        (i: { id: string }) => i.id,
      );
    expect(await ids('GAMING')).toEqual(['pc_games', 'console_games']);
    expect(await ids('software')).toEqual(['saas']);
    expect(await ids('_v2')).toEqual(['animals_v2']);
    expect(await ids('nothing like this')).toEqual([]);
  });

  it('applies the limit after the filter', async () => {
    stubFetch(() => ({ json: { data: interests } }));
    const res = await call(await connect(), 'reddit_ads_list_interests', {
      query: 'games',
      limit: 1,
    });
    expect(res.json).toEqual({ count: 1, truncated: true, interests: [interests[1]] });
  });

  it('follows pagination should Reddit ever paginate the list', async () => {
    const next = `${BASE}/targeting/interests?page.token=2`;
    const f = stubFetch((c) =>
      c.url === next
        ? { json: { data: interests.slice(2) } }
        : { json: { data: interests.slice(0, 2), pagination: { next_url: next } } },
    );
    const res = await call(await connect(), 'reddit_ads_list_interests', {});
    expect(apiCalls(f.calls)).toHaveLength(2);
    expect(res.json.count).toBe(4);
  });
});

describe('reddit_ads_search_locations', () => {
  const geos = [
    { id: 'CA', name: 'Canada', country: 'CA' },
    { id: 'CA-ON', name: 'Ontario', country: 'CA', region: 'ON' },
    {
      id: 'CA:6167865',
      name: 'Toronto, Ontario, Canada',
      country: 'CA',
      region: 'ON',
      city: 'Toronto',
    },
  ];

  it('sends no filter when none is given', async () => {
    const f = stubFetch(() => ({ json: { data: geos } }));
    const res = await call(await connect(), 'reddit_ads_search_locations', {});
    expect(apiCalls(f.calls).map((c) => c.url)).toEqual([`${BASE}/targeting/geolocations`]);
    expect(res.json).toEqual({ count: 3, truncated: false, geolocations: geos });
  });

  it("maps country, city and postal_code to Reddit's filters", async () => {
    const f = stubFetch(() => ({ json: { data: geos } }));
    await call(await connect(), 'reddit_ads_search_locations', {
      country: 'ca',
      city: 'Toronto',
      postal_code: 'M5V',
    });
    expect(query(apiCalls(f.calls)[0]!)).toEqual({
      country: 'CA',
      cities_search: 'Toronto',
      postal_code: 'M5V',
    });
  });

  it('filters by query on id and name and then applies the limit', async () => {
    stubFetch(() => ({ json: { data: geos } }));
    const client = await connect();
    const byName = await call(client, 'reddit_ads_search_locations', { query: 'ontario' });
    expect(byName.json.geolocations.map((g: { id: string }) => g.id)).toEqual([
      'CA-ON',
      'CA:6167865',
    ]);
    const byId = await call(client, 'reddit_ads_search_locations', { query: '6167865' });
    expect(byId.json).toMatchObject({ count: 1, truncated: false });
    const cutOff = await call(client, 'reddit_ads_search_locations', { country: 'CA', limit: 2 });
    expect(cutOff.json).toMatchObject({ count: 2, truncated: true });
    expect(cutOff.json.geolocations).toEqual(geos.slice(0, 2));
  });

  it('rejects a country that is not a two-letter code', async () => {
    const f = stubFetch(() => ({ json: { data: [] } }));
    const res = await call(await connect(), 'reddit_ads_search_locations', { country: 'Canada' });
    expect(res.isError).toBe(true);
    expect(apiCalls(f.calls)).toHaveLength(0);
  });

  it('returns an empty list when Reddit sends no data', async () => {
    stubFetch(() => ({ json: {} }));
    const res = await call(await connect(), 'reddit_ads_search_locations', { city: 'Nowhere' });
    expect(res.json).toEqual({ count: 0, truncated: false, geolocations: [] });
  });
});

describe('reddit_ads_suggest_keywords', () => {
  const suggestions = [
    { keyword: 'computer', monthly_views: 123_435_387 },
    { keyword: 'gaming', monthly_views: 99 },
    { keyword: 'laptop', monthly_views: 5 },
  ];

  it('POSTs the seeds and returns the suggestions', async () => {
    const f = stubFetch(() => ({ json: { data: { keyword_suggestions: suggestions } } }));
    const res = await call(await connect(), 'reddit_ads_suggest_keywords', {
      seed_keywords: ['gaming', ' technology '],
    });
    expect(res.isError).toBe(false);
    const sent = apiCalls(f.calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.url).toBe(`${BASE}/targeting/keyword_suggestions`);
    expect(bodyOf(sent[0]!)).toEqual({ data: { seed_keywords: ['gaming', 'technology'] } });
    expect(res.json).toEqual({ count: 3, truncated: false, keyword_suggestions: suggestions });
  });

  it('cuts the result at the limit', async () => {
    stubFetch(() => ({ json: { data: { keyword_suggestions: suggestions } } }));
    const res = await call(await connect(), 'reddit_ads_suggest_keywords', {
      seed_keywords: ['gaming'],
      limit: 2,
    });
    expect(res.json).toEqual({
      count: 2,
      truncated: true,
      keyword_suggestions: suggestions.slice(0, 2),
    });
  });

  it.each([{}, { data: {} }, { data: { keyword_suggestions: null } }])(
    'returns nothing for the reply %j',
    async (json) => {
      stubFetch(() => ({ json }));
      const res = await call(await connect(), 'reddit_ads_suggest_keywords', {
        seed_keywords: ['gaming'],
      });
      expect(res.json).toEqual({ count: 0, truncated: false, keyword_suggestions: [] });
    },
  );

  it('validates the seeds', async () => {
    const f = stubFetch(() => ({ json: { data: { keyword_suggestions: [] } } }));
    const client = await connect();
    for (const seed_keywords of [undefined, [], [''], ['x'.repeat(101)]]) {
      const res = await call(client, 'reddit_ads_suggest_keywords', { seed_keywords });
      expect(res.isError, JSON.stringify(seed_keywords)).toBe(true);
    }
    expect(apiCalls(f.calls)).toHaveLength(0);
  });
});

describe('reddit_ads_list_custom_audiences', () => {
  const audiences = [
    { id: 'ca_1', name: 'Customers', type: 'CUSTOMER_LIST', status: 'VALID' },
    { id: 'ca_2', name: 'Site visitors', type: 'PIXEL', status: 'VALID' },
  ];

  it('lists the audiences of the default account', async () => {
    const f = stubFetch(() => ({ json: { data: audiences, pagination: {} } }));
    const res = await call(await connect(), 'reddit_ads_list_custom_audiences', {});
    const [sent] = apiCalls(f.calls);
    expect(sent!.method).toBe('GET');
    expect(sent!.url).toBe(`${BASE}/ad_accounts/a2_acct/custom_audiences?page.size=500`);
    expect(res.json).toEqual({ count: 2, truncated: false, custom_audiences: audiences });
  });

  it('passes the name filter and escapes the account id', async () => {
    const f = stubFetch(() => ({ json: { data: [audiences[0]] } }));
    await call(await connect(), 'reddit_ads_list_custom_audiences', {
      account_id: 'a2/odd',
      name: 'Customers',
      limit: 5,
    });
    const [sent] = apiCalls(f.calls);
    expect(path(sent!)).toBe('/ad_accounts/a2%2Fodd/custom_audiences');
    expect(query(sent!)).toEqual({ name: 'Customers', 'page.size': '5' });
  });
});

describe('communityNames', () => {
  it('trims, strips the r/ prefix and drops duplicates', () => {
    expect(communityNames([' cats ', 'r/aww', '/R/Dogs', 'CATS', 'u_someone'])).toEqual([
      'cats',
      'aww',
      'Dogs',
      'u_someone',
    ]);
  });

  it.each(['', '  ', 'r/', 'a b', 'a,b', 'r/a/b'])('rejects %j', (name) => {
    expect(() => communityNames([name])).toThrow(/Not a community name/);
  });
});

describe('rowMatches', () => {
  const row = { id: 'pc_games', name: 'PC Games', tags: ['Gaming', 7], n: 42, flag: true };

  it('matches everything without a query', () => {
    expect(rowMatches(row, undefined, ['name'])).toBe(true);
    expect(rowMatches(row, '   ', ['name'])).toBe(true);
  });

  it('matches strings, numbers and arrays of them, case-insensitively', () => {
    expect(rowMatches(row, 'games', ['name'])).toBe(true);
    expect(rowMatches(row, 'GAMING', ['tags'])).toBe(true);
    expect(rowMatches(row, '42', ['n'])).toBe(true);
    expect(rowMatches(row, '7', ['tags'])).toBe(true);
  });

  it('ignores other fields, other types and missing keys', () => {
    expect(rowMatches(row, 'games', ['tags'])).toBe(false);
    expect(rowMatches(row, 'true', ['flag'])).toBe(false);
    expect(rowMatches(row, 'x', ['missing'])).toBe(false);
  });
});
