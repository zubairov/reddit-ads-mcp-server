# reddit-ads-mcp-server

[![npm version](https://img.shields.io/npm/v/reddit-ads-mcp-server)](https://www.npmjs.com/package/reddit-ads-mcp-server)
[![CI](https://github.com/zubairov/reddit-ads-mcp-server/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zubairov/reddit-ads-mcp-server/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/reddit-ads-mcp-server)](LICENSE)

An [MCP](https://modelcontextprotocol.io) server for the
[Reddit Ads API v3](https://ads-api.reddit.com/docs/v3/api/reddit-advertising-api). It runs over
stdio and lets an MCP client such as Claude Code read ad accounts, campaigns, ad groups, ads and
performance reports. It is read-only by default: the tools that create or change campaigns, ad
groups, budgets and statuses exist only when you turn them on, and they run behind budget caps.
The server converts between Reddit's microcurrency and whole currency units, so tool arguments
and report metrics are plain amounts such as 37.5.

## Quick start

You need Node.js 22.12 or later.

1. Create a Reddit app. In Reddit Ads Manager open **Business > Developer Portal** (business
   admins only) and create an app with the redirect URI `http://localhost:8787/callback`.
2. Put the app's credentials in the environment, or in a `.env` file in the directory you run
   the commands from:

   ```
   REDDIT_ADS_CLIENT_ID=...
   REDDIT_ADS_CLIENT_SECRET=...
   ```

3. Log in once. This prints a Reddit consent URL, waits for the callback on the redirect URI and
   stores a refresh token:

   ```bash
   npx -y reddit-ads-mcp-server login
   npx -y reddit-ads-mcp-server doctor   # resolved configuration, without secrets
   ```

4. Register the server with your MCP client. For Claude Code:

   ```bash
   claude mcp add reddit-ads --scope user \
     -e REDDIT_ADS_CLIENT_ID=... -e REDDIT_ADS_CLIENT_SECRET=... \
     -- npx -y reddit-ads-mcp-server
   ```

Then ask the client to call `reddit_ads_whoami` to check the connection.

## Tools

Full arguments, example calls and example results are in [docs/tools.md](docs/tools.md).

### Read tools (always available)

| Tool | What it returns |
|---|---|
| `reddit_ads_whoami` | The authenticated Reddit user, granted scopes, default ad account, whether writes are enabled |
| `reddit_ads_list_accounts` | Ad accounts owned by the user's businesses (id, currency, time zone) |
| `reddit_ads_list_campaigns` | Campaigns in an ad account |
| `reddit_ads_get_campaign` | One campaign by id |
| `reddit_ads_list_ad_groups` | Ad groups, optionally for one campaign |
| `reddit_ads_get_ad_group` | One ad group by id, with budget, bid, schedule and targeting |
| `reddit_ads_list_ads` | Ads, optionally for one campaign or ad group |
| `reddit_ads_list_funding_instruments` | Payment sources of an ad account |
| `reddit_ads_get_bid_suggestion` | Reddit's suggested bid range for a planned ad group |
| `reddit_ads_get_performance_report` | Metrics over a date range, optionally split by breakdowns |
| `reddit_ads_search_communities` | Targetable communities (subreddits) matching a name or topic |
| `reddit_ads_get_communities` | Communities by exact name, with the names Reddit does not know |
| `reddit_ads_suggest_communities` | Communities Reddit suggests for topics or a website |
| `reddit_ads_list_interests` | Targetable interests, optionally filtered by a search text |
| `reddit_ads_search_locations` | Targetable geolocations by country, city, postal code or text |
| `reddit_ads_suggest_keywords` | Keyword ideas with monthly views for seed terms |
| `reddit_ads_list_custom_audiences` | Custom audiences of an ad account |

The last seven find the values an ad group's `targeting` takes: community names, interest ids,
geolocation ids, keywords and custom audience ids.

### Write tools (only with `REDDIT_ADS_ENABLE_WRITES=1`)

| Tool | What it does |
|---|---|
| `reddit_ads_create_campaign` | Creates a campaign, paused by default |
| `reddit_ads_update_campaign` | Renames a campaign, sets its spend cap, pauses or activates it |
| `reddit_ads_create_ad_group` | Creates an ad group with budget, bidding, schedule and targeting, paused by default |
| `reddit_ads_update_ad_group` | Changes an ad group's name, status, schedule, bid or targeting |
| `reddit_ads_update_ad_group_budget` | Sets an ad group's daily or lifetime budget |
| `reddit_ads_set_status` | Pauses, activates, archives or deletes a campaign, ad group or ad |

There is no tool that creates ads, posts or creatives. Create those in Reddit Ads Manager.

## Safety model

- Writes are off unless `REDDIT_ADS_ENABLE_WRITES` is `1` or `true`. When off, the write tools are
  not registered and `login` requests only the `adsread` scope.
- Every budget and spend cap is checked against `REDDIT_ADS_MAX_DAILY_BUDGET` (default 1000) or
  `REDDIT_ADS_MAX_LIFETIME_BUDGET` (default 20000) before any request is sent. A lifetime budget
  must also average at most the daily cap per day of its flight.
- A bid above `REDDIT_ADS_MAX_BID` (default 50) is refused the same way, which stops a bid
  typed as 500 instead of 0.50.
- Campaigns and ad groups are created `PAUSED` unless the call passes `status: "ACTIVE"`.
- Every write tool accepts `dry_run: true`, which returns the exact HTTP request without sending it.
- Money arguments are whole currency units with at most 2 decimals, never raw microcurrency.
- Write tools reject unknown arguments, so a misspelled `dryRun` or `spendCap` is an error and
  not a silently dropped setting.
- The write switch, the budget and bid caps and the URL overrides are never taken from a `.env` file
  that just happens to be in the working directory.

Details, the limits of these checks and a recommended workflow are in
[docs/write-safety.md](docs/write-safety.md).

## Configuration

Variables are read from the environment and from a `.env` file: the one named in
`REDDIT_ADS_ENV_FILE`, otherwise `.env` in the working directory. Variables already set in the
environment are not overwritten by the file.

The variables marked "not from `./.env`" below decide whether money can be spent and where
credentials are sent. An MCP client often starts the server in the project directory, so the
server ignores them in a `.env` it merely found there. Set them in the server's environment (for
example with `-e` in `claude mcp add`) or in a file you name in `REDDIT_ADS_ENV_FILE`. `doctor`
lists what it skipped as `env_file_ignored=`.

| Variable | Default | Purpose |
|---|---|---|
| `REDDIT_ADS_CLIENT_ID` | none, required | Client id of the Reddit app |
| `REDDIT_ADS_CLIENT_SECRET` | none, required | Client secret of the Reddit app |
| `REDDIT_ADS_REDIRECT_URI` | `http://localhost:8787/callback` | Must equal the app's redirect URI. `login` listens on it |
| `REDDIT_ADS_REFRESH_TOKEN` | none | Refresh token to use instead of the token file |
| `REDDIT_ADS_ACCOUNT_ID` | none | Ad account used when a tool call has no `account_id` |
| `REDDIT_ADS_USER_AGENT` | `node:reddit-ads-mcp-server:v0.2.0` | Reddit asks for `platform:app-id:version (by /u/username)` |
| `REDDIT_ADS_SCOPES` | `adsread`, or `adsread,adsedit` with writes enabled | Comma-separated scopes requested by `login` |
| `REDDIT_ADS_TOKEN_FILE` | `~/.config/reddit-ads-mcp/credentials.json` (under `$XDG_CONFIG_HOME` when that is set) | Where `login` stores the refresh token |
| `REDDIT_ADS_ENV_FILE` | `./.env` | Path of the `.env` file to load. A file named here may set every variable |
| `REDDIT_ADS_ENABLE_WRITES` | off | `1` or `true` registers the write tools. Not from `./.env` |
| `REDDIT_ADS_MAX_DAILY_BUDGET` | `1000` | Largest daily ad group budget a call may set, in account currency units. Not from `./.env` |
| `REDDIT_ADS_MAX_LIFETIME_BUDGET` | `20000` | Largest lifetime budget or campaign spend cap a call may set, in account currency units. Not from `./.env` |
| `REDDIT_ADS_MAX_BID` | `50` | Largest bid a call may set on an ad group, in account currency units. Not from `./.env` |
| `REDDIT_ADS_DEBUG` | off | `1` or `true` writes debug logs to stderr |
| `REDDIT_ADS_API_BASE_URL` | `https://ads-api.reddit.com/api/v3` | API endpoint override, for testing against a stub. Not from `./.env` |
| `REDDIT_ADS_AUTHORIZE_URL` | `https://www.reddit.com/api/v1/authorize` | OAuth authorize endpoint override. Not from `./.env` |
| `REDDIT_ADS_TOKEN_URL` | `https://www.reddit.com/api/v1/access_token` | OAuth token endpoint override. Not from `./.env` |

The refresh token is stored in the token file with mode 600. See [SECURITY.md](SECURITY.md) for
what is stored and where.

## Commands

```
reddit-ads-mcp-server            Start the MCP server over stdio (default)
reddit-ads-mcp-server login      One-time OAuth login, stores a refresh token
reddit-ads-mcp-server logout     Remove the stored refresh token
reddit-ads-mcp-server doctor     Print the resolved configuration without secrets
reddit-ads-mcp-server --help
reddit-ads-mcp-server --version
```

## Use with Claude Code

### On your own machine

Run `login` once as shown in the quick start, then add the server for all your projects with
`claude mcp add` (step 4 above). To enable the write tools, log in again with the variable set so
the token gets the `adsedit` scope, and pass the same variable to the server:

```bash
REDDIT_ADS_ENABLE_WRITES=1 npx -y reddit-ads-mcp-server login

claude mcp add reddit-ads --scope user \
  -e REDDIT_ADS_CLIENT_ID=... -e REDDIT_ADS_CLIENT_SECRET=... \
  -e REDDIT_ADS_ENABLE_WRITES=1 -e REDDIT_ADS_MAX_DAILY_BUDGET=100 \
  -- npx -y reddit-ads-mcp-server
```

### Cloud sessions

Cloud sessions (claude.ai/code, scheduled tasks) only see servers declared in the repository's
`.mcp.json`, cannot run the interactive `login`, and need two domains on the network allowlist:
`www.reddit.com` and `ads-api.reddit.com`. Credentials go into the cloud environment's variables,
where anyone who can use that environment can read them. The full setup is in
[docs/cloud-sessions.md](docs/cloud-sessions.md).

### Briefing an agent session

A session that has the server connected still needs to know your conventions. Paste a briefing
like this into the session, or keep it in the project's `CLAUDE.md`. Replace the account line with
your own; `reddit_ads_list_accounts` shows the id, currency and time zone.

```text
You have a Reddit Ads MCP server (tools named reddit_ads_*). Use it for anything about
our Reddit ad account; do not scrape or guess.

Reading
- Start with reddit_ads_whoami to confirm the connection and whether writes are enabled.
- The ad account is <ACCOUNT_ID> (<NAME>, <CURRENCY>, time zone <ZONE>). If it is set as
  REDDIT_ADS_ACCOUNT_ID, account_id can be omitted.
- reddit_ads_get_performance_report: start_date and end_date are YYYY-MM-DD, both
  inclusive, UTC days. Default metrics are impressions, clicks, spend, ctr, cpc, ecpm.
  Add breakdowns (DATE, HOUR, CAMPAIGN_ID, AD_GROUP_ID, AD_ID, COUNTRY, COMMUNITY,
  PLACEMENT), at most 3. ctr is a fraction (0.005 = 0.5%).
- Reports return ids, not names. Resolve them with reddit_ads_list_campaigns,
  reddit_ads_list_ad_groups and reddit_ads_list_ads.
- Money in reports (spend, cpc, ecpm) is already in account currency. On campaigns and
  ad groups, use the *_amount fields (goal_value_amount, spend_cap_amount); the raw
  goal_value / spend_cap fields are microcurrency.
- Today's numbers can still move for up to 6 hours. Say so when reporting on today.
- Conversions read zero unless the campaign has a conversion pixel; do not report
  "no conversions" as a result without checking that.

Writing (only if whoami says writes_enabled: true)
- Tools: reddit_ads_create_campaign, reddit_ads_update_campaign,
  reddit_ads_create_ad_group, reddit_ads_update_ad_group,
  reddit_ads_update_ad_group_budget, reddit_ads_set_status.
- Money arguments are in account currency with at most 2 decimals (37.5 = 37.50).
- Do not guess targeting values. Look them up first: reddit_ads_search_communities
  (use name), reddit_ads_list_interests (use id), reddit_ads_search_locations (use id),
  reddit_ads_suggest_keywords, reddit_ads_list_custom_audiences (use id).
- Always call the tool with dry_run: true first, show me the request, and wait for my
  go-ahead before the real call. Argument names are snake_case; a misspelled argument
  is rejected.
- Everything is created PAUSED. Never set a status to ACTIVE, raise a budget, or
  archive/delete anything unless I asked for exactly that change.
- Reddit rejects a campaign spend_cap below its minimum (100 on a EUR account). The
  server refuses budgets above REDDIT_ADS_MAX_DAILY_BUDGET and
  REDDIT_ADS_MAX_LIFETIME_BUDGET; if you hit that, tell me instead of working around it.
- There is no tool for creating ads or creatives. Those are made in Reddit Ads Manager.
- After any write, read the entity back with reddit_ads_get_campaign or
  reddit_ads_get_ad_group and report what actually changed.
```

## Things worth knowing

- Report date ranges are inclusive UTC days: `start_date` and `end_date` are both part of the report.
- Delivery data goes back 24 months and can take up to 6 hours to stabilize.
- Reddit allows 60 report requests per minute. The server waits and retries on HTTP 429.
- Report money metrics are returned in whole currency units. Campaign and ad group objects keep
  Reddit's raw microcurrency in `goal_value`, `bid_value` and `spend_cap`, and add
  `goal_value_amount`, `bid_value_amount` and `spend_cap_amount` in whole currency units.
- Ad accounts that are only shared with a business are not returned by `reddit_ads_list_accounts`.
  Pass their id directly as `account_id`.

## Development

```bash
npm ci
npm run check          # lint, typecheck, tests with coverage, build
npm run smoke:package  # packs the build, installs it into an empty project, runs it over stdio
```

The tests use no network and no Reddit account. CI (`.github/workflows/ci.yml`) runs the same
scripts on Node 22 and 24. A release is published to npm and the MCP registry by
`.github/workflows/release.yml` when a GitHub release tagged `v<version>` is published. Layout and
conventions are in [docs/development.md](docs/development.md), the release steps in
[docs/releasing.md](docs/releasing.md); see also [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [docs/tools.md](docs/tools.md): reference for every tool
- [docs/write-safety.md](docs/write-safety.md): the write gate, scopes, budget caps and dry runs
- [docs/cloud-sessions.md](docs/cloud-sessions.md): Claude Code cloud setup
- [docs/troubleshooting.md](docs/troubleshooting.md): login, scope, rate limit and report problems
- [docs/development.md](docs/development.md): layout, scripts, tests and CI
- [docs/releasing.md](docs/releasing.md): one-time publishing setup and the steps for each release
- [CHANGELOG.md](CHANGELOG.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
