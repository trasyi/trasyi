import { describe, expect, test } from 'bun:test';
import { loadConfig } from '../src/infra/config.ts';
import { RateLimiter } from '../src/infra/rate-limit.ts';

describe('config', () => {
  test('safe defaults: loopback, sharing/linkage/odpt off', () => {
    const c = loadConfig({});
    expect(c.host).toBe('127.0.0.1');
    expect(c.sharingEnabled).toBe(false);
    expect(c.linkageEnabled).toBe(false);
    expect(c.odptEnabled).toBe(false);
    expect(c.retentionIntervalMs).toBeGreaterThan(0);
  });

  test('invalid values are rejected', () => {
    expect(() => loadConfig({ TRASYI_PORT: '99999' })).toThrow();
    expect(() => loadConfig({ TRASYI_SHARING_ENABLED: 'maybe' })).toThrow();
    expect(() => loadConfig({ TRASYI_LINKAGE_ENABLED: 'true' })).toThrow();
    expect(() => loadConfig({ TRASYI_ODPT_ENABLED: 'true' })).toThrow();
    // 🎨 ODPT also requires the developer inquiry contact (guideline).
    expect(() => loadConfig({ TRASYI_ODPT_ENABLED: 'true', TRASYI_ODPT_TOKEN: 'x' })).toThrow();
    expect(
      loadConfig({
        TRASYI_ODPT_ENABLED: 'true',
        TRASYI_ODPT_TOKEN: 'x',
        TRASYI_CONTACT_EMAIL: 'dev@example.com',
      }).odptEnabled,
    ).toBe(true);
  });

  test('empty values fall back to safe defaults', () => {
    const c = loadConfig({ TRASYI_HOST: '', TRASYI_LOG_LEVEL: ' ', TRASYI_DB: '' });
    expect(c.host).toBe('127.0.0.1');
    expect(c.logLevel).toBe('info');
    expect(c.dbPath).toBe('./data/trasyi.sqlite');
  });

  test('non-decimal integers are rejected', () => {
    expect(() => loadConfig({ TRASYI_PORT: '0x10' })).toThrow();
    expect(() => loadConfig({ TRASYI_PORT: '1e3' })).toThrow();
    expect(loadConfig({ TRASYI_PORT: ' 9000 ' }).port).toBe(9000);
  });

  test('explicit opt-ins parse', () => {
    const c = loadConfig({ TRASYI_SHARING_ENABLED: 'true', TRASYI_PORT: '9000' });
    expect(c.sharingEnabled).toBe(true);
    expect(c.port).toBe(9000);
  });
});

describe('rate limiter', () => {
  test('allows up to limit then blocks with retry-after', () => {
    const limiter = new RateLimiter(60_000);
    const now = 1_000_000;
    expect(limiter.allow('k', 2, now).ok).toBe(true);
    expect(limiter.allow('k', 2, now).ok).toBe(true);
    const blocked = limiter.allow('k', 2, now);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(limiter.allow('k', 2, now + 61_000).ok).toBe(true);
    expect(limiter.allow('other', 2, now).ok).toBe(true);
  });
});
