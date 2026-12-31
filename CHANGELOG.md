# Changelog

All notable changes to Trasyi are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versioning follows
[Semantic Versioning](https://semver.org/). Tags are GPG-signed and named
`vX.Y.Z` only; the version in the root `package.json` is canonical and the
workspace packages (`apps/web`, `packages/contracts`, `packages/hub`) are
kept at the same version.

## [Unreleased]

- ドキュメントを日本語正本へ統一した: `CONTRIBUTING.md`・`SECURITY.md`・`DESIGN.md`・`docs/CLIENT_CONTRACT.md`・`docs/PARITY.md`・`docs/data-sources.md`・`docs/publishing.md` は日本語版を正本ファイル名、英語版を `.en.md` とし、言語切替・参照リンクを更新した（旧 `.ja.md` は廃止）。英語のみだった `DESIGN.md`・`docs/CLIENT_CONTRACT.md`・`docs/PARITY.md`・`docs/data-sources.md`・`docs/publishing.md` は日本語訳を新規作成した

- READMEを日本語正本へ統一した（日本語: `README.md`、英語: `README.en.md`。`apps/android/`配下も同様に日本語版を新規作成）。

- CIに依存監査（`bun audit --audit-level=high`、ロックサイズ確認付き）を追加し、Dependabotのグループ化をminor/patchのみへ変更した（majorは個別PR）

- Web推定表示に推定根拠（時刻表・車内放送・GPS等）と推定時刻、
  90秒を超えた推定の古さ警告、停車パターン推定の明示を追加した

- イシューフォーム・PRテンプレートの表記を英日併記の統一形へそろえた（リポジトリ固有項目は保持）

- イシュー・プルリクエスト運用を全リポジトリ共通の形へ統一した（小さい話題ごとにイシューを一つ作成し、節目ごとにメモコメントを残す。イシューテンプレート3種、PRテンプレート、ラベル体系、CONTRIBUTINGの明記）。

- バージョン管理を全リポジトリ共通の形へ統一し、このCHANGELOGと
  CONTRIBUTINGのバージョン管理節を追加した。

## [0.1.0]

- 現在の版。本番切替の節目で初回Release（hub＋Web＋Android）を作成する。
