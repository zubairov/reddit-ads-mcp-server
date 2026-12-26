import type { RedditHttpClient } from './http.js';

export type Row = Record<string, unknown>;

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

const PAGE_SIZE = 100;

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
        `/businesses/${encodeURIComponent(String(biz.id))}/ad_accounts`,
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
    return this.http.list<Row>('GET', `/ad_accounts/${encodeURIComponent(accountId)}/${resource}`, {
      query: { 'page.size': PAGE_SIZE, ...query },
      limit,
    });
  }

  listCampaigns(accountId: string, limit: number): Promise<ListResult> {
    return this.listForAccount(accountId, 'campaigns', limit);
  }

  listAdGroups(accountId: string, limit: number, campaignId?: string): Promise<ListResult> {
    return this.listForAccount(accountId, 'ad_groups', limit, { campaign_id: campaignId });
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
      `/ad_accounts/${encodeURIComponent(req.accountId)}/reports`,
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
