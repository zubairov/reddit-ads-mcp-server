# Claude Code cloud sessions

How to use the server in Claude Code sessions that run in the cloud (claude.ai/code and scheduled
tasks) instead of on your machine.

Three things differ from a local setup:

- A cloud session only sees MCP servers declared in the repository's `.mcp.json`. Servers added
  with `claude mcp add --scope user` on your machine are not available.
- The interactive `login` command cannot run there, because it waits for a browser redirect to
  `localhost`. The refresh token comes from a login on your machine and is passed in as
  `REDDIT_ADS_REFRESH_TOKEN`.
- Outbound network access is restricted, so Reddit's two hosts must be allowed.

## 1. Log in on your machine

```bash
npx -y reddit-ads-mcp-server login
```

If the cloud sessions should use the write tools, log in with writes enabled instead, so the
token carries the `adsedit` scope:

```bash
REDDIT_ADS_ENABLE_WRITES=1 npx -y reddit-ads-mcp-server login
```

Copy the refresh token from the token file (macOS shown; the default path is
`~/.config/reddit-ads-mcp/credentials.json`):

```bash
jq -r .refreshToken ~/.config/reddit-ads-mcp/credentials.json | pbcopy
```

## 2. Add the server to `.mcp.json`

Commit this entry to every repository whose cloud sessions should have the tools. The values are
references to environment variables, so no secret is committed:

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

`${VAR:-}` expands to an empty string when the variable is not set. The server treats an empty
value as not set, so the same file works on machines that do not define every variable.

To allow the write tools, add these lines to `env`:

```json
"REDDIT_ADS_ENABLE_WRITES": "${REDDIT_ADS_ENABLE_WRITES:-}",
"REDDIT_ADS_MAX_DAILY_BUDGET": "${REDDIT_ADS_MAX_DAILY_BUDGET:-}",
"REDDIT_ADS_MAX_LIFETIME_BUDGET": "${REDDIT_ADS_MAX_LIFETIME_BUDGET:-}",
"REDDIT_ADS_MAX_BID": "${REDDIT_ADS_MAX_BID:-}"
```

With these lines the write tools stay off until the cloud environment sets
`REDDIT_ADS_ENABLE_WRITES` to `1` or `true`. An empty cap falls back to its default (1000 per
day, 20000 lifetime, 50 per bid).

To pin a version, use `"args": ["-y", "reddit-ads-mcp-server@0.2.0"]`. Without a version `npx`
resolves the `latest` dist-tag.

## 3. Configure the cloud environment

In the environment's settings (claude.ai/code, environment selector, settings icon):

**Environment variables**

| Variable | Needed | Value |
|---|---|---|
| `REDDIT_ADS_CLIENT_ID` | yes | Client id of the Reddit app |
| `REDDIT_ADS_CLIENT_SECRET` | yes | Client secret of the Reddit app |
| `REDDIT_ADS_REFRESH_TOKEN` | yes | The token copied in step 1 |
| `REDDIT_ADS_ACCOUNT_ID` | no | Default ad account for tool calls |
| `REDDIT_ADS_ENABLE_WRITES` | no | `1` to register the write tools |
| `REDDIT_ADS_MAX_DAILY_BUDGET` | no | Daily budget cap, in account currency units |
| `REDDIT_ADS_MAX_LIFETIME_BUDGET` | no | Lifetime budget and spend cap limit, in account currency units |
| `REDDIT_ADS_MAX_BID` | no | Bid cap, in account currency units |

A variable reaches the server only if `.mcp.json` passes it on in `env` as shown in step 2.

**Network access**

Set network access to *Limited*, turn on "Allow package managers" (needed for `npx` to download
the package), and add these allowed domains:

- `www.reddit.com` (OAuth token endpoint)
- `ads-api.reddit.com` (Ads API)

## 4. Check it

Start a cloud session in the repository and ask for `reddit_ads_whoami`. The result shows the
Reddit user, the granted scopes, the default account and `writes_enabled`.

## Security caveats

- Environment variables of a cloud environment can be read by anyone who can use that
  environment, and by any code or prompt that runs in its sessions. Keep an environment that
  holds these values personal. Do not put them in an environment shared with people who should
  not have access to the ad account.
- `login` asks Reddit for a permanent refresh token (`duration=permanent`). Treat it as valid
  until the app's access is revoked on Reddit, and rotate it if the environment may have been
  exposed.
- A token with `adsedit` can change campaigns and budgets through Reddit's API directly. The
  budget caps of this server apply only to calls made through this server. Give cloud
  environments a token from a read-only login unless they need to write.
- If Reddit ever returns a new refresh token, a server running from `REDDIT_ADS_REFRESH_TOKEN`
  cannot store it. It logs the warning `reddit rotated the refresh token; update
  REDDIT_ADS_REFRESH_TOKEN` on stderr, and the variable has to be updated by hand.
- `.mcp.json` is committed. Keep only `${VAR}` references in it, never the values.

## Limits in cloud sessions

- `login`, `logout` and the token file are not used. `REDDIT_ADS_SCOPES` has no effect there,
  because scopes are fixed when the token is issued.
