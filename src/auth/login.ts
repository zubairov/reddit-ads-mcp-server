import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { ResolvedConfig } from '../config.js';
import { AuthError } from './errors.js';
import { saveCredentials } from './storage.js';
import { requestToken } from './tokens.js';

const LOGIN_TIMEOUT_MS = 5 * 60_000;

export function buildAuthorizeUrl(cfg: ResolvedConfig, state: string): string {
  const url = new URL(cfg.authorizeUrl);
  url.searchParams.set('client_id', cfg.clientId ?? '');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  // "permanent" is what makes Reddit return a refresh token.
  url.searchParams.set('duration', 'permanent');
  url.searchParams.set('scope', cfg.scopes.join(','));
  return url.toString();
}

/** Waits for Reddit to redirect the browser back to the local callback URL. */
function waitForCode(cfg: ResolvedConfig, state: string): Promise<string> {
  const redirect = new URL(cfg.redirectUri);
  if (redirect.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(redirect.hostname)) {
    throw new AuthError(
      `REDDIT_ADS_REDIRECT_URI must be an http://localhost URL for the login command (got ${cfg.redirectUri}).`,
    );
  }
  const port = Number.parseInt(redirect.port || '80', 10);

  return new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', cfg.redirectUri);
      if (url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      const finish = (status: number, message: string, outcome: () => void) => {
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
        clearTimeout(timer);
        server.close();
        outcome();
      };
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      if (error) {
        finish(400, `Reddit returned an error: ${error}`, () =>
          reject(new AuthError(`Reddit authorization failed: ${error}`)),
        );
      } else if (url.searchParams.get('state') !== state) {
        finish(400, 'State mismatch. Start the login again.', () =>
          reject(new AuthError('OAuth state mismatch.')),
        );
      } else if (!code) {
        finish(400, 'No authorization code in the callback.', () =>
          reject(new AuthError('No authorization code in the callback.')),
        );
      } else {
        finish(200, 'Reddit Ads login complete. You can close this tab.', () => resolve(code));
      }
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new AuthError('Timed out waiting for the Reddit authorization callback.'));
    }, LOGIN_TIMEOUT_MS);
    server.on('error', (err) => {
      clearTimeout(timer);
      reject(new AuthError(`Could not listen on ${cfg.redirectUri}: ${err.message}`));
    });
    // "localhost" may resolve to ::1 or 127.0.0.1 depending on the browser, so
    // for that name bind loopback on both families (dual-stack "::" would also
    // accept connections from the network, hence two explicit listeners).
    if (redirect.hostname === 'localhost') {
      server.listen(port, '127.0.0.1');
      const v6 = createServer((req, res) => server.emit('request', req, res));
      v6.on('error', () => {});
      v6.listen(port, '::1');
      server.on('close', () => v6.close());
    } else {
      server.listen(port, redirect.hostname);
    }
  });
}

/** One-time authorization-code flow. Persists the refresh token to the token file. */
export async function runLoginFlow(cfg: ResolvedConfig): Promise<void> {
  const state = randomBytes(16).toString('hex');
  const pending = waitForCode(cfg, state);
  process.stderr.write(
    `Open this URL in a browser signed in to the Reddit account that manages the ads:\n\n  ${buildAuthorizeUrl(cfg, state)}\n\nWaiting for the callback on ${cfg.redirectUri} ...\n`,
  );
  const code = await pending;
  const tok = await requestToken(cfg, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: cfg.redirectUri,
  });
  if (!tok.refresh_token) {
    throw new AuthError('Reddit did not return a refresh token (was duration=permanent dropped?).');
  }
  await saveCredentials(cfg.tokenFile, {
    refreshToken: tok.refresh_token,
    grantedScopes: tok.scope,
    obtainedAt: new Date().toISOString(),
  });
  process.stderr.write(`Saved refresh token to ${cfg.tokenFile} (scopes: ${tok.scope ?? '?'})\n`);
}
