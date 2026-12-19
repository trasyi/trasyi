import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { DeviceInfo, IssuedSession } from '@trasyi/contracts';
import { audit, type Db } from './db.ts';

export const ACCESS_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const WEB_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function scryptHash(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 32);
  return `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;
}

function scryptVerify(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1]!, 'hex');
  const expected = Buffer.from(parts[2]!, 'hex');
  const derived = scryptSync(password, salt, expected.length);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly bootstrapPassword: string | undefined,
  ) {
    // ------------------------------------------------------------
    // Bootstrap: if no password hash is stored yet and an initial password
    // was supplied via env, store its hash. The env value is never kept.
    // ------------------------------------------------------------
    if (bootstrapPassword && !this.storedHash()) {
      this.db
        .query(
          "INSERT INTO settings (key, value) VALUES ('password_hash', ?) ON CONFLICT(key) DO NOTHING",
        )
        .run(scryptHash(bootstrapPassword));
    }
  }

  private storedHash(): string | null {
    const row = this.db.query("SELECT value FROM settings WHERE key = 'password_hash'").get() as
      { value: string } | undefined;
    return row?.value ?? null;
  }

  get setupRequired(): boolean {
    return this.storedHash() === null;
  }

  checkPassword(candidate: string): boolean {
    const stored = this.storedHash();
    if (stored) return scryptVerify(candidate, stored);
    return false;
  }

  // ------------------------------------------------------------
  // Change password; revokes every session including the caller's.
  // ------------------------------------------------------------
  changePassword(current: string, next: string): boolean {
    if (!next || next.length < 8) return false;
    if (!this.checkPassword(current)) return false;
    const now = Date.now();
    this.db.transaction(() => {
      this.db
        .query(
          "INSERT INTO settings (key, value) VALUES ('password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(scryptHash(next));
      this.db.query('UPDATE access_tokens SET revoked_at = ? WHERE revoked_at IS NULL').run(now);
      this.db.query('UPDATE refresh_tokens SET revoked_at = ? WHERE revoked_at IS NULL').run(now);
      audit(this.db, 'auth.password_changed');
    })();
    return true;
  }

  private issueTokens(deviceId: string, familyId: string): IssuedSession {
    const now = Date.now();
    const accessToken = newToken();
    const refreshToken = newToken();
    const accessExpiresAt = now + ACCESS_TTL_MS;
    const refreshExpiresAt = now + REFRESH_TTL_MS;
    this.db
      .query(
        'INSERT INTO access_tokens (token_hash, device_id, family_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(hashToken(accessToken), deviceId, familyId, accessExpiresAt, now);
    this.db
      .query(
        'INSERT INTO refresh_tokens (token_hash, device_id, family_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(hashToken(refreshToken), deviceId, familyId, refreshExpiresAt, now);
    return { deviceId, accessToken, refreshToken, accessExpiresAt, refreshExpiresAt };
  }

  registerDevice(name: string, kind = 'device'): IssuedSession {
    const id = randomBytes(16).toString('hex');
    const now = Date.now();
    let issued!: IssuedSession;
    this.db.transaction(() => {
      this.db
        .query(
          'INSERT INTO devices (id, name, kind, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(id, name, kind, now, now);
      issued = this.issueTokens(id, randomBytes(16).toString('hex'));
      audit(this.db, 'auth.device_registered', { deviceId: id, kind });
    })();
    return issued;
  }

  // ------------------------------------------------------------
  // Web session: a device row plus a long-lived access token that the hub
  // only ever sends as an httpOnly cookie (never exposed to page JS).
  // ------------------------------------------------------------
  createWebSession(name: string): { deviceId: string; cookieToken: string; expiresAt: number } {
    const id = randomBytes(16).toString('hex');
    const now = Date.now();
    const cookieToken = newToken();
    const expiresAt = now + WEB_SESSION_TTL_MS;
    this.db.transaction(() => {
      this.db
        .query(
          "INSERT INTO devices (id, name, kind, created_at, last_seen_at) VALUES (?, ?, 'web', ?, ?)",
        )
        .run(id, name, now, now);
      this.db
        .query(
          'INSERT INTO access_tokens (token_hash, device_id, family_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(hashToken(cookieToken), id, randomBytes(16).toString('hex'), expiresAt, now);
      audit(this.db, 'auth.web_session_created', { deviceId: id });
    })();
    return { deviceId: id, cookieToken, expiresAt };
  }

  authenticate(token: string): { deviceId: string; kind: string } | null {
    const now = Date.now();
    const row = this.db
      .query(
        `SELECT a.device_id AS deviceId, a.expires_at AS expiresAt, a.revoked_at AS revokedAt,
                d.kind AS kind, d.revoked_at AS deviceRevokedAt
         FROM access_tokens a JOIN devices d ON d.id = a.device_id WHERE a.token_hash = ?`,
      )
      .get(hashToken(token)) as
      | {
          deviceId: string;
          expiresAt: number;
          revokedAt: number | null;
          kind: string;
          deviceRevokedAt: number | null;
        }
      | undefined;
    if (!row || row.revokedAt !== null || row.deviceRevokedAt !== null || row.expiresAt <= now)
      return null;
    this.db.query('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(now, row.deviceId);
    return { deviceId: row.deviceId, kind: row.kind };
  }

  // ------------------------------------------------------------
  // Refresh rotation with reuse detection: presenting an already-rotated
  // refresh token revokes the whole token family (theft signal).
  // ------------------------------------------------------------
  refresh(refreshToken: string): IssuedSession | null {
    const now = Date.now();
    const row = this.db
      .query(
        'SELECT device_id, family_id, expires_at, rotated_at, revoked_at FROM refresh_tokens WHERE token_hash = ?',
      )
      .get(hashToken(refreshToken)) as
      | {
          device_id: string;
          family_id: string;
          expires_at: number;
          rotated_at: number | null;
          revoked_at: number | null;
        }
      | undefined;
    if (!row || row.revoked_at !== null || row.expires_at <= now) return null;
    if (row.rotated_at !== null) {
      this.db.transaction(() => {
        this.db
          .query(
            'UPDATE access_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL',
          )
          .run(now, row.family_id);
        this.db
          .query(
            'UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL',
          )
          .run(now, row.family_id);
        audit(this.db, 'auth.refresh_reuse_detected', { deviceId: row.device_id });
      })();
      return null;
    }
    const device = this.db
      .query('SELECT revoked_at FROM devices WHERE id = ?')
      .get(row.device_id) as { revoked_at: number | null } | undefined;
    if (!device || device.revoked_at !== null) return null;
    let issued!: IssuedSession;
    this.db.transaction(() => {
      this.db
        .query('UPDATE refresh_tokens SET rotated_at = ? WHERE token_hash = ?')
        .run(now, hashToken(refreshToken));
      issued = this.issueTokens(row.device_id, row.family_id);
    })();
    return issued;
  }

  listDevices(): DeviceInfo[] {
    const rows = this.db
      .query(
        'SELECT id, name, kind, created_at, last_seen_at, revoked_at FROM devices ORDER BY created_at ASC',
      )
      .all() as Array<{
      id: string;
      name: string;
      kind: string;
      created_at: number;
      last_seen_at: number | null;
      revoked_at: number | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      createdAt: r.created_at,
      lastUsedAt: r.last_seen_at,
      revokedAt: r.revoked_at,
    }));
  }

  revokeDevice(id: string): boolean {
    const now = Date.now();
    let changed = false;
    this.db.transaction(() => {
      const res = this.db
        .query('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
        .run(now, id);
      changed = res.changes > 0;
      if (changed) {
        this.db
          .query(
            'UPDATE access_tokens SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL',
          )
          .run(now, id);
        this.db
          .query(
            'UPDATE refresh_tokens SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL',
          )
          .run(now, id);
        audit(this.db, 'auth.device_revoked', { deviceId: id });
      }
    })();
    return changed;
  }
}

export interface ShareLinkInfo {
  id: string;
  label: string | null;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

export class ShareService {
  constructor(private readonly db: Db) {}

  issue(days: number, label: string | null): { id: string; token: string; expiresAt: number } {
    const id = randomBytes(8).toString('hex');
    const token = newToken();
    const now = Date.now();
    const expiresAt = now + days * 24 * 60 * 60 * 1000;
    this.db.transaction(() => {
      this.db
        .query(
          "INSERT INTO share_tokens (id, token_hash, scope, label, created_at, expires_at) VALUES (?, ?, 'read', ?, ?, ?)",
        )
        .run(id, hashToken(token), label, now, expiresAt);
      audit(this.db, 'share.issued', { shareId: id, expiresAt });
    })();
    return { id, token, expiresAt };
  }

  verify(token: string): boolean {
    const now = Date.now();
    const row = this.db
      .query('SELECT id, expires_at, revoked_at FROM share_tokens WHERE token_hash = ?')
      .get(hashToken(token)) as
      { id: string; expires_at: number; revoked_at: number | null } | undefined;
    if (!row || row.revoked_at !== null || row.expires_at <= now) return false;
    this.db.query('UPDATE share_tokens SET last_used_at = ? WHERE id = ?').run(now, row.id);
    return true;
  }

  list(): ShareLinkInfo[] {
    const rows = this.db
      .query(
        'SELECT id, label, created_at, expires_at, revoked_at, last_used_at FROM share_tokens ORDER BY created_at DESC',
      )
      .all() as Array<{
      id: string;
      label: string | null;
      created_at: number;
      expires_at: number;
      revoked_at: number | null;
      last_used_at: number | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      lastUsedAt: r.last_used_at,
    }));
  }

  revoke(id: string): boolean {
    const now = Date.now();
    let changed = false;
    this.db.transaction(() => {
      const res = this.db
        .query('UPDATE share_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
        .run(now, id);
      changed = res.changes > 0;
      if (changed) audit(this.db, 'share.revoked', { shareId: id });
    })();
    return changed;
  }
}
