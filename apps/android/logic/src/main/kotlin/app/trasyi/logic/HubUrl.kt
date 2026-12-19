package app.trasyi.logic

import java.net.URI

// ------------------------------------------------------------
// Hub endpoint validation. No default hub URL is baked into the app; the
// owner configures it. HTTPS is always accepted. Cleartext HTTP is only
// accepted for loopback / private-network / .local hosts AND only when the
// user explicitly enables the local-dev cleartext toggle — raw coordinates
// must never travel over cleartext to a public host.
// ------------------------------------------------------------
sealed interface HubUrlResult {
    data class Ok(val baseUrl: String, val cleartext: Boolean) : HubUrlResult
    data class Invalid(val reason: String) : HubUrlResult
}

fun validateHubUrl(raw: String, allowCleartextLocal: Boolean): HubUrlResult {
    val trimmed = raw.trim().trimEnd('/')
    if (trimmed.isEmpty()) return HubUrlResult.Invalid("ハブURLを入力してください")
    val uri = try {
        URI(trimmed)
    } catch (e: Exception) {
        return HubUrlResult.Invalid("URLの形式が正しくありません")
    }
    val scheme = uri.scheme?.lowercase()
    if (scheme != "https" && scheme != "http") {
        return HubUrlResult.Invalid("https:// または http:// で始まるURLを入力してください")
    }
    val host = uri.host ?: return HubUrlResult.Invalid("ホスト名が読み取れません")
    if (uri.userInfo != null) return HubUrlResult.Invalid("URLに認証情報を含めないでください")
    if (uri.rawQuery != null || uri.rawFragment != null) {
        return HubUrlResult.Invalid("URLにクエリやフラグメントを含めないでください")
    }
    // ------------------------------------------------------------
    // Path prefix is allowed (reverse-proxy mount), but keep it simple.
    // ------------------------------------------------------------
    val path = uri.path.orEmpty().trimEnd('/')
    if (path.contains("..")) return HubUrlResult.Invalid("URLパスが不正です")
    val portPart = if (uri.port >= 0) ":${uri.port}" else ""
    val base = "$scheme://$host$portPart$path"
    if (scheme == "https") return HubUrlResult.Ok(base, cleartext = false)
    // ------------------------------------------------------------
    // http from here: loopback/emulator only, mirroring
    // res/xml/network_security_config.xml. A hub on a private network
    // must be reached over HTTPS (e.g. tailnet certificate / reverse
    // proxy); coordinates never travel cleartext beyond the device.
    // ------------------------------------------------------------
    if (!isLoopbackHost(host)) {
        return HubUrlResult.Invalid("平文HTTPはこの端末内（localhost）の開発用ハブにのみ使えます。ネットワーク越しのハブにはHTTPSを使ってください")
    }
    if (!allowCleartextLocal) {
        return HubUrlResult.Invalid("ローカル開発用の平文HTTPを許可する設定を有効にしてください")
    }
    return HubUrlResult.Ok(base, cleartext = true)
}

fun isLoopbackHost(host: String): Boolean {
    val h = host.lowercase().trim('[', ']')
    // ------------------------
    // 10.0.2.2 = emulator host
    // ------------------------
    if (h == "localhost" || h == "::1" || h == "10.0.2.2") return true
    val parts = h.split(".")
    if (parts.size != 4) return false
    val nums = parts.map { it.toIntOrNull() ?: return false }
    return nums.all { it in 0..255 } && nums[0] == 127
}
