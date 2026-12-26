export type Row = Record<string, unknown>;

const MICROS_PER_UNIT = 1_000_000;
const MICROS_PER_CENT = 10_000;

/** Entity fields Reddit stores as microcurrency (1/1,000,000 of the account currency). */
export const ENTITY_MONEY_FIELDS = ['goal_value', 'bid_value', 'spend_cap'] as const;

/**
 * Converts whole currency units to integer microcurrency. Goes through cents so
 * the result is exact (37.5 -> 37500000, 0.07 -> 70000) instead of inheriting
 * the float error of `amount * 1e6`.
 */
export function toMicro(amount: number, label = 'amount'): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error(`${label} must be a finite number, got ${String(amount)}`);
  }
  if (amount < 0) throw new Error(`${label} must not be negative, got ${amount}`);
  const cents = Math.round(amount * 100);
  // amount * 100 is within float noise of an integer exactly when amount has at
  // most two decimal places (19.99 * 100 = 1998.9999999999998). The tolerance
  // also lets through an amount within 1e-8 of a whole cent (1.000000001); it
  // is rounded to that cent, so the error is far below one microcurrency unit.
  if (Math.abs(amount * 100 - cents) > 1e-6) {
    throw new Error(`${label} must have at most 2 decimal places, got ${amount}`);
  }
  const micro = cents * MICROS_PER_CENT;
  if (!Number.isSafeInteger(micro)) throw new Error(`${label} is too large: ${amount}`);
  return micro;
}

/** Converts microcurrency to whole currency units. */
export function fromMicro(micro: number): number {
  return micro / MICROS_PER_UNIT;
}

/**
 * Returns a copy of an entity with a `<field>_amount` sibling in currency units
 * next to each numeric money field. The raw microcurrency fields are untouched.
 */
export function withAmounts(row: Row, fields: readonly string[] = ENTITY_MONEY_FIELDS): Row {
  const out: Row = { ...row };
  for (const field of fields) {
    const v = row[field];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    // goal_value is money only for the spend goal types; a missing goal_type
    // (older objects, patch echoes) is treated as spend.
    if (field === 'goal_value') {
      const goalType = row.goal_type;
      if (typeof goalType === 'string' && !goalType.endsWith('_SPEND')) continue;
    }
    out[`${field}_amount`] = fromMicro(v);
  }
  return out;
}
