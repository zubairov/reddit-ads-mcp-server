import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { ResolvedConfig } from '../src/config.js';

/** A complete config that never points at a real credentials file. */
export function coreConfig(over: Partial<ResolvedConfig> = {}): ResolvedConfig {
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

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export interface Reply {
  status?: number;
  /** Sent as the JSON body. Ignored when `text` is given. */
  json?: unknown;
  /** Raw body, for empty and non-JSON responses. */
  text?: string;
  headers?: Record<string, string>;
}

/** A fetch stand-in that records every call and answers from a routing function. */
export function stubFetch(route: (call: RecordedCall, n: number) => Reply | Promise<Reply>) {
  const calls: RecordedCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: RecordedCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    const r = await route(call, calls.length);
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as typeof fetch;
  return { impl, calls };
}

export const isTokenCall = (call: RecordedCall) => call.url.includes('/api/v1/access_token');

export function tokenReply(over: Record<string, unknown> = {}): Reply {
  return {
    json: {
      access_token: 'access-1',
      token_type: 'bearer',
      expires_in: 3600,
      scope: 'adsread',
      ...over,
    },
  };
}

const tempDirs: string[] = [];

/** Creates a temp dir that is removed after the current test. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'reddit-ads-mcp-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

export const isWindows = process.platform === 'win32';
