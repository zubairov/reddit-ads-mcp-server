import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // Listing src/** counts files no test imports, so an untested module lowers the numbers.
      include: ['src/**/*.ts'],
      // src/index.ts runs main() on import and reads process.argv, so it cannot be loaded
      // in-process. The CI package job runs it as a child process (--version, stdio
      // handshake) instead, which v8 coverage does not see.
      exclude: ['src/index.ts'],
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 75,
        statements: 85,
      },
    },
  },
});
