import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TokenManager } from './auth/tokens.js';
import { type ResolvedConfig, resolveConfig } from './config.js';
import { log } from './logging.js';
import { registerTools } from './tools/register.js';

export const SERVER_NAME = 'reddit-ads-mcp-server';
export const VERSION = '0.1.0';

export function buildServer(cfg: ResolvedConfig, tokens: TokenManager): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: VERSION });
  registerTools(server, cfg, tokens);
  return server;
}

export async function startStdioServer(): Promise<void> {
  const cfg = resolveConfig();
  const server = buildServer(cfg, new TokenManager(cfg));
  await server.connect(new StdioServerTransport());
  log.info(`${SERVER_NAME} connected via stdio`);
}
