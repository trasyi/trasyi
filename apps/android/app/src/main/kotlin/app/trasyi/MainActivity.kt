package app.trasyi

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import app.trasyi.logic.AnnouncementRequest
import app.trasyi.logic.boardingChoices
import app.trasyi.logic.delayLabel
import app.trasyi.logic.etaLabel
import app.trasyi.logic.isEstimateFresh
import app.trasyi.logic.jstMinutesOfDay
import app.trasyi.logic.lineStatusLabel
import app.trasyi.logic.minutesToClock
import app.trasyi.logic.nextStationLabel
import app.trasyi.logic.phaseLabel
import app.trasyi.logic.positionLabel
import app.trasyi.logic.sourceLabel
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val appState = (application as TrasyiApp).appState
        setContent {
            TrasyiTheme {
                TrasyiRoot(appState)
            }
        }
    }
}

@Composable
private fun TrasyiRoot(appState: AppState) {
    val state by appState.state.collectAsState()
    val context = LocalContext.current

    // ---------------------------------------------------------
    // Foreground polling (SSE is deferred; see docs/PARITY.md).
    // ---------------------------------------------------------
    LaunchedEffect(state.loggedIn) {
        if (!state.loggedIn) return@LaunchedEffect
        while (true) {
            appState.refreshSync()
            appState.flushOutbox()
            delay(30_000)
        }
    }

    Scaffold { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
        ) {
            Spacer(Modifier.height(12.dp))
            Text("Trasyi", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
            state.message?.let { message ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(message, color = MaterialTheme.colorScheme.secondary, modifier = Modifier.weight(1f))
                    TextButton(onClick = { appState.clearMessage() }) { Text("閉じる") }
                }
            }
            if (!state.loggedIn) {
                LoginScreen(appState, state)
            } else {
                MainTabs(appState, state) { TrackingService.stop(context) }
            }
        }
    }
}

@Composable
private fun LoginScreen(appState: AppState, state: UiState) {
    var hubUrl by remember { mutableStateOf(state.hubUrl) }
    var deviceName by remember { mutableStateOf(state.deviceName) }
    var password by remember { mutableStateOf("") }
    var allowCleartext by remember { mutableStateOf(state.allowCleartextLocal) }

    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text(
                "自分のハブに接続します。ハブURLは焼き込まれていません。" +
                    "ネットワーク越しのハブにはHTTPSを使ってください。",
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        item {
            OutlinedTextField(
                value = hubUrl,
                onValueChange = { hubUrl = it },
                label = { Text("ハブURL") },
                placeholder = { Text("https://hub.example.com") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        item {
            OutlinedTextField(
                value = deviceName,
                onValueChange = { deviceName = it },
                label = { Text("端末名") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        item {
            OutlinedTextField(
                value = password,
                onValueChange = { password = it },
                label = { Text("オーナーパスワード") },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = allowCleartext, onCheckedChange = { allowCleartext = it })
                Text("ローカル開発用の平文HTTP（localhostのみ）を許可")
            }
        }
        item {
            Button(
                onClick = {
                    val pw = password
                    password = ""
                    appState.login(hubUrl, pw, deviceName, allowCleartext)
                },
                enabled = !state.busy && hubUrl.isNotBlank() && password.isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (state.busy) "接続中…" else "保存して接続確認")
            }
        }
        item {
            Text(
                "パスワードは端末登録にのみ使われ、保存されません。" +
                    "トークンは端末のKeystoreで暗号化して保存します。" +
                    "位置情報の取得はログイン後に明示的に開始するまで行いません。",
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@Composable
private fun MainTabs(appState: AppState, state: UiState, stopTracking: () -> Unit) {
    var tab by remember { mutableIntStateOf(0) }
    val tabs = listOf("ホーム", "列車", "乗車・GPS", "設定")
    TabRow(selectedTabIndex = tab) {
        tabs.forEachIndexed { index, title ->
            Tab(selected = tab == index, onClick = { tab = index }, text = { Text(title) })
        }
    }
    Spacer(Modifier.height(12.dp))
    when (tab) {
        0 -> HomeTab(appState, state)
        1 -> TrainsTab(appState, state) { tab = 2 }
        2 -> RidingTab(appState, state)
        else -> SettingsTab(appState, state, stopTracking)
    }
}

private fun clockOf(ms: Long?): String =
    if (ms == null) "未同期" else SimpleDateFormat("HH:mm:ss", Locale.JAPAN).format(Date(ms))

@Composable
private fun HomeTab(appState: AppState, state: UiState) {
    val sync = state.sync
    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("運転情報（${appState.lineData.line.name}）", fontWeight = FontWeight.Bold)
                    Text(lineStatusLabel(sync?.line?.primary))
                    val context = LocalContext.current
                    sync?.line?.primary?.officialLinks.orEmpty().forEach { link ->
                        TextButton(onClick = {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link.url)))
                        }) { Text(link.label) }
                    }
                }
            }
        }
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("現在の乗車", fontWeight = FontWeight.Bold)
                    val riding = sync?.riding
                    if (riding == null) {
                        Text("乗車中ではありません。「列車」タブから乗る列車を選んでください。")
                    } else if (riding.gpsOnly) {
                        Text("GPSのみ共有中です")
                        EstimateSummary(appState, state)
                    } else {
                        Text("${riding.dep}発 ${riding.trainType}（${riding.arr}着予定）")
                        EstimateSummary(appState, state)
                    }
                }
            }
        }
        item {
            Text("未送信${state.outboxCount}件 / 最終同期 ${clockOf(state.lastSyncAtMs)}")
            if (state.droppedCount > 0) {
                Text("送信できず破棄した記録: ${state.droppedCount}件")
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { appState.refreshSync() }) { Text("更新") }
                OutlinedButton(onClick = { appState.flushOutbox() }) { Text("再接続") }
            }
        }
    }
}

@Composable
private fun EstimateSummary(appState: AppState, state: UiState) {
    val sync = state.sync ?: return
    val estimate = sync.estimate
    if (estimate == null) {
        Text("推定はまだありません")
        return
    }
    if (!isEstimateFresh(estimate, sync.serverTime)) {
        Text("ハブ推定が古いため参考表示です（更新してください）", color = MaterialTheme.colorScheme.error)
    }
    if (estimate.gpsOnly) {
        if (estimate.stale == true) Text("位置情報が古くなっています")
        Text(positionLabel(estimate.position))
        return
    }
    Text("${phaseLabel(estimate.phase)} / ${delayLabel(estimate.delayMinutes)} / ${sourceLabel(estimate.source)}")
    Text(positionLabel(estimate.position))
    val next = nextStationLabel(estimate)
    if (next.isNotEmpty()) Text(next)
    estimate.estimatedArrival?.let { arrival ->
        Text("到着見込み $arrival（${etaLabel(estimate.arrivalEtaMin)}）")
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StationPicker(
    label: String,
    stations: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = { expanded = it }) {
        OutlinedTextField(
            value = selected,
            onValueChange = {},
            readOnly = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = expanded) },
            modifier = Modifier
                .menuAnchor()
                .fillMaxWidth(),
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            stations.forEach { station ->
                DropdownMenuItem(
                    text = { Text(station) },
                    onClick = {
                        onSelect(station)
                        expanded = false
                    },
                )
            }
        }
    }
}

@Composable
private fun TrainsTab(appState: AppState, state: UiState, onBoarded: () -> Unit) {
    val stations = appState.lineData.stations.map { it.name }
    var nowMinutes by remember { mutableStateOf(jstMinutesOfDay(System.currentTimeMillis())) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            nowMinutes = jstMinutesOfDay(System.currentTimeMillis())
        }
    }
    val choices = remember(state.fromStation, state.toStation, nowMinutes, state.timetableLabel) {
        boardingChoices(appState.effectiveLineData, state.fromStation, state.toStation, nowMinutes)
    }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f)) {
                    StationPicker("乗車駅", stations, state.fromStation) {
                        appState.setStations(it, state.toStation)
                    }
                }
                Column(Modifier.weight(1f)) {
                    StationPicker("降車駅", stations, state.toStation) {
                        appState.setStations(state.fromStation, it)
                    }
                }
            }
        }
        if (choices.isEmpty()) {
            item { Text("この区間の列車が見つかりません（終電後、または停車しない組み合わせです）。") }
        }
        items(choices) { choice ->
            Card(Modifier.fillMaxWidth()) {
                Row(
                    Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            "${minutesToClock(choice.depMinutes)} ${choice.depStation}発 " +
                                "${choice.typeLabel}",
                            fontWeight = FontWeight.Bold,
                        )
                        Text("${minutesToClock(choice.arrMinutes)} ${choice.arrStation}着予定")
                    }
                    Button(onClick = {
                        appState.setRiding(choice)
                        onBoarded()
                    }) { Text("この列車に乗る") }
                }
            }
        }
        item {
            val label = state.timetableLabel.ifEmpty { appState.lineData.timetableMeta.label }
            Text(
                if (state.timetableSample) "⚠ $label" else label,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = if (state.timetableSample) FontWeight.Bold else FontWeight.Normal,
            )
            Text(
                "駅座標: 「国土数値情報（鉄道データ）」（国土交通省）をもとに作成（CC BY 4.0）。遅れはハブ推定で補正されます。",
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@Composable
private fun RidingTab(appState: AppState, state: UiState) {
    val context = LocalContext.current
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val locationGranted = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if (locationGranted) {
            TrackingService.start(context)
        }
    }
    fun startTrackingWithPermissions() {
        val needed = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )
        if (Build.VERSION.SDK_INT >= 33) needed += Manifest.permission.POST_NOTIFICATIONS
        val hasLocation = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
        if (hasLocation) TrackingService.start(context)
        else permissionLauncher.launch(needed.toTypedArray())
    }

    val sync = state.sync
    val riding = sync?.riding
    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("現在の乗車", fontWeight = FontWeight.Bold)
                    when {
                        riding == null -> Text("乗車中ではありません")
                        riding.gpsOnly -> Text("GPSのみ共有中です")
                        else -> {
                            Text("${riding.dep}発 ${riding.trainType}（${riding.arr}着予定）")
                            EstimateSummary(appState, state)
                        }
                    }
                    if (riding != null) {
                        OutlinedButton(onClick = {
                            appState.clearRiding()
                            if (state.tracking) TrackingService.stop(context)
                        }) { Text("乗車を終了する") }
                    }
                }
            }
        }
        val stops = sync?.estimate?.stops.orEmpty()
        if (stops.isNotEmpty()) {
            item { Text("停車駅", fontWeight = FontWeight.Bold) }
            items(stops) { stop ->
                Row(Modifier.fillMaxWidth()) {
                    Text(
                        (if (stop.next) "▶ " else "　") + stop.name +
                            if (stop.dest) "（着）" else "",
                        color = if (stop.passed) {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        } else {
                            MaterialTheme.colorScheme.onSurface
                        },
                        modifier = Modifier.weight(1f),
                    )
                    Text("${minutesToClock(stop.scheduled)} → 約${stop.eta}")
                }
            }
        }
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("GPS追跡", fontWeight = FontWeight.Bold)
                    Text(
                        if (state.tracking) {
                            "追跡中です（最終取得 ${clockOf(state.lastFixAtMs)}）"
                        } else {
                            "停止中です。開始すると位置情報を自分のハブへ送信します。"
                        },
                    )
                    Text(
                        "50m移動または60秒ごとに記録し、未送信分は端末内に保持して" +
                            "接続回復時に送ります。座標は画面や通知に表示しません。",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (state.tracking) {
                        Button(onClick = { TrackingService.stop(context) }) { Text("追跡を停止") }
                    } else {
                        Button(onClick = { startTrackingWithPermissions() }) { Text("追跡を開始") }
                    }
                    Text("未送信${state.outboxCount}件 / 最終同期 ${clockOf(state.lastSyncAtMs)}")
                }
            }
        }
        if (riding != null && !riding.gpsOnly) {
            item { AnnouncementSection(appState, state) }
        }
    }
}

@Composable
private fun AnnouncementSection(appState: AppState, state: UiState) {
    val kinds = listOf(
        "delay" to "遅延の放送",
        "departed" to "発車の放送",
        "arrived" to "到着の放送",
        "next" to "次の停車駅の案内",
        "stopped" to "停車中・見合わせの放送",
    )
    var kind by remember { mutableStateOf("delay") }
    var station by remember { mutableStateOf(state.sync?.estimate?.nextStation ?: "") }
    var delayText by remember { mutableStateOf("") }
    val stations = appState.lineData.stations.map { it.name }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("車内アナウンスの記録", fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                kinds.take(3).forEach { (value, label) ->
                    FilterChip(
                        selected = kind == value,
                        onClick = { kind = value },
                        label = { Text(label) },
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                kinds.drop(3).forEach { (value, label) ->
                    FilterChip(
                        selected = kind == value,
                        onClick = { kind = value },
                        label = { Text(label) },
                    )
                }
            }
            StationPicker("駅（任意）", listOf("") + stations, station) { station = it }
            OutlinedTextField(
                value = delayText,
                onValueChange = { delayText = it.filter { c -> c.isDigit() }.take(3) },
                label = { Text("遅延（分・任意）") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Button(
                onClick = {
                    appState.announce(
                        AnnouncementRequest(
                            kind = kind,
                            station = station.ifEmpty { null },
                            delayMinutes = delayText.toDoubleOrNull(),
                            recordedAt = System.currentTimeMillis(),
                        ),
                    )
                    delayText = ""
                },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("記録する") }
            val history = state.sync?.announcements.orEmpty().takeLast(5).reversed()
            if (history.isNotEmpty()) {
                Text("最近の記録", fontWeight = FontWeight.Bold)
                history.forEach { ann ->
                    Text(
                        "${clockOf(ann.recordedAt)} ${ann.kind}" +
                            (ann.station?.let { " $it" } ?: "") +
                            (ann.delayMinutes?.let { " 約${it.toInt()}分" } ?: ""),
                    )
                }
            }
        }
    }
}

@Composable
private fun SettingsTab(appState: AppState, state: UiState, stopTracking: () -> Unit) {
    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("接続先", fontWeight = FontWeight.Bold)
                    Text(state.hubUrl.ifEmpty { "未設定" })
                    Text("端末名: ${state.deviceName}")
                    Text(
                        if (state.allowCleartextLocal) {
                            "ローカル開発用平文HTTP: 許可（localhostのみ）"
                        } else {
                            "ローカル開発用平文HTTP: 不許可"
                        },
                    )
                }
            }
        }
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("送信待ち", fontWeight = FontWeight.Bold)
                    Text("未送信${state.outboxCount}件")
                    if (state.droppedCount > 0) Text("破棄した記録: ${state.droppedCount}件")
                    OutlinedButton(onClick = { appState.flushOutbox() }) { Text("今すぐ送信") }
                }
            }
        }
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("プライバシー", fontWeight = FontWeight.Bold)
                    Text(
                        "位置情報は追跡開始時のみ取得し、自分のハブにだけ送信します。" +
                            "解析・広告SDKは含みません。トークンはKeystoreで暗号化保存し、" +
                            "バックアップ対象外です。",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        item {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("データ出典", fontWeight = FontWeight.Bold)
                    Text(
                        "駅座標: 「国土数値情報（鉄道データ）」（国土交通省）をもとに作成（CC BY 4.0）",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    val odpt = state.odpt
                    Text("ODPT運行情報", fontWeight = FontWeight.Bold)
                    if (odpt?.enabled == true) {
                        odpt.snapshot?.lines.orEmpty().forEach { entry ->
                            Text(
                                "${entry.operatorName} ${entry.railwayName}: " +
                                    (entry.statusText.ifEmpty { entry.text }) +
                                    (entry.date?.let { "（データ生成: $it）" } ?: ""),
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                        odpt.snapshot?.fetchedAt?.takeIf { it.isNotEmpty() }?.let {
                            Text("取得: $it", style = MaterialTheme.typography.bodySmall)
                        }
                    } else {
                        Text(
                            "ODPT連携は無効です（運用者のopt-in＋自身のトークンが必要です）。",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Text(
                        odpt?.attribution?.notice?.ifEmpty { null }
                            ?: "この情報は、公共交通事業者から提供されたデータを元に、公共交通オープンデータセンターが提供するものです。データの正確性・完全性は保証されません。運行に関するお問い合わせを交通事業者へ直接行わないでください。",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Text(
                        odpt?.attribution?.caveat?.ifEmpty { null }
                            ?: "JR東日本のデータはチャレンジ期間限定で提供される場合があり、継続利用や再配布が保証されません。",
                        style = MaterialTheme.typography.bodySmall,
                    )
                    Text(
                        "お問い合わせ: " + (odpt?.attribution?.contactEmail ?: "ハブ運用者へ"),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        item {
            OutlinedButton(
                onClick = { appState.logout(stopTracking) },
                modifier = Modifier.fillMaxWidth(),
            ) { Text("ログアウト") }
        }
    }
}
