import type { TokenManager } from '../auth/tokens.js';
import type { ResolvedConfig } from '../config.js';
import { log } from '../logging.js';

export class RedditApiError extends Error {
  override name = 'RedditApiError';
  constructor(
    readonly status: number,
    readonly method: string,
    readonly url: string,
    readonly body: string,
  ) {
    super(`Reddit Ads API ${method} ${url} failed with HTTP ${status}: ${body.slice(0, 500)}`);
  }
}

export interface Page<T> {
  data: T;
  nextUrl: string | undefined;
}

interface Envelope {
  data?: unknown;
  pagination?: { next_url?: string | null };
}

const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 30_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Thin authenticated JSON client for the Reddit Ads API v3. */
export class RedditHttpClient {
  constructor(
    private readonly cfg: ResolvedConfig,
    private readonly tokens: TokenManager,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly wait: (ms: number) => Promise<unknown> = sleep,
  ) {}

  /** Resolves a path against the API base. Absolute URLs must stay on the API origin. */
  private resolve(pathOrUrl: string, query?: Record<string, string | number | undefined>): string {
    const base = new URL(this.cfg.apiBaseUrl);
    let url: URL;
    if (/^https?:\/\//i.test(pathOrUrl)) {
      url = new URL(pathOrUrl);
      // A next_url comes from a response body: never send the bearer token elsewhere.
      if (url.origin !== base.origin) {
        throw new Error(`Refusing to follow a URL outside ${base.origin}: ${pathOrUrl}`);
      }
    } else {
      url = new URL(`${this.cfg.apiBaseUrl}/${pathOrUrl.replace(/^\/+/, '')}`);
    }
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async request<T>(
    method: 'GET' | 'POST',
    pathOrUrl: string,
    opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {},
  ): Promise<Page<T>> {
    const url = this.resolve(pathOrUrl, opts.query);
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.tokens.getAccessToken();
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': this.cfg.userAgent,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });

      if (res.status === 401 && !refreshed) {
        refreshed = true;
        this.tokens.invalidate();
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
        const waitMs = retryDelayMs(res.headers, attempt);
        log.warn('reddit ads api retry', { status: res.status, attempt, waitMs, url });
        await this.wait(waitMs);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new RedditApiError(res.status, method, url, text);
      const json = (text ? JSON.parse(text) : {}) as Envelope;
      return { data: json.data as T, nextUrl: json.pagination?.next_url ?? undefined };
    }
  }

  /**
   * Fetches a `next_url`. Reddit says to follow it "directly"; for the POST-based
   * report endpoint that means a GET, with a re-POST of the original body as the
   * fallback if the GET is rejected.
   */
  private async follow(
    method: 'GET' | 'POST',
    nextUrl: string,
    body: unknown,
  ): Promise<Page<unknown>> {
    if (method === 'GET') return this.request<unknown>('GET', nextUrl);
    try {
      return await this.request<unknown>('GET', nextUrl);
    } catch (err) {
      if (err instanceof RedditApiError && [400, 404, 405].includes(err.status)) {
        return this.request<unknown>('POST', nextUrl, { body });
      }
      throw err;
    }
  }

  /** Follows `pagination.next_url` until `limit` items are collected or pages run out. */
  async list<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: {
      query?: Record<string, string | number | undefined>;
      body?: unknown;
      limit: number;
      /** Pulls the item array out of `data` when it is not the array itself. */
      pick?: (data: unknown) => T[];
    },
  ): Promise<{ items: T[]; truncated: boolean }> {
    const pick = opts.pick ?? ((d: unknown) => (Array.isArray(d) ? (d as T[]) : []));
    const items: T[] = [];
    let page = await this.request<unknown>(method, path, { query: opts.query, body: opts.body });
    for (;;) {
      items.push(...pick(page.data));
      if (items.length >= opts.limit) {
        const truncated = items.length > opts.limit || page.nextUrl !== undefined;
        return { items: items.slice(0, opts.limit), truncated };
      }
      if (!page.nextUrl) return { items, truncated: false };
      page = await this.follow(method, page.nextUrl, opts.body);
    }
  }
}

/**
 * Wait before a retry. Reddit documents `RateLimit: "policy";r=<left>;t=<seconds
 * to reset>` (one entry per policy); honour the longest exhausted window, else
 * fall back to exponential backoff with jitter.
 */
export function retryDelayMs(headers: Headers, attempt: number): number {
  const retryAfter = Number.parseFloat(headers.get('retry-after') ?? '');
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return Math.min(retryAfter * 1000, MAX_RETRY_WAIT_MS);
  }
  let resetSecs = -1;
  for (const entry of (headers.get('ratelimit') ?? '').split(',')) {
    const r = /;\s*r=(\d+)/.exec(entry);
    const t = /;\s*t=(\d+(?:\.\d+)?)/.exec(entry);
    if (r && t && Number(r[1]) === 0) resetSecs = Math.max(resetSecs, Number(t[1]));
  }
  if (resetSecs >= 0) return Math.min(resetSecs * 1000, MAX_RETRY_WAIT_MS);
  return Math.min(1000 * 2 ** attempt + Math.random() * 1000, MAX_RETRY_WAIT_MS);
}
