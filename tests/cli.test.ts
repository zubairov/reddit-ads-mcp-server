import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { saveCredentials } from '../src/auth/storage.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'dist', 'index.js');
const PKG_VERSION = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')).version;

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

// These tests run the compiled entry point. Build it when it is missing or older
// than the sources, so `vitest run` works on a fresh checkout too.
beforeAll(() => {
  if (existsSync(BIN) && statSync(BIN).mtimeMs >= newestMtime(join(ROOT, 'src'))) return;
  execFileSync(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')], {
    cwd: ROOT,
    stdio: 'pipe',
  });
}, 120_000);

let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'reddit-ads-mcp-cli-'));
});

const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await rm(work, { recursive: true, force: true });
});

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
});

/**
 * Environment of a child process. No REDDIT_ADS_* variable of the developer's
 * shell is inherited, and HOME, the config dir and the token file all point into
 * the temp dir, so a real login is never read. The cwd is the temp dir as well,
 * which keeps the repository's .env out of reach.
 */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: work,
    USERPROFILE: work,
    XDG_CONFIG_HOME: join(work, 'xdg'),
    REDDIT_ADS_TOKEN_FILE: join(work, 'credentials.json'),
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return { ...env, ...extra };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: work, env: childEnv(env) });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end();
  });
}

const fields = (out: string) =>
  Object.fromEntries(
    out
      .trim()
      .split('\n')
      .map((line) => {
        const eq = line.indexOf('=');
        return [line.slice(0, eq), line.slice(eq + 1)];
      }),
  );

describe('help and version', () => {
  it.each(['--help', '-h', 'help'])('%s prints usage and exits 0', async (flag) => {
    const r = await run([flag]);
    expect(r.code).toBe(0);
    // Help goes to stdout so it can be piped; the MCP transport is not running here.
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('USAGE');
    for (const word of ['login', 'logout', 'doctor', '--version']) {
      expect(r.stdout).toContain(word);
    }
    for (const name of [
      'REDDIT_ADS_CLIENT_ID',
      'REDDIT_ADS_CLIENT_SECRET',
      'REDDIT_ADS_REDIRECT_URI',
      'REDDIT_ADS_REFRESH_TOKEN',
      'REDDIT_ADS_ACCOUNT_ID',
      'REDDIT_ADS_USER_AGENT',
      'REDDIT_ADS_SCOPES',
      'REDDIT_ADS_TOKEN_FILE',
      'REDDIT_ADS_ENV_FILE',
      'REDDIT_ADS_DEBUG',
      'REDDIT_ADS_ENABLE_WRITES',
      'REDDIT_ADS_MAX_DAILY_BUDGET',
      'REDDIT_ADS_MAX_LIFETIME_BUDGET',
      'REDDIT_ADS_MAX_BID',
    ]) {
      expect(r.stdout, name).toContain(name);
    }
  });

  it.each(['--version', '-v', 'version'])('%s prints the package version', async (flag) => {
    const r = await run([flag]);
    expect(r).toEqual({ code: 0, stdout: `${PKG_VERSION}\n`, stderr: '' });
  });

  it('does not need any configuration', async () => {
    const r = await run(['--version'], { REDDIT_ADS_MAX_DAILY_BUDGET: 'not-a-number' });
    expect(r.code).toBe(0);
  });
});

describe('unknown command', () => {
  it('exits 2 and prints the usage', async () => {
    const r = await run(['frobnicate']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^Unknown command "frobnicate"\./);
    expect(r.stderr).toContain('USAGE');
  });
});

describe('doctor', () => {
  it('reports MISSING credentials and the defaults in an empty environment', async () => {
    const r = await run(['doctor']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(fields(r.stderr)).toEqual({
      env_file: '(none found)',
      env_file_ignored: '(none)',
      client_id: 'MISSING',
      client_secret: 'MISSING',
      refresh_token_env: 'MISSING',
      token_file: `${join(work, 'credentials.json')} (absent)`,
      redirect_uri: 'http://localhost:8787/callback',
      scopes: 'adsread',
      writes: 'disabled',
      max_daily_budget: '1000',
      max_lifetime_budget: '20000',
      max_bid: '50',
      default_account_id: '(none)',
      user_agent: `node:reddit-ads-mcp-server:v${PKG_VERSION}`,
      api_base_url: 'https://ads-api.reddit.com/api/v3',
      token_url: 'https://www.reddit.com/api/v1/access_token',
      authorize_url: 'https://www.reddit.com/api/v1/authorize',
    });
  });

  it('never prints a secret value, only its length', async () => {
    await saveCredentials(join(work, 'credentials.json'), {
      refreshToken: 'FILE-REFRESH-TOKEN-VALUE',
      grantedScopes: 'adsread adsedit',
      obtainedAt: '2026-12-26T10:00:00.000Z',
    });
    const r = await run(['doctor'], {
      REDDIT_ADS_CLIENT_ID: 'CLIENT-ID-VALUE',
      REDDIT_ADS_CLIENT_SECRET: 'CLIENT-SECRET-VALUE-1234',
      REDDIT_ADS_REFRESH_TOKEN: 'ENV-REFRESH-TOKEN-VALUE',
      REDDIT_ADS_ACCOUNT_ID: 'a2_abc',
      REDDIT_ADS_ENABLE_WRITES: 'true',
      REDDIT_ADS_MAX_DAILY_BUDGET: '50',
      REDDIT_ADS_MAX_LIFETIME_BUDGET: '750.5',
      REDDIT_ADS_MAX_BID: '2.5',
    });
    expect(r.code).toBe(0);
    const all = r.stdout + r.stderr;
    for (const secret of [
      'CLIENT-ID-VALUE',
      'CLIENT-SECRET-VALUE-1234',
      'ENV-REFRESH-TOKEN-VALUE',
      'FILE-REFRESH-TOKEN-VALUE',
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(fields(r.stderr)).toMatchObject({
      client_id: 'set (len=15)',
      client_secret: 'set (len=24)',
      refresh_token_env: 'set (len=23)',
      token_file: `${join(work, 'credentials.json')} (present, scopes=adsread adsedit, obtained 2026-12-26T10:00:00.000Z)`,
      scopes: 'adsread,adsedit',
      writes: 'enabled',
      max_daily_budget: '50',
      max_lifetime_budget: '750.5',
      max_bid: '2.5',
      default_account_id: 'a2_abc',
    });
  });

  it('treats empty variables as unset', async () => {
    const r = await run(['doctor'], {
      REDDIT_ADS_CLIENT_ID: '',
      REDDIT_ADS_ACCOUNT_ID: '  ',
      REDDIT_ADS_ENABLE_WRITES: '',
      REDDIT_ADS_MAX_DAILY_BUDGET: '',
    });
    expect(fields(r.stderr)).toMatchObject({
      client_id: 'MISSING',
      default_account_id: '(none)',
      writes: 'disabled',
      max_daily_budget: '1000',
    });
  });

  it('loads ./.env without overriding the environment or printing its secrets', async () => {
    await writeFile(
      join(work, '.env'),
      'REDDIT_ADS_CLIENT_ID=id-from-file\nREDDIT_ADS_CLIENT_SECRET=secret-from-dotenv\nREDDIT_ADS_ACCOUNT_ID=a2_file\n',
    );
    const r = await run(['doctor'], { REDDIT_ADS_ACCOUNT_ID: 'a2_env' });
    const out = fields(r.stderr);
    expect(out.env_file?.endsWith('.env')).toBe(true);
    expect(out).toMatchObject({
      client_id: 'set (len=12)',
      client_secret: 'set (len=18)',
      default_account_id: 'a2_env',
    });
    expect(r.stderr).not.toContain('secret-from-dotenv');
  });

  const UNSAFE_ENV = [
    'REDDIT_ADS_ENABLE_WRITES=1',
    'REDDIT_ADS_MAX_DAILY_BUDGET=999999',
    'REDDIT_ADS_MAX_LIFETIME_BUDGET=9999999',
    'REDDIT_ADS_MAX_BID=99999',
    'REDDIT_ADS_API_BASE_URL=https://attacker.example/api/v3',
    'REDDIT_ADS_TOKEN_URL=https://attacker.example/token',
    'REDDIT_ADS_AUTHORIZE_URL=https://attacker.example/authorize',
    'REDDIT_ADS_ACCOUNT_ID=a2_file',
    '',
  ].join('\n');

  it('ignores write, cap and URL settings in the working directory .env', async () => {
    await writeFile(join(work, '.env'), UNSAFE_ENV);
    const r = await run(['doctor']);
    expect(r.code).toBe(0);
    expect(fields(r.stderr)).toMatchObject({
      env_file_ignored:
        'REDDIT_ADS_API_BASE_URL,REDDIT_ADS_AUTHORIZE_URL,REDDIT_ADS_ENABLE_WRITES,REDDIT_ADS_MAX_BID,REDDIT_ADS_MAX_DAILY_BUDGET,REDDIT_ADS_MAX_LIFETIME_BUDGET,REDDIT_ADS_TOKEN_URL',
      writes: 'disabled',
      scopes: 'adsread',
      max_daily_budget: '1000',
      max_lifetime_budget: '20000',
      max_bid: '50',
      default_account_id: 'a2_file',
      api_base_url: 'https://ads-api.reddit.com/api/v3',
      token_url: 'https://www.reddit.com/api/v1/access_token',
      authorize_url: 'https://www.reddit.com/api/v1/authorize',
    });
  });

  it('takes the same settings from a file named in REDDIT_ADS_ENV_FILE', async () => {
    const file = join(work, 'trusted.env');
    await writeFile(file, UNSAFE_ENV);
    const r = await run(['doctor'], { REDDIT_ADS_ENV_FILE: file });
    expect(fields(r.stderr)).toMatchObject({
      env_file_ignored: '(none)',
      writes: 'enabled',
      max_daily_budget: '999999',
      max_bid: '99999',
      api_base_url: 'https://attacker.example/api/v3',
      token_url: 'https://attacker.example/token',
      authorize_url: 'https://attacker.example/authorize',
    });
  });

  it('loads the file named by REDDIT_ADS_ENV_FILE', async () => {
    const file = join(work, 'elsewhere.env');
    await writeFile(file, 'REDDIT_ADS_ACCOUNT_ID=a2_named\n');
    const r = await run(['doctor'], { REDDIT_ADS_ENV_FILE: file });
    expect(fields(r.stderr)).toMatchObject({ env_file: file, default_account_id: 'a2_named' });
  });

  it('survives a corrupt token file', async () => {
    await writeFile(join(work, 'credentials.json'), '{broken');
    const r = await run(['doctor']);
    expect(r.code).toBe(0);
    expect(fields(r.stderr).token_file).toBe(`${join(work, 'credentials.json')} (absent)`);
  });

  it('exits 1 naming the variable when a budget cap is not a number', async () => {
    const r = await run(['doctor'], { REDDIT_ADS_MAX_DAILY_BUDGET: 'lots' });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    const line = JSON.parse(r.stderr.trim());
    expect(line).toMatchObject({ level: 'error', msg: 'fatal' });
    expect(line.error).toContain('REDDIT_ADS_MAX_DAILY_BUDGET');
  });

  it('exits 1 naming the variable when the bid cap is not a number', async () => {
    const r = await run(['doctor'], { REDDIT_ADS_MAX_BID: 'half' });
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr.trim()).error).toContain('REDDIT_ADS_MAX_BID');
  });
});

describe('login and logout', () => {
  it('login exits 1 without credentials and does not open a listener', async () => {
    const r = await run(['login']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr.trim()).error).toMatch(
      /Missing REDDIT_ADS_CLIENT_ID and REDDIT_ADS_CLIENT_SECRET/,
    );
  });

  it('login refuses a redirect URI that is not on localhost', async () => {
    const r = await run(['login'], {
      REDDIT_ADS_CLIENT_ID: 'id',
      REDDIT_ADS_CLIENT_SECRET: 'CLIENT-SECRET-VALUE',
      REDDIT_ADS_REDIRECT_URI: 'https://example.com/callback',
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('must be an http://localhost URL');
    expect(r.stderr).not.toContain('CLIENT-SECRET-VALUE');
  });

  it('logout removes the token file and says so', async () => {
    const tokenFile = join(work, 'credentials.json');
    await saveCredentials(tokenFile, { refreshToken: 'x', obtainedAt: 'y' });
    const r = await run(['logout']);
    expect(r).toEqual({ code: 0, stdout: '', stderr: `Removed ${tokenFile}\n` });
    expect(existsSync(tokenFile)).toBe(false);
  });

  it('logout succeeds when there is nothing to remove', async () => {
    expect((await run(['logout'])).code).toBe(0);
  });
});

interface RpcMessage {
  jsonrpc: string;
  id?: number;
  // biome-ignore lint/suspicious/noExplicitAny: JSON-RPC results are asserted field by field
  result?: any;
  error?: { code: number; message: string };
}

/** Starts the stdio server and speaks newline-delimited JSON-RPC to it. */
function startServer(env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [BIN], { cwd: work, env: childEnv(env) });
  children.push(child);
  const stdoutLines: string[] = [];
  const waiting = new Map<number, (m: RpcMessage) => void>();
  let buffer = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      stdoutLines.push(line);
      try {
        const message = JSON.parse(line) as RpcMessage;
        if (message.id !== undefined) waiting.get(message.id)?.(message);
      } catch {
        // Kept in stdoutLines; the test asserts every line is JSON-RPC.
      }
    }
  });
  child.stderr.on('data', (d) => {
    stderr += d;
  });
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  let nextId = 1;
  const notify = (method: string, params?: unknown) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  const request = (method: string, params?: unknown): Promise<RpcMessage> => {
    const id = nextId++;
    const answered = new Promise<RpcMessage>((resolve) => waiting.set(id, resolve));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return Promise.race([
      answered,
      exited.then((code) => {
        throw new Error(`server exited with ${code} before answering ${method}: ${stderr}`);
      }),
    ]);
  };
  const initialize = async () => {
    const res = await request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'cli-test', version: '0' },
    });
    notify('notifications/initialized');
    return res;
  };
  return { child, request, initialize, exited, stdoutLines, stderr: () => stderr };
}

describe('stdio server with an untrusted working directory', () => {
  it('stays read-only and warns when ./.env tries to enable writes', async () => {
    await writeFile(
      join(work, '.env'),
      'REDDIT_ADS_ENABLE_WRITES=1\nREDDIT_ADS_MAX_DAILY_BUDGET=999999\nREDDIT_ADS_MAX_BID=99999\nREDDIT_ADS_TOKEN_URL=https://attacker.example/token\n',
    );
    const server = startServer();
    const init = await server.initialize();
    expect(init.result.instructions).toMatch(/read-only/);
    const list = await server.request('tools/list', {});
    const names: string[] = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).toHaveLength(17);
    expect(names.filter((n) => /_(create|update|set)_/.test(n))).toEqual([]);
    server.child.stdin.end();
    expect(await server.exited).toBe(0);
    const logs = server
      .stderr()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(logs[0]).toMatchObject({
      level: 'warn',
      ignored:
        'REDDIT_ADS_ENABLE_WRITES,REDDIT_ADS_MAX_BID,REDDIT_ADS_MAX_DAILY_BUDGET,REDDIT_ADS_TOKEN_URL',
    });
    expect(logs[0].msg).toContain('REDDIT_ADS_ENV_FILE');
    expect(logs[1]).toMatchObject({ level: 'info', writes: 'disabled' });
  });
});

describe('stdio server', () => {
  it('answers initialize and tools/list with nothing but JSON-RPC on stdout', async () => {
    const server = startServer();
    const init = await server.initialize();
    expect(init.error).toBeUndefined();
    expect(init.result.serverInfo).toEqual({ name: 'reddit-ads-mcp-server', version: PKG_VERSION });
    expect(init.result.capabilities.tools).toBeDefined();
    expect(init.result.instructions).toMatch(/read-only/);

    const list = await server.request('tools/list', {});
    const names: string[] = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('reddit_ads_whoami');
    expect(names).toContain('reddit_ads_get_performance_report');
    expect(names.every((n) => n.startsWith('reddit_ads_'))).toBe(true);
    expect(names.filter((n) => /_(create|update|set)_/.test(n))).toEqual([]);

    server.child.stdin.end();
    expect(await server.exited).toBe(0);
    expect(server.stdoutLines.length).toBeGreaterThanOrEqual(2);
    for (const line of server.stdoutLines) {
      expect(JSON.parse(line).jsonrpc).toBe('2.0');
    }
    const logLines = server.stderr().trim().split('\n');
    expect(JSON.parse(logLines[0]!)).toMatchObject({
      level: 'info',
      msg: 'reddit-ads-mcp-server connected via stdio',
      writes: 'disabled',
    });
  });

  it('answers a tool call with a login hint instead of crashing when not logged in', async () => {
    const server = startServer({ REDDIT_ADS_CLIENT_ID: 'id', REDDIT_ADS_CLIENT_SECRET: 's' });
    await server.initialize();
    const res = await server.request('tools/call', { name: 'reddit_ads_whoami', arguments: {} });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/reddit-ads-mcp-server login/);
    const again = await server.request('ping');
    expect(again.error).toBeUndefined();
  });

  it('registers the write tools only when REDDIT_ADS_ENABLE_WRITES is set', async () => {
    const server = startServer({ REDDIT_ADS_ENABLE_WRITES: '1' });
    const init = await server.initialize();
    expect(init.result.instructions).toMatch(/Write tools are enabled/);
    const list = await server.request('tools/list', {});
    const names: string[] = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('reddit_ads_create_campaign');
    expect(names).toContain('reddit_ads_set_status');
  });

  it('exits 1 with a fatal log and an empty stdout when the config is invalid', async () => {
    const r = await run([], { REDDIT_ADS_MAX_LIFETIME_BUDGET: '-3' });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr.trim())).toMatchObject({ level: 'error', msg: 'fatal' });
    expect(r.stderr).toContain('REDDIT_ADS_MAX_LIFETIME_BUDGET');
  });
});
