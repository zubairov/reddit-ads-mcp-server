#!/usr/bin/env node
import { runLoginFlow } from './auth/login.js';
import { clearCredentials, loadCredentials } from './auth/storage.js';
import { requireOAuthCredentials, resolveConfig } from './config.js';
import { loadDotenv } from './dotenv.js';
import { log } from './logging.js';
import { VERSION, startStdioServer } from './server.js';

const HELP = `reddit-ads-mcp-server — read-only MCP server for Reddit Ads performance data

USAGE
  reddit-ads-mcp-server            Start the MCP server over stdio (default).
  reddit-ads-mcp-server login      One-time OAuth login. Persists a refresh token.
  reddit-ads-mcp-server logout     Remove the stored refresh token.
  reddit-ads-mcp-server doctor     Print resolved config (no secrets) for debugging.
  reddit-ads-mcp-server --help     Show this help.
  reddit-ads-mcp-server --version  Print version.

ENVIRONMENT
  REDDIT_ADS_CLIENT_ID, REDDIT_ADS_CLIENT_SECRET   Required. From your Reddit Ads developer app.
  REDDIT_ADS_REDIRECT_URI     Must equal the app's redirect URI. Default http://localhost:8787/callback
  REDDIT_ADS_REFRESH_TOKEN    Optional. Use instead of the token file written by "login".
  REDDIT_ADS_ACCOUNT_ID       Optional default ad account for tool calls.
  REDDIT_ADS_USER_AGENT       Optional. Reddit asks for "platform:app-id:version (by /u/username)".
  REDDIT_ADS_SCOPES           Comma-separated scope override. Default "adsread".
  REDDIT_ADS_TOKEN_FILE       Override credentials path.
  REDDIT_ADS_ENV_FILE         Path of a .env file to load (default: ./.env).
  REDDIT_ADS_DEBUG=1          Enable debug logs on stderr.
`;

async function main(): Promise<void> {
  // Existing OS env vars are never overwritten by the .env file.
  const loaded = loadDotenv();
  if (loaded) log.debug('loaded env file', { path: loaded });

  const cmd = process.argv[2];

  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stderr.write(HELP);
    return;
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    process.stderr.write(`${VERSION}\n`);
    return;
  }
  if (cmd === 'login') {
    const cfg = resolveConfig();
    requireOAuthCredentials(cfg);
    await runLoginFlow(cfg);
    return;
  }
  if (cmd === 'logout') {
    const cfg = resolveConfig();
    await clearCredentials(cfg.tokenFile);
    process.stderr.write(`Removed ${cfg.tokenFile}\n`);
    return;
  }
  if (cmd === 'doctor') {
    const cfg = resolveConfig();
    const describe = (v: string | undefined) => (v ? `set (len=${v.length})` : 'MISSING');
    const stored = await loadCredentials(cfg.tokenFile).catch(() => null);
    process.stderr.write(
      `${[
        `env_file=${loaded ?? '(none found)'}`,
        `client_id=${describe(cfg.clientId)}`,
        `client_secret=${describe(cfg.clientSecret)}`,
        `refresh_token_env=${describe(cfg.envRefreshToken)}`,
        `token_file=${cfg.tokenFile} (${stored?.refreshToken ? `present, scopes=${stored.grantedScopes ?? '?'}, obtained ${stored.obtainedAt}` : 'absent'})`,
        `redirect_uri=${cfg.redirectUri}`,
        `scopes=${cfg.scopes.join(',')}`,
        `default_account_id=${cfg.defaultAccountId ?? '(none)'}`,
        `user_agent=${cfg.userAgent}`,
        `api_base_url=${cfg.apiBaseUrl}`,
      ].join('\n')}\n`,
    );
    return;
  }
  if (cmd !== undefined) {
    process.stderr.write(`Unknown command "${cmd}".\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  await startStdioServer();
}

main().catch((err) => {
  log.error('fatal', { error: err instanceof Error ? err.message : String(err) });
  process.exitCode = 1;
});
