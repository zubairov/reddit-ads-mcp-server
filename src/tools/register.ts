import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { TokenManager } from '../auth/tokens.js';
import type { ResolvedConfig } from '../config.js';
import { FUNDING_INSTRUMENT_MODES, RedditAdsApi } from '../reddit/api.js';
import { RedditHttpClient } from '../reddit/http.js';
import {
  BID_STRATEGIES,
  BID_TYPES,
  BUDGET_TYPES,
  CAMPAIGN_OBJECTIVES,
  OPTIMIZATION_GOALS,
  RedditAdsWriteApi,
} from '../reddit/write.js';
import { AccountId, accountResolver, IsoTime, Limit, safe, TargetingSchema } from './shared.js';
import { registerTargetingTools } from './targeting.js';
import { registerWriteTools } from './write.js';

export const BREAKDOWNS = [
  'AD_ACCOUNT_ID',
  'CAMPAIGN_ID',
  'AD_GROUP_ID',
  'AD_ID',
  'DATE',
  'HOUR',
  'COUNTRY',
  'REGION',
  'DMA',
  'METRO',
  'COMMUNITY',
  'INTEREST',
  'KEYWORD',
  'LANGUAGE',
  'PLACEMENT',
  'OS_TYPE',
  'GENDER',
  'CAROUSEL_CARD',
  'GALLERY_ITEM_ID',
  'ASSET_ID',
] as const;

export const DEFAULT_FIELDS = ['IMPRESSIONS', 'CLICKS', 'SPEND', 'CTR', 'CPC', 'ECPM', 'CURRENCY'];

const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('Day as YYYY-MM-DD');

const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

export function registerTools(server: McpServer, cfg: ResolvedConfig, tokens: TokenManager): void {
  const http = new RedditHttpClient(cfg, tokens);
  const api = new RedditAdsApi(http);
  const account = accountResolver(cfg);

  server.registerTool(
    'reddit_ads_whoami',
    {
      description:
        'The Reddit user this server is authenticated as, plus the granted OAuth scopes and default ad account. Use it to check the connection.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    safe(async () => {
      const me = await api.me();
      return {
        me,
        scopes: tokens.scopes,
        default_account_id: cfg.defaultAccountId ?? null,
        writes_enabled: cfg.writesEnabled === true,
      };
    }),
  );

  server.registerTool(
    'reddit_ads_list_accounts',
    {
      description:
        'List the ad accounts owned by the businesses the authenticated user belongs to, with currency and time zone. Use it to find the account_id for the other tools.',
      inputSchema: { limit: Limit },
      annotations: READ_ONLY,
    },
    safe(async ({ limit }: { limit?: number }) => {
      const r = await api.listAdAccounts(limit ?? 500);
      return { count: r.items.length, truncated: r.truncated, accounts: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_list_campaigns',
    {
      description:
        'List campaigns in an ad account (id, name, objective, status, budget). Money fields (spend_cap, goal_value, bid_value) are raw microcurrency; each has a *_amount sibling in whole currency units.',
      inputSchema: { account_id: AccountId, limit: Limit },
      annotations: READ_ONLY,
    },
    safe(async (a: { account_id?: string; limit?: number }) => {
      const r = await api.listCampaigns(account(a.account_id), a.limit ?? 500);
      return { count: r.items.length, truncated: r.truncated, campaigns: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_list_ad_groups',
    {
      description:
        'List ad groups in an ad account, optionally for one campaign. goal_value (the budget) and bid_value are raw microcurrency; goal_value_amount and bid_value_amount hold whole currency units.',
      inputSchema: {
        account_id: AccountId,
        campaign_id: z.string().min(1).optional().describe('Only ad groups of this campaign'),
        limit: Limit,
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { account_id?: string; campaign_id?: string; limit?: number }) => {
      const r = await api.listAdGroups(account(a.account_id), a.limit ?? 500, a.campaign_id);
      return { count: r.items.length, truncated: r.truncated, ad_groups: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_list_ads',
    {
      description: 'List ads in an ad account, optionally for one campaign or ad group.',
      inputSchema: {
        account_id: AccountId,
        campaign_id: z.string().min(1).optional().describe('Only ads of this campaign'),
        ad_group_id: z.string().min(1).optional().describe('Only ads of this ad group'),
        limit: Limit,
      },
      annotations: READ_ONLY,
    },
    safe(
      async (a: {
        account_id?: string;
        campaign_id?: string;
        ad_group_id?: string;
        limit?: number;
      }) => {
        const r = await api.listAds(account(a.account_id), a.limit ?? 500, {
          campaignId: a.campaign_id,
          adGroupId: a.ad_group_id,
        });
        return { count: r.items.length, truncated: r.truncated, ads: r.items };
      },
    ),
  );

  server.registerTool(
    'reddit_ads_get_performance_report',
    {
      description: [
        'Pull ad performance metrics for an ad account over a date range (Reddit Ads API v3 "Get A Report").',
        "Money metrics (spend, cpc, cpv, ecpm, *_ecpa, conversion_*_total_value) are returned in whole units of the account currency, already converted from Reddit's raw units.",
        'Without breakdowns the result is one total row. Add breakdowns such as DATE, CAMPAIGN_ID, AD_GROUP_ID or AD_ID to split it; ids can be resolved to names with the list tools.',
        'Data goes back 24 months and can take up to 6 hours to stabilize.',
      ].join(' '),
      inputSchema: {
        account_id: AccountId,
        start_date: Day.describe('First day of the report, YYYY-MM-DD (inclusive)'),
        end_date: Day.describe('Last day of the report, YYYY-MM-DD (inclusive)'),
        fields: z
          .array(z.string().min(1))
          .min(1)
          .optional()
          .describe(
            `Metrics to return, case-insensitive. Default: ${DEFAULT_FIELDS.join(', ')}. Others include REACH, FREQUENCY, CPV, ENGAGED_CLICK, KEY_CONVERSION_TOTAL_COUNT, KEY_CONVERSION_RATE, KEY_CONVERSION_ECPA, CONVERSION_ROAS, CONVERSION_{PAGE_VISIT,VIEW_CONTENT,SEARCH,SIGN_UP,LEAD,PURCHASE,ADD_TO_CART}_{CLICKS,VIEWS,ECPA}, CONVERSION_{LEAD,PURCHASE}_TOTAL_VALUE, VIDEO_STARTED, VIDEO_WATCHED_{25,50,75,100}_PERCENT, VIDEO_COMPLETION_RATE.`,
          ),
        breakdowns: z
          .array(z.string().min(1))
          .max(4)
          .optional()
          .describe(
            `Dimensions to split by, case-insensitive, up to 3 (4 with COUNTRY and REGION). One of: ${BREAKDOWNS.join(', ')}. HOUR needs a range of 7 days or less. Only one of KEYWORD, COMMUNITY, INTEREST, LANGUAGE per report, and not combined with geo, OS or carousel breakdowns.`,
          ),
        time_zone_id: z
          .string()
          .min(1)
          .optional()
          .describe(
            'IANA time zone for DATE/HOUR breakdowns, e.g. "Europe/Berlin". Default UTC. The date range itself is always UTC days.',
          ),
        filter: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Reddit filter string "{entity}:{field}{op}{value}", entity campaign|ad_group|ad, field id|name|effective_status, op == (exact) or =@ (contains). Comma-separated filters are OR-ed. Example: campaign:id==123456',
          ),
        limit: Limit,
      },
      annotations: READ_ONLY,
    },
    safe(
      async (a: {
        account_id?: string;
        start_date: string;
        end_date: string;
        fields?: string[];
        breakdowns?: string[];
        time_zone_id?: string;
        filter?: string;
        limit?: number;
      }) => {
        const breakdowns = a.breakdowns?.map((b) => b.toUpperCase());
        const unknown = breakdowns?.filter((b) => !(BREAKDOWNS as readonly string[]).includes(b));
        if (unknown && unknown.length > 0) {
          throw new Error(
            `Unknown breakdown(s): ${unknown.join(', ')}. Allowed: ${BREAKDOWNS.join(', ')}`,
          );
        }
        const accountId = account(a.account_id);
        const report = await api.getReport({
          accountId,
          startDate: a.start_date,
          endDate: a.end_date,
          fields: a.fields ?? DEFAULT_FIELDS,
          breakdowns,
          timeZoneId: a.time_zone_id,
          filter: a.filter,
          limit: a.limit ?? 500,
        });
        return {
          account_id: accountId,
          start_date: a.start_date,
          end_date: a.end_date,
          breakdowns: breakdowns ?? [],
          metrics_updated_at: report.metrics_updated_at ?? null,
          row_count: report.rows.length,
          truncated: report.truncated,
          rows: report.rows,
        };
      },
    ),
  );
  server.registerTool(
    'reddit_ads_get_campaign',
    {
      description:
        'Get one campaign by id (name, objective, configured and effective status, spend cap, funding instrument). spend_cap_amount is the spend cap in whole currency units.',
      inputSchema: { campaign_id: z.string().min(1).describe('Campaign id') },
      annotations: READ_ONLY,
    },
    safe(async (a: { campaign_id: string }) => ({
      campaign: await api.getCampaign(a.campaign_id),
    })),
  );

  server.registerTool(
    'reddit_ads_get_ad_group',
    {
      description:
        'Get one ad group by id (status, budget, bid, schedule, targeting). goal_type says whether the budget is DAILY_SPEND or LIFETIME_SPEND; goal_value_amount and bid_value_amount are in whole currency units.',
      inputSchema: { ad_group_id: z.string().min(1).describe('Ad group id') },
      annotations: READ_ONLY,
    },
    safe(async (a: { ad_group_id: string }) => ({ ad_group: await api.getAdGroup(a.ad_group_id) })),
  );

  server.registerTool(
    'reddit_ads_list_funding_instruments',
    {
      description:
        'List the funding instruments (payment sources) of an ad account with currency and whether they can serve ads. A campaign needs one: pass its id as funding_instrument_id when creating a campaign.',
      inputSchema: {
        account_id: AccountId,
        mode: z
          .enum(FUNDING_INSTRUMENT_MODES)
          .optional()
          .describe(
            'Which instruments to return. Reddit defaults to SELECTABLE (active now, or starting within 30 days). ALL returns every instrument.',
          ),
        limit: Limit,
      },
      annotations: READ_ONLY,
    },
    safe(
      async (a: {
        account_id?: string;
        mode?: (typeof FUNDING_INSTRUMENT_MODES)[number];
        limit?: number;
      }) => {
        const r = await api.listFundingInstruments(account(a.account_id), a.limit ?? 500, a.mode);
        return { count: r.items.length, truncated: r.truncated, funding_instruments: r.items };
      },
    ),
  );

  server.registerTool(
    'reddit_ads_get_bid_suggestion',
    {
      description:
        'Ask Reddit for a suggested bid range for a planned ad group, from recent auction outcomes for the given targeting, budget and bidding setup. Nothing is created. Results are microcurrency with *_amount siblings in whole currency units; min_bid_value is the lowest bid Reddit accepts.',
      inputSchema: {
        account_id: AccountId,
        start_time: IsoTime.describe('Planned start, ISO 8601 with time zone'),
        end_time: IsoTime.optional().describe('Planned end, ISO 8601 with time zone'),
        bid_type: z.enum(BID_TYPES).optional().describe('What a bid pays for'),
        bid_strategy: z
          .enum(BID_STRATEGIES)
          .optional()
          .describe('Planned bid strategy of the ad group'),
        campaign_objective: z
          .enum(CAMPAIGN_OBJECTIVES)
          .optional()
          .describe('Objective of the campaign the ad group will belong to'),
        optimization_goal: z
          .enum(OPTIMIZATION_GOALS)
          .optional()
          .describe('Event the ad group will optimize for'),
        budget_type: z
          .enum(BUDGET_TYPES)
          .optional()
          .describe('Give together with budget. Without a budget only min_bid_value is returned.'),
        budget: z
          .number()
          .positive()
          .optional()
          .describe('Planned budget in whole units of the account currency, e.g. 37.5'),
        targeting: TargetingSchema.optional().describe('Planned targeting of the ad group'),
      },
      annotations: READ_ONLY,
    },
    safe(
      async (a: {
        account_id?: string;
        start_time: string;
        end_time?: string;
        bid_type?: string;
        bid_strategy?: string;
        campaign_objective?: string;
        optimization_goal?: string;
        budget_type?: (typeof BUDGET_TYPES)[number];
        budget?: number;
        targeting?: z.infer<typeof TargetingSchema>;
      }) => ({
        bid_suggestion: await api.getBidSuggestion({
          accountId: a.account_id ?? cfg.defaultAccountId,
          startTime: a.start_time,
          endTime: a.end_time,
          bidType: a.bid_type,
          bidStrategy: a.bid_strategy,
          campaignObjective: a.campaign_objective,
          optimizationGoal: a.optimization_goal,
          budgetType: a.budget_type,
          budget: a.budget,
          targeting: a.targeting,
        }),
      }),
    ),
  );

  registerTargetingTools(server, api, account);

  // Write tools do not exist for the client at all unless the operator opted in.
  if (cfg.writesEnabled === true) {
    registerWriteTools(server, cfg, tokens, new RedditAdsWriteApi(http));
  }
}
