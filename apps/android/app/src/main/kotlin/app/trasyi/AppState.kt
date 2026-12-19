package app.trasyi

import android.app.Application
import android.os.Build
import app.trasyi.logic.AnnouncementRequest
import app.trasyi.logic.Backoff
import app.trasyi.logic.BoardingChoice
import app.trasyi.logic.ContractJson
import app.trasyi.logic.FlushPlanner
import app.trasyi.logic.FlushStep
import app.trasyi.logic.GpsOnlyRequest
import app.trasyi.logic.HubClient
import app.trasyi.logic.HubResult
import app.trasyi.logic.HubUrlResult
import app.trasyi.logic.LineData
import app.trasyi.logic.LocationPoint
import app.trasyi.logic.OutboxEntry
import app.trasyi.logic.OutboxKind
import app.trasyi.logic.OutboxPolicy
import app.trasyi.logic.SyncPayload
import app.trasyi.logic.jstDateString
import app.trasyi.logic.parseLineData
import app.trasyi.logic.validateHubUrl
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString

data class UiState(
    val hubUrl: String = "",
    val allowCleartextLocal: Boolean = false,
    val deviceName: String = "",
    val loggedIn: Boolean = false,
    val sync: SyncPayload? = null,
    val lastSyncAtMs: Long? = null,
    val outboxCount: Int = 0,
    val droppedCount: Int = 0,
    val tracking: Boolean = false,
    val lastFixAtMs: Long? = null,
    val busy: Boolean = false,
    val message: String? = null,
    val fromStation: String = "",
    val toStation: String = "",
    val timetableLabel: String = "",
    val timetableSample: Boolean = true,
    val odpt: app.trasyi.logic.OdptResponse? = null,
)

// ------------------------------------------------------------
// Single state holder for the app (survives rotation via Application).
// All hub I/O runs on Dispatchers.IO; offline writes go to the unified
// outbox and replay in order. Coordinates/tokens are never logged and
// never shown in the UI.
// ------------------------------------------------------------
class AppState(private val app: Application) {
    val prefs = Prefs(app)
    private val sessions = EncryptedSessionStore(app)
    private val outbox = OutboxStore(app)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val flushMutex = Mutex()
    private var flushAttempt = 0
    private var retryJob: Job? = null

    // ------------------------------------------------------------
    // Bundled dataset (sample timetable) until the hub timetable loads.
    // ------------------------------------------------------------
    @Volatile
    var hubTimetable: app.trasyi.logic.TimetableResponse? = null
        private set

    val effectiveLineData: LineData
        get() = hubTimetable?.let { lineData.copy(timetable = it.trains) } ?: lineData

    val lineData: LineData by lazy {
        val json = app.assets.open("line-data.json").bufferedReader().use { it.readText() }
        parseLineData(json)
    }

    private val _state = MutableStateFlow(
        UiState(
            hubUrl = prefs.hubUrl,
            allowCleartextLocal = prefs.allowCleartextLocal,
            deviceName = prefs.deviceName.ifEmpty { "Android ${Build.MODEL}" },
            loggedIn = sessions.load() != null && prefs.hubUrl.isNotEmpty(),
            outboxCount = outbox.count(),
            fromStation = prefs.fromStation.ifEmpty { lineData.stations.first().name },
            toStation = prefs.toStation.ifEmpty { lineData.stations.last().name },
        ),
    )
    val state: StateFlow<UiState> = _state

    private fun client(): HubClient? {
        val url = prefs.hubUrl
        if (url.isEmpty()) return null
        return HubClient(url, sessions)
    }

    fun setStations(from: String, to: String) {
        prefs.fromStation = from
        prefs.toStation = to
        _state.update { it.copy(fromStation = from, toStation = to) }
    }

    fun clearMessage() = _state.update { it.copy(message = null) }

    private fun showMessage(message: String) = _state.update { it.copy(message = message) }

    // ------------------
    // auth
    // ------------------

    fun login(hubUrlRaw: String, password: String, deviceName: String, allowCleartext: Boolean) {
        val validated = validateHubUrl(hubUrlRaw, allowCleartext)
        if (validated is HubUrlResult.Invalid) {
            showMessage(validated.reason)
            return
        }
        val baseUrl = (validated as HubUrlResult.Ok).baseUrl
        _state.update { it.copy(busy = true, message = null) }
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                val probe = HubClient(baseUrl, sessions)
                when (val discovery = probe.discovery()) {
                    is HubResult.Success -> {
                        if ("v3" !in discovery.value.api) {
                            HubResult.ApiError(0, "unsupported", "このハブは v3 API に対応していません", false)
                        } else {
                            probe.registerDevice(password, deviceName)
                        }
                    }
                    is HubResult.ApiError -> discovery
                    is HubResult.NetworkError -> discovery
                }
            }
            when (result) {
                is HubResult.Success -> {
                    prefs.hubUrl = baseUrl
                    prefs.allowCleartextLocal = allowCleartext
                    prefs.deviceName = deviceName
                    _state.update {
                        it.copy(
                            busy = false, loggedIn = true, hubUrl = baseUrl,
                            allowCleartextLocal = allowCleartext, deviceName = deviceName,
                            message = "ログインしました",
                        )
                    }
                    refreshSync()
                    flushOutbox()
                }
                is HubResult.ApiError -> _state.update {
                    it.copy(busy = false, message = "ログイン失敗: ${result.message}")
                }
                is HubResult.NetworkError -> _state.update {
                    it.copy(busy = false, message = "ハブに接続できません: ${result.message}")
                }
            }
        }
    }

    fun logout(stopTracking: () -> Unit) {
        stopTracking()
        scope.launch {
            withContext(Dispatchers.IO) { client()?.logout() }
            sessions.clear()
            _state.update {
                it.copy(loggedIn = false, sync = null, tracking = false, message = "ログアウトしました")
            }
        }
    }

    // ------------------
    // sync
    // ------------------

    fun refreshSync() {
        val hub = client() ?: return
        scope.launch {
            val cursor = _state.value.sync?.cursor
            // ------------------------------------------------------------
            // Timetable provenance: hub copy wins over the bundled sample.
            // ------------------------------------------------------------
            withContext(Dispatchers.IO) { hub.odpt() }.let { od ->
                if (od is HubResult.Success) _state.update { it.copy(odpt = od.value) }
            }
            withContext(Dispatchers.IO) { hub.timetable() }.let { tt ->
                if (tt is HubResult.Success) {
                    hubTimetable = tt.value
                    _state.update { it.copy(timetableLabel = tt.value.label, timetableSample = tt.value.sample) }
                }
            }
            val result = withContext(Dispatchers.IO) { hub.sync(cursor) }
            when (result) {
                is HubResult.Success -> {
                    val payload = result.value
                    _state.update { current ->
                        if (payload.unchanged == true && current.sync != null) {
                            current.copy(lastSyncAtMs = System.currentTimeMillis())
                        } else {
                            current.copy(sync = payload, lastSyncAtMs = System.currentTimeMillis())
                        }
                    }
                }
                is HubResult.ApiError -> handleApiError(result, "同期")
                is HubResult.NetworkError -> showMessage("オフラインです（同期できません）")
            }
        }
    }

    // ---------------------------------------------
    // riding commands (direct, else queued offline)
    // ---------------------------------------------

    fun setRiding(choice: BoardingChoice) {
        val request = choice.toRequest(jstDateString(System.currentTimeMillis()))
        val body = ContractJson.encodeToString(request)
        sendOrQueue(OutboxKind.RIDING, body) { hub, key ->
            hub.sendCommand(
                OutboxEntry(0, OutboxKind.RIDING, body, System.currentTimeMillis()), key,
            )
        }
    }

    fun clearRiding() {
        sendOrQueue(OutboxKind.CLEAR_RIDING, "{}") { hub, key ->
            hub.sendCommand(
                OutboxEntry(0, OutboxKind.CLEAR_RIDING, "{}", System.currentTimeMillis()), key,
            )
        }
    }

    fun announce(request: AnnouncementRequest) {
        val body = ContractJson.encodeToString(request)
        sendOrQueue(OutboxKind.ANNOUNCE, body) { hub, key ->
            hub.sendCommand(
                OutboxEntry(0, OutboxKind.ANNOUNCE, body, System.currentTimeMillis()), key,
            )
        }
    }

    private fun sendOrQueue(
        kind: OutboxKind,
        bodyJson: String,
        send: (HubClient, String) -> HubResult<*>,
    ) {
        val hub = client()
        if (hub == null) {
            showMessage("先にログインしてください")
            return
        }
        // ------------------------------------------------------------
        // If anything is already queued, keep order: enqueue behind it.
        // ------------------------------------------------------------
        if (outbox.count() > 0) {
            enqueue(kind, bodyJson)
            flushOutbox()
            return
        }
        scope.launch {
            val key = "android-${prefs.clientId}-direct-${System.nanoTime()}"
            val result = withContext(Dispatchers.IO) { send(hub, key) }
            when (result) {
                is HubResult.Success -> refreshSync()
                is HubResult.NetworkError -> {
                    enqueue(kind, bodyJson)
                    showMessage("オフラインのため送信待ちに保存しました")
                }
                is HubResult.ApiError -> handleApiError(result, "送信")
            }
        }
    }

    // ------------------
    // tracking / outbox
    // ------------------

    fun setTracking(on: Boolean) = _state.update { it.copy(tracking = on) }

    // ------------------------------------------------
    // Called by TrackingService for each accepted fix.
    // ------------------------------------------------
    fun onLocationFix(point: LocationPoint, firstFix: Boolean) {
        _state.update { it.copy(lastFixAtMs = point.ts) }
        val now = System.currentTimeMillis()
        if (OutboxPolicy.validatePoint(point, now) != null) return
        scope.launch(Dispatchers.IO) {
            // -----------------------------------------------------
            // First fix with no active ride starts GPS-only sharing
            // (3 h TTL on the hub, refreshed by location batches).
            // -----------------------------------------------------
            if (firstFix && _state.value.sync?.riding == null) {
                val body = ContractJson.encodeToString(
                    GpsOnlyRequest(point.lat, point.lng, point.acc, point.ts),
                )
                outbox.enqueue(OutboxKind.GPS_ONLY, body, now)
            }
            outbox.enqueue(OutboxKind.LOC, ContractJson.encodeToString(point), now)
            _state.update { it.copy(outboxCount = outbox.count()) }
            flushOutbox()
        }
    }

    private fun enqueue(kind: OutboxKind, bodyJson: String) {
        outbox.enqueue(kind, bodyJson, System.currentTimeMillis())
        _state.update { it.copy(outboxCount = outbox.count()) }
    }

    fun flushOutbox() {
        val hub = client() ?: return
        scope.launch {
            flushMutex.withLock {
                withContext(Dispatchers.IO) { flushLoop(hub) }
                _state.update { it.copy(outboxCount = outbox.count()) }
            }
        }
    }

    private fun flushLoop(hub: HubClient) {
        while (true) {
            val queue = outbox.list()
            val step = FlushPlanner.plan(queue) ?: run {
                flushAttempt = 0
                return
            }
            val entries = when (step) {
                is FlushStep.LocationBatch -> step.entries
                is FlushStep.Command -> listOf(step.entry)
            }
            val key = FlushPlanner.idempotencyKey(prefs.clientId, entries)
            val result: HubResult<*> = when (step) {
                is FlushStep.LocationBatch -> {
                    val points = step.entries.mapNotNull { entry ->
                        try {
                            ContractJson.decodeFromString(LocationPoint.serializer(), entry.bodyJson)
                        } catch (e: Exception) {
                            null
                        }
                    }
                    if (points.size != step.entries.size) {
                        // -------------------------------------------------
                        // Unparseable entries can never succeed: drop them.
                        // -------------------------------------------------
                        outbox.delete(step.entries.map { it.seq })
                        _state.update { it.copy(droppedCount = it.droppedCount + step.entries.size) }
                        continue
                    }
                    when (val batch = hub.uploadBatch(points, key)) {
                        is HubResult.Success -> {
                            val acked = OutboxPolicy.ackedPoints(points, batch.value)
                            val ackedTs = acked.map { it.ts }.toMutableList()
                            val deleteSeqs = step.entries.filter { entry ->
                                val ts = ContractJson.decodeFromString(
                                    LocationPoint.serializer(), entry.bodyJson,
                                ).ts
                                ackedTs.remove(ts)
                            }.map { it.seq }
                            outbox.delete(deleteSeqs)
                            if (deleteSeqs.isEmpty()) {
                                // -------------------------------------------
                                // No progress: avoid a hot loop, retry later.
                                // -------------------------------------------
                                scheduleRetry(null)
                                return
                            }
                            batch
                        }
                        else -> batch
                    }
                }
                is FlushStep.Command -> {
                    val result = hub.sendCommand(step.entry, key)
                    if (result is HubResult.Success) outbox.delete(listOf(step.entry.seq))
                    result
                }
            }
            when (result) {
                is HubResult.Success -> {
                    flushAttempt = 0
                    continue
                }
                is HubResult.ApiError -> {
                    if (FlushPlanner.isPermanentRejection(result.status)) {
                        outbox.delete(entries.map { it.seq })
                        _state.update { it.copy(droppedCount = it.droppedCount + entries.size) }
                        continue
                    }
                    handleApiError(result, "送信")
                    scheduleRetry(result.retryAfterMs)
                    return
                }
                is HubResult.NetworkError -> {
                    scheduleRetry(null)
                    return
                }
            }
        }
    }

    private fun scheduleRetry(retryAfterMs: Long?) {
        val wait = Backoff.delayMs(flushAttempt++, retryAfterMs = retryAfterMs)
        retryJob?.cancel()
        retryJob = scope.launch {
            delay(wait)
            flushOutbox()
        }
    }

    private fun handleApiError(error: HubResult.ApiError, what: String) {
        if (error.code == "session_expired" || error.status == 401) {
            _state.update {
                it.copy(loggedIn = false, sync = null, message = "セッションが切れました。再度ログインしてください")
            }
        } else {
            showMessage("$what 失敗: ${error.message}")
        }
    }
}

class TrasyiApp : Application() {
    lateinit var appState: AppState
        private set

    override fun onCreate() {
        super.onCreate()
        appState = AppState(this)
    }
}
