# Contributing

Bug reports, fixes and new tools are welcome. This page covers what a change needs before it can
be merged. The project layout, scripts and release process are in
[docs/development.md](docs/development.md).

## Reporting a bug or asking for a feature

Open an issue with the forms at
<https://github.com/zubairov/reddit-ads-mcp-server/issues/new/choose>. For a bug, include the
output of `reddit-ads-mcp-server doctor` (it contains no secrets), the tool call and the error
text. Never post a client secret, a refresh token or an access token.

Report security problems privately. See [SECURITY.md](SECURITY.md).

## Setting up

You need Node.js 22.12 or later (`.nvmrc` pins 24) and npm.

```bash
git clone https://github.com/zubairov/reddit-ads-mcp-server.git
cd reddit-ads-mcp-server
npm ci
npm run check
```

`npm run check` runs lint, typecheck, the tests with coverage and the build. It is what CI runs,
and it needs no Reddit account.

## Making a change

1. Create a branch from `main`.
2. Make the change. Match the existing style: strict TypeScript, ESM imports with the `.js`
   suffix, zod schemas for tool input, Biome formatting (`npm run format`).
3. Add or update tests. Tests must not use the network or real credentials. Use `fakeFetch()`
   from `tests/helpers.ts`.
4. Update the documentation that describes what you changed: `docs/tools.md` and the README
   tables for tools and arguments, the README configuration table and the `HELP` text in
   `src/index.ts` for environment variables.
5. Add an entry to `CHANGELOG.md` under the unreleased version.
6. Run `npm run check`.
7. Open a pull request and fill in the template. Say how you tested the change, and whether any
   tool was tried against a live ad account.

## Rules for tools

These keep the server safe to hand to an agent. A pull request that breaks one of them will not
be merged.

- Check every endpoint, field name and enum value against Reddit's
  [API reference](https://ads-api.reddit.com/docs/v3/). Do not guess from other clients.
- A tool that only reads is annotated `readOnlyHint: true`.
- A tool that changes the ad account is registered in `src/tools/write.ts` only, so it does not
  exist unless `REDDIT_ADS_ENABLE_WRITES` is set.
- A write tool takes money in whole currency units and converts with `toMicro()`. It applies
  `assertWithinBudget()` to every budget or spend cap and `assertWithinBid()` to every bid it
  sets, before any request.
- A write tool that creates something defaults it to `PAUSED`.
- A write tool accepts `dry_run` and then sends nothing.
- A request that creates an entity is sent with `idempotent: false`, so it is not retried on a
  5xx response.
- Published tool names, argument names and result fields are not renamed or removed in a minor
  release. Add fields instead.
- Tool descriptions say what the tool does and what it can cost. They are the only documentation
  a model sees.

## Things not to commit

- `.env` files, tokens, client secrets.
- Real ad account ids, campaign ids or user names in code, tests, fixtures or logs.
- `dist/`, `coverage/` and packed tarballs. They are in `.gitignore`.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
