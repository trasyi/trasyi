package app.trasyi.logic

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

val JST: ZoneId = ZoneId.of("Asia/Tokyo")

fun jstDateString(nowMs: Long): String =
    Instant.ofEpochMilli(nowMs).atZone(JST).format(DateTimeFormatter.ISO_LOCAL_DATE)

fun jstMinutesOfDay(nowMs: Long): Double {
    val t = Instant.ofEpochMilli(nowMs).atZone(JST).toLocalTime()
    return t.hour * 60.0 + t.minute + t.second / 60.0
}

// ------------------------------------------------------------
// "H:MM" / "HH:MM", optionally 翌-prefixed (next day, +24h). Null if invalid.
// ------------------------------------------------------------
fun timeToMinutes(t: String): Int? {
    val m = Regex("^(翌)?(\\d{1,2}):(\\d{2})$").matchEntire(t.trim()) ?: return null
    val h = m.groupValues[2].toInt()
    val min = m.groupValues[3].toInt()
    if (min > 59 || h > 29) return null
    return (if (m.groupValues[1].isNotEmpty()) 1440 else 0) + h * 60 + min
}

fun minutesToClock(minutes: Double): String {
    val total = ((minutes % 1440) + 1440) % 1440
    val h = (total / 60).toInt()
    val min = (total % 60).toInt()
    return "%d:%02d".format(h, min)
}

val PATTERN_LABELS = mapOf(
    "local" to "普通",
    "urban" to "快速アーバン",
    "special" to "特別快速",
    "limited" to "特急",
)

// ------------------------------------------------------------
// Train type label inferred from which stop pattern the stops match.
// ------------------------------------------------------------
fun trainTypeLabel(data: LineData, train: TimetableTrain): String {
    val names = train.stops.map { it.name }
    for ((key, pattern) in data.stopPatterns) {
        if (pattern == names || pattern.reversed() == names) {
            return PATTERN_LABELS[key] ?: key
        }
    }
    // ------------------------------------------------------------
    // Subset of a pattern (short-turn working): label by the tightest match.
    // ------------------------------------------------------------
    val nameSet = names.toSet()
    val candidates = data.stopPatterns.entries
        .filter { (_, pattern) -> pattern.toSet().containsAll(nameSet) }
        .minByOrNull { it.value.size }
    return candidates?.let { PATTERN_LABELS[it.key] ?: it.key } ?: "普通"
}

data class BoardingChoice(
    val train: TimetableTrain,
    val typeLabel: String,
    val depStation: String,
    val depMinutes: Double,
    val arrStation: String,
    val arrMinutes: Double,
) {
    fun toRequest(date: String): RidingRequest = RidingRequest(
        date = date,
        dir = train.dir,
        dep = minutesToClock(depMinutes),
        arr = minutesToClock(arrMinutes),
        type = typeLabel,
    )
}

// ------------------------------------------------------------
// Direction semantics (packages/contracts): inbound = first station
// (km 0) -> last; outbound = reverse. For this line inbound is
// 大宮 -> 高崎 (km increasing).
// ------------------------------------------------------------
fun directionFor(data: LineData, fromStation: String, toStation: String): String? {
    val from = data.stations.indexOfFirst { it.name == fromStation }
    val to = data.stations.indexOfFirst { it.name == toStation }
    if (from < 0 || to < 0 || from == to) return null
    return if (to > from) "inbound" else "outbound"
}

// ------------------------------------------------------------
// Trains the user can board at [fromStation] heading to [toStation],
// departing at/after [nowMinutesJst] (with a small grace window so a train
// at the platform still shows), soonest first. Trains that do not stop at
// both stations are excluded.
// ------------------------------------------------------------
fun boardingChoices(
    data: LineData,
    fromStation: String,
    toStation: String,
    nowMinutesJst: Double,
    limit: Int = 12,
    graceMinutes: Double = 2.0,
): List<BoardingChoice> {
    val dir = directionFor(data, fromStation, toStation) ?: return emptyList()
    return data.timetable
        .filter { it.dir == dir }
        .mapNotNull { train ->
            val depIdx = train.stops.indexOfFirst { it.name == fromStation }
            val arrIdx = train.stops.indexOfFirst { it.name == toStation }
            if (depIdx < 0 || arrIdx < 0 || arrIdx <= depIdx) return@mapNotNull null
            val dep = train.stops[depIdx].minutes
            if (dep < nowMinutesJst - graceMinutes) return@mapNotNull null
            BoardingChoice(
                train = train,
                typeLabel = trainTypeLabel(data, train),
                depStation = fromStation,
                depMinutes = dep,
                arrStation = toStation,
                arrMinutes = train.stops[arrIdx].minutes,
            )
        }
        .sortedBy { it.depMinutes }
        .take(limit)
}

// ------------------------------------------------------------
// Validate the bundled dataset shape; returns problems (empty = ok).
// ------------------------------------------------------------
fun validateLineData(data: LineData): List<String> {
    val problems = mutableListOf<String>()
    if (data.stations.size < 2) problems += "stations too few"
    val names = data.stations.map { it.name }
    if (names.toSet().size != names.size) problems += "duplicate station names"
    for (i in 1 until data.stations.size) {
        if (data.stations[i].km <= data.stations[i - 1].km) problems += "station km not ascending"
    }
    val nameSet = names.toSet()
    for (train in data.timetable) {
        if (train.stops.size < 2) problems += "train ${train.dep} stops too few"
        for (stop in train.stops) {
            if (stop.name !in nameSet) problems += "train ${train.dep} unknown station ${stop.name}"
        }
        for (i in 1 until train.stops.size) {
            if (train.stops[i].minutes <= train.stops[i - 1].minutes) {
                problems += "train ${train.dep} stop minutes not ascending"
            }
        }
    }
    return problems
}

fun parseLineData(json: String): LineData =
    ContractJson.decodeFromString(LineData.serializer(), json)
