# Tool reference

Every tool this server registers, with its arguments, an example call and an example result.

- [Conventions](#conventions)
- [Read tools](#read-tools)
  - [reddit_ads_whoami](#reddit_ads_whoami)
  - [reddit_ads_list_accounts](#reddit_ads_list_accounts)
  - [reddit_ads_list_campaigns](#reddit_ads_list_campaigns)
  - [reddit_ads_get_campaign](#reddit_ads_get_campaign)
  - [reddit_ads_list_ad_groups](#reddit_ads_list_ad_groups)
  - [reddit_ads_get_ad_group](#reddit_ads_get_ad_group)
  - [reddit_ads_list_ads](#reddit_ads_list_ads)
  - [reddit_ads_list_funding_instruments](#reddit_ads_list_funding_instruments)
  - [reddit_ads_get_bid_suggestion](#reddit_ads_get_bid_suggestion)
  - [reddit_ads_get_performance_report](#reddit_ads_get_performance_report)
  - [reddit_ads_search_communities](#reddit_ads_search_communities)
  - [reddit_ads_get_communities](#reddit_ads_get_communities)
  - [reddit_ads_suggest_communities](#reddit_ads_suggest_communities)
  - [reddit_ads_list_interests](#reddit_ads_list_interests)
  - [reddit_ads_search_locations](#reddit_ads_search_locations)
  - [reddit_ads_suggest_keywords](#reddit_ads_suggest_keywords)
  - [reddit_ads_list_custom_audiences](#reddit_ads_list_custom_audiences)
- [Write tools](#write-tools)
  - [reddit_ads_create_campaign](#reddit_ads_create_campaign)
  - [reddit_ads_update_campaign](#reddit_ads_update_campaign)
  - [reddit_ads_create_ad_group](#reddit_ads_create_ad_group)
  - [reddit_ads_update_ad_group](#reddit_ads_update_ad_group)
  - [reddit_ads_update_ad_group_budget](#reddit_ads_update_ad_group_budget)
  - [reddit_ads_set_status](#reddit_ads_set_status)
- [Targeting object](#targeting-object)
- [Enum values](#enum-values)

## Conventions

**Results.** A tool result is one text block holding JSON. A failed call is an MCP error result
(`isError: true`) whose text is `<ErrorName>: <message>`.

**Examples.** The example calls are the tool arguments. The example results of write tools called
with `dry_run: true` are real output of this server, with short arrays put on one line. All other example results are illustrative:
the ids and values are made up, and Reddit returns more fields than shown. The server passes
Reddit's objects through without removing fields.

**Account.** `account_id` is optional on every tool that has it when `REDDIT_ADS_ACCOUNT_ID` is
set. With neither, the call fails with `No ad account given`. `reddit_ads_get_bid_suggestion` is
the exception: there the account is optional altogether.

**Lists.** List tools take `limit` (1 to 5000, default 500) and follow Reddit's pagination until
the limit is reached. `truncated: true` means more rows exist than were returned. The
[targeting lookup tools](#targeting-lookups) take the same `limit` with a smaller default, stated
per tool.

**Money.**

| Where | Unit |
|---|---|
| Money arguments (`budget`, `bid`, `spend_cap`) | Whole units of the account currency, at most 2 decimals. `37.5` means 37.50 |
| Report metrics | Whole currency units. The server divides `spend`, `cpc`, `cpv`, `ecpm`, `*_ecpa` and app install revenue metrics by 1,000,000 and `conversion_*_total_value` by 100. Other metrics are passed through as Reddit returns them |
| `goal_value`, `bid_value`, `spend_cap` on campaigns and ad groups | Reddit's raw microcurrency (1,000,000 = one currency unit), unchanged |
| `goal_value_amount`, `bid_value_amount`, `spend_cap_amount` | Added by the server next to the raw field, in whole currency units |

A `*_amount` sibling is added only when the raw field is a number. `goal_value_amount` is left out
when `goal_type` is present and is not a spend type (`DAILY_SPEND`, `LIFETIME_SPEND`).

**Timestamps.** `start_time` and `end_time` must be ISO 8601 (RFC 3339) with seconds and a time
zone, for example `2027-01-15T00:00:00Z` or `2027-01-15T09:00:00+01:00`. A timestamp without a
zone or without seconds (`2027-01-15T00:00Z`) is rejected, and so is a date or time that does not
exist (`2027-02-30T00:00:00Z`, hour 24).

**Ids.** Ids are sent as one URL path segment and are percent-encoded. An id of `.` or `..` is
rejected with `<argument> is not a valid id`.

**Annotations.** Read tools have `readOnlyHint: true`. Write tools have `readOnlyHint: false`.
The two create tools have `idempotentHint: false`. The update tools and
`reddit_ads_set_status` have `idempotentHint: true`. Only `reddit_ads_set_status` has
`destructiveHint: true`.

## Read tools

Read tools are always registered. They need the `adsread` scope.

### reddit_ads_whoami

The Reddit user the server is authenticated as. Use it to check the connection.

No arguments.

```json
{}
```

```json
{
  "me": {
    "id": "f3b1c2d4-0000-0000-0000-000000000000",
    "reddit_username": "example_user",
    "email": "ads@example.com"
  },
  "scopes": "adsread",
  "default_account_id": "a2_example",
  "writes_enabled": false
}
```

`scopes` is the scope string Reddit returned with the access token. `default_account_id` is
`REDDIT_ADS_ACCOUNT_ID` or `null`. `writes_enabled` says whether the write tools are registered.

### reddit_ads_list_accounts

Ad accounts owned by the businesses the authenticated user belongs to. Each account also carries
`business_id` and `business_name`. Accounts that are only shared with a business are not listed.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `limit` | integer | no | 1 to 5000, default 500 |

```json
{}
```

```json
{
  "count": 1,
  "truncated": false,
  "accounts": [
    {
      "id": "a2_example",
      "name": "Example GmbH",
      "currency": "EUR",
      "time_zone_id": "Europe/Berlin",
      "business_id": "b1c2d3e4-0000-0000-0000-000000000000",
      "business_name": "Example GmbH"
    }
  ]
}
```

### reddit_ads_list_campaigns

Campaigns in an ad account.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `limit` | integer | no | 1 to 5000, default 500 |

```json
{ "limit": 50 }
```

```json
{
  "count": 1,
  "truncated": false,
  "campaigns": [
    {
      "id": "1234567890",
      "name": "Spring launch",
      "objective": "CLICKS",
      "configured_status": "ACTIVE",
      "effective_status": "ACTIVE",
      "funding_instrument_id": "604212",
      "spend_cap": 500000000,
      "spend_cap_amount": 500
    }
  ]
}
```

### reddit_ads_get_campaign

One campaign by id.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | string | yes | |

```json
{ "campaign_id": "1234567890" }
```

```json
{
  "campaign": {
    "id": "1234567890",
    "name": "Spring launch",
    "objective": "CLICKS",
    "configured_status": "PAUSED",
    "effective_status": "PAUSED",
    "funding_instrument_id": "604212",
    "spend_cap": 500000000,
    "spend_cap_amount": 500
  }
}
```

### reddit_ads_list_ad_groups

Ad groups in an ad account, optionally for one campaign.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `campaign_id` | string | no | Only ad groups of this campaign |
| `limit` | integer | no | 1 to 5000, default 500 |

```json
{ "campaign_id": "1234567890" }
```

```json
{
  "count": 1,
  "truncated": false,
  "ad_groups": [
    {
      "id": "2345678901",
      "campaign_id": "1234567890",
      "name": "DE - r/analytics - feed",
      "configured_status": "ACTIVE",
      "effective_status": "ACTIVE",
      "bid_strategy": "MANUAL_BIDDING",
      "bid_type": "CPC",
      "bid_value": 850000,
      "bid_value_amount": 0.85,
      "goal_type": "DAILY_SPEND",
      "goal_value": 37500000,
      "goal_value_amount": 37.5
    }
  ]
}
```

### reddit_ads_get_ad_group

One ad group by id. `goal_type` says whether the budget in `goal_value` is per day
(`DAILY_SPEND`) or for the whole flight (`LIFETIME_SPEND`).

| Argument | Type | Required | Notes |
|---|---|---|---|
| `ad_group_id` | string | yes | |

```json
{ "ad_group_id": "2345678901" }
```

```json
{
  "ad_group": {
    "id": "2345678901",
    "campaign_id": "1234567890",
    "name": "DE - r/analytics - feed",
    "configured_status": "PAUSED",
    "effective_status": "PAUSED",
    "bid_strategy": "MANUAL_BIDDING",
    "bid_type": "CPC",
    "bid_value": 850000,
    "bid_value_amount": 0.85,
    "goal_type": "DAILY_SPEND",
    "goal_value": 37500000,
    "goal_value_amount": 37.5,
    "start_time": "2027-01-15T00:00:00Z",
    "end_time": null,
    "targeting": {
      "geolocations": ["DE"],
      "communities": ["analytics"],
      "locations": ["FEED"]
    }
  }
}
```

### reddit_ads_list_ads

Ads in an ad account, optionally for one campaign or ad group. Ad objects are returned as Reddit
sends them, with no added fields.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `campaign_id` | string | no | Only ads of this campaign |
| `ad_group_id` | string | no | Only ads of this ad group |
| `limit` | integer | no | 1 to 5000, default 500 |

```json
{ "ad_group_id": "2345678901" }
```

```json
{
  "count": 1,
  "truncated": false,
  "ads": [
    {
      "id": "3456789012",
      "ad_group_id": "2345678901",
      "name": "Headline A",
      "configured_status": "ACTIVE",
      "effective_status": "ACTIVE"
    }
  ]
}
```

### reddit_ads_list_funding_instruments

Payment sources of an ad account. A campaign needs one: pass its `id` as
`funding_instrument_id` to `reddit_ads_create_campaign`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `mode` | enum | no | `ACTIVE`, `INACTIVE`, `UPCOMING`, `SELECTABLE` or `ALL`. Reddit defaults to `SELECTABLE` (active now, or starting within 30 days) |
| `limit` | integer | no | 1 to 5000, default 500 |

```json
{}
```

```json
{
  "count": 1,
  "truncated": false,
  "funding_instruments": [
    {
      "id": "604212",
      "name": "Credit card",
      "currency": "EUR",
      "is_servable": true,
      "reasons_not_servable": [],
      "billable_amount": 596086656,
      "billable_amount_amount": 596.086656,
      "credit_limit": 1000000000
    }
  ]
}
```

`billable_amount_amount` is the outstanding amount in whole currency units. `credit_limit` gets no
`_amount` sibling because Reddit's API reference does not state its unit.

### reddit_ads_get_bid_suggestion

Asks Reddit for a suggested bid range for a planned ad group, from recent auction outcomes for the
given targeting, budget and bidding setup. Nothing is created. The request is
`POST /forecasting/bid_suggestions` and needs only the `adsread` scope.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID`. Left out of the request when neither is set |
| `start_time` | string | yes | Planned start, ISO 8601 with time zone |
| `end_time` | string | no | Planned end, ISO 8601 with time zone |
| `bid_type` | enum | no | See [bid types](#enum-values) |
| `bid_strategy` | enum | no | See [bid strategies](#enum-values) |
| `campaign_objective` | enum | no | See [campaign objectives](#enum-values) |
| `optimization_goal` | enum | no | See [optimization goals](#enum-values) |
| `budget_type` | enum | no | `daily` or `lifetime`. Must be given together with `budget` |
| `budget` | number | no | Planned budget in whole currency units, greater than 0. Without a budget Reddit returns only `min_bid_value` |
| `targeting` | object | no | See [targeting object](#targeting-object) |

This tool only reads, so the budget caps do not apply to `budget`.

```json
{
  "start_time": "2027-01-15T00:00:00Z",
  "bid_type": "CPC",
  "bid_strategy": "MANUAL_BIDDING",
  "campaign_objective": "CLICKS",
  "budget_type": "daily",
  "budget": 37.5,
  "targeting": { "geolocations": ["DE"], "communities": ["analytics"] }
}
```

```json
{
  "bid_suggestion": {
    "min_bid_value": 150000,
    "min_bid_value_amount": 0.15,
    "bid_suggestion_min": 600000,
    "bid_suggestion_min_amount": 0.6,
    "bid_suggestion_median": 850000,
    "bid_suggestion_median_amount": 0.85,
    "bid_suggestion_max": 1200000,
    "bid_suggestion_max_amount": 1.2
  }
}
```

`min_bid_value` is the lowest bid Reddit accepts.

### reddit_ads_get_performance_report

Performance metrics for an ad account over a date range (Reddit's "Get A Report").

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `start_date` | string | yes | First day, `YYYY-MM-DD`, inclusive |
| `end_date` | string | yes | Last day, `YYYY-MM-DD`, inclusive. Must not be before `start_date` |
| `fields` | string[] | no | Metrics, case-insensitive. Default `IMPRESSIONS, CLICKS, SPEND, CTR, CPC, ECPM, CURRENCY` |
| `breakdowns` | string[] | no | Dimensions to split by, case-insensitive. See below |
| `time_zone_id` | string | no | IANA zone for `DATE` and `HOUR` breakdowns, for example `Europe/Berlin`. Default UTC |
| `filter` | string | no | Reddit filter string. See below |
| `limit` | integer | no | 1 to 5000 rows, default 500 |

Dates. Both days are part of the report, and the range is in UTC days whatever `time_zone_id`
is. Data goes back 24 months and can take up to 6 hours to stabilize, so numbers for the last few
hours can still change.

Fields. Any metric from Reddit's
[metric reference](https://ads-api.reddit.com/docs/v3/guides/programs/reporting/metric-reference).
The server does not validate field names. Reddit rejects unknown ones.

Breakdowns. Up to 3, or 4 when both `COUNTRY` and `REGION` are used. Allowed values:
`AD_ACCOUNT_ID`, `CAMPAIGN_ID`, `AD_GROUP_ID`, `AD_ID`, `DATE`, `HOUR`, `COUNTRY`, `REGION`, `DMA`,
`METRO`, `COMMUNITY`, `INTEREST`, `KEYWORD`, `LANGUAGE`, `PLACEMENT`, `OS_TYPE`, `GENDER`,
`CAROUSEL_CARD`, `GALLERY_ITEM_ID`, `ASSET_ID`. The server rejects any other value before calling
Reddit. `HOUR` needs a range of 7 days or less. Only one of `KEYWORD`, `COMMUNITY`, `INTEREST`,
`LANGUAGE` per report, and not combined with geo, OS or carousel breakdowns. Without breakdowns
the result is one total row.

Filter. `{entity}:{field}{op}{value}` with entity `campaign`, `ad_group` or `ad`, field `id`,
`name` or `effective_status`, and op `==` (exact) or `=@` (contains). Comma-separated filters are
OR-ed. Example: `campaign:id==1234567890`.

```json
{
  "start_date": "2026-12-01",
  "end_date": "2026-12-07",
  "breakdowns": ["DATE", "CAMPAIGN_ID"],
  "time_zone_id": "Europe/Berlin"
}
```

```json
{
  "account_id": "a2_example",
  "start_date": "2026-12-01",
  "end_date": "2026-12-07",
  "breakdowns": ["DATE", "CAMPAIGN_ID"],
  "metrics_updated_at": "2026-12-26T02:16:44Z",
  "row_count": 1,
  "truncated": false,
  "rows": [
    {
      "date": "2026-12-01",
      "campaign_id": "1234567890",
      "impressions": 12840,
      "clicks": 96,
      "spend": 51.04,
      "ctr": 0.0075,
      "cpc": 0.53,
      "ecpm": 3.98,
      "currency": "EUR"
    }
  ]
}
```

`metrics_updated_at` is when Reddit last refreshed the underlying metrics, or `null` when Reddit
did not say. Ids in the rows can be resolved to names with the list tools.

### Targeting lookups

The next seven tools find the values that go into the [targeting object](#targeting-object) of
`reddit_ads_create_ad_group`, `reddit_ads_update_ad_group` and `reddit_ads_get_bid_suggestion`.
They only read and create nothing.

| Targeting key | Tool | Value to use |
|---|---|---|
| `communities`, `excluded_communities` | `reddit_ads_search_communities`, `reddit_ads_get_communities`, `reddit_ads_suggest_communities` | `name` |
| `interests`, `excluded_interests` | `reddit_ads_list_interests` | `id` |
| `geolocations`, `excluded_geolocations` | `reddit_ads_search_locations` | `id` |
| `keywords`, `excluded_keywords` | `reddit_ads_suggest_keywords` | `keyword` |
| `custom_audience_ids`, `excluded_custom_audience_ids` | `reddit_ads_list_custom_audiences` | `id` |

Results are Reddit's objects, passed through unchanged. Reddit limits these endpoints to 100
requests per minute; the server waits and retries on HTTP 429.

### reddit_ads_search_communities

Searches targetable communities (subreddits) by name or topic. The request is
`GET /targeting/communities/search`. Use a result's `name` in `targeting.communities` or
`targeting.excluded_communities`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `query` | string | yes | Name or topic to search for |
| `limit` | integer | no | 1 to 5000, default 50 |

```json
{ "query": "analytics", "limit": 2 }
```

```json
{
  "count": 2,
  "truncated": true,
  "communities": [
    {
      "id": "t5_2qhfi",
      "name": "analytics",
      "categories": ["Technology"],
      "description": "Dashboards, tracking and the people who build them.",
      "icon_url": null,
      "subscriber_count": 214530
    },
    {
      "id": "t5_2r8ww",
      "name": "GoogleAnalytics",
      "categories": ["Technology"],
      "description": "Questions and news about Google Analytics.",
      "icon_url": null,
      "subscriber_count": 61200
    }
  ]
}
```

### reddit_ads_get_communities

Looks communities up by exact name, to check that they can be targeted and to read their
subscriber count. The request is `GET /targeting/communities?names=...`, one request for all
names. Names Reddit does not return are listed in `not_found`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `names` | string[] | yes | 1 to 100 subreddit names. A leading `r/` or `/r/` is removed, duplicates are dropped. A name with a comma, a space or a slash is rejected with `Not a community name` |

```json
{ "names": ["analytics", "r/nosuchcommunity"] }
```

```json
{
  "count": 1,
  "communities": [
    {
      "id": "t5_2qhfi",
      "name": "analytics",
      "categories": ["Technology"],
      "description": "Dashboards, tracking and the people who build them.",
      "icon_url": null,
      "subscriber_count": 214530
    }
  ],
  "not_found": ["nosuchcommunity"]
}
```

`not_found` compares names case-insensitively.

### reddit_ads_suggest_communities

Communities Reddit suggests for a list of topics, a website or both. The request is
`GET /targeting/communities/suggestions`. Use a result's `name` in `targeting.communities`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `keywords` | string[] | no | 1 to 100 topics. Sent comma-separated as Reddit's `names` parameter, so a keyword must not contain a comma |
| `website_url` | string | no | A URL the suggestions should relate to |
| `limit` | integer | no | 1 to 5000, default 50 |

At least one of `keywords` and `website_url` is required; with neither the call fails with
`Give keywords, website_url or both`.

```json
{ "keywords": ["crm", "sales automation"], "website_url": "https://example.com" }
```

The result has the shape of `reddit_ads_search_communities`: `count`, `truncated`, `communities`.

### reddit_ads_list_interests

Lists Reddit's targetable interests. The request is `GET /targeting/interests`, which returns the
whole list; Reddit has no interest search, so `query` is applied by the server. Use a result's
`id` in `targeting.interests` or `targeting.excluded_interests`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `query` | string | no | Only interests whose `id`, `name` or `category` contains this text, case-insensitive |
| `limit` | integer | no | 1 to 5000, default 500. Applied after `query` |

```json
{ "query": "gaming" }
```

```json
{
  "count": 2,
  "truncated": false,
  "interests": [
    { "id": "pc_games", "name": "PC Games", "category": "Gaming" },
    { "id": "console_games", "name": "Console Games", "category": "Gaming" }
  ]
}
```

### reddit_ads_search_locations

Finds targetable geolocations: countries, regions, metro areas (DMA), cities and postal codes.
The request is `GET /targeting/geolocations`. Use a result's `id` in `targeting.geolocations` or
`targeting.excluded_geolocations`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `country` | string | no | ISO 3166-1 alpha-2 code such as `DE`. Sent upper-cased as Reddit's `country` filter |
| `city` | string | no | City name, substring match. Sent as Reddit's `cities_search` filter |
| `postal_code` | string | no | Postal code, substring match. Sent as Reddit's `postal_code` filter |
| `query` | string | no | Only results whose `id` or `name` contains this text, case-insensitive. Applied by the server to what Reddit returned |
| `limit` | integer | no | 1 to 5000, default 100. Applied after `query` |

Reddit does not paginate this endpoint, so the server reads the full response and then applies
`query` and `limit`. Give at least one of Reddit's filters to keep that response small.

```json
{ "country": "CA", "city": "Toronto" }
```

```json
{
  "count": 1,
  "truncated": false,
  "geolocations": [
    {
      "id": "CA:6167865",
      "name": "Toronto, Ontario, Canada",
      "country": "CA",
      "region": "ON",
      "city": "Toronto"
    }
  ]
}
```

Which of `country`, `region`, `dma`, `city` and `postal_code` a row has depends on its kind.

### reddit_ads_suggest_keywords

Keyword ideas from Reddit for a list of seed terms, each with its monthly views. The request is
`POST /targeting/keyword_suggestions`; it creates nothing and needs only the `adsread` scope. Use
a result's `keyword` in `targeting.keywords` or `targeting.excluded_keywords`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `seed_keywords` | string[] | yes | 1 to 1000 terms of 1 to 100 characters each |
| `limit` | integer | no | 1 to 5000, default 100 |

```json
{ "seed_keywords": ["crm", "sales pipeline"], "limit": 2 }
```

```json
{
  "count": 2,
  "truncated": true,
  "keyword_suggestions": [
    { "keyword": "crm software", "monthly_views": 482100 },
    { "keyword": "salesforce", "monthly_views": 1250300 }
  ]
}
```

The suggestions are in Reddit's order; the server does not sort them.

### reddit_ads_list_custom_audiences

Custom audiences of an ad account: customer lists, website retargeting and engagement
retargeting. The request is `GET /ad_accounts/{account_id}/custom_audiences`. Use a result's `id`
in `targeting.custom_audience_ids` or `targeting.excluded_custom_audience_ids`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `name` | string | no | Sent as Reddit's `name` filter |
| `limit` | integer | no | 1 to 5000, default 500 |

```json
{}
```

```json
{
  "count": 1,
  "truncated": false,
  "custom_audiences": [
    {
      "id": "ca_8842",
      "name": "Customers 2026",
      "type": "CUSTOMER_LIST",
      "status": "VALID",
      "size_range_lower": 1000,
      "size_range_upper": 5000
    }
  ]
}
```

## Write tools

Write tools are registered only when the server starts with `REDDIT_ADS_ENABLE_WRITES` set to
`1` or `true`, and they need a login that carries the `adsedit` scope. Read
[write-safety.md](write-safety.md) before enabling them.

Write tools reject arguments they do not define. A call with `dryRun`, `spendCap` or any other
unknown key fails with an input validation error that names the key, and nothing is sent. Read
tools ignore unknown arguments, as in 0.1.0.

Every write tool takes `dry_run` (boolean, default `false`). With `dry_run: true` the server
validates the arguments, applies the budget and bid caps, builds the request and returns it without
contacting Reddit:

```json
{ "dry_run": true, "sent": false, "request": { "method": "...", "url": "...", "body": { "data": {} } } }
```

A live call returns the same `request`, `"dry_run": false`, `"sent": true`, and the entity as
Reddit answered it under `campaign`, `ad_group` or `ad`, with `*_amount` siblings added:

```json
{
  "dry_run": false,
  "sent": true,
  "request": { "method": "PATCH", "url": "https://ads-api.reddit.com/api/v3/campaigns/1234567890", "body": { "data": { "spend_cap": 750000000 } } },
  "campaign": { "id": "1234567890", "name": "Spring launch", "spend_cap": 750000000, "spend_cap_amount": 750 }
}
```

### reddit_ads_create_campaign

Creates a campaign in an ad account. A campaign holds the objective and an optional lifetime spend
cap. Budgets, bids, schedule and targeting belong to its ad groups. Campaign budget optimization
and Reddit Max campaigns are not supported.

Request: `POST /ad_accounts/{account_id}/campaigns`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `name` | string | yes | 3 to 500 characters |
| `objective` | enum | yes | See [campaign objectives](#enum-values). Cannot be changed later |
| `funding_instrument_id` | string | no | From `reddit_ads_list_funding_instruments` |
| `spend_cap` | number | no | Lifetime spend cap in whole currency units, greater than 0. Checked against `REDDIT_ADS_MAX_LIFETIME_BUDGET` |
| `status` | enum | no | `ACTIVE` or `PAUSED`. Default `PAUSED` |
| `dry_run` | boolean | no | Default `false` |

```json
{
  "name": "Spring launch",
  "objective": "CLICKS",
  "funding_instrument_id": "604212",
  "spend_cap": 500,
  "dry_run": true
}
```

```json
{
  "dry_run": true,
  "sent": false,
  "request": {
    "method": "POST",
    "url": "https://ads-api.reddit.com/api/v3/ad_accounts/a2_example/campaigns",
    "body": {
      "data": {
        "name": "Spring launch",
        "objective": "CLICKS",
        "configured_status": "PAUSED",
        "funding_instrument_id": "604212",
        "spend_cap": 500000000
      }
    }
  }
}
```

### reddit_ads_update_campaign

Renames a campaign, sets its lifetime spend cap, or pauses or activates it. Only the given fields
change. At least one of `name`, `spend_cap` and `status` is required.

Request: `PATCH /campaigns/{campaign_id}`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | string | yes | |
| `name` | string | no | 3 to 500 characters |
| `spend_cap` | number | no | New lifetime spend cap in whole currency units, greater than 0. Checked against `REDDIT_ADS_MAX_LIFETIME_BUDGET` |
| `status` | enum | no | `ACTIVE` or `PAUSED`. To archive or delete use `reddit_ads_set_status` |
| `dry_run` | boolean | no | Default `false` |

```json
{ "campaign_id": "1234567890", "spend_cap": 750, "dry_run": true }
```

```json
{
  "dry_run": true,
  "sent": false,
  "request": {
    "method": "PATCH",
    "url": "https://ads-api.reddit.com/api/v3/campaigns/1234567890",
    "body": {
      "data": {
        "spend_cap": 750000000
      }
    }
  }
}
```

### reddit_ads_create_ad_group

Creates an ad group in a campaign, with its budget, bidding, schedule and targeting.

Request: `POST /ad_accounts/{account_id}/ad_groups`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `account_id` | string | no | Defaults to `REDDIT_ADS_ACCOUNT_ID` |
| `campaign_id` | string | yes | Campaign the ad group belongs to |
| `name` | string | yes | 3 to 500 characters |
| `budget_type` | enum | yes | `daily` (per day) or `lifetime` (total). Sent as `goal_type` `DAILY_SPEND` or `LIFETIME_SPEND` |
| `budget` | number | yes | Whole currency units, greater than 0. Checked against the cap for its type; a lifetime budget must also average at most the daily cap per day of the flight. Sent as `goal_value` |
| `bid_strategy` | enum | yes | `BIDLESS`, `MAXIMIZE_VOLUME`, `TARGET_CPX` or `MANUAL_BIDDING`. See below |
| `bid_type` | enum | yes | `CPC`, `CPM`, `CPV`, `CPV6` or `CPV15`. Must fit the campaign objective |
| `bid` | number | depends | Whole currency units, greater than 0 and at most `REDDIT_ADS_MAX_BID` (default 50). Sent as `bid_value`. See below |
| `optimization_goal` | enum | no | See [optimization goals](#enum-values). Needed for conversion, video view, catalog sales and app install campaigns. Cannot be changed later |
| `start_time` | string | no | ISO 8601 with seconds and time zone. Omit to start today. Required when `end_time` is set |
| `end_time` | string | no | ISO 8601 with seconds and time zone, after `start_time`. Required for a lifetime budget |
| `targeting` | object | no | See [targeting object](#targeting-object). Reddit normally needs at least `geolocations` |
| `conversion_pixel_id` | string | no | Reddit Pixel id. Reddit documents it as required for all new ad groups since 2026-07-13 |
| `product_set_id` | string | no | Product set id (a UUID). Reddit requires it for ad groups of `CATALOG_SALES` campaigns |
| `view_through_conversion_type` | enum | no | `SEVEN_DAY_CLICKS` or `SEVEN_DAY_CLICKS_ONE_DAY_VIEW`. Reddit requires the latter for `CATALOG_SALES` with the `PURCHASE` optimization goal. Omit to inherit from the campaign |
| `app_id` | string | no | Apple App Store or Google Play app id, for `APP_INSTALLS` campaigns |
| `status` | enum | no | `ACTIVE` or `PAUSED`. Default `PAUSED` |
| `dry_run` | boolean | no | Default `false` |

Bid strategy and `bid`:

| `bid_strategy` | Meaning | `bid` |
|---|---|---|
| `BIDLESS` | Reddit maximizes results within the budget | Must be omitted |
| `MAXIMIZE_VOLUME` | Maximize volume | Optional cost cap |
| `TARGET_CPX` | `bid` is the target cost per action | Required |
| `MANUAL_BIDDING` | `bid` is your fixed bid | Required |

The server checks these rules, the budget cap, the
[bid cap](write-safety.md#bid-cap) and the schedule rules before sending. Whether the
combination of objective, bid type and optimization goal is valid is decided by Reddit.

```json
{
  "campaign_id": "1234567890",
  "name": "DE - r/analytics - feed",
  "budget_type": "daily",
  "budget": 37.5,
  "bid_strategy": "MANUAL_BIDDING",
  "bid_type": "CPC",
  "bid": 0.85,
  "start_time": "2027-01-15T00:00:00Z",
  "targeting": {
    "geolocations": ["DE"],
    "communities": ["analytics"],
    "locations": ["FEED"]
  },
  "dry_run": true
}
```

```json
{
  "dry_run": true,
  "sent": false,
  "request": {
    "method": "POST",
    "url": "https://ads-api.reddit.com/api/v3/ad_accounts/a2_example/ad_groups",
    "body": {
      "data": {
        "campaign_id": "1234567890",
        "name": "DE - r/analytics - feed",
        "configured_status": "PAUSED",
        "bid_strategy": "MANUAL_BIDDING",
        "bid_type": "CPC",
        "goal_type": "DAILY_SPEND",
        "goal_value": 37500000,
        "bid_value": 850000,
        "start_time": "2027-01-15T00:00:00Z",
        "targeting": {
          "geolocations": ["DE"],
          "communities": ["analytics"],
          "locations": ["FEED"]
        }
      }
    }
  }
}
```

### reddit_ads_update_ad_group

Changes an ad group's name, status, schedule, bid or targeting. Only the given top-level fields
change. At least one of them is required. To change the budget use
`reddit_ads_update_ad_group_budget`.

`targeting` is sent as one object. Give the complete targeting you want, not only the part that
differs. Read the current targeting with `reddit_ads_get_ad_group` first.

Request: `PATCH /ad_groups/{ad_group_id}`. When `start_time` or `end_time` is given as a
timestamp, a live call first sends `GET /ad_groups/{ad_group_id}`: if the ad group has a lifetime
budget, that budget must average at most `REDDIT_ADS_MAX_DAILY_BUDGET` per day of the new
flight, otherwise the call is refused and nothing is changed. See
[write-safety.md](write-safety.md#lifetime-budgets-and-the-daily-cap). A dry run reads nothing
and says in `notes` that this check was not made.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `ad_group_id` | string | yes | |
| `name` | string | no | 3 to 500 characters |
| `status` | enum | no | `ACTIVE` or `PAUSED`. To archive or delete use `reddit_ads_set_status` |
| `start_time` | string | no | New start, ISO 8601 with seconds and time zone |
| `end_time` | string or null | no | New end, ISO 8601 with seconds and time zone. `null` removes the end date |
| `bid` | number | no | New bid in whole currency units, greater than 0 and at most `REDDIT_ADS_MAX_BID` (default 50). A bid above it is refused before anything is sent, also in a dry run |
| `targeting` | object | no | See [targeting object](#targeting-object) |
| `dry_run` | boolean | no | Default `false` |

```json
{ "ad_group_id": "2345678901", "bid": 0.95, "end_time": null, "dry_run": true }
```

```json
{
  "dry_run": true,
  "sent": false,
  "request": {
    "method": "PATCH",
    "url": "https://ads-api.reddit.com/api/v3/ad_groups/2345678901",
    "body": {
      "data": {
        "end_time": null,
        "bid_value": 950000
      }
    }
  }
}
```

### reddit_ads_update_ad_group_budget

Sets the budget of an ad group. The amount is per day for a daily-budget ad group and the total
for a lifetime-budget one. Reddit cannot change the budget type of an existing ad group, so
`budget_type` is a check, not a setting.

Request: `GET /ad_groups/{ad_group_id}` to read the budget type, then
`PATCH /ad_groups/{ad_group_id}` with `goal_value`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `ad_group_id` | string | yes | |
| `budget` | number | yes | New budget in whole currency units, greater than 0 |
| `budget_type` | enum | no | `daily` or `lifetime`: the type you expect the ad group to have |
| `dry_run` | boolean | no | Default `false` |

A live call:

1. Before any request, refuses a `budget` above the cap of the given `budget_type`. Without
   `budget_type` it refuses a `budget` above the larger of the two caps (normally the lifetime
   cap).
2. Reads the ad group. If its `goal_type` is neither `DAILY_SPEND` nor `LIFETIME_SPEND` (for
   example because its campaign uses campaign budget optimization), or if `budget_type` was given
   and does not match, the call is refused and nothing is changed.
3. For a lifetime budget whose ad group has a `start_time` and an `end_time`, refuses a budget
   that averages more than the daily cap per day of that flight.
4. Applies the cap for the real type, then sends the PATCH. The result has an extra `budget_type`
   field holding the real type.

A dry run reads nothing. With `budget_type` it checks the cap for that type. Without it, only the
larger cap is checked. `notes` in the result says which checks a real call adds.

```json
{ "ad_group_id": "2345678901", "budget": 50, "budget_type": "daily", "dry_run": true }
```

```json
{
  "dry_run": true,
  "sent": false,
  "request": {
    "method": "PATCH",
    "url": "https://ads-api.reddit.com/api/v3/ad_groups/2345678901",
    "body": {
      "data": {
        "goal_value": 50000000
      }
    }
  },
  "notes": [
    "A real call first reads the ad group and refuses if its budget type differs from budget_type, or if a lifetime budget would average more than the daily cap (1000) over its flight."
  ]
}
```

A call above the cap fails without contacting Reddit:

```
BudgetLimitError: Refused: daily budget of 5000 exceeds the daily budget cap of 1000 set by REDDIT_ADS_MAX_DAILY_BUDGET. Nothing was sent to Reddit. Raise REDDIT_ADS_MAX_DAILY_BUDGET to allow it.
```

### reddit_ads_set_status

Sets the configured status of a campaign, ad group or ad. `PAUSED` stops delivery. `ACTIVE`
resumes it and can spend money. `ARCHIVED` and `DELETED` retire the entity and may not be
reversible. This is the only tool that accepts `ARCHIVED` and `DELETED`, and the only way this
server changes an ad.

`effective_status` in the answer can lag behind `configured_status` by a few minutes.

Request: `PATCH /campaigns/{id}`, `PATCH /ad_groups/{id}` or `PATCH /ads/{id}`.

| Argument | Type | Required | Notes |
|---|---|---|---|
| `entity` | enum | yes | `campaign`, `ad_group` or `ad` |
| `id` | string | yes | Id of that entity |
| `status` | enum | yes | `ACTIVE`, `PAUSED`, `ARCHIVED` or `DELETED` |
| `dry_run` | boolean | no | Default `false` |

```json
{ "entity": "campaign", "id": "1234567890", "status": "ACTIVE", "dry_run": true }
```

```json
{
  "dry_run": true,
  "sent": false,
  "request": {
    "method": "PATCH",
    "url": "https://ads-api.reddit.com/api/v3/campaigns/1234567890",
    "body": {
      "data": {
        "configured_status": "ACTIVE"
      }
    }
  }
}
```

## Targeting object

Used by `reddit_ads_create_ad_group`, `reddit_ads_update_ad_group` and
`reddit_ads_get_bid_suggestion`. The keys are the keys of Reddit's `Targeting` object. All are
optional. Unknown keys are rejected.

| Key | Type | Notes |
|---|---|---|
| `geolocations` | string[] | Geolocation ids to target, for example country codes such as `US` or `DE`. From `reddit_ads_search_locations` |
| `excluded_geolocations` | string[] | Geolocation ids to exclude |
| `communities` | string[] | Subreddit names to target, without the `r/` prefix. From `reddit_ads_search_communities` |
| `excluded_communities` | string[] | Subreddit names to exclude |
| `interests` | string[] | Interest ids to target (Reddit allows up to 200). From `reddit_ads_list_interests` |
| `excluded_interests` | string[] | Interest ids to exclude (up to 200) |
| `keywords` | string[] | Keywords to target (up to 1000). `reddit_ads_suggest_keywords` gives ideas |
| `excluded_keywords` | string[] | Keywords to exclude (up to 2000) |
| `custom_audience_ids` | string[] | Custom audience ids to target. From `reddit_ads_list_custom_audiences` |
| `excluded_custom_audience_ids` | string[] | Custom audience ids to exclude |
| `locations` | enum[] | Ad placements: `FEED`, `COMMENTS_PAGE` |
| `platforms` | enum[] | `ALL`, `DESKTOP`, `DESKTOP_LEGACY`, `MOBILE_NATIVE`, `MOBILE_WEB`, `MOBILE_WEB_3X`, `SHREDTOP` |
| `devices` | object[] | Each `{ type, os?, min_version?, max_version? }` with `type` `DESKTOP` or `MOBILE`, `os` `ANDROID` or `IOS`, and versions as major OS version strings |
| `languages` | enum[] | `AR`, `CS`, `DA`, `DE`, `EL`, `EN`, `ES`, `FI`, `FR`, `HU`, `IT`, `JA`, `KO`, `NL`, `NO`, `PL`, `PT`, `RO`, `SV`, `VI`, `ZH` |
| `gender` | enum | `FEMALE` or `MALE`, to target one gender only |
| `expand_targeting` | boolean | Let Reddit expand the audience beyond the given targeting |

The list size limits are Reddit's. The server does not check them. The
[targeting lookup tools](#targeting-lookups) find the values for communities, interests,
geolocations, keywords and custom audiences. Reddit's mobile carrier and device model targeting
are not part of this object, so the server has no lookup for them.

## Enum values

Campaign objectives: `APP_INSTALLS`, `BRAND_AWARENESS`, `CATALOG_SALES`, `CLICKS`, `CONVERSIONS`,
`IMPRESSIONS`, `LEAD_GENERATION`, `SALES`, `VIDEO_VIEWABLE_IMPRESSIONS`.

Bid strategies: `BIDLESS`, `MANUAL_BIDDING`, `MAXIMIZE_VOLUME`, `TARGET_CPX`.

Bid types: `CPC` (click), `CPM` (1000 impressions), `CPV`, `CPV6`, `CPV15` (video views).

Optimization goals: `ADD_TO_CART`, `ADD_TO_WISHLIST`, `CLICKS`, `LEAD`, `PAGE_VISIT`, `PURCHASE`,
`SEARCH`, `SIGN_UP`, `VIEW_CONTENT`, `MOBILE_CONVERSION_INSTALL`, `MOBILE_CONVERSION_SIGN_UP`,
`MOBILE_CONVERSION_ADD_PAYMENT_INFO`, `MOBILE_CONVERSION_ADD_TO_CART`,
`MOBILE_CONVERSION_PURCHASE`, `MOBILE_CONVERSION_LEVEL_ACHIEVED`, `MOBILE_CONVERSION_START_TRIAL`,
`MOBILE_CONVERSION_SUBSCRIBE`, `MOBILE_CONVERSION_FIRST_TIME_PURCHASE`, `LANDING_PAGE_VISIT`,
`VIDEO_VIEW_6S`, `VIDEO_VIEW_15S`.

Configured statuses: `ACTIVE`, `PAUSED`, `ARCHIVED`, `DELETED`.
