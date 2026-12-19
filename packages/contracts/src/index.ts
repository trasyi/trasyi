// ------------------------------------------------------------
// @trasyi/contracts — the single source of truth shared by hub, web, and
// (from Stage 2) the Android client: API shapes, validation helpers, and
// the canonical static line dataset. No runtime dependencies, no I/O.
// ------------------------------------------------------------
import lineJson from '../data/line.json' with { type: 'json' };
import sampleTimetableJson from '../data/sample-timetable.json' with { type: 'json' };

// ------------------------------------------------------------
// Static line data (canonical: data/line.json; see scripts/generate-data.ts)
// ------------------------------------------------------------

export interface Station {
  name: string;
  km: number;
  lat: number;
  lng: number;
}

export interface TimetableStop {
  name: string;
  // ------------------------------------------------------------
  // Minutes since midnight JST; intermediate = departure, terminus = arrival.
  // ------------------------------------------------------------
  minutes: number;
}

export type Direction = 'inbound' | 'outbound';
export type PatternKey = 'local' | 'urban' | 'special' | 'limited';

export interface TimetableTrain {
  dir: Direction;
  dep: string;
  arr: string;
  stops: TimetableStop[];
}

export interface StationCoordinateProvenance {
  dataset: string;
  publisher: string;
  referenceDate: string;
  license: string;
  sourceUrl: string;
  downloadUrl: string;
  method: string;
  attribution: string;
}

export interface LineData {
  line: { id: string; name: string; routeKm: number };
  stations: Station[];
  stopPatterns: Record<PatternKey, string[]>;
  meta: {
    stationCoordinates: StationCoordinateProvenance;
    routeKm: string;
    timetable: string;
  };
}

export const lineData = lineJson as LineData;

// ------------------------------------------------------------
// Timetable import format (operator-supplied; never committed with real
// data). The hub loads this from TRASYI_TIMETABLE_PATH, or falls back to
// the bundled synthetic sample below. `sample: true` must be shown in
// every UI surface that displays these times.
// ------------------------------------------------------------
export interface TimetableFile {
  version: 1;
  sample?: boolean;
  label?: string;
  trains: TimetableTrain[];
}

export const sampleTimetable = sampleTimetableJson as TimetableFile;

export interface TimetableValidation {
  ok: boolean;
  trains: TimetableTrain[];
  errors: string[];
}

// -----------------------------------------------------
// Validate an unknown value as a timetable import file.
// -----------------------------------------------------
export function validateTimetableFile(
  raw: unknown,
  stationNames: ReadonlySet<string>,
): TimetableValidation {
  const errors: string[] = [];
  if (!isRecord(raw))
    return { ok: false, trains: [], errors: ['timetable file must be a JSON object'] };
  if (raw.version !== 1) errors.push('version must be 1');
  if (!Array.isArray(raw.trains) || raw.trains.length === 0) {
    return { ok: false, trains: [], errors: [...errors, 'trains must be a non-empty array'] };
  }
  const trains: TimetableTrain[] = [];
  const seen = new Set<string>();
  raw.trains.forEach((entry, i) => {
    const at = `trains[${i}]`;
    if (!isRecord(entry)) {
      errors.push(`${at} must be an object`);
      return;
    }
    const dir = entry.dir;
    const dep = entry.dep;
    const arr = entry.arr;
    if (!isDirection(dir)) errors.push(`${at}.dir must be inbound|outbound`);
    if (!isValidTimeString(dep)) errors.push(`${at}.dep must be H:MM`);
    if (!isValidTimeString(arr)) errors.push(`${at}.arr must be H:MM`);
    if (!Array.isArray(entry.stops) || entry.stops.length < 2) {
      errors.push(`${at}.stops must have at least 2 stops`);
      return;
    }
    const stops: TimetableStop[] = [];
    let prev = -Infinity;
    entry.stops.forEach((stop, j) => {
      if (
        !isRecord(stop) ||
        typeof stop.name !== 'string' ||
        typeof stop.minutes !== 'number' ||
        !Number.isFinite(stop.minutes)
      ) {
        errors.push(`${at}.stops[${j}] must be {name, minutes}`);
        return;
      }
      if (!stationNames.has(stop.name))
        errors.push(`${at}.stops[${j}] unknown station ${stop.name}`);
      if (stop.minutes <= prev) errors.push(`${at}.stops minutes must ascend`);
      prev = stop.minutes;
      stops.push({ name: stop.name, minutes: stop.minutes });
    });
    if (isDirection(dir) && isValidTimeString(dep) && isValidTimeString(arr) && stops.length >= 2) {
      const key = `${dir}|${normTime(dep)}|${normTime(arr)}`;
      if (seen.has(key)) errors.push(`duplicate train ${key}`);
      seen.add(key);
      trains.push({ dir, dep: normTime(dep), arr: normTime(arr), stops });
    }
  });
  return { ok: errors.length === 0, trains, errors };
}

// ------------------------------------------------------------
// Convert a legacy timetable container into the import format. Accepts
// the previous line-data shape ({timetable: [...]}), an import file
// ({version: 1, trains: [...]}), {trains: [...]}, or a bare train array.
// Conversion only: the caller owns the data and its rights.
// ------------------------------------------------------------
export function convertLegacyTimetable(raw: unknown): TimetableFile {
  const trains = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.trains)
      ? raw.trains
      : isRecord(raw) && Array.isArray(raw.timetable)
        ? raw.timetable
        : null;
  if (!trains)
    throw new Error(
      'unrecognized timetable container: expected {timetable:[...]}, {trains:[...]}, or an array',
    );
  return { version: 1, trains: trains as TimetableTrain[] };
}

// ------------------------------------------------------------
// Direction semantics: inbound = first station (km 0) -> last; outbound = reverse.
// ------------------------------------------------------------
export function patternKeyForType(type: string): PatternKey {
  if (type.includes('特急')) return 'limited';
  if (type.includes('特別快速')) return 'special';
  if (type.includes('アーバン')) return 'urban';
  return 'local';
}

export const PATTERN_LABELS: Record<PatternKey, string> = {
  local: '普通',
  urban: '快速アーバン',
  special: '特別快速',
  limited: '特急',
};

// --------------------------
// API shapes (v3-compatible)
// --------------------------

export interface ApiError {
  ok: false;
  error: { code: string; message: string; retryable: boolean };
}

export interface Discovery {
  system: string;
  expansion: string;
  project: string;
  api: string[];
  features: string[];
  estimateVersion: number;
  serverTime: number;
}

export interface DeviceInfo {
  id: string;
  name: string;
  kind: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface IssuedSession {
  deviceId: string;
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

export interface RidingState {
  date: string;
  dir: Direction;
  dep: string;
  arr: string;
  trainType: string;
  gpsOnly: boolean;
  startedAt: number;
  expiresAt: number;
  updatedAt: number;
}

export type AnnouncementKind = 'delay' | 'departed' | 'arrived' | 'next' | 'stopped';
export const ANNOUNCEMENT_KINDS: AnnouncementKind[] = [
  'delay',
  'departed',
  'arrived',
  'next',
  'stopped',
];

export interface Announcement {
  kind: AnnouncementKind;
  station: string | null;
  delayMinutes: number | null;
  recordedAt: number;
}

export interface LocationPoint {
  lat: number;
  lng: number;
  acc?: number | null;
  ts: number;
}

export type EstimateSource = 'schedule' | 'announcement' | 'gps' | 'blended' | 'line-fallback';
export type EstimatePhase = 'before' | 'enroute' | 'past';

export interface EstimatePosition {
  source: 'gps' | 'timetable';
  km: number;
  from: string | null;
  to: string | null;
  next: string | null;
  distToNextKm?: number;
  nextInMin?: number;
  atStation: string | null;
  arrivingSoon?: boolean;
  progressPct: number;
}

export interface EstimateStop {
  name: string;
  scheduled: number;
  estimated: number;
  etaMin: number;
  eta: string;
  passed: boolean;
  next: boolean;
  dest: boolean;
}

export interface DelayEstimate {
  minutes: number;
  maxDelay: number;
  stopped: boolean;
  reason: string;
}

export interface TrainEstimate {
  gpsOnly: false;
  delayMinutes: number;
  estimatedArrival: string;
  stops: EstimateStop[];
  nextStation: string | null;
  source: EstimateSource;
  computedAt: number;
  delay: DelayEstimate;
  phase: EstimatePhase;
  position: EstimatePosition | null;
  arrivalEtaMin: number;
  countdownSec: number;
  depInMin: number | null;
  routeSource: 'real' | 'pattern';
  train: { dir: Direction; dep: string; type: string; arr: string; date?: string };
}

export interface GpsOnlyEstimate {
  gpsOnly: true;
  stale: boolean;
  dir: Direction | null;
  km: number | null;
  position: EstimatePosition | null;
  locTs: number | null;
  computedAt: number;
}

export type Estimate = TrainEstimate | GpsOnlyEstimate;

export type LineStatusKind = 'normal' | 'delay' | 'suspended' | 'other' | 'unknown';

// ------------------------------------------------------------
// Outbound link to an official information page. Trasyi never fetches
// Yahoo!路線情報 / JR East pages (their terms prohibit secondary/saved
// use); it only links to them for the user to open.
// ------------------------------------------------------------
export interface OfficialLink {
  kind: 'jr-east' | 'yahoo-transit' | 'jr-delay-certificate';
  label: string;
  url: string;
}

export interface LineResult {
  id: string;
  name: string;
  // ------------------------------------------------------------
  // Always false: no source is fetched; status is honestly unknown.
  // ------------------------------------------------------------
  ok: boolean;
  status: LineStatusKind;
  statusText: string;
  detail: string;
  delayMinutes: number | null;
  officialLinks: OfficialLink[];
  fetchedAt: string | null;
}

export interface TrainInfoResult {
  ok: boolean;
  status: LineStatusKind;
  statusText: string;
  detail: string;
  lines: LineResult[];
  fetchedAt: string | null;
}

// ------------------------------------------------------------
// Linkage digest that may ride on sync: counts/kinds only, never bodies.
// ODPT attribution required by the basic-license use guideline
// (https://developer.odpt.org/terms/data_basic_use_guideline.html):
// state the provider, that accuracy/integrity is not guaranteed, show
// the data generation time (dc:date) with dynamic data, and give a
// developer inquiry contact so users do not contact operators directly.
// ------------------------------------------------------------
export interface OdptAttribution {
  provider: string;
  notice: string;
  contactEmail: string | null;
  caveat: string;
}

export function odptAttribution(contactEmail: string | null): OdptAttribution {
  return {
    provider: '公共交通オープンデータセンター',
    notice:
      'この情報は、公共交通事業者から提供されたデータを元に、公共交通オープンデータセンターが提供するものです。データの正確性・完全性は保証されません。最新の運行状況は各事業者の公式情報で確認してください。運行に関するお問い合わせを交通事業者へ直接行わないでください。',
    contactEmail,
    caveat:
      'JR東日本のデータはチャレンジ期間限定で提供される場合があり、継続利用や再配布が保証されません。データセットごとのライセンスを運用者が確認してください。',
  };
}

export interface LinkageSummary {
  odpt: {
    enabled: boolean;
    reason?: string;
    fetchedAt?: string | null;
    lines?: number;
    abnormal?: number;
    attribution: OdptAttribution;
  };
  atlas: {
    enabled: boolean;
    reason?: string;
    updatedAt?: string | null;
    counts?: Record<string, number>;
    total?: number;
  };
}

export interface SyncPayload {
  ok: true;
  cursor: number;
  serverTime: number;
  unchanged?: true;
  riding?: RidingState | null;
  announcements?: Announcement[];
  estimate?: Estimate | null;
  line?: unknown;
  linkage?: LinkageSummary;
}

// ------------------------------------------------------------
// Share payload boundary: station/km position only. Raw coordinates,
// announcement records, location history, and linkage bodies must never
// appear here (mechanically asserted by tools/parity and hub tests).
// ------------------------------------------------------------
export interface SharePayload {
  ok: true;
  serverTime: number;
  riding: {
    date: string;
    dir: Direction;
    dep: string;
    arr: string;
    trainType: string;
    gpsOnly: boolean;
  } | null;
  estimate: Record<string, unknown> | null;
  line: unknown;
}

// ------------------------------------------------------------
// Validation helpers (runtime boundary checks, shared by hub routes)
// ------------------------------------------------------------

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function asString(v: unknown, maxLen = 200): string | null {
  return typeof v === 'string' && v.length <= maxLen ? v : null;
}

export function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function isDirection(v: unknown): v is Direction {
  return v === 'inbound' || v === 'outbound';
}

export function isValidDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
}

// ------------------------------------------------------------
// "H:MM" / "HH:MM", optionally prefixed with 翌 (next day, +24h).
// ------------------------------------------------------------
export function isValidTimeString(v: unknown): v is string {
  return typeof v === 'string' && /^翌?\d{1,2}:\d{2}$/.test(v) && timeToMinutes(v) !== null;
}

export function timeToMinutes(t: string): number | null {
  const m = t.match(/^(翌)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (min > 59 || h > 29) return null;
  return (m[1] ? 1440 : 0) + h * 60 + min;
}

export function normTime(t: string): string {
  const mins = timeToMinutes(t);
  if (mins === null) return t;
  const h = Math.floor(mins / 60);
  const min = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function minutesToTime(mins: number): string {
  const h = Math.floor(mins / 60);
  const min = Math.round(mins % 60);
  return `${h}:${String(min).padStart(2, '0')}`;
}

// ------------------------------------------------------------
// JST minutes since midnight (fractional), host-TZ independent.
// ------------------------------------------------------------
export function nowMinutesJst(nowMs: number): number {
  const jst = new Date(nowMs + 9 * 3600 * 1000);
  return (
    jst.getUTCHours() * 60 +
    jst.getUTCMinutes() +
    jst.getUTCSeconds() / 60 +
    jst.getUTCMilliseconds() / 60000
  );
}

export function jstDateString(nowMs: number): string {
  return new Date(nowMs + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export function jstClockString(nowMs: number): string {
  const jst = new Date(nowMs + 9 * 3600 * 1000);
  return `${String(jst.getUTCHours()).padStart(2, '0')}:${String(jst.getUTCMinutes()).padStart(2, '0')}`;
}
