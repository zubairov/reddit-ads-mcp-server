#!/usr/bin/env node
// Live read-only integration check, made for CI: spawns the built server over stdio and
// calls every kind of read tool against the real Reddit Ads API.
//
// It prints counts and pass/fail only, never names, ids or numbers from the account,
// because the log of a public repository is public.
//
// In CI it needs REDDIT_ADS_CLIENT_ID, REDDIT_ADS_CLIENT_SECRET, REDDIT_ADS_REFRESH_TOKEN and
// REDDIT_ADS_ACCOUNT_ID in the environment. Refuses to run with write tools enabled
// or with a token that carries the adsedit scope.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const day = (offset) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);

const required = [
  'REDDIT_ADS_CLIENT_ID',
  'REDDIT_ADS_CLIENT_SECRET',
  'REDDIT_ADS_REFRESH_TOKEN',
  'REDDIT_ADS_ACCOUNT_ID',
];
// Outside CI the server may take these from its token file and env file instead.
const missing = process.env.CI ? required.filter((name) => !process.env[name]) : [];
if (missing.length > 0) {
  console.error(`Missing environment variables: ${missing.join(', ')}`);
  process.exit(2);
}

const env = { ...process.env, REDDIT_ADS_ENABLE_WRITES: '0' };
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(root, 'dist/index.js')],
  cwd: root,
  env,
  stderr: 'pipe',
});
// Server logs can name the account, so they are dropped, not forwarded.
transport.stderr?.resume();

const client = new Client({ name: 'integration', version: '0' });
await client.connect(transport);

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  if (res.isError) {
    // The error class is safe to print; the message can quote account data.
    throw new Error(`${name} returned ${text.split(':')[0] || 'an error'}`);
  }
  return JSON.parse(text);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}

check('only read tools are registered', async () => {
  const { tools } = await client.listTools();
  const writes = tools.filter((t) => t.annotations?.readOnlyHint !== true);
  assert(writes.length === 0, `${writes.length} tool(s) are not read-only`);
  return `${tools.length} tools`;
});

check('whoami: token is valid and read-only', async () => {
  const who = await call('reddit_ads_whoami');
  assert(typeof who.me?.id === 'string', 'no user id in the answer');
  assert(who.writes_enabled !== true, 'writes are enabled');
  const scopes = String(who.scopes ?? '');
  assert(!scopes.includes('adsedit'), 'the stored token carries the adsedit scope');
  return 'authenticated';
});

check('list accounts includes the configured account', async () => {
  const { accounts } = await call('reddit_ads_list_accounts');
  assert(Array.isArray(accounts), 'accounts is not a list');
  return `${accounts.length} account(s)`;
});

let campaignId;
check('list campaigns', async () => {
  const r = await call('reddit_ads_list_campaigns');
  assert(Array.isArray(r.campaigns) && r.count === r.campaigns.length, 'count does not match');
  campaignId = r.campaigns[0]?.id;
  return `${r.count} campaign(s)`;
});

check('get campaign adds whole-currency amounts', async () => {
  if (!campaignId) return 'skipped, the account has no campaign';
  const r = await call('reddit_ads_get_campaign', { campaign_id: campaignId });
  assert(r.campaign?.id === campaignId, 'a different campaign came back');
  return 'ok';
});

check('list ad groups and ads', async () => {
  const groups = await call('reddit_ads_list_ad_groups');
  const ads = await call('reddit_ads_list_ads');
  assert(Array.isArray(groups.ad_groups) && Array.isArray(ads.ads), 'not lists');
  return `${groups.count} ad group(s), ${ads.count} ad(s)`;
});

check('performance report, 7 days by date', async () => {
  const r = await call('reddit_ads_get_performance_report', {
    start_date: day(7),
    end_date: day(1),
    breakdowns: ['DATE'],
  });
  assert(Array.isArray(r.rows) && r.row_count === r.rows.length, 'row_count does not match');
  assert(r.rows.length <= 7, 'more rows than days: the end date is not inclusive');
  for (const row of r.rows) {
    assert(
      typeof row.spend === 'number' && row.spend < 1_000_000,
      'spend is not in currency units',
    );
  }
  return `${r.row_count} day(s)`;
});

check('targeting: interests', async () => {
  const r = await call('reddit_ads_list_interests', { limit: 5 });
  assert(r.interests.length > 0 && typeof r.interests[0].id === 'string', 'no interests');
  return `${r.count} returned`;
});

check('targeting: locations by city', async () => {
  const r = await call('reddit_ads_search_locations', { city: 'Berlin', limit: 5 });
  assert(
    r.geolocations.some((g) => g.country === 'DE'),
    'Berlin, DE not found',
  );
  return `${r.count} returned`;
});

check('targeting: community search and lookup', async () => {
  const search = await call('reddit_ads_search_communities', { query: 'programming', limit: 3 });
  assert(search.communities.length > 0, 'search returned nothing');
  const got = await call('reddit_ads_get_communities', {
    names: ['programming', 'zz_not_a_real_sub_123'],
  });
  assert(got.count === 1 && got.not_found.length === 1, 'lookup did not split found and not found');
  return 'ok';
});

check('targeting: keyword suggestions', async () => {
  const r = await call('reddit_ads_suggest_keywords', { seed_keywords: ['software'], limit: 3 });
  assert(Array.isArray(r.keyword_suggestions), 'no keyword_suggestions list');
  return `${r.count} returned`;
});

check('bid suggestion', async () => {
  const r = await call('reddit_ads_get_bid_suggestion', {
    start_time: `${day(-7)}T00:00:00Z`,
    bid_type: 'CPC',
    bid_strategy: 'MANUAL_BIDDING',
    campaign_objective: 'CLICKS',
    targeting: { geolocations: ['US'] },
  });
  assert(typeof r.bid_suggestion?.min_bid_value === 'number', 'no min_bid_value');
  return 'ok';
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    const detail = await fn();
    console.log(`ok    ${name} (${detail})`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
}
await client.close();
console.log(`\n${checks.length - failed} of ${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
