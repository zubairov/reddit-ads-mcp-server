#!/usr/bin/env node
// Offline check of the published artifact: packs the repo, installs the tarball into an
// empty project, and drives the installed bin the way an MCP host does. Needs a prior
// `npm run build`. Makes no Reddit API call: initialize and tools/list never authenticate.
// Usage: node .github/scripts/smoke-package.mjs [path/to/package.tgz]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const out = (line) => process.stdout.write(`${line}\n`);

const work = mkdtempSync(join(tmpdir(), 'reddit-ads-mcp-smoke-'));
let child;

function fail(message) {
  throw new Error(message);
}

// Credentials and env-file overrides are dropped so the run cannot reach a real account,
// and the token file points into the temp dir so a developer's stored login is never read.
function cleanEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('REDDIT_ADS_')) env[key] = value;
  }
  env.REDDIT_ADS_TOKEN_FILE = join(work, 'credentials.json');
  return env;
}

function resolveTarball() {
  if (process.argv[2]) return resolve(process.argv[2]);
  const packed = execFileSync(
    npm,
    ['pack', '--json', '--ignore-scripts', '--pack-destination', work],
    {
      cwd: root,
      encoding: 'utf8',
    },
  );
  return join(work, JSON.parse(packed)[0].filename);
}

function rpcSession(bin, env, cwd) {
  child = spawn(process.execPath, [bin], { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  const exited = new Promise((_, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`server exited early with code ${code}`)));
  });
  exited.catch(() => {});
  const send = (message) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let nextId = 1;
  const request = (method, params) => {
    const id = nextId++;
    const answered = new Promise((res) => pending.set(id, res));
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`no answer to ${method} within 15s`)), 15_000).unref(),
    );
    send({ id, method, params });
    return Promise.race([answered, exited, timeout]).then((message) => {
      if (message.error) fail(`${method} returned an error: ${JSON.stringify(message.error)}`);
      return message.result;
    });
  };
  return { request, notify: (method) => send({ method }) };
}

try {
  const tarball = resolveTarball();
  const project = join(work, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), '{"name":"smoke","private":true}\n');
  execFileSync(npm, ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball], {
    cwd: project,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  out(`installed ${tarball}`);

  const installed = join(project, 'node_modules', pkg.name);
  const binPath = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin[pkg.name];
  const bin = join(installed, binPath);
  const env = cleanEnv();

  // Runs through the .bin shim, which is what `npx reddit-ads-mcp-server` resolves to.
  const shim = join(project, 'node_modules', '.bin', pkg.name);
  const versionRun = spawnSync(shim, ['--version'], {
    cwd: project,
    env,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (versionRun.status !== 0) fail(`--version exited with ${versionRun.status}`);
  const reported = versionRun.stdout.trim();
  if (reported !== pkg.version) {
    fail(`--version printed "${reported}" but package.json says "${pkg.version}"`);
  }
  out(`--version: ${reported}`);

  const rpc = rpcSession(bin, env, project);
  const init = await rpc.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'package-smoke', version: '0' },
  });
  if (init.serverInfo?.name !== pkg.name) {
    fail(`initialize answered as "${init.serverInfo?.name}", expected "${pkg.name}"`);
  }
  if (init.serverInfo.version !== pkg.version) {
    fail(`server reports version "${init.serverInfo.version}", package.json says "${pkg.version}"`);
  }
  out(
    `initialize: ${init.serverInfo.name}@${init.serverInfo.version}, protocol ${init.protocolVersion}`,
  );
  rpc.notify('notifications/initialized');

  const { tools } = await rpc.request('tools/list', {});
  if (!Array.isArray(tools) || tools.length === 0) fail('tools/list returned no tools');
  for (const tool of tools) {
    if (!tool.name || tool.inputSchema?.type !== 'object') {
      fail(`tool ${JSON.stringify(tool.name)} has no object inputSchema`);
    }
  }
  out(`tools/list: ${tools.length} tools (${tools.map((t) => t.name).join(', ')})`);
  out('package smoke test passed');
} catch (err) {
  process.stderr.write(`package smoke test FAILED: ${err instanceof Error ? err.message : err}\n`);
  process.exitCode = 1;
} finally {
  child?.removeAllListeners('exit');
  child?.kill();
  rmSync(work, { recursive: true, force: true });
}
