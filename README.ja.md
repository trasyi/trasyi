# Trasyi

[English](README.md) | [日本語](README.ja.md)

Transit Real-time Awareness System Yielding Information — 個人・単一所有者向けの交通ハブです。1路線（高崎線、19駅）の乗車状態・GPS・到着推定を、所有者（Android＋Webダッシュボード）と、opt-inで家族向けの読み取り専用共有ビューへ提供します。

全面書き直し版です。Stage 1はハブ＋Web＋共有コントラクト、Stage 2は [docs/CLIENT_CONTRACT.md](docs/CLIENT_CONTRACT.md) のコントラクトを使うAndroidクライアント（Kotlin + Compose + Gradle）です。設計根拠は [DESIGN.md](DESIGN.md)、旧実装との同等性状況は [docs/PARITY.md](docs/PARITY.md) を参照してください。

> **免責。** Trasyiは非公式の個人・家族向けツールです。JR東日本、Yahoo! JAPAN、ODPT、その他鉄道事業者とは関係なく、列車情報の公式情報源でもありません。推定・位置・遅延の数値は誤っていたり古かったりする可能性があります。安全に関わる判断には決して使わないでください。1人のライブ位置情報を保存するため、自分用にのみ（または追跡される本人のインフォームドコンセントのもとで）運用し、ハブはループバックまたはHTTPSの背後のプライベートネットワークに置き、共有リンクは秘密として扱ってください。外部データソースにはそれぞれの規約があります。[docs/data-sources.md](docs/data-sources.md) を参照してください。TrasyiはYahoo!／JR東日本の列車運行情報ページを取得せず、公式ページへリンクします。

## 構成

```
packages/contracts   API型、バリデーション、正本の静的路線データ
packages/hub         TypeScript + Bun + bun:sqlite ハブ（ドメイン＋インフラ）
apps/web             React + Vite（公開ページ／ダッシュボード／共有ビュー）
apps/android         Kotlin + Compose クライアント（:logic 純JVM + :app）
tools/parity         出力比較の同等性ハーネス＋プライバシー表明
scripts              境界チェック、公開リポジトリチェック、データ生成
```

## クイックスタート

```sh
bun install
bun run build:web
TRASYI_OWNER_PASSWORD=<任意のパスワード> bun run dev
# ハブは http://127.0.0.1:8787（既定でループバック）
```

所有者パスワードはブートストラップ用のみです。初回起動時にscryptハッシュが保存されるため、その後は環境変数を削除してください。その後 `/app` を開いてログインし、API（`POST /api/v3/auth/device`）からデバイスを登録します。

Docker配置（hubとWebを1コンテナ）も可能です。`compose.example.yaml` をコピーし、公開ポートはループバックか私有ネットワークのアドレスだけにバインドし、データはバインドマウントに置き、初回起動時だけenvファイルへ `TRASYI_OWNER_PASSWORD` を設定してください。

すべてを検証するには（型チェック、テスト、境界、公開リポジトリスキャン、同等性ハーネス、Webビルド）:

```sh
bun run verify
bun run verify:android   # JDK 17+ と Android SDK が必要。apps/android/README.md 参照
```

## プライバシーモデル

- 生のGPS座標は所有者のみが扱えます。共有ペイロードには駅／km位置のみを含み、座標・アナウンス記録・位置履歴・連携本文は決して含みません。これは同等性ハーネスとハブのテストで機械的に表明されています。
- 共有は**既定で無効**です（有効化は `TRASYI_SHARING_ENABLED=true` でopt-in）。共有リンクには有効期限があり（既定30日、上限は設定可能）、一覧・失効でき、発行／失効は監査されます。
- 保持期間の処理は自動で走ります。作業用GPS 30日／1,000点、GPS全アーカイブ90日、アナウンス1年、イベント30日、期限切れトークンと共有リンクは削除されます。管理エンドポイントは既定でdry-runです。
- Web認証はhttpOnly Cookieセッションで、localStorageにトークンを保存しません。デバイスのリフレッシュトークンは使用のたびにローテーションし、ローテーション済みトークンの再利用はトークンファミリー全体を失効させます。AndroidはトークンをKeystoreで暗号化して保存し、明示的なopt-in後にのみ追跡し、座標はユーザーが設定したハブへだけ送信します（HTTPS、明示的トグル付きのlocalhost開発ハブを除く）。
- 列車運行情報はYahoo!／JR東日本のページから取得しません（規約が二次利用を禁じているため）。ハブは不明として報告し、公式ページへリンクします。ATLAS連携とODPTは既定で無効で、それぞれ明示的なopt-inです。ODPTデータは認証済み画面でのみ、提供元表示・無保証の注意・生成時刻・開発者連絡先（ODPT有効時は `TRASYI_CONTACT_EMAIL` が必須）付きで表示され、転送は決してされません。ATLAS由来イベントは再配布されません（同期は件数／種別のみ）。

## 安全な既定値

ループバックバインド、共有無効、連携／ODPT無効、認証／共有／公開ルートのレート制限、セキュリティヘッダー＋CSP、構造化JSONログ（トークンや座標は決して記録しない）、[.env.example](.env.example) によるenvバリデーション。

## ドキュメント

- [DESIGN.md](DESIGN.md) — 設計根拠
- [docs/CLIENT_CONTRACT.md](docs/CLIENT_CONTRACT.md) — クライアント向けハブAPIコントラクト
- [docs/PARITY.md](docs/PARITY.md) — 同等性状況
- [docs/data-sources.md](docs/data-sources.md) — 外部データソースと規約
- [docs/publishing.md](docs/publishing.md) — 公開チェックリスト
- [apps/android/README.md](apps/android/README.md) — Androidクライアント

これらのドキュメントは現在英語のみです。

## ライセンス

MIT — [LICENSE](LICENSE) を参照してください。ライセンスはこのリポジトリのコードのみを対象とします。駅座標は国土数値情報（N02、CC BY 4.0）由来です（UIと `line.json` のメタ情報に出典表示）。実在の時刻表は同梱されません。ハブは運用者が用意したファイル（`TRASYI_TIMETABLE_PATH`、docs/data-sources.md参照）またはラベル付きの合成サンプルを読み込みます。その他の外部データへの権利は付与されません。ソースごとの規約と同梱路線データセットの来歴は [docs/data-sources.md](docs/data-sources.md) を参照してください。`private: true` は誤ったnpm公開を防ぐためにpackage.jsonに残っており、MITの許諾を制限するものではありません。サードパーティ依存関係はそれぞれのライセンスを保持します（React/Vite/TypeScript: MIT、Kotlin/Compose/coroutines/serialization: Apache-2.0、JUnitはテストのみ: EPL-1.0、ハブのランタイム依存はゼロ）。
