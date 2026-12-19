package app.trasyi.logic

import kotlinx.serialization.encodeToString
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

// ------------------------------------------------------------
// v3 hub client. Transport is pluggable for tests; the default is
// HttpURLConnection (no third-party HTTP stack). Tokens and coordinates
// are never logged. Refresh rotation: the newest pair is persisted via
// [SessionStore.save] before it is used, because reusing an old refresh
// token revokes the whole family (docs/CLIENT_CONTRACT.md).
// ------------------------------------------------------------
interface SessionStore {
    fun load(): IssuedSession?
    fun save(session: IssuedSession)
    fun clear()
}

data class HttpRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val body: String? = null,
)

data class HttpResponse(
    val status: Int,
    val headers: Map<String, String> = emptyMap(),
    val body: String = "",
)

fun interface HttpTransport {
    @Throws(IOException::class)
    fun execute(request: HttpRequest): HttpResponse
}

class UrlConnectionTransport(
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 15_000,
) : HttpTransport {
    override fun execute(request: HttpRequest): HttpResponse {
        val conn = URL(request.url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = request.method
            conn.connectTimeout = connectTimeoutMs
            conn.readTimeout = readTimeoutMs
            conn.instanceFollowRedirects = false
            for ((k, v) in request.headers) conn.setRequestProperty(k, v)
            if (request.body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(request.body.toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val headers = conn.headerFields
                .filterKeys { it != null }
                .mapKeys { it.key.lowercase() }
                .mapValues { it.value.firstOrNull() ?: "" }
            return HttpResponse(status, headers, body)
        } finally {
            conn.disconnect()
        }
    }
}

sealed interface HubResult<out T> {
    data class Success<T>(val value: T) : HubResult<T>

    // ------------------------------------------------------------
    // Hub answered with an error envelope (or an unparseable error body).
    // ------------------------------------------------------------
    data class ApiError(
        val status: Int,
        val code: String,
        val message: String,
        val retryable: Boolean,
        val retryAfterMs: Long? = null,
    ) : HubResult<Nothing>

    // -----------------------------------------------------------
    // No usable answer: offline, timeout, malformed success body.
    // -----------------------------------------------------------
    data class NetworkError(val message: String) : HubResult<Nothing>
}

class HubClient(
    private val baseUrl: String,
    private val sessions: SessionStore,
    private val transport: HttpTransport = UrlConnectionTransport(),
) {
    fun discovery(): HubResult<Discovery> =
        request("GET", "/.well-known/trasyi.json", auth = false) {
            ContractJson.decodeFromString(Discovery.serializer(), it)
        }

    // ------------------------------------------------------------
    // Password is used only here and never stored. Persists the session.
    // ------------------------------------------------------------
    fun registerDevice(password: String, deviceName: String): HubResult<IssuedSession> {
        val body = ContractJson.encodeToString(DeviceRegisterRequest(password, deviceName))
        val result = request("POST", "/api/v3/auth/device", body, auth = false) {
            ContractJson.decodeFromString(IssuedSession.serializer(), it)
        }
        if (result is HubResult.Success) sessions.save(result.value)
        return result
    }

    fun logout(): HubResult<Unit> {
        val result = request("POST", "/api/v3/auth/logout", "{}", auth = true) { }
        sessions.clear()
        return result
    }

    fun timetable(): HubResult<TimetableResponse> =
        request("GET", "/api/v3/timetable", auth = true) {
            ContractJson.decodeFromString(TimetableResponse.serializer(), it)
        }

    fun odpt(): HubResult<OdptResponse> =
        request("GET", "/api/v3/linkage/odpt", auth = true) {
            ContractJson.decodeFromString(OdptResponse.serializer(), it)
        }

    fun sync(cursor: Long?): HubResult<SyncPayload> {
        val path = if (cursor == null) "/api/v3/sync" else "/api/v3/sync?since=$cursor"
        return request("GET", path, auth = true) {
            ContractJson.decodeFromString(SyncPayload.serializer(), it)
        }
    }

    fun setRiding(req: RidingRequest): HubResult<RidingResponse> =
        request(
            "POST", "/api/v3/riding", ContractJson.encodeToString(req), auth = true,
            extraHeaders = mapOf("Idempotency-Key" to UUID.randomUUID().toString()),
        ) { ContractJson.decodeFromString(RidingResponse.serializer(), it) }

    fun clearRiding(): HubResult<RidingResponse> =
        request("DELETE", "/api/v3/riding", auth = true) {
            ContractJson.decodeFromString(RidingResponse.serializer(), it)
        }

    fun announce(req: AnnouncementRequest): HubResult<RidingResponse> =
        request("POST", "/api/v3/riding/announcements", ContractJson.encodeToString(req), auth = true) {
            ContractJson.decodeFromString(RidingResponse.serializer(), it)
        }

    fun setGpsOnly(point: LocationPoint): HubResult<RidingResponse> =
        request(
            "POST", "/api/v3/riding/gps",
            ContractJson.encodeToString(GpsOnlyRequest(point.lat, point.lng, point.acc, point.ts)),
            auth = true,
        ) { ContractJson.decodeFromString(RidingResponse.serializer(), it) }

    // ------------------------------------------------------------
    // Upload one outbox batch. A fresh idempotency key per distinct batch;
    // callers retrying the *same* batch after a network error should pass
    // the same [idempotencyKey] so the hub replays instead of duplicating.
    // ------------------------------------------------------------
    fun uploadBatch(
        points: List<LocationPoint>,
        idempotencyKey: String = UUID.randomUUID().toString(),
    ): HubResult<LocationsBatchResponse> {
        require(points.isNotEmpty() && points.size <= OutboxPolicy.MAX_BATCH) {
            "batch must be 1..${OutboxPolicy.MAX_BATCH} points"
        }
        return request(
            "POST", "/api/v3/locations:batch",
            ContractJson.encodeToString(LocationsBatchRequest(points)), auth = true,
            extraHeaders = mapOf("Idempotency-Key" to idempotencyKey),
        ) { ContractJson.decodeFromString(LocationsBatchResponse.serializer(), it) }
    }

    // ------------------------------------------------------------
    // Replay one queued command entry (offline outbox). The stored body is
    // the exact request JSON captured when the user acted.
    // ------------------------------------------------------------
    fun sendCommand(entry: OutboxEntry, idempotencyKey: String): HubResult<RidingResponse> {
        val headers = mapOf("Idempotency-Key" to idempotencyKey)
        return when (entry.kind) {
            OutboxKind.RIDING -> request("POST", "/api/v3/riding", entry.bodyJson, auth = true, headers) {
                ContractJson.decodeFromString(RidingResponse.serializer(), it)
            }
            OutboxKind.ANNOUNCE -> request(
                "POST", "/api/v3/riding/announcements", entry.bodyJson, auth = true, headers,
            ) { ContractJson.decodeFromString(RidingResponse.serializer(), it) }
            OutboxKind.CLEAR_RIDING -> request("DELETE", "/api/v3/riding", auth = true, extraHeaders = headers) {
                ContractJson.decodeFromString(RidingResponse.serializer(), it)
            }
            OutboxKind.GPS_ONLY -> request("POST", "/api/v3/riding/gps", entry.bodyJson, auth = true, headers) {
                ContractJson.decodeFromString(RidingResponse.serializer(), it)
            }
            OutboxKind.LOC -> HubResult.ApiError(400, "validation", "loc entries use uploadBatch", false)
        }
    }

    // ------------------
    // internals
    // ------------------

    private fun <T> request(
        method: String,
        path: String,
        body: String? = null,
        auth: Boolean,
        extraHeaders: Map<String, String> = emptyMap(),
        parse: (String) -> T,
    ): HubResult<T> {
        val first = rawRequest(method, path, body, auth, extraHeaders)
        val response = when (first) {
            is RawOutcome.Failed -> return first.error
            is RawOutcome.Answered -> first.response
        }
        if (auth && response.status == 401) {
            // --------------------------------------
            // One refresh + one retry, per contract.
            // --------------------------------------
            when (val refreshed = refreshSession()) {
                is HubResult.Success -> {
                    val second = rawRequest(method, path, body, auth = true, extraHeaders)
                    return when (second) {
                        is RawOutcome.Failed -> second.error
                        is RawOutcome.Answered -> decode(second.response, parse)
                    }
                }
                is HubResult.ApiError -> return refreshed.copy(
                    code = if (refreshed.status == 401) "session_expired" else refreshed.code,
                )
                is HubResult.NetworkError -> return refreshed
            }
        }
        return decode(response, parse)
    }

    private sealed interface RawOutcome {
        data class Answered(val response: HttpResponse) : RawOutcome
        data class Failed(val error: HubResult<Nothing>) : RawOutcome
    }

    private fun rawRequest(
        method: String,
        path: String,
        body: String?,
        auth: Boolean,
        extraHeaders: Map<String, String>,
    ): RawOutcome {
        val headers = mutableMapOf("Accept" to "application/json")
        headers.putAll(extraHeaders)
        if (auth) {
            val session = sessions.load()
                ?: return RawOutcome.Failed(
                    HubResult.ApiError(401, "session_expired", "ログインが必要です", retryable = false),
                )
            headers["Authorization"] = "Bearer " + session.accessToken
        }
        return try {
            RawOutcome.Answered(transport.execute(HttpRequest(method, baseUrl + path, headers, body)))
        } catch (e: IOException) {
            RawOutcome.Failed(HubResult.NetworkError(e.message ?: "network error"))
        }
    }

    private fun refreshSession(): HubResult<IssuedSession> {
        val current = sessions.load()
            ?: return HubResult.ApiError(401, "session_expired", "ログインが必要です", retryable = false)
        val body = ContractJson.encodeToString(RefreshRequest(current.refreshToken))
        val outcome = rawRequest("POST", "/api/v3/auth/refresh", body, auth = false, emptyMap())
        val response = when (outcome) {
            is RawOutcome.Failed -> return outcome.error
            is RawOutcome.Answered -> outcome.response
        }
        val decoded = decode(response) {
            ContractJson.decodeFromString(IssuedSession.serializer(), it)
        }
        // ------------------------------------------------------------
        // Persist the rotated pair before anyone uses it. On a definitive
        // 401 the family is gone; clear so the UI returns to login.
        // ------------------------------------------------------------
        if (decoded is HubResult.Success) sessions.save(decoded.value)
        if (decoded is HubResult.ApiError && decoded.status == 401) sessions.clear()
        return decoded
    }

    private fun <T> decode(response: HttpResponse, parse: (String) -> T): HubResult<T> {
        if (response.status in 200..299) {
            return try {
                HubResult.Success(parse(response.body))
            } catch (e: Exception) {
                HubResult.NetworkError("応答の解析に失敗しました: ${e.message}")
            }
        }
        val retryAfterMs = response.headers["retry-after"]?.toLongOrNull()?.times(1000)
        val envelope = try {
            ContractJson.decodeFromString(ApiErrorEnvelope.serializer(), response.body)
        } catch (e: Exception) {
            null
        }
        return if (envelope != null) {
            HubResult.ApiError(
                response.status, envelope.error.code, envelope.error.message,
                envelope.error.retryable, retryAfterMs,
            )
        } else {
            HubResult.ApiError(
                response.status, "http_${response.status}", "HTTP ${response.status}",
                retryable = response.status >= 500 || response.status == 429,
                retryAfterMs = retryAfterMs,
            )
        }
    }
}
