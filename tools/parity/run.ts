// ------------------------------------------------------------
// Output-comparison parity harness (Phase 5 style): fixed fixture inputs
// are fed through the new hub and the resulting fields are compared
// against the expected v3 contract values. Intentional differences from
// the previous implementation are recorded in INTENTIONAL_DIFFERENCES
// with reasons; privacy assertions run on every share/sync payload.
//
// Run: bun run parity
// ------------------------------------------------------------
import { createApp } from '../../packages/hub/src/app.ts';
import { loadConfig } from '../../packages/hub/src/infra/config.ts';

export const INTENTIONAL_DIFFERENCES = [
  {
    field: 'discovery.api',
    before: '["v1","v2","v3"] (v1/v2 not implemented)',
    after: '["v3"]',
    reason: 'honest discovery: advertise only what is implemented',
  },
  {
    field: 'sync.unchanged',
    before: 'returned whenever since == cursor, even mid-ride',
    after: 'only when no ride is active; estimate recomputed fresh otherwise',
    reason: '90-second estimate freshness contract',
  },
  {
    field: 'estimate.source',
    before: 'derived by substring-matching the reason text',
    after: 'returned structurally by the estimator',
    reason: 'reason wording stays display-only',
  },
  {
    field: 'estimate.position (GPS)',
    before: 'any fresh GPS point preferred, however far from the line',
    after: 'only points projecting within 1 km of the line',
    reason: 'far-away points produced misleading positions',
  },
  {
    field: 'share issuance',
    before: 'always available, 180-day tokens, no revocation',
    after: 'opt-in (TRASYI_SHARING_ENABLED), default 30 days, list + revoke + audit',
    reason: 'safe defaults for location sharing',
  },
  {
    field: 'line status',
    before: 'Yahoo/JR East pages fetched and parsed (opt-in), worse-of representative',
    after: 'never fetched; status unknown with outbound official links only',
    reason: 'provider terms prohibit secondary/saved use; see docs/data-sources.md',
  },
  {
    field: 'web auth',
    before: 'full-access token in localStorage',
    after: 'httpOnly cookie session',
    reason: 'XSS must not yield full account access',
  },
];

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

function assertNoRawCoordinates(payload: unknown, label: string, checks: Check[]): void {
  const text = JSON.stringify(payload);
  checks.push({
    name: `${label}: no raw coordinates`,
    ok: !text.includes('"lat"') && !text.includes('"lng"'),
  });
}

export async function runParity(): Promise<{ checks: Check[]; passed: number; failed: number }> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) =>
    checks.push({ name, ok, ...(detail ? { detail } : {}) });
  const password = ['parity', 'owner', 'password'].join('-');
  const app = createApp({
    ...loadConfig({}),
    dbPath: ':memory:',
    ownerPassword: password,
    sharingEnabled: true,
    retentionIntervalMs: 0,
    rateLimitPerMinute: 100_000,
    authRateLimitPerMinute: 100_000,
  });
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await app.fetch(
      new Request(`http://127.0.0.1${path}`, {
        method,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };

  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

  const discovery = await call('GET', '/.well-known/trasyi.json');
  check('discovery.api is honest', JSON.stringify(discovery.json.api) === '["v3"]');
  check('discovery.estimateVersion', discovery.json.estimateVersion === 3);

  const reg = await call('POST', '/api/v3/auth/device', undefined, {
    password,
    deviceName: 'parity',
  });
  check(
    'device registration shape',
    reg.status === 201 &&
      typeof reg.json.accessToken === 'string' &&
      typeof reg.json.refreshToken === 'string',
  );
  const token = reg.json.accessToken as string;

  // ------------------------------------------------------------
  // Riding window relative to now (JST) so the harness is deterministic
  // at any wall-clock time: departed 10 minutes ago, arriving in 60.
  // ------------------------------------------------------------
  const jst = new Date(Date.now() + 9 * 3600 * 1000);
  const hhmm = (d: Date) => d.toISOString().slice(11, 16);
  const dep = hhmm(new Date(jst.getTime() - 10 * 60 * 1000));
  const arr = hhmm(new Date(jst.getTime() + 60 * 60 * 1000));
  const riding = await call('POST', '/api/v3/riding', token, {
    date: today,
    dir: 'inbound',
    dep,
    arr,
    type: '普通',
  });
  check('riding echo', riding.json.riding?.dep === dep && riding.json.riding?.gpsOnly === false);
  check(
    'estimate shape',
    riding.json.estimate?.gpsOnly === false && Array.isArray(riding.json.estimate?.stops),
  );
  check(
    'estimate delay fields',
    typeof riding.json.estimate?.delay?.minutes === 'number' &&
      typeof riding.json.estimate?.delay?.reason === 'string',
  );

  const now = Date.now();
  const batch = await call('POST', '/api/v3/locations:batch', token, {
    points: [{ lat: 36.13969, lng: 139.38992, acc: 20, ts: now }],
  });
  check(
    'location ack counts persisted only',
    batch.json.stored === 1 && batch.json.ack?.lastTs === now,
  );
  const dup = await call('POST', '/api/v3/locations:batch', token, {
    points: [{ lat: 36.13969, lng: 139.38992, acc: 20, ts: now }],
  });
  check('duplicate batch ack', dup.json.stored === 0 && dup.json.duplicates === 1);

  const ann = await call('POST', '/api/v3/riding/announcements', token, {
    kind: 'delay',
    delayMinutes: 7,
    recordedAt: now,
  });
  check(
    'announcement anchor',
    ann.json.estimate?.delayMinutes === 7 && ann.json.estimate?.source === 'announcement',
  );

  const line = await call('GET', '/api/v3/line-status', token);
  check(
    'line status honest unknown + official links',
    line.json.status === 'unknown' &&
      line.json.lines?.length === 3 &&
      line.json.lines?.[0]?.officialLinks?.length === 3,
  );
  check('line delayMinutes not scraped', line.json.lines?.[0]?.delayMinutes === null);
  const pub = await call('GET', '/api/v3/public-train-info');
  check('public train info has 14 lines', pub.json.lines?.length === 14);

  const sync = await call('GET', '/api/v3/sync', token);
  check('sync shape', typeof sync.json.cursor === 'number' && sync.json.riding !== null);
  check(
    'sync linkage digest only',
    sync.json.linkage?.atlas?.enabled === false && !('events' in (sync.json.linkage ?? {})),
  );
  assertNoRawCoordinates(sync.json.estimate, 'sync estimate', checks);

  const issued = await call('POST', '/api/v3/share-link', token, { days: 7 });
  const sharePayload = await call('GET', `/api/v3/share/${issued.json.token}`);
  check(
    'share payload riding/estimate/line',
    sharePayload.json.ok === true && 'estimate' in sharePayload.json && 'line' in sharePayload.json,
  );
  assertNoRawCoordinates(sharePayload.json, 'share payload', checks);
  check(
    'share payload has no announcements/history/linkage',
    !('announcements' in sharePayload.json) && !('linkage' in sharePayload.json),
  );

  const timetable = await call('GET', '/api/v3/timetable', token);
  check(
    'timetable labeled sample',
    timetable.json.sample === true && timetable.json.trains?.length > 0,
  );

  const err = await call('GET', '/api/v3/sync');
  check(
    'error shape',
    err.status === 401 &&
      err.json.error?.code === 'unauthorized' &&
      err.json.error?.retryable === false,
  );

  const failed = checks.filter((c) => !c.ok).length;
  return { checks, passed: checks.length - failed, failed };
}

if (import.meta.main) {
  const { checks, passed, failed } = await runParity();
  for (const c of checks)
    console.log(`${c.ok ? 'ok' : 'FAIL'} - ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  console.log(`\nparity: ${passed} passed, ${failed} failed`);
  console.log(
    `intentional differences recorded: ${INTENTIONAL_DIFFERENCES.length} (see docs/PARITY.md)`,
  );
  if (failed > 0) process.exit(1);
}
