export interface HubConfig {
  host: string;
  port: number;
  dbPath: string;
  // ------------------------------------------------------------
  // Initial owner password (bootstrap only; stored hashed, then env may be removed).
  // ------------------------------------------------------------
  ownerPassword: string | undefined;
  sharingEnabled: boolean;
  shareMaxDays: number;
  linkageEnabled: boolean;
  linkageBaseUrl: string | undefined;
  linkageToken: string | undefined;
  odptEnabled: boolean;
  odptToken: string | undefined;
  timetablePath: string | undefined;
  contactEmail: string | undefined;
  retentionIntervalMs: number;
  rateLimitPerMinute: number;
  authRateLimitPerMinute: number;
  cookieSecure: boolean;
  webDistDir: string | undefined;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

function bool(env: Record<string, string | undefined>, key: string, fallback: boolean): boolean {
  const v = env[key];
  if (v === undefined || v === '') return fallback;
  if (['1', 'true', 'on', 'yes'].includes(v.toLowerCase())) return true;
  if (['0', 'false', 'off', 'no'].includes(v.toLowerCase())) return false;
  throw new Error(`${key} must be a boolean (true/false)`);
}

function int(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const v = env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${key} must be an integer in ${min}..${max}`);
  return n;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): HubConfig {
  const logLevel = env.TRASYI_LOG_LEVEL ?? 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(logLevel))
    throw new Error('TRASYI_LOG_LEVEL is invalid');
  const linkageEnabled = bool(env, 'TRASYI_LINKAGE_ENABLED', false);
  if (linkageEnabled && !env.TRASYI_LINKAGE_BASE_URL)
    throw new Error('TRASYI_LINKAGE_BASE_URL is required when linkage is enabled');
  const odptEnabled = bool(env, 'TRASYI_ODPT_ENABLED', false);
  if (odptEnabled && !env.TRASYI_ODPT_TOKEN)
    throw new Error('TRASYI_ODPT_TOKEN is required when ODPT is enabled');
  // ------------------------------------------------------------
  // ODPT guideline: display a developer inquiry contact with the data.
  // ------------------------------------------------------------
  if (odptEnabled && !env.TRASYI_CONTACT_EMAIL) {
    throw new Error(
      'TRASYI_CONTACT_EMAIL is required when ODPT is enabled (developer inquiry contact shown with ODPT data)',
    );
  }
  return {
    host: env.TRASYI_HOST ?? env.HOST ?? '127.0.0.1',
    port: int(env, 'TRASYI_PORT', int(env, 'PORT', 8787, 0, 65535), 0, 65535),
    dbPath: env.TRASYI_DB ?? './data/trasyi.sqlite',
    ownerPassword: env.TRASYI_OWNER_PASSWORD ?? env.TRASYI_PASSWORD,
    sharingEnabled: bool(env, 'TRASYI_SHARING_ENABLED', false),
    shareMaxDays: int(env, 'TRASYI_SHARE_MAX_DAYS', 180, 1, 365),
    linkageEnabled,
    linkageBaseUrl: env.TRASYI_LINKAGE_BASE_URL,
    linkageToken: env.TRASYI_LINKAGE_TOKEN,
    odptEnabled,
    odptToken: env.TRASYI_ODPT_TOKEN,
    timetablePath: env.TRASYI_TIMETABLE_PATH,
    contactEmail: env.TRASYI_CONTACT_EMAIL,
    retentionIntervalMs: int(env, 'TRASYI_RETENTION_INTERVAL_MS', 3_600_000, 0, 86_400_000),
    rateLimitPerMinute: int(env, 'TRASYI_RATE_LIMIT_PER_MINUTE', 300, 1, 100_000),
    authRateLimitPerMinute: int(env, 'TRASYI_AUTH_RATE_LIMIT_PER_MINUTE', 20, 1, 10_000),
    cookieSecure: bool(env, 'TRASYI_COOKIE_SECURE', false),
    webDistDir: env.TRASYI_WEB_DIST,
    logLevel: logLevel as HubConfig['logLevel'],
  };
}
