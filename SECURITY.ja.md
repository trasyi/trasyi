# セキュリティポリシー

[English](SECURITY.md) | [日本語](SECURITY.ja.md)

Trasyiは1人のライブ位置情報を扱います。個人・家族向けツールであっても、セキュリティ報告は真剣に扱います。

## 脆弱性の報告

脆弱性は、このリポジトリのGitHub Private Vulnerability Reporting（Securityタブ → 「Report a vulnerability」）から非公開で報告してください。セキュリティ問題で公開Issueを開かず、報告に実在の位置履歴、トークン、パスワード、ハブURLを含めないでください。

リポジトリでPrivate Vulnerability Reportingがまだ有効化されていない場合は、詳細なしで「security report — please enable private reporting」とだけ書いたIssueを開き、非公開チャネルを待ってください。

## 対象範囲

対象: ハブ（`packages/hub`）、Webアプリ（`apps/web`）、Androidクライアント（`apps/android`）、共有コントラクト（`packages/contracts`）。特に認証／セッション処理、共有リンクの境界（生の座標が共有ペイロードに決して現れないこと）、保持期間の削除、レート制限、平文／転送の既定値。

対象外: サードパーティのデータソース（Yahoo!、JR東日本、ODPT、ATLAS）、運用者自身のデプロイ選択（文書化された案内に反してハブを公開インターネットへ露出する等）、個人の単一ノードデプロイへのサービス拒否。

## サポート対象バージョン

`main` の最新コミットのみがサポート対象です。リリースブランチはありません。
