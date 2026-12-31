# クライアント契約（Stage 2 Androidクライアント向け）

[English](CLIENT_CONTRACT.en.md) | [日本語](CLIENT_CONTRACT.md)

hub APIは前実装とv3互換です。本書は、Android書き直し（Kotlin + Compose + Gradle、パッケージ `app.trasyi`）が消費する契約です。型は `packages/contracts` にあり、オフライン表示用の静的データセットは `bun run generate:data` により `packages/contracts/dist/line-data.json` へ生成されます。

## Discoveryと認証

1. `GET /.well-known/trasyi.json` → `{ api: ["v3"], features: [...], estimateVersion: 3, serverTime }`。宣伝されるのは実装・有効化された機能だけです。v1/v2を前提にしないでください。
2. `POST /api/v3/auth/device { password, deviceName }` → 201 `{ deviceId, accessToken, refreshToken, accessExpiresAt, refreshExpiresAt }`。パスワードはここでのみ使い、決して保存しないでください。
3. `Authorization: Bearer <accessToken>`（1時間）を送信します。401の場合は `POST /api/v3/auth/refresh { refreshToken }` を一度呼んで再試行してください。リフレッシュトークンは使用のたびにローテーションします。**古いリフレッシュトークンの再利用はファミリー全体を失効させます。** 最新のペアを使用前にアトミックに永続化してください。
4. エラー: `{ ok: false, error: { code, message, retryable } }`。`429` には `Retry-After` が付きます。

## 乗車と推定

- `POST /api/v3/riding { date, dir, dep, arr, type }`（冪等キー対応）、`DELETE /api/v3/riding`。
- `POST /api/v3/riding/announcements { kind, station?, delayMinutes?, recordedAt? }`、kindはdelay/departed/arrived/next/stoppedのいずれか。
- GPSのみの共有には `POST /api/v3/riding/gps { lat, lng, acc?, ts? }`（3時間TTL、位置バッチで更新）。
- 推定はhubだけが計算します。`computedAt` が `serverTime` より90秒以上古い推定は破棄してください。クライアントは表示のために同梱サンプル時刻表へフォールバックできますが、サンプル・オフラインとしてラベルしなければなりません。

## 位置アップロード（アウトボックス）

- `POST /api/v3/locations:batch { points: [{lat, lng, acc?, ts}] }`、1–100点、バッチごとに `Idempotency-Key` ヘッダー付き。
- 応答 `{ stored, duplicates, ack: { lastTs } }`: **永続化されたのは `stored` の点だけです。** ackでカバーされた点だけをアウトボックスから削除してください。重複は安全に破棄できます。
- 同じ冪等キー＋同じ本文は応答をリプレイし、同じキー＋異なる本文は新規バッチとして処理されます。異なるバッチごとに新しいキーを生成してください。
- 未来のタイムスタンプ（5分超のずれ）や範囲外座標の点は、バッチ全体として拒否されます（400）。ローカルで検証してください。

## 同期とイベント

- `GET /api/v3/sync?since=<cursor>` → 完全なスナップショット `{ cursor, serverTime, riding, announcements, estimate, line, linkage }`、またはアイドルで最新の場合に `{ unchanged: true }`。`linkage` は件数・種別のダイジェストのみです。
- `GET /api/v3/events`（SSE）: `Last-Event-ID` からリプレイ、25秒のハートビートコメント。イベント種別: `riding`、`estimate`、`locations`。
- `GET /api/v3/timetable` → `{source: "sample"|"user", sample, label, trains[]}`（認証済み）。時刻が表示される場所ではどこでも `label` を表示してください。特に合成サンプルの警告です。
- `GET /api/v3/linkage/odpt`（認証済み）→ エントリに加えて `attribution`（提供者、無保証の通知、開発者連絡先、JR東日本チャレンジの注意書き）。ODPTデータが現れる場所ではどこでも、出典表示と各エントリの生成時刻（`dc:date`）を表示してください。同期はダイジェストとともに同じ出典表示を運びます。共有・公開ペイロードがODPTデータを運ぶことは決してありません。
- `GET /api/v3/line-status`（認証済み）、`GET /api/v3/public-train-info`（公開、14路線）。路線状態は常に `unknown` で、ユーザーが開くための `officialLinks`（JR東日本 / Yahoo!路線情報 / 遅延証明書ページ）付きです。hubがそれらのページを取得することは決してありません。`sync.line.lines[].officialLinks` も同じものを運びます。

## クライアントのプライバシールール

- 生の座標は認証済みチャンネル経由でhubへだけ送り、共有リンクやログへ決して埋め込まないでください。
- 位置収集は乗車ごとにオプトインです。乗車が終わるか期限切れになったらフォアグラウンドサービスを停止してください。
- トークンは暗号化ストレージに保存し、`allowBackup=false` としてください。
- 既定のhub URLは焼き込まれていません。所有者がエンドポイントを設定します。HTTPSまたはプライベートネットワークを優先してください。平文通信は前提としません。
