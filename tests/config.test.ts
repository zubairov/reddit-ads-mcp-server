import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigError,
  DEFAULT_REDIRECT_URI,
  DEFAULT_SCOPES,
  DEFAULT_USER_AGENT,
  requireOAuthCredentials,
  resolveConfig,
} from '../src/config.js';
import { VERSION } from '../src/server.js';
import { coreConfig } from './fixtures-core.js';

beforeEach(() => {
  // The developer's own shell may export these; every test starts from a clean slate.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('REDDIT_ADS_') || key === 'XDG_CONFIG_HOME') vi.stubEnv(key, undefined);
  }
});

afterEach(() => vi.unstubAllEnvs());

describe('resolveConfig defaults', () => {
  it('resolves a read-only config from an empty environment', () => {
    expect(resolveConfig()).toEqual({
      clientId: undefined,
      clientSecret: undefined,
      envRefreshToken: undefined,
      defaultAccountId: undefined,
      userAgent: DEFAULT_USER_AGENT,
      scopes: ['adsread'],
      redirectUri: 'http://localhost:8787/callback',
      tokenFile: join(homedir(), '.config', 'reddit-ads-mcp', 'credentials.json'),
      apiBaseUrl: 'https://ads-api.reddit.com/api/v3',
      authorizeUrl: 'https://www.reddit.com/api/v1/authorize',
      tokenUrl: 'https://www.reddit.com/api/v1/access_token',
      writesEnabled: false,
      maxDailyBudget: 1000,
      maxLifetimeBudget: 20000,
      maxBid: 50,
    });
    expect(DEFAULT_REDIRECT_URI).toBe('http://localhost:8787/callback');
    expect(DEFAULT_SCOPES).toEqual(['adsread']);
  });

  it('keeps the version in the user agent, the server and package.json in step', () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    );
    expect(VERSION).toBe(pkg.version);
    expect(DEFAULT_USER_AGENT).toBe(`node:reddit-ads-mcp-server:v${VERSION}`);
  });

  it('puts the token file under XDG_CONFIG_HOME when it is set', () => {
    vi.stubEnv('XDG_CONFIG_HOME', '/tmp/xdg-home');
    expect(resolveConfig().tokenFile).toBe(
      join('/tmp/xdg-home', 'reddit-ads-mcp', 'credentials.json'),
    );
  });
});

describe('resolveConfig from the environment', () => {
  it('reads every variable and trims surrounding whitespace', () => {
    vi.stubEnv('REDDIT_ADS_CLIENT_ID', '  my-client  ');
    vi.stubEnv('REDDIT_ADS_CLIENT_SECRET', '\tmy-secret\n');
    vi.stubEnv('REDDIT_ADS_REFRESH_TOKEN', ' rt ');
    vi.stubEnv('REDDIT_ADS_ACCOUNT_ID', ' a2_abc ');
    vi.stubEnv('REDDIT_ADS_USER_AGENT', ' macos:app:v1 (by /u/me) ');
    vi.stubEnv('REDDIT_ADS_REDIRECT_URI', ' http://localhost:9000/cb ');
    vi.stubEnv('REDDIT_ADS_TOKEN_FILE', ' /tmp/creds.json ');
    vi.stubEnv('REDDIT_ADS_AUTHORIZE_URL', ' https://auth.example/authorize ');
    vi.stubEnv('REDDIT_ADS_TOKEN_URL', ' https://auth.example/token ');
    expect(resolveConfig()).toMatchObject({
      clientId: 'my-client',
      clientSecret: 'my-secret',
      envRefreshToken: 'rt',
      defaultAccountId: 'a2_abc',
      userAgent: 'macos:app:v1 (by /u/me)',
      redirectUri: 'http://localhost:9000/cb',
      tokenFile: '/tmp/creds.json',
      authorizeUrl: 'https://auth.example/authorize',
      tokenUrl: 'https://auth.example/token',
    });
  });

  // An MCP host config such as "${REDDIT_ADS_ACCOUNT_ID:-}" expands to an empty string.
  it.each(['', '   ', '\t\n'])('treats %j as unset for every variable', (blank) => {
    const before = resolveConfig();
    for (const name of [
      'REDDIT_ADS_CLIENT_ID',
      'REDDIT_ADS_CLIENT_SECRET',
      'REDDIT_ADS_REFRESH_TOKEN',
      'REDDIT_ADS_ACCOUNT_ID',
      'REDDIT_ADS_USER_AGENT',
      'REDDIT_ADS_SCOPES',
      'REDDIT_ADS_REDIRECT_URI',
      'REDDIT_ADS_TOKEN_FILE',
      'REDDIT_ADS_API_BASE_URL',
      'REDDIT_ADS_AUTHORIZE_URL',
      'REDDIT_ADS_TOKEN_URL',
      'REDDIT_ADS_ENABLE_WRITES',
      'REDDIT_ADS_MAX_DAILY_BUDGET',
      'REDDIT_ADS_MAX_LIFETIME_BUDGET',
      'REDDIT_ADS_MAX_BID',
      'XDG_CONFIG_HOME',
    ]) {
      vi.stubEnv(name, blank);
    }
    expect(resolveConfig()).toEqual(before);
  });

  it('strips trailing slashes from the API base URL', () => {
    vi.stubEnv('REDDIT_ADS_API_BASE_URL', 'https://ads-api.example/api/v3///');
    expect(resolveConfig().apiBaseUrl).toBe('https://ads-api.example/api/v3');
  });
});

describe('scopes', () => {
  it.each([
    ['adsread,adsconversions', ['adsread', 'adsconversions']],
    ['adsread adsedit', ['adsread', 'adsedit']],
    [' adsread ,  adsedit,\tadsconversions ', ['adsread', 'adsedit', 'adsconversions']],
    ['adsread,,adsedit,', ['adsread', 'adsedit']],
  ])('parses %j', (raw, expected) => {
    vi.stubEnv('REDDIT_ADS_SCOPES', raw);
    expect(resolveConfig().scopes).toEqual(expected);
  });

  it('falls back to the default when the list holds only separators', () => {
    vi.stubEnv('REDDIT_ADS_SCOPES', ' , , ');
    expect(resolveConfig().scopes).toEqual(['adsread']);
  });
});

describe('write mode', () => {
  it.each(['1', 'true', 'TRUE', ' True '])('is enabled by %j and adds adsedit', (value) => {
    vi.stubEnv('REDDIT_ADS_ENABLE_WRITES', value);
    const cfg = resolveConfig();
    expect(cfg.writesEnabled).toBe(true);
    expect(cfg.scopes).toEqual(['adsread', 'adsedit']);
  });

  it.each(['0', 'false', 'yes', 'on', 'enabled', '2', 'truthy'])('stays off for %j', (value) => {
    vi.stubEnv('REDDIT_ADS_ENABLE_WRITES', value);
    const cfg = resolveConfig();
    expect(cfg.writesEnabled).toBe(false);
    expect(cfg.scopes).toEqual(['adsread']);
  });

  it('lets REDDIT_ADS_SCOPES override the write-mode default scopes', () => {
    vi.stubEnv('REDDIT_ADS_ENABLE_WRITES', '1');
    vi.stubEnv('REDDIT_ADS_SCOPES', 'adsread');
    expect(resolveConfig()).toMatchObject({ writesEnabled: true, scopes: ['adsread'] });
  });
});

describe('budget caps', () => {
  it('reads both caps as numbers of currency units', () => {
    vi.stubEnv('REDDIT_ADS_MAX_DAILY_BUDGET', ' 250.5 ');
    vi.stubEnv('REDDIT_ADS_MAX_LIFETIME_BUDGET', '5000');
    expect(resolveConfig()).toMatchObject({ maxDailyBudget: 250.5, maxLifetimeBudget: 5000 });
  });

  it('accepts 0, which refuses every budget', () => {
    vi.stubEnv('REDDIT_ADS_MAX_DAILY_BUDGET', '0');
    expect(resolveConfig().maxDailyBudget).toBe(0);
  });

  it.each(['abc', '-1', 'Infinity', 'NaN', '1,000', '100 EUR'])(
    'stops with a ConfigError naming the variable for %j',
    (value) => {
      vi.stubEnv('REDDIT_ADS_MAX_DAILY_BUDGET', value);
      expect(() => resolveConfig()).toThrow(ConfigError);
      expect(() => resolveConfig()).toThrow(/REDDIT_ADS_MAX_DAILY_BUDGET/);
      vi.stubEnv('REDDIT_ADS_MAX_DAILY_BUDGET', undefined);
      vi.stubEnv('REDDIT_ADS_MAX_LIFETIME_BUDGET', value);
      expect(() => resolveConfig()).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
    },
  );

  it('applies the caps even when writes are off', () => {
    vi.stubEnv('REDDIT_ADS_MAX_LIFETIME_BUDGET', 'oops');
    expect(() => resolveConfig()).toThrow(ConfigError);
  });
});

describe('requireOAuthCredentials', () => {
  it('passes when both credentials are present', () => {
    expect(() => requireOAuthCredentials(coreConfig())).not.toThrow();
  });

  it('names both variables when both are missing', () => {
    const cfg = coreConfig({ clientId: undefined, clientSecret: undefined });
    expect(() => requireOAuthCredentials(cfg)).toThrow(ConfigError);
    expect(() => requireOAuthCredentials(cfg)).toThrow(
      /Missing REDDIT_ADS_CLIENT_ID and REDDIT_ADS_CLIENT_SECRET\./,
    );
  });

  it('names only the missing variable', () => {
    expect(() => requireOAuthCredentials(coreConfig({ clientId: undefined }))).toThrow(
      /Missing REDDIT_ADS_CLIENT_ID\./,
    );
    expect(() => requireOAuthCredentials(coreConfig({ clientSecret: '' }))).toThrow(
      /Missing REDDIT_ADS_CLIENT_SECRET\./,
    );
  });

  it('has the ConfigError name for tool error output', () => {
    expect(new ConfigError('x').name).toBe('ConfigError');
  });
});
