# Development

## Requirements

- Node.js 22.12 or later. `.nvmrc` pins 24, which CI uses for lint, typecheck, build and release.
- npm. The lockfile is `package-lock.json`, and CI installs with `npm ci`.

```bash
git clone https://github.com/zubairov/reddit-ads-mcp-server.git
cd reddit-ads-mcp-server
npm ci
npm run check
```

## Layout

```
src/
  index.ts            CLI entry: login, logout, doctor, --help, --version, or the stdio server
  server.ts           Builds the McpServer and the MCP instructions
  version.ts          VERSION, read from package.json
  config.ts           Reads every environment variable into ResolvedConfig
  safety.ts           Write gate, OAuth scope lists, budget and bid caps, lifetime pace check
  dotenv.ts           Loads the .env file; lists the settings a working-directory .env may not set
  logging.ts          JSON logger on stderr
  auth/
    login.ts          Authorization-code flow with a local callback listener
    tokens.ts         Token endpoint client and TokenManager (refresh, caching)
    storage.ts        Token file read, write, delete
    errors.ts         AuthError, NotLoggedInError
  reddit/
    http.ts           Authenticated JSON client: retries, 401 refresh, pagination, origin check, path ids
    api.ts            Read endpoints, report request, money normalization of report rows
    write.ts          Request builders for every write, enum lists, RedditAdsWriteApi
    money.ts          Currency units to microcurrency and back, *_amount siblings
    targeting.ts      Targeting keys and enums
  tools/
    register.ts       Read tools, and the switch that registers write tools
    write.ts          Write tools
    shared.ts         Shared zod schemas and result helpers
tests/                vitest tests, no network
scripts/
  smoke.mjs           Live end-to-end check against a real account
  call.mjs            Calls one tool on the built server and prints the result
.github/
  workflows/          ci.yml, release.yml, codeql.yml
  scripts/smoke-package.mjs   Offline check of the packed tarball
docs/                 User documentation
server.json           Metadata for the MCP registry
```

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | `tsc` into `dist/` and marks `dist/index.js` executable |
| `npm run dev` | `tsc --watch` |
| `npm start` | Runs the built server over stdio |
| `npm test` | `vitest run` |
| `npm run test:watch` | vitest in watch mode |
| `npm run test:coverage` | Tests with v8 coverage and the thresholds from `vitest.config.ts` |
| `npm run lint` | `biome check .` (lint and format check) |
| `npm run format` | `biome format --write .` |
| `npm run typecheck` | `tsc --noEmit -p tsconfig.test.json`, which covers `src/`, `tests/` and `vitest.config.ts` |
| `npm run check` | lint, typecheck, tests with coverage, build. Run this before opening a pull request |
| `npm run smoke:package` | Packs the package, installs the tarball into an empty temp project and talks MCP to it. Needs a prior build |
| `npm run inspect` | Builds, then opens the MCP Inspector against the built server |

Two scripts talk to the real Reddit API and need a completed `login`. They are not part of CI:

```bash
node scripts/smoke.mjs 30     # whoami, accounts, campaigns, reports over the last 30 days
node scripts/call.mjs reddit_ads_list_campaigns '{"limit":5}'
```

Both start the built server with your environment. If `REDDIT_ADS_ENABLE_WRITES` is set there,
`call.mjs` can change the ad account. Use `dry_run` when trying a write tool.

## Code style

- TypeScript, strict, ESM. Relative imports carry the `.js` suffix.
- zod v4 for tool input schemas.
- Biome formats and lints: 2 spaces, single quotes, 100 columns.
- Comments state a constraint that the code cannot show. They do not restate the code.
- The server writes to stdout only through the MCP transport. Diagnostics go to stderr through
  `log` in `src/logging.ts`. `--help` and `--version` print to stdout; they never start the
  transport.
- A write tool's `inputSchema` is a `z.strictObject`, so unknown arguments are rejected. Build
  ids into paths with `pathId` from `src/reddit/http.ts`.
- A setting that affects spending or where credentials go belongs in `PROTECTED_KEYS` in
  `src/dotenv.ts`.

## Testing

Tests run with vitest and must not use the network or any credentials.

- `tests/helpers.ts` has `testConfig()` for a `ResolvedConfig` and `fakeFetch()`, a `fetch`
  stand-in that records calls and answers from a routing function. `RedditHttpClient` and
  `TokenManager` take the fetch implementation as a constructor argument.
- Tool-level tests build the server with `buildServer()` and connect an MCP client through the
  SDK's `InMemoryTransport`, so they exercise the registered schemas, annotations and handlers.
- Request builders in `src/reddit/write.ts` are pure functions and are tested without any HTTP.
- Coverage is measured over `src/**/*.ts` with thresholds of 85% lines, functions and statements
  and 75% branches. `src/index.ts` is excluded because it runs `main()` on import. The package
  smoke test runs it as a child process instead.

When you add a write path, test at least: the exact method, path and body of the request, the
budget cap refusal with no HTTP call, the dry run with no HTTP call, and the retry behaviour.

Nothing in the test suite or in CI calls the real Reddit API. A change that depends on how Reddit
behaves has to be checked against the OpenAPI specification
(<https://ads-api.reddit.com/docs/v3/>) and, where possible, by hand against a real account. Say
in the pull request which of the two you did.

## Adding or changing a tool

1. Check field names, required fields and enum values against Reddit's API reference.
2. For a read: add the endpoint to `src/reddit/api.ts` and register the tool in
   `src/tools/register.ts` with `readOnlyHint: true`.
3. For a write: add a request builder to `src/reddit/write.ts` and register the tool in
   `src/tools/write.ts`. A write tool must take money in whole currency units, apply
   `assertWithinBudget` to every budget and `assertWithinBid` to every bid it sets, default new entities to `PAUSED`, accept
   `dry_run`, and set its annotations.
4. Add tests.
5. Document the tool in `docs/tools.md` and the README table, and add a line to `CHANGELOG.md`.

A new environment variable is read in `src/config.ts` and documented in the README configuration
table, the `HELP` text in `src/index.ts` and, if it is user-facing, `server.json`.

## Continuous integration

`.github/workflows/ci.yml` runs on pushes to `main`, on pull requests, and as a reusable workflow
called by the release workflow.

| Job | What it runs |
|---|---|
| Lint | `npm run lint` |
| Typecheck | `npm run typecheck` |
| Test | `npm run test:coverage` on Node 22 and 24 |
| Build | `npm run build`, and checks that `dist/index.js` is executable |
| Package smoke test | On Node 22 and 24: builds, packs, installs the tarball into an empty project, compares `--version` and the MCP `serverInfo.version` with `package.json`, then sends `initialize` and `tools/list` over stdio |

`codeql.yml` runs CodeQL for JavaScript and TypeScript on pushes and pull requests to `main` and
weekly. Dependabot opens weekly pull requests for npm dependencies and GitHub Actions.

Actions are pinned to full commit SHAs with the version in a trailing comment, because the
release workflow can publish the package. Dependabot updates the SHA and the comment together.

## Releasing

Releases are published by `.github/workflows/release.yml` when a GitHub release is published.

1. Set the new version in all places that carry it:
   - `version` in `package.json` and `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`)
   - `version` and `packages[0].version` in `server.json`
   - the default shown for `REDDIT_ADS_USER_AGENT` in `README.md`

   `VERSION` (`src/version.ts`) and the default user agent are read from `package.json` at
   runtime and need no edit. The package smoke test fails when `--version` or
   `serverInfo.version` differs from `package.json`.
2. In `CHANGELOG.md`, give the new version its release date.
3. Run `npm run check` and `npm run smoke:package`.
4. Merge to `main` and wait for CI.
5. Create a GitHub release with the tag `v<version>`, for example `v0.2.0`, on that commit. The
   tag must equal `v` plus the version in `package.json`, or the workflow stops.

The workflow then:

1. Verifies that the run is on a tag and that the tag matches `package.json`.
2. Runs the full CI workflow.
3. Refuses to continue if that version is already on npm.
4. Runs `npm publish --provenance --access public`. `prepublishOnly` builds `dist/` from the
   tagged commit. A prerelease version such as `0.3.0-rc.1` is published under the `next`
   dist-tag, any other version under `latest`.

To rehearse a release without publishing, start the workflow by hand (Actions, Release, Run
workflow) from a tag and leave `dry_run` checked. It then runs `npm publish --dry-run`.

### One-time setup

Publishing authenticates through npm trusted publishing (OIDC), so no npm token is stored in the
repository. This has to be configured once and is described in the header of `release.yml`:

- On npmjs.com, add a trusted publisher to the package: GitHub Actions, user `zubairov`,
  repository `reddit-ads-mcp-server`, workflow `release.yml`, environment `npm`.
- In the GitHub repository, create an environment named `npm`.

The same header describes a fallback that uses an `NPM_TOKEN` secret.

### MCP registry

`server.json` describes the package for the [MCP registry](https://registry.modelcontextprotocol.io),
and `mcpName` in `package.json` is the ownership marker the registry checks in the published npm
package. No workflow publishes to the registry. After an npm release, publish `server.json` by
hand with the registry's `mcp-publisher` CLI if the listing should be updated.
