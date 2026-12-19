package app.trasyi.logic

import kotlin.math.min
import kotlin.math.pow
import kotlin.random.Random

// ------------------------------------------------------------
// Durable location outbox policy (pure logic; storage lives in the app).
//
// Contract rules (docs/CLIENT_CONTRACT.md):
// - batches of 1..100 points, one fresh Idempotency-Key per distinct batch;
// - only `stored` points were persisted — remove only ack-covered points,
// duplicates are safe to drop;
// - future timestamps (>5 min skew) or out-of-range coordinates reject the
// whole batch, so validate locally and never enqueue invalid points.
//
// On-device retention is minimal: points older than [MAX_AGE_MS] or beyond
// [MAX_POINTS] are dropped (oldest first) rather than accumulating a
// location history on the phone.
// ------------------------------------------------------------
object OutboxPolicy {
    const val MAX_BATCH = 100
    const val MAX_POINTS = 2_000
    const val MAX_AGE_MS = 24L * 60 * 60 * 1000
    const val FUTURE_SKEW_MS = 5L * 60 * 1000

    // ------------------------------------------------------------
    // Returns a rejection reason, or null when the point may be enqueued.
    // ------------------------------------------------------------
    fun validatePoint(p: LocationPoint, nowMs: Long): String? = when {
        !p.lat.isFinite() || p.lat < -90.0 || p.lat > 90.0 -> "lat out of range"
        !p.lng.isFinite() || p.lng < -180.0 || p.lng > 180.0 -> "lng out of range"
        p.acc != null && (!p.acc.isFinite() || p.acc < 0.0 || p.acc > 100_000.0) -> "acc out of range"
        p.ts <= 0 -> "ts invalid"
        p.ts > nowMs + FUTURE_SKEW_MS -> "ts in future"
        else -> null
    }

    // ------------------------------------------------------------
    // Oldest-first batch of at most [MAX_BATCH] points, stable by ts.
    // ------------------------------------------------------------
    fun nextBatch(queue: List<LocationPoint>): List<LocationPoint> =
        queue.sortedBy { it.ts }.take(MAX_BATCH)

    // ------------------------------------------------------------
    // Points to delete after a successful batch response: everything the
    // ack covers (ts <= ack.lastTs) among the sent batch. Points enqueued
    // after the batch was taken are never deleted by this ack, even if
    // their ts is older (clock adjustments) — they get their own batch.
    // ------------------------------------------------------------
    fun ackedPoints(sent: List<LocationPoint>, response: LocationsBatchResponse): List<LocationPoint> {
        // ------------------------------------------------------------
        // Hub stores a batch transactionally: every point is either stored
        // or a duplicate (safe to drop). ack.lastTs is the newest *stored*
        // ts and is null when the whole batch was duplicates.
        // ------------------------------------------------------------
        if (response.stored + response.duplicates >= sent.size) return sent
        val lastTs = response.ack.lastTs ?: return emptyList()
        return sent.filter { it.ts <= lastTs }
    }

    // ------------------------------------------------------------
    // Apply retention caps; returns the surviving queue (oldest dropped).
    // ------------------------------------------------------------
    fun applyRetention(queue: List<LocationPoint>, nowMs: Long): List<LocationPoint> {
        val fresh = queue.filter { nowMs - it.ts <= MAX_AGE_MS }
        val sorted = fresh.sortedBy { it.ts }
        return if (sorted.size <= MAX_POINTS) sorted else sorted.takeLast(MAX_POINTS)
    }
}

// ------------------------------------------------------------
// Exponential backoff with full jitter for outbox flush / sync retries.
// ------------------------------------------------------------
object Backoff {
    const val BASE_MS = 2_000L
    const val MAX_MS = 5L * 60 * 1000

    fun delayMs(attempt: Int, random: Random = Random.Default, retryAfterMs: Long? = null): Long {
        if (retryAfterMs != null && retryAfterMs > 0) return min(retryAfterMs, MAX_MS)
        val exp = BASE_MS * 2.0.pow(min(attempt, 10).toDouble())
        val capped = min(exp, MAX_MS.toDouble()).toLong()
        // -------------------------------------------
        // Full jitter: uniform in [capped/2, capped].
        // -------------------------------------------
        return capped / 2 + random.nextLong(capped / 2 + 1)
    }
}

// ------------------------------------------------------------
// GPS sampling policy, carried over from the previous client
// (DenshaLogic.shouldSendLoc): enqueue the first fix, then a fix when it
// is >=50 m from the last enqueued point or >=60 s have passed
// (heartbeat). One deliberate improvement: fixes with accuracy worse
// than 100 m are dropped unless nothing better arrived for 60 s (the old
// client had no accuracy filter). The service requests updates every
// 5 s with no minimum distance so the heartbeat fix can actually arrive
// while stationary (the old 50 m OS-level minimum could starve it).
// ------------------------------------------------------------
object SamplingPolicy {
    const val REQUEST_INTERVAL_MS = 5_000L
    const val MIN_DISTANCE_M = 50.0
    const val HEARTBEAT_MS = 60_000L
    const val MAX_ACCURACY_M = 100.0

    fun accept(
        lastAccepted: LocationPoint?,
        candidate: LocationPoint,
        distanceFromLastM: Double?,
    ): Boolean {
        val acc = candidate.acc
        if (acc != null && acc > MAX_ACCURACY_M) {
            if (lastAccepted == null) return false
            if (candidate.ts - lastAccepted.ts < HEARTBEAT_MS) return false
        }
        if (lastAccepted == null) return true
        if (candidate.ts - lastAccepted.ts >= HEARTBEAT_MS) return true
        return (distanceFromLastM ?: 0.0) >= MIN_DISTANCE_M
    }
}
