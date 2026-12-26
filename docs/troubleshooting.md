# Troubleshooting

Start with these two:

```bash
npx -y reddit-ads-mcp-server doctor            # resolved configuration, no secrets
REDDIT_ADS_DEBUG=1 npx -y reddit-ads-mcp-server # debug logs on stderr
```

`doctor` prints which `.env` file was loaded and which of its settings were ignored, whether the
client id, secret and refresh token are set, the token file with its granted scopes, the redirect
URI, the requested scopes, whether writes are enabled, the budget and bid caps, the default
account, the user agent, and the API, token and authorize URLs.

The server logs JSON lines to stderr. stdout carries only MCP messages.

## Login

### `Missing REDDIT_ADS_CLIENT_ID and REDDIT_ADS_CLIENT_SECRET`

The credentials are not in the environment and no `.env` file with them was found. The file is
looked up in the directory the command runs in, or at `REDDIT_ADS_ENV_FILE`. `doctor` shows
`env_file=(none found)` when nothing was loaded. Variables already set in the environment win
over the file.

### `Timed out waiting for the Reddit authorization callback`

`login` waits 5 minutes for the browser to be redirected to the redirect URI. It times out when
the redirect never reaches the machine running the command. Common causes:

- The consent page was not opened, or was opened and not approved.
- The browser runs on a different machine than the command (SSH, container, remote editor), so
  `localhost` in the browser is not the machine that is listening. Run `login` on the machine
  with the browser, or forward the port (`ssh -L 8787:localhost:8787 ...`).

Run `login` again. Each run prints a new URL. An old URL fails with `State mismatch`.

### `Could not listen on http://localhost:8787/callback`

Another process uses the port. Stop it, or choose another port: change the redirect URI of the
Reddit app in the Developer Portal and set `REDDIT_ADS_REDIRECT_URI` to exactly the same value,
for example `http://localhost:8899/callback`.

### Redirect URI mismatch

Reddit only redirects to the URI registered for the app. If `REDDIT_ADS_REDIRECT_URI` (default
`http://localhost:8787/callback`) differs from it in any character, including the scheme, the
port, the path or a trailing slash, Reddit shows an error instead of the consent page, or the
token exchange fails after the redirect. Make both values identical.

The `login` command also requires the redirect URI to be an `http://localhost` or
`http://127.0.0.1` URL, because it starts a local listener on it. Otherwise it stops with
`REDDIT_ADS_REDIRECT_URI must be an http://localhost URL for the login command`.

### `Reddit authorization failed: access_denied`

The consent page was declined. Run `login` again and approve it.

### `Reddit token request failed (HTTP 401)`

Reddit rejected the client id and secret. Check both values against the app in the Developer
Portal. Look for stray spaces or quotes in the `.env` file.

### `Reddit did not return a refresh token`

Reddit answered the login without a refresh token. Run `login` again. If it persists, open an
issue with the output of `doctor`.

## Authentication while the server runs

### `No Reddit Ads refresh token found`

The server has no token: there is no token file at the path `doctor` shows, and
`REDDIT_ADS_REFRESH_TOKEN` is not set. Run `login` as the same OS user that runs the server, or
set the variable. If you changed `REDDIT_ADS_TOKEN_FILE` or `XDG_CONFIG_HOME` for one of the two
commands, they look in different places.

### `Reddit token request failed ... invalid_grant`

The refresh token is no longer accepted, for example because the app's access was revoked or the
token belongs to a different app than `REDDIT_ADS_CLIENT_ID`. Run `login` again. If the token
comes from `REDDIT_ADS_REFRESH_TOKEN`, update the variable with the new token.

### HTTP 401 on a tool call

The server refreshes the access token and repeats the request once on a 401. An error that still
says `failed with HTTP 401` means Reddit rejects the fresh token too. Check the scopes (next
section) and log in again.

## Scope and permission errors

### The write tools are missing

They are registered only when the server process has `REDDIT_ADS_ENABLE_WRITES` set to `1` or
`true`. Check `writes_enabled` in `reddit_ads_whoami`, or `writes=` in `doctor` run with the same
environment. Setting the variable in your shell does not help if the MCP client starts the server
with its own environment: pass it in the client's server configuration (`-e` for
`claude mcp add`, the `env` block in `.mcp.json`). Restart the server after changing it.

### HTTP 401 or 403 on a write tool

The usual cause is a token without the `adsedit` scope, from a login made before writes were
enabled. The error then ends with:

```
The stored login has scopes "adsread", without "adsedit". Run "reddit-ads-mcp-server login" again with REDDIT_ADS_ENABLE_WRITES=1 so the edit scope is granted.
```

Do that, and if the server uses `REDDIT_ADS_REFRESH_TOKEN`, replace its value with the new token.
`reddit_ads_whoami` shows the scopes of the token in use. See
[write-safety.md](write-safety.md#scopes-and-logging-in-again).

If the token has `adsedit` and the write still fails with 403, the Reddit user lacks the
permission on that ad account. Check the user's role in the business that owns the account.

### HTTP 403 or 404 on a read tool

The authenticated user cannot access the ad account, campaign or ad group, or the id is wrong.
Compare the id with `reddit_ads_list_accounts`. Accounts that are only shared with a business are
not in that list but can still be used by passing their id as `account_id`.

### `No ad account given`

The call has no `account_id` and `REDDIT_ADS_ACCOUNT_ID` is not set. Pass the id, or set the
variable.

## Rate limits (HTTP 429)

Reddit allows 60 report requests per minute. Other endpoints have their own limits.

On a 429 the server waits and retries, up to 3 times per request. The wait comes from the
`Retry-After` header, else from Reddit's `RateLimit` header, else from exponential backoff, and
is at most 30 seconds per attempt. A tool call can therefore take over a minute before it fails
with `failed with HTTP 429`.

If you see 429 errors:

- Ask for fewer, larger reports. One report with a `CAMPAIGN_ID` or `DATE` breakdown replaces
  many reports filtered to one campaign or one day.
- Do not run many report calls in parallel.
- Wait a minute before retrying.

## Server errors (HTTP 5xx)

Reads and updates are retried up to 3 times. A create (`reddit_ads_create_campaign`,
`reddit_ads_create_ad_group`) is not retried on a 5xx response, because Reddit may have created
the entity anyway. After such an error, list the campaigns or ad groups before creating again.

## Reports

### The report is empty or has zeros

- Nothing delivered in the range. Check the campaign's `effective_status` and schedule.
- The range is in UTC days. See [date semantics](#date-semantics).
- The data is fresh. Metrics can take up to 6 hours to stabilize. `metrics_updated_at` in the
  result is when Reddit last refreshed them.
- The `filter` matches nothing. Try the call without it. Filter values are exact for `==`.
- The wrong ad account is used. The result echoes `account_id`.
- The range is older than 24 months.

### Numbers differ from Reddit Ads Manager

- This server's date range is in UTC days. A dashboard that shows days in the account's time
  zone covers different 24 hours for the same date.
- Recent numbers change for up to 6 hours, and late conversions can change older days.
- `truncated: true` means the report has more rows than `limit`. Totals computed from the
  returned rows are then too low. Raise `limit` (up to 5000) or use fewer breakdowns.

### Money looks a million times too large or too small

Report money metrics (`spend`, `cpc`, `cpv`, `ecpm`, `*_ecpa`) are already in whole currency
units. Do not divide them again. `goal_value`, `bid_value` and `spend_cap` on campaigns and ad
groups are raw microcurrency: read the `*_amount` sibling instead. Tool arguments are always
whole currency units.

### `Unknown breakdown(s)`

The value is not in the list in [tools.md](tools.md#reddit_ads_get_performance_report). Reddit
rejects some combinations of valid breakdowns, for example `HOUR` over more than 7 days, or two
of `KEYWORD`, `COMMUNITY`, `INTEREST`, `LANGUAGE` together.

### HTTP 400 with an unknown field

`fields` are passed to Reddit as given, in upper case. Check the name in Reddit's
[metric reference](https://ads-api.reddit.com/docs/v3/guides/programs/reporting/metric-reference).

## Date semantics

- `start_date` and `end_date` are both inclusive. `2026-12-01` to `2026-12-01` is one full day,
  and `2026-12-01` to `2026-12-07` is seven days.
- The range is in UTC days: it starts at `start_date` 00:00 UTC and includes all of `end_date` in UTC.
- `time_zone_id` sets the time zone of the `DATE` and `HOUR` breakdown values. It does not move
  the range.
- The `HOUR` breakdown needs a range of 7 days or less.
- Delivery data goes back 24 months.
- `start_time` and `end_time` of ad groups are different: they are full ISO 8601 timestamps and
  must include a time zone, for example `2027-01-15T00:00:00Z`.

## Write tools

### Writes stay disabled, or a cap keeps its default, although `.env` sets it

`doctor` shows `env_file_ignored=REDDIT_ADS_ENABLE_WRITES,...` and the server logs `ignored
safety settings in the working directory .env`. `REDDIT_ADS_ENABLE_WRITES`, the budget and bid
caps and the three URL overrides are not read from a `.env` file that was only found in the working
directory. Set them in the server's environment (the `env` block of the MCP client
configuration, or `-e` with `claude mcp add`), or point `REDDIT_ADS_ENV_FILE` at the file. See
[SECURITY.md](../SECURITY.md#the-env-file-in-the-working-directory).

### An input validation error naming an unrecognized key

Write tools reject arguments they do not define, so that a misspelled `dry_run` or `spend_cap`
cannot be dropped silently. Argument names are snake_case: `dry_run`, `spend_cap`, `budget_type`,
`start_time`. The full lists are in [tools.md](tools.md#write-tools).

### `... is not a valid id`

An id of `.` or `..` was passed. Use the id as returned by the list tools.

### `Refused: lifetime budget of ... averages ... per day, above the daily budget cap`

A lifetime budget may not average more than `REDDIT_ADS_MAX_DAILY_BUDGET` per day of its flight.
The same message appears when `reddit_ads_update_ad_group` shortens the flight of an ad group
whose existing lifetime budget would then exceed that average. Lengthen the flight, lower the
budget or raise the cap. See
[write-safety.md](write-safety.md#lifetime-budgets-and-the-daily-cap).

### `must be an ISO 8601 timestamp with seconds and a time zone`

`start_time` and `end_time` need the form `2027-01-15T00:00:00Z` or
`2027-01-15T09:00:00+01:00`, with seconds, and must name a real date and time.

### `Refused: ... exceeds the ... budget cap`

The amount is above `REDDIT_ADS_MAX_DAILY_BUDGET` or `REDDIT_ADS_MAX_LIFETIME_BUDGET`. Nothing
was sent. Lower the amount, or raise the cap in the server's environment and restart it. Check
first that the amount is in whole currency units and not microcurrency.

### `Refused: bid of ... exceeds the bid cap`

The bid is above `REDDIT_ADS_MAX_BID` (default 50). Nothing was sent. Check first that the bid
is in whole currency units (`0.5` for half a unit, not `500000` and not `50`). If the bid is
meant, for example a `TARGET_CPX` target cost per conversion above 50, raise the cap in the
server's environment and restart it. See [write-safety.md](write-safety.md#bid-cap).

### The server does not start after setting a cap

A cap that is not a non-negative number (for example `1,000` or `100 EUR`) stops the server with
`REDDIT_ADS_MAX_DAILY_BUDGET must be a non-negative number of currency units`. The same holds
for `REDDIT_ADS_MAX_LIFETIME_BUDGET` and `REDDIT_ADS_MAX_BID`. The message is in the server's
stderr log.

### `must have at most 2 decimal places`

Money arguments accept at most 2 decimals. Round the amount.

### `bid must be omitted when bid_strategy is BIDLESS` and `bid is required when bid_strategy is ...`

See the bid strategy table in [tools.md](tools.md#reddit_ads_create_ad_group).

### `end_time (and start_time) is required for a lifetime budget`

A lifetime budget needs a schedule. Pass both `start_time` and `end_time`.

### `Refused: budget_type is "lifetime" but ad group ... has a daily budget`

`reddit_ads_update_ad_group_budget` checked the ad group and found the other budget type. The
budget type of an existing ad group cannot be changed. Call again with the amount meant for the
type the ad group has.

### `Refused: ad group ... has goal_type null`

The ad group has no daily or lifetime budget of its own, which is the case when its campaign uses
campaign budget optimization. This server does not change such budgets.

### HTTP 400 from Reddit on a create or update

The server checks only what it can know locally. Reddit decides whether the objective, bid type,
optimization goal, targeting ids and pixel fit together, and its error body is included in the
tool error (first 500 characters). Use `dry_run: true` to see the exact request that was sent.

### `effective_status` did not change after a status change

`configured_status` is what you set. `effective_status` is computed by Reddit and can lag by a
few minutes, or stay different for another reason, such as a paused campaign above an active ad
group or a pending review.

## Still stuck

Open an issue at <https://github.com/zubairov/reddit-ads-mcp-server/issues> with the output of
`doctor` (it contains no secrets), the tool call and the error text. Remove account ids if you
do not want them public. Do not post tokens or the client secret.

## Reddit rejects a spend cap or budget as too low

Reddit applies its own minimums on top of this server's caps. A campaign `spend_cap` below the
minimum fails with HTTP 400 and a message such as `Input should be greater than or equal to
100000000` (microcurrency, so 100 in account currency; observed on a EUR account on 2026-12-26).
Nothing is created when this happens. Raise the value and call the tool again.
