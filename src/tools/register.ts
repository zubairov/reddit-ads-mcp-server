import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { TokenManager } from '../auth/tokens.js';
import type { ResolvedConfig } from '../config.js';
import { RedditAdsApi } from '../reddit/api.js';
import { RedditHttpClient } from '../reddit/http.js';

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

function jsonResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

const AccountId = z
  .string()
  .min(1)
  .optional()
  .describe(
    'Reddit ad account id (from reddit_ads_list_accounts). Defaults to REDDIT_ADS_ACCOUNT_ID when set.',
  );
const Limit = z
  .number()
  .int()
  .min(1)
  .max(5000)
  .optional()
  .describe('Maximum rows to return (default 500). `truncated` is true when more exist.');
const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('Day as YYYY-MM-DD');

const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

export function registerTools(server: McpServer, cfg: ResolvedConfig, tokens: TokenManager): void {
  const api = new RedditAdsApi(new RedditHttpClient(cfg, tokens));

  const account = (given: string | undefined): string => {
    const id = given ?? cfg.defaultAccountId;
    if (!id) {
      throw new Error(
        'No ad account given. Pass account_id (see reddit_ads_list_accounts) or set REDDIT_ADS_ACCOUNT_ID.',
      );
    }
    return id;
  };

  /** Runs a handler and turns a thrown error into an MCP error result. */
  const safe =
    <A>(fn: (args: A) => Promise<unknown>) =>
    async (args: A) => {
      try {
        return jsonResult(await fn(args));
      } catch (err) {
        return errorResult(err);
      }
    };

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
      return { me, scopes: tokens.scopes, default_account_id: cfg.defaultAccountId ?? null };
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
      description: 'List campaigns in an ad account (id, name, objective, status, budget).',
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
      description: 'List ad groups in an ad account, optionally for one campaign.',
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
        "Money metrics (spend, cpc, cpv, ecpm, *_ecpa, conversion_*_total_value) are returned in whole units of the account currency, already converted from Reddit's microcurrency.",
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
}
