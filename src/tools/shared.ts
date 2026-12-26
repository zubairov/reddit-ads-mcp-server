import { z } from 'zod';
import type { ResolvedConfig } from '../config.js';
import {
  DEVICE_OS,
  DEVICE_TYPES,
  GENDERS,
  LANGUAGES,
  PLACEMENTS,
  PLATFORMS,
} from '../reddit/targeting.js';

export function jsonResult(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

export function errorResult(err: unknown) {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

/** Runs a handler and turns a thrown error into an MCP error result. */
export const safe =
  <A>(fn: (args: A) => Promise<unknown>) =>
  async (args: A) => {
    try {
      return jsonResult(await fn(args));
    } catch (err) {
      return errorResult(err);
    }
  };

/** Resolves the ad account of a tool call: the argument, else REDDIT_ADS_ACCOUNT_ID. */
export function accountResolver(cfg: ResolvedConfig) {
  return (given: string | undefined): string => {
    const id = given ?? cfg.defaultAccountId;
    if (!id) {
      throw new Error(
        'No ad account given. Pass account_id (see reddit_ads_list_accounts) or set REDDIT_ADS_ACCOUNT_ID.',
      );
    }
    return id;
  };
}

export const AccountId = z
  .string()
  .min(1)
  .optional()
  .describe(
    'Reddit ad account id (from reddit_ads_list_accounts). Defaults to REDDIT_ADS_ACCOUNT_ID when set.',
  );

export const Limit = z
  .number()
  .int()
  .min(1)
  .max(5000)
  .optional()
  .describe('Maximum rows to return (default 500). `truncated` is true when more exist.');

export const IsoTime = z
  .string()
  .min(1)
  .describe('ISO 8601 timestamp with seconds and a time zone, e.g. 2027-01-15T00:00:00Z');

const Ids = (what: string) => z.array(z.string().min(1)).optional().describe(what);

/** The targeting fields the tools accept. Keys are the Reddit Ads API v3 `Targeting` keys. */
export const TargetingSchema = z
  .strictObject({
    geolocations: Ids(
      'Geolocation ids to target, e.g. country codes such as "US" or "DE". Look them up with reddit_ads_search_locations.',
    ),
    excluded_geolocations: Ids('Geolocation ids to exclude.'),
    communities: Ids(
      'Subreddit names to target, without the "r/" prefix. Find them with reddit_ads_search_communities.',
    ),
    excluded_communities: Ids('Subreddit names to exclude.'),
    interests: Ids('Interest ids to target (max 200), from reddit_ads_list_interests.'),
    excluded_interests: Ids('Interest ids to exclude (max 200).'),
    keywords: Ids('Keywords to target (max 1000). reddit_ads_suggest_keywords gives ideas.'),
    excluded_keywords: Ids('Keywords to exclude (max 2000).'),
    custom_audience_ids: Ids(
      'Custom audience ids to target, from reddit_ads_list_custom_audiences.',
    ),
    excluded_custom_audience_ids: Ids('Custom audience ids to exclude.'),
    locations: z
      .array(z.enum(PLACEMENTS))
      .optional()
      .describe('Ad placements: FEED and/or COMMENTS_PAGE.'),
    platforms: z.array(z.enum(PLATFORMS)).optional().describe('Platforms to show the ad on.'),
    devices: z
      .array(
        z.strictObject({
          type: z.enum(DEVICE_TYPES),
          os: z.enum(DEVICE_OS).optional(),
          min_version: z.string().min(1).optional().describe('Minimum major OS version'),
          max_version: z.string().min(1).optional().describe('Maximum major OS version'),
        }),
      )
      .optional()
      .describe('Devices to target.'),
    languages: z.array(z.enum(LANGUAGES)).optional().describe('ISO 639-1 language codes.'),
    gender: z.enum(GENDERS).optional().describe('Target one gender only.'),
    expand_targeting: z
      .boolean()
      .optional()
      .describe('Let Reddit expand the audience beyond the given targeting.'),
  })
  .describe('Ad group targeting (Reddit Ads API v3 Targeting object).');
