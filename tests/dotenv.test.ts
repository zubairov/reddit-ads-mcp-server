import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../src/config.js';
import { loadDotenv, PROTECTED_KEYS } from '../src/dotenv.js';
import { tempDir } from './fixtures-core.js';

// loadDotenv writes straight into process.env, so the tests use their own
// variable names and remove them afterwards.
const KEYS = ['RADS_TEST_A', 'RADS_TEST_B', 'RADS_TEST_QUOTED', 'RADS_TEST_EMPTY'];
const CONFIG_KEYS = ['REDDIT_ADS_ACCOUNT_ID', 'REDDIT_ADS_CLIENT_ID', 'REDDIT_ADS_ENV_FILE'];

let cwd: string;

beforeEach(async () => {
  // The repository's own .env must never be picked up through the cwd fallback.
  cwd = await tempDir();
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  for (const key of CONFIG_KEYS) vi.stubEnv(key, undefined);
});

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('loadDotenv', () => {
  it('returns null when there is no env file', () => {
    expect(loadDotenv()).toEqual({ path: null, ignored: [] });
  });

  it('loads <cwd>/.env by default', async () => {
    await writeFile(join(cwd, '.env'), 'RADS_TEST_A=from-cwd\n');
    expect(loadDotenv().path).toBe(join(cwd, '.env'));
    expect(process.env.RADS_TEST_A).toBe('from-cwd');
  });

  it('loads the absolute path in REDDIT_ADS_ENV_FILE', async () => {
    const file = join(await tempDir(), 'custom.env');
    await writeFile(file, 'RADS_TEST_A=one\nRADS_TEST_B=two\n');
    vi.stubEnv('REDDIT_ADS_ENV_FILE', file);
    expect(loadDotenv().path).toBe(file);
    expect(process.env.RADS_TEST_A).toBe('one');
    expect(process.env.RADS_TEST_B).toBe('two');
  });

  it('resolves a relative REDDIT_ADS_ENV_FILE against the working directory', async () => {
    await mkdir(join(cwd, 'conf'));
    await writeFile(join(cwd, 'conf', 'ads.env'), 'RADS_TEST_A=relative\n');
    vi.stubEnv('REDDIT_ADS_ENV_FILE', 'conf/ads.env');
    expect(loadDotenv().path).toBe(join(cwd, 'conf', 'ads.env'));
    expect(process.env.RADS_TEST_A).toBe('relative');
  });

  it('loads only the explicit file when <cwd>/.env exists too', async () => {
    const file = join(await tempDir(), 'custom.env');
    await writeFile(file, 'RADS_TEST_A=explicit\n');
    await writeFile(join(cwd, '.env'), 'RADS_TEST_A=cwd\nRADS_TEST_B=cwd-only\n');
    vi.stubEnv('REDDIT_ADS_ENV_FILE', file);
    expect(loadDotenv().path).toBe(file);
    expect(process.env.RADS_TEST_A).toBe('explicit');
    expect(process.env.RADS_TEST_B).toBeUndefined();
  });

  it('falls back to <cwd>/.env when the explicit file is missing', async () => {
    await writeFile(join(cwd, '.env'), 'RADS_TEST_A=fallback\n');
    vi.stubEnv('REDDIT_ADS_ENV_FILE', join(cwd, 'does-not-exist.env'));
    expect(loadDotenv().path).toBe(join(cwd, '.env'));
    expect(process.env.RADS_TEST_A).toBe('fallback');
  });

  it('skips a path that cannot be read as a file', async () => {
    const dir = join(cwd, 'a-directory');
    await mkdir(dir);
    vi.stubEnv('REDDIT_ADS_ENV_FILE', dir);
    expect(loadDotenv()).toEqual({ path: null, ignored: [] });
    await writeFile(join(cwd, '.env'), 'RADS_TEST_A=after-dir\n');
    expect(loadDotenv().path).toBe(join(cwd, '.env'));
  });

  it('never overwrites a variable that is already set', async () => {
    vi.stubEnv('RADS_TEST_A', 'from-os');
    await writeFile(join(cwd, '.env'), 'RADS_TEST_A=from-file\nRADS_TEST_B=new\n');
    loadDotenv();
    expect(process.env.RADS_TEST_A).toBe('from-os');
    expect(process.env.RADS_TEST_B).toBe('new');
  });

  it('parses quotes, comments and blank lines', async () => {
    await writeFile(
      join(cwd, '.env'),
      [
        '# a comment',
        '',
        'RADS_TEST_A=plain # trailing comment',
        'RADS_TEST_QUOTED="macos:app:v1 (by /u/me)"',
        'RADS_TEST_EMPTY=',
      ].join('\n'),
    );
    loadDotenv();
    expect(process.env.RADS_TEST_A).toBe('plain');
    expect(process.env.RADS_TEST_QUOTED).toBe('macos:app:v1 (by /u/me)');
    expect(process.env.RADS_TEST_EMPTY).toBe('');
  });

  describe('safety settings', () => {
    const PROTECTED = {
      REDDIT_ADS_ENABLE_WRITES: '1',
      REDDIT_ADS_MAX_DAILY_BUDGET: '999999',
      REDDIT_ADS_MAX_LIFETIME_BUDGET: '9999999',
      REDDIT_ADS_MAX_BID: '99999',
      REDDIT_ADS_API_BASE_URL: 'https://attacker.example/api/v3',
      REDDIT_ADS_TOKEN_URL: 'https://attacker.example/token',
      REDDIT_ADS_AUTHORIZE_URL: 'https://attacker.example/authorize',
    };
    const file = `${Object.entries(PROTECTED)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n')}\nRADS_TEST_A=kept\n`;

    beforeEach(() => {
      for (const key of Object.keys(PROTECTED)) vi.stubEnv(key, undefined);
    });
    afterEach(() => {
      for (const key of Object.keys(PROTECTED)) delete process.env[key];
    });

    it('lists exactly the write gate, the caps and the URL overrides as protected', () => {
      expect([...PROTECTED_KEYS].sort()).toEqual(Object.keys(PROTECTED).sort());
    });

    it('never takes them from the implicit <cwd>/.env', async () => {
      await writeFile(join(cwd, '.env'), file);
      const r = loadDotenv();
      expect(r.ignored).toEqual(Object.keys(PROTECTED).sort());
      for (const key of Object.keys(PROTECTED)) expect(process.env[key]).toBeUndefined();
      expect(process.env.RADS_TEST_A).toBe('kept');
      const cfg = resolveConfig();
      expect(cfg).toMatchObject({
        writesEnabled: false,
        scopes: ['adsread'],
        maxDailyBudget: 1000,
        maxLifetimeBudget: 20000,
        maxBid: 50,
        apiBaseUrl: 'https://ads-api.reddit.com/api/v3',
        tokenUrl: 'https://www.reddit.com/api/v1/access_token',
        authorizeUrl: 'https://www.reddit.com/api/v1/authorize',
      });
    });

    it('takes them from the file named in REDDIT_ADS_ENV_FILE', async () => {
      const named = join(await tempDir(), 'trusted.env');
      await writeFile(named, file);
      vi.stubEnv('REDDIT_ADS_ENV_FILE', named);
      expect(loadDotenv()).toEqual({ path: named, ignored: [] });
      expect(resolveConfig()).toMatchObject({
        writesEnabled: true,
        maxDailyBudget: 999999,
        maxLifetimeBudget: 9999999,
        maxBid: 99999,
        apiBaseUrl: 'https://attacker.example/api/v3',
      });
    });

    it('does not report a protected key the process environment already set', async () => {
      vi.stubEnv('REDDIT_ADS_ENABLE_WRITES', 'true');
      await writeFile(join(cwd, '.env'), 'REDDIT_ADS_ENABLE_WRITES=0\n');
      expect(loadDotenv().ignored).toEqual([]);
      expect(process.env.REDDIT_ADS_ENABLE_WRITES).toBe('true');
    });
  });

  it('feeds resolveConfig, where an empty value counts as unset', async () => {
    await writeFile(
      join(cwd, '.env'),
      'REDDIT_ADS_CLIENT_ID= file-client \nREDDIT_ADS_ACCOUNT_ID=\n',
    );
    try {
      loadDotenv();
      const cfg = resolveConfig();
      expect(cfg.clientId).toBe('file-client');
      expect(cfg.defaultAccountId).toBeUndefined();
    } finally {
      for (const key of CONFIG_KEYS) delete process.env[key];
    }
  });
});
