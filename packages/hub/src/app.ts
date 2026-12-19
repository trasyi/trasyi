// ------------------------------------------------------------
// Hub HTTP surface (v3-compatible). Cross-cutting concerns live here:
// auth (Bearer device token or httpOnly web cookie), rate limiting,
// security headers, idempotent replay, and the common error shape
// { ok:false, error:{ code, message, retryable } }.
// ------------------------------------------------------------
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import {
  ANNOUNCEMENT_KINDS,
  PATTERN_LABELS,
  asFiniteNumber,
  asString,
  isDirection,
  isRecord,
  isValidDateString,
  isValidTimeString,
  lineData,
  type AnnouncementKind,
  type Discovery,
  type Estimate,
  type LocationPoint,
} from '@trasyi/contracts';
import { AuthService, ShareService } from './infra/auth.ts';
import type { HubConfig } from './infra/config.ts';
import { EventLog, audit, openDb, type Db } from './infra/db.ts';
import { LineStatusService } from './infra/line-status.ts';
import { LinkageService } from './infra/linkage.ts';
import { createLogger, type Logger } from './infra/logger.ts';
import { RateLimiter } from './infra/rate-limit.ts';
import { runRetention } from './infra/retention.ts';
import { RidingService } from './infra/riding.ts';
import { loadTimetable, type LoadedTimetable } from './infra/timetable.ts';

export interface AppOverrides {
  fetchFn?: typeof fetch;
  timetable?: LoadedTimetable;
  logger?: Logger;
  sseHeartbeatMs?: number;
}

export interface App {
  fetch: (req: Request) => Promise<Response>;
  db: Db;
  auth: AuthService;
  share: ShareService;
  riding: RidingService;
  lineStatus: LineStatusService;
  linkage: LinkageService;
  timetable: LoadedTimetable;
  events: EventLog;
  start: () => void;
  stop: () => void;
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function error(status: number, code: string, message: string, retryable = false): Response {
  return json(status, { ok: false, error: { code, message, retryable } });
}

function bodyHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function createApp(config: HubConfig, overrides: AppOverrides = {}): App {
  const logger = overrides.logger ?? createLogger(config.logLevel);
  const db = openDb(config.dbPath);
  const events = new EventLog(db);
  const auth = new AuthService(db, config.ownerPassword);
  const share = new ShareService(db);
  const timetable = overrides.timetable ?? loadTimetable(config.timetablePath);
  const riding = new RidingService(db, timetable);
  const lineStatus = new LineStatusService();
  riding.setLineProvider(() => lineStatus.takasakiLine());
  const linkage = new LinkageService(db, {
    linkageEnabled: config.linkageEnabled,
    linkageBaseUrl: config.linkageBaseUrl,
    linkageToken: config.linkageToken,
    odptEnabled: config.odptEnabled,
    odptToken: config.odptToken,
    contactEmail: config.contactEmail,
    logger,
    ...(overrides.fetchFn ? { fetchFn: overrides.fetchFn } : {}),
  });
  const limiter = new RateLimiter();
  let retentionTimer: ReturnType<typeof setInterval> | null = null;

  const webDist = config.webDistDir ?? join(import.meta.dir, '../../../apps/web/dist');

  function discovery(serverTime: number): Discovery {
    const features = ['sse', 'batch-loc', 'v3-sync', 'idempotency', 'device-auth'];
    if (config.sharingEnabled) features.push('share-links');
    features.push('official-links');
    features.push(timetable.source === 'user' ? 'timetable-user' : 'timetable-sample');
    if (config.linkageEnabled) features.push('linkage-atlas');
    if (config.odptEnabled) features.push('linkage-odpt');
    return {
      system: 'T.R.A.S.Y.I',
      expansion: 'Transit Real-time Awareness System Yielding Information',
      project: 'Trasyi',
      api: ['v3'],
      features,
      estimateVersion: 3,
      serverTime,
    };
  }

  function clientKey(req: Request): string {
    return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  }

  function rateLimited(req: Request, bucket: string, limit: number): Response | null {
    const { ok, retryAfterSec } = limiter.allow(`${bucket}:${clientKey(req)}`, limit);
    if (ok) return null;
    return json(
      429,
      {
        ok: false,
        error: { code: 'rate_limited', message: 'Too many requests.', retryable: true },
      },
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  function authenticate(
    req: Request,
  ): { deviceId: string; kind: string; viaCookie: boolean } | null {
    const header = req.headers.get('authorization');
    if (header?.startsWith('Bearer ')) {
      const who = auth.authenticate(header.slice(7));
      return who ? { ...who, viaCookie: false } : null;
    }
    const cookie = req.headers.get('cookie') ?? '';
    const match = cookie.match(/(?:^|;\s*)trasyi_session=([^;]+)/);
    if (match) {
      const who = auth.authenticate(decodeURIComponent(match[1]!));
      return who ? { ...who, viaCookie: true } : null;
    }
    return null;
  }

  function requireAuth(req: Request): { deviceId: string; kind: string } | Response {
    const who = authenticate(req);
    if (!who) return error(401, 'unauthorized', 'A valid device access token is required.');
    // ------------------------------------------------------------
    // Cookie-authenticated mutations need a custom header (CSRF defense in
    // depth on top of SameSite=Lax).
    // ------------------------------------------------------------
    if (who.viaCookie && req.method !== 'GET' && req.headers.get('x-trasyi-client') !== 'web') {
      return error(403, 'forbidden', 'Missing client header.');
    }
    return who;
  }

  async function readJson(
    req: Request,
    limit = 64 * 1024,
  ): Promise<{ text: string; json: Record<string, unknown> }> {
    const text = await req.text();
    if (text.length > limit)
      throw Object.assign(new Error('body too large'), { code: 'too_large' });
    if (!text) return { text, json: {} };
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) throw new Error('not an object');
      return { text, json: parsed };
    } catch {
      throw Object.assign(new Error('invalid JSON'), { code: 'validation' });
    }
  }

  function idemLookup(key: string | null, text: string): Response | null {
    if (!key) return null;
    const row = db
      .query('SELECT body_hash, status, response_json, expires_at FROM idempotency WHERE key = ?')
      .get(key) as
      { body_hash: string; status: number; response_json: string; expires_at: number } | undefined;
    if (!row || row.expires_at <= Date.now()) return null;
    // ------------------------------------------------------------
    // Same key + different body is processed as a new request: replaying
    // the stored response would silently drop the new payload.
    // ------------------------------------------------------------
    if (row.body_hash !== bodyHash(text)) return null;
    return new Response(row.response_json, {
      status: row.status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS },
    });
  }

  function idemStore(key: string | null, text: string, status: number, body: unknown): void {
    if (!key) return;
    const now = Date.now();
    db.query(
      `INSERT INTO idempotency (key, body_hash, status, response_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET body_hash=excluded.body_hash, status=excluded.status,
         response_json=excluded.response_json, created_at=excluded.created_at, expires_at=excluded.expires_at`,
    ).run(key, bodyHash(text), status, JSON.stringify(body), now, now + 7 * 24 * 3600 * 1000);
  }

  function shareEstimate(est: Estimate | null): Record<string, unknown> | null {
    if (!est) return null;
    if (est.gpsOnly) {
      return {
        gpsOnly: true,
        stale: est.stale,
        dir: est.dir,
        km: est.km,
        position: est.position,
        computedAt: est.computedAt,
      };
    }
    return {
      delayMinutes: est.delayMinutes,
      estimatedArrival: est.estimatedArrival,
      nextStation: est.nextStation,
      source: est.source,
      computedAt: est.computedAt,
      phase: est.phase,
      routeSource: est.routeSource,
      delay: est.delay,
      position: est.position,
      stops: est.stops,
    };
  }

  function serveWeb(pathname: string): Response {
    const indexPath = join(webDist, 'index.html');
    if (pathname.startsWith('/assets/')) {
      const filePath = normalize(join(webDist, pathname));
      if (filePath.startsWith(normalize(webDist)) && existsSync(filePath)) {
        const type = pathname.endsWith('.js')
          ? 'text/javascript; charset=utf-8'
          : pathname.endsWith('.css')
            ? 'text/css; charset=utf-8'
            : 'application/octet-stream';
        return new Response(readFileSync(filePath), {
          headers: {
            'Content-Type': type,
            ...SECURITY_HEADERS,
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }
      return error(404, 'not_found', 'Asset not found.');
    }
    if (existsSync(indexPath)) {
      return new Response(readFileSync(indexPath, 'utf8'), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS },
      });
    }
    return new Response(
      '<!doctype html><title>Trasyi</title><p>Web UI is not built yet. Run <code>bun run build:web</code>.</p>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS } },
    );
  }

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;
    try {
      // ------------------------------------------------------------
      // Web surfaces: public page, owner dashboard, share view (SPA).
      // ------------------------------------------------------------
      if (
        method === 'GET' &&
        (path === '/' || path === '/app' || path.startsWith('/s/') || path.startsWith('/assets/'))
      ) {
        return serveWeb(path);
      }

      const limited = rateLimited(req, 'general', config.rateLimitPerMinute);
      if (limited) return limited;

      // ------------------------------------------------------------
      // Share payload: read-only, station/km only. Raw coordinates,
      // announcement records, location history, and linkage bodies are
      // never included.
      // ------------------------------------------------------------
      const shareMatch = path.match(/^\/api\/v3\/share\/([A-Za-z0-9_-]+)$/);
      if (method === 'GET' && shareMatch) {
        const rl = rateLimited(req, 'share', config.authRateLimitPerMinute * 3);
        if (rl) return rl;
        if (!config.sharingEnabled || !share.verify(shareMatch[1]!)) {
          return error(404, 'not_found', 'Share link is invalid or expired.');
        }
        const state = riding.getRiding();
        return json(200, {
          ok: true,
          serverTime: Date.now(),
          riding: state
            ? {
                date: state.date,
                dir: state.dir,
                dep: state.dep,
                arr: state.arr,
                trainType: state.trainType,
                gpsOnly: state.gpsOnly,
              }
            : null,
          estimate: shareEstimate(riding.estimate()),
          line: lineStatus.snapshot(),
        });
      }

      if (method === 'GET' && path === '/.well-known/trasyi.json')
        return json(200, discovery(Date.now()));
      if (method === 'GET' && (path === '/healthz' || path === '/api/v3/health')) {
        return json(200, { ok: true, serverTime: Date.now(), setupRequired: auth.setupRequired });
      }

      if (method === 'POST' && path === '/api/v3/auth/device') {
        const rl = rateLimited(req, 'auth', config.authRateLimitPerMinute);
        if (rl) return rl;
        if (auth.setupRequired)
          return error(503, 'setup_required', 'Owner password is not configured.', true);
        const { json: body } = await readJson(req);
        const password = asString(body.password, 200);
        const deviceName = asString(body.deviceName, 100);
        if (password === null || !auth.checkPassword(password))
          return error(401, 'unauthorized', 'Password does not match.');
        if (!deviceName) return error(400, 'validation', 'deviceName is required.');
        return json(201, { ok: true, ...auth.registerDevice(deviceName) });
      }

      // ------------------------------------------------------------
      // Web login: password -> httpOnly cookie session. The token never
      // reaches page JavaScript (no localStorage full-access token).
      // ------------------------------------------------------------
      if (method === 'POST' && path === '/api/v3/auth/web-session') {
        const rl = rateLimited(req, 'auth', config.authRateLimitPerMinute);
        if (rl) return rl;
        if (auth.setupRequired)
          return error(503, 'setup_required', 'Owner password is not configured.', true);
        const { json: body } = await readJson(req);
        const password = asString(body.password, 200);
        const deviceName = asString(body.deviceName, 100) ?? 'web';
        if (password === null || !auth.checkPassword(password))
          return error(401, 'unauthorized', 'Password does not match.');
        const session = auth.createWebSession(deviceName);
        const cookie = [
          `trasyi_session=${encodeURIComponent(session.cookieToken)}`,
          'HttpOnly',
          'SameSite=Lax',
          'Path=/',
          `Max-Age=${Math.floor((session.expiresAt - Date.now()) / 1000)}`,
          ...(config.cookieSecure ? ['Secure'] : []),
        ].join('; ');
        return json(
          201,
          { ok: true, deviceId: session.deviceId, expiresAt: session.expiresAt },
          { 'Set-Cookie': cookie },
        );
      }

      if (method === 'POST' && path === '/api/v3/auth/logout') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        auth.revokeDevice(who.deviceId);
        return json(
          200,
          { ok: true },
          { 'Set-Cookie': 'trasyi_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' },
        );
      }

      if (method === 'POST' && path === '/api/v3/auth/password') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const { json: body } = await readJson(req);
        const current = asString(body.currentPassword, 200) ?? '';
        const next = asString(body.newPassword, 200) ?? '';
        if (!auth.changePassword(current, next)) {
          return error(
            401,
            'unauthorized',
            'Current password does not match, or the new password is too short (8+ chars).',
          );
        }
        return json(200, { ok: true, sessionsRevoked: true });
      }

      if (method === 'POST' && path === '/api/v3/auth/refresh') {
        const rl = rateLimited(req, 'auth', config.authRateLimitPerMinute);
        if (rl) return rl;
        const { json: body } = await readJson(req);
        const token = asString(body.refreshToken, 500);
        const issued = token ? auth.refresh(token) : null;
        if (!issued)
          return error(401, 'unauthorized', 'Refresh token is invalid or already rotated.');
        return json(200, { ok: true, ...issued });
      }

      if (method === 'GET' && path === '/api/v3/auth/devices') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        return json(200, { ok: true, devices: auth.listDevices() });
      }

      const deviceMatch = path.match(/^\/api\/v3\/auth\/devices\/([0-9a-f]+)$/);
      if (method === 'DELETE' && deviceMatch) {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        if (!auth.revokeDevice(deviceMatch[1]!))
          return error(404, 'not_found', 'Device not found or already revoked.');
        return json(200, { ok: true, revoked: deviceMatch[1] });
      }

      if (method === 'POST' && path === '/api/v3/share-link') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        if (!config.sharingEnabled)
          return error(
            403,
            'feature_disabled',
            'Sharing is disabled. Enable TRASYI_SHARING_ENABLED to issue share links.',
          );
        const { json: body } = await readJson(req);
        const daysRaw = asFiniteNumber(body.days);
        const days = Math.min(config.shareMaxDays, Math.max(1, Math.floor(daysRaw ?? 30)));
        const label = asString(body.label, 100);
        const issued = share.issue(days, label);
        return json(201, { ok: true, ...issued, path: `/s/${issued.token}` });
      }

      if (method === 'GET' && path === '/api/v3/share-links') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        return json(200, { ok: true, sharingEnabled: config.sharingEnabled, links: share.list() });
      }

      const shareLinkMatch = path.match(/^\/api\/v3\/share-links\/([0-9a-f]+)$/);
      if (method === 'DELETE' && shareLinkMatch) {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        if (!share.revoke(shareLinkMatch[1]!))
          return error(404, 'not_found', 'Share link not found or already revoked.');
        return json(200, { ok: true, revoked: shareLinkMatch[1] });
      }

      if (method === 'POST' && path === '/api/v3/riding') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const { text, json: body } = await readJson(req);
        const key = req.headers.get('idempotency-key');
        const idemKey = key ? `riding:${key}` : null;
        const replay = idemLookup(idemKey, text);
        if (replay) return replay;
        const date = body.date;
        const dir = body.dir;
        const dep = body.dep;
        const arr = body.arr;
        const trainType = asString(body.type ?? body.trainType, 50);
        if (
          !isValidDateString(date) ||
          !isDirection(dir) ||
          !isValidTimeString(dep) ||
          !isValidTimeString(arr) ||
          !trainType
        ) {
          return error(
            400,
            'validation',
            'date (YYYY-MM-DD), dir (inbound|outbound), dep, arr (H:MM) and type are required.',
          );
        }
        const state = riding.setRiding({ date, dir, dep, arr, trainType });
        const estimate = riding.estimate();
        events.emit('riding', { riding: state });
        if (estimate) events.emit('estimate', { estimate });
        const responseBody = { ok: true, riding: state, estimate };
        idemStore(idemKey, text, 200, responseBody);
        return json(200, responseBody);
      }

      if (method === 'DELETE' && path === '/api/v3/riding') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        riding.clearRiding();
        events.emit('riding', { riding: null });
        return json(200, { ok: true, riding: null });
      }

      if (method === 'POST' && path === '/api/v3/riding/announcements') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const { json: body } = await readJson(req);
        const kind = body.kind;
        if (typeof kind !== 'string' || !ANNOUNCEMENT_KINDS.includes(kind as AnnouncementKind)) {
          return error(
            400,
            'validation',
            'kind must be delay, departed, arrived, next or stopped.',
          );
        }
        const station = asString(body.station, 50);
        if (
          (kind === 'departed' || kind === 'arrived' || kind === 'next') &&
          station !== null &&
          !lineData.stations.some((s) => s.name === station)
        ) {
          return error(400, 'validation', 'station must be a station on the line.');
        }
        const delayMinutes = asFiniteNumber(body.delayMinutes);
        if (delayMinutes !== null && (delayMinutes < 0 || delayMinutes > 600)) {
          return error(400, 'validation', 'delayMinutes must be in 0..600.');
        }
        const recordedAt = asFiniteNumber(body.recordedAt) ?? Date.now();
        riding.addAnnouncement({
          kind: kind as AnnouncementKind,
          station,
          delayMinutes,
          recordedAt,
        });
        const estimate = riding.estimate();
        if (estimate) events.emit('estimate', { estimate });
        return json(200, { ok: true, estimate });
      }

      if (method === 'POST' && path === '/api/v3/locations:batch') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const { text, json: body } = await readJson(req, 256 * 1024);
        const key = req.headers.get('idempotency-key');
        const idemKey = key ? `loc:${key}` : null;
        const replay = idemLookup(idemKey, text);
        if (replay) return replay;
        const points = body.points;
        if (!Array.isArray(points) || points.length === 0 || points.length > 100) {
          return error(400, 'validation', 'points must be an array of 1..100 items.');
        }
        const now = Date.now();
        const parsed: LocationPoint[] = [];
        for (const p of points) {
          if (!isRecord(p)) return error(400, 'validation', 'each point must be an object.');
          const lat = asFiniteNumber(p.lat);
          const lng = asFiniteNumber(p.lng);
          const ts = asFiniteNumber(p.ts);
          const acc = p.acc === undefined || p.acc === null ? null : asFiniteNumber(p.acc);
          if (
            lat === null ||
            lng === null ||
            ts === null ||
            lat < -90 ||
            lat > 90 ||
            lng < -180 ||
            lng > 180
          ) {
            return error(
              400,
              'validation',
              'each point needs lat (-90..90), lng (-180..180) and ts.',
            );
          }
          if (ts > now + 5 * 60 * 1000)
            return error(400, 'validation', 'point ts is in the future.');
          if (acc !== null && (acc < 0 || acc > 100_000))
            return error(400, 'validation', 'acc is out of range.');
          parsed.push({ lat, lng, acc, ts });
        }
        const result = riding.addLocationBatch(parsed, who.deviceId, now);
        const responseBody = {
          ok: true,
          stored: result.stored,
          duplicates: result.duplicates,
          ack: { lastTs: result.lastTs },
        };
        idemStore(idemKey, text, 200, responseBody);
        if (result.stored > 0) {
          events.emit('locations', { stored: result.stored });
          const estimate = riding.estimate(now);
          if (estimate) events.emit('estimate', { estimate });
        }
        return json(200, responseBody);
      }

      if (method === 'POST' && path === '/api/v3/riding/gps') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const { json: body } = await readJson(req);
        const lat = asFiniteNumber(body.lat);
        const lng = asFiniteNumber(body.lng);
        if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          return error(400, 'validation', 'lat and lng are required numbers in range.');
        }
        const state = riding.setGpsOnly(
          { lat, lng, acc: asFiniteNumber(body.acc), ts: asFiniteNumber(body.ts) ?? Date.now() },
          who.deviceId,
        );
        const estimate = riding.estimate();
        events.emit('riding', { riding: state });
        if (estimate) events.emit('estimate', { estimate });
        return json(200, { ok: true, riding: state, estimate });
      }

      if (method === 'GET' && path === '/api/v3/timetable') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const trains = timetable.trains.map((t) => {
          const names = t.stops.map((s) => s.name).join(',');
          let type = '';
          for (const [key, pattern] of Object.entries(lineData.stopPatterns)) {
            if (pattern.join(',') === names || [...pattern].reverse().join(',') === names) {
              type = PATTERN_LABELS[key as keyof typeof PATTERN_LABELS] ?? key;
              break;
            }
          }
          return {
            dir: t.dir,
            dep: t.dep,
            arr: t.arr,
            type,
            stopCount: t.stops.length,
            stops: t.stops,
          };
        });
        return json(200, {
          ok: true,
          source: timetable.source,
          sample: timetable.source === 'sample',
          label: timetable.label,
          trains,
        });
      }

      if (method === 'GET' && path === '/api/v3/line-status') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const info = await lineStatus.getTrainInfo();
        const estimate = riding.estimate();
        if (estimate) events.emit('estimate', { estimate });
        return json(200, { ...info, ok: true });
      }

      if (method === 'GET' && path === '/api/v3/public-train-info') {
        const rl = rateLimited(req, 'public', config.authRateLimitPerMinute * 3);
        if (rl) return rl;
        const info = await lineStatus.getPublicTrainInfo();
        return json(200, { ...info, ok: true });
      }

      // ------------------------------------------------------------
      // Linkage detail reads: owner-authenticated surfaces only. Bodies
      // never ride on sync, share, or public routes (license boundary).
      // ------------------------------------------------------------
      if (method === 'GET' && path === '/api/v3/linkage/odpt') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        return json(200, {
          ok: true,
          enabled: linkage.odpt.enabled,
          snapshot: linkage.odptSnapshot(),
          attribution: linkage.attribution(),
        });
      }

      if (method === 'GET' && path === '/api/v3/linkage/atlas-events') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const limitRaw = Number(url.searchParams.get('limit') ?? 30);
        return json(200, {
          ok: true,
          enabled: linkage.atlas.enabled,
          events: linkage.atlasEvents(Number.isFinite(limitRaw) ? limitRaw : 30),
        });
      }

      // -------------------------------------------------------
      // Raw coordinate export: owner device auth only, audited.
      // -------------------------------------------------------
      if (method === 'GET' && path === '/api/v3/locations-full') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        audit(db, 'locations_full.exported', {
          deviceId: who.deviceId,
          format: url.searchParams.get('format') ?? 'json',
        });
        const num = (v: string | null) => (v === null ? undefined : Number(v));
        const result = riding.listLocationsFull({
          since: num(url.searchParams.get('since')),
          until: num(url.searchParams.get('until')),
          limit: num(url.searchParams.get('limit')),
          offset: num(url.searchParams.get('offset')),
        });
        if (url.searchParams.get('format') === 'csv') {
          const lines = ['ts,lat,lng,acc,riding_key'];
          for (const p of result.points)
            lines.push([p.ts, p.lat, p.lng, p.acc ?? '', p.ridingKey ?? ''].join(','));
          return new Response(lines.join('\n') + '\n', {
            headers: { 'Content-Type': 'text/csv; charset=utf-8', ...SECURITY_HEADERS },
          });
        }
        return json(200, { ok: true, total: result.total, points: result.points });
      }

      if (method === 'POST' && path === '/api/v3/admin/retention') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const { json: body } = await readJson(req);
        const report = runRetention(db, { dryRun: body.dryRun !== false });
        if (!report.dryRun) audit(db, 'retention.executed', { deviceId: who.deviceId });
        return json(200, { ok: true, report });
      }

      if (method === 'GET' && path === '/api/v3/sync') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const sinceRaw = url.searchParams.get('since');
        const since = sinceRaw === null ? null : Number(sinceRaw);
        const cursor = events.lastId();
        const now = Date.now();
        const state = riding.getRiding(now);
        // ------------------------------------------------------------
        // Unchanged only when nothing time-sensitive is active; with an
        // active ride the estimate is recomputed fresh every sync
        // (90-second freshness contract).
        // ------------------------------------------------------------
        if (since !== null && since === cursor && !state) {
          return json(200, { ok: true, cursor, serverTime: now, unchanged: true });
        }
        return json(200, {
          ok: true,
          cursor,
          serverTime: now,
          riding: state,
          announcements: state ? riding.announcementsFor(state) : [],
          estimate: riding.estimate(now),
          line: lineStatus.snapshot(),
          linkage: linkage.summary(),
        });
      }

      if (method === 'GET' && path === '/api/v3/events') {
        const who = requireAuth(req);
        if (who instanceof Response) return who;
        const lastHeader = req.headers.get('last-event-id');
        const sinceParam = url.searchParams.get('since');
        const since =
          lastHeader !== null ? Number(lastHeader) : sinceParam !== null ? Number(sinceParam) : 0;
        const heartbeatMs = overrides.sseHeartbeatMs ?? 25_000;
        let unsubscribe: (() => void) | null = null;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            const write = (id: number, type: string, data: unknown) => {
              try {
                controller.enqueue(
                  encoder.encode(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`),
                );
              } catch {
                // ------------------
                // Client went away.
                // ------------------
              }
            };
            for (const ev of events.since(Number.isNaN(since) ? 0 : since))
              write(ev.id, ev.type, ev.payload);
            unsubscribe = events.subscribe((ev) => write(ev.id, ev.type, ev.payload));
            heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(': hb\n\n'));
              } catch {
                // ------------------
                // Client went away.
                // ------------------
              }
            }, heartbeatMs);
          },
          cancel() {
            if (heartbeat) clearInterval(heartbeat);
            unsubscribe?.();
          },
        });
        return new Response(stream, {
          headers: {
            ...SECURITY_HEADERS,
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          },
        });
      }

      return error(404, 'not_found', 'Route not found.');
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'validation') return error(400, 'validation', (err as Error).message);
      if (code === 'too_large') return error(413, 'validation', 'Request body is too large.');
      logger.error('unhandled error', { path, error: String(err) });
      return error(500, 'unavailable', 'Internal error.', true);
    }
  }

  return {
    fetch: handle,
    db,
    auth,
    share,
    riding,
    lineStatus,
    linkage,
    timetable,
    events,
    start() {
      linkage.start();
      if (config.retentionIntervalMs > 0 && !retentionTimer) {
        const run = () => {
          try {
            const report = runRetention(db, { dryRun: false });
            logger.info('retention executed', { deleted: report.deleted });
          } catch (err) {
            logger.error('retention failed', { error: String(err) });
          }
        };
        retentionTimer = setInterval(run, config.retentionIntervalMs);
      }
    },
    stop() {
      linkage.stop();
      if (retentionTimer) clearInterval(retentionTimer);
      retentionTimer = null;
    },
  };
}
