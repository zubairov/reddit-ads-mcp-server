import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clearCredentials, loadCredentials, saveCredentials } from '../src/auth/storage.js';
import { isWindows, tempDir } from './fixtures-core.js';

const creds = {
  refreshToken: 'rt-123',
  grantedScopes: 'adsread adsedit',
  obtainedAt: '2026-12-26T10:00:00.000Z',
};

describe('credentials storage', () => {
  it('round-trips credentials through a file', async () => {
    const path = join(await tempDir(), 'credentials.json');
    await saveCredentials(path, creds);
    expect(await loadCredentials(path)).toEqual(creds);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(creds);
  });

  it('creates missing parent directories', async () => {
    const path = join(await tempDir(), 'a', 'b', 'credentials.json');
    await saveCredentials(path, creds);
    expect(await loadCredentials(path)).toEqual(creds);
  });

  it.skipIf(isWindows)('writes the file as 600 inside a 700 directory', async () => {
    const dir = join(await tempDir(), 'reddit-ads-mcp');
    const path = join(dir, 'credentials.json');
    await saveCredentials(path, creds);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
  });

  it.skipIf(isWindows)('tightens an existing world-readable file to 600', async () => {
    const path = join(await tempDir(), 'credentials.json');
    await writeFile(path, '{}', { mode: 0o644 });
    await chmod(path, 0o644);
    await saveCredentials(path, creds);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await loadCredentials(path)).toEqual(creds);
  });

  it('leaves no temporary file behind, also when the write fails', async () => {
    const dir = await tempDir();
    await saveCredentials(join(dir, 'credentials.json'), creds);
    expect(await readdir(dir)).toEqual(['credentials.json']);
    // The target is a directory, so the final rename fails.
    await mkdir(join(dir, 'taken.json'));
    await writeFile(join(dir, 'taken.json', 'keep'), 'x');
    await expect(saveCredentials(join(dir, 'taken.json'), creds)).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual(['credentials.json', 'taken.json']);
  });

  it('overwrites earlier credentials', async () => {
    const path = join(await tempDir(), 'credentials.json');
    await saveCredentials(path, creds);
    await saveCredentials(path, { refreshToken: 'newer', obtainedAt: 'later' });
    expect(await loadCredentials(path)).toEqual({ refreshToken: 'newer', obtainedAt: 'later' });
  });

  it('returns null when the file does not exist', async () => {
    expect(await loadCredentials(join(await tempDir(), 'missing.json'))).toBeNull();
  });

  it('rejects on a corrupt file instead of pretending there is no login', async () => {
    const path = join(await tempDir(), 'credentials.json');
    await writeFile(path, '{not json');
    await expect(loadCredentials(path)).rejects.toThrow(SyntaxError);
  });

  it('rejects when the path is a directory', async () => {
    const path = join(await tempDir(), 'credentials.json');
    await mkdir(path);
    await expect(loadCredentials(path)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('clearCredentials removes the file and is a no-op when it is already gone', async () => {
    const path = join(await tempDir(), 'credentials.json');
    await saveCredentials(path, creds);
    await clearCredentials(path);
    expect(await loadCredentials(path)).toBeNull();
    await expect(clearCredentials(path)).resolves.toBeUndefined();
  });
});
