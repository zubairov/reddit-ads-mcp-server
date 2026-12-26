# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-26

### Added

- Targeting lookup tools, so targeting values no longer have to be known in advance. All are
  read-only and available without `REDDIT_ADS_ENABLE_WRITES`:
  - `reddit_ads_search_communities`, `reddit_ads_get_communities` and
    `reddit_ads_suggest_communities` find and check subreddit names for `targeting.communities`.
  - `reddit_ads_list_interests` lists interest ids for `targeting.interests`, with a `query` filter.
  - `reddit_ads_search_locations` finds geolocation ids for `targeting.geolocations` by country,
    city, postal code or text.
  - `reddit_ads_suggest_keywords` returns keyword ideas with monthly views for `targeting.keywords`.
  - `reddit_ads_list_custom_audiences` lists an ad account's custom audiences for
    `targeting.custom_audience_ids`.
- `REDDIT_ADS_MAX_BID` (default 50, whole units of the account currency): a `bid` above it on
  `reddit_ads_create_ad_group` or `reddit_ads_update_ad_group` is refused before any request is
  sent, also in a dry run. Stops a bid typed as 500 instead of 0.50. Like the budget caps it is
  not read from a `.env` file found in the working directory, and `doctor` prints it as `max_bid=`.
- The release workflow lists each stable release in the MCP registry after the npm publish. It
  authenticates with GitHub OIDC and verifies the pinned `mcp-publisher` binary by checksum and
  Sigstore bundle before running it.
- `tests/release-metadata.test.ts` fails when the versions or names in `server.json`,
  `package.json` and `package-lock.json` drift apart.
- `docs/releasing.md`: the one-time npm trusted publisher and GitHub environment setup, the steps
  for each release, how to verify a release and how to do a dry run.

### Changed

- Bids above 50 are now refused unless `REDDIT_ADS_MAX_BID` is raised. Setups that use
  `TARGET_CPX` with a target cost per action above 50 need to set it.
- The targeting argument descriptions of the ad group tools name the lookup tool for each field.
- Development tooling: Biome 2.6, TypeScript 7.1 and Node 26 types.

### Fixed

- Multi-page reports no longer request every follow-up page twice. Reddit answers a GET on a
  report `next_url` with 405, so follow-up pages are now fetched with POST directly.

## [0.2.1] - 2026-12-26

### Added

- README section "Briefing an agent session": a ready-to-paste briefing that tells an agent how
  to read reports and how to use the write tools safely.
- GitHub Actions for CI, CodeQL and releases, and Dependabot configuration.

### Changed

- The `spend_cap` descriptions of `reddit_ads_create_campaign` and `reddit_ads_update_campaign`
  note that Reddit enforces its own minimum (100 on a EUR account), found in the first live run
  of the write tools.

## [0.2.0] - 2026-12-26

### Added

- Opt-in write tools, registered only when `REDDIT_ADS_ENABLE_WRITES` is `1` or `true`:
  `reddit_ads_create_campaign`, `reddit_ads_update_campaign`, `reddit_ads_create_ad_group`,
  `reddit_ads_update_ad_group`, `reddit_ads_update_ad_group_budget` and `reddit_ads_set_status`.
- `dry_run` argument on every write tool. It returns the exact HTTP method, URL and JSON body
  without sending anything.
- Budget caps `REDDIT_ADS_MAX_DAILY_BUDGET` (default 1000) and `REDDIT_ADS_MAX_LIFETIME_BUDGET`
  (default 20000). A call above a cap is refused before any request is sent.
- Read tools `reddit_ads_get_campaign`, `reddit_ads_get_ad_group`,
  `reddit_ads_list_funding_instruments` and `reddit_ads_get_bid_suggestion`.
- `goal_value_amount`, `bid_value_amount` and `spend_cap_amount` on campaign and ad group
  objects: the raw microcurrency field in whole currency units.
- `writes_enabled` in the result of `reddit_ads_whoami`.
- A lifetime ad group budget must average at most `REDDIT_ADS_MAX_DAILY_BUDGET` per day of its
  flight. This is checked when an ad group is created, when its budget is changed and when
  `reddit_ads_update_ad_group` changes `start_time` or `end_time` (the ad group is read first).
- Write tools reject unknown arguments. A misspelled `dryRun` or `spendCap` is an input error
  instead of being dropped.
- `product_set_id`, `view_through_conversion_type` and `app_id` on `reddit_ads_create_ad_group`,
  for catalog sales and app install campaigns.
- `writes=`, `max_daily_budget=`, `max_lifetime_budget=`, `env_file_ignored=`, `token_url=` and
  `authorize_url=` in the output of `doctor`.
- MCP server instructions that describe money units and whether write tools are enabled.
- Documentation under `docs/`, `CONTRIBUTING.md`, `SECURITY.md` and this changelog.
- `server.json` and the `mcpName` field in `package.json` for the MCP registry.
- GitHub Actions workflows for CI (lint, typecheck, tests with coverage on Node 22 and 24,
  build, package smoke test), CodeQL, and publishing to npm from a GitHub release with
  provenance. Actions are pinned to commit SHAs. Dependabot configuration, issue forms and a
  pull request template.

### Changed

- With writes enabled, `login` requests the scopes `adsread,adsedit` by default. Without it the
  default stays `adsread`. `REDDIT_ADS_SCOPES` still overrides both.
- Node.js 22.12 or later is required (was 20.12). Node 20 is past its end of life, and the MCP
  SDK's dependencies require 22.12.
- `REDDIT_ADS_ENABLE_WRITES`, `REDDIT_ADS_MAX_DAILY_BUDGET`, `REDDIT_ADS_MAX_LIFETIME_BUDGET`,
  `REDDIT_ADS_API_BASE_URL`, `REDDIT_ADS_TOKEN_URL` and `REDDIT_ADS_AUTHORIZE_URL` are no longer
  read from a `.env` file found in the working directory. They are read from the process
  environment or from the file named in `REDDIT_ADS_ENV_FILE`. Credentials and the other
  settings still load from `./.env`. If you used `./.env` for a URL override in 0.1.0, name the
  file in `REDDIT_ADS_ENV_FILE`.
- `--help` and `--version` print to stdout instead of stderr.
- The default `User-Agent` is `node:reddit-ads-mcp-server:v<version>`, and the version is read
  from `package.json`.
- `start_time` and `end_time` must be RFC 3339 timestamps with seconds and a time zone, and must
  name a real date and time.
- An id of `.` or `..` is rejected by every tool, because the URL parser would otherwise drop it
  and the request would go to a different path.
- The HTTP client supports `PATCH`. A `POST` that creates an entity is retried on HTTP 429 only,
  never on a 5xx response.

### Fixed

- The token file is written as a new file with mode 600 and renamed into place, so a credentials
  file that already existed with wider permissions no longer keeps them.
- A request that needed a token refresh after HTTP 401 keeps its three retries for HTTP 429 and
  5xx.
- A 2xx response whose body is not JSON is reported as a `RedditApiError` with status and URL.

### Compatibility

- The server is still read-only unless `REDDIT_ADS_ENABLE_WRITES` is set. The six tools of 0.1.0
  keep their names, arguments and result fields. The `*_amount` fields and `writes_enabled` are
  additions.

## [0.1.0] - 2026-12-26

Initial release. Read-only.

### Added

- MCP stdio server for the Reddit Ads API v3, using the `adsread` scope only.
- Tools `reddit_ads_whoami`, `reddit_ads_list_accounts`, `reddit_ads_list_campaigns`,
  `reddit_ads_list_ad_groups`, `reddit_ads_list_ads` and `reddit_ads_get_performance_report`.
- Performance reports with fields, breakdowns, time zone and filter. Money metrics are converted
  from Reddit's microcurrency to whole units of the account currency.
- `login`, `logout` and `doctor` commands. OAuth authorization-code login with a local callback,
  and a refresh token stored in `~/.config/reddit-ads-mcp/credentials.json` with mode 600.
- `REDDIT_ADS_REFRESH_TOKEN` for running without the token file, for example in Claude Code
  cloud sessions.
- Pagination through `pagination.next_url`, restricted to the API origin, and retries with
  backoff on HTTP 429 and 5xx.

[0.1.0]: https://www.npmjs.com/package/reddit-ads-mcp-server/v/0.1.0
