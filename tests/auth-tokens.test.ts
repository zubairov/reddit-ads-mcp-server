import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthError, NotLoggedInError } from '../src/auth/errors.js';
import { loadCredentials, saveCredentials } from '../src/auth/storage.js';
import { basicAuthHeader, requestToken, TokenManager } from '../src/auth/tokens.js';
import { ConfigError } from '../src/config.js';
import { coreConfig, isWindows, stubFetch, tempDir, tokenReply } from './fixtures-core.js';

afterEach(() => vi.restoreAllMocks());

/** A clock the test moves by hand. */
function clock(start = 1_800_000_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    start,
  };
}

describe('basicAuthHeader', () => {
  it('base64-encodes id:secret', () => {
    expect(basicAuthHeader('id', 's3cret')).toBe(
      `Basic ${Buffer.from('id:s3cret').toString('base64')}`,
    );
  });
});

describe('requestToken', () => {
  it('posts a form to the token URL with basic auth and the user agent', async () => {
    const f = stubFetch(() => tokenReply({ refresh_token: 'r2' }));
    const tok = await requestToken(
      coreConfig({ tokenUrl: 'https://auth.example/token' }),
      { grant_type: 'authorization_code', code: 'a b&c', redirect_uri: 'http://localhost:1/cb' },
      f.impl,
    );
    expect(tok).toMatchObject({ access_token: 'access-1', expires_in: 3600, refresh_token: 'r2' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toEqual({
      url: 'https://auth.example/token',
      method: 'POST',
      headers: {
        Authorization: basicAuthHeader('cid', 'secret'),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'test:reddit-ads-mcp-server:v0',
      },
      body: 'grant_type=authorization_code&code=a+b%26c&redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcb',
    });
  });

  it('fails without calling Reddit when the app credentials are missing', async () => {
    const f = stubFetch(() => tokenReply());
    await expect(
      requestToken(coreConfig({ clientSecret: undefined }), { grant_type: 'x' }, f.impl),
    ).rejects.toThrow(ConfigError);
    expect(f.calls).toHaveLength(0);
  });

  it('treats HTTP 200 with an error field as a failure', async () => {
    const f = stubFetch(() => ({ status: 200, json: { error: 'invalid_grant' } }));
    const err = await requestToken(coreConfig(), { grant_type: 'refresh_token' }, f.impl).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toBe('Reddit token request failed (HTTP 200): invalid_grant');
  });

  it('includes error_description when Reddit sends one', async () => {
    const f = stubFetch(() => ({
      status: 400,
      json: { error: 'invalid_request', error_description: 'bad redirect_uri' },
    }));
    await expect(requestToken(coreConfig(), {}, f.impl)).rejects.toThrow(
      'Reddit token request failed (HTTP 400): invalid_request: bad redirect_uri',
    );
  });

  it('prefers the error field even when an access token is present', async () => {
    const f = stubFetch(() => tokenReply({ error: 'unsupported_grant_type' }));
    await expect(requestToken(coreConfig(), {}, f.impl)).rejects.toThrow(/unsupported_grant_type/);
  });

  it('reports a non-JSON error body, cut to 300 characters', async () => {
    const html = `<html><body>${'x'.repeat(400)}</body></html>`;
    const f = stubFetch(() => ({ status: 503, text: html }));
    const err = await requestToken(coreConfig(), {}, f.impl).catch((e) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toBe(`Reddit token request failed (HTTP 503): ${html.slice(0, 300)}`);
  });

  it('fails on a 401 with a JSON body that has a numeric error', async () => {
    const f = stubFetch(() => ({ status: 401, json: { message: 'Unauthorized', error: 401 } }));
    await expect(requestToken(coreConfig(), {}, f.impl)).rejects.toThrow(
      'Reddit token request failed (HTTP 401): {"message":"Unauthorized","error":401}',
    );
  });

  it.each([
    ['an empty body', ''],
    ['a JSON body without access_token', '{"token_type":"bearer"}'],
    ['a JSON array', '[]'],
    ['JSON null', 'null'],
  ])('fails on HTTP 200 with %s', async (_label, text) => {
    const f = stubFetch(() => ({ status: 200, text }));
    await expect(requestToken(coreConfig(), {}, f.impl)).rejects.toThrow(AuthError);
  });
});

describe('TokenManager caching', () => {
  it('reuses the access token until 60 seconds before it expires', async () => {
    const c = clock();
    let n = 0;
    const f = stubFetch(() => tokenReply({ access_token: `access-${++n}`, expires_in: 3600 }));
    const tm = new TokenManager(coreConfig(), f.impl, c.now);

    expect(await tm.getAccessToken()).toBe('access-1');
    c.advance(3_540_000 - 1);
    expect(await tm.getAccessToken()).toBe('access-1');
    expect(f.calls).toHaveLength(1);

    c.advance(1);
    expect(await tm.getAccessToken()).toBe('access-2');
    expect(f.calls).toHaveLength(2);
    expect(await tm.getAccessToken()).toBe('access-2');
    expect(f.calls).toHaveLength(2);
  });

  it('refreshes on every call when the token lives shorter than the skew', async () => {
    const f = stubFetch(() => tokenReply({ expires_in: 30 }));
    const tm = new TokenManager(coreConfig(), f.impl, clock().now);
    await tm.getAccessToken();
    await tm.getAccessToken();
    expect(f.calls).toHaveLength(2);
  });

  it('shares one refresh between concurrent callers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const f = stubFetch(async () => {
      await gate;
      return tokenReply();
    });
    const tm = new TokenManager(coreConfig(), f.impl, clock().now);
    const pending = Array.from({ length: 5 }, () => tm.getAccessToken());
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    release();
    expect(await Promise.all(pending)).toEqual(Array(5).fill('access-1'));
    expect(f.calls).toHaveLength(1);
  });

  it('gives every concurrent caller the failure and retries on the next call', async () => {
    let n = 0;
    const f = stubFetch(() =>
      ++n === 1 ? { status: 500, text: 'upstream down' } : tokenReply({ access_token: 'ok' }),
    );
    const tm = new TokenManager(coreConfig(), f.impl, clock().now);
    const results = await Promise.allSettled([tm.getAccessToken(), tm.getAccessToken()]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(f.calls).toHaveLength(1);
    expect(await tm.getAccessToken()).toBe('ok');
    expect(f.calls).toHaveLength(2);
  });

  it('invalidate() forces the next call to refresh', async () => {
    let n = 0;
    const f = stubFetch(() => tokenReply({ access_token: `access-${++n}` }));
    const tm = new TokenManager(coreConfig(), f.impl, clock().now);
    expect(await tm.getAccessToken()).toBe('access-1');
    tm.invalidate();
    expect(await tm.getAccessToken()).toBe('access-2');
    expect(f.calls).toHaveLength(2);
  });

  it('exposes the granted scopes only after the first refresh', async () => {
    const f = stubFetch(() => tokenReply({ scope: 'adsread adsedit' }));
    const tm = new TokenManager(coreConfig(), f.impl, clock().now);
    expect(tm.scopes).toBeUndefined();
    await tm.getAccessToken();
    expect(tm.scopes).toBe('adsread adsedit');
  });

  it('sends the refresh_token grant', async () => {
    const f = stubFetch(() => tokenReply());
    await new TokenManager(coreConfig(), f.impl).getAccessToken();
    expect(f.calls[0]!.body).toBe('grant_type=refresh_token&refresh_token=refresh-1');
  });
});

describe('TokenManager refresh token source', () => {
  it('throws NotLoggedInError when there is no env token and no token file', async () => {
    const dir = await tempDir();
    const f = stubFetch(() => tokenReply());
    const tm = new TokenManager(
      coreConfig({ envRefreshToken: undefined, tokenFile: join(dir, 'credentials.json') }),
      f.impl,
    );
    const err = await tm.getAccessToken().catch((e) => e);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toMatch(/reddit-ads-mcp-server login/);
    expect(err.message).toMatch(/REDDIT_ADS_REFRESH_TOKEN/);
    expect(f.calls).toHaveLength(0);
  });

  it('throws NotLoggedInError when the token file has no refresh token', async () => {
    const tokenFile = join(await tempDir(), 'credentials.json');
    await saveCredentials(tokenFile, { refreshToken: '', obtainedAt: 'x' });
    const tm = new TokenManager(coreConfig({ envRefreshToken: undefined, tokenFile }));
    await expect(tm.getAccessToken()).rejects.toThrow(NotLoggedInError);
  });

  it('reads the refresh token from the token file', async () => {
    const tokenFile = join(await tempDir(), 'credentials.json');
    await saveCredentials(tokenFile, { refreshToken: 'from-file', obtainedAt: 'x' });
    const f = stubFetch(() => tokenReply());
    const tm = new TokenManager(coreConfig({ envRefreshToken: undefined, tokenFile }), f.impl);
    expect(await tm.getAccessToken()).toBe('access-1');
    expect(f.calls[0]!.body).toBe('grant_type=refresh_token&refresh_token=from-file');
  });

  it('prefers the env token over the token file', async () => {
    const tokenFile = join(await tempDir(), 'credentials.json');
    await saveCredentials(tokenFile, { refreshToken: 'from-file', obtainedAt: 'x' });
    const f = stubFetch(() => tokenReply());
    await new TokenManager(coreConfig({ tokenFile }), f.impl).getAccessToken();
    expect(f.calls[0]!.body).toBe('grant_type=refresh_token&refresh_token=refresh-1');
  });
});

describe('TokenManager refresh token rotation', () => {
  it('persists a rotated token to the token file with mode 600 and uses it next', async () => {
    const c = clock();
    const tokenFile = join(await tempDir(), 'nested', 'credentials.json');
    await saveCredentials(tokenFile, {
      refreshToken: 'old',
      grantedScopes: 'adsread',
      obtainedAt: '2026-01-01T00:00:00.000Z',
    });
    const f = stubFetch((call) =>
      call.body?.includes('refresh_token=old')
        ? tokenReply({ refresh_token: 'rotated', scope: 'adsread adsedit' })
        : tokenReply({ access_token: 'access-2', refresh_token: 'rotated' }),
    );
    const tm = new TokenManager(
      coreConfig({ envRefreshToken: undefined, tokenFile }),
      f.impl,
      c.now,
    );
    await tm.getAccessToken();

    expect(await loadCredentials(tokenFile)).toEqual({
      refreshToken: 'rotated',
      grantedScopes: 'adsread adsedit',
      obtainedAt: new Date(c.start).toISOString(),
    });
    if (!isWindows) expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);

    tm.invalidate();
    expect(await tm.getAccessToken()).toBe('access-2');
    expect(f.calls[1]!.body).toBe('grant_type=refresh_token&refresh_token=rotated');
  });

  it('leaves the token file alone when Reddit echoes the same refresh token', async () => {
    const tokenFile = join(await tempDir(), 'credentials.json');
    await saveCredentials(tokenFile, { refreshToken: 'same', obtainedAt: 'original' });
    const before = await readFile(tokenFile, 'utf8');
    const f = stubFetch(() => tokenReply({ refresh_token: 'same' }));
    await new TokenManager(
      coreConfig({ envRefreshToken: undefined, tokenFile }),
      f.impl,
    ).getAccessToken();
    expect(await readFile(tokenFile, 'utf8')).toBe(before);
  });

  it('does not persist a rotated token that came from the environment', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const tokenFile = join(await tempDir(), 'credentials.json');
    const f = stubFetch(() => tokenReply({ refresh_token: 'rotated-secret-value' }));
    const tm = new TokenManager(coreConfig({ envRefreshToken: 'env-token', tokenFile }), f.impl);
    expect(await tm.getAccessToken()).toBe('access-1');

    expect(await loadCredentials(tokenFile)).toBeNull();
    const logged = stderr.mock.calls.map((c) => String(c[0])).join('');
    expect(logged).toContain('update REDDIT_ADS_REFRESH_TOKEN');
    expect(logged).not.toContain('rotated-secret-value');
    expect(logged).not.toContain('env-token');
  });

  it('never overwrites an existing token file when the token came from the environment', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const tokenFile = join(await tempDir(), 'credentials.json');
    await saveCredentials(tokenFile, { refreshToken: 'file-token', obtainedAt: 'original' });
    const f = stubFetch(() => tokenReply({ refresh_token: 'rotated' }));
    await new TokenManager(coreConfig({ tokenFile }), f.impl).getAccessToken();
    expect(await loadCredentials(tokenFile)).toEqual({
      refreshToken: 'file-token',
      obtainedAt: 'original',
    });
  });
});
