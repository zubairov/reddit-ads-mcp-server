#!/usr/bin/env node
// Call one tool on the built server over stdio and print the JSON result.
//   node scripts/call.mjs reddit_ads_get_performance_report '{"start_date":"2026-12-01","end_date":"2026-12-07"}'
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [name, json = '{}'] = process.argv.slice(2);
if (!name) {
  console.error('usage: node scripts/call.mjs <tool> [json-arguments]');
  process.exit(2);
}
const client = new Client({ name: 'call', version: '0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [resolve(root, 'dist/index.js')],
    cwd: root,
    env: { ...process.env },
    stderr: 'ignore',
  }),
);
const res = await client.callTool({ name, arguments: JSON.parse(json) });
console.log(res.content?.[0]?.text ?? '');
await client.close();
process.exit(res.isError ? 1 : 0);
