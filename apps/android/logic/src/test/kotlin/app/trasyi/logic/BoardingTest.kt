package app.trasyi.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class BoardingTest {
    private fun sampleData(): LineData {
        val stations = listOf(
            Station("大宮", 0.0, 35.9, 139.6),
            Station("上尾", 8.2, 35.97, 139.58),
            Station("熊谷", 34.4, 36.14, 139.39),
            Station("高崎", 74.7, 36.32, 139.01),
        )
        return LineData(
            line = LineInfo("takasaki", "高崎線", 74.7),
            stations = stations,
            stopPatterns = mapOf(
                "local" to listOf("大宮", "上尾", "熊谷", "高崎"),
                "urban" to listOf("大宮", "熊谷", "高崎"),
            ),
            timetable = listOf(
                TimetableTrain(
                    "inbound", "7:00", "8:30",
                    listOf(
                        TimetableStop("大宮", 420.0), TimetableStop("上尾", 432.0),
                        TimetableStop("熊谷", 465.0), TimetableStop("高崎", 510.0),
                    ),
                ),
                TimetableTrain(
                    "inbound", "7:10", "8:20",
                    listOf(
                        TimetableStop("大宮", 430.0), TimetableStop("熊谷", 460.0),
                        TimetableStop("高崎", 500.0),
                    ),
                ),
                TimetableTrain(
                    "outbound", "7:05", "8:35",
                    listOf(
                        TimetableStop("高崎", 425.0), TimetableStop("熊谷", 470.0),
                        TimetableStop("上尾", 503.0), TimetableStop("大宮", 515.0),
                    ),
                ),
            ),
        )
    }

    @Test fun directionSemantics() {
        val data = sampleData()
        assertEquals("inbound", directionFor(data, "大宮", "高崎"))
        assertEquals("outbound", directionFor(data, "高崎", "大宮"))
        assertNull(directionFor(data, "大宮", "大宮"))
        assertNull(directionFor(data, "大宮", "存在しない駅"))
    }

    @Test fun choicesFilterDirectionStopsAndTime() {
        val data = sampleData()
        // ------------------------------------------------------------
        // At 7:05 from 上尾: only the 7:00 local stops there (grace window).
        // ------------------------------------------------------------
        val fromAgeo = boardingChoices(data, "上尾", "高崎", nowMinutesJst = 425.0)
        assertEquals(1, fromAgeo.size)
        assertEquals("普通", fromAgeo[0].typeLabel)
        // ---------------------------------------------
        // From 大宮 both inbound trains, soonest first.
        // ---------------------------------------------
        val fromOmiya = boardingChoices(data, "大宮", "熊谷", nowMinutesJst = 415.0)
        assertEquals(listOf(420.0, 430.0), fromOmiya.map { it.depMinutes })
        assertEquals("快速アーバン", fromOmiya[1].typeLabel)
        // ---------------------------
        // After last departure: none.
        // ---------------------------
        assertTrue(boardingChoices(data, "大宮", "高崎", nowMinutesJst = 600.0).isEmpty())
        // ------------------
        // Request shape.
        // ------------------
        val req = fromOmiya[0].toRequest("2026-12-12")
        assertEquals(RidingRequest("2026-12-12", "inbound", "7:00", "7:45", "普通"), req)
    }

    @Test fun timeParsing() {
        assertEquals(425, timeToMinutes("7:05"))
        assertEquals(1440 + 65, timeToMinutes("翌1:05"))
        assertNull(timeToMinutes("7:60"))
        assertNull(timeToMinutes("abc"))
        assertEquals("7:05", minutesToClock(425.0))
        assertEquals("1:05", minutesToClock(1505.0))
    }

    @Test fun bundledDatasetIsValidWhenPresent() {
        // ------------------------------------------------------------
        // In the monorepo, validate the real generated dataset. Skipped
        // (not failed) when tests run outside the repo layout.
        // ------------------------------------------------------------
        val candidates = listOf(
            File("../../packages/contracts/dist/line-data.json"),
            File("../../../packages/contracts/dist/line-data.json"),
            File(System.getProperty("user.dir"), "../../packages/contracts/dist/line-data.json"),
        )
        val file = candidates.firstOrNull { it.isFile } ?: return
        val data = parseLineData(file.readText())
        assertEquals(19, data.stations.size)
        // ------------------------------------------------------------
        // Bundled timetable is the labeled synthetic sample, never real data.
        // ------------------------------------------------------------
        assertTrue(data.timetableMeta.sample)
        assertTrue(data.timetableMeta.label.contains("サンプル"))
        assertTrue(data.timetable.isNotEmpty())
        assertEquals(emptyList<String>(), validateLineData(data))
        // --------------------------------------------------------
        // Every train gets a type label; boarding from 大宮 works.
        // --------------------------------------------------------
        val choices = boardingChoices(data, "大宮", "高崎", nowMinutesJst = 0.0, limit = 200)
        assertTrue(choices.isNotEmpty())
        assertTrue(choices.all { it.typeLabel.isNotEmpty() })
    }

    @Test fun estimateFormattingAndFreshness() {
        assertEquals("定刻どおり", delayLabel(0.0))
        assertEquals("約7分遅れ", delayLabel(6.6))
        assertEquals("遅れ不明", delayLabel(null))
        assertEquals("まもなく到着", etaLabel(0.2))
        assertEquals("あと約12分", etaLabel(12.0))
        val est = Estimate(gpsOnly = false, computedAt = 1_000_000)
        assertTrue(isEstimateFresh(est, 1_000_000 + 90_000))
        assertTrue(!isEstimateFresh(est, 1_000_000 + 90_001))
        assertEquals(
            "熊谷駅 停車中",
            positionLabel(EstimatePosition("gps", 34.4, atStation = "熊谷")),
        )
        assertEquals(
            "上尾 → 熊谷",
            positionLabel(EstimatePosition("gps", 20.0, from = "上尾", to = "熊谷")),
        )
    }

    @Test fun contractParsingToleratesUnknownFieldsRejectsGarbage() {
        val sync = ContractJson.decodeFromString(
            SyncPayload.serializer(),
            """{"ok":true,"cursor":5,"serverTime":123,"futureField":{"x":1},
               "riding":null,"announcements":[],"estimate":null,
               "line":{"lines":[{"lineId":"takasaki","status":"delay","statusText":"遅延","detail":null,"delayMinutes":7}],"fetchedAt":null,"source":null}}""",
        )
        assertEquals(5L, sync.cursor)
        assertEquals("delay", sync.line?.primary?.status)
        var threw = false
        try {
            ContractJson.decodeFromString(SyncPayload.serializer(), """{"cursor":"nope"}""")
        } catch (e: Exception) {
            threw = true
        }
        assertTrue(threw)
    }

    @Test fun flushPlannerBatchesLeadingLocationsOnly() {
        fun e(seq: Long, kind: OutboxKind) = OutboxEntry(seq, kind, "{}", seq)
        val queue = listOf(e(3, OutboxKind.LOC), e(1, OutboxKind.RIDING), e(2, OutboxKind.LOC))
        val step = FlushPlanner.plan(queue)
        assertTrue(step is FlushStep.Command)
        assertEquals(1L, (step as FlushStep.Command).entry.seq)

        val locs = (1..150).map { e(it.toLong(), OutboxKind.LOC) } + e(151, OutboxKind.ANNOUNCE)
        val batch = FlushPlanner.plan(locs) as FlushStep.LocationBatch
        assertEquals(100, batch.entries.size)
        assertEquals(1L, batch.entries.first().seq)

        assertEquals("android-clientA-1-100", FlushPlanner.idempotencyKey("clientA", batch.entries))
        assertEquals(
            "android-clientA-7",
            FlushPlanner.idempotencyKey("clientA", listOf(e(7, OutboxKind.RIDING))),
        )
        assertTrue(FlushPlanner.isPermanentRejection(400))
        assertTrue(FlushPlanner.isPermanentRejection(413))
        assertTrue(!FlushPlanner.isPermanentRejection(429))
        assertTrue(!FlushPlanner.isPermanentRejection(503))
    }
}
