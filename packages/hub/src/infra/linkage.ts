import { odptAttribution, type LinkageSummary, type OdptAttribution } from '@trasyi/contracts';
import {
  ATLAS_CAP,
  ODPT_OPERATORS,
  isLinkedKind,
  mergeEvents,
  normalizeOdptResponse,
  parseSseBuffer,
  type AtlasEvent,
  type OdptSnapshot,
} from '../domain/linkage.ts';
import type { Db } from './db.ts';
import type { Logger } from './logger.ts';

// ------------------------------------------------------------
// ATLAS/A.A.S linkage client (opt-in, disabled by default).
// Contract: Bearer token; GET /v1/events?since=<ms>&limit=500 for REST
// recovery; GET /v1/stream?since=<ms> SSE with a leading ready frame.
// The cursor advances over all received kinds; only linked kinds are kept.
// ------------------------------------------------------------
export class AtlasClient {
  private events: AtlasEvent[] = [];
  private cursorMs = 0;
  private running = false;
  private abort: AbortController | null = null;

  constructor(
    private readonly opts: {
      baseUrl: string | undefined;
      token: string | undefined;
      enabled: boolean;
      fetchFn?: typeof fetch;
      onPersist?: (events: AtlasEvent[], cursorMs: number) => void;
      logger?: Logger;
      initialEvents?: AtlasEvent[];
      initialCursorMs?: number;
    },
  ) {
    this.events = opts.initialEvents ?? [];
    this.cursorMs = opts.initialCursorMs ?? 0;
  }

  get enabled(): boolean {
    return this.opts.enabled && Boolean(this.opts.baseUrl);
  }

  private headers(): Record<string, string> {
    return this.opts.token ? { Authorization: `Bearer ${this.opts.token}` } : {};
  }

  private ingest(incoming: AtlasEvent[]): void {
    for (const ev of incoming) {
      const t = Date.parse(ev.updatedAt ?? '');
      if (Number.isFinite(t) && t > this.cursorMs) this.cursorMs = t;
    }
    this.events = mergeEvents(this.events, incoming, Date.now());
    this.opts.onPersist?.(this.events, this.cursorMs);
  }

  // ------------------------------------------------------------
  // One REST recovery round. Returns the number of events received.
  // ------------------------------------------------------------
  async recoverOnce(): Promise<number> {
    if (!this.enabled) return 0;
    const fetchFn = this.opts.fetchFn ?? fetch;
    const url = `${this.opts.baseUrl!.replace(/\/$/, '')}/v1/events?since=${this.cursorMs}&limit=500`;
    const res = await fetchFn(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`linkage REST failed: ${res.status}`);
    const json = (await res.json()) as { events?: AtlasEvent[] };
    const list = Array.isArray(json.events) ? json.events : [];
    this.ingest(list);
    return list.length;
  }

  // ------------------------------------------------------------
  // Consume the SSE stream until aborted or the server closes it.
  // ------------------------------------------------------------
  async streamOnce(signal?: AbortSignal): Promise<void> {
    if (!this.enabled) return;
    const fetchFn = this.opts.fetchFn ?? fetch;
    const url = `${this.opts.baseUrl!.replace(/\/$/, '')}/v1/stream?since=${this.cursorMs}`;
    const res = await fetchFn(url, { headers: this.headers(), ...(signal ? { signal } : {}) });
    if (!res.ok || !res.body) throw new Error(`linkage SSE failed: ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { frames, rest } = parseSseBuffer(buffer);
      buffer = rest;
      for (const frame of frames) {
        if (frame.event === 'ready') continue;
        try {
          const ev = JSON.parse(frame.data) as AtlasEvent;
          if (ev && typeof ev.kind === 'string') this.ingest([ev]);
        } catch {
          // --------------------------------------
          // Malformed frame: skip, keep streaming.
          // --------------------------------------
        }
      }
    }
  }

  start(): void {
    if (!this.enabled || this.running) return;
    this.running = true;
    this.abort = new AbortController();
    void (async () => {
      let backoff = 1000;
      while (this.running) {
        try {
          await this.recoverOnce();
          await this.streamOnce(this.abort!.signal);
          backoff = 1000;
        } catch (err) {
          if (!this.running) break;
          this.opts.logger?.warn('linkage connection lost; retrying', { error: String(err) });
          await Bun.sleep(backoff);
          backoff = Math.min(60_000, backoff * 2);
        }
      }
    })();
  }

  stop(): void {
    this.running = false;
    this.abort?.abort();
  }

  getEvents(): AtlasEvent[] {
    return this.events.filter((ev) => isLinkedKind(ev.kind)).slice(0, ATLAS_CAP);
  }

  digest(): { counts: Record<string, number>; total: number; updatedAt: string | null } {
    const counts: Record<string, number> = {};
    let latest: number | null = null;
    for (const ev of this.getEvents()) {
      counts[ev.kind] = (counts[ev.kind] ?? 0) + 1;
      const t = Date.parse(ev.updatedAt ?? '');
      if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
    }
    return {
      counts,
      total: this.getEvents().length,
      updatedAt: latest ? new Date(latest).toISOString() : null,
    };
  }
}

// ------------------------------------------------------------
// ODPT poller (opt-in, disabled by default). Without a token it never
// fetches. The token travels as the API's consumerKey query parameter
// (upstream requirement); it is never logged.
// ------------------------------------------------------------
export class OdptPoller {
  private snapshot: OdptSnapshot | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly opts: {
      enabled: boolean;
      token: string | undefined;
      fetchFn?: typeof fetch;
      intervalMs?: number;
      onSnapshot?: (snapshot: OdptSnapshot) => void;
      logger?: Logger;
    },
  ) {}

  get enabled(): boolean {
    return this.opts.enabled && Boolean(this.opts.token);
  }

  async pollOnce(): Promise<OdptSnapshot | null> {
    if (!this.enabled) return null;
    const fetchFn = this.opts.fetchFn ?? fetch;
    const lines: OdptSnapshot['lines'] = [];
    let anyOk = false;
    for (const op of ODPT_OPERATORS) {
      const q = new URLSearchParams({
        'odpt:operator': op.id,
        'acl:consumerKey': this.opts.token!,
      });
      try {
        const res = await fetchFn(
          `https://api.odpt.org/api/v4/odpt:TrainInformation?${q.toString()}`,
          {
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (!res.ok) continue;
        anyOk = true;
        lines.push(...normalizeOdptResponse(await res.json()));
      } catch (err) {
        this.opts.logger?.warn('odpt operator fetch failed', {
          operator: op.id,
          error: String(err),
        });
      }
    }
    // ---------------------------------------
    // keep previous snapshot on total failure
    // ---------------------------------------
    if (!anyOk) return this.snapshot;
    this.snapshot = { ok: true, fetchedAt: new Date().toISOString(), lines };
    this.opts.onSnapshot?.(this.snapshot);
    return this.snapshot;
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    void this.pollOnce();
    this.timer = setInterval(() => void this.pollOnce(), this.opts.intervalMs ?? 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getSnapshot(): OdptSnapshot | null {
    return this.snapshot;
  }
}

export class LinkageService {
  readonly atlas: AtlasClient;
  readonly odpt: OdptPoller;
  private readonly contactEmail: string | undefined;

  constructor(
    private readonly db: Db,
    opts: {
      linkageEnabled: boolean;
      linkageBaseUrl: string | undefined;
      linkageToken: string | undefined;
      odptEnabled: boolean;
      odptToken: string | undefined;
      contactEmail?: string | undefined;
      fetchFn?: typeof fetch;
      logger?: Logger;
    },
  ) {
    this.contactEmail = opts.contactEmail;
    this.atlas = new AtlasClient({
      baseUrl: opts.linkageBaseUrl,
      token: opts.linkageToken,
      enabled: opts.linkageEnabled,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      ...(opts.logger ? { logger: opts.logger } : {}),
      initialEvents: this.loadAtlasEvents(),
      initialCursorMs: this.loadAtlasCursor(),
      onPersist: (events, cursorMs) => this.persistAtlas(events, cursorMs),
    });
    this.odpt = new OdptPoller({
      enabled: opts.odptEnabled,
      token: opts.odptToken,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      ...(opts.logger ? { logger: opts.logger } : {}),
      onSnapshot: (snapshot) => {
        this.db
          .query(
            "INSERT INTO transit_snapshots (source, payload_json, fetched_at) VALUES ('odpt', ?, ?) ON CONFLICT(source) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at",
          )
          .run(JSON.stringify(snapshot), Date.parse(snapshot.fetchedAt) || Date.now());
      },
    });
  }

  start(): void {
    this.atlas.start();
    this.odpt.start();
  }

  stop(): void {
    this.atlas.stop();
    this.odpt.stop();
  }

  private loadAtlasEvents(): AtlasEvent[] {
    const rows = this.db
      .query(
        "SELECT payload_json FROM linkage_events WHERE source = 'atlas' ORDER BY received_at DESC",
      )
      .all() as Array<{ payload_json: string }>;
    const out: AtlasEvent[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload_json) as AtlasEvent);
      } catch {
        // ---------------------------------------------------
        // Corrupt rows are skipped; the next poll re-fetches.
        // ---------------------------------------------------
      }
    }
    return out;
  }

  private loadAtlasCursor(): number {
    const row = this.db.query("SELECT cursor FROM linkage_cursor WHERE source = 'atlas'").get() as
      { cursor: string } | undefined;
    const n = row ? Number(row.cursor) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  private persistAtlas(events: AtlasEvent[], cursorMs: number): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.db.query("DELETE FROM linkage_events WHERE source = 'atlas'").run();
      const ins = this.db.query(
        "INSERT OR REPLACE INTO linkage_events (id, source, kind, payload_json, received_at) VALUES (?, 'atlas', ?, ?, ?)",
      );
      for (const ev of events) {
        const t = Date.parse(ev.updatedAt ?? '');
        ins.run(ev.id, ev.kind, JSON.stringify(ev), Number.isFinite(t) ? t : now);
      }
      this.db
        .query(
          "INSERT INTO linkage_cursor (source, cursor, updated_at) VALUES ('atlas', ?, ?) ON CONFLICT(source) DO UPDATE SET cursor=excluded.cursor, updated_at=excluded.updated_at",
        )
        .run(String(cursorMs), now);
    })();
  }

  attribution(): OdptAttribution {
    return odptAttribution(this.contactEmail ?? null);
  }

  odptSnapshot(): OdptSnapshot | null {
    const live = this.odpt.getSnapshot();
    if (live) return live;
    const row = this.db
      .query("SELECT payload_json FROM transit_snapshots WHERE source = 'odpt'")
      .get() as { payload_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as OdptSnapshot;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------
  // Digest only: counts and kinds. This is all that rides on sync.
  // ------------------------------------------------------------
  summary(): LinkageSummary {
    const snap = this.odptSnapshot();
    const digest = this.atlas.digest();
    return {
      odpt: this.odpt.enabled
        ? {
            enabled: true,
            fetchedAt: snap ? snap.fetchedAt : null,
            lines: snap ? snap.lines.length : 0,
            abnormal: snap ? snap.lines.filter((l) => l.status !== 'normal').length : 0,
            attribution: this.attribution(),
          }
        : { enabled: false, reason: 'ODPT is not enabled.', attribution: this.attribution() },
      atlas: this.atlas.enabled
        ? { enabled: true, updatedAt: digest.updatedAt, counts: digest.counts, total: digest.total }
        : { enabled: false, reason: 'ATLAS linkage is not enabled.' },
    };
  }

  atlasEvents(limit = 30): AtlasEvent[] {
    return this.atlas.getEvents().slice(0, Math.max(1, Math.min(200, limit)));
  }
}
