import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, resolveConfig } from '../src/config.js';
import {
  assertWithinBid,
  assertWithinBudget,
  BudgetLimitError,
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
} from '../src/safety.js';

const caps = { maxDailyBudget: 100, maxLifetimeBudget: 2000, maxBid: 5 };

describe('isWritesEnabled', () => {
  it.each(['1', 'true'])('is on for "%s"', (v) => {
    expect(isWritesEnabled(v)).toBe(true);
  });

  it.each([
    undefined,
    '',
    ' ',
    '0',
    'false',
    'yes',
    'on',
    'y',
    'enabled',
    '2',
    '11',
    'truthy',
    'true1',
    '1 true',
    'null',
  ])('is off for %j', (v) => {
    expect(isWritesEnabled(v)).toBe(false);
  });
});

describe('scopes', () => {
  it('reads with adsread only and writes with adsread plus adsedit', () => {
    expect(READ_SCOPES).toEqual(['adsread']);
    expect(WRITE_SCOPES).toEqual(['adsread', 'adsedit']);
  });
});

describe('parseBudgetCap', () => {
  it('has the documented defaults', () => {
    expect(DEFAULT_MAX_DAILY_BUDGET).toBe(1000);
    expect(DEFAULT_MAX_LIFETIME_BUDGET).toBe(20000);
    expect(DEFAULT_MAX_BID).toBe(50);
  });

  it('falls back when the variable is unset or blank', () => {
    expect(parseBudgetCap('X', undefined, 1000)).toEqual({ cap: 1000 });
    expect(parseBudgetCap('X', '', 1000)).toEqual({ cap: 1000 });
    expect(parseBudgetCap('X', '   ', 1000)).toEqual({ cap: 1000 });
  });

  it('parses a number of currency units', () => {
    expect(parseBudgetCap('X', '250', 1000)).toEqual({ cap: 250 });
    expect(parseBudgetCap('X', ' 250.5 ', 1000)).toEqual({ cap: 250.5 });
    expect(parseBudgetCap('X', '0', 1000)).toEqual({ cap: 0 });
  });

  it.each(['abc', '100 EUR', '1,000', '-1', 'NaN', 'Infinity', '10k', '€50'])(
    'reports "%s" as an error naming the variable, never as the default',
    (value) => {
      const r = parseBudgetCap('REDDIT_ADS_MAX_DAILY_BUDGET', value, 1000);
      expect(r).not.toHaveProperty('cap');
      expect((r as { error: string }).error).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
      expect((r as { error: string }).error).toContain(value);
    },
  );
});

describe('assertWithinBudget', () => {
  it('allows an amount below or exactly at the cap', () => {
    expect(() => assertWithinBudget('daily', 99.99, caps, 'daily budget')).not.toThrow();
    expect(() => assertWithinBudget('daily', 100, caps, 'daily budget')).not.toThrow();
    expect(() => assertWithinBudget('lifetime', 2000, caps, 'lifetime budget')).not.toThrow();
  });

  it('refuses a daily amount above the daily cap and names its env var', () => {
    const run = () => assertWithinBudget('daily', 100.01, caps, 'daily budget');
    expect(run).toThrow(BudgetLimitError);
    expect(run).toThrow(/REDDIT_ADS_MAX_DAILY_BUDGET/);
    expect(run).toThrow(/100\.01/);
    expect(run).not.toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
  });

  it('refuses a lifetime amount above the lifetime cap and names its env var', () => {
    const run = () => assertWithinBudget('lifetime', 2000.01, caps, 'spend_cap');
    expect(run).toThrow(BudgetLimitError);
    expect(run).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
    expect(run).toThrow(/spend_cap/);
    expect(run).not.toThrow(/REDDIT_ADS_MAX_DAILY_BUDGET/);
  });

  it('applies each cap to its own kind only', () => {
    // 500 is above the daily cap but fine as a lifetime amount.
    expect(() => assertWithinBudget('lifetime', 500, caps, 'lifetime budget')).not.toThrow();
    expect(() => assertWithinBudget('daily', 500, caps, 'daily budget')).toThrow(BudgetLimitError);
  });

  it('says nothing was sent', () => {
    expect(() => assertWithinBudget('daily', 101, caps, 'daily budget')).toThrow(
      /Nothing was sent/,
    );
  });

  it('refuses everything under a zero cap', () => {
    const zero = { maxDailyBudget: 0, maxLifetimeBudget: 0, maxBid: 0 };
    expect(() => assertWithinBudget('daily', 0.01, zero, 'daily budget')).toThrow(BudgetLimitError);
    expect(() => assertWithinBudget('lifetime', 0.01, zero, 'spend_cap')).toThrow(BudgetLimitError);
  });

  it('fails closed when the cap or the amount is not a usable number', () => {
    const broken = {
      maxDailyBudget: Number.NaN,
      maxLifetimeBudget: undefined as unknown as number,
      maxBid: 5,
    };
    expect(() => assertWithinBudget('daily', 1, broken, 'daily budget')).toThrow(BudgetLimitError);
    expect(() => assertWithinBudget('lifetime', 1, broken, 'spend_cap')).toThrow(BudgetLimitError);
    expect(() =>
      assertWithinBudget(
        'daily',
        1,
        { maxDailyBudget: Number.POSITIVE_INFINITY, maxLifetimeBudget: 1, maxBid: 5 },
        'daily budget',
      ),
    ).toThrow(BudgetLimitError);
    expect(() => assertWithinBudget('daily', Number.NaN, caps, 'daily budget')).toThrow(
      BudgetLimitError,
    );
  });
});

describe('assertWithinBid', () => {
  it('passes a bid at or below the cap', () => {
    expect(() => assertWithinBid(0.5, caps)).not.toThrow();
    expect(() => assertWithinBid(5, caps)).not.toThrow();
  });

  it('refuses a bid above the cap, naming the limit and its env var', () => {
    const run = () => assertWithinBid(5.01, caps);
    expect(run).toThrow(BudgetLimitError);
    expect(run).toThrow(
      'Refused: bid of 5.01 exceeds the bid cap of 5 set by REDDIT_ADS_MAX_BID. Nothing was sent to Reddit. Raise REDDIT_ADS_MAX_BID to allow it.',
    );
    expect(run).not.toThrow(/BUDGET/);
  });

  it('is independent of the budget caps', () => {
    // 50 is far below both budget caps and still ten times the bid cap.
    expect(() => assertWithinBid(50, caps)).toThrow(BudgetLimitError);
    expect(() => assertWithinBid(50, { maxBid: 50 })).not.toThrow();
  });

  it('refuses everything under a zero cap', () => {
    expect(() => assertWithinBid(0.01, { maxBid: 0 })).toThrow(BudgetLimitError);
  });

  it('fails closed when the cap or the bid is not a usable number', () => {
    for (const maxBid of [Number.NaN, Number.POSITIVE_INFINITY, undefined, '50']) {
      expect(() => assertWithinBid(1, { maxBid: maxBid as unknown as number })).toThrow(
        BudgetLimitError,
      );
    }
    expect(() => assertWithinBid(Number.NaN, caps)).toThrow(BudgetLimitError);
  });
});

describe('resolveConfig write settings', () => {
  beforeEach(() => {
    // Blank values read as unset, so nothing from the developer's shell leaks in.
    for (const name of [
      ENV_ENABLE_WRITES,
      ENV_MAX_DAILY_BUDGET,
      ENV_MAX_LIFETIME_BUDGET,
      ENV_MAX_BID,
      'REDDIT_ADS_SCOPES',
    ]) {
      vi.stubEnv(name, '');
    }
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is read-only by default, with the adsread scope and the default caps', () => {
    const cfg = resolveConfig();
    expect(cfg.writesEnabled).toBe(false);
    expect(cfg.scopes).toEqual(['adsread']);
    expect(cfg.maxDailyBudget).toBe(1000);
    expect(cfg.maxLifetimeBudget).toBe(20000);
    expect(cfg.maxBid).toBe(50);
  });

  it.each(['1', 'true'])('enables writes and adds the adsedit scope for "%s"', (v) => {
    vi.stubEnv(ENV_ENABLE_WRITES, v);
    const cfg = resolveConfig();
    expect(cfg.writesEnabled).toBe(true);
    expect(cfg.scopes).toEqual(['adsread', 'adsedit']);
  });

  it.each(['0', 'false', 'yes', 'on'])('stays read-only for "%s"', (v) => {
    vi.stubEnv(ENV_ENABLE_WRITES, v);
    const cfg = resolveConfig();
    expect(cfg.writesEnabled).toBe(false);
    expect(cfg.scopes).toEqual(['adsread']);
  });

  it('lets REDDIT_ADS_SCOPES override the default scope in both modes', () => {
    vi.stubEnv('REDDIT_ADS_SCOPES', 'adsread,adsconversions');
    expect(resolveConfig().scopes).toEqual(['adsread', 'adsconversions']);
    vi.stubEnv(ENV_ENABLE_WRITES, '1');
    const cfg = resolveConfig();
    expect(cfg.writesEnabled).toBe(true);
    expect(cfg.scopes).toEqual(['adsread', 'adsconversions']);
  });

  it('reads the budget caps from the environment', () => {
    vi.stubEnv(ENV_MAX_DAILY_BUDGET, '50');
    vi.stubEnv(ENV_MAX_LIFETIME_BUDGET, '750.5');
    const cfg = resolveConfig();
    expect(cfg.maxDailyBudget).toBe(50);
    expect(cfg.maxLifetimeBudget).toBe(750.5);
  });

  it('reads the bid cap from the environment', () => {
    vi.stubEnv(ENV_MAX_BID, ' 2.5 ');
    expect(resolveConfig()).toMatchObject({ maxBid: 2.5, maxDailyBudget: 1000 });
    // Like the budget caps, zero is accepted and refuses every bid.
    vi.stubEnv(ENV_MAX_BID, '0');
    expect(resolveConfig().maxBid).toBe(0);
  });

  it.each(['five', '-1', '5 EUR', 'NaN', 'Infinity'])(
    'stops with a ConfigError on the bid cap "%s"',
    (value) => {
      vi.stubEnv(ENV_MAX_BID, value);
      expect(() => resolveConfig()).toThrow(ConfigError);
      expect(() => resolveConfig()).toThrow(/REDDIT_ADS_MAX_BID/);
    },
  );

  it('stops with a ConfigError on an unparsable cap instead of using the default', () => {
    vi.stubEnv(ENV_MAX_DAILY_BUDGET, 'fifty');
    expect(() => resolveConfig()).toThrow(ConfigError);
    expect(() => resolveConfig()).toThrow(/REDDIT_ADS_MAX_DAILY_BUDGET/);
    vi.stubEnv(ENV_MAX_DAILY_BUDGET, '');
    vi.stubEnv(ENV_MAX_LIFETIME_BUDGET, '-5');
    expect(() => resolveConfig()).toThrow(ConfigError);
    expect(() => resolveConfig()).toThrow(/REDDIT_ADS_MAX_LIFETIME_BUDGET/);
  });
});
