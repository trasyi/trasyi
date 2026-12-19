import {
  jstDateString,
  normTime,
  timeToMinutes,
  type Announcement,
  type Direction,
  type Estimate,
  type LocationPoint,
  type RidingState,
} from '@trasyi/contracts';
import { Estimator, type LineDelayMaterial } from '../domain/estimate.ts';
import type { LoadedTimetable } from './timetable.ts';
import { lineData } from '@trasyi/contracts';
import type { Db } from './db.ts';

const GPS_ONLY_TTL_MS = 3 * 60 * 60 * 1000;

interface RidingRow {
  date: string;
  dir: string;
  dep: string;
  arr: string;
  train_type: string;
  gps_only: number;
  started_at: number;
  expires_at: number;
  updated_at: number;
}

export class RidingService {
  private estimator: Estimator;
  private lineProvider: () => LineDelayMaterial | null = () => null;
  private gpsDir: Direction = 'inbound';
  private gpsPrevKm: number | null = null;

  constructor(
    private readonly db: Db,
    timetable?: LoadedTimetable,
  ) {
    this.estimator = new Estimator(
      timetable ? { ...lineData, timetable: timetable.trains } : undefined,
    );
  }

  setLineProvider(fn: () => LineDelayMaterial | null): void {
    this.lineProvider = fn;
  }

  private row(): RidingRow | null {
    const row = this.db.query('SELECT * FROM riding WHERE id = 1').get() as RidingRow | undefined;
    return row ?? null;
  }

  getRiding(now = Date.now()): RidingState | null {
    const row = this.row();
    if (!row || row.expires_at <= now) return null;
    return {
      date: row.date,
      dir: row.dir as Direction,
      dep: row.dep,
      arr: row.arr,
      trainType: row.train_type,
      gpsOnly: row.gps_only === 1,
      startedAt: row.started_at,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
    };
  }

  private ridingKey(state: RidingState): string {
    return state.gpsOnly ? `gps:${state.startedAt}` : `${state.date}:${state.dir}:${state.dep}`;
  }

  setRiding(
    input: { date: string; dir: Direction; dep: string; arr: string; trainType: string },
    now = Date.now(),
  ): RidingState {
    const dep = normTime(input.dep);
    const arr = normTime(input.arr);
    // ------------------------------------------------------------
    // TTL: arrival + 30 min on the riding date (JST), clamped to [10 min, 12 h].
    // ------------------------------------------------------------
    const arrMin = timeToMinutes(arr) ?? 0;
    const dayStartJst = Date.parse(`${input.date}T00:00:00+09:00`);
    const arrivalMs = dayStartJst + arrMin * 60 * 1000;
    const expiresAt = Math.min(
      now + 12 * 3600 * 1000,
      Math.max(now + 10 * 60 * 1000, arrivalMs + 30 * 60 * 1000),
    );
    this.db
      .query(
        `INSERT INTO riding (id, date, dir, dep, arr, train_type, gps_only, started_at, expires_at, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, 0, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET date=excluded.date, dir=excluded.dir, dep=excluded.dep,
           arr=excluded.arr, train_type=excluded.train_type, gps_only=0,
           started_at=excluded.started_at, expires_at=excluded.expires_at, updated_at=excluded.updated_at`,
      )
      .run(input.date, input.dir, dep, arr, input.trainType, now, expiresAt, now);
    return this.getRiding(now)!;
  }

  clearRiding(): void {
    this.db.query('DELETE FROM riding WHERE id = 1').run();
    this.gpsPrevKm = null;
  }

  setGpsOnly(loc: LocationPoint, deviceId: string | null, now = Date.now()): RidingState {
    const existing = this.getRiding(now);
    const startedAt = existing?.gpsOnly ? existing.startedAt : now;
    const expiresAt = now + GPS_ONLY_TTL_MS;
    this.db
      .query(
        `INSERT INTO riding (id, date, dir, dep, arr, train_type, gps_only, started_at, expires_at, updated_at)
         VALUES (1, ?, 'inbound', '', '', '', 1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET date=excluded.date, dir='inbound', dep='', arr='',
           train_type='', gps_only=1, started_at=excluded.started_at,
           expires_at=excluded.expires_at, updated_at=excluded.updated_at`,
      )
      .run(jstDateString(now), startedAt, expiresAt, now);
    this.addLocationBatch([loc], deviceId, now);
    return this.getRiding(now)!;
  }

  addAnnouncement(ann: Announcement, now = Date.now()): void {
    const state = this.getRiding(now);
    if (!state) throw Object.assign(new Error('No active riding state.'), { code: 'validation' });
    this.db
      .query(
        'INSERT INTO announcements (riding_key, kind, station, delay_minutes, recorded_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(this.ridingKey(state), ann.kind, ann.station, ann.delayMinutes, ann.recordedAt, now);
  }

  announcementsFor(state: RidingState): Announcement[] {
    const rows = this.db
      .query(
        'SELECT kind, station, delay_minutes, recorded_at FROM announcements WHERE riding_key = ? ORDER BY recorded_at ASC',
      )
      .all(this.ridingKey(state)) as Array<{
      kind: string;
      station: string | null;
      delay_minutes: number | null;
      recorded_at: number;
    }>;
    return rows.map((r) => ({
      kind: r.kind as Announcement['kind'],
      station: r.station,
      delayMinutes: r.delay_minutes,
      recordedAt: r.recorded_at,
    }));
  }

  // ------------------------------------------------------------
  // Store a GPS batch. Ack counts only points actually persisted;
  // duplicates (same device + ts) are reported separately, never as stored.
  // ------------------------------------------------------------
  addLocationBatch(
    points: LocationPoint[],
    deviceId: string | null,
    now = Date.now(),
  ): { stored: number; duplicates: number; lastTs: number | null } {
    const state = this.getRiding(now);
    const key = state ? this.ridingKey(state) : null;
    let stored = 0;
    let duplicates = 0;
    let lastTs: number | null = null;
    const insertWorking = this.db.query(
      'INSERT OR IGNORE INTO locations (riding_key, device_id, lat, lng, acc, ts) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertFull = this.db.query(
      'INSERT OR IGNORE INTO locations_full (riding_key, device_id, lat, lng, acc, ts) VALUES (?, ?, ?, ?, ?, ?)',
    );
    this.db.transaction(() => {
      for (const p of points) {
        const res = insertWorking.run(key, deviceId, p.lat, p.lng, p.acc ?? null, p.ts);
        insertFull.run(key, deviceId, p.lat, p.lng, p.acc ?? null, p.ts);
        if (res.changes > 0) {
          stored++;
          if (lastTs === null || p.ts > lastTs) lastTs = p.ts;
        } else {
          duplicates++;
        }
      }
      // ------------------------------------------------------------
      // GPS-only riding stays alive while points keep arriving (even if
      // every point was a duplicate).
      // ------------------------------------------------------------
      if (state?.gpsOnly) {
        this.db
          .query('UPDATE riding SET expires_at = ?, updated_at = ? WHERE id = 1')
          .run(now + GPS_ONLY_TTL_MS, now);
      }
    })();
    if (state?.gpsOnly && points.length > 0) this.updateGpsDirection(points[points.length - 1]!);
    return { stored, duplicates, lastTs };
  }

  private updateGpsDirection(loc: LocationPoint): void {
    const km = this.estimator.gpsProjection(loc.lat, loc.lng).km;
    if (this.gpsPrevKm !== null && Math.abs(km - this.gpsPrevKm) > 0.05) {
      this.gpsDir = km > this.gpsPrevKm ? 'inbound' : 'outbound';
    }
    this.gpsPrevKm = km;
  }

  private latestLocation(state: RidingState): LocationPoint | null {
    const row = this.db
      .query(
        'SELECT lat, lng, acc, ts FROM locations WHERE riding_key = ? ORDER BY ts DESC LIMIT 1',
      )
      .get(this.ridingKey(state)) as
      { lat: number; lng: number; acc: number | null; ts: number } | undefined;
    return row ? { lat: row.lat, lng: row.lng, acc: row.acc, ts: row.ts } : null;
  }

  // ------------------------------------------------------------
  // Estimate is always recomputed for `now` (freshness contract: 90 s).
  // ------------------------------------------------------------
  estimate(now = Date.now()): Estimate | null {
    const state = this.getRiding(now);
    if (!state) return null;
    const loc = this.latestLocation(state);
    if (state.gpsOnly) {
      if (loc) this.updateGpsDirection(loc);
      return this.estimator.buildGpsOnlyEstimate(loc, this.gpsDir, now);
    }
    return this.estimator.buildTrainEstimate(
      { dir: state.dir, dep: state.dep, arr: state.arr, type: state.trainType, date: state.date },
      this.announcementsFor(state),
      loc,
      this.lineProvider(),
      now,
    );
  }

  listLocationsFull(opts: {
    since?: number | undefined;
    until?: number | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): {
    total: number;
    points: Array<{
      ts: number;
      lat: number;
      lng: number;
      acc: number | null;
      ridingKey: string | null;
    }>;
  } {
    const limit = Math.min(10000, Math.max(1, Math.floor(opts.limit ?? 1000)));
    const offset = Math.max(0, Math.floor(opts.offset ?? 0));
    const where: string[] = [];
    const params: number[] = [];
    if (opts.since !== undefined && Number.isFinite(opts.since)) {
      where.push('ts >= ?');
      params.push(opts.since);
    }
    if (opts.until !== undefined && Number.isFinite(opts.until)) {
      where.push('ts <= ?');
      params.push(opts.until);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (
      this.db.query(`SELECT COUNT(*) AS n FROM locations_full ${clause}`).get(...params) as {
        n: number;
      }
    ).n;
    const rows = this.db
      .query(
        `SELECT ts, lat, lng, acc, riding_key FROM locations_full ${clause} ORDER BY ts ASC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<{
      ts: number;
      lat: number;
      lng: number;
      acc: number | null;
      riding_key: string | null;
    }>;
    return {
      total,
      points: rows.map((r) => ({
        ts: r.ts,
        lat: r.lat,
        lng: r.lng,
        acc: r.acc,
        ridingKey: r.riding_key,
      })),
    };
  }
}
