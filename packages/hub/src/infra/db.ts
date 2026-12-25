import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = Database;

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'device',
  created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER
);
CREATE TABLE access_tokens (
  token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
  family_id TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX idx_access_device ON access_tokens(device_id);
CREATE TABLE refresh_tokens (
  token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
  family_id TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  rotated_at INTEGER, revoked_at INTEGER
);
CREATE INDEX idx_refresh_device ON refresh_tokens(device_id);
CREATE TABLE share_tokens (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL DEFAULT 'read',
  label TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  revoked_at INTEGER, last_used_at INTEGER
);
CREATE TABLE riding (
  id INTEGER PRIMARY KEY CHECK (id = 1), date TEXT NOT NULL, dir TEXT NOT NULL,
  dep TEXT NOT NULL, arr TEXT NOT NULL, train_type TEXT NOT NULL,
  gps_only INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, riding_key TEXT NOT NULL, kind TEXT NOT NULL,
  station TEXT, delay_minutes REAL, recorded_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX idx_ann_key ON announcements(riding_key, recorded_at);
CREATE TABLE locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, riding_key TEXT, device_id TEXT,
  lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, ts INTEGER NOT NULL,
  UNIQUE(device_id, ts)
);
CREATE INDEX idx_loc_key_ts ON locations(riding_key, ts);
CREATE TABLE locations_full (
  id INTEGER PRIMARY KEY AUTOINCREMENT, riding_key TEXT, device_id TEXT,
  lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, ts INTEGER NOT NULL,
  UNIQUE(device_id, ts)
);
CREATE INDEX idx_locfull_ts ON locations_full(ts);
CREATE TABLE idempotency (
  key TEXT PRIMARY KEY, body_hash TEXT NOT NULL, status INTEGER NOT NULL,
  response_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE transit_snapshots (
  source TEXT PRIMARY KEY, payload_json TEXT NOT NULL, fetched_at INTEGER NOT NULL
);
CREATE TABLE linkage_events (
  id TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL,
  payload_json TEXT NOT NULL, received_at INTEGER NOT NULL,
  PRIMARY KEY (source, id)
);
CREATE TABLE linkage_cursor (
  source TEXT PRIMARY KEY, cursor TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL,
  payload_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL,
  detail_json TEXT, created_at INTEGER NOT NULL
);
`,
  },
];

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path) || '.', { recursive: true });
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );
  const applied = new Set(
    (db.query('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => r.version,
    ),
  );
  // 💡 新しい版で作られたDBを旧コードで開くと、知らないスキーマのまま
  // 動き続けて壊すおそれがあるため、明示的に止める
  const knownVersions = new Set(MIGRATIONS.map((migration) => migration.version));
  if (knownVersions.size !== MIGRATIONS.length) {
    throw new Error('duplicate migration version in code');
  }
  const newestKnown = Math.max(...knownVersions);
  for (const version of applied) {
    if (version > newestKnown) {
      throw new Error(
        `database schema version ${version} is newer than this build supports (${newestKnown})`,
      );
    }
  }
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      db.query('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        Date.now(),
      );
    })();
  }
  return db;
}

export function audit(db: Db, action: string, detail?: Record<string, unknown>): void {
  db.query('INSERT INTO audit_log (action, detail_json, created_at) VALUES (?, ?, ?)').run(
    action,
    detail ? JSON.stringify(detail) : null,
    Date.now(),
  );
}

export interface HubEvent {
  id: number;
  type: string;
  payload: unknown;
  createdAt: number;
}

// 📌 Persisted event log: the sync cursor is the max event id.
export class EventLog {
  private listeners = new Set<(ev: HubEvent) => void>();
  constructor(private readonly db: Db) {}

  emit(type: string, payload: unknown): HubEvent {
    const now = Date.now();
    const row = this.db
      .query('INSERT INTO events (type, payload_json, created_at) VALUES (?, ?, ?) RETURNING id')
      .get(type, JSON.stringify(payload), now) as { id: number };
    const ev: HubEvent = { id: row.id, type, payload, createdAt: now };
    for (const listener of this.listeners) {
      try {
        listener(ev);
      } catch {
        // 📌 A broken SSE listener must not break the writer.
      }
    }
    return ev;
  }

  lastId(): number {
    const row = this.db.query('SELECT COALESCE(MAX(id), 0) AS id FROM events').get() as {
      id: number;
    };
    return row.id;
  }

  since(id: number, limit = 500): HubEvent[] {
    const rows = this.db
      .query(
        'SELECT id, type, payload_json, created_at FROM events WHERE id > ? ORDER BY id ASC LIMIT ?',
      )
      .all(id, limit) as Array<{
      id: number;
      type: string;
      payload_json: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      payload: safeParse(r.payload_json),
      createdAt: r.created_at,
    }));
  }

  subscribe(listener: (ev: HubEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
