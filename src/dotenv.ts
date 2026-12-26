import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/**
 * Loads a .env file (KEY=VALUE format) into process.env without overwriting
 * variables that are already set. Search order:
 *
 *   1. $REDDIT_ADS_ENV_FILE if set (absolute or relative to cwd)
 *   2. <cwd>/.env
 *
 * Returns the path that was loaded, or null if no file was found. Uses
 * Node's built-in process.loadEnvFile() (stable since 20.12) so there are
 * no third-party deps.
 */
export function loadDotenv(): string | null {
  const candidates: string[] = [];
  const explicit = process.env.REDDIT_ADS_ENV_FILE;
  if (explicit) {
    candidates.push(isAbsolute(explicit) ? explicit : resolve(process.cwd(), explicit));
  }
  candidates.push(resolve(process.cwd(), '.env'));

  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      // process.loadEnvFile is no-overwrite by default in Node 20.12+
      process.loadEnvFile(path);
      return path;
    } catch {
      // ignore and try the next candidate
    }
  }
  return null;
}
