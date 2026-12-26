#!/usr/bin/env node
import { runLoginFlow } from './auth/login.js';
import { clearCredentials, loadCredentials } from './auth/storage.js';
import { requireOAuthCredentials, resolveConfig } from './config.js';
import { loadDotenv } from './dotenv.js';
import { log } from './logging.js';
import { startStdioServer, VERSION } from './server.js';

const HELP = `reddit-ads-mcp-server — MCP server for Reddit Ads: performance data, plus opt-in campaign and budget management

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
  REDDIT_ADS_SCOPES           Comma-separated scope override. Default "adsread"
                              ("adsread,adsedit" when writes are enabled).
  REDDIT_ADS_TOKEN_FILE       Override credentials path.
  REDDIT_ADS_ENV_FILE         Path of a .env file to load (default: ./.env). The default ./.env
                              may only supply credentials and other non-safety settings:
                              REDDIT_ADS_ENABLE_WRITES, the budget and bid caps and the URL
                              overrides are ignored there (see WRITES).
  REDDIT_ADS_DEBUG=1          Enable debug logs on stderr.

WRITES (off by default)
  REDDIT_ADS_ENABLE_WRITES=1       Register the tools that create and change campaigns, ad groups,
                                   budgets and statuses. Needs a login made with this set, so the
                                   token carries the "adsedit" scope. Unset: the server is read-only.
  REDDIT_ADS_MAX_DAILY_BUDGET      Largest daily ad group budget a tool call may set, in account
                                   currency units. Default 1000.
  REDDIT_ADS_MAX_LIFETIME_BUDGET   Largest lifetime budget or campaign spend cap a tool call may
                                   set, in account currency units. Default 20000.
  REDDIT_ADS_MAX_BID               Largest bid a tool call may set on an ad group, in account
                                   currency units. Default 50.
  These four, and the REDDIT_ADS_API_BASE_URL / _TOKEN_URL / _AUTHORIZE_URL overrides, are read
  only from the process environment or from the file named in REDDIT_ADS_ENV_FILE, never from a
  .env file that merely happens to be in the working directory.
`;

async function main(): Promise<void> {
  // Existing OS env vars are never overwritten by the .env file.
  const { path: loaded, ignored } = loadDotenv();
  if (loaded) log.debug('loaded env file', { path: loaded });
  // doctor prints the same list as env_file_ignored, so it stays free of log lines.
  const warnIgnored = () => {
    if (ignored.length === 0) return;
    log.warn(
      'ignored safety settings in the working directory .env; set them in the process environment or name the file in REDDIT_ADS_ENV_FILE',
      { path: loaded, ignored: ignored.join(',') },
    );
  };

  const cmd = process.argv[2];

  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(HELP);
    return;
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (cmd === 'login') {
    warnIgnored();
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
        `env_file_ignored=${ignored.length > 0 ? ignored.join(',') : '(none)'}`,
        `client_id=${describe(cfg.clientId)}`,
        `client_secret=${describe(cfg.clientSecret)}`,
        `refresh_token_env=${describe(cfg.envRefreshToken)}`,
        `token_file=${cfg.tokenFile} (${stored?.refreshToken ? `present, scopes=${stored.grantedScopes ?? '?'}, obtained ${stored.obtainedAt}` : 'absent'})`,
        `redirect_uri=${cfg.redirectUri}`,
        `scopes=${cfg.scopes.join(',')}`,
        `writes=${cfg.writesEnabled ? 'enabled' : 'disabled'}`,
        `max_daily_budget=${cfg.maxDailyBudget}`,
        `max_lifetime_budget=${cfg.maxLifetimeBudget}`,
        `max_bid=${cfg.maxBid}`,
        `default_account_id=${cfg.defaultAccountId ?? '(none)'}`,
        `user_agent=${cfg.userAgent}`,
        `api_base_url=${cfg.apiBaseUrl}`,
        `token_url=${cfg.tokenUrl}`,
        `authorize_url=${cfg.authorizeUrl}`,
      ].join('\n')}\n`,
    );
    return;
  }
  if (cmd !== undefined) {
    process.stderr.write(`Unknown command "${cmd}".\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  warnIgnored();
  await startStdioServer();
}

main().catch((err) => {
  log.error('fatal', { error: err instanceof Error ? err.message : String(err) });
  process.exitCode = 1;
});
