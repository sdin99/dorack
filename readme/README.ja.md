<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../site/src/assets/dorack-dark.svg">
  <img src="../site/src/assets/dorack-light.svg" alt="Dorack" width="190">
</picture>

# インフラを1枚の図に

Dorackは、サーバー、仮想マシン、Kubernetes、アプリの状態とつながり、ランブックをまとめて管理します。<br>
自分のサーバーに入れて使うオープンソースです。

[**インストール**](#インストール) · [ドキュメント（英語）](https://dorack.dev/docs/) · [dorack.dev](https://dorack.dev/ja/) · [リリース](https://github.com/sdin99/dorack/releases)

[English](../README.md) · [한국어](README.ko.md) · 日本語 · [简体中文](README.zh-CN.md) · [Deutsch](README.de.md)

[![リリース](https://img.shields.io/github/v/release/sdin99/dorack?label=release&color=155cc5)](https://github.com/sdin99/dorack/releases)
[![テスト](https://github.com/sdin99/dorack/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/sdin99/dorack/actions/workflows/e2e.yml)
[![ライセンス](https://img.shields.io/badge/license-AGPL--3.0-155cc5)](../LICENSE)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/map-en-dark.webp">
  <img src="images/map-en-light.webp" alt="トポロジーの画面。ルーター、3台のホスト、共有フォルダー、仮想マシン、コンテナがつながり、右側に選んだホストのチェック結果とCPU、メモリ、ディスクの使用量が表示されている">
</picture>

## 主な機能

### つながりをトポロジーで確認

ホスト、仮想マシン、コンテナ、共有フォルダー、アプリをトポロジーに追加してつなぎます。ノードを開くと、それが止まったときに影響を受けるノードが **影響範囲** に並びます。

### 障害1件につき、メッセージは1通

1台のサーバーが止まってほかのノードも止まったときは、原因のサーバーを知らせ、一緒に止まったノードをその下にまとめます。Discord、Telegram、Slack、Microsoft Teams、ntfy、メールで受け取れます。Webhookでほかのプログラムに渡すこともできます。

### 直し方をノードのそばに

運用と復旧の手順をまとめたランブックはMarkdownで書き、ノードに関連付けます。障害が起きたノードを開けば、そのランブックがすぐに見つかります。Gitリポジトリと同期でき、以前の版も確認できます。

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/alerts-en-dark.webp">
  <img src="images/alerts-en-light.webp" alt="アラート1件。NASの障害と、一緒に失敗した4件のチェック" width="49%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/runbook-en-dark.webp">
  <img src="images/runbook-en-light.webp" alt="データベースを復元するランブック。本文に出てくるノードへ移動できる" width="49%">
</picture>

</div>

### AIに見せるのは選んだノードだけ

ClaudeやCodexをMCPで接続します。共有するノードと期間を決め、読むだけにするか、ランブックやノードの変更も許可するかを選べます。変更の前に承認を必須にすることもできます。自分で有効にするまで、すべてオフです。

## 確認できる対象

| 対象 | 確認方法 |
| --- | --- |
| **LinuxとWindowsのサーバー** | [dorack-agent](https://dorack.dev/docs/agent/)がCPU、メモリ、ディスク、GPUの使用量を5秒ごとに送ります。[使用量の履歴](https://dorack.dev/docs/monitoring/#usage-history)は1年間保存されます。ポートは開かず、Dorackから任意のコマンドを実行することもできません。 |
| **エージェントを入れられない機器** | TCPとHTTPで応答を確認します。 |
| **プラットフォーム** | [Kubernetes、Proxmox VE、PostgreSQL、CloudNativePG、node_exporter](https://dorack.dev/docs/adapters/) |
| **AIサーバー** | [Ollama、vLLM、llama.cpp、ComfyUIなど11種類](https://dorack.dev/docs/ai-servers/)をアドレスだけで確認します。MCPサーバーも登録できます。 |
| **定期ジョブ** | 証明書の更新やデータベースのダンプが[終わるときに信号を送り](https://dorack.dev/docs/jobs/)、失敗したときや信号が届かないときにDorackが知らせます。 |

## インストール

DockerとDocker Compose v2が入ったx86-64またはARM64のサーバーが必要です。

```bash
mkdir -m 700 dorack && cd dorack
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init >> .env
docker compose up -d --wait
```

そのサーバーで <http://localhost:18301> を開き、`admin` でログインします。パスワードは `.env` ファイルの
`DORACK_ADMIN_PASSWORD` の値です。手元のコンピューターで同じアドレスを開くには、先にそのコンピューターで `ssh -L 18301:localhost:18301 user@server` を実行します。

`.env` ファイルには暗号化キーも入っているため、バックアップと一緒に安全な場所に保管してください。

- [ほかのコンピューターから開く](https://dorack.dev/docs/compose/#open-from-other-computers)
- [Windowsに入れる](https://dorack.dev/docs/compose/#install-on-windows)、[Kubernetesに入れる](https://dorack.dev/docs/kubernetes/)
- [バックアップと更新](https://dorack.dev/docs/backup/)
- [ほかのユーザーを追加する](https://dorack.dev/docs/users/)（管理者、編集者、閲覧のみ）。誰が何を変更したかも確認できます
- [2要素認証を有効にする](https://dorack.dev/docs/sign-in/)、[管理者のパスワードをなくしたとき](https://dorack.dev/docs/troubleshooting/#lost-the-admin-password)

Dorackはまだバージョン1.0に達していません。更新する前に[リリースノート](https://github.com/sdin99/dorack/releases)を確認してください。アプリは英語、韓国語、ドイツ語（Beta）、日本語（Beta）、簡体字中国語（Beta）で、ドキュメントは英語と韓国語で提供しています。日本語は設定の「表示と言語」で選べます。上の画面は英語版です。

## 参加する

質問や使い方の紹介は[Discussions](https://github.com/sdin99/dorack/discussions)へ、問題の報告や機能の提案は[issue](https://github.com/sdin99/dorack/issues/new/choose)へお寄せください。パスワード、トークン、内部ネットワークのアドレスは書かないでください。脆弱性は[非公開で](../SECURITY.md)（英語）報告してください。

ビルドや変更の方法は[Developing Dorack](../DEVELOPMENT.md)（英語）にあります。

アプリとこの文書の日本語は、日本語を母語とする人の確認を受けていません。不自然な表現があれば、issueで教えてください。

## ライセンス

サーバー、Webアプリ、リモートMCPサーバーには[GNU AGPLバージョン3](../LICENSE)だけが適用されます。単体で使う[PCアダプター](../web/public/dorack-pc.mjs)は[Apache 2.0](../LICENSES/Apache-2.0.txt)です。イメージを公開したり、変更した版をサービスとして提供したりする前に、[ライセンスの説明](../LICENSING.md)を確認してください。名前とロゴの扱いは[ブランドガイドライン](../TRADEMARKS.md)にあります。
