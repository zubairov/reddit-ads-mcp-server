import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthError } from '../src/auth/errors.js';
import { buildAuthorizeUrl, runLoginFlow } from '../src/auth/login.js';
import { loadCredentials } from '../src/auth/storage.js';
import type { ResolvedConfig } from '../src/config.js';
import { coreConfig, stubFetch, tempDir, tokenReply } from './fixtures-core.js';

function listenOnce(host: string, port = 0): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(port, host, () => resolve(s));
  });
}

const closeServer = (s: Server) => new Promise((r) => s.close(r));

/** A port that was free on IPv4 loopback a moment ago. */
async function freePort(): Promise<number> {
  const s = await listenOnce('127.0.0.1');
  const { port } = s.address() as AddressInfo;
  await closeServer(s);
  return port;
}

const hasIpv6Loopback = await listenOnce('::1').then(
  async (s) => {
    await closeServer(s);
    return true;
  },
  () => false,
);

interface HttpReply {
  status: number;
  body: string;
}

function getOnce(host: string, port: number, path: string): Promise<HttpReply> {
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, method: 'GET', agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** GET against the login listener, retrying while it is still binding the port. */
async function get(host: string, port: number, path: string): Promise<HttpReply> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getOnce(host, port, path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNREFUSED' || attempt >= 200) throw err;
      await new Promise((r) => setImmediate(r));
    }
  }
}

interface Flow {
  cfg: ResolvedConfig;
  port: number;
  /** Settles with null on success or the rejection, so a failure is never unhandled. */
  outcome: Promise<Error | null>;
  /** The state parameter of the authorize URL the flow printed. */
  state: string;
  authorizeUrl: URL;
  printed: () => string;
  tokenCalls: ReturnType<typeof stubFetch>['calls'];
}

async function startFlow(
  opts: { host?: string; token?: Parameters<typeof stubFetch>[0]; scopes?: string[] } = {},
): Promise<Flow> {
  const port = await freePort();
  const cfg = coreConfig({
    redirectUri: `http://${opts.host ?? 'localhost'}:${port}/callback`,
    tokenFile: join(await tempDir(), 'credentials.json'),
    scopes: opts.scopes ?? ['adsread'],
  });
  const f = stubFetch(opts.token ?? (() => tokenReply({ refresh_token: 'new-refresh' })));
  vi.stubGlobal('fetch', f.impl);
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const printed = () => stderr.mock.calls.map((c) => String(c[0])).join('');

  const outcome = runLoginFlow(cfg).then(
    () => null,
    (e: Error) => e,
  );
  // runLoginFlow prints the authorize URL before its first await.
  const match = /^\s+(https:\/\/\S+)$/m.exec(printed());
  if (!match) throw new Error(`no authorize URL printed: ${printed()}`);
  const authorizeUrl = new URL(match[1]!);
  return {
    cfg,
    port,
    outcome,
    state: authorizeUrl.searchParams.get('state') ?? '',
    authorizeUrl,
    printed,
    tokenCalls: f.calls,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('buildAuthorizeUrl', () => {
  it('builds a permanent code grant for the configured app, scopes and redirect', () => {
    const cfg = coreConfig({
      authorizeUrl: 'https://auth.example/authorize?existing=1',
      scopes: ['adsread', 'adsedit'],
      redirectUri: 'http://localhost:9999/cb',
    });
    const url = new URL(buildAuthorizeUrl(cfg, 'state with spaces&'));
    expect(url.origin + url.pathname).toBe('https://auth.example/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      existing: '1',
      client_id: 'cid',
      response_type: 'code',
      state: 'state with spaces&',
      redirect_uri: 'http://localhost:9999/cb',
      duration: 'permanent',
      scope: 'adsread,adsedit',
    });
  });

  it('sends an empty client_id rather than "undefined" when none is configured', () => {
    const url = new URL(buildAuthorizeUrl(coreConfig({ clientId: undefined }), 's'));
    expect(url.searchParams.get('client_id')).toBe('');
  });
});

describe('runLoginFlow', () => {
  it('exchanges the code and saves the refresh token', async () => {
    const flow = await startFlow({
      scopes: ['adsread', 'adsedit'],
      token: () => tokenReply({ refresh_token: 'new-refresh', scope: 'adsread adsedit' }),
    });
    expect(flow.state).toMatch(/^[0-9a-f]{32}$/);
    expect(Object.fromEntries(flow.authorizeUrl.searchParams)).toMatchObject({
      client_id: 'cid',
      redirect_uri: flow.cfg.redirectUri,
      duration: 'permanent',
      scope: 'adsread,adsedit',
    });

    const res = await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=the-code`);
    expect(res).toEqual({
      status: 200,
      body: 'Reddit Ads login complete. You can close this tab.',
    });
    expect(await flow.outcome).toBeNull();

    expect(flow.tokenCalls).toHaveLength(1);
    expect(flow.tokenCalls[0]!.url).toBe('https://www.reddit.com/api/v1/access_token');
    expect(Object.fromEntries(new URLSearchParams(flow.tokenCalls[0]!.body))).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: flow.cfg.redirectUri,
    });

    const stored = await loadCredentials(flow.cfg.tokenFile);
    expect(stored).toMatchObject({ refreshToken: 'new-refresh', grantedScopes: 'adsread adsedit' });
    expect(Number.isNaN(Date.parse(stored!.obtainedAt))).toBe(false);
    expect(flow.printed()).toContain(`Saved refresh token to ${flow.cfg.tokenFile}`);
    expect(flow.printed()).not.toContain('new-refresh');
  });

  it('frees the port once the callback has been handled', async () => {
    const flow = await startFlow();
    await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=c`);
    expect(await flow.outcome).toBeNull();
    await expect(getOnce('127.0.0.1', flow.port, '/callback')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('rejects a callback whose state does not match', async () => {
    const flow = await startFlow();
    const res = await get('127.0.0.1', flow.port, '/callback?state=forged&code=the-code');
    expect(res).toEqual({ status: 400, body: 'State mismatch. Start the login again.' });
    const err = await flow.outcome;
    expect(err).toBeInstanceOf(AuthError);
    expect(err?.message).toBe('OAuth state mismatch.');
    expect(flow.tokenCalls).toHaveLength(0);
    expect(await loadCredentials(flow.cfg.tokenFile)).toBeNull();
  });

  it('rejects a callback without a state', async () => {
    const flow = await startFlow();
    const res = await get('127.0.0.1', flow.port, '/callback?code=the-code');
    expect(res.status).toBe(400);
    expect((await flow.outcome)?.message).toBe('OAuth state mismatch.');
  });

  it('rejects when Reddit redirects back with an error', async () => {
    const flow = await startFlow();
    const res = await get(
      '127.0.0.1',
      flow.port,
      `/callback?state=${flow.state}&error=access_denied`,
    );
    expect(res).toEqual({ status: 400, body: 'Reddit returned an error: access_denied' });
    const err = await flow.outcome;
    expect(err).toBeInstanceOf(AuthError);
    expect(err?.message).toBe('Reddit authorization failed: access_denied');
    expect(flow.tokenCalls).toHaveLength(0);
    expect(await loadCredentials(flow.cfg.tokenFile)).toBeNull();
  });

  it('rejects a callback that has the right state but no code', async () => {
    const flow = await startFlow();
    const res = await get('127.0.0.1', flow.port, `/callback?state=${flow.state}`);
    expect(res).toEqual({ status: 400, body: 'No authorization code in the callback.' });
    expect((await flow.outcome)?.message).toBe('No authorization code in the callback.');
  });

  it('answers 404 on any other path and keeps waiting', async () => {
    const flow = await startFlow();
    for (const path of ['/', '/favicon.ico', `/other?state=${flow.state}&code=x`, '/callback/x']) {
      expect((await get('127.0.0.1', flow.port, path)).status).toBe(404);
    }
    expect(flow.tokenCalls).toHaveLength(0);
    const res = await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=late`);
    expect(res.status).toBe(200);
    expect(await flow.outcome).toBeNull();
  });

  it.skipIf(!hasIpv6Loopback)('answers on both IPv4 and IPv6 loopback for localhost', async () => {
    const flow = await startFlow();
    expect((await get('127.0.0.1', flow.port, '/nope')).status).toBe(404);
    expect((await get('::1', flow.port, '/nope')).status).toBe(404);
    const res = await get('::1', flow.port, `/callback?state=${flow.state}&code=via-v6`);
    expect(res.status).toBe(200);
    expect(await flow.outcome).toBeNull();
    expect(flow.tokenCalls[0]!.body).toContain('code=via-v6');
    await expect(getOnce('::1', flow.port, '/nope')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('accepts a 127.0.0.1 redirect URI', async () => {
    const flow = await startFlow({ host: '127.0.0.1' });
    const res = await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=c`);
    expect(res.status).toBe(200);
    expect(await flow.outcome).toBeNull();
    expect((await loadCredentials(flow.cfg.tokenFile))?.refreshToken).toBe('new-refresh');
  });

  it('fails without saving when Reddit returns no refresh token', async () => {
    const flow = await startFlow({ token: () => tokenReply() });
    await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=c`);
    const err = await flow.outcome;
    expect(err).toBeInstanceOf(AuthError);
    expect(err?.message).toMatch(/did not return a refresh token/);
    expect(await loadCredentials(flow.cfg.tokenFile)).toBeNull();
  });

  it('saves the token even when Reddit does not echo the granted scopes', async () => {
    const flow = await startFlow({
      token: () => ({ json: { access_token: 'a', expires_in: 3600, refresh_token: 'r' } }),
    });
    await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=c`);
    expect(await flow.outcome).toBeNull();
    expect(flow.printed()).toContain('(scopes: ?)');
    const stored = await loadCredentials(flow.cfg.tokenFile);
    expect(stored?.refreshToken).toBe('r');
    expect(stored?.grantedScopes).toBeUndefined();
  });

  it('fails without saving when the token exchange is refused', async () => {
    const flow = await startFlow({ token: () => ({ json: { error: 'invalid_grant' } }) });
    await get('127.0.0.1', flow.port, `/callback?state=${flow.state}&code=c`);
    expect((await flow.outcome)?.message).toMatch(/invalid_grant/);
    expect(await loadCredentials(flow.cfg.tokenFile)).toBeNull();
  });

  it.each([
    'http://example.com:8787/callback',
    'https://localhost:8787/callback',
    'http://0.0.0.0:8787/callback',
    'http://localhost.evil.example:8787/callback',
  ])('refuses the redirect URI %s without printing an authorize URL', async (redirectUri) => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const f = stubFetch(() => tokenReply());
    vi.stubGlobal('fetch', f.impl);
    const cfg = coreConfig({ redirectUri, tokenFile: join(await tempDir(), 'credentials.json') });
    const err = await runLoginFlow(cfg).catch((e) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toContain('must be an http://localhost URL');
    expect(err.message).toContain(redirectUri);
    expect(stderr).not.toHaveBeenCalled();
    expect(f.calls).toHaveLength(0);
  });

  it('reports a port that is already in use', async () => {
    const blocker = await listenOnce('127.0.0.1');
    try {
      const { port } = blocker.address() as AddressInfo;
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const cfg = coreConfig({
        redirectUri: `http://127.0.0.1:${port}/callback`,
        tokenFile: join(await tempDir(), 'credentials.json'),
      });
      const err = await runLoginFlow(cfg).catch((e) => e);
      expect(err).toBeInstanceOf(AuthError);
      expect(err.message).toMatch(/^Could not listen on http:\/\/127\.0\.0\.1:\d+\/callback: /);
    } finally {
      await closeServer(blocker);
    }
  });

  it('times out after five minutes and releases the port', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const flow = await startFlow({ host: '127.0.0.1' });
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(await Promise.race([flow.outcome, Promise.resolve('pending')])).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    const err = await flow.outcome;
    expect(err).toBeInstanceOf(AuthError);
    expect(err?.message).toBe('Timed out waiting for the Reddit authorization callback.');
    vi.useRealTimers();
    const again = await listenOnce('127.0.0.1', flow.port);
    await closeServer(again);
  });
});
