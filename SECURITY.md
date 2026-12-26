# Security policy

## Supported versions

Security fixes are released for the latest published version on npm. Older versions do not
receive fixes.

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report it privately through GitHub:
<https://github.com/zubairov/reddit-ads-mcp-server/security/advisories/new>
(repository page, Security tab, "Report a vulnerability").

Please include:

- the version (`reddit-ads-mcp-server --version`) and Node.js version
- what an attacker can do and under which conditions
- steps to reproduce, or a proof of concept

Do not include real client secrets, refresh tokens or access tokens. If a report needs
credentials to reproduce, describe how to create them.

In scope are, for example: a way to make the server send the bearer token to another host, to
read the stored token without access to the user's files, to call a write tool while writes are
disabled, or to get around a budget cap. Problems in the Reddit Ads API itself should be reported
to Reddit.

## What the server stores, and where

| Data | Where | Notes |
|---|---|---|
| Refresh token | Token file, default `~/.config/reddit-ads-mcp/credentials.json` (`$XDG_CONFIG_HOME/reddit-ads-mcp/credentials.json` when that is set, or the path in `REDDIT_ADS_TOKEN_FILE`) | Written by `login` as a new file with mode 600 that replaces the old one, so an existing file with wider permissions is tightened. The directory is created with mode 700; an existing directory keeps its mode. The file also holds the granted scopes and the time of the login |
| Access token | Memory of the server process only | Obtained from the refresh token, refreshed about a minute before it expires, never written to disk |
| Client id and client secret | Not stored by the server | Read from the environment or the `.env` file on each start |

The server stores nothing else. It has no database, cache directory or telemetry.

`reddit-ads-mcp-server logout` deletes the token file. It does not revoke the token on Reddit's
side. To revoke it, remove the app's access on Reddit.

When `REDDIT_ADS_REFRESH_TOKEN` is set, the running server uses it instead of the token file
and neither reads nor writes the file.

## Token handling

- The server sends requests to two hosts: the OAuth endpoints on `www.reddit.com` and the API on
  `ads-api.reddit.com`. Both can be changed only through the variables
  `REDDIT_ADS_AUTHORIZE_URL`, `REDDIT_ADS_TOKEN_URL` and `REDDIT_ADS_API_BASE_URL`, and `doctor`
  prints all three resolved URLs.
- The bearer token is sent only to the origin of the API base URL. Pagination URLs come from
  response bodies, and one that points to another origin is refused.
- The client secret is sent only to the token endpoint, as HTTP Basic authentication.
- `login` listens on the loopback interface only (`127.0.0.1` and `::1`), for at most 5 minutes,
  and checks the OAuth `state` value of the callback.
- `doctor` prints whether the client id, client secret and refresh token are set and how long
  they are. It does not print their values.
- Logs go to stderr. The server does not log tokens or the client secret. A warning logged when
  a request is retried includes the request URL, which contains ad account ids. Debug logging
  (`REDDIT_ADS_DEBUG=1`) adds the path of the loaded `.env` file and token refresh events with
  the granted scopes, but no token values.
- Error messages returned to the MCP client include up to 500 characters of Reddit's response
  body.

## The `.env` file in the working directory

The server loads `.env` from its working directory when `REDDIT_ADS_ENV_FILE` is not set. MCP
clients commonly start a stdio server with the project directory as working directory, so that
file can come from a repository you cloned and do not control. For this reason seven settings are
never taken from it:

- `REDDIT_ADS_ENABLE_WRITES`, `REDDIT_ADS_MAX_DAILY_BUDGET`, `REDDIT_ADS_MAX_LIFETIME_BUDGET`,
  `REDDIT_ADS_MAX_BID`, which decide whether and how much a tool call may spend
- `REDDIT_ADS_API_BASE_URL`, `REDDIT_ADS_TOKEN_URL`, `REDDIT_ADS_AUTHORIZE_URL`, which decide
  where the bearer token, the client secret and the refresh token are sent

They are read only from the environment of the server process, or from a file the operator
named in `REDDIT_ADS_ENV_FILE`. When the working-directory file contains one of them, the server
ignores it, logs a warning on start, and `doctor` lists it as `env_file_ignored=`.

What such a file can still set: the client id and secret, a refresh token, the default ad
account, the user agent, the redirect URI, the scopes requested by `login`, the token file path
and debug logging. A hostile `.env` can therefore make the server act on a different Reddit app
or account, or make `login` write the token file to a path of its choosing, but it cannot turn
on writes, lift a cap or redirect credentials. Run `login` from a directory you trust.

## Scopes and write access

- By default `login` requests the `adsread` scope only, and the server registers no tool that
  changes the ad account.
- With `REDDIT_ADS_ENABLE_WRITES=1`, `login` also requests `adsedit` and the write tools are
  registered. A refresh token with `adsedit` can change campaigns and budgets through Reddit's
  API with or without this server. Protect it accordingly.
- Write tools reject arguments they do not know, so a misspelled `dry_run` cannot turn a preview
  into a live request.
- The budget and bid caps limit what a tool call through this server may set. They are not a
  spending limit on the account. See [docs/write-safety.md](docs/write-safety.md).

## Recommendations for operators

- Keep `.env` files out of version control. This repository's `.gitignore` excludes them.
- Use a separate Reddit app, and a login without `adsedit`, wherever only reporting is needed.
- In shared environments, including Claude Code cloud environments, anyone who can use the
  environment can read its variables, the refresh token among them. See
  [docs/cloud-sessions.md](docs/cloud-sessions.md).
- Tool results contain data from the ad account (names, budgets, performance). They go to the
  MCP client and the model behind it.
