# 貢献ガイド

[English](CONTRIBUTING.md) | [日本語](CONTRIBUTING.ja.md)

Trasyiは個人・単一所有者向けのツールです。貢献は歓迎しますが、設計前提は変わりません。所有者1人、ノード1台、路線1本、家族向け共有ビューです。マルチテナンシー、公開登録、水平スケーリングを必要とする機能は対象外です（DESIGN.md参照）。

## 開発

```sh
bun install
bun run verify          # 型チェック、テスト、境界、公開リポジトリスキャン、
                        # 同等性ハーネス、Webビルド
bun run verify:android  # Androidロジックテスト、lint、デバッグAPK
                        # （JDK 17+ と Android SDK が必要。apps/android/README.md 参照）
```

## リポジトリを公開可能に保つルール

- 秘密情報、トークン、キーストア、個人のホスト名／エンドポイント、実在の位置データをコード・テスト・フィクスチャ・コミットメッセージに含めないでください。`bun run check-public` がツリーをスキャンし、CIも履歴をスキャンします。
- 安全な既定値: 位置を共有するもの、外部データを取得するもの、ネットワーク面を開くものはすべてopt-inで既定無効にしてください。
- 生の座標は所有者のみが扱えます。共有／同期ペイロードに触れる変更は、同等性のプライバシー表明をグリーンに保ってください。
- 外部データソース: 規約を尊重してください（docs/data-sources.md）。ライブ取得はopt-inのままにし、取得データの再配布を追加しないでください。
- コミット: 英語のConventional Commits、GPG署名付き。

## Pull Request

変更は小さく保ち、動作の変化と検証方法（テスト件数、verifyの出力）を説明してください。旧実装から意図的に乖離する場合はdocs/PARITY.mdを更新してください。

## バージョン管理

- Semantic Versioningに従う。タグはGPG署名付きで、`vX.Y.Z`形式のみを使う。
- 変更は `CHANGELOG.md` の `## [Unreleased]` へ記録し、リリース時に
  その節を `## [X.Y.Z] - YYYY-MM-DD` へ改める。
- バージョン表記（パッケージ定義、README、表示箇所、テスト）は
  タグと同時に揃える。表記が古いままタグを打たない。
- Releaseはタグpushを起点に `.github/workflows/release.yml` が作成し、
  タグと版表記の一致とCHANGELOG該当節の存在を検証する。Release本文は
  該当節の転記とし、本番反映・実機確認の状態を明記する。
