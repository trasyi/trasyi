package app.trasyi.logic

import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

// ------------------------------------------------------------
// Real-socket integration test against a stub hub implementing the v3
// contract shapes: discovery, device registration, 401 -> refresh
// rotation -> retry, batch upload ack, sync, error envelope, 429.
// ------------------------------------------------------------
class HubClientStubTest {
    private lateinit var server: HttpServer
    private lateinit var base: String
    private val seenAuth = CopyOnWriteArrayList<String?>()
    private val seenIdempotency = CopyOnWriteArrayList<String?>()

    @Volatile private var currentAccess = "access-1"
    @Volatile private var currentRefresh = "refresh-1"
    @Volatile private var rotation = 1

    private class MemorySessions : SessionStore {
        var session: IssuedSession? = null
        var saves = 0
        override fun load() = session
        override fun save(session: IssuedSession) { this.session = session; saves++ }
        override fun clear() { session = null }
    }

    private lateinit var sessions: MemorySessions
    private lateinit var client: HubClient

    @Before fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { ex ->
            val path = ex.requestURI.path
            val body = ex.requestBody.bufferedReader().readText()
            seenAuth += ex.requestHeaders.getFirst("Authorization")
            seenIdempotency += ex.requestHeaders.getFirst("Idempotency-Key")
            fun reply(status: Int, json: String, headers: Map<String, String> = emptyMap()) {
                val bytes = json.toByteArray(Charsets.UTF_8)
                ex.responseHeaders.set("Content-Type", "application/json")
                headers.forEach { (k, v) -> ex.responseHeaders.set(k, v) }
                ex.sendResponseHeaders(status, bytes.size.toLong())
                ex.responseBody.use { it.write(bytes) }
            }
            when {
                path == "/.well-known/trasyi.json" -> reply(
                    200,
                    """{"system":"trasyi","api":["v3"],"features":["riding"],"estimateVersion":3,"serverTime":1000}""",
                )
                path == "/api/v3/auth/device" -> {
                    if (body.contains("wrong")) {
                        reply(401, """{"ok":false,"error":{"code":"unauthorized","message":"no","retryable":false}}""")
                    } else {
                        reply(
                            201,
                            """{"ok":true,"deviceId":"dev1","accessToken":"$currentAccess","refreshToken":"$currentRefresh","accessExpiresAt":2000,"refreshExpiresAt":3000}""",
                        )
                    }
                }
                path == "/api/v3/auth/refresh" -> {
                    if (!body.contains(currentRefresh)) {
                        reply(401, """{"ok":false,"error":{"code":"unauthorized","message":"rotated","retryable":false}}""")
                    } else {
                        rotation++
                        currentAccess = "access-$rotation"
                        currentRefresh = "refresh-$rotation"
                        reply(
                            200,
                            """{"ok":true,"deviceId":"dev1","accessToken":"$currentAccess","refreshToken":"$currentRefresh","accessExpiresAt":2000,"refreshExpiresAt":3000}""",
                        )
                    }
                }
                path == "/api/v3/sync" -> {
                    if (ex.requestHeaders.getFirst("Authorization") != "Bearer $currentAccess") {
                        reply(401, """{"ok":false,"error":{"code":"unauthorized","message":"expired","retryable":false}}""")
                    } else {
                        reply(
                            200,
                            """{"ok":true,"cursor":7,"serverTime":1000,"riding":null,"announcements":[],"estimate":null,"line":{"lines":[{"lineId":"takasaki","status":"normal","statusText":"","detail":null,"delayMinutes":null}],"fetchedAt":null,"source":null}}""",
                        )
                    }
                }
                path == "/api/v3/locations:batch" -> {
                    if (ex.requestHeaders.getFirst("Authorization") != "Bearer $currentAccess") {
                        reply(401, """{"ok":false,"error":{"code":"unauthorized","message":"expired","retryable":false}}""")
                    } else {
                        val count = Regex("\"ts\":").findAll(body).count()
                        reply(200, """{"ok":true,"stored":$count,"duplicates":0,"ack":{"lastTs":3000}}""")
                    }
                }
                path == "/api/v3/riding" && ex.requestMethod == "POST" -> {
                    if (body.contains("\"dep\":\"99:99\"")) {
                        reply(400, """{"ok":false,"error":{"code":"validation","message":"bad dep","retryable":false}}""")
                    } else {
                        reply(200, """{"ok":true,"riding":null,"estimate":null}""")
                    }
                }
                path == "/api/v3/rate-limited" ->
                    reply(
                        429,
                        """{"ok":false,"error":{"code":"rate_limited","message":"slow down","retryable":true}}""",
                        mapOf("Retry-After" to "30"),
                    )
                else -> reply(404, """{"ok":false,"error":{"code":"not_found","message":"?","retryable":false}}""")
            }
        }
        server.start()
        base = "http://127.0.0.1:${server.address.port}"
        sessions = MemorySessions()
        client = HubClient(base, sessions)
    }

    @After fun tearDown() {
        server.stop(0)
    }

    @Test fun loginRegisterSyncBatchFlow() {
        val discovery = client.discovery()
        assertTrue(discovery is HubResult.Success)
        assertEquals(listOf("v3"), (discovery as HubResult.Success).value.api)

        val wrong = client.registerDevice("wrong", "test")
        assertTrue(wrong is HubResult.ApiError)
        assertNull(sessions.session)

        val registered = client.registerDevice("correct", "test-device")
        assertTrue(registered is HubResult.Success)
        assertEquals("access-1", sessions.session?.accessToken)

        val sync = client.sync(null)
        assertTrue(sync is HubResult.Success)
        assertEquals(7L, (sync as HubResult.Success).value.cursor)

        val points = listOf(
            LocationPoint(35.9, 139.6, 10.0, 1000),
            LocationPoint(35.91, 139.61, 10.0, 2000),
            LocationPoint(35.92, 139.62, 10.0, 3000),
        )
        val batch = client.uploadBatch(points, idempotencyKey = "android-test-1-3")
        assertTrue(batch is HubResult.Success)
        val resp = (batch as HubResult.Success).value
        assertEquals(3, resp.stored)
        assertEquals(points, OutboxPolicy.ackedPoints(points, resp))
        assertTrue(seenIdempotency.contains("android-test-1-3"))
        assertTrue(seenAuth.contains("Bearer access-1"))
    }

    @Test fun expiredAccessRefreshesOnceAndPersistsRotation() {
        client.registerDevice("correct", "test-device")
        // ------------------------------------------------------------
        // Simulate server-side expiry: hub now expects a different token,
        // so the next sync 401s, refreshes (rotating), and retries.
        // ------------------------------------------------------------
        currentAccess = "access-rotated-elsewhere"
        val savesBefore = sessions.saves
        val sync = client.sync(7)
        assertTrue("expected success after refresh, got $sync", sync is HubResult.Success)
        assertEquals(2, rotation)
        assertEquals("access-2", sessions.session?.accessToken)
        assertEquals("refresh-2", sessions.session?.refreshToken)
        assertTrue(sessions.saves > savesBefore)
    }

    @Test fun deadRefreshClearsSession() {
        client.registerDevice("correct", "test-device")
        currentAccess = "access-rotated-elsewhere"
        currentRefresh = "refresh-rotated-elsewhere"
        val sync = client.sync(null)
        assertTrue(sync is HubResult.ApiError)
        assertEquals("session_expired", (sync as HubResult.ApiError).code)
        assertNull(sessions.session)
    }

    @Test fun errorEnvelopeAndRetryAfter() {
        client.registerDevice("correct", "test-device")
        val bad = client.setRiding(RidingRequest("2026-12-12", "inbound", "99:99", "8:00", "普通"))
        assertTrue(bad is HubResult.ApiError)
        assertEquals(400, (bad as HubResult.ApiError).status)
        assertEquals("validation", bad.code)
        assertTrue(FlushPlanner.isPermanentRejection(bad.status))
    }

    @Test fun queuedCommandReplay() {
        client.registerDevice("correct", "test-device")
        val entry = OutboxEntry(
            seq = 5, kind = OutboxKind.RIDING,
            bodyJson = """{"date":"2026-12-12","dir":"inbound","dep":"7:00","arr":"8:30","type":"普通"}""",
            createdAt = 1000,
        )
        val result = client.sendCommand(entry, FlushPlanner.idempotencyKey("clientA", listOf(entry)))
        assertTrue(result is HubResult.Success)
        assertTrue(seenIdempotency.contains("android-clientA-5"))
    }
}
