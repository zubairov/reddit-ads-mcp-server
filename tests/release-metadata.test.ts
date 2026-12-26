import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The release workflow publishes package.json to npm and server.json to the MCP registry.
// The registry rejects a server.json whose name differs from the mcpName inside the published
// npm package, and a version in one file that the other does not carry would list a package
// that does not exist. These tests fail in CI as soon as the files drift apart.

interface PackageJson {
  name: string;
  version: string;
  mcpName: string;
  repository: { url: string };
}

interface ServerJson {
  $schema: string;
  name: string;
  description: string;
  version: string;
  repository: { url: string; source: string };
  packages: Array<{
    registryType: string;
    registryBaseUrl?: string;
    identifier: string;
    version: string;
  }>;
}

function readJson<T>(file: string): T {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

const pkg = readJson<PackageJson>('package.json');
const lock = readJson<{ version: string; packages: Record<string, { version: string }> }>(
  'package-lock.json',
);
const server = readJson<ServerJson>('server.json');

describe('release metadata', () => {
  it('carries the package.json version in server.json', () => {
    expect(server.version).toBe(pkg.version);
  });

  it('lists exactly the npm package from package.json, at the same version', () => {
    expect(
      server.packages.map(({ registryType, identifier, version }) => ({
        registryType,
        identifier,
        version,
      })),
    ).toEqual([{ registryType: 'npm', identifier: pkg.name, version: pkg.version }]);
  });

  it('only names the public npm registry, the one the MCP registry accepts', () => {
    for (const entry of server.packages) {
      expect(entry.registryBaseUrl ?? 'https://registry.npmjs.org').toBe(
        'https://registry.npmjs.org',
      );
    }
  });

  it('names the server exactly as mcpName in package.json', () => {
    expect(server.name).toBe(pkg.mcpName);
  });

  it('uses the io.github namespace of the repository owner, which GitHub OIDC grants', () => {
    const match = /github\.com\/([^/]+)\/([^/.]+)/.exec(pkg.repository.url);
    expect(match).not.toBeNull();
    const [, owner, repo] = match!;
    expect(server.name.startsWith(`io.github.${owner}/`)).toBe(true);
    expect(server.repository).toEqual({
      url: `https://github.com/${owner}/${repo}`,
      source: 'github',
    });
  });

  it('stays inside the limits of the server.json schema', () => {
    expect(server.$schema).toMatch(
      /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/\d{4}-\d{2}-\d{2}\/server\.schema\.json$/,
    );
    expect(server.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(server.description.length).toBeGreaterThan(0);
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it('carries the package.json version in package-lock.json', () => {
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages['']?.version).toBe(pkg.version);
  });
});
