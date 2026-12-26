import { homedir } from 'node:os';
import { join } from 'node:path';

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
}

export const DEFAULT_SCOPES = ['adsread'];
export const DEFAULT_REDIRECT_URI = 'http://localhost:8787/callback';
export const DEFAULT_USER_AGENT = 'node:reddit-ads-mcp-server:v0.1.0';

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function defaultTokenFile(): string {
  const base = env('XDG_CONFIG_HOME') ?? join(homedir(), '.config');
  return join(base, 'reddit-ads-mcp', 'credentials.json');
}

export function resolveConfig(): ResolvedConfig {
  const scopes = env('REDDIT_ADS_SCOPES')
    ?.split(/[\s,]+/)
    .filter(Boolean);
  return {
    clientId: env('REDDIT_ADS_CLIENT_ID'),
    clientSecret: env('REDDIT_ADS_CLIENT_SECRET'),
    envRefreshToken: env('REDDIT_ADS_REFRESH_TOKEN'),
    defaultAccountId: env('REDDIT_ADS_ACCOUNT_ID'),
    userAgent: env('REDDIT_ADS_USER_AGENT') ?? DEFAULT_USER_AGENT,
    scopes: scopes && scopes.length > 0 ? scopes : DEFAULT_SCOPES,
    redirectUri: env('REDDIT_ADS_REDIRECT_URI') ?? DEFAULT_REDIRECT_URI,
    tokenFile: env('REDDIT_ADS_TOKEN_FILE') ?? defaultTokenFile(),
    apiBaseUrl: (env('REDDIT_ADS_API_BASE_URL') ?? 'https://ads-api.reddit.com/api/v3').replace(
      /\/+$/,
      '',
    ),
    authorizeUrl: env('REDDIT_ADS_AUTHORIZE_URL') ?? 'https://www.reddit.com/api/v1/authorize',
    tokenUrl: env('REDDIT_ADS_TOKEN_URL') ?? 'https://www.reddit.com/api/v1/access_token',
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
