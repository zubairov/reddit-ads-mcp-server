import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_MAX_BID,
  DEFAULT_MAX_DAILY_BUDGET,
  DEFAULT_MAX_LIFETIME_BUDGET,
  ENV_ENABLE_WRITES,
  ENV_MAX_BID,
  ENV_MAX_DAILY_BUDGET,
  ENV_MAX_LIFETIME_BUDGET,
  isWritesEnabled,
  parseBudgetCap,
  READ_SCOPES,
  WRITE_SCOPES,
} from './safety.js';
import { VERSION } from './version.js';

export interface ResolvedConfig {
  clientId: string | undefined;
  clientSecret: string | undefined;
  /** Refresh token from the environment. Takes precedence over the token file. */
  envRefreshToken: string | undefined;
  /** Ad account used when a tool call does not name one. */
  defaultAccountId: string | undefined;
  userAgent: string;
  scopes: string[];
  redirectUri: string;
  tokenFile: string;
  apiBaseUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** True only when REDDIT_ADS_ENABLE_WRITES is "1" or "true". Gates every write tool. */
  writesEnabled: boolean;
  /** Largest daily ad group budget a tool call may set, in currency units. */
  maxDailyBudget: number;
  /** Largest lifetime budget or campaign spend cap a tool call may set, in currency units. */
  maxLifetimeBudget: number;
  /** Largest bid a tool call may set on an ad group, in currency units. */
  maxBid: number;
}

export const DEFAULT_SCOPES = READ_SCOPES;
export const DEFAULT_REDIRECT_URI = 'http://localhost:8787/callback';
export const DEFAULT_USER_AGENT = `node:reddit-ads-mcp-server:v${VERSION}`;

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function defaultTokenFile(): string {
  const base = env('XDG_CONFIG_HOME') ?? join(homedir(), '.config');
  return join(base, 'reddit-ads-mcp', 'credentials.json');
}

function budgetCap(name: string, fallback: number): number {
  const parsed = parseBudgetCap(name, env(name), fallback);
  // A mistyped cap must stop the server instead of silently becoming the default.
  if ('error' in parsed) throw new ConfigError(parsed.error);
  return parsed.cap;
}

export function resolveConfig(): ResolvedConfig {
  const scopes = env('REDDIT_ADS_SCOPES')
    ?.split(/[\s,]+/)
    .filter(Boolean);
  const writesEnabled = isWritesEnabled(env(ENV_ENABLE_WRITES));
  const defaultScopes = writesEnabled ? WRITE_SCOPES : DEFAULT_SCOPES;
  return {
    clientId: env('REDDIT_ADS_CLIENT_ID'),
    clientSecret: env('REDDIT_ADS_CLIENT_SECRET'),
    envRefreshToken: env('REDDIT_ADS_REFRESH_TOKEN'),
    defaultAccountId: env('REDDIT_ADS_ACCOUNT_ID'),
    userAgent: env('REDDIT_ADS_USER_AGENT') ?? DEFAULT_USER_AGENT,
    scopes: scopes && scopes.length > 0 ? scopes : defaultScopes,
    redirectUri: env('REDDIT_ADS_REDIRECT_URI') ?? DEFAULT_REDIRECT_URI,
    tokenFile: env('REDDIT_ADS_TOKEN_FILE') ?? defaultTokenFile(),
    apiBaseUrl: (env('REDDIT_ADS_API_BASE_URL') ?? 'https://ads-api.reddit.com/api/v3').replace(
      /\/+$/,
      '',
    ),
    authorizeUrl: env('REDDIT_ADS_AUTHORIZE_URL') ?? 'https://www.reddit.com/api/v1/authorize',
    tokenUrl: env('REDDIT_ADS_TOKEN_URL') ?? 'https://www.reddit.com/api/v1/access_token',
    writesEnabled,
    maxDailyBudget: budgetCap(ENV_MAX_DAILY_BUDGET, DEFAULT_MAX_DAILY_BUDGET),
    maxLifetimeBudget: budgetCap(ENV_MAX_LIFETIME_BUDGET, DEFAULT_MAX_LIFETIME_BUDGET),
    maxBid: budgetCap(ENV_MAX_BID, DEFAULT_MAX_BID),
  };
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export function requireOAuthCredentials(
  cfg: ResolvedConfig,
): asserts cfg is ResolvedConfig & { clientId: string; clientSecret: string } {
  const missing = [
    cfg.clientId ? '' : 'REDDIT_ADS_CLIENT_ID',
    cfg.clientSecret ? '' : 'REDDIT_ADS_CLIENT_SECRET',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new ConfigError(
      `Missing ${missing.join(' and ')}. Create an app in Reddit Ads Manager (Business > Developer Portal, business admins only) and set both variables in the environment or a .env file.`,
    );
  }
}
