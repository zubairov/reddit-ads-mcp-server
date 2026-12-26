import { describe, expect, it } from 'vitest';
import { ENTITY_MONEY_FIELDS, fromMicro, toMicro, withAmounts } from '../src/reddit/money.js';

describe('toMicro', () => {
  it.each([
    [0, 0],
    [0.01, 10_000],
    [0.07, 70_000],
    [0.1, 100_000],
    [0.29, 290_000],
    [0.57, 570_000],
    [1, 1_000_000],
    [1.1, 1_100_000],
    [4.35, 4_350_000],
    [8.2, 8_200_000],
    [19.99, 19_990_000],
    [37.5, 37_500_000],
    [1000, 1_000_000_000],
    [1234.56, 1_234_560_000],
    [20000, 20_000_000_000],
    [999_999.99, 999_999_990_000],
  ])('converts %d to exactly %d', (amount, micro) => {
    const out = toMicro(amount);
    expect(out).toBe(micro);
    expect(Number.isInteger(out)).toBe(true);
  });

  it('is exact for every cent amount up to 1000.00', () => {
    for (let cents = 0; cents <= 100_000; cents++) {
      // The value a JSON client sends for e.g. "19.99": the nearest double.
      const amount = Number((cents / 100).toFixed(2));
      if (toMicro(amount) !== cents * 10_000) {
        throw new Error(`toMicro(${amount}) = ${toMicro(amount)}, want ${cents * 10_000}`);
      }
    }
  });

  it('absorbs binary float drift instead of producing a fractional or off-by-one value', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(toMicro(0.1 + 0.2)).toBe(300_000);
    expect(toMicro(0.7 + 0.1)).toBe(800_000);
    expect(toMicro(1.1 * 3)).toBe(3_300_000);
    // The naive conversion is wrong for these, which is why it must not be used.
    expect(8.2 * 1e6).not.toBe(8_200_000);
    expect(toMicro(8.2)).toBe(8_200_000);
    expect(16.08 * 1e6).not.toBe(16_080_000);
    expect(toMicro(16.08)).toBe(16_080_000);
  });

  it.each([0.001, 0.005, 0.015, 1.005, 1.234, 37.555, 0.999, 12.3456, 999.999])(
    'rejects %d: more than 2 decimal places',
    (amount) => {
      expect(() => toMicro(amount)).toThrow(/at most 2 decimal places/);
    },
  );

  it.each([-0.01, -1, -37.5, Number.NEGATIVE_INFINITY])('rejects negative %d', (amount) => {
    expect(() => toMicro(amount)).toThrow();
  });

  it('says a negative amount is negative', () => {
    expect(() => toMicro(-5)).toThrow(/must not be negative/);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])('rejects %d', (amount) => {
    expect(() => toMicro(amount)).toThrow(/finite number/);
  });

  it.each(['37.5', null, undefined, true, {}, [5]])('rejects the non-number %j', (amount) => {
    expect(() => toMicro(amount as unknown as number)).toThrow(/finite number/);
  });

  it('rejects an amount too large to be an exact integer', () => {
    expect(() => toMicro(1e15)).toThrow(/too large/);
  });

  it('names the argument in the error', () => {
    expect(() => toMicro(-1, 'spend_cap')).toThrow(/^spend_cap /);
    expect(() => toMicro(1.005, 'daily budget')).toThrow(/^daily budget /);
    expect(() => toMicro(Number.NaN, 'bid')).toThrow(/^bid /);
  });
});

describe('fromMicro', () => {
  it('converts microcurrency to currency units', () => {
    expect(fromMicro(37_500_000)).toBe(37.5);
    expect(fromMicro(10_000)).toBe(0.01);
    expect(fromMicro(0)).toBe(0);
    expect(fromMicro(51_036_973)).toBe(51.036973);
  });

  it('round-trips with toMicro', () => {
    for (const amount of [0.01, 0.07, 19.99, 37.5, 1234.56, 20000]) {
      expect(fromMicro(toMicro(amount))).toBe(amount);
    }
  });
});

describe('withAmounts', () => {
  it('adds _amount siblings for goal_value, bid_value and spend_cap', () => {
    expect(ENTITY_MONEY_FIELDS).toEqual(['goal_value', 'bid_value', 'spend_cap']);
    expect(
      withAmounts({
        id: 'ag1',
        goal_type: 'DAILY_SPEND',
        goal_value: 37_500_000,
        bid_value: 450_000,
        spend_cap: 2_000_000_000,
      }),
    ).toEqual({
      id: 'ag1',
      goal_type: 'DAILY_SPEND',
      goal_value: 37_500_000,
      goal_value_amount: 37.5,
      bid_value: 450_000,
      bid_value_amount: 0.45,
      spend_cap: 2_000_000_000,
      spend_cap_amount: 2000,
    });
  });

  it('leaves the raw fields and the input object untouched', () => {
    const row = { id: 'c1', spend_cap: 100_000_000, name: 'x' };
    const copy = { ...row };
    const out = withAmounts(row);
    expect(row).toEqual(copy);
    expect(out).not.toBe(row);
    expect(out.spend_cap).toBe(100_000_000);
  });

  it('adds nothing when a money field is null, missing or not a number', () => {
    const row = { id: 'c1', goal_value: null, bid_value: '450000', objective: 'CLICKS' };
    expect(withAmounts(row)).toEqual(row);
    expect(withAmounts({ spend_cap: Number.NaN })).not.toHaveProperty('spend_cap_amount');
  });

  it('converts a zero amount', () => {
    expect(withAmounts({ spend_cap: 0 })).toEqual({ spend_cap: 0, spend_cap_amount: 0 });
  });

  it('treats goal_value as money for both spend goal types and when goal_type is absent', () => {
    expect(withAmounts({ goal_type: 'LIFETIME_SPEND', goal_value: 5e9 }).goal_value_amount).toBe(
      5000,
    );
    expect(withAmounts({ goal_type: 'DAILY_SPEND', goal_value: 5e6 }).goal_value_amount).toBe(5);
    expect(withAmounts({ goal_value: 5e6 }).goal_value_amount).toBe(5);
    expect(withAmounts({ goal_type: null, goal_value: 5e6 }).goal_value_amount).toBe(5);
  });

  it('does not present a non-monetary goal_value as money', () => {
    const out = withAmounts({ goal_type: 'PERCENTAGE', goal_value: 75, bid_value: 500_000 });
    expect(out).not.toHaveProperty('goal_value_amount');
    expect(out.goal_value).toBe(75);
    expect(out.bid_value_amount).toBe(0.5);
  });

  it('converts only the listed fields when a field list is given', () => {
    expect(
      withAmounts({ billable_amount: 12_340_000, credit_limit: 9_000_000, spend_cap: 1e6 }, [
        'billable_amount',
      ]),
    ).toEqual({
      billable_amount: 12_340_000,
      billable_amount_amount: 12.34,
      credit_limit: 9_000_000,
      spend_cap: 1e6,
    });
  });
});
