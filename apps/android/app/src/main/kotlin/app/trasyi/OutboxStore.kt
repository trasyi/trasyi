package app.trasyi

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import app.trasyi.logic.FlushPlanner
import app.trasyi.logic.OutboxEntry
import app.trasyi.logic.OutboxKind
import app.trasyi.logic.OutboxPolicy

// ------------------------------------------------------------
// Durable unified outbox in SQLite (single table; Room/annotation
// processing would be overkill). seq uses AUTOINCREMENT so ids are never
// reused after the queue drains — idempotency keys stay unique.
// Location entries older than the retention window are pruned on enqueue
// so the phone does not accumulate a location history.
// ------------------------------------------------------------
class OutboxStore(context: Context) : SQLiteOpenHelper(context, DB_NAME, null, DB_VERSION) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE outbox (" +
                "seq INTEGER PRIMARY KEY AUTOINCREMENT, " +
                "kind TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL)",
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // --------------------------------------------------------
        // v1 only; future migrations must preserve queued entries.
        // --------------------------------------------------------
    }

    @Synchronized
    fun enqueue(kind: OutboxKind, bodyJson: String, nowMs: Long): OutboxEntry {
        val db = writableDatabase
        pruneLocked(db, nowMs)
        val values = ContentValues().apply {
            put("kind", kind.wire)
            put("body", bodyJson)
            put("created_at", nowMs)
        }
        val seq = db.insertOrThrow("outbox", null, values)
        evictOverflowLocked(db)
        return OutboxEntry(seq, kind, bodyJson, nowMs)
    }

    @Synchronized
    fun list(): List<OutboxEntry> {
        val result = mutableListOf<OutboxEntry>()
        readableDatabase.query(
            "outbox", arrayOf("seq", "kind", "body", "created_at"),
            null, null, null, null, "seq ASC",
        ).use { cursor ->
            while (cursor.moveToNext()) {
                val kind = OutboxKind.fromWire(cursor.getString(1)) ?: continue
                result += OutboxEntry(
                    seq = cursor.getLong(0),
                    kind = kind,
                    bodyJson = cursor.getString(2),
                    createdAt = cursor.getLong(3),
                )
            }
        }
        return result
    }

    @Synchronized
    fun delete(seqs: Collection<Long>) {
        if (seqs.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (seq in seqs) db.delete("outbox", "seq = ?", arrayOf(seq.toString()))
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun count(): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM outbox", null).use { cursor ->
            if (cursor.moveToFirst()) cursor.getInt(0) else 0
        }

    @Synchronized
    fun clear() {
        writableDatabase.delete("outbox", null, null)
    }

    private fun pruneLocked(db: SQLiteDatabase, nowMs: Long) {
        // ---------------------------------------------
        // Location points: minimal on-device retention.
        // ---------------------------------------------
        db.delete(
            "outbox", "kind = ? AND created_at < ?",
            arrayOf(OutboxKind.LOC.wire, (nowMs - OutboxPolicy.MAX_AGE_MS).toString()),
        )
    }

    private fun evictOverflowLocked(db: SQLiteDatabase) {
        val count = db.rawQuery("SELECT COUNT(*) FROM outbox", null).use { cursor ->
            if (cursor.moveToFirst()) cursor.getInt(0) else 0
        }
        val overflow = count - FlushPlanner.MAX_ENTRIES
        if (overflow > 0) {
            db.execSQL(
                "DELETE FROM outbox WHERE seq IN (SELECT seq FROM outbox ORDER BY seq ASC LIMIT ?)",
                arrayOf(overflow),
            )
        }
    }

    private companion object {
        const val DB_NAME = "trasyi-outbox.db"
        const val DB_VERSION = 1
    }
}
