import { createRequire } from 'node:module';

// package.json sits one level above both src/ and dist/ and is always in the
// npm tarball, so the version cannot drift from the published one.
const pkg = createRequire(import.meta.url)('../package.json') as { version: string };

export const VERSION: string = pkg.version;
