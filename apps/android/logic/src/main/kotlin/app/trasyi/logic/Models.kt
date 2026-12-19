package app.trasyi.logic

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// ------------------------------------------------------------
// Wire models for the v3 hub contract (docs/CLIENT_CONTRACT.md, types in
// packages/contracts). Unknown fields are ignored so hub additions do not
// break older clients; missing required fields fail parsing loudly.
// ------------------------------------------------------------
val ContractJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

@Serializable
data class ApiErrorBody(val code: String, val message: String, val retryable: Boolean = false)

@Serializable
data class ApiErrorEnvelope(val ok: Boolean = false, val error: ApiErrorBody)

@Serializable
data class Discovery(
    val api: List<String>,
    val features: List<String> = emptyList(),
    val estimateVersion: Int = 0,
    val serverTime: Long,
)

@Serializable
data class IssuedSession(
    val deviceId: String,
    val accessToken: String,
    val refreshToken: String,
    val accessExpiresAt: Long,
    val refreshExpiresAt: Long,
)

@Serializable
data class DeviceRegisterRequest(val password: String, val deviceName: String)

@Serializable
data class RefreshRequest(val refreshToken: String)

@Serializable
data class RidingState(
    val date: String,
    val dir: String,
    val dep: String,
    val arr: String,
    val trainType: String,
    val gpsOnly: Boolean = false,
    val startedAt: Long = 0,
    val expiresAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class RidingRequest(
    val date: String,
    val dir: String,
    val dep: String,
    val arr: String,
    val type: String,
)

@Serializable
data class Announcement(
    val kind: String,
    val station: String? = null,
    val delayMinutes: Double? = null,
    val recordedAt: Long,
)

@Serializable
data class AnnouncementRequest(
    val kind: String,
    val station: String? = null,
    val delayMinutes: Double? = null,
    val recordedAt: Long? = null,
)

@Serializable
data class EstimatePosition(
    val source: String,
    val km: Double,
    val from: String? = null,
    val to: String? = null,
    val next: String? = null,
    val distToNextKm: Double? = null,
    val nextInMin: Double? = null,
    val atStation: String? = null,
    val arrivingSoon: Boolean? = null,
    val progressPct: Double = 0.0,
)

@Serializable
data class EstimateStop(
    val name: String,
    val scheduled: Double,
    val estimated: Double,
    val etaMin: Double,
    val eta: String,
    val passed: Boolean,
    val next: Boolean,
    val dest: Boolean,
)

@Serializable
data class EstimateTrain(
    val dir: String,
    val dep: String,
    val type: String,
    val arr: String,
    val date: String? = null,
)

// ------------------------------------------------------------
// Union of TrainEstimate / GpsOnlyEstimate; [gpsOnly] discriminates.
// ------------------------------------------------------------
@Serializable
data class Estimate(
    val gpsOnly: Boolean,
    val computedAt: Long,
    val delayMinutes: Double? = null,
    val estimatedArrival: String? = null,
    val stops: List<EstimateStop> = emptyList(),
    val nextStation: String? = null,
    val source: String? = null,
    val phase: String? = null,
    val position: EstimatePosition? = null,
    val arrivalEtaMin: Double? = null,
    val countdownSec: Double? = null,
    val depInMin: Double? = null,
    val routeSource: String? = null,
    val train: EstimateTrain? = null,
    // ------------------
    // GPS-only fields
    // ------------------
    val stale: Boolean? = null,
    val dir: String? = null,
    val km: Double? = null,
    val locTs: Long? = null,
)

// ------------------------------------------------------------
// Outbound link to an official information page (never fetched).
// ------------------------------------------------------------
@Serializable
data class OfficialLink(
    val kind: String,
    val label: String,
    val url: String,
)

@Serializable
data class LineSnapshotEntry(
    val lineId: String,
    val status: String = "unknown",
    val statusText: String = "",
    val detail: String? = null,
    val delayMinutes: Double? = null,
    val officialLinks: List<OfficialLink> = emptyList(),
)

// ------------------------------------------------------------
// sync.line shape: per-line snapshot entries + fetch metadata.
// ------------------------------------------------------------
@Serializable
data class LineStatusSnapshot(
    val lines: List<LineSnapshotEntry> = emptyList(),
    val fetchedAt: String? = null,
    val source: String? = null,
) {
    val primary: LineSnapshotEntry? get() = lines.firstOrNull()
}

@Serializable
data class SyncPayload(
    val ok: Boolean = true,
    val cursor: Long,
    val serverTime: Long,
    val unchanged: Boolean? = null,
    val riding: RidingState? = null,
    val announcements: List<Announcement> = emptyList(),
    val estimate: Estimate? = null,
    val line: LineStatusSnapshot? = null,
)

@Serializable
data class RidingResponse(
    val ok: Boolean = true,
    val riding: RidingState? = null,
    val estimate: Estimate? = null,
)

@Serializable
data class LocationPoint(
    val lat: Double,
    val lng: Double,
    val acc: Double? = null,
    val ts: Long,
)

@Serializable
data class LocationsBatchRequest(val points: List<LocationPoint>)

@Serializable
data class BatchAck(val lastTs: Long? = null)

@Serializable
data class LocationsBatchResponse(
    val ok: Boolean = true,
    val stored: Int,
    val duplicates: Int,
    val ack: BatchAck,
)

@Serializable
data class GpsOnlyRequest(
    val lat: Double,
    val lng: Double,
    val acc: Double? = null,
    val ts: Long? = null,
)

// ----------------------------------------------------------
// Static line dataset (packages/contracts, generated asset).
// ----------------------------------------------------------
@Serializable
data class LineInfo(val id: String, val name: String, val routeKm: Double)

@Serializable
data class Station(val name: String, val km: Double, val lat: Double, val lng: Double)

@Serializable
data class TimetableStop(val name: String, val minutes: Double)

@Serializable
data class TimetableTrain(
    val dir: String,
    val dep: String,
    val arr: String,
    val stops: List<TimetableStop>,
)

@Serializable
data class TimetableMeta(
    val sample: Boolean = true,
    val label: String = "",
)

@Serializable
data class LineData(
    val line: LineInfo,
    val stations: List<Station>,
    val stopPatterns: Map<String, List<String>>,
    // -------------------------------------------------------
    // Bundled synthetic sample timetable (see timetableMeta).
    // -------------------------------------------------------
    val timetable: List<TimetableTrain>,
    val timetableMeta: TimetableMeta = TimetableMeta(),
)

@Serializable
data class OdptAttribution(
    val provider: String = "",
    val notice: String = "",
    val contactEmail: String? = null,
    val caveat: String = "",
)

@Serializable
data class OdptEntry(
    val operatorName: String = "",
    val railwayName: String = "",
    val status: String = "",
    val statusText: String = "",
    val text: String = "",
    // ----------------------------------------------------------
    // dc:date generation time; guideline requires displaying it.
    // ----------------------------------------------------------
    val date: String? = null,
)

@Serializable
data class OdptSnapshot(
    val fetchedAt: String = "",
    val lines: List<OdptEntry> = emptyList(),
)

// ------------------------------------------------------------
// GET /api/v3/linkage/odpt (authenticated only; never on share/sync bodies).
// ------------------------------------------------------------
@Serializable
data class OdptResponse(
    val enabled: Boolean = false,
    val snapshot: OdptSnapshot? = null,
    val attribution: OdptAttribution = OdptAttribution(),
)

// ------------------------------------------------------------
// GET /api/v3/timetable: hub timetable with provenance labeling.
// ------------------------------------------------------------
@Serializable
data class TimetableResponse(
    val source: String = "sample",
    val sample: Boolean = true,
    val label: String = "",
    val trains: List<TimetableTrain> = emptyList(),
)
