import { afterEach, describe, expect, it, vi } from 'vitest';

/** Imports a fresh copy of the logger: it reads REDDIT_ADS_DEBUG once, at load time. */
async function loadLogger(debug?: string) {
  vi.resetModules();
  vi.stubEnv('REDDIT_ADS_DEBUG', debug);
  const { log } = await import('../src/logging.js');
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const lines = () => stderr.mock.calls.map((c) => String(c[0]));
  return { log, stderr, stdout, lines };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('log', () => {
  it.each(['info', 'warn', 'error'] as const)(
    'writes %s as one JSON line to stderr and nothing to stdout',
    async (level) => {
      vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00.000Z') });
      const { log, stdout, lines } = await loadLogger();
      log[level]('something happened', { status: 429, url: 'https://x.example/y' });
      expect(lines()).toHaveLength(1);
      expect(lines()[0]!.endsWith('\n')).toBe(true);
      expect(lines()[0]!.trimEnd()).not.toContain('\n');
      expect(JSON.parse(lines()[0]!)).toEqual({
        ts: '2026-12-26T10:00:00.000Z',
        level,
        msg: 'something happened',
        status: 429,
        url: 'https://x.example/y',
      });
      expect(stdout).not.toHaveBeenCalled();
    },
  );

  it('logs a message without fields', async () => {
    const { log, lines } = await loadLogger();
    log.info('plain');
    expect(Object.keys(JSON.parse(lines()[0]!))).toEqual(['ts', 'level', 'msg']);
  });

  it('keeps a multi-line message on one line', async () => {
    const { log, lines } = await loadLogger();
    log.error('fatal', { error: 'line one\nline two' });
    expect(lines()[0]!.trimEnd().split('\n')).toHaveLength(1);
    expect(JSON.parse(lines()[0]!).error).toBe('line one\nline two');
  });

  it.each([undefined, '', '0', 'false', 'yes'])(
    'drops debug messages when REDDIT_ADS_DEBUG is %j',
    async (value) => {
      const { log, stderr, stdout } = await loadLogger(value);
      log.debug('noisy', { a: 1 });
      expect(stderr).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
    },
  );

  it.each(['1', 'true'])(
    'writes debug messages to stderr when REDDIT_ADS_DEBUG is %j',
    async (value) => {
      const { log, stdout, lines } = await loadLogger(value);
      log.debug('noisy', { a: 1 });
      expect(JSON.parse(lines()[0]!)).toMatchObject({ level: 'debug', msg: 'noisy', a: 1 });
      expect(stdout).not.toHaveBeenCalled();
    },
  );
});
