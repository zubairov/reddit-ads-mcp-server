import { pathId, type RedditHttpClient } from './http.js';
import { type Row, toMicro, withAmounts } from './money.js';
import { buildTargeting, type Targeting } from './targeting.js';

export type { Row };

export interface ListResult {
  items: Row[];
  truncated: boolean;
}

export interface ReportRequest {
  accountId: string;
  /** Inclusive start day, YYYY-MM-DD. */
  startDate: string;
  /** Inclusive end day, YYYY-MM-DD. */
  endDate: string;
  fields: string[];
  breakdowns?: string[];
  timeZoneId?: string;
  filter?: string;
  limit: number;
}

export interface ReportResult {
  starts_at: string;
  ends_at: string;
  /** When Reddit last refreshed the underlying metrics, if it said. */
  metrics_updated_at?: string;
  rows: Row[];
  truncated: boolean;
}

export const FUNDING_INSTRUMENT_MODES = [
  'ACTIVE',
  'INACTIVE',
  'UPCOMING',
  'SELECTABLE',
  'ALL',
] as const;

export interface BidSuggestionRequest {
  accountId?: string;
  /** ISO 8601 start of the planned flight. */
  startTime: string;
  endTime?: string;
  bidType?: string;
  bidStrategy?: string;
  campaignObjective?: string;
  optimizationGoal?: string;
  budgetType?: 'daily' | 'lifetime';
  /** Planned budget in whole currency units. */
  budget?: number;
  targeting?: Targeting;
}

const BID_SUGGESTION_MONEY_FIELDS = [
  'min_bid_value',
  'bid_suggestion_min',
  'bid_suggestion_median',
  'bid_suggestion_max',
];

const PAGE_SIZE = 100;
/** Largest `page.size` the v3 spec allows on the targeting taxonomy endpoints. */
const MAX_PAGE_SIZE = 1000;
/** For endpoints the spec documents without pagination: take whatever comes back. */
const ALL = Number.MAX_SAFE_INTEGER;

export interface GeolocationFilter {
  /** ISO 3166-1 alpha-2 country code. */
  country?: string;
  /** City name, substring match on Reddit's side. */
  city?: string;
  /** Postal code, substring match on Reddit's side. */
  postalCode?: string;
}

/**
 * Cleans subreddit names for the comma-separated `names` query parameter:
 * trims, drops an "r/" or "/r/" prefix and rejects what cannot be a name.
 */
export function communityNames(names: string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/^\/?r\//i, '');
    if (name === '' || /[,\s/]/.test(name)) {
      throw new Error(`Not a community name: "${raw}". Give subreddit names such as "analytics".`);
    }
    if (!out.some((n) => n.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

/** Case-insensitive substring match of `query` against the given fields of a row. */
export function rowMatches(row: Row, query: string | undefined, keys: string[]): boolean {
  const q = query?.trim().toLowerCase();
  if (!q) return true;
  return keys.some((k) => {
    const v = row[k];
    const values = Array.isArray(v) ? v : [v];
    return values.some(
      (x) =>
        (typeof x === 'string' || typeof x === 'number') && String(x).toLowerCase().includes(q),
    );
  });
}

function cut(items: Row[], limit: number): ListResult {
  return { items: items.slice(0, limit), truncated: items.length > limit };
}

/**
 * Units per the v3 spec's "Get A Report" description: SPEND, CPC, CPV, ECPM and
 * the *ECPA / app-install revenue metrics are microcurrency (divide by
 * 1,000,000); CONVERSION*TOTAL_VALUE is in hundredths (divide by 100).
 * KEY_CONVERSION_ECPA is not named there but behaves like the other ECPA
 * metrics. Anything else (COST_PER_*_VIEW, *_AVG_VALUE) is passed through raw.
 */
const MICRO_FIELD = /^(spend|cpc|cpv|ecpm|.*_ecpa|app_install_skan_.*|app_install_.*revenue.*)$/i;
const CENTI_FIELD = /^conversion_.*_total_value$/i;

/** Converts YYYY-MM-DD to the hour-aligned UTC timestamp the reports endpoint wants. */
export function dayToTimestamp(day: string, addDays = 0): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`Expected a date as YYYY-MM-DD, got "${day}"`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + addDays));
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date "${day}"`);
  return d.toISOString().replace('.000Z', 'Z');
}

const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Checks an entity timestamp: RFC 3339 date-time (seconds and an explicit time
 * zone required), so it is never ambiguous. Date.parse alone is not enough: it
 * rolls 02-30 over into March and accepts hour 24.
 */
export function isoTime(value: string, label: string): string {
  const m = ISO_TIME.exec(value);
  const [year, month, day, hour, minute, second] = (m ?? []).slice(1, 7).map(Number) as number[];
  const date = new Date(Date.UTC(year ?? Number.NaN, (month ?? 0) - 1, day ?? 0));
  const realDay =
    date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
  if (
    !m ||
    !realDay ||
    (hour ?? 99) > 23 ||
    (minute ?? 99) > 59 ||
    (second ?? 99) > 59 ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error(
      `${label} must be an ISO 8601 timestamp with seconds and a time zone, e.g. 2027-01-15T00:00:00Z; got "${value}"`,
    );
  }
  return value;
}

/** Returns a copy of a report row with microcurrency metrics in whole currency units. */
export function normalizeMoney(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v !== 'number') out[k] = v;
    else if (MICRO_FIELD.test(k)) out[k] = v / 1_000_000;
    else if (CENTI_FIELD.test(k)) out[k] = v / 100;
    else out[k] = v;
  }
  return out;
}

/** Body of POST /forecasting/bid_suggestions (v3 `SuggestBidRequest`). */
export function buildBidSuggestionBody(req: BidSuggestionRequest): { data: Row } {
  if ((req.budget === undefined) !== (req.budgetType === undefined)) {
    throw new Error('budget and budget_type must be given together');
  }
  const duration: Row = { start_time: isoTime(req.startTime, 'start_time') };
  if (req.endTime) duration.end_time = isoTime(req.endTime, 'end_time');
  const data: Row = { duration };
  if (req.accountId) data.ad_account_id = req.accountId;
  if (req.bidType) data.bid_type = req.bidType;
  if (req.bidStrategy) data.bid_strategy = req.bidStrategy;
  if (req.campaignObjective) data.campaign_objective = req.campaignObjective;
  if (req.optimizationGoal) data.optimization_goal = req.optimizationGoal;
  if (req.budget !== undefined && req.budgetType !== undefined) {
    data.goal_type = req.budgetType === 'daily' ? 'DAILY_SPEND' : 'LIFETIME_SPEND';
    data.goal_value = toMicro(req.budget, 'budget');
  }
  if (req.targeting) data.targeting = buildTargeting(req.targeting);
  return { data };
}

const amounts = (r: ListResult): ListResult => ({
  ...r,
  items: r.items.map((i) => withAmounts(i)),
});

export class RedditAdsApi {
  constructor(private readonly http: RedditHttpClient) {}

  async me(): Promise<Row> {
    return (await this.http.request<Row>('GET', '/me')).data;
  }

  listBusinesses(limit: number): Promise<ListResult> {
    return this.http.list<Row>('GET', '/me/businesses', {
      query: { 'page.size': PAGE_SIZE },
      limit,
    });
  }

  /** Every ad account reachable through the businesses the user belongs to. */
  async listAdAccounts(limit: number): Promise<ListResult> {
    const businesses = await this.listBusinesses(limit);
    const items: Row[] = [];
    let truncated = businesses.truncated;
    for (const biz of businesses.items) {
      if (items.length >= limit) {
        truncated = true;
        break;
      }
      const accounts = await this.http.list<Row>(
        'GET',
        `/businesses/${pathId(String(biz.id), 'business id')}/ad_accounts`,
        { query: { 'page.size': PAGE_SIZE }, limit: limit - items.length },
      );
      truncated ||= accounts.truncated;
      for (const a of accounts.items) {
        items.push({ ...a, business_id: biz.id, business_name: biz.name });
      }
    }
    return { items, truncated };
  }

  private listForAccount(
    accountId: string,
    resource: 'campaigns' | 'ad_groups' | 'ads',
    limit: number,
    query: Record<string, string | undefined> = {},
  ): Promise<ListResult> {
    return this.http.list<Row>(
      'GET',
      `/ad_accounts/${pathId(accountId, 'account_id')}/${resource}`,
      {
        query: { 'page.size': PAGE_SIZE, ...query },
        limit,
      },
    );
  }

  async listCampaigns(accountId: string, limit: number): Promise<ListResult> {
    return amounts(await this.listForAccount(accountId, 'campaigns', limit));
  }

  async listAdGroups(accountId: string, limit: number, campaignId?: string): Promise<ListResult> {
    return amounts(
      await this.listForAccount(accountId, 'ad_groups', limit, { campaign_id: campaignId }),
    );
  }

  private async getOne(
    resource: 'campaigns' | 'ad_groups',
    id: string,
    label: string,
  ): Promise<Row> {
    const { data } = await this.http.request<Row>('GET', `/${resource}/${pathId(id, label)}`);
    return withAmounts(data ?? {});
  }

  getCampaign(campaignId: string): Promise<Row> {
    return this.getOne('campaigns', campaignId, 'campaign_id');
  }

  getAdGroup(adGroupId: string): Promise<Row> {
    return this.getOne('ad_groups', adGroupId, 'ad_group_id');
  }

  /** Funding instruments (payment sources) of an ad account. Reddit defaults `mode` to SELECTABLE. */
  async listFundingInstruments(
    accountId: string,
    limit: number,
    mode?: (typeof FUNDING_INSTRUMENT_MODES)[number],
  ): Promise<ListResult> {
    const r = await this.http.list<Row>(
      'GET',
      `/ad_accounts/${pathId(accountId, 'account_id')}/funding_instruments`,
      { query: { 'page.size': PAGE_SIZE, mode }, limit },
    );
    // Only billable_amount is documented as microcurrency; credit_limit has no stated unit.
    return { ...r, items: r.items.map((i) => withAmounts(i, ['billable_amount'])) };
  }

  /** Suggested bid range for a planned ad group. A read: nothing is created. */
  async getBidSuggestion(req: BidSuggestionRequest): Promise<Row> {
    const { data } = await this.http.request<Row>('POST', '/forecasting/bid_suggestions', {
      body: buildBidSuggestionBody(req),
    });
    return withAmounts(data ?? {}, BID_SUGGESTION_MONEY_FIELDS);
  }

  // Targeting lookups: the values an ad group's `targeting` object takes.

  /** Communities whose name or topic matches `query` (GET /targeting/communities/search). */
  searchCommunities(query: string, limit: number): Promise<ListResult> {
    return this.http.list<Row>('GET', '/targeting/communities/search', {
      query: { query, 'page.size': Math.min(limit, MAX_PAGE_SIZE) },
      limit,
    });
  }

  /** Communities by exact name (GET /targeting/communities?names=a,b). */
  getCommunities(names: string[]): Promise<ListResult> {
    const clean = communityNames(names);
    return this.http.list<Row>('GET', '/targeting/communities', {
      query: { names: clean.join(','), 'page.size': MAX_PAGE_SIZE },
      limit: MAX_PAGE_SIZE,
    });
  }

  /** Communities Reddit suggests for topics and/or a website (GET /targeting/communities/suggestions). */
  suggestCommunities(
    seed: { keywords?: string[]; websiteUrl?: string },
    limit: number,
  ): Promise<ListResult> {
    const keywords = (seed.keywords ?? []).map((k) => k.trim()).filter((k) => k !== '');
    if (keywords.some((k) => k.includes(','))) {
      throw new Error('A keyword must not contain a comma; give each term as its own entry');
    }
    if (keywords.length === 0 && !seed.websiteUrl) {
      throw new Error('Give keywords, website_url or both');
    }
    return this.http.list<Row>('GET', '/targeting/communities/suggestions', {
      query: {
        names: keywords.length > 0 ? keywords.join(',') : undefined,
        website_url: seed.websiteUrl,
        'page.size': Math.min(limit, MAX_PAGE_SIZE),
      },
      limit,
    });
  }

  /** Reddit has no search for interests: the whole taxonomy is fetched and filtered here. */
  async listInterests(limit: number, query?: string): Promise<ListResult> {
    const all = await this.http.list<Row>('GET', '/targeting/interests', { limit: ALL });
    return cut(
      all.items.filter((i) => rowMatches(i, query, ['id', 'name', 'category'])),
      limit,
    );
  }

  /**
   * Geolocations (GET /targeting/geolocations). Country, city and postal code
   * are Reddit's filters; `query` is matched here against id and name.
   */
  async searchGeolocations(
    filter: GeolocationFilter,
    limit: number,
    query?: string,
  ): Promise<ListResult> {
    const all = await this.http.list<Row>('GET', '/targeting/geolocations', {
      query: {
        country: filter.country?.trim().toUpperCase(),
        cities_search: filter.city,
        postal_code: filter.postalCode,
      },
      limit: ALL,
    });
    return cut(
      all.items.filter((g) => rowMatches(g, query, ['id', 'name'])),
      limit,
    );
  }

  /** Keyword ideas with monthly views (POST /targeting/keyword_suggestions). A read. */
  async suggestKeywords(seedKeywords: string[], limit: number): Promise<ListResult> {
    const { data } = await this.http.request<{ keyword_suggestions?: unknown }>(
      'POST',
      '/targeting/keyword_suggestions',
      { body: { data: { seed_keywords: seedKeywords } } },
    );
    const found = data?.keyword_suggestions;
    return cut(Array.isArray(found) ? (found as Row[]) : [], limit);
  }

  /** Custom audiences of an ad account, optionally filtered by name on Reddit's side. */
  listCustomAudiences(accountId: string, limit: number, name?: string): Promise<ListResult> {
    return this.http.list<Row>(
      'GET',
      `/ad_accounts/${pathId(accountId, 'account_id')}/custom_audiences`,
      { query: { name, 'page.size': Math.min(limit, MAX_PAGE_SIZE) }, limit },
    );
  }

  listAds(
    accountId: string,
    limit: number,
    filter: { campaignId?: string; adGroupId?: string } = {},
  ): Promise<ListResult> {
    return this.listForAccount(accountId, 'ads', limit, {
      campaign_id: filter.campaignId,
      ad_group_id: filter.adGroupId,
    });
  }

  async getReport(req: ReportRequest): Promise<ReportResult> {
    const startsAt = dayToTimestamp(req.startDate);
    // Reddit treats the day of ends_at as part of the range (observed against a
    // live account 2026-12-26: ends_at = D T00:00:00Z returns all of day D), so
    // the inclusive end day is sent as-is, not as the following midnight.
    const endsAt = dayToTimestamp(req.endDate);
    if (endsAt < startsAt) throw new Error('end_date must not be before start_date');

    const data: Row = {
      starts_at: startsAt,
      ends_at: endsAt,
      fields: req.fields.map((f) => f.toUpperCase()),
    };
    if (req.breakdowns && req.breakdowns.length > 0) {
      data.breakdowns = req.breakdowns.map((b) => b.toUpperCase());
    }
    if (req.timeZoneId) data.time_zone_id = req.timeZoneId;
    if (req.filter) data.filter = req.filter;

    let updatedAt: string | undefined;
    const { items, truncated } = await this.http.list<Row>(
      'POST',
      `/ad_accounts/${pathId(req.accountId, 'account_id')}/reports`,
      {
        query: { 'page.size': Math.min(req.limit, 1000) },
        body: { data },
        limit: req.limit,
        pick: (d) => {
          if (Array.isArray(d)) return d as Row[];
          const obj = d as { metrics?: unknown; metrics_updated_at?: unknown } | undefined;
          if (typeof obj?.metrics_updated_at === 'string') updatedAt = obj.metrics_updated_at;
          const metrics = obj?.metrics;
          return Array.isArray(metrics) ? (metrics as Row[]) : [];
        },
      },
    );
    return {
      starts_at: startsAt,
      ends_at: endsAt,
      ...(updatedAt ? { metrics_updated_at: updatedAt } : {}),
      rows: items.map(normalizeMoney),
      truncated,
    };
  }
}
