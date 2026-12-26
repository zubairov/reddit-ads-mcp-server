#!/usr/bin/env node
// Live end-to-end check: spawns the built server over stdio, like an MCP host
// would, and pulls real data. Needs a completed `login`. Usage:
//   node scripts/smoke.mjs [days=30]
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const days = Number.parseInt(process.argv[2] ?? '30', 10);
const day = (offset) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);

const client = new Client({ name: 'smoke', version: '0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [resolve(root, 'dist/index.js')],
    cwd: root,
    env: { ...process.env },
    stderr: 'inherit',
  }),
);

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  if (res.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text);
}

let failed = false;
try {
  const { tools } = await client.listTools();
  console.log(`tools: ${tools.map((t) => t.name).join(', ')}`);

  const who = await call('reddit_ads_whoami');
  console.log(`authenticated: user id ${who.me?.id ?? '?'}, scopes ${who.scopes ?? '?'}`);

  const { accounts } = await call('reddit_ads_list_accounts');
  console.log(`ad accounts: ${accounts.length}`);
  for (const a of accounts) console.log(`  ${a.id}  ${a.name}  ${a.currency}  ${a.time_zone_id}`);
  const accountId = who.default_account_id ?? accounts[0]?.id;
  if (!accountId) throw new Error('No ad account available to report on.');

  const campaigns = await call('reddit_ads_list_campaigns', { account_id: accountId });
  console.log(`campaigns in ${accountId}: ${campaigns.count}`);
  const names = new Map(campaigns.campaigns.map((c) => [c.id, c.name]));

  const range = { account_id: accountId, start_date: day(days), end_date: day(1) };
  const total = await call('reddit_ads_get_performance_report', range);
  console.log(`\ntotal ${range.start_date}..${range.end_date}:`);
  console.table(total.rows);

  const byCampaign = await call('reddit_ads_get_performance_report', {
    ...range,
    breakdowns: ['CAMPAIGN_ID'],
  });
  console.log(`by campaign (${byCampaign.row_count} rows, truncated=${byCampaign.truncated}):`);
  console.table(
    byCampaign.rows.map((r) => ({ campaign: names.get(r.campaign_id) ?? r.campaign_id, ...r })),
  );

  const daily = await call('reddit_ads_get_performance_report', {
    ...range,
    fields: ['IMPRESSIONS', 'CLICKS', 'SPEND'],
    breakdowns: ['DATE'],
  });
  const dates = daily.rows.map((r) => r.date).sort();
  console.log(`daily rows: ${daily.row_count}, first ${dates[0]}, last ${dates.at(-1)}`);
  const sum = (k) => daily.rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  console.log(
    `daily sums: impressions ${sum('impressions')}, clicks ${sum('clicks')}, spend ${sum('spend').toFixed(2)}`,
  );
} catch (err) {
  failed = true;
  console.error(String(err?.message ?? err));
} finally {
  await client.close();
}
process.exit(failed ? 1 : 0);
