import type { ResolvedConfig } from '../config.js';
import { requireOAuthCredentials } from '../config.js';
import { log } from '../logging.js';
import { AuthError, NotLoggedInError } from './errors.js';
import { loadCredentials, saveCredentials } from './storage.js';

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  refresh_token?: string;
}

/** Refresh this long before the access token actually expires. */
const EXPIRY_SKEW_MS = 60_000;

export function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

/** POSTs a form to Reddit's token endpoint and returns the parsed token response. */
export async function requestToken(
  cfg: ResolvedConfig,
  params: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<TokenResponse> {
  requireOAuthCredentials(cfg);
  const res = await fetchImpl(cfg.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: basicAuthHeader(cfg.clientId, cfg.clientSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': cfg.userAgent,
    },
    body: new URLSearchParams(params).toString(),
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const obj = (body ?? {}) as Record<string, unknown>;
  // Reddit answers some OAuth failures with HTTP 200 and an `error` field.
  if (!res.ok || typeof obj.error === 'string' || typeof obj.access_token !== 'string') {
    const detail =
      typeof obj.error === 'string'
        ? `${obj.error}${obj.error_description ? `: ${String(obj.error_description)}` : ''}`
        : text.slice(0, 300);
    throw new AuthError(`Reddit token request failed (HTTP ${res.status}): ${detail}`);
  }
  return obj as unknown as TokenResponse;
}

/**
 * Hands out a valid access token, exchanging the refresh token when the cached
 * one is missing or about to expire. Concurrent callers share one refresh.
 */
export class TokenManager {
  private accessToken: string | undefined;
  private expiresAt = 0;
  private grantedScopes: string | undefined;
  private inflight: Promise<string> | undefined;

  constructor(
    private readonly cfg: ResolvedConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  get scopes(): string | undefined {
    return this.grantedScopes;
  }

  async getAccessToken(): Promise<string> {
    if (this.accessToken && this.now() < this.expiresAt - EXPIRY_SKEW_MS) return this.accessToken;
    this.inflight ??= this.refresh().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  /** Drops the cached access token so the next call refreshes (used after a 401). */
  invalidate(): void {
    this.accessToken = undefined;
    this.expiresAt = 0;
  }

  private async resolveRefreshToken(): Promise<string> {
    if (this.cfg.envRefreshToken) return this.cfg.envRefreshToken;
    const stored = await loadCredentials(this.cfg.tokenFile);
    if (!stored?.refreshToken) throw new NotLoggedInError();
    return stored.refreshToken;
  }

  private async refresh(): Promise<string> {
    const refreshToken = await this.resolveRefreshToken();
    const tok = await requestToken(
      this.cfg,
      { grant_type: 'refresh_token', refresh_token: refreshToken },
      this.fetchImpl,
    );
    this.accessToken = tok.access_token;
    this.expiresAt = this.now() + tok.expires_in * 1000;
    this.grantedScopes = tok.scope;
    // Reddit echoes a refresh_token; if it ever rotates, keep the new one so the
    // stored login does not go stale. An env-supplied token cannot be updated.
    if (tok.refresh_token && tok.refresh_token !== refreshToken) {
      if (this.cfg.envRefreshToken) {
        log.warn('reddit rotated the refresh token; update REDDIT_ADS_REFRESH_TOKEN');
      } else {
        await saveCredentials(this.cfg.tokenFile, {
          refreshToken: tok.refresh_token,
          grantedScopes: tok.scope,
          obtainedAt: new Date(this.now()).toISOString(),
        });
      }
    }
    log.debug('refreshed reddit access token', { expiresIn: tok.expires_in, scope: tok.scope });
    return tok.access_token;
  }
}
