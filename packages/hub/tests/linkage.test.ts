import { describe, expect, test } from 'bun:test';
import { mergeEvents, normalizeOdptResponse, parseSseBuffer } from '../src/domain/linkage.ts';
import { AtlasClient, OdptPoller } from '../src/infra/linkage.ts';
import { call, registerDevice, testApp } from './helpers.ts';

describe('linkage domain', () => {
  test('parseSseBuffer frames and rest', () => {
    const { frames, rest } = parseSseBuffer(
      'event: ready\ndata: {}\n\nevent: quake\ndata: {"id":"1"}\n\nevent: partial',
    );
    expect(frames.length).toBe(2);
    expect(frames[1]!.event).toBe('quake');
    expect(rest).toContain('partial');
  });

  test('mergeEvents keeps linked kinds, dedupes, caps', () => {
    const now = Date.now();
    const merged = mergeEvents(
      [{ kind: 'quake', id: 'a', updatedAt: new Date(now).toISOString() }],
      [
        { kind: 'quake', id: 'a', updatedAt: new Date(now).toISOString() },
        { kind: 'unrelated', id: 'b', updatedAt: new Date(now).toISOString() },
        { kind: 'warning', id: 'c', updatedAt: new Date(now).toISOString() },
      ],
      now,
    );
    expect(merged.map((e) => e.id).sort()).toEqual(['a', 'c']);
  });

  test('ODPT normalization incl. malformed entries', () => {
    const entries = normalizeOdptResponse([
      {
        '@type': 'odpt:TrainInformation',
        'odpt:operator': 'odpt.Operator:TokyoMetro',
        'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
        'odpt:trainInformationStatus': '遅延',
        'odpt:trainInformationText': { ja: '遅れが出ています', en: 'Delayed' },
      },
      { '@type': 'something-else' },
      null,
      'junk',
    ]);
    expect(entries.length).toBe(1);
    expect(entries[0]!.railwayName).toBe('銀座線');
    expect(entries[0]!.status).toBe('delay');
    expect(normalizeOdptResponse({ not: 'array' })).toEqual([]);
  });
});

describe('atlas client against a local mock', () => {
  test('REST recovery + SSE stream, digest only counts', async () => {
    const now = Date.now();
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/v1/events') {
          return Response.json({
            events: [
              {
                kind: 'quake',
                id: 'e1',
                updatedAt: new Date(now).toISOString(),
                title: 'mock quake',
              },
              { kind: 'unrelated', id: 'e2', updatedAt: new Date(now).toISOString() },
            ],
          });
        }
        if (url.pathname === '/v1/stream') {
          const body =
            `event: ready\ndata: {}\n\n` +
            `event: warning\ndata: ${JSON.stringify({ kind: 'warning', id: 'e3', updatedAt: new Date(now + 1000).toISOString() })}\n\n`;
          return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
        }
        return new Response('not found', { status: 404 });
      },
    });
    try {
      const client = new AtlasClient({
        baseUrl: `http://127.0.0.1:${server.port}`,
        token: ['mock', 'token'].join('-'),
        enabled: true,
      });
      expect(await client.recoverOnce()).toBe(2);
      await client.streamOnce();
      const events = client.getEvents();
      expect(events.map((e) => e.id).sort()).toEqual(['e1', 'e3']);
      const digest = client.digest();
      expect(digest.total).toBe(2);
      expect(digest.counts).toEqual({ warning: 1, quake: 1 });
    } finally {
      server.stop(true);
    }
  });

  test('disabled client never fetches', async () => {
    let calls = 0;
    const client = new AtlasClient({
      baseUrl: 'http://127.0.0.1:1',
      token: undefined,
      enabled: false,
      fetchFn: (async () => {
        calls++;
        throw new Error('must not be called');
      }) as unknown as typeof fetch,
    });
    expect(await client.recoverOnce()).toBe(0);
    await client.streamOnce();
    expect(calls).toBe(0);
  });

  test('odpt poller disabled without token; enabled polls both operators', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return Response.json([
        {
          '@type': 'odpt:TrainInformation',
          'odpt:operator': 'odpt.Operator:Toei',
          'odpt:railway': 'odpt.Railway:Toei.Asakusa',
          'odpt:trainInformationStatus': '平常運転',
          'odpt:trainInformationText': { ja: '平常通り' },
        },
      ]);
    }) as unknown as typeof fetch;
    const disabled = new OdptPoller({ enabled: false, token: undefined, fetchFn });
    expect(await disabled.pollOnce()).toBeNull();
    expect(calls).toBe(0);
    const enabled = new OdptPoller({ enabled: true, token: ['mock', 'odpt'].join('-'), fetchFn });
    const snap = await enabled.pollOnce();
    expect(calls).toBe(2);
    expect(snap?.lines.length).toBe(2);
    expect(snap?.lines[0]!.railwayName).toBe('浅草線');
  });

  test('linkage detail endpoints require auth and report disabled honestly', async () => {
    const app = testApp();
    expect((await call(app, 'GET', '/api/v3/linkage/atlas-events')).status).toBe(401);
    const { token } = await registerDevice(app);
    const atlas = await call(app, 'GET', '/api/v3/linkage/atlas-events', { token });
    expect(atlas.json.enabled).toBe(false);
    expect(atlas.json.events).toEqual([]);
    const odpt = await call(app, 'GET', '/api/v3/linkage/odpt', { token });
    expect(odpt.json.enabled).toBe(false);
    // ------------------------------------------------------------
    // Attribution/no-warranty rides even when disabled (settings/about).
    // ------------------------------------------------------------
    expect(odpt.json.attribution.provider).toContain('公共交通オープンデータセンター');
    expect(odpt.json.attribution.notice).toContain('保証されません');
    expect(odpt.json.attribution.caveat).toContain('チャレンジ');
    expect(odpt.json.snapshot).toBeNull();
  });
});
