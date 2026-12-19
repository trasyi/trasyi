import { describe, expect, test } from 'bun:test';
import { lineData, sampleTimetable } from '@trasyi/contracts';
import {
  Estimator,
  type EstimateTrainInput,
  type LineDelayMaterial,
} from '../src/domain/estimate.ts';
import { jst } from './helpers.ts';

const est = new Estimator();
const DATE = '2026-11-25';
// ------------------------------------------------------------
// Sample timetable trains (synthetic, bundled) + pattern fallback.
// ------------------------------------------------------------
const TRAIN_IN: EstimateTrainInput = {
  dir: 'inbound',
  dep: '17:07',
  type: '普通',
  arr: '18:46',
  date: DATE,
};
const TRAIN_OUT: EstimateTrainInput = {
  dir: 'outbound',
  dep: '7:07',
  type: '普通',
  arr: '8:46',
  date: DATE,
};
const FALLBACK: EstimateTrainInput = {
  dir: 'inbound',
  dep: '10:00',
  type: '普通',
  arr: '11:20',
  date: DATE,
};
const AKAGI: EstimateTrainInput = {
  dir: 'outbound',
  dep: '7:40',
  type: '特急あかぎ6号',
  arr: '8:39',
  date: DATE,
};

const LINE_NORMAL: LineDelayMaterial = {
  ok: true,
  status: 'normal',
  statusText: '平常運転',
  detail: '',
  delayMinutes: null,
};
const LINE_DELAY_KUMAGAYA: LineDelayMaterial = {
  ok: true,
  status: 'delay',
  statusText: '遅延',
  delayMinutes: 10,
  detail: '熊谷駅での異音の確認の影響で、上下線に遅れが出ています。',
};
const LINE_DELAY_UNKNOWN: LineDelayMaterial = {
  ok: true,
  status: 'delay',
  statusText: '遅延',
  delayMinutes: 10,
  detail: '高崎線は、信号確認の影響で、上下線に遅れが出ています。',
};
const LINE_DELAY_TAKASAKI: LineDelayMaterial = {
  ok: true,
  status: 'delay',
  statusText: '遅延',
  delayMinutes: 15,
  detail: '高崎駅付近の点検の影響で、遅れが出ています。',
};

describe('static data', () => {
  test('19 stations, sample timetable labeled, km ascending to routeKm', () => {
    expect(lineData.stations.length).toBe(19);
    expect(sampleTimetable.sample).toBe(true);
    expect(sampleTimetable.trains.length).toBeGreaterThan(0);
    expect(lineData.stations[lineData.stations.length - 1]!.km).toBe(lineData.line.routeKm);
  });
});

describe('routes', () => {
  test('timetable route for a listed sample train', () => {
    const route = est.realTimetableRoute(TRAIN_OUT);
    expect(route).not.toBeNull();
    expect(route![0]!.name).toBe('高崎');
    expect(route![route!.length - 1]!.name).toBe('大宮');
  });

  test('pattern fallback when no timetable entry', () => {
    expect(est.realTimetableRoute(FALLBACK)).toBeNull();
    const route = est.patternRoute(FALLBACK);
    expect(route.length).toBe(19);
    expect(route[0]!.eta).toBe(600);
    expect(route[route.length - 1]!.eta).toBe(680);
  });

  test('limited-express pattern has 10 stops', () => {
    expect(est.patternRoute(AKAGI).length).toBe(10);
  });

  test('trainKmAt clamps outside the run and interpolates inside', () => {
    expect(est.trainKmAt(TRAIN_OUT, 0)).toBe(74.7);
    expect(est.trainKmAt(TRAIN_OUT, 1439)).toBe(0);
    const mid = est.trainKmAt(TRAIN_OUT, 7 * 60 + 53);
    expect(mid).toBeGreaterThan(20);
    expect(mid).toBeLessThan(55);
  });
});

describe('line delay fallback', () => {
  test('no line info / normal line -> 0', () => {
    expect(est.lineDelayFallback(TRAIN_IN, 1060, null).minutes).toBe(0);
    expect(est.lineDelayFallback(TRAIN_IN, 1060, LINE_NORMAL).minutes).toBe(0);
  });

  test('incident station nearby -> factor 0.9, 5-min rounding', () => {
    // -----------------------------------------------------
    // 17:40 inbound: scheduled position is around Kumagaya.
    // -----------------------------------------------------
    const r = est.lineDelayFallback(TRAIN_IN, 17 * 60 + 50, LINE_DELAY_KUMAGAYA);
    expect(r.maxDelay).toBe(10);
    // ----------------------
    // round(10*0.9/5)*5 = 10
    // ----------------------
    expect(r.minutes).toBe(10);
    expect(r.reason).toContain('路線全体の最大10分からの推測');
  });

  test('unknown incident -> factor 0.6', () => {
    const r = est.lineDelayFallback(TRAIN_IN, 1060, LINE_DELAY_UNKNOWN);
    // ---------------------
    // round(10*0.6/5)*5 = 5
    // ---------------------
    expect(r.minutes).toBe(5);
  });

  test('incident already passed -> factor 0.3', () => {
    // ------------------------------------------------------------
    // Outbound 07:40 is well past Takasaki (departed 07:12 from Takasaki).
    // ------------------------------------------------------------
    const r = est.lineDelayFallback(TRAIN_OUT, 460, LINE_DELAY_TAKASAKI);
    // ---------------------
    // round(15*0.3/5)*5 = 5
    // ---------------------
    expect(r.minutes).toBe(5);
  });
});

describe('announcement anchors', () => {
  const now = jst(DATE, 17, 40);
  test('no materials -> schedule', () => {
    const d = est.estimateDelay(TRAIN_IN, [], null, null, now);
    expect(d.minutes).toBe(0);
    expect(d.source).toBe('schedule');
  });

  test('delay announcement', () => {
    const d = est.estimateDelay(
      TRAIN_IN,
      [{ kind: 'delay', station: null, delayMinutes: 7, recordedAt: jst(DATE, 17, 35) }],
      null,
      null,
      now,
    );
    expect(d.minutes).toBe(7);
    expect(d.source).toBe('announcement');
  });

  test('delay clamped to 180', () => {
    const d = est.estimateDelay(
      TRAIN_IN,
      [{ kind: 'delay', station: null, delayMinutes: 999, recordedAt: jst(DATE, 17, 35) }],
      null,
      null,
      now,
    );
    expect(d.minutes).toBe(180);
  });

  test('departed anchor derives delay from schedule', () => {
    const d = est.estimateDelay(
      TRAIN_IN,
      [{ kind: 'departed', station: '熊谷', delayMinutes: null, recordedAt: jst(DATE, 17, 38) }],
      null,
      null,
      now,
    );
    expect(d.source).toBe('announcement');
    expect(d.minutes).toBeGreaterThanOrEqual(0);
  });

  test('history scan skips next, uses older arrived anchor', () => {
    const anns = [
      {
        kind: 'arrived' as const,
        station: '籠原',
        delayMinutes: null,
        recordedAt: jst(DATE, 17, 30),
      },
      { kind: 'next' as const, station: '深谷', delayMinutes: null, recordedAt: jst(DATE, 17, 39) },
    ];
    const d = est.estimateDelay(TRAIN_IN, anns, null, null, now);
    expect(d.source).toBe('announcement');
  });

  test('31-minute-old announcement is stale', () => {
    const d = est.estimateDelay(
      TRAIN_IN,
      [{ kind: 'delay', station: null, delayMinutes: 20, recordedAt: jst(DATE, 17, 9) }],
      null,
      null,
      now,
    );
    expect(d.minutes).toBe(0);
    expect(d.source).toBe('schedule');
  });

  test('stopped flag only', () => {
    const d = est.estimateDelay(
      TRAIN_IN,
      [{ kind: 'stopped', station: null, delayMinutes: null, recordedAt: jst(DATE, 17, 39) }],
      null,
      null,
      now,
    );
    expect(d.stopped).toBe(true);
    expect(d.minutes).toBe(0);
  });
});

describe('GPS reverse estimation', () => {
  const KUMAGAYA = { lat: 36.13969, lng: 139.38992, acc: 20 };
  const now = jst(DATE, 17, 55);

  test('fresh GPS near the line produces a gps estimate', () => {
    const d = est.estimateDelay(TRAIN_IN, [], { ...KUMAGAYA, ts: now }, null, now);
    expect(d.source).toBe('gps');
    expect(d.minutes).toBeGreaterThanOrEqual(0);
  });

  test('anchor + GPS blend when close', () => {
    const gpsOnly = est.estimateDelay(TRAIN_IN, [], { ...KUMAGAYA, ts: now }, null, now);
    const ann = [
      {
        kind: 'delay' as const,
        station: null,
        delayMinutes: gpsOnly.minutes,
        recordedAt: jst(DATE, 17, 50),
      },
    ];
    const d = est.estimateDelay(TRAIN_IN, ann, { ...KUMAGAYA, ts: now }, null, now);
    expect(d.source).toBe('blended');
  });

  test('anchor wins outright when GPS disagrees by >5', () => {
    const ann = [
      { kind: 'delay' as const, station: null, delayMinutes: 60, recordedAt: jst(DATE, 17, 50) },
    ];
    const d = est.estimateDelay(TRAIN_IN, ann, { ...KUMAGAYA, ts: now }, null, now);
    expect(d.source).toBe('announcement');
    expect(d.minutes).toBe(60);
  });

  test('GPS far from the line is ignored', () => {
    const d = est.estimateDelay(
      TRAIN_IN,
      [],
      { lat: 35.7, lng: 139.7, acc: 20, ts: now },
      null,
      now,
    );
    expect(d.source).toBe('schedule');
  });

  test('5-minute-old GPS is stale; poor accuracy is rejected', () => {
    expect(
      est.estimateDelay(TRAIN_IN, [], { ...KUMAGAYA, ts: jst(DATE, 17, 50) }, null, now).source,
    ).toBe('schedule');
    expect(
      est.estimateDelay(TRAIN_IN, [], { ...KUMAGAYA, acc: 5000, ts: now }, null, now).source,
    ).toBe('schedule');
  });

  test('gpsPosition at a station, both directions', () => {
    for (const dir of ['inbound', 'outbound'] as const) {
      const pos = est.gpsPosition(KUMAGAYA.lat, KUMAGAYA.lng, dir);
      expect(pos.atStation).toBe('熊谷');
      expect(pos.km).toBeCloseTo(34.4, 0);
    }
  });
});

describe('whole-train estimate', () => {
  test('enroute on time', () => {
    const e = est.buildTrainEstimate(TRAIN_IN, [], null, null, jst(DATE, 17, 40));
    expect(e.phase).toBe('enroute');
    expect(e.delayMinutes).toBe(0);
    expect(e.estimatedArrival).toBe('18:46');
    expect(e.stops.length).toBeGreaterThan(2);
    expect(e.computedAt).toBe(jst(DATE, 17, 40));
  });

  test('before departure and after arrival', () => {
    const before = est.buildTrainEstimate(TRAIN_IN, [], null, null, jst(DATE, 17, 5));
    expect(before.phase).toBe('before');
    expect(before.depInMin).toBe(2);
    const after = est.buildTrainEstimate(TRAIN_IN, [], null, null, jst(DATE, 18, 50));
    expect(after.phase).toBe('past');
    expect(after.countdownSec).toBeLessThan(0);
  });

  test('line delay shifts ETA and stops', () => {
    const e = est.buildTrainEstimate(TRAIN_IN, [], null, LINE_DELAY_KUMAGAYA, jst(DATE, 17, 40));
    expect(e.source).toBe('line-fallback');
    expect(e.delayMinutes).toBeGreaterThan(0);
    expect(e.arrivalEtaMin).toBe(18 * 60 + 46 + e.delayMinutes);
  });

  test('GPS-only fresh vs stale', () => {
    const now = jst(DATE, 12, 0);
    const fresh = est.buildGpsOnlyEstimate(
      { lat: 36.13969, lng: 139.38992, acc: 20, ts: now },
      'inbound',
      now,
    );
    expect(fresh.stale).toBe(false);
    expect(fresh.position?.atStation).toBe('熊谷');
    const stale = est.buildGpsOnlyEstimate(
      { lat: 36.13969, lng: 139.38992, acc: 20, ts: now - 10 * 60 * 1000 },
      'inbound',
      now,
    );
    expect(stale.stale).toBe(true);
    expect(stale.position).toBeNull();
  });
});
