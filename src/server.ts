import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TokenManager } from './auth/tokens.js';
import { type ResolvedConfig, resolveConfig } from './config.js';
import { log } from './logging.js';
import { ENV_ENABLE_WRITES } from './safety.js';
import { registerTools } from './tools/register.js';
import { VERSION } from './version.js';

export const SERVER_NAME = 'reddit-ads-mcp-server';
export { VERSION };

function instructions(cfg: ResolvedConfig): string {
  const base =
    "Reddit Ads API v3. Report money metrics are in whole units of the account currency. Campaign and ad group objects keep Reddit's raw microcurrency in goal_value, bid_value and spend_cap and add *_amount siblings in whole currency units.";
  if (cfg.writesEnabled !== true) {
    return `${base} This server is read-only: write tools are not enabled (${ENV_ENABLE_WRITES}).`;
  }
  return `${base} Write tools are enabled. They take money in whole currency units, create everything PAUSED unless told otherwise, refuse budgets above ${cfg.maxDailyBudget} per day (also as the average of a lifetime budget over its flight) or ${cfg.maxLifetimeBudget} lifetime and bids above ${cfg.maxBid}, reject unknown arguments, and accept dry_run to preview a request. Confirm with the user before activating, archiving or deleting anything or raising a budget or bid.`;
}

export function buildServer(cfg: ResolvedConfig, tokens: TokenManager): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: VERSION },
    { instructions: instructions(cfg) },
  );
  registerTools(server, cfg, tokens);
  return server;
}

export async function startStdioServer(): Promise<void> {
  const cfg = resolveConfig();
  const server = buildServer(cfg, new TokenManager(cfg));
  await server.connect(new StdioServerTransport());
  log.info(`${SERVER_NAME} connected via stdio`, {
    writes: cfg.writesEnabled ? 'enabled' : 'disabled',
  });
}
