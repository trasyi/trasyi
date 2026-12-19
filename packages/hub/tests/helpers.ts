import { createApp, type App, type AppOverrides } from '../src/app.ts';
import { loadConfig, type HubConfig } from '../src/infra/config.ts';

export const TEST_PASSWORD = ['test', 'owner', 'password'].join('-');

export function testConfig(overrides: Partial<HubConfig> = {}): HubConfig {
  return {
    ...loadConfig({}),
    dbPath: ':memory:',
    ownerPassword: TEST_PASSWORD,
    sharingEnabled: true,
    retentionIntervalMs: 0,
    rateLimitPerMinute: 100_000,
    authRateLimitPerMinute: 100_000,
    ...overrides,
  };
}

export function testApp(
  configOverrides: Partial<HubConfig> = {},
  overrides: AppOverrides = {},
): App {
  return createApp(testConfig(configOverrides), overrides);
}

export async function call(
  app: App,
  method: string,
  path: string,
  opts: { token?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: Record<string, any>; headers: Headers; text: string }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await app.fetch(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
  const text = await res.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text) as Record<string, any>;
  } catch {
    // ------------------------------------
    // non-JSON response (CSV / HTML / SSE)
    // ------------------------------------
  }
  return { status: res.status, json, headers: res.headers, text };
}

export async function registerDevice(
  app: App,
  name = 'test-device',
): Promise<{ token: string; refreshToken: string; deviceId: string }> {
  const res = await call(app, 'POST', '/api/v3/auth/device', {
    body: { password: TEST_PASSWORD, deviceName: name },
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${res.text}`);
  return {
    token: res.json.accessToken,
    refreshToken: res.json.refreshToken,
    deviceId: res.json.deviceId,
  };
}

// -------------------------------------------------
// JST wall-clock -> epoch ms for a fixed test date.
// -------------------------------------------------
export function jst(date: string, h: number, m: number, s = 0): number {
  return Date.parse(
    `${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}+09:00`,
  );
}
