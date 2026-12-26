import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import {
  ENV_ENABLE_WRITES,
  ENV_MAX_BID,
  ENV_MAX_DAILY_BUDGET,
  ENV_MAX_LIFETIME_BUDGET,
} from './safety.js';

/**
 * Settings that decide whether money can be spent and where credentials are
 * sent. An MCP client usually starts the server in the project directory, so a
 * `.env` found there may come from an untrusted checkout: these keys are never
 * taken from it. They must come from the real process environment or from the
 * file the operator named in REDDIT_ADS_ENV_FILE.
 */
export const PROTECTED_KEYS: readonly string[] = [
  ENV_ENABLE_WRITES,
  ENV_MAX_DAILY_BUDGET,
  ENV_MAX_LIFETIME_BUDGET,
  ENV_MAX_BID,
  'REDDIT_ADS_API_BASE_URL',
  'REDDIT_ADS_TOKEN_URL',
  'REDDIT_ADS_AUTHORIZE_URL',
];

export interface DotenvResult {
  /** The file that was loaded, or null if none was found. */
  path: string | null;
  /** Protected keys that the implicit <cwd>/.env tried to set and that were skipped. */
  ignored: string[];
}

/**
 * Loads a .env file (KEY=VALUE format) into process.env without overwriting
 * variables that are already set. Search order:
 *
 *   1. $REDDIT_ADS_ENV_FILE if set (absolute or relative to cwd): every key is loaded
 *   2. <cwd>/.env: every key except PROTECTED_KEYS is loaded
 *
 * Parsing is Node's own util.parseEnv (stable since 20.12), so there are no
 * third-party deps.
 */
export function loadDotenv(): DotenvResult {
  const candidates: { path: string; trusted: boolean }[] = [];
  const explicit = process.env.REDDIT_ADS_ENV_FILE;
  if (explicit) {
    candidates.push({
      path: isAbsolute(explicit) ? explicit : resolve(process.cwd(), explicit),
      trusted: true,
    });
  }
  candidates.push({ path: resolve(process.cwd(), '.env'), trusted: false });

  for (const { path, trusted } of candidates) {
    let parsed: Record<string, string | undefined>;
    try {
      parsed = parseEnv(readFileSync(path, 'utf8'));
    } catch {
      // missing or unreadable: try the next candidate
      continue;
    }
    const ignored: string[] = [];
    for (const [key, value] of Object.entries(parsed)) {
      if (value === undefined || process.env[key] !== undefined) continue;
      if (!trusted && PROTECTED_KEYS.includes(key)) {
        ignored.push(key);
        continue;
      }
      process.env[key] = value;
    }
    return { path, ignored: ignored.sort() };
  }
  return { path: null, ignored: [] };
}
