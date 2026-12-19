package app.trasyi.logic

import kotlin.math.roundToInt

// ------------------------------------------------------------
// Estimate freshness contract: discard if computedAt is >90 s older than serverTime.
// ------------------------------------------------------------
const val ESTIMATE_FRESH_MS = 90_000L

fun isEstimateFresh(estimate: Estimate, serverTimeMs: Long): Boolean =
    serverTimeMs - estimate.computedAt <= ESTIMATE_FRESH_MS

fun delayLabel(delayMinutes: Double?): String = when {
    delayMinutes == null -> "遅れ不明"
    delayMinutes < 1.0 -> "定刻どおり"
    else -> "約${delayMinutes.roundToInt()}分遅れ"
}

fun sourceLabel(source: String?): String = when (source) {
    "schedule" -> "時刻表ベース"
    "announcement" -> "車内アナウンス反映"
    "gps" -> "GPS反映"
    "blended" -> "アナウンス＋GPS反映"
    "line-fallback" -> "路線全体の遅れから推定"
    else -> "推定"
}

fun phaseLabel(phase: String?): String = when (phase) {
    "before" -> "出発前"
    "enroute" -> "走行中"
    "past" -> "到着済み"
    else -> ""
}

fun positionLabel(position: EstimatePosition?): String {
    if (position == null) return "現在位置不明"
    position.atStation?.let { return "${it}駅 停車中" }
    val from = position.from
    val to = position.to
    return when {
        from != null && to != null -> "$from → $to"
        to != null -> "$to へ走行中"
        from != null -> "$from を出発"
        else -> "走行中"
    }
}

fun etaLabel(etaMin: Double?): String = when {
    etaMin == null -> ""
    etaMin < 0.5 -> "まもなく到着"
    etaMin < 60 -> "あと約${etaMin.roundToInt()}分"
    else -> "あと約${(etaMin / 60).roundToInt()}時間${(etaMin % 60).roundToInt()}分"
}

fun nextStationLabel(estimate: Estimate): String {
    val next = estimate.nextStation ?: estimate.position?.next ?: return ""
    val dist = estimate.position?.distToNextKm
    val soon = estimate.position?.arrivingSoon == true
    return buildString {
        append("次は${next}")
        if (soon) append("（まもなく）")
        else if (dist != null) append("（あと%.1fkm）".format(dist))
    }
}

fun lineStatusLabel(line: LineSnapshotEntry?): String = when (line?.status) {
    "normal" -> "平常運転"
    "delay" -> "遅延"
    "suspended" -> "運転見合わせ"
    "other" -> line.statusText.ifEmpty { "運行情報あり" }
    else -> "公式情報で確認してください（Trasyiは取得しません）"
}

fun announcementKindLabel(kind: String): String = when (kind) {
    "delay" -> "遅れ案内"
    "departed" -> "出発"
    "arrived" -> "到着"
    "next" -> "次駅案内"
    "stopped" -> "停車中"
    else -> kind
}
