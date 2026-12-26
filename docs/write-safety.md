# Write safety

The write tools can spend money. This page describes what the server does to keep a mistaken tool
call from doing so, what it does not do, and how to work with the tools.

## What the server enforces

| Guard | Behaviour |
|---|---|
| Write gate | Without `REDDIT_ADS_ENABLE_WRITES` set to `1` or `true`, no write tool is registered. An MCP client cannot see or call them |
| OAuth scope | `login` requests `adsedit` only when writes are enabled. A token without it is rejected by Reddit on every write |
| Budget caps | A daily budget above `REDDIT_ADS_MAX_DAILY_BUDGET`, or a lifetime budget or campaign spend cap above `REDDIT_ADS_MAX_LIFETIME_BUDGET`, is refused before any request is sent |
| Bid cap | A `bid` above `REDDIT_ADS_MAX_BID` is refused before any request is sent, on ad group create and on bid change |
| Lifetime pace | A lifetime budget must also average at most `REDDIT_ADS_MAX_DAILY_BUDGET` per day of its flight, on create, on budget change and when the schedule is changed |
| Strict arguments | A write tool rejects any argument it does not know. `dryRun: true` or `spendCap: 50` is an input error, not a dropped setting |
| Trusted settings only | The write gate, the budget and bid caps and the URL overrides are ignored in a `.env` file found in the working directory |
| Paused by default | `reddit_ads_create_campaign` and `reddit_ads_create_ad_group` send `configured_status: PAUSED` unless the call passes `status: "ACTIVE"` |
| Dry run | Every write tool takes `dry_run: true` and then returns the exact request instead of sending it |
| Money units | Money arguments are whole currency units. Negative values, zero, non-numbers and more than 2 decimals are rejected |
| No duplicate creates | A create that fails with a 5xx response is not retried |
| Archive and delete | Only `reddit_ads_set_status` accepts `ARCHIVED` and `DELETED`, and it is the only tool marked `destructiveHint: true` |

## The write gate

Writes are enabled only by `REDDIT_ADS_ENABLE_WRITES=1` or `REDDIT_ADS_ENABLE_WRITES=true`
(case-insensitive) in the environment of the server process. Any other value, including `yes`
and `on`, leaves the server read-only.

The variable, like the budget and bid caps, has to come from the process environment (the `env`
block of the MCP client configuration, `-e` in `claude mcp add`, or the shell) or from a file
named in `REDDIT_ADS_ENV_FILE`. A `.env` file that the server finds in its working directory
cannot set it: the server may have been started inside a repository someone else wrote. In that
case the server logs a warning, stays read-only, and `doctor` prints the skipped names as
`env_file_ignored=`.

Enabling writes changes three things:

- The six write tools are registered. See [tools.md](tools.md#write-tools).
- The default OAuth scopes requested by `login` become `adsread,adsedit`.
- The server's MCP instructions tell the client that write tools exist, how money is expressed
  and what the budget and bid caps are.

To check the state, run `reddit-ads-mcp-server doctor` (it prints `writes=enabled` or
`writes=disabled`, `scopes=`, `max_daily_budget=`, `max_lifetime_budget=` and `max_bid=`) or call
`reddit_ads_whoami` and read `writes_enabled`.

## Scopes and logging in again

Reddit fixes the scopes of a refresh token when it is issued. A token from a read-only login
carries `adsread` only, and setting `REDDIT_ADS_ENABLE_WRITES=1` afterwards does not change that:
the write tools appear, and Reddit rejects their requests.

To grant `adsedit`, run the login again with writes enabled:

```bash
REDDIT_ADS_ENABLE_WRITES=1 npx -y reddit-ads-mcp-server login
npx -y reddit-ads-mcp-server doctor
```

The login ends with `Saved refresh token to <path> (scopes: ...)`, and `doctor` shows the granted
scopes of the stored token in its `token_file=` line. The new token replaces the old one in the
token file.

Notes:

- `REDDIT_ADS_SCOPES` overrides the default scope list in both modes. If you set it, include
  `adsedit` yourself.
- If you run the server with `REDDIT_ADS_REFRESH_TOKEN` (for example in a cloud session), that
  variable must hold a token from a login made with writes enabled. Copy the new token after
  logging in again.
- When a write fails with HTTP 401 or 403 and the token has no `adsedit` scope, the error message
  says so and names the fix.
- To go back to read-only, unset `REDDIT_ADS_ENABLE_WRITES`. To also drop the scope, log in again
  without it.

## Budget caps

| Variable | Default | Applies to |
|---|---|---|
| `REDDIT_ADS_MAX_DAILY_BUDGET` | `1000` | `budget` of a daily-budget ad group, on create and on budget update |
| `REDDIT_ADS_MAX_LIFETIME_BUDGET` | `20000` | `budget` of a lifetime-budget ad group, and `spend_cap` of a campaign, on create and on update |

Both are in whole units of the account currency. The server does not know or convert currencies:
a cap of `1000` means 1000 EUR in a EUR account and 1000 USD in a USD account.

The defaults are high. Set the caps to the largest amounts you would approve without looking:

```
REDDIT_ADS_ENABLE_WRITES=1
REDDIT_ADS_MAX_DAILY_BUDGET=100
REDDIT_ADS_MAX_LIFETIME_BUDGET=2000
REDDIT_ADS_MAX_BID=5
```

Behaviour:

- The check runs while the request is built. A refused call sends nothing, and the error names
  the variable:
  `Refused: daily budget of 5000 exceeds the daily budget cap of 1000 set by REDDIT_ADS_MAX_DAILY_BUDGET.`
- A dry run applies the same caps.
- An amount equal to the cap is allowed.
- A cap of `0` refuses every budget.
- A cap that is not a non-negative number stops the server at startup with a `ConfigError`. It
  does not fall back to the default.
- `reddit_ads_update_ad_group_budget` reads the ad group first to learn whether its budget is
  daily or lifetime, then applies the matching cap. If `budget_type` is given, the cap of that
  type is checked before the read; if not, the larger of the two caps is. See
  [tools.md](tools.md#reddit_ads_update_ad_group_budget).

### Lifetime budgets and the daily cap

A lifetime budget is spent over its flight, from `start_time` to `end_time`. Checked against the
lifetime cap alone, the whole lifetime cap could be scheduled into a single hour. So a lifetime
budget must also satisfy

```
budget <= REDDIT_ADS_MAX_DAILY_BUDGET x days of the flight
```

where the days are the flight length rounded up to whole days, at least 1. With the default caps
a lifetime budget of 20000 needs a flight longer than 19 days, and a flight of one hour allows at
most 1000. The check runs in three places:

- `reddit_ads_create_ad_group` with `budget_type: "lifetime"`, before anything is sent.
- `reddit_ads_update_ad_group_budget` on a lifetime-budget ad group, after the ad group was read,
  using its stored `start_time` and `end_time`.
- `reddit_ads_update_ad_group` when `start_time` or `end_time` is given: the ad group is read,
  and if it has a lifetime budget, that budget is checked against the new flight. A shorter
  flight raises daily spend exactly as a larger budget does.

A refused call reads `Refused: lifetime budget of 20000 over a flight of 1 day(s) averages 20000
per day, above the daily budget cap of 1000 set by REDDIT_ADS_MAX_DAILY_BUDGET.`

The check is skipped when the flight is not known: the stored ad group has no `start_time` or
`end_time`, or `end_time: null` removes the end. A dry run of `reddit_ads_update_ad_group` or
`reddit_ads_update_ad_group_budget` reads nothing, so it cannot make this check either, and says
so in `notes`. It is an average: Reddit may spend a lifetime budget unevenly across the flight.

## Bid cap

| Variable | Default | Applies to |
|---|---|---|
| `REDDIT_ADS_MAX_BID` | `50` | `bid` of `reddit_ads_create_ad_group` and `reddit_ads_update_ad_group`, for every bid strategy that takes a bid |

A bid is paid per event (a click, 1000 impressions, a video view), so a slipped decimal point
costs far more than its size suggests: `500` typed for `0.50` is a thousand times the intended
bid and still far below both budget caps. The bid cap catches that. It is in whole units of the
account currency, like the budget caps, and follows the same rules:

- The check runs while the request is built. A refused call sends nothing, and the error names
  the variable:
  `Refused: bid of 500 exceeds the bid cap of 50 set by REDDIT_ADS_MAX_BID.`
- A dry run applies the same cap.
- A bid equal to the cap is allowed.
- A cap of `0` refuses every bid. `BIDLESS` ad groups, which take no bid, can still be created.
- A cap that is not a non-negative number stops the server at startup with a `ConfigError`.
- It cannot be set from a `.env` file found in the working directory.

These two arguments are the only way a bid reaches Reddit through this server. One cap covers
all bid types and strategies: it does not know that 50 is a high CPC and an ordinary target
cost per conversion. For `TARGET_CPX` ad groups whose target cost per action is above 50, raise
`REDDIT_ADS_MAX_BID`; for click and view bidding a much lower value is the tighter guard.

## What the caps do not cover

The caps limit the amounts a single tool call may set. They are not a spending limit.

- The bid cap is one number for every bid type. It stops a slipped decimal point, not a bid
  that is merely too high for its auction. Compare a planned bid with
  `reddit_ads_get_bid_suggestion`.
- The number of campaigns and ad groups is not limited. Ten ad groups at the daily cap spend ten
  times the daily cap.
- A daily budget has no total. An ad group without `end_time` keeps spending its daily budget
  until it is paused.
- Activating an entity is not capped. `reddit_ads_set_status` with `ACTIVE` resumes whatever
  budget the entity already has, including budgets set in Reddit Ads Manager above the caps.
- Campaigns that use campaign budget optimization are outside these tools: the server does not
  create them and refuses to change the budget of their ad groups.
- The caps are read from the environment of the server process, or from the file named in
  `REDDIT_ADS_ENV_FILE`. Anyone who can change either can raise them.

For a limit on what one campaign can spend in total, set its `spend_cap`.

## Dry run

`dry_run: true` validates the arguments, applies the caps, builds the request and returns it:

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
        "spend_cap": 500000000
      }
    }
  }
}
```

A dry run makes no network request and needs no login. It only shows what the server would send.
It cannot tell whether Reddit would accept the request: an unknown campaign id, a bid below
Reddit's minimum or an invalid combination of objective and bid type shows up only on the live call.
The checks that need the stored ad group (its budget type and the lifetime pace) are also made
only by the live call.

The argument is spelled `dry_run`. Because write tools reject unknown arguments, `dryRun`,
`dryrun` or `dry-run` fail with an input error and send nothing. The `url` in the result is built
by the same code that the HTTP client uses, so it is the URL a live call requests.

## Retries

The HTTP client retries a rate-limited request (HTTP 429) up to 3 times, because Reddit did not
process it. Updates (`PATCH`) are also retried on 5xx responses, since they set absolute values
and can be repeated safely. A create (`POST`) is not retried on a 5xx response, because Reddit
may already have created the entity.

If a create fails with a 5xx error, list the campaigns or ad groups before calling it again, and
create only what is missing.

## Recommended workflow for an agent

This is the order in which an agent should create a campaign. Each step uses one tool.

1. Call `reddit_ads_whoami`. Continue only if `writes_enabled` is `true` and `scopes` contains
   `adsedit`.
2. Call `reddit_ads_list_accounts` and pick the ad account. Note its `currency`: all amounts
   below are in that currency.
3. Call `reddit_ads_list_funding_instruments` and pick one with `is_servable: true`.
4. Agree the plan with the user before writing anything: objective, daily or lifetime budget,
   bid strategy and bid, schedule, targeting. State every amount with its currency. Take
   targeting values from the lookup tools instead of guessing them:
   `reddit_ads_search_communities`, `reddit_ads_list_interests`, `reddit_ads_search_locations`,
   `reddit_ads_suggest_keywords` and `reddit_ads_list_custom_audiences`.
5. Optionally call `reddit_ads_get_bid_suggestion` with the planned targeting and budget, and
   compare the planned bid with the suggested range.
6. Call `reddit_ads_create_campaign` with `dry_run: true`, check the request, then call it again
   without `dry_run`. Leave `status` out so the campaign is created paused. Keep the returned
   campaign id.
7. Call `reddit_ads_create_ad_group` the same way: dry run first, then live, paused.
8. Read back what was created with `reddit_ads_get_campaign` and `reddit_ads_get_ad_group`.
   Check `goal_value_amount`, `bid_value_amount`, `spend_cap_amount`, the schedule and the
   targeting against the plan.
9. Tell the user that ads have to be added in Reddit Ads Manager. This server does not create
   ads.
10. Activate only after the user confirms, with `reddit_ads_set_status` and `status: "ACTIVE"`,
    for the ad group and the campaign.

Rules for the agent:

- Ask the user before activating anything, raising a budget or bid, archiving or deleting.
- Never pass `status: "ACTIVE"` on a create unless the user asked for the entity to go live
  immediately.
- Use `ARCHIVED` and `DELETED` only when the user asked for exactly that. They may not be
  reversible.
- To change an existing ad group's targeting, read the current targeting first and send the
  complete new object. `targeting` replaces the old one as a whole.
- Pass `budget_type` to `reddit_ads_update_ad_group_budget`. The call is then refused if the ad
  group's budget is of the other type, which catches a daily amount meant as a lifetime amount.
- After a failed create, list before retrying.

## Recommendations for the operator

- Keep writes off in any setup that only needs reporting.
- Set the budget caps and the bid cap explicitly when you enable writes.
- Enable writes per project or per session, not in a user-wide configuration, if only some of
  your work needs them.
- Use your MCP client's permission prompts for the write tools. The tool annotations
  (`readOnlyHint`, `destructiveHint`) are there for clients that act on them.
- In shared or cloud environments, remember that the refresh token there can write to the ad
  account. See [cloud-sessions.md](cloud-sessions.md).
