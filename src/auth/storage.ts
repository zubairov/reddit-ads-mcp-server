import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface StoredCredentials {
  refreshToken: string;
  /** Scopes granted by Reddit (space-separated, from the token response). */
  grantedScopes?: string;
  obtainedAt: string;
}

export async function loadCredentials(path: string): Promise<StoredCredentials | null> {
  try {
    const raw = await readFile(path, 'utf8');
    return JSON.parse(raw) as StoredCredentials;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function saveCredentials(path: string, creds: StoredCredentials): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // writeFile's mode only applies to a file it creates. Writing a new 600 file
  // and renaming it over the target means the token never sits in a file that
  // already existed with wider permissions, and a crash cannot leave half a file.
  const tmp = `${path}.${process.pid}.tmp`;
  await rm(tmp, { force: true });
  try {
    await writeFile(tmp, JSON.stringify(creds, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export async function clearCredentials(path: string): Promise<void> {
  await rm(path, { force: true });
}
