import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { communityNames, type RedditAdsApi } from '../reddit/api.js';
import { AccountId, safe } from './shared.js';

const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

/** Lookups return reference data, so their default is smaller than the list tools' 500. */
const lookupLimit = (def: number) =>
  z
    .number()
    .int()
    .min(1)
    .max(5000)
    .optional()
    .describe(`Maximum rows to return (default ${def}). \`truncated\` is true when more exist.`);

const SEARCH_DEFAULT = 50;
const LIST_DEFAULT = 500;
const GEO_DEFAULT = 100;

/**
 * Read-only lookups for the values an ad group's `targeting` object takes
 * (reddit_ads_create_ad_group, reddit_ads_update_ad_group, reddit_ads_get_bid_suggestion).
 */
export function registerTargetingTools(
  server: McpServer,
  api: RedditAdsApi,
  account: (given: string | undefined) => string,
): void {
  server.registerTool(
    'reddit_ads_search_communities',
    {
      description:
        'Search targetable communities (subreddits) by name or topic, with subscriber count, categories and description. Put the `name` of a result into targeting.communities or targeting.excluded_communities of an ad group.',
      inputSchema: {
        query: z.string().trim().min(1).describe('Name or topic to search for, e.g. "analytics"'),
        limit: lookupLimit(SEARCH_DEFAULT),
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { query: string; limit?: number }) => {
      const r = await api.searchCommunities(a.query, a.limit ?? SEARCH_DEFAULT);
      return { count: r.items.length, truncated: r.truncated, communities: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_get_communities',
    {
      description:
        'Look up communities (subreddits) by exact name to check that they can be targeted and to read their subscriber count and categories. Names Reddit does not return are listed in not_found. Found names go into targeting.communities or targeting.excluded_communities of an ad group.',
      inputSchema: {
        names: z
          .array(z.string().min(1))
          .min(1)
          .max(100)
          .describe(
            'Subreddit names, with or without the "r/" prefix, e.g. ["analytics", "r/sales"]',
          ),
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { names: string[] }) => {
      const asked = communityNames(a.names);
      const r = await api.getCommunities(asked);
      const found = new Set(r.items.map((c) => String(c.name).toLowerCase()));
      return {
        count: r.items.length,
        communities: r.items,
        not_found: asked.filter((n) => !found.has(n.toLowerCase())),
      };
    }),
  );

  server.registerTool(
    'reddit_ads_suggest_communities',
    {
      description:
        'Communities (subreddits) Reddit suggests for a list of topics and/or a website. Give keywords, website_url or both. Single words and community names work as keywords ("salesforce", "crm"); a multi-word phrase can return nothing. Put the `name` of a result into targeting.communities of an ad group.',
      inputSchema: {
        keywords: z
          .array(z.string().trim().min(1))
          .min(1)
          .max(100)
          .optional()
          .describe('Topics to base the suggestions on, e.g. ["crm", "sales automation"]'),
        website_url: z
          .url()
          .optional()
          .describe('Website the suggestions should relate to, e.g. "https://example.com"'),
        limit: lookupLimit(SEARCH_DEFAULT),
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { keywords?: string[]; website_url?: string; limit?: number }) => {
      const r = await api.suggestCommunities(
        { keywords: a.keywords, websiteUrl: a.website_url },
        a.limit ?? SEARCH_DEFAULT,
      );
      return { count: r.items.length, truncated: r.truncated, communities: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_list_interests',
    {
      description:
        "List Reddit's targetable interests (id, name, category), optionally filtered by a search text. Put the `id` of a result into targeting.interests or targeting.excluded_interests of an ad group.",
      inputSchema: {
        query: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            'Only interests whose id, name or category contains this text, case-insensitive. Reddit has no interest search, so the filter is applied by this server.',
          ),
        limit: lookupLimit(LIST_DEFAULT),
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { query?: string; limit?: number }) => {
      const r = await api.listInterests(a.limit ?? LIST_DEFAULT, a.query);
      return { count: r.items.length, truncated: r.truncated, interests: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_search_locations',
    {
      description:
        'Find targetable geolocations: countries, regions, metro areas (DMA), cities and postal codes. Narrow the list with country, city or postal_code (filters applied by Reddit) and query (applied by this server). A country alone returns thousands of rows, mostly postal codes, so add query (region names are in English, e.g. "Bavaria" gives DE-BY) or use city. Put the `id` of a result, e.g. "US", "US-VA" or "CA:6167865", into targeting.geolocations or targeting.excluded_geolocations of an ad group.',
      inputSchema: {
        country: z
          .string()
          .trim()
          .regex(/^[A-Za-z]{2}$/)
          .optional()
          .describe('Only geolocations of this country, ISO 3166-1 alpha-2, e.g. "DE"'),
        city: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Only cities whose name contains this text, e.g. "Toronto"'),
        postal_code: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Only postal code geolocations containing this text, e.g. "9021"'),
        query: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            'Only results whose id or name contains this text, case-insensitive. Applied by this server to what Reddit returned.',
          ),
        limit: lookupLimit(GEO_DEFAULT),
      },
      annotations: READ_ONLY,
    },
    safe(
      async (a: {
        country?: string;
        city?: string;
        postal_code?: string;
        query?: string;
        limit?: number;
      }) => {
        const r = await api.searchGeolocations(
          { country: a.country, city: a.city, postalCode: a.postal_code },
          a.limit ?? GEO_DEFAULT,
          a.query,
        );
        return { count: r.items.length, truncated: r.truncated, geolocations: r.items };
      },
    ),
  );

  server.registerTool(
    'reddit_ads_suggest_keywords',
    {
      description:
        'Keyword ideas from Reddit for a list of seed terms, each with its monthly views. Nothing is created. Put the `keyword` of a result into targeting.keywords (or targeting.excluded_keywords) of an ad group.',
      inputSchema: {
        seed_keywords: z
          .array(z.string().trim().min(1).max(100))
          .min(1)
          .max(1000)
          .describe('Terms to base the suggestions on, e.g. ["crm", "sales pipeline"]'),
        limit: lookupLimit(GEO_DEFAULT),
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { seed_keywords: string[]; limit?: number }) => {
      const r = await api.suggestKeywords(a.seed_keywords, a.limit ?? GEO_DEFAULT);
      return { count: r.items.length, truncated: r.truncated, keyword_suggestions: r.items };
    }),
  );

  server.registerTool(
    'reddit_ads_list_custom_audiences',
    {
      description:
        'List the custom audiences of an ad account (customer lists, website and engagement retargeting) with type, status and size range. Put the `id` of a result into targeting.custom_audience_ids or targeting.excluded_custom_audience_ids of an ad group.',
      inputSchema: {
        account_id: AccountId,
        name: z.string().trim().min(1).optional().describe('Only audiences with this name'),
        limit: lookupLimit(LIST_DEFAULT),
      },
      annotations: READ_ONLY,
    },
    safe(async (a: { account_id?: string; name?: string; limit?: number }) => {
      const r = await api.listCustomAudiences(
        account(a.account_id),
        a.limit ?? LIST_DEFAULT,
        a.name,
      );
      return { count: r.items.length, truncated: r.truncated, custom_audiences: r.items };
    }),
  );
}
