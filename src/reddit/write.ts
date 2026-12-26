import {
  assertLifetimePace,
  assertWithinBid,
  assertWithinBudget,
  type BudgetCaps,
  type BudgetKind,
} from '../safety.js';
import { isoTime } from './api.js';
import { pathId, type RedditHttpClient } from './http.js';
import { fromMicro, type Row, toMicro, withAmounts } from './money.js';
import { buildTargeting, type Targeting } from './targeting.js';

// Enum values below are copied from the v3 OpenAPI schemas campaign_create
// (manual), campaign_patch, ad_group_create (manual), ad_group_patch, ad_patch.

export const CAMPAIGN_OBJECTIVES = [
  'APP_INSTALLS',
  'BRAND_AWARENESS',
  'CATALOG_SALES',
  'CLICKS',
  'CONVERSIONS',
  'IMPRESSIONS',
  'LEAD_GENERATION',
  'SALES',
  'VIDEO_VIEWABLE_IMPRESSIONS',
] as const;

/** `configured_status` values shared by campaigns, ad groups and ads. */
export const CONFIGURED_STATUSES = ['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED'] as const;
/** The statuses that can be undone; ARCHIVED and DELETED go through set_status only. */
export const RUN_STATUSES = ['ACTIVE', 'PAUSED'] as const;

export const BID_STRATEGIES = [
  'BIDLESS',
  'MANUAL_BIDDING',
  'MAXIMIZE_VOLUME',
  'TARGET_CPX',
] as const;
export const BID_TYPES = ['CPC', 'CPM', 'CPV', 'CPV6', 'CPV15'] as const;

export const OPTIMIZATION_GOALS = [
  'ADD_TO_CART',
  'ADD_TO_WISHLIST',
  'CLICKS',
  'LEAD',
  'PAGE_VISIT',
  'PURCHASE',
  'SEARCH',
  'SIGN_UP',
  'VIEW_CONTENT',
  'MOBILE_CONVERSION_INSTALL',
  'MOBILE_CONVERSION_SIGN_UP',
  'MOBILE_CONVERSION_ADD_PAYMENT_INFO',
  'MOBILE_CONVERSION_ADD_TO_CART',
  'MOBILE_CONVERSION_PURCHASE',
  'MOBILE_CONVERSION_LEVEL_ACHIEVED',
  'MOBILE_CONVERSION_START_TRIAL',
  'MOBILE_CONVERSION_SUBSCRIBE',
  'MOBILE_CONVERSION_FIRST_TIME_PURCHASE',
  'LANDING_PAGE_VISIT',
  'VIDEO_VIEW_6S',
  'VIDEO_VIEW_15S',
] as const;

export const VIEW_THROUGH_CONVERSION_TYPES = [
  'SEVEN_DAY_CLICKS',
  'SEVEN_DAY_CLICKS_ONE_DAY_VIEW',
] as const;

export const BUDGET_TYPES = ['daily', 'lifetime'] as const;
export const ENTITIES = ['campaign', 'ad_group', 'ad'] as const;

export type CampaignObjective = (typeof CAMPAIGN_OBJECTIVES)[number];
export type ConfiguredStatus = (typeof CONFIGURED_STATUSES)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];
export type BidStrategy = (typeof BID_STRATEGIES)[number];
export type BidType = (typeof BID_TYPES)[number];
export type OptimizationGoal = (typeof OPTIMIZATION_GOALS)[number];
export type ViewThroughConversionType = (typeof VIEW_THROUGH_CONVERSION_TYPES)[number];
export type BudgetType = (typeof BUDGET_TYPES)[number];
export type Entity = (typeof ENTITIES)[number];

const GOAL_TYPE: Record<BudgetType, string> = {
  daily: 'DAILY_SPEND',
  lifetime: 'LIFETIME_SPEND',
};

const ENTITY_PATH: Record<Entity, string> = {
  campaign: 'campaigns',
  ad_group: 'ad_groups',
  ad: 'ads',
};

/** One fully built write: exactly what is sent, and what dry_run returns. */
export interface WriteRequest {
  method: 'POST' | 'PATCH';
  /** Path under the API base URL. */
  path: string;
  body: { data: Row };
}

export interface CreateCampaignArgs {
  accountId: string;
  name: string;
  objective: CampaignObjective;
  fundingInstrumentId?: string;
  /** Lifetime spend cap in currency units. */
  spendCap?: number;
  status?: RunStatus;
}

export interface UpdateCampaignArgs {
  campaignId: string;
  name?: string;
  spendCap?: number;
  status?: RunStatus;
}

export interface CreateAdGroupArgs {
  accountId: string;
  campaignId: string;
  name: string;
  budgetType: BudgetType;
  /** Budget in currency units: per day for `daily`, in total for `lifetime`. */
  budget: number;
  bidStrategy: BidStrategy;
  bidType: BidType;
  /** Bid in currency units. */
  bid?: number;
  optimizationGoal?: OptimizationGoal;
  startTime?: string;
  endTime?: string;
  targeting?: Targeting;
  conversionPixelId?: string;
  /** Product set of a CATALOG_SALES ad group. */
  productSetId?: string;
  viewThroughConversionType?: ViewThroughConversionType;
  /** App Store or Google Play id of an APP_INSTALLS ad group. */
  appId?: string;
  status?: RunStatus;
}

export interface UpdateAdGroupArgs {
  adGroupId: string;
  name?: string;
  status?: RunStatus;
  startTime?: string;
  /** `null` clears the end time so the ad group runs continuously. */
  endTime?: string | null;
  bid?: number;
  targeting?: Targeting;
}

export interface UpdateAdGroupBudgetArgs {
  adGroupId: string;
  budget: number;
  /** Which cap applies. When omitted the caller must resolve it from the ad group. */
  budgetType?: BudgetType;
}

export interface SetStatusArgs {
  entity: Entity;
  id: string;
  status: ConfiguredStatus;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${label} must be one of ${allowed.join(', ')}; got "${value}"`);
  }
  return value as T;
}

/** The v3 schemas bound entity names to 3..500 characters. */
function entityName(value: string): string {
  const name = value.trim();
  if (name.length < 3 || name.length > 500) {
    throw new Error(`name must be 3 to 500 characters, got ${name.length}`);
  }
  return name;
}

function positiveMicro(amount: number, label: string): number {
  const micro = toMicro(amount, label);
  if (micro === 0) throw new Error(`${label} must be greater than 0`);
  return micro;
}

/** Validates a budget against its cap and returns it in microcurrency. */
function budgetMicro(kind: BudgetKind, amount: number, caps: BudgetCaps, label: string): number {
  const micro = positiveMicro(amount, label);
  assertWithinBudget(kind, amount, caps, label);
  return micro;
}

/** Validates a bid against the bid cap and returns it in microcurrency. */
function bidMicro(amount: number, caps: BudgetCaps): number {
  const micro = positiveMicro(amount, 'bid');
  assertWithinBid(amount, caps);
  return micro;
}

function requireChange(data: Row, what: string): void {
  if (Object.keys(data).length === 0) throw new Error(`Nothing to update: give at least ${what}`);
}

/** POST /ad_accounts/{id}/campaigns, schema ManualCampaignCreate. */
export function buildCreateCampaignRequest(
  args: CreateCampaignArgs,
  caps: BudgetCaps,
): WriteRequest {
  const data: Row = {
    name: entityName(args.name),
    objective: oneOf(args.objective, CAMPAIGN_OBJECTIVES, 'objective'),
    configured_status: oneOf(args.status ?? 'PAUSED', RUN_STATUSES, 'status'),
  };
  if (args.fundingInstrumentId) data.funding_instrument_id = args.fundingInstrumentId;
  if (args.spendCap !== undefined) {
    data.spend_cap = budgetMicro('lifetime', args.spendCap, caps, 'spend_cap');
  }
  return {
    method: 'POST',
    path: `/ad_accounts/${pathId(args.accountId, 'account_id')}/campaigns`,
    body: { data },
  };
}

/** PATCH /campaigns/{id}, schema CampaignPatch. */
export function buildUpdateCampaignRequest(
  args: UpdateCampaignArgs,
  caps: BudgetCaps,
): WriteRequest {
  const data: Row = {};
  if (args.name !== undefined) data.name = entityName(args.name);
  if (args.spendCap !== undefined) {
    data.spend_cap = budgetMicro('lifetime', args.spendCap, caps, 'spend_cap');
  }
  if (args.status !== undefined)
    data.configured_status = oneOf(args.status, RUN_STATUSES, 'status');
  requireChange(data, 'one of name, spend_cap, status');
  return {
    method: 'PATCH',
    path: `/campaigns/${pathId(args.campaignId, 'campaign_id')}`,
    body: { data },
  };
}

/** POST /ad_accounts/{id}/ad_groups, schema ManualAdGroupCreate. */
export function buildCreateAdGroupRequest(args: CreateAdGroupArgs, caps: BudgetCaps): WriteRequest {
  const budgetType = oneOf(args.budgetType, BUDGET_TYPES, 'budget_type');
  const bidStrategy = oneOf(args.bidStrategy, BID_STRATEGIES, 'bid_strategy');
  const data: Row = {
    campaign_id: args.campaignId,
    name: entityName(args.name),
    configured_status: oneOf(args.status ?? 'PAUSED', RUN_STATUSES, 'status'),
    bid_strategy: bidStrategy,
    bid_type: oneOf(args.bidType, BID_TYPES, 'bid_type'),
    goal_type: GOAL_TYPE[budgetType],
    goal_value: budgetMicro(budgetType, args.budget, caps, `${budgetType} budget`),
  };
  pathId(args.campaignId, 'campaign_id');

  if (bidStrategy === 'BIDLESS') {
    if (args.bid !== undefined) {
      throw new Error('bid must be omitted when bid_strategy is BIDLESS (Reddit sets the bid)');
    }
  } else if (args.bid !== undefined) {
    data.bid_value = bidMicro(args.bid, caps);
  } else if (bidStrategy !== 'MAXIMIZE_VOLUME') {
    throw new Error(`bid is required when bid_strategy is ${bidStrategy}`);
  }

  if (args.optimizationGoal !== undefined) {
    data.optimization_goal = oneOf(args.optimizationGoal, OPTIMIZATION_GOALS, 'optimization_goal');
  }
  if (args.startTime !== undefined) data.start_time = isoTime(args.startTime, 'start_time');
  if (args.endTime !== undefined) {
    data.end_time = isoTime(args.endTime, 'end_time');
    // "start_time: Required if end_time is set" (v3 ad group schema).
    if (args.startTime === undefined)
      throw new Error('start_time is required when end_time is set');
    if (Date.parse(args.endTime) <= Date.parse(args.startTime)) {
      throw new Error('end_time must be after start_time');
    }
    if (budgetType === 'lifetime') {
      assertLifetimePace(
        args.budget,
        Date.parse(args.startTime),
        Date.parse(args.endTime),
        caps,
        'lifetime budget',
      );
    }
  } else if (budgetType === 'lifetime') {
    // Without an end there is no period to spread a lifetime budget over.
    throw new Error('end_time (and start_time) is required for a lifetime budget');
  }
  if (args.targeting !== undefined) data.targeting = buildTargeting(args.targeting);
  if (args.conversionPixelId) data.conversion_pixel_id = args.conversionPixelId;
  if (args.productSetId) data.product_set_id = args.productSetId;
  if (args.viewThroughConversionType !== undefined) {
    data.view_through_conversion_type = oneOf(
      args.viewThroughConversionType,
      VIEW_THROUGH_CONVERSION_TYPES,
      'view_through_conversion_type',
    );
  }
  if (args.appId) data.app_id = args.appId;

  return {
    method: 'POST',
    path: `/ad_accounts/${pathId(args.accountId, 'account_id')}/ad_groups`,
    body: { data },
  };
}

/** PATCH /ad_groups/{id}, schema AdGroupPatch. Budget changes go through the budget builder. */
export function buildUpdateAdGroupRequest(args: UpdateAdGroupArgs, caps: BudgetCaps): WriteRequest {
  const data: Row = {};
  if (args.name !== undefined) data.name = entityName(args.name);
  if (args.status !== undefined)
    data.configured_status = oneOf(args.status, RUN_STATUSES, 'status');
  if (args.startTime !== undefined) data.start_time = isoTime(args.startTime, 'start_time');
  if (args.endTime !== undefined) {
    data.end_time = args.endTime === null ? null : isoTime(args.endTime, 'end_time');
  }
  if (
    typeof args.startTime === 'string' &&
    typeof args.endTime === 'string' &&
    Date.parse(args.endTime) <= Date.parse(args.startTime)
  ) {
    throw new Error('end_time must be after start_time');
  }
  if (args.bid !== undefined) data.bid_value = bidMicro(args.bid, caps);
  if (args.targeting !== undefined) data.targeting = buildTargeting(args.targeting);
  requireChange(data, 'one of name, status, start_time, end_time, bid, targeting');
  return {
    method: 'PATCH',
    path: `/ad_groups/${pathId(args.adGroupId, 'ad_group_id')}`,
    body: { data },
  };
}

/**
 * PATCH /ad_groups/{id} with only `goal_value`. AdGroupPatch has no `goal_type`,
 * so the budget type of an existing ad group cannot be changed: `budgetType`
 * only selects the cap. With no `budgetType` the only check possible without
 * knowing the ad group is made: the larger of the two caps, which no budget of
 * either type may exceed. The caller is expected to resolve the real type.
 */
export function buildUpdateAdGroupBudgetRequest(
  args: UpdateAdGroupBudgetArgs,
  caps: BudgetCaps,
): WriteRequest {
  const kind: BudgetKind =
    args.budgetType === undefined
      ? widestCapKind(caps)
      : oneOf(args.budgetType, BUDGET_TYPES, 'budget_type');
  const label = args.budgetType === undefined ? 'budget' : `${kind} budget`;
  return {
    method: 'PATCH',
    path: `/ad_groups/${pathId(args.adGroupId, 'ad_group_id')}`,
    body: { data: { goal_value: budgetMicro(kind, args.budget, caps, label) } },
  };
}

/** The budget kind with the larger cap (normally lifetime, unless the operator set it lower). */
export function widestCapKind(caps: BudgetCaps): BudgetKind {
  return caps.maxDailyBudget > caps.maxLifetimeBudget ? 'daily' : 'lifetime';
}

/** PATCH /{campaigns|ad_groups|ads}/{id} with only `configured_status`. */
export function buildSetStatusRequest(args: SetStatusArgs): WriteRequest {
  const entity = oneOf(args.entity, ENTITIES, 'entity');
  return {
    method: 'PATCH',
    path: `/${ENTITY_PATH[entity]}/${pathId(args.id, 'id')}`,
    body: { data: { configured_status: oneOf(args.status, CONFIGURED_STATUSES, 'status') } },
  };
}

/** Maps an ad group's `goal_type` to the budget kind whose cap applies. */
export function budgetKindOfGoalType(goalType: unknown): BudgetType | undefined {
  if (goalType === 'DAILY_SPEND') return 'daily';
  if (goalType === 'LIFETIME_SPEND') return 'lifetime';
  return undefined;
}

const parseTime = (value: unknown): number =>
  typeof value === 'string' ? Date.parse(value) : Number.NaN;

export class RedditAdsWriteApi {
  constructor(private readonly http: RedditHttpClient) {}

  private async readAdGroup(adGroupId: string): Promise<Row> {
    const { data } = await this.http.request<Row>(
      'GET',
      `/ad_groups/${pathId(adGroupId, 'ad_group_id')}`,
    );
    return data ?? {};
  }

  private static budgetType(adGroup: Row, adGroupId: string, claimed?: BudgetType): BudgetType {
    const actual = budgetKindOfGoalType(adGroup.goal_type);
    if (!actual) {
      throw new Error(
        `Refused: ad group ${adGroupId} has goal_type ${JSON.stringify(adGroup.goal_type ?? null)}, not a daily or lifetime budget of its own (its campaign may use campaign budget optimization). Nothing was changed.`,
      );
    }
    if (claimed && claimed !== actual) {
      throw new Error(
        `Refused: budget_type is "${claimed}" but ad group ${adGroupId} has a ${actual} budget (goal_type ${String(adGroup.goal_type)}). Reddit cannot change the budget type of an existing ad group. Nothing was changed.`,
      );
    }
    return actual;
  }

  /**
   * Reads the ad group to learn which budget it has, so the right cap is applied
   * and a "lifetime" amount is never written into a daily budget (or the other
   * way round). Refuses when the type is unknown or differs from the claimed one.
   */
  async resolveBudgetType(adGroupId: string, claimed?: BudgetType): Promise<BudgetType> {
    return RedditAdsWriteApi.budgetType(await this.readAdGroup(adGroupId), adGroupId, claimed);
  }

  /**
   * The read-then-check step of a budget change: resolves the real budget type
   * (as resolveBudgetType) and, for a lifetime budget with a known flight, also
   * holds the new amount to the daily cap on average.
   */
  async checkBudgetChange(
    adGroupId: string,
    budget: number,
    claimed: BudgetType | undefined,
    caps: BudgetCaps,
  ): Promise<BudgetType> {
    const adGroup = await this.readAdGroup(adGroupId);
    const actual = RedditAdsWriteApi.budgetType(adGroup, adGroupId, claimed);
    const start = parseTime(adGroup.start_time);
    const end = parseTime(adGroup.end_time);
    if (actual === 'lifetime' && end > start) {
      assertLifetimePace(budget, start, end, caps, 'lifetime budget');
    }
    return actual;
  }

  /**
   * Guards a schedule change. Shortening the flight of a lifetime-budget ad
   * group raises its daily spend just as a budget increase does, so when
   * start_time or end_time changes the ad group is read and its existing
   * lifetime budget is held to the daily cap over the new flight. Returns
   * whether the ad group had to be read.
   */
  async checkScheduleChange(args: UpdateAdGroupArgs, caps: BudgetCaps): Promise<boolean> {
    if (typeof args.startTime !== 'string' && typeof args.endTime !== 'string') return false;
    const adGroup = await this.readAdGroup(args.adGroupId);
    const budget = adGroup.goal_value;
    if (adGroup.goal_type !== 'LIFETIME_SPEND' || typeof budget !== 'number') return true;
    const start = parseTime(args.startTime ?? adGroup.start_time);
    const end = parseTime(args.endTime === undefined ? adGroup.end_time : args.endTime);
    if (end > start) {
      assertLifetimePace(fromMicro(budget), start, end, caps, 'lifetime budget');
    }
    return true;
  }

  /** Sends a built request and returns the entity Reddit answers with, plus `_amount` siblings. */
  async send(req: WriteRequest): Promise<Row> {
    const { data } = await this.http.request<Row>(req.method, req.path, {
      body: req.body,
      // A PATCH sets absolute values and is safe to replay; a create is not.
      idempotent: req.method === 'PATCH',
    });
    return withAmounts(data ?? {});
  }
}
