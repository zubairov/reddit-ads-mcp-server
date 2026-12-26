import type { ResolvedConfig } from '../src/config.js';

export function testConfig(over: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    clientId: 'cid',
    clientSecret: 'secret',
    envRefreshToken: 'refresh-1',
    defaultAccountId: undefined,
    userAgent: 'test:reddit-ads-mcp-server:v0',
    scopes: ['adsread'],
    redirectUri: 'http://localhost:8787/callback',
    tokenFile: '/nonexistent/reddit-ads-mcp-test/credentials.json',
    apiBaseUrl: 'https://ads-api.reddit.com/api/v3',
    authorizeUrl: 'https://www.reddit.com/api/v1/authorize',
    tokenUrl: 'https://www.reddit.com/api/v1/access_token',
    writesEnabled: false,
    maxDailyBudget: 1000,
    maxLifetimeBudget: 20000,
    maxBid: 50,
    ...over,
  };
}

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Reply = { status?: number; json?: unknown; headers?: Record<string, string> };

/** A fetch stand-in that records calls and answers from a routing function. */
export function fakeFetch(route: (call: Call, n: number) => Reply) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    const r = route(call, calls.length);
    return new Response(JSON.stringify(r.json ?? {}), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as typeof fetch;
  return { impl, calls };
}

export const TOKEN_OK = {
  json: { access_token: 'access-1', token_type: 'bearer', expires_in: 3600, scope: 'adsread' },
};

/** Token reply of a login that was granted the edit scope. */
export const TOKEN_WRITE = {
  json: {
    access_token: 'access-1',
    token_type: 'bearer',
    expires_in: 3600,
    scope: 'adsread adsedit',
  },
};

export const isTokenCall = (c: Call) => c.url.includes('/api/v1/access_token');

/** Calls that went to the Ads API, i.e. everything except the OAuth token exchange. */
export const apiCalls = (calls: Call[]) => calls.filter((c) => !isTokenCall(c));

export const bodyOf = (c: Call): unknown => (c.body === undefined ? undefined : JSON.parse(c.body));
