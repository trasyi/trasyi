// ------------------------------------------------------------
// Arrival estimation (pure domain logic; the hub is the single source of
// truth for estimates). Rules ported from the previous implementation:
// announcement anchors (30 min freshness, 0..180 clamp), GPS reverse
// estimation (projection, 3 min / 1000 m / 1 km / 3 km gates), anchor+GPS
// blending, and the line-wide max-delay fallback (factors 0.3/0.5/0.6/0.9,
// 5-minute rounding). All wall-clock math is fixed to Asia/Tokyo.
//
// Deliberate deviations from the old code (recorded in docs/PARITY.md):
// - estimate `source` is returned structurally instead of being derived by
// substring-matching the human-readable reason.
// - future-dated announcements/locations beyond a small clock-skew
// allowance are treated as stale instead of fresh.
// - GPS position is only preferred when the point projects within 1 km of
// the line (the old code preferred any fresh point, however far away).
// ------------------------------------------------------------
import {
  lineData,
  sampleTimetable,
  patternKeyForType,
  timeToMinutes,
  normTime,
  minutesToTime,
  nowMinutesJst,
  jstClockString,
  type Announcement,
  type DelayEstimate,
  type Direction,
  type Estimate,
  type EstimatePosition,
  type EstimateSource,
  type GpsOnlyEstimate,
  type LineData,
  type TimetableTrain,
  type LocationPoint,
  type TrainEstimate,
} from '@trasyi/contracts';

export interface EstimateTrainInput {
  dir: Direction;
  dep: string;
  arr: string;
  type: string;
  date?: string;
}

export interface LineDelayMaterial {
  ok: boolean;
  status: string;
  statusText: string;
  detail: string;
  delayMinutes: number | null;
}

export interface RouteStop {
  name: string;
  km: number;
  // ------------------------------------
  // scheduled minutes since midnight JST
  // ------------------------------------
  eta: number;
}

const ANCHOR_FRESH_MS = 30 * 60 * 1000;
const GPS_FRESH_MS = 180 * 1000;
const GPS_MAX_ACC_M = 1000;
const GPS_MAX_DIST_KM = 1.0;
const GPS_MAX_FIT_KM = 3.0;
const CLOCK_SKEW_MS = 60 * 1000;

export type EstimatorData = LineData & { timetable: TimetableTrain[] };

export class Estimator {
  constructor(
    private readonly data: EstimatorData = { ...lineData, timetable: sampleTimetable.trains },
  ) {}

  private stationKm(name: string): number | null {
    return this.data.stations.find((s) => s.name === name)?.km ?? null;
  }

  private patternStops(train: EstimateTrainInput): string[] {
    const names = this.data.stopPatterns[patternKeyForType(train.type)];
    return train.dir === 'inbound' ? [...names] : [...names].reverse();
  }

  // ------------------------------------------------------------
  // Route from the loaded timetable, rebuilt over the stop pattern.
  // ------------------------------------------------------------
  realTimetableRoute(train: EstimateTrainInput): RouteStop[] | null {
    const dep = normTime(train.dep);
    const arr = normTime(train.arr);
    const found = this.data.timetable.find(
      (t) => t.dir === train.dir && t.dep === dep && t.arr === arr,
    );
    if (!found || found.stops.length < 2) return null;
    const minutes = new Map(found.stops.map((s) => [s.name, s.minutes]));
    const names = this.patternStops(train);
    const route: Array<{ name: string; km: number; eta: number | null }> = [];
    for (const name of names) {
      const km = this.stationKm(name);
      if (km === null) return null;
      route.push({ name, km, eta: minutes.get(name) ?? null });
    }
    // ------------------------------------------------------------
    // Distance-proportional interpolation for pattern stops the timetable
    // does not list; a missing stop at either end makes the route unusable.
    // ------------------------------------------------------------
    for (let i = 0; i < route.length; i++) {
      if (route[i]!.eta !== null) continue;
      let a = i - 1;
      while (a >= 0 && route[a]!.eta === null) a--;
      let b = i + 1;
      while (b < route.length && route[b]!.eta === null) b++;
      if (a < 0 || b >= route.length) return null;
      const ka = route[a]!.km;
      const kb = route[b]!.km;
      if (kb === ka) return null;
      route[i]!.eta =
        route[a]!.eta! +
        ((route[b]!.eta! - route[a]!.eta!) * Math.abs(route[i]!.km - ka)) / Math.abs(kb - ka);
    }
    return route as RouteStop[];
  }

  // -------------------------------------------------------
  // Pattern fallback route: times proportional to distance.
  // -------------------------------------------------------
  patternRoute(train: EstimateTrainInput): RouteStop[] {
    const depMin = timeToMinutes(train.dep) ?? 0;
    const arrMin = timeToMinutes(train.arr) ?? depMin;
    const total = arrMin - depMin;
    const originKm = train.dir === 'inbound' ? 0 : this.data.line.routeKm;
    return this.patternStops(train).map((name) => {
      const km = this.stationKm(name) ?? originKm;
      return { name, km, eta: depMin + (total * Math.abs(km - originKm)) / this.data.line.routeKm };
    });
  }

  route(train: EstimateTrainInput): { stops: RouteStop[]; source: 'real' | 'pattern' } {
    const real = this.realTimetableRoute(train);
    if (real) return { stops: real, source: 'real' };
    return { stops: this.patternRoute(train), source: 'pattern' };
  }

  trainKmAt(train: EstimateTrainInput, atMin: number): number {
    const { stops } = this.route(train);
    return kmAtRoute(stops, atMin);
  }

  // ------------------------------------------------------------
  // Project a GPS point onto the line polyline (equirectangular approx).
  // ------------------------------------------------------------
  gpsProjection(lat: number, lng: number): { distKm: number; km: number; segIndex: number } {
    const stations = this.data.stations;
    let best = { distKm: Number.POSITIVE_INFINITY, km: 0, segIndex: 0 };
    for (let i = 0; i < stations.length - 1; i++) {
      const a = stations[i]!;
      const b = stations[i + 1]!;
      const kx = 111.32 * Math.cos((a.lat * Math.PI) / 180);
      const ky = 110.94;
      const ax = a.lng * kx;
      const ay = a.lat * ky;
      const bx = b.lng * kx;
      const by = b.lat * ky;
      const px = lng * kx;
      const py = lat * ky;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2));
      const distKm = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (distKm < best.distKm) best = { distKm, km: a.km + t * (b.km - a.km), segIndex: i };
    }
    return best;
  }

  gpsPosition(lat: number, lng: number, dir: Direction): EstimatePosition {
    const proj = this.gpsProjection(lat, lng);
    const stations = this.data.stations;
    const lower = stations[proj.segIndex]!;
    const upper = stations[proj.segIndex + 1]!;
    const from = dir === 'inbound' ? lower : upper;
    const next = dir === 'inbound' ? upper : lower;
    const atStation =
      Math.abs(proj.km - lower.km) <= 0.3
        ? lower.name
        : Math.abs(proj.km - upper.km) <= 0.3
          ? upper.name
          : null;
    const routeKm = this.data.line.routeKm;
    const progress = dir === 'inbound' ? proj.km / routeKm : (routeKm - proj.km) / routeKm;
    return {
      source: 'gps',
      km: round2(proj.km),
      from: from.name,
      to: next.name,
      next: next.name,
      distToNextKm: round2(Math.abs(next.km - proj.km)),
      atStation,
      progressPct: Math.round(Math.min(1, Math.max(0, progress)) * 1000) / 10,
    };
  }

  private freshLoc(loc: LocationPoint | null, nowMs: number): boolean {
    if (!loc) return false;
    if (loc.acc !== null && loc.acc !== undefined && loc.acc !== 0 && loc.acc > GPS_MAX_ACC_M)
      return false;
    const age = nowMs - loc.ts;
    return age <= GPS_FRESH_MS && age >= -CLOCK_SKEW_MS;
  }

  lineDelayFallback(
    train: EstimateTrainInput,
    nowMin: number,
    line: LineDelayMaterial | null,
  ): { minutes: number; maxDelay: number; reason: string } {
    if (
      !line ||
      !line.ok ||
      line.status !== 'delay' ||
      !line.delayMinutes ||
      line.delayMinutes <= 0
    ) {
      return { minutes: 0, maxDelay: 0, reason: '' };
    }
    const maxDelay = line.delayMinutes;
    let factor = 0.6;
    let note = '発生箇所不明のため中間係数で推測';
    const m = line.detail.match(/([^\s、。・]{1,6}駅)(?:で|での|における|付近)/);
    if (m) {
      const incidentName = m[1]!.replace(/駅$/, '');
      const station = this.data.stations.find(
        (s) => s.name.startsWith(incidentName) || incidentName.startsWith(s.name),
      );
      if (station) {
        const currentKm = this.trainKmAt(train, nowMin);
        const passedBy = train.dir === 'inbound' ? currentKm - station.km : station.km - currentKm;
        const distance = Math.abs(currentKm - station.km);
        if (passedBy > 1) {
          factor = 0.3;
          note = `${station.name}付近の事象を通過済みのため影響は小さいと推測`;
        } else if (distance <= 15) {
          factor = 0.9;
          note = `${station.name}付近の事象に近いため影響が大きいと推測`;
        } else {
          factor = 0.5;
          note = `${station.name}付近の事象から離れているため中程度と推測`;
        }
      }
    }
    const minutes = Math.max(0, Math.round((maxDelay * factor) / 5) * 5);
    return {
      minutes,
      maxDelay,
      reason: minutes > 0 ? `路線全体の最大${maxDelay}分からの推測：${note}` : '',
    };
  }

  private announcementAnchor(
    train: EstimateTrainInput,
    announcements: Announcement[],
    nowMs: number,
  ): { minutes: number; ageMs: number; label: string } | null {
    if (announcements.length === 0) return null;
    const { stops } = this.route(train);
    // ------------------------------------------------------------
    // Search order preserved from the old code: latest first, then the
    // history as stored (oldest to newest), deduplicated by timestamp.
    // ------------------------------------------------------------
    const ordered = [announcements[announcements.length - 1]!, ...announcements];
    const seen = new Set<number>();
    for (const ann of ordered) {
      if (seen.has(ann.recordedAt)) continue;
      seen.add(ann.recordedAt);
      const age = nowMs - ann.recordedAt;
      if (age > ANCHOR_FRESH_MS || age < -5 * 60 * 1000) continue;
      const clock = jstClockString(ann.recordedAt);
      if (ann.kind === 'delay' && ann.delayMinutes !== null) {
        return {
          minutes: clamp(ann.delayMinutes, 0, 180),
          ageMs: age,
          label: `車内アナウンス（${clock}記録）で${ann.delayMinutes}分の遅れ`,
        };
      }
      if ((ann.kind === 'departed' || ann.kind === 'arrived') && ann.station) {
        const stop = stops.find((s) => s.name === ann.station);
        if (!stop) continue;
        const minutes = clamp(Math.round(nowMinutesJst(ann.recordedAt) - stop.eta), 0, 180);
        const verb = ann.kind === 'departed' ? '発車' : '到着';
        return {
          minutes,
          ageMs: age,
          label: `車内アナウンス（${clock}記録）${ann.station}${verb}から逆算`,
        };
      }
      // -----------------------------------------------
      // next / stopped / unknown kinds are not anchors.
      // -----------------------------------------------
    }
    return null;
  }

  private gpsDelay(
    train: EstimateTrainInput,
    loc: LocationPoint | null,
    nowMin: number,
    nowMs: number,
    maxDelay: number,
  ): { minutes: number } | null {
    if (!this.freshLoc(loc, nowMs)) return null;
    const depMin = timeToMinutes(train.dep) ?? 0;
    if (nowMin < depMin) return null;
    const proj = this.gpsProjection(loc!.lat, loc!.lng);
    if (proj.distKm > GPS_MAX_DIST_KM) return null;
    const { stops } = this.route(train);
    let bestDelay = 0;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let d = 0; d <= maxDelay + 30; d++) {
      const diff = Math.abs(kmAtRoute(stops, nowMin - d) - proj.km);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestDelay = d;
      }
    }
    if (bestDiff > GPS_MAX_FIT_KM) return null;
    return { minutes: bestDelay };
  }

  estimateDelay(
    train: EstimateTrainInput,
    announcements: Announcement[],
    loc: LocationPoint | null,
    line: LineDelayMaterial | null,
    nowMs: number,
  ): DelayEstimate & { source: EstimateSource } {
    const nowMin = nowMinutesJst(nowMs);
    const latest = announcements[announcements.length - 1];
    const stopped =
      latest !== undefined &&
      latest.kind === 'stopped' &&
      nowMs - latest.recordedAt <= ANCHOR_FRESH_MS &&
      nowMs - latest.recordedAt >= -5 * 60 * 1000;
    const fallback = this.lineDelayFallback(train, nowMin, line);
    const maxDelay = fallback.maxDelay;
    const anchor = this.announcementAnchor(train, announcements, nowMs);
    const gps = this.gpsDelay(train, loc, nowMin, nowMs, Math.max(maxDelay, anchor?.minutes ?? 0));

    if (anchor && gps) {
      const diff = Math.abs(anchor.minutes - gps.minutes);
      if (diff <= 5) {
        const w = anchor.ageMs <= 10 * 60 * 1000 ? 0.6 : 0.5;
        return {
          minutes: Math.round(anchor.minutes * w + gps.minutes * (1 - w)),
          maxDelay,
          stopped,
          reason: `${anchor.label}とGPS実測位置から逆算した${gps.minutes}分の遅れ、両方から推定`,
          source: 'blended',
        };
      }
      return {
        minutes: anchor.minutes,
        maxDelay,
        stopped,
        reason: `${anchor.label}（GPS逆算${gps.minutes}分とは${diff}分差のためアナウンスを優先）`,
        source: 'announcement',
      };
    }
    if (anchor)
      return {
        minutes: anchor.minutes,
        maxDelay,
        stopped,
        reason: anchor.label,
        source: 'announcement',
      };
    if (gps) {
      return {
        minutes: gps.minutes,
        maxDelay,
        stopped,
        reason: `GPS実測位置から逆算して${gps.minutes}分の遅れ`,
        source: 'gps',
      };
    }
    if (fallback.minutes > 0) {
      return {
        minutes: fallback.minutes,
        maxDelay,
        stopped,
        reason: fallback.reason,
        source: 'line-fallback',
      };
    }
    return { minutes: 0, maxDelay, stopped, reason: '', source: 'schedule' };
  }

  buildTrainEstimate(
    train: EstimateTrainInput,
    announcements: Announcement[],
    loc: LocationPoint | null,
    line: LineDelayMaterial | null,
    nowMs: number,
  ): TrainEstimate {
    const nowMin = nowMinutesJst(nowMs);
    const depMin = timeToMinutes(train.dep) ?? 0;
    const arrMin = timeToMinutes(train.arr) ?? depMin;
    const delay = this.estimateDelay(train, announcements, loc, line, nowMs);
    const effMin = nowMin - delay.minutes;
    const phase = effMin < depMin ? 'before' : effMin <= arrMin ? 'enroute' : 'past';
    const { stops: routeStops, source: routeSource } = this.route(train);

    let nextIdx = routeStops.findIndex((s) => s.eta > effMin + 0.01);
    if (nextIdx === -1) nextIdx = routeStops.length - 1;

    let position: EstimatePosition | null = null;
    if (
      loc &&
      this.freshLoc(loc, nowMs) &&
      this.gpsProjection(loc.lat, loc.lng).distKm <= GPS_MAX_DIST_KM
    ) {
      position = this.gpsPosition(loc.lat, loc.lng, train.dir);
    } else if (phase === 'enroute') {
      const next = routeStops[nextIdx]!;
      const prev = nextIdx > 0 ? routeStops[nextIdx - 1]! : null;
      const span = arrMin - depMin;
      const progress = span > 0 ? Math.min(1, Math.max(0, (effMin - depMin) / span)) : 0;
      position = {
        source: 'timetable',
        km: round2(kmAtRoute(routeStops, effMin)),
        from: prev?.name ?? null,
        to: next.name,
        next: next.name,
        nextInMin: Math.max(1, Math.round(next.eta - effMin)),
        atStation: null,
        arrivingSoon: nextIdx === routeStops.length - 1 && next.eta - effMin <= 3,
        progressPct: Math.round(progress * 1000) / 10,
      };
    }

    const stops = routeStops.map((s, i) => {
      const etaMin = Math.round(s.eta) + delay.minutes;
      const dest = i === routeStops.length - 1;
      return {
        name: s.name,
        scheduled: s.eta,
        estimated: etaMin,
        etaMin,
        eta: minutesToTime(etaMin),
        passed: effMin >= depMin && s.eta <= effMin && !dest,
        next: effMin >= depMin && i === nextIdx,
        dest,
      };
    });

    return {
      gpsOnly: false,
      delayMinutes: delay.minutes,
      estimatedArrival: minutesToTime(arrMin + delay.minutes),
      stops,
      nextStation: position?.next ?? stops.find((s) => s.next)?.name ?? null,
      source: delay.source,
      computedAt: nowMs,
      delay: {
        minutes: delay.minutes,
        maxDelay: delay.maxDelay,
        stopped: delay.stopped,
        reason: delay.reason,
      },
      phase,
      position,
      arrivalEtaMin: arrMin + delay.minutes,
      countdownSec: Math.round((arrMin + delay.minutes - nowMin) * 60),
      depInMin: phase === 'before' ? Math.ceil(depMin + delay.minutes - nowMin) : null,
      routeSource,
      train: {
        dir: train.dir,
        dep: train.dep,
        type: train.type,
        arr: train.arr,
        ...(train.date !== undefined ? { date: train.date } : {}),
      },
    };
  }

  buildGpsOnlyEstimate(loc: LocationPoint | null, dir: Direction, nowMs: number): GpsOnlyEstimate {
    if (!this.freshLoc(loc, nowMs)) {
      return {
        gpsOnly: true,
        stale: true,
        dir: null,
        km: null,
        position: null,
        locTs: loc?.ts ?? null,
        computedAt: nowMs,
      };
    }
    const position = this.gpsPosition(loc!.lat, loc!.lng, dir);
    return {
      gpsOnly: true,
      stale: false,
      dir,
      km: position.km,
      position,
      locTs: loc!.ts,
      computedAt: nowMs,
    };
  }
}

function kmAtRoute(stops: RouteStop[], atMin: number): number {
  if (stops.length === 0) return 0;
  if (atMin <= stops[0]!.eta) return stops[0]!.km;
  const last = stops[stops.length - 1]!;
  if (atMin >= last.eta) return last.km;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (atMin >= a.eta && atMin <= b.eta) {
      const span = b.eta - a.eta;
      const t = span <= 0 ? 0 : (atMin - a.eta) / span;
      return a.km + t * (b.km - a.km);
    }
  }
  return last.km;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type { Estimate };
