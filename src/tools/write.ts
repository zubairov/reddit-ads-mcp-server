import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { TokenManager } from '../auth/tokens.js';
import type { ResolvedConfig } from '../config.js';
import { RedditApiError, resolveApiUrl } from '../reddit/http.js';
import type { Row } from '../reddit/money.js';
import {
  BID_STRATEGIES,
  BID_TYPES,
  type BidStrategy,
  type BidType,
  BUDGET_TYPES,
  type BudgetType,
  buildCreateAdGroupRequest,
  buildCreateCampaignRequest,
  buildSetStatusRequest,
  buildUpdateAdGroupBudgetRequest,
  buildUpdateAdGroupRequest,
  buildUpdateCampaignRequest,
  CAMPAIGN_OBJECTIVES,
  type CampaignObjective,
  CONFIGURED_STATUSES,
  type ConfiguredStatus,
  ENTITIES,
  type Entity,
  OPTIMIZATION_GOALS,
  type OptimizationGoal,
  type RedditAdsWriteApi,
  RUN_STATUSES,
  type RunStatus,
  VIEW_THROUGH_CONVERSION_TYPES,
  type ViewThroughConversionType,
  type WriteRequest,
  widestCapKind,
} from '../reddit/write.js';
import {
  ENV_ENABLE_WRITES,
  ENV_MAX_BID,
  ENV_MAX_DAILY_BUDGET,
  ENV_MAX_LIFETIME_BUDGET,
} from '../safety.js';
import { AccountId, accountResolver, IsoTime, safe, TargetingSchema } from './shared.js';

const CREATE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const UPDATE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const STATUS_CHANGE = { ...UPDATE, destructiveHint: true };

const DryRun = z
  .boolean()
  .optional()
  .describe(
    'When true, validate and return the exact HTTP request (method, url, JSON body) without sending anything to Reddit. Default false.',
  );

const Name = z.string().min(3).max(500).describe('Name, 3 to 500 characters');

const CreateStatus = z
  .enum(RUN_STATUSES)
  .optional()
  .describe('Default PAUSED. Pass ACTIVE only when the user explicitly wants it live on creation.');

const UpdateStatus = z
  .enum(RUN_STATUSES)
  .optional()
  .describe('ACTIVE or PAUSED. To archive or delete use reddit_ads_set_status.');

const Money = (what: string) =>
  z
    .number()
    .positive()
    .describe(
      `${what}, in whole units of the account currency with at most 2 decimals (37.5 means 37.50). Not microcurrency.`,
    );

type TargetingInput = z.infer<typeof TargetingSchema>;

export function registerWriteTools(
  server: McpServer,
  cfg: ResolvedConfig,
  tokens: TokenManager,
  writeApi: RedditAdsWriteApi,
): void {
  // Second gate behind the one in registerTools: this module never registers a
  // write tool for a config that did not opt in.
  if (cfg.writesEnabled !== true) {
    throw new Error(`Write tools need ${ENV_ENABLE_WRITES}=1`);
  }
  const account = accountResolver(cfg);

  /** Adds the likely cause to a permission error when the token lacks the edit scope. */
  const explain = (err: unknown): unknown => {
    const scopes = tokens.scopes;
    if (
      err instanceof RedditApiError &&
      (err.status === 401 || err.status === 403) &&
      scopes !== undefined &&
      !scopes.split(/[\s,]+/).includes('adsedit')
    ) {
      return new Error(
        `${err.message}\nThe stored login has scopes "${scopes}", without "adsedit". Run "reddit-ads-mcp-server login" again with ${ENV_ENABLE_WRITES}=1 so the edit scope is granted.`,
      );
    }
    return err;
  };

  /** Returns the built request for a dry run, otherwise sends it and returns Reddit's entity. */
  const run = async (
    key: Entity,
    req: WriteRequest,
    dryRun: boolean | undefined,
    notes: string[] = [],
  ): Promise<Row> => {
    // The same resolver the HTTP client uses, so a preview is the URL that is sent.
    const request = {
      method: req.method,
      url: resolveApiUrl(cfg.apiBaseUrl, req.path),
      body: req.body,
    };
    if (dryRun === true) {
      return {
        dry_run: true,
        sent: false,
        request,
        ...(notes.length > 0 ? { notes } : {}),
      };
    }
    try {
      const entity = await writeApi.send(req);
      return {
        dry_run: false,
        sent: true,
        request,
        [key]: entity,
        ...(notes.length > 0 ? { notes } : {}),
      };
    } catch (err) {
      throw explain(err);
    }
  };

  const caps = `Budget caps: ${cfg.maxDailyBudget} per day (${ENV_MAX_DAILY_BUDGET}) and ${cfg.maxLifetimeBudget} lifetime (${ENV_MAX_LIFETIME_BUDGET}), in account currency; a call above a cap is refused before anything is sent. A lifetime budget must also average at most the daily cap per day of its flight.`;
  const bidCap = `Bid cap: a bid above ${cfg.maxBid} (${ENV_MAX_BID}), in account currency, is refused before anything is sent.`;
  const strict = 'Unknown arguments are rejected, so a misspelled dry_run can never send.';

  server.registerTool(
    'reddit_ads_create_campaign',
    {
      description: [
        'Create a campaign in an ad account. It is created PAUSED unless status is ACTIVE.',
        'A campaign holds the objective and an optional lifetime spend cap; budgets, bids, schedule and targeting live on its ad groups (reddit_ads_create_ad_group).',
        'Campaign budget optimization and Reddit Max campaigns are not supported.',
        caps,
        'Use dry_run to preview the request.',
        strict,
      ].join(' '),
      inputSchema: z.strictObject({
        account_id: AccountId,
        name: Name,
        objective: z.enum(CAMPAIGN_OBJECTIVES).describe('Campaign objective. Cannot be changed.'),
        funding_instrument_id: z
          .string()
          .min(1)
          .optional()
          .describe('Payment source, from reddit_ads_list_funding_instruments.'),
        spend_cap: Money(
          'Lifetime spend cap of the campaign. Reddit enforces its own minimum and rejects lower values with HTTP 400 (100 on a EUR account, observed 2026-12-26)',
        ).optional(),
        status: CreateStatus,
        dry_run: DryRun,
      }),
      annotations: CREATE,
    },
    safe(
      async (a: {
        account_id?: string;
        name: string;
        objective: CampaignObjective;
        funding_instrument_id?: string;
        spend_cap?: number;
        status?: RunStatus;
        dry_run?: boolean;
      }) =>
        run(
          'campaign',
          buildCreateCampaignRequest(
            {
              accountId: account(a.account_id),
              name: a.name,
              objective: a.objective,
              fundingInstrumentId: a.funding_instrument_id,
              spendCap: a.spend_cap,
              status: a.status,
            },
            cfg,
          ),
          a.dry_run,
        ),
    ),
  );

  server.registerTool(
    'reddit_ads_update_campaign',
    {
      description: [
        'Update a campaign: rename it, set its lifetime spend cap, or pause/activate it. Only the given fields change.',
        caps,
        'Use dry_run to preview the request.',
        strict,
      ].join(' '),
      inputSchema: z.strictObject({
        campaign_id: z.string().min(1).describe('Campaign id'),
        name: Name.optional(),
        spend_cap: Money(
          'New lifetime spend cap of the campaign. Reddit enforces its own minimum and rejects lower values with HTTP 400 (100 on a EUR account, observed 2026-12-26)',
        ).optional(),
        status: UpdateStatus,
        dry_run: DryRun,
      }),
      annotations: UPDATE,
    },
    safe(
      async (a: {
        campaign_id: string;
        name?: string;
        spend_cap?: number;
        status?: RunStatus;
        dry_run?: boolean;
      }) =>
        run(
          'campaign',
          buildUpdateCampaignRequest(
            { campaignId: a.campaign_id, name: a.name, spendCap: a.spend_cap, status: a.status },
            cfg,
          ),
          a.dry_run,
        ),
    ),
  );

  server.registerTool(
    'reddit_ads_create_ad_group',
    {
      description: [
        'Create an ad group in a campaign, with its budget, bidding, schedule and targeting. It is created PAUSED unless status is ACTIVE.',
        'budget is per day for budget_type "daily" and in total for "lifetime" (a lifetime budget needs start_time and end_time).',
        'bid is required for MANUAL_BIDDING and TARGET_CPX, optional for MAXIMIZE_VOLUME (a cost cap) and must be omitted for BIDLESS. reddit_ads_get_bid_suggestion gives a sensible range.',
        'CATALOG_SALES campaigns need product_set_id (and view_through_conversion_type SEVEN_DAY_CLICKS_ONE_DAY_VIEW when optimizing for PURCHASE); APP_INSTALLS campaigns use app_id.',
        'Ads (creatives) cannot be created with this server; add them in Reddit Ads Manager.',
        caps,
        bidCap,
        'Use dry_run to preview the request.',
        strict,
      ].join(' '),
      inputSchema: z.strictObject({
        account_id: AccountId,
        campaign_id: z.string().min(1).describe('Campaign the ad group belongs to'),
        name: Name,
        budget_type: z.enum(BUDGET_TYPES).describe('daily = per day, lifetime = total'),
        budget: Money('Ad group budget'),
        bid_strategy: z
          .enum(BID_STRATEGIES)
          .describe(
            'BIDLESS: Reddit maximizes results within the budget, no bid. MAXIMIZE_VOLUME: maximize volume, bid is an optional cost cap. TARGET_CPX: bid is the target cost per action. MANUAL_BIDDING: bid is your fixed bid.',
          ),
        bid_type: z
          .enum(BID_TYPES)
          .describe(
            'What a bid pays for: CPC (click), CPM (1000 impressions), CPV/CPV6/CPV15 (video view). Must fit the campaign objective.',
          ),
        bid: Money('Bid per bid_type event').optional(),
        optimization_goal: z
          .enum(OPTIMIZATION_GOALS)
          .optional()
          .describe(
            'Event to optimize for. Needed for conversion, video view, catalog sales and app install campaigns. Cannot be changed later.',
          ),
        start_time: IsoTime.optional().describe(
          'When delivery starts, ISO 8601 with time zone. Omit to start today. Required when end_time is set.',
        ),
        end_time: IsoTime.optional().describe(
          'When delivery stops, ISO 8601 with time zone. Omit to run continuously (daily budgets only).',
        ),
        targeting: TargetingSchema.optional().describe(
          'Who sees the ads. Reddit normally needs at least geolocations.',
        ),
        conversion_pixel_id: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Reddit Pixel id. Reddit documents it as required for all new ad groups since 2026-07-13.',
          ),
        product_set_id: z
          .string()
          .min(1)
          .optional()
          .describe('Product set id (a UUID). Reddit requires it for CATALOG_SALES ad groups.'),
        view_through_conversion_type: z
          .enum(VIEW_THROUGH_CONVERSION_TYPES)
          .optional()
          .describe(
            'Conversion attribution window. SEVEN_DAY_CLICKS_ONE_DAY_VIEW is required for CATALOG_SALES with the PURCHASE optimization goal. Omit to inherit from the campaign.',
          ),
        app_id: z
          .string()
          .min(1)
          .optional()
          .describe('Apple App Store or Google Play app id, for APP_INSTALLS campaigns.'),
        status: CreateStatus,
        dry_run: DryRun,
      }),
      annotations: CREATE,
    },
    safe(
      async (a: {
        account_id?: string;
        campaign_id: string;
        name: string;
        budget_type: BudgetType;
        budget: number;
        bid_strategy: BidStrategy;
        bid_type: BidType;
        bid?: number;
        optimization_goal?: OptimizationGoal;
        start_time?: string;
        end_time?: string;
        targeting?: TargetingInput;
        conversion_pixel_id?: string;
        product_set_id?: string;
        view_through_conversion_type?: ViewThroughConversionType;
        app_id?: string;
        status?: RunStatus;
        dry_run?: boolean;
      }) =>
        run(
          'ad_group',
          buildCreateAdGroupRequest(
            {
              accountId: account(a.account_id),
              campaignId: a.campaign_id,
              name: a.name,
              budgetType: a.budget_type,
              budget: a.budget,
              bidStrategy: a.bid_strategy,
              bidType: a.bid_type,
              bid: a.bid,
              optimizationGoal: a.optimization_goal,
              startTime: a.start_time,
              endTime: a.end_time,
              targeting: a.targeting,
              conversionPixelId: a.conversion_pixel_id,
              productSetId: a.product_set_id,
              viewThroughConversionType: a.view_through_conversion_type,
              appId: a.app_id,
              status: a.status,
            },
            cfg,
          ),
          a.dry_run,
        ),
    ),
  );

  server.registerTool(
    'reddit_ads_update_ad_group',
    {
      description: [
        'Update an ad group: name, pause/activate, schedule, bid or targeting. Only the given top-level fields change.',
        'targeting is sent as one object: give the complete targeting you want, not only the part that differs (read the current one with reddit_ads_get_ad_group).',
        'When start_time or end_time changes, the ad group is read first: a lifetime budget must still average at most the daily cap over the new flight, otherwise the call is refused.',
        bidCap,
        'To change the budget use reddit_ads_update_ad_group_budget. Use dry_run to preview the request (a dry run reads nothing, so it cannot make that check).',
        strict,
      ].join(' '),
      inputSchema: z.strictObject({
        ad_group_id: z.string().min(1).describe('Ad group id'),
        name: Name.optional(),
        status: UpdateStatus,
        start_time: IsoTime.optional().describe('New start, ISO 8601 with time zone'),
        end_time: IsoTime.nullable()
          .optional()
          .describe('New end, ISO 8601 with time zone. null removes the end date.'),
        bid: Money('New bid').optional(),
        targeting: TargetingSchema.optional().describe(
          'The complete new targeting. It replaces the current one as a whole.',
        ),
        dry_run: DryRun,
      }),
      annotations: UPDATE,
    },
    safe(
      async (a: {
        ad_group_id: string;
        name?: string;
        status?: RunStatus;
        start_time?: string;
        end_time?: string | null;
        bid?: number;
        targeting?: TargetingInput;
        dry_run?: boolean;
      }) => {
        const args = {
          adGroupId: a.ad_group_id,
          name: a.name,
          status: a.status,
          startTime: a.start_time,
          endTime: a.end_time,
          bid: a.bid,
          targeting: a.targeting,
        };
        const req = buildUpdateAdGroupRequest(args, cfg);
        const changesSchedule = typeof a.start_time === 'string' || typeof a.end_time === 'string';
        if (a.dry_run === true) {
          const notes = changesSchedule
            ? [
                `A real call first reads the ad group; if it has a lifetime budget, that budget must average at most the daily cap (${cfg.maxDailyBudget}) over the new flight, otherwise it is refused.`,
              ]
            : [];
          return run('ad_group', req, true, notes);
        }
        try {
          await writeApi.checkScheduleChange(args, cfg);
        } catch (err) {
          throw explain(err);
        }
        return run('ad_group', req, false);
      },
    ),
  );

  server.registerTool(
    'reddit_ads_update_ad_group_budget',
    {
      description: [
        'Set the budget of an ad group. The amount is per day for a daily-budget ad group and the total for a lifetime-budget one.',
        'The budget type of an existing ad group cannot be changed. Before sending, the ad group is read to confirm its type, so the matching cap applies; if budget_type is given and does not match, the call is refused.',
        caps,
        'With dry_run nothing is read or sent; pass budget_type to have the right cap checked.',
        strict,
      ].join(' '),
      inputSchema: z.strictObject({
        ad_group_id: z.string().min(1).describe('Ad group id'),
        budget: Money('New budget'),
        budget_type: z
          .enum(BUDGET_TYPES)
          .optional()
          .describe(
            'The budget type you expect the ad group to have (see goal_type in reddit_ads_get_ad_group). A safety check, not a way to change it.',
          ),
        dry_run: DryRun,
      }),
      annotations: UPDATE,
    },
    safe(
      async (a: {
        ad_group_id: string;
        budget: number;
        budget_type?: BudgetType;
        dry_run?: boolean;
      }) => {
        if (a.dry_run === true) {
          const req = buildUpdateAdGroupBudgetRequest(
            { adGroupId: a.ad_group_id, budget: a.budget, budgetType: a.budget_type },
            cfg,
          );
          const notes =
            a.budget_type === undefined
              ? [
                  `budget_type was not given, so only the larger cap (the ${widestCapKind(cfg)} one) was checked. A real call reads the ad group and applies the cap of its real budget type: ${cfg.maxDailyBudget} daily, ${cfg.maxLifetimeBudget} lifetime.`,
                ]
              : [
                  `A real call first reads the ad group and refuses if its budget type differs from budget_type, or if a lifetime budget would average more than the daily cap (${cfg.maxDailyBudget}) over its flight.`,
                ];
          return run('ad_group', req, true, notes);
        }
        // Validate the amount before any network call: against the cap of the
        // claimed type, or the larger cap when no type was given.
        buildUpdateAdGroupBudgetRequest(
          { adGroupId: a.ad_group_id, budget: a.budget, budgetType: a.budget_type },
          cfg,
        );
        let budgetType: BudgetType;
        try {
          budgetType = await writeApi.checkBudgetChange(
            a.ad_group_id,
            a.budget,
            a.budget_type,
            cfg,
          );
        } catch (err) {
          throw explain(err);
        }
        const req = buildUpdateAdGroupBudgetRequest(
          { adGroupId: a.ad_group_id, budget: a.budget, budgetType },
          cfg,
        );
        return { budget_type: budgetType, ...(await run('ad_group', req, false)) };
      },
    ),
  );

  server.registerTool(
    'reddit_ads_set_status',
    {
      description: [
        'Set the configured status of a campaign, ad group or ad: PAUSED stops delivery, ACTIVE resumes it (and can spend money), ARCHIVED and DELETED retire the entity.',
        'ARCHIVED and DELETED may not be reversible: only use them when the user asked for exactly that.',
        'effective_status in the answer can lag behind configured_status by a few minutes.',
        'Use dry_run to preview the request.',
        strict,
      ].join(' '),
      inputSchema: z.strictObject({
        entity: z.enum(ENTITIES).describe('What kind of entity the id belongs to'),
        id: z.string().min(1).describe('Campaign, ad group or ad id'),
        status: z.enum(CONFIGURED_STATUSES).describe('New configured status'),
        dry_run: DryRun,
      }),
      annotations: STATUS_CHANGE,
    },
    safe(async (a: { entity: Entity; id: string; status: ConfiguredStatus; dry_run?: boolean }) =>
      run(
        a.entity,
        buildSetStatusRequest({ entity: a.entity, id: a.id, status: a.status }),
        a.dry_run,
      ),
    ),
  );
}
