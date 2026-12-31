# Trasyi Android（Stage 2 書き直し）

[日本語](README.md) | [English](README.en.md)

Kotlin + Jetpack Compose + Gradle Wrapper。パッケージは `app.trasyi`
（アップグレード互換のため旧クライアントから引き継ぎ）、
versionCode 4 / versionName 2.0.0（旧: 3 / 1.1.1）、
minSdk 26、targetSdk/compileSdk 35。

## 構成

```
logic/   純粋な Kotlin/JVM: v3 契約モデル、hub クライアント、outbox
         ポリシー、乗車選択、推定の整形、hub URL の検証。
         Android API は使わず、実ソケットのスタブ hub テストを含む
         ユニットテスト付き。
app/     Compose UI（ホーム / 列車 / 乗車・GPS / 設定）、フォアグラウンドの
         TrackingService、Keystore で暗号化したセッションストア、
         SQLite の統合 outbox。
```

依存は意図的に最小限にしています: Compose Material3、
activity-compose、kotlinx-coroutines、kotlinx-serialization。Room は
使わず（SQLiteOpenHelper による単一テーブルの SQLite）、OkHttp も
使わず（HttpURLConnection）、Google Play services も使わず
（LocationManager）、解析・第三者 SDK もありません。

## ビルド

前提: JDK 17 または 21、platform 35 + build-tools 35 を入れた
Android SDK（`ANDROID_HOME` を設定するか、gitignore 済みの
`apps/android/local.properties` に `sdk.dir` を書く）。静的な路線
データセットは、まず単一の正本から生成します:

```sh
bun run generate:data        # リポジトリルートで実行。packages/contracts/dist/line-data.json を生成
bun run verify:android       # :logic:test + :app:lintDebug + :app:assembleDebug
```

Gradle ビルドは `line-data.json` をアプリのアセットへコピーし、
配布用コピーが `packages/contracts/data/line.json` に対して古い場合は
失敗します（`checkLineData` タスク）。アセットは `apps/android`
配下にチェックインしません。

デバッグ APK: `app/build/outputs/apk/debug/app-debug.apk`。

### ツールチェーンの用意（素の VM）

```sh
# adoptium.net から Temurin JDK 21、dl.google.com から Android
# コマンドラインツールを取得したうえで:
sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
yes | sdkmanager --licenses
export JAVA_HOME=<jdk> ANDROID_HOME=<sdk>
```

## 署名

keystore はこのリポジトリに決して置きません。デバッグビルドは標準の
デバッグ鍵を使います。旧アプリをアップグレードするリリースビルドでは、
環境変数（または gitignore 済みの `apps/android/keystore.properties`）で
所有者の既存 keystore を指してください:

```sh
TRASYI_KEYSTORE=/path/to/release.keystore \
TRASYI_KEYSTORE_PASSWORD=... TRASYI_KEY_ALIAS=... TRASYI_KEY_PASSWORD=... \
  ./gradlew :app:assembleRelease
```

これらが無い場合、リリースビルドは未署名になります。旧クライアントは
リポジトリ内署名の安定性のためにデバッグ keystore で出荷されていた点に
注意してください。インストール済みアプリがそのデバッグ鍵で署名されて
いるかリリース鍵かで、アップグレードに必要な keystore が決まります。
切替前に実機で確認してください（docs/PARITY.md 参照）。

## 権限の理由

- `INTERNET` — ユーザーが設定した hub とだけ通信するため。
- `ACCESS_FINE/COARSE_LOCATION` — GPS 追跡のため。乗車・GPS タブで
  明示的に有効化した後にのみ使います。バックグラウンド位置情報は
  要求せず、追跡はフォアグラウンドから開始したフォアグラウンド
  サービスとして動きます。
- `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_LOCATION` — 乗車中に
  常駐通知（停止アクション付き）を出して追跡を維持するため。
- `POST_NOTIFICATIONS` — その追跡通知を表示するため（API 33+）。

## プライバシーの挙動

- 追跡は既定でオフで、起動時やログイン時に自動開始することは
  ありません。サンプリングは初回測位の後、50 m 以上の移動または
  60 秒のハートビートごと（旧クライアントから引き継ぎ）。精度が
  100 m より悪い測位は、60 秒間それより良いものが来なかった場合を
  除き破棄します。
- 生の座標は、認証済みの v3 契約でユーザーが設定した hub へだけ
  送ります。UI や通知には表示せず、ログにも残しません。既定の
  hub URL は埋め込んでいません。
- 平文 HTTP はネットワークセキュリティ設定で拒否します。例外は
  `localhost` / `127.0.0.1` / `10.0.2.2`（ローカル開発用 hub）のみで、
  その場合もアプリ内の明示的なトグルが必要です。プライベート／
  tailnet ネットワークを含め、ネットワーク経由で到達する hub は
  HTTPS を使う必要があります。
- セッショントークンは Android Keystore の AES-256-GCM 鍵で保存時に
  暗号化し、`allowBackup=false` としています。所有者パスワードは
  端末登録にだけ使い、保存しません。リフレッシュのローテーションは
  使用前に同期的に永続化し、失効したセッションはログインへ戻ります。
- オフライン outbox（SQLite）: 位置ポイントと乗車コマンドを 1 本の
  順序付きキューに入れ、安定した冪等キーと指数バックオフ＋ジッター
  （`Retry-After` を尊重）で先頭から再送します。ack でカバーされた
  ポイントだけを削除し、重複は破棄し、恒久的な拒否（400/413）は
  破棄して UI で数えます。24 時間より古い位置エントリは剪定し、
  キューには上限があるため、端末に位置履歴が溜まることはありません。
- 推定は hub が計算したものだけです（90 秒の鮮度契約）。古い推定は
  参考表示として明示し、端末側の推測で黙って置き換えることは
  ありません。

## 既知の制限

- 同期は 30 秒のフォアグラウンドポーリングで、SSE（`/api/v3/events`）は
  先送りしています。
- v1/v2 へのフォールバックはありません。このクライアントは v3 のみを
  話します（ディスカバリで確認）。
- 実機の GPS／バックグラウンド挙動は、切替時の実機テストまで未検証です。
