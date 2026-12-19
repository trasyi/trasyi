package app.trasyi.logic

// ------------------------------------------------------------
// Unified offline outbox (carried over from the previous client): location
// points and riding commands share one ordered queue so offline actions
// replay in the order the user took them. Location points are stored as
// [LocationPoint] JSON, commands as their request JSON.
//
// Flush planning is pure: take the head entry; if it is a location point,
// batch it with the consecutive location points behind it (max 100);
// otherwise send the single command. Head-of-line blocking is deliberate
// (a riding-set must land before its announcements/locations).
// ------------------------------------------------------------
enum class OutboxKind(val wire: String) {
    LOC("loc"),
    RIDING("riding"),
    ANNOUNCE("ann"),
    CLEAR_RIDING("clear"),
    GPS_ONLY("gps"),
    ;

    companion object {
        fun fromWire(wire: String): OutboxKind? = entries.firstOrNull { it.wire == wire }
    }
}

data class OutboxEntry(
    val seq: Long,
    val kind: OutboxKind,
    val bodyJson: String,
    val createdAt: Long,
)

sealed interface FlushStep {
    data class LocationBatch(val entries: List<OutboxEntry>) : FlushStep
    data class Command(val entry: OutboxEntry) : FlushStep
}

object FlushPlanner {
    const val MAX_ENTRIES = 10_000

    fun plan(queue: List<OutboxEntry>): FlushStep? {
        val sorted = queue.sortedBy { it.seq }
        val head = sorted.firstOrNull() ?: return null
        if (head.kind != OutboxKind.LOC) return FlushStep.Command(head)
        val batch = sorted.takeWhile { it.kind == OutboxKind.LOC }.take(OutboxPolicy.MAX_BATCH)
        return FlushStep.LocationBatch(batch)
    }

    // ------------------------------------------------------------
    // Oldest-first eviction beyond the cap (never evict the head command silently in UI: caller reports count).
    // ------------------------------------------------------------
    fun evictOverflow(queue: List<OutboxEntry>): List<OutboxEntry> {
        val sorted = queue.sortedBy { it.seq }
        return if (sorted.size <= MAX_ENTRIES) sorted else sorted.takeLast(MAX_ENTRIES)
    }

    // ------------------------------------------------------------
    // Idempotency key stable across retries of the same entry/batch but
    // unique per install (clientId is a random UUID generated on first
    // run) and per seq (seq is never reused, even after the queue drains).
    // ------------------------------------------------------------
    fun idempotencyKey(clientId: String, entries: List<OutboxEntry>): String {
        require(entries.isNotEmpty())
        val first = entries.first().seq
        val last = entries.last().seq
        return if (first == last) "android-$clientId-$first" else "android-$clientId-$first-$last"
    }

    // ------------------------------------------------------------
    // Permanent rejections are dropped so one bad entry cannot block the queue forever.
    // ------------------------------------------------------------
    fun isPermanentRejection(status: Int): Boolean = status == 400 || status == 413
}
