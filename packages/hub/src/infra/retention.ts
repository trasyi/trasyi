import type { Db } from './db.ts';

// ------------------------------------------------------------
// Retention (minimum-keeping defaults). Runs automatically on a timer;
// the admin endpoint defaults to dry-run. Periods follow the previous
// system's decisions, extended to events/audit/tokens which previously
// accumulated without bound.
// ------------------------------------------------------------
export interface RetentionReport {
  dryRun: boolean;
  deleted: Record<string, number>;
}

const DAY = 24 * 3600 * 1000;

export function runRetention(db: Db, opts: { dryRun: boolean; now?: number }): RetentionReport {
  const now = opts.now ?? Date.now();
  const deleted: Record<string, number> = {};
  const jobs: Array<{ name: string; countSql: string; deleteSql: string; params: number[] }> = [
    {
      name: 'locationsWorking',
      countSql: 'SELECT COUNT(*) AS n FROM locations WHERE ts < ?',
      deleteSql: 'DELETE FROM locations WHERE ts < ?',
      params: [now - 30 * DAY],
    },
    {
      name: 'locationsFull',
      countSql: 'SELECT COUNT(*) AS n FROM locations_full WHERE ts < ?',
      deleteSql: 'DELETE FROM locations_full WHERE ts < ?',
      params: [now - 90 * DAY],
    },
    {
      name: 'announcements',
      countSql: 'SELECT COUNT(*) AS n FROM announcements WHERE recorded_at < ?',
      deleteSql: 'DELETE FROM announcements WHERE recorded_at < ?',
      params: [now - 365 * DAY],
    },
    {
      name: 'idempotency',
      countSql: 'SELECT COUNT(*) AS n FROM idempotency WHERE expires_at <= ?',
      deleteSql: 'DELETE FROM idempotency WHERE expires_at <= ?',
      params: [now],
    },
    {
      name: 'accessTokens',
      countSql:
        'SELECT COUNT(*) AS n FROM access_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL',
      deleteSql: 'DELETE FROM access_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL',
      params: [now],
    },
    {
      // ------------------------------------------------------------
      // Rotated refresh tokens are kept until expiry so reuse stays detectable.
      // ------------------------------------------------------------
      name: 'refreshTokens',
      countSql: 'SELECT COUNT(*) AS n FROM refresh_tokens WHERE expires_at <= ?',
      deleteSql: 'DELETE FROM refresh_tokens WHERE expires_at <= ?',
      params: [now],
    },
    {
      name: 'shareTokens',
      countSql:
        'SELECT COUNT(*) AS n FROM share_tokens WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at < ?)',
      deleteSql:
        'DELETE FROM share_tokens WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at < ?)',
      params: [now - 30 * DAY, now - 30 * DAY],
    },
    {
      name: 'events',
      countSql: 'SELECT COUNT(*) AS n FROM events WHERE created_at < ?',
      deleteSql: 'DELETE FROM events WHERE created_at < ?',
      params: [now - 30 * DAY],
    },
    {
      name: 'auditLog',
      countSql: 'SELECT COUNT(*) AS n FROM audit_log WHERE created_at < ?',
      deleteSql: 'DELETE FROM audit_log WHERE created_at < ?',
      params: [now - 365 * DAY],
    },
    {
      name: 'linkageEvents',
      countSql: 'SELECT COUNT(*) AS n FROM linkage_events WHERE received_at < ?',
      deleteSql: 'DELETE FROM linkage_events WHERE received_at < ?',
      params: [now - 30 * DAY],
    },
    {
      name: 'riding',
      countSql: 'SELECT COUNT(*) AS n FROM riding WHERE expires_at <= ?',
      deleteSql: 'DELETE FROM riding WHERE expires_at <= ?',
      params: [now],
    },
  ];

  const run = () => {
    for (const job of jobs) {
      if (opts.dryRun) {
        deleted[job.name] = (db.query(job.countSql).get(...job.params) as { n: number }).n;
      } else {
        deleted[job.name] = db.query(job.deleteSql).run(...job.params).changes;
      }
    }
    // ---------------------------------------------------------
    // Working locations also capped at the newest 1,000 points.
    // ---------------------------------------------------------
    const capCount = (db.query('SELECT COUNT(*) AS n FROM locations').get() as { n: number }).n;
    const excess = Math.max(0, capCount - (opts.dryRun ? 1000 : 1000));
    if (opts.dryRun) {
      deleted.locationsWorkingCap = excess;
    } else if (excess > 0) {
      deleted.locationsWorkingCap = db
        .query(
          'DELETE FROM locations WHERE id IN (SELECT id FROM locations ORDER BY ts ASC LIMIT ?)',
        )
        .run(excess).changes;
    } else {
      deleted.locationsWorkingCap = 0;
    }
    // ----------------------------------------
    // Linkage events capped at the newest 200.
    // ----------------------------------------
    const linkageCount = (
      db.query('SELECT COUNT(*) AS n FROM linkage_events').get() as { n: number }
    ).n;
    const linkageExcess = Math.max(0, linkageCount - 200);
    if (opts.dryRun) {
      deleted.linkageCap = linkageExcess;
    } else if (linkageExcess > 0) {
      deleted.linkageCap = db
        .query(
          'DELETE FROM linkage_events WHERE rowid IN (SELECT rowid FROM linkage_events ORDER BY received_at ASC LIMIT ?)',
        )
        .run(linkageExcess).changes;
    } else {
      deleted.linkageCap = 0;
    }
  };

  if (opts.dryRun) run();
  else db.transaction(run)();
  return { dryRun: opts.dryRun, deleted };
}
