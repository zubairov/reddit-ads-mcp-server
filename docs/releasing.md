# Releasing

A release is published by `.github/workflows/release.yml` when a GitHub release is published. The
workflow publishes the package to [npm](https://www.npmjs.com/package/reddit-ads-mcp-server) and
then lists that version in the [MCP registry](https://registry.modelcontextprotocol.io). Both
steps authenticate with GitHub OIDC, so the repository stores no npm token and no registry token.

## One-time setup

Only the package owner can do these steps. Until they are done, the npm publish job fails with an
authentication error and nothing is published.

### 1. Create the `npm` environment on GitHub

The publish job runs in an environment named `npm`, and npm checks that name.

1. Open the repository on GitHub, then Settings, Environments, New environment.
2. Name it `npm` and save.
3. Recommended: under "Deployment branches and tags", choose "Selected branches and tags" and add
   a tag rule `v*`, so only a release tag can reach the publish job.
4. Optional: add yourself as a required reviewer. Every publish then waits for your approval.

GitHub creates a missing environment on the first run, but without any protection rules.

### 2. Add the trusted publisher on npmjs.com

1. Sign in to npmjs.com as an owner of `reddit-ads-mcp-server`.
2. Open the package, then Settings, and find "Trusted Publisher".
3. Choose GitHub Actions and fill in the form:

   | Field | Value |
   |---|---|
   | Organization or user | `zubairov` |
   | Repository | `reddit-ads-mcp-server` |
   | Workflow filename | `release.yml` |
   | Environment name | `npm` |
   | Allowed actions | tick `npm publish` |

4. Save.

Things to know about this form:

- Every field is case-sensitive, and npm does not check the values when you save. A typo shows up
  only as a failed publish.
- A new trusted publisher expires if it does not publish successfully within 2 days. Add it
  shortly before the first release that uses it. If it expired, delete it and add it again.
- `npm stage publish` is always allowed. The workflow runs `npm publish`, so that action has to be
  ticked as well. `npm dist-tag` is not needed.
- A trusted publisher cannot be edited. To change a value, delete it and create a new one.

After the first release through the workflow has worked, npm recommends closing the token path:
package Settings, Publishing access, "Require two-factor authentication and disallow tokens".
Trusted publishing keeps working with that setting.

If trusted publishing cannot be used, the header of `release.yml` describes a fallback with an
`NPM_TOKEN` secret in the `npm` environment.

### 3. MCP registry: nothing to set up

The registry accepts a GitHub Actions OIDC token and grants the namespace
`io.github.<repository owner>/*` to workflows in that owner's repositories. The server name
`io.github.zubairov/reddit-ads-mcp-server` is in that namespace, so no account, token or secret
is needed.

The registry also checks that the npm package belongs to the server: the published
`package.json` must carry `"mcpName"` with exactly the `name` from `server.json`. Version 0.2.1 on
npm already does.

Version 0.2.1 was published to npm before this workflow listed anything in the registry, and the
workflow refuses to publish a version that is already on npm. The server therefore appears in the
registry with the next release. To list 0.2.1 before that, publish `server.json` once by hand, from
a checkout of `main` while `server.json` still carries version 0.2.1:

```bash
brew install mcp-publisher
mcp-publisher login github   # opens the GitHub device flow in a browser
mcp-publisher publish
```

## Each release

1. Set the new version in every place that carries it:
   - `version` in `package.json` and `package-lock.json`: `npm version <x.y.z> --no-git-tag-version`
   - `version` and `packages[0].version` in `server.json`
   - the default shown for `REDDIT_ADS_USER_AGENT` in `README.md`

   `VERSION` in `src/version.ts` and the default user agent are read from `package.json` at
   runtime and need no edit. `tests/release-metadata.test.ts` fails when `server.json`,
   `package.json` and `package-lock.json` disagree on the version, or when the `name` in
   `server.json` differs from `mcpName` in `package.json`.
2. In `CHANGELOG.md`, give the new version its section and release date.
3. Run `npm run check` and `npm run smoke:package`.
4. Open a pull request, merge it to `main` and wait for CI.
5. Create a GitHub release on that commit with the tag `v<version>`, for example `v0.3.0`:

   ```bash
   gh release create v0.3.0 --target main --title v0.3.0 --generate-notes
   ```

   or use Releases, "Draft a new release" on GitHub and paste the changelog section. Publishing
   the release starts the workflow. A draft does not.

A registry entry cannot be changed after it is published, and npm does not let a version be
reused. To correct a release, publish a new version.

## What the workflow does

1. **Verify tag.** Stops unless the run is on a tag and the tag equals `v` plus the version in
   `package.json`. A version with a hyphen, such as `0.3.0-rc.1`, is treated as a prerelease.
2. **Checks.** Runs the full CI workflow: lint, typecheck, tests, build and the package smoke test.
3. **Publish to npm.** Stops if that version is already on npm, then runs
   `npm publish --provenance --access public`. `prepublishOnly` builds `dist/` from the tagged
   commit. A prerelease gets the dist-tag `next`, any other version `latest`.
4. **Publish to the MCP registry.** Runs only after a real npm publish of a version that is not a
   prerelease. It:
   - stops if `version` or `packages[0].version` in `server.json` differs from the tag, or if
     `name` differs from `mcpName`
   - downloads the pinned `mcp-publisher` release, checks its SHA-256 and verifies its Sigstore
     bundle with `cosign`
   - waits up to 10 minutes for the version to appear on npm and checks the `mcpName` npm serves
   - runs `mcp-publisher login github-oidc` and `mcp-publisher publish --skip-existing server.json`

If the registry job fails after npm has published, fix the cause and use "Re-run failed jobs" on
the workflow run. Only the registry job runs again, and `--skip-existing` accepts a version that
was already listed with identical content. Do not re-run all jobs: the npm job stops because the
version exists.

## Verify a release

npm:

```bash
npm view reddit-ads-mcp-server version dist-tags mcpName
npm view reddit-ads-mcp-server@<version> dist.attestations   # provenance of that version
npx -y reddit-ads-mcp-server@<version> --version
```

The package page on npmjs.com shows a provenance badge that links to the workflow run.

MCP registry:

```bash
curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.zubairov/reddit-ads-mcp-server"
```

The response lists the server with the new `version` and `"isLatest": true`. An empty `servers`
array means the version was not listed.

## Dry run

To rehearse a release without publishing anything:

1. Push the tag without creating a release: `git tag v<version> && git push origin v<version>`.
2. On GitHub open Actions, Release, "Run workflow". Under "Use workflow from" pick the tag, not a
   branch, and leave `dry_run` ticked.

The run verifies the tag, runs CI and executes `npm publish --dry-run`, which builds and packs the
package but uploads nothing. The MCP registry job is skipped. The version must not be on npm yet,
because the job stops on a published version before it reaches the dry run. A dry run publishes
nothing, so it does not prove the trusted publisher setup and does not stop a new trusted
publisher from expiring.

Afterwards, create the GitHub release on the same tag to publish for real.

Running the workflow by hand with `dry_run` unticked is a real release: it publishes to npm and to
the registry exactly as a published GitHub release does.

## Updating mcp-publisher

The registry job pins `mcp-publisher` by version and checksum in `release.yml`
(`MCP_PUBLISHER_VERSION`, `MCP_PUBLISHER_SHA256`). Dependabot does not update them. Update both
when the registry rejects the pinned version, for example with `invalid audience` at login:

1. Pick a release on https://github.com/modelcontextprotocol/registry/releases.
2. Read the checksum of the Linux archive:

   ```bash
   gh api repos/modelcontextprotocol/registry/releases/tags/<tag> \
     --jq '.assets[] | select(.name == "mcp-publisher_linux_amd64.tar.gz") | .digest'
   ```

3. Set `MCP_PUBLISHER_VERSION` to the tag and `MCP_PUBLISHER_SHA256` to the digest without the
   `sha256:` prefix.

The Sigstore check needs no edit. It derives the expected signer from the version.

## Changing server.json

`server.json` follows the schema named in its `$schema` field. The registry publishes each schema
version under a dated URL and lists changes in its
[server.json changelog](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/CHANGELOG.md).
To check the file without publishing:

```bash
mcp-publisher validate server.json
```

The registry limits `description` to 100 characters.
