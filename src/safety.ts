export const ENV_ENABLE_WRITES = 'REDDIT_ADS_ENABLE_WRITES';
export const ENV_MAX_DAILY_BUDGET = 'REDDIT_ADS_MAX_DAILY_BUDGET';
export const ENV_MAX_LIFETIME_BUDGET = 'REDDIT_ADS_MAX_LIFETIME_BUDGET';
export const ENV_MAX_BID = 'REDDIT_ADS_MAX_BID';

/** Caps in whole units of the account currency. */
export const DEFAULT_MAX_DAILY_BUDGET = 1000;
export const DEFAULT_MAX_LIFETIME_BUDGET = 20000;
export const DEFAULT_MAX_BID = 50;

export const READ_SCOPES = ['adsread'];
export const WRITE_SCOPES = ['adsread', 'adsedit'];

export interface BudgetCaps {
  /** Largest daily ad group budget a tool call may set, in currency units. */
  maxDailyBudget: number;
  /** Largest lifetime budget or campaign spend cap a tool call may set, in currency units. */
  maxLifetimeBudget: number;
  /** Largest bid a tool call may set on an ad group, in currency units. */
  maxBid: number;
}

export type BudgetKind = 'daily' | 'lifetime';

/** Writes are opt-in: only "1" and "true" turn them on. */
export function isWritesEnabled(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  return v === '1' || v === 'true';
}

/** Parses a budget cap from the environment. Returns an error message for an unusable value. */
export function parseBudgetCap(
  name: string,
  value: string | undefined,
  fallback: number,
): { cap: number } | { error: string } {
  if (value === undefined || value.trim() === '') return { cap: fallback };
  const n = Number(value.trim());
  if (!Number.isFinite(n) || n < 0) {
    return {
      error: `${name} must be a non-negative number of currency units, got "${value}".`,
    };
  }
  return { cap: n };
}

export class BudgetLimitError extends Error {
  override name = 'BudgetLimitError';
}

/**
 * Refuses an amount above the configured cap. Called while a request is built,
 * so a refused write never reaches the network.
 */
export function assertWithinBudget(
  kind: BudgetKind,
  amount: number,
  caps: BudgetCaps,
  label: string,
): void {
  const [cap, envName] =
    kind === 'daily'
      ? [caps.maxDailyBudget, ENV_MAX_DAILY_BUDGET]
      : [caps.maxLifetimeBudget, ENV_MAX_LIFETIME_BUDGET];
  // A cap that is not a number must block, not pass, the comparison below.
  if (!(typeof cap === 'number' && Number.isFinite(cap) && amount <= cap)) {
    throw new BudgetLimitError(
      `Refused: ${label} of ${amount} exceeds the ${kind} budget cap of ${cap} set by ${envName}. Nothing was sent to Reddit. Raise ${envName} to allow it.`,
    );
  }
}

/**
 * Refuses a bid above the configured cap, so a slipped decimal point (500 for
 * 0.50) is stopped here. Called while a request is built, like the budget check.
 */
export function assertWithinBid(amount: number, caps: Pick<BudgetCaps, 'maxBid'>): void {
  const cap = caps.maxBid;
  // A cap that is not a number must block, not pass, the comparison below.
  if (!(typeof cap === 'number' && Number.isFinite(cap) && amount <= cap)) {
    throw new BudgetLimitError(
      `Refused: bid of ${amount} exceeds the bid cap of ${cap} set by ${ENV_MAX_BID}. Nothing was sent to Reddit. Raise ${ENV_MAX_BID} to allow it.`,
    );
  }
}

const DAY_MS = 86_400_000;

/**
 * Refuses a lifetime budget whose average per day of the flight is above the
 * daily cap. Without it the daily cap could be sidestepped by putting the
 * whole lifetime cap into a flight of an hour.
 */
export function assertLifetimePace(
  amount: number,
  startMs: number,
  endMs: number,
  caps: BudgetCaps,
  label: string,
): void {
  const days = Math.max(1, Math.ceil((endMs - startMs) / DAY_MS));
  const cap = caps.maxDailyBudget;
  // Compared as a product so no division noise can tip an exact fit over the cap.
  if (!(typeof cap === 'number' && Number.isFinite(cap) && amount <= cap * days)) {
    throw new BudgetLimitError(
      `Refused: ${label} of ${amount} over a flight of ${days} day(s) averages ${Math.round((amount / days) * 100) / 100} per day, above the daily budget cap of ${cap} set by ${ENV_MAX_DAILY_BUDGET}. Nothing was changed on Reddit. Lengthen the flight, lower the budget or raise ${ENV_MAX_DAILY_BUDGET}.`,
    );
  }
}
