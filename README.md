# reddit-ads-mcp-server

Read-only [MCP](https://modelcontextprotocol.io) server that pulls ad performance from the
[Reddit Ads API v3](https://ads-api.reddit.com/docs/v3/api/reddit-advertising-api).
It only requests the `adsread` scope and has no tool that changes anything in the ad account.

## Tools

| Tool | What it returns |
|---|---|
| `reddit_ads_whoami` | The authenticated Reddit user, granted scopes, default ad account |
| `reddit_ads_list_accounts` | Ad accounts owned by the user's businesses (id, currency, time zone) |
| `reddit_ads_list_campaigns` | Campaigns in an ad account |
| `reddit_ads_list_ad_groups` | Ad groups, optionally for one campaign |
| `reddit_ads_list_ads` | Ads, optionally for one campaign or ad group |
| `reddit_ads_get_performance_report` | Metrics over a date range, optionally split by breakdowns |

### `reddit_ads_get_performance_report`

| Argument | Notes |
|---|---|
| `account_id` | Optional when `REDDIT_ADS_ACCOUNT_ID` is set |
| `start_date`, `end_date` | `YYYY-MM-DD`, both inclusive, UTC days |
| `fields` | Default `IMPRESSIONS, CLICKS, SPEND, CTR, CPC, ECPM, CURRENCY`. Any metric from Reddit's [metric reference](https://ads-api.reddit.com/docs/v3/guides/programs/reporting/metric-reference) |
| `breakdowns` | Up to 3 of `DATE, HOUR, CAMPAIGN_ID, AD_GROUP_ID, AD_ID, COUNTRY, REGION, COMMUNITY, PLACEMENT, ...` |
| `time_zone_id` | IANA zone for `DATE`/`HOUR` breakdowns, default UTC |
| `filter` | Reddit filter string, e.g. `campaign:id==123456` |
| `limit` | Max rows, default 500; `truncated` tells you when more exist |

Money metrics (`spend`, `cpc`, `cpv`, `ecpm`, `*_ecpa`, `conversion_*_total_value`) are converted from
Reddit's microcurrency to whole units of the account currency.

## Setup

1. **Create a Reddit app.** In Reddit Ads Manager open *Business → Developer Portal* (business admins
   only) and create an app with the redirect URI `http://localhost:8787/callback`.
2. **Configure credentials** in the environment or a `.env` file in the directory the server starts in:

   ```
   REDDIT_ADS_CLIENT_ID=...
   REDDIT_ADS_CLIENT_SECRET=...
   # optional
   REDDIT_ADS_ACCOUNT_ID=...
   REDDIT_ADS_USER_AGENT=node:reddit-ads-mcp-server:v0.1.0 (by /u/your_username)
   ```

3. **Log in once** (opens Reddit's consent page; needs the redirect URI above to be free locally):

   ```bash
   npx -y reddit-ads-mcp-server login    # stores a refresh token
   npx -y reddit-ads-mcp-server doctor   # shows the resolved config without secrets
   ```

   The refresh token is stored in `~/.config/reddit-ads-mcp/credentials.json` (mode 600). Set
   `REDDIT_ADS_REFRESH_TOKEN` instead to run without the file, e.g. in a container or cloud session.

## Use with Claude Code

On your own machine, for all projects:

```bash
claude mcp add reddit-ads --scope user \
  -e REDDIT_ADS_CLIENT_ID=... -e REDDIT_ADS_CLIENT_SECRET=... \
  -- npx -y reddit-ads-mcp-server
```

### Cloud sessions (claude.ai/code, scheduled tasks)

Cloud sessions only see servers declared in the repository's `.mcp.json`, so commit this entry to
each repo that should have the tools:

```json
{
  "mcpServers": {
    "reddit-ads": {
      "command": "npx",
      "args": ["-y", "reddit-ads-mcp-server"],
      "env": {
        "REDDIT_ADS_CLIENT_ID": "${REDDIT_ADS_CLIENT_ID:-}",
        "REDDIT_ADS_CLIENT_SECRET": "${REDDIT_ADS_CLIENT_SECRET:-}",
        "REDDIT_ADS_REFRESH_TOKEN": "${REDDIT_ADS_REFRESH_TOKEN:-}",
        "REDDIT_ADS_ACCOUNT_ID": "${REDDIT_ADS_ACCOUNT_ID:-}"
      }
    }
  }
}
```

Then, in the cloud environment's settings:

- **Environment variables:** `REDDIT_ADS_CLIENT_ID`, `REDDIT_ADS_CLIENT_SECRET`,
  `REDDIT_ADS_REFRESH_TOKEN` (and optionally `REDDIT_ADS_ACCOUNT_ID`). Copy the refresh token from a
  local login with `jq -r .refreshToken ~/.config/reddit-ads-mcp/credentials.json | pbcopy`.
  Anyone who can use the environment can read these values, so keep it a personal environment.
- **Network access:** *Limited*, with "Allow package managers" on, and these allowed domains:
  `www.reddit.com` and `ads-api.reddit.com`.

## Environment

| Variable | Purpose |
|---|---|
| `REDDIT_ADS_CLIENT_ID`, `REDDIT_ADS_CLIENT_SECRET` | Required. From the Reddit app |
| `REDDIT_ADS_REDIRECT_URI` | Must equal the app's redirect URI. Default `http://localhost:8787/callback` |
| `REDDIT_ADS_REFRESH_TOKEN` | Use instead of the token file |
| `REDDIT_ADS_ACCOUNT_ID` | Default ad account for tool calls |
| `REDDIT_ADS_USER_AGENT` | Reddit asks for `platform:app-id:version (by /u/username)` |
| `REDDIT_ADS_SCOPES` | Comma-separated override, default `adsread` |
| `REDDIT_ADS_TOKEN_FILE` | Override the credentials path |
| `REDDIT_ADS_ENV_FILE` | `.env` file to load, default `./.env` |
| `REDDIT_ADS_DEBUG=1` | Debug logs on stderr |

## Development

```bash
npm install && npm run build
npm test        # vitest, no network
npm run lint    # biome
npm run inspect # MCP Inspector against the built server
node scripts/smoke.mjs 30   # live end-to-end check, needs a completed login
```

## Limits worth knowing

- Reddit allows 60 report requests per minute per authorized user; the client backs off on HTTP 429.
- Delivery data goes back 24 months and can take up to 6 hours to stabilize.
- Ad accounts that are only *shared with* a business are not returned by `reddit_ads_list_accounts`;
  pass their id directly as `account_id`.
