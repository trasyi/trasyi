package app.trasyi.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class OutboxTest {
    private fun pt(ts: Long, lat: Double = 35.9, lng: Double = 139.6, acc: Double? = 10.0) =
        LocationPoint(lat, lng, acc, ts)

    @Test fun validateRejectsOutOfRangeAndFuture() {
        val now = 1_000_000L
        assertNull(OutboxPolicy.validatePoint(pt(now), now))
        assertNotNull(OutboxPolicy.validatePoint(pt(now, lat = 91.0), now))
        assertNotNull(OutboxPolicy.validatePoint(pt(now, lng = -181.0), now))
        assertNotNull(OutboxPolicy.validatePoint(pt(now, acc = -1.0), now))
        assertNotNull(OutboxPolicy.validatePoint(pt(now + 6 * 60_000), now))
        assertNull(OutboxPolicy.validatePoint(pt(now + 4 * 60_000), now))
        assertNotNull(OutboxPolicy.validatePoint(pt(0), now))
    }

    @Test fun nextBatchOldestFirstCapped() {
        val queue = (1..150).map { pt(it * 1000L) }.reversed()
        val batch = OutboxPolicy.nextBatch(queue)
        assertEquals(100, batch.size)
        assertEquals(1000L, batch.first().ts)
        assertEquals(100_000L, batch.last().ts)
    }

    @Test fun ackAllStoredDeletesWholeBatch() {
        val sent = listOf(pt(1), pt(2), pt(3))
        val resp = LocationsBatchResponse(stored = 3, duplicates = 0, ack = BatchAck(3))
        assertEquals(sent, OutboxPolicy.ackedPoints(sent, resp))
    }

    @Test fun ackAllDuplicatesDeletesWholeBatchDespiteNullLastTs() {
        val sent = listOf(pt(1), pt(2))
        val resp = LocationsBatchResponse(stored = 0, duplicates = 2, ack = BatchAck(null))
        assertEquals(sent, OutboxPolicy.ackedPoints(sent, resp))
    }

    @Test fun ackPartialDeletesOnlyCovered() {
        val sent = listOf(pt(1), pt(2), pt(3), pt(4))
        val resp = LocationsBatchResponse(stored = 2, duplicates = 0, ack = BatchAck(2))
        assertEquals(listOf(pt(1), pt(2)), OutboxPolicy.ackedPoints(sent, resp))
    }

    @Test fun ackNoCoverageDeletesNothing() {
        val sent = listOf(pt(1))
        val resp = LocationsBatchResponse(stored = 0, duplicates = 0, ack = BatchAck(null))
        assertTrue(OutboxPolicy.ackedPoints(sent, resp).isEmpty())
    }

    @Test fun retentionDropsOldAndOverflow() {
        val now = 10L * 24 * 3600 * 1000
        val old = pt(now - OutboxPolicy.MAX_AGE_MS - 1)
        val fresh = (0 until OutboxPolicy.MAX_POINTS + 5).map { pt(now - it * 1000L) }
        val kept = OutboxPolicy.applyRetention(fresh + old, now)
        assertEquals(OutboxPolicy.MAX_POINTS, kept.size)
        assertFalse(kept.contains(old))
        assertEquals(now, kept.last().ts)
    }

    @Test fun backoffGrowsCapsAndHonorsRetryAfter() {
        val rnd = Random(42)
        val first = Backoff.delayMs(0, rnd)
        assertTrue(first in 1000..2000)
        val late = Backoff.delayMs(20, rnd)
        assertTrue(late in Backoff.MAX_MS / 2..Backoff.MAX_MS)
        assertEquals(30_000L, Backoff.delayMs(0, rnd, retryAfterMs = 30_000))
        assertEquals(Backoff.MAX_MS, Backoff.delayMs(0, rnd, retryAfterMs = 999_999_999))
    }

    @Test fun samplingPolicy() {
        val base = pt(100_000)
        assertTrue(SamplingPolicy.accept(null, base, null))
        // ----------------------------------
        // Moved >=50 m: accept even if soon.
        // ----------------------------------
        assertTrue(SamplingPolicy.accept(base, pt(105_000), 60.0))
        // ---------------------------------------------
        // Barely moved and heartbeat not reached: drop.
        // ---------------------------------------------
        assertFalse(SamplingPolicy.accept(base, pt(130_000), 10.0))
        // -----------------------------------------
        // Heartbeat: accept regardless of distance.
        // -----------------------------------------
        assertTrue(SamplingPolicy.accept(base, pt(161_000), 0.0))
        // ------------------------------------------------
        // Poor accuracy dropped while a recent fix exists.
        // ------------------------------------------------
        assertFalse(SamplingPolicy.accept(base, pt(130_000, acc = 500.0), 100.0))
        // ------------------------------------------------
        // Poor accuracy accepted when nothing for a while.
        // ------------------------------------------------
        assertTrue(SamplingPolicy.accept(base, pt(200_000, acc = 500.0), 100.0))
        // -----------------------------------------------
        // Poor accuracy as the very first fix is dropped.
        // -----------------------------------------------
        assertFalse(SamplingPolicy.accept(null, pt(100_000, acc = 500.0), null))
    }
}
