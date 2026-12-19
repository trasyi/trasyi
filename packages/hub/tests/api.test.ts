import { describe, expect, test } from 'bun:test';
import { TEST_PASSWORD, call, jst, registerDevice, testApp } from './helpers.ts';

const DATE = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

describe('discovery and health (safe defaults, no secrets)', () => {
  test('discovery advertises only v3 and enabled features', async () => {
    const app = testApp({ sharingEnabled: false, ownerPassword: undefined });
    const res = await call(app, 'GET', '/.well-known/trasyi.json');
    expect(res.status).toBe(200);
    expect(res.json.api).toEqual(['v3']);
    expect(res.json.features).not.toContain('share-links');
    expect(res.json.features).toContain('device-auth');
  });

  test('health works without setup; registration reports setup_required', async () => {
    const app = testApp({ ownerPassword: undefined });
    const health = await call(app, 'GET', '/healthz');
    expect(health.json.ok).toBe(true);
    expect(health.json.setupRequired).toBe(true);
    const reg = await call(app, 'POST', '/api/v3/auth/device', {
      body: { password: 'x', deviceName: 'd' },
    });
    expect(reg.status).toBe(503);
    expect(reg.json.error.code).toBe('setup_required');
  });

  test('security headers present', async () => {
    const app = testApp();
    const res = await call(app, 'GET', '/healthz');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('unknown route uses common error shape', async () => {
    const app = testApp();
    const res = await call(app, 'GET', '/api/v3/nope');
    expect(res.status).toBe(404);
    expect(res.json).toEqual({
      ok: false,
      error: { code: 'not_found', message: 'Route not found.', retryable: false },
    });
  });
});

describe('auth and devices', () => {
  test('register, authenticate, list, revoke', async () => {
    const app = testApp();
    const wrong = await call(app, 'POST', '/api/v3/auth/device', {
      body: { password: 'wrong', deviceName: 'd' },
    });
    expect(wrong.status).toBe(401);
    const { token, deviceId } = await registerDevice(app, 'phone');
    const list = await call(app, 'GET', '/api/v3/auth/devices', { token });
    expect(list.json.devices.length).toBe(1);
    expect(list.json.devices[0].name).toBe('phone');
    const revoke = await call(app, 'DELETE', `/api/v3/auth/devices/${deviceId}`, { token });
    expect(revoke.status).toBe(200);
    const after = await call(app, 'GET', '/api/v3/auth/devices', { token });
    expect(after.status).toBe(401);
  });

  test('refresh rotation and reuse detection revokes the family', async () => {
    const app = testApp();
    const { token, refreshToken } = await registerDevice(app);
    const rotated = await call(app, 'POST', '/api/v3/auth/refresh', { body: { refreshToken } });
    expect(rotated.status).toBe(200);
    const newToken = rotated.json.accessToken as string;
    expect((await call(app, 'GET', '/api/v3/auth/devices', { token: newToken })).status).toBe(200);
    // ------------------------------------------------------------
    // Reusing the old refresh token is a theft signal: family revoked.
    // ------------------------------------------------------------
    const reuse = await call(app, 'POST', '/api/v3/auth/refresh', { body: { refreshToken } });
    expect(reuse.status).toBe(401);
    expect((await call(app, 'GET', '/api/v3/auth/devices', { token: newToken })).status).toBe(401);
    expect((await call(app, 'GET', '/api/v3/auth/devices', { token })).status).toBe(401);
    const reuseNew = await call(app, 'POST', '/api/v3/auth/refresh', {
      body: { refreshToken: rotated.json.refreshToken },
    });
    expect(reuseNew.status).toBe(401);
  });

  test('password change revokes all sessions; new password works', async () => {
    const app = testApp();
    const a = await registerDevice(app, 'a');
    const b = await registerDevice(app, 'b');
    const change = await call(app, 'POST', '/api/v3/auth/password', {
      token: a.token,
      body: { currentPassword: TEST_PASSWORD, newPassword: ['new', 'password', '123'].join('-') },
    });
    expect(change.status).toBe(200);
    expect(change.json.sessionsRevoked).toBe(true);
    expect((await call(app, 'GET', '/api/v3/auth/devices', { token: a.token })).status).toBe(401);
    expect((await call(app, 'GET', '/api/v3/auth/devices', { token: b.token })).status).toBe(401);
    const oldPw = await call(app, 'POST', '/api/v3/auth/device', {
      body: { password: TEST_PASSWORD, deviceName: 'c' },
    });
    expect(oldPw.status).toBe(401);
    const newPw = await call(app, 'POST', '/api/v3/auth/device', {
      body: { password: ['new', 'password', '123'].join('-'), deviceName: 'c' },
    });
    expect(newPw.status).toBe(201);
  });

  test('web session uses httpOnly cookie; CSRF header required for mutations', async () => {
    const app = testApp();
    const login = await call(app, 'POST', '/api/v3/auth/web-session', {
      body: { password: TEST_PASSWORD, deviceName: 'web' },
    });
    expect(login.status).toBe(201);
    const setCookie = login.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(login.json.accessToken).toBeUndefined();
    const cookie = setCookie.split(';')[0]!;
    expect((await call(app, 'GET', '/api/v3/sync', { cookie })).status).toBe(200);
    const noHeader = await call(app, 'DELETE', '/api/v3/riding', { cookie });
    expect(noHeader.status).toBe(403);
    const withHeader = await call(app, 'DELETE', '/api/v3/riding', {
      cookie,
      headers: { 'X-Trasyi-Client': 'web' },
    });
    expect(withHeader.status).toBe(200);
  });

  test('rate limiting on auth routes', async () => {
    const app = testApp({ authRateLimitPerMinute: 3 });
    let last = 0;
    for (let i = 0; i < 5; i++) {
      last = (
        await call(app, 'POST', '/api/v3/auth/device', {
          body: { password: 'wrong', deviceName: 'd' },
        })
      ).status;
    }
    expect(last).toBe(429);
  });
});

describe('riding, announcements, locations', () => {
  test('set riding, announce, sync reflects estimate; unchanged when idle', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    const set = await call(app, 'POST', '/api/v3/riding', {
      token,
      body: { date: DATE, dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' },
    });
    expect(set.status).toBe(200);
    expect(set.json.riding.dep).toBe('17:11');
    expect(set.json.estimate.gpsOnly).toBe(false);

    const ann = await call(app, 'POST', '/api/v3/riding/announcements', {
      token,
      body: { kind: 'delay', delayMinutes: 7, recordedAt: Date.now() },
    });
    expect(ann.status).toBe(200);
    expect(ann.json.estimate.delayMinutes).toBe(7);
    expect(ann.json.estimate.source).toBe('announcement');

    const sync = await call(app, 'GET', '/api/v3/sync', { token });
    expect(sync.json.announcements.length).toBe(1);
    expect(sync.json.linkage.atlas.enabled).toBe(false);
    expect(sync.json.linkage.odpt.enabled).toBe(false);

    await call(app, 'DELETE', '/api/v3/riding', { token });
    const sync2 = await call(app, 'GET', '/api/v3/sync', { token });
    const unchanged = await call(app, 'GET', `/api/v3/sync?since=${sync2.json.cursor}`, { token });
    expect(unchanged.json.unchanged).toBe(true);
  });

  test('validation rejects bad riding and announcement payloads', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    expect(
      (
        await call(app, 'POST', '/api/v3/riding', {
          token,
          body: { date: 'x', dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(app, 'POST', '/api/v3/riding', {
          token,
          body: { date: DATE, dir: 'sideways', dep: '17:11', arr: '18:33', type: '普通' },
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(app, 'POST', '/api/v3/riding/announcements', { token, body: { kind: 'bogus' } }))
        .status,
    ).toBe(400);
    // -------------------------------------------------------
    // Announcement without active riding -> validation error.
    // -------------------------------------------------------
    expect(
      (
        await call(app, 'POST', '/api/v3/riding/announcements', {
          token,
          body: { kind: 'delay', delayMinutes: 3 },
        })
      ).status,
    ).toBe(400);
  });

  test('location batch ack counts only persisted points; duplicates separate', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    await call(app, 'POST', '/api/v3/riding', {
      token,
      body: { date: DATE, dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' },
    });
    const now = Date.now();
    const points = [
      { lat: 36.13969, lng: 139.38992, acc: 20, ts: now - 2000 },
      { lat: 36.14, lng: 139.39, acc: 20, ts: now - 1000 },
    ];
    const first = await call(app, 'POST', '/api/v3/locations:batch', { token, body: { points } });
    expect(first.json.stored).toBe(2);
    expect(first.json.duplicates).toBe(0);
    expect(first.json.ack.lastTs).toBe(now - 1000);
    const again = await call(app, 'POST', '/api/v3/locations:batch', { token, body: { points } });
    expect(again.json.stored).toBe(0);
    expect(again.json.duplicates).toBe(2);
    expect(again.json.ack.lastTs).toBeNull();
  });

  test('location validation: range, future, batch size', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    expect(
      (
        await call(app, 'POST', '/api/v3/locations:batch', {
          token,
          body: { points: [{ lat: 999, lng: 0, ts: 1 }] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(app, 'POST', '/api/v3/locations:batch', {
          token,
          body: { points: [{ lat: 36, lng: 139, ts: Date.now() + 3600_000 }] },
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(app, 'POST', '/api/v3/locations:batch', { token, body: { points: [] } })).status,
    ).toBe(400);
  });

  test('idempotency: same key+body replays, same key+different body processes', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    const body = { date: DATE, dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' };
    const headers = { 'Idempotency-Key': 'ride-1' };
    const first = await call(app, 'POST', '/api/v3/riding', { token, body, headers });
    const replay = await call(app, 'POST', '/api/v3/riding', { token, body, headers });
    expect(replay.text).toBe(first.text);
    const different = await call(app, 'POST', '/api/v3/riding', {
      token,
      body: { ...body, dep: '18:11', arr: '19:33' },
      headers,
    });
    expect(different.json.riding.dep).toBe('18:11');
  });

  test('gps-only riding state and estimate', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    const res = await call(app, 'POST', '/api/v3/riding/gps', {
      token,
      body: { lat: 36.13969, lng: 139.38992, acc: 20, ts: Date.now() },
    });
    expect(res.status).toBe(200);
    expect(res.json.riding.gpsOnly).toBe(true);
    expect(res.json.estimate.gpsOnly).toBe(true);
    expect(res.json.estimate.stale).toBe(false);
    expect(res.json.estimate.position.atStation).toBe('熊谷');
  });

  test('locations-full export requires auth, JSON and CSV', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    await call(app, 'POST', '/api/v3/locations:batch', {
      token,
      body: { points: [{ lat: 36.13969, lng: 139.38992, acc: 20, ts: Date.now() - 1000 }] },
    });
    expect((await call(app, 'GET', '/api/v3/locations-full')).status).toBe(401);
    const jsonRes = await call(app, 'GET', '/api/v3/locations-full', { token });
    expect(jsonRes.json.total).toBe(1);
    const csv = await call(app, 'GET', '/api/v3/locations-full?format=csv', { token });
    expect(csv.text.startsWith('ts,lat,lng,acc,riding_key')).toBe(true);
  });

  test('timetable defaults to labeled synthetic sample', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    const res = await call(app, 'GET', '/api/v3/timetable', { token });
    expect(res.json.source).toBe('sample');
    expect(res.json.sample).toBe(true);
    expect(res.json.label).toContain('サンプル');
    expect(res.json.trains.length).toBeGreaterThan(0);
    expect(res.json.trains[0].stops.length).toBeGreaterThan(2);
    expect(res.json.trains[0].type).toBeTruthy();
  });
});

describe('share links', () => {
  test('issuance is opt-in; payload has no raw coordinates or history', async () => {
    const off = testApp({ sharingEnabled: false });
    const { token: offToken } = await registerDevice(off);
    expect(
      (await call(off, 'POST', '/api/v3/share-link', { token: offToken, body: {} })).status,
    ).toBe(403);

    const app = testApp({ sharingEnabled: true });
    const { token } = await registerDevice(app);
    await call(app, 'POST', '/api/v3/riding', {
      token,
      body: { date: DATE, dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' },
    });
    await call(app, 'POST', '/api/v3/locations:batch', {
      token,
      body: { points: [{ lat: 36.13969, lng: 139.38992, acc: 20, ts: Date.now() }] },
    });
    await call(app, 'POST', '/api/v3/riding/announcements', {
      token,
      body: { kind: 'delay', delayMinutes: 5, recordedAt: Date.now() },
    });
    const issued = await call(app, 'POST', '/api/v3/share-link', {
      token,
      body: { days: 7, label: 'family' },
    });
    expect(issued.status).toBe(201);
    const shareToken = issued.json.token as string;
    const payload = await call(app, 'GET', `/api/v3/share/${shareToken}`);
    expect(payload.status).toBe(200);
    const text = JSON.stringify(payload.json);
    expect(text).not.toContain('"lat"');
    expect(text).not.toContain('"lng"');
    expect(text).not.toContain('announcements');
    expect(text).not.toContain('36.13969');
    expect(payload.json.estimate.position.km).toBeGreaterThan(0);

    const list = await call(app, 'GET', '/api/v3/share-links', { token });
    expect(list.json.links.length).toBe(1);
    const revoke = await call(app, 'DELETE', `/api/v3/share-links/${issued.json.id}`, { token });
    expect(revoke.status).toBe(200);
    expect((await call(app, 'GET', `/api/v3/share/${shareToken}`)).status).toBe(404);
  });

  test('expired share link is rejected', async () => {
    const app = testApp({ sharingEnabled: true });
    const { token } = await registerDevice(app);
    const issued = await call(app, 'POST', '/api/v3/share-link', { token, body: { days: 1 } });
    app.db.query('UPDATE share_tokens SET expires_at = ?').run(Date.now() - 1000);
    expect((await call(app, 'GET', `/api/v3/share/${issued.json.token}`)).status).toBe(404);
  });
});

describe('retention', () => {
  test('dry-run reports, execute deletes expired data', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    const old = Date.now() - 100 * 24 * 3600 * 1000;
    app.db
      .query(
        'INSERT INTO locations_full (riding_key, device_id, lat, lng, acc, ts) VALUES (NULL, NULL, 36, 139, 10, ?)',
      )
      .run(old);
    app.db
      .query("INSERT INTO events (type, payload_json, created_at) VALUES ('x', '{}', ?)")
      .run(old);
    const dry = await call(app, 'POST', '/api/v3/admin/retention', { token, body: {} });
    expect(dry.json.report.dryRun).toBe(true);
    expect(dry.json.report.deleted.locationsFull).toBe(1);
    expect(dry.json.report.deleted.events).toBe(1);
    // --------------------------
    // Still there after dry-run.
    // --------------------------
    expect(
      (app.db.query('SELECT COUNT(*) AS n FROM locations_full').get() as { n: number }).n,
    ).toBe(1);
    const exec = await call(app, 'POST', '/api/v3/admin/retention', {
      token,
      body: { dryRun: false },
    });
    expect(exec.json.report.deleted.locationsFull).toBe(1);
    expect(
      (app.db.query('SELECT COUNT(*) AS n FROM locations_full').get() as { n: number }).n,
    ).toBe(0);
  });
});

describe('sync and SSE', () => {
  test('SSE replays events after Last-Event-ID and heartbeats', async () => {
    const app = testApp({}, { sseHeartbeatMs: 50 });
    const { token } = await registerDevice(app);
    await call(app, 'POST', '/api/v3/riding', {
      token,
      body: { date: DATE, dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' },
    });
    const res = await app.fetch(
      new Request('http://127.0.0.1/api/v3/events?since=0', {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !(text.includes('event: riding') && text.includes(': hb'))) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    expect(text).toContain('event: riding');
    expect(text).toContain(': hb');
  });

  test('estimate computedAt is fresh on every sync (90s contract)', async () => {
    const app = testApp();
    const { token } = await registerDevice(app);
    await call(app, 'POST', '/api/v3/riding', {
      token,
      body: { date: DATE, dir: 'inbound', dep: '17:11', arr: '18:33', type: '普通' },
    });
    const sync = await call(app, 'GET', '/api/v3/sync', { token });
    expect(Math.abs(sync.json.serverTime - sync.json.estimate.computedAt)).toBeLessThan(5000);
    void jst;
  });
});
