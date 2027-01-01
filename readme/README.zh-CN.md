<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../site/src/assets/dorack-dark.svg">
  <img src="../site/src/assets/dorack-light.svg" alt="Dorack" width="190">
</picture>

# 一张图看清你的基础设施

Dorack 集中管理服务器、虚拟机、Kubernetes 和应用的状态、连接关系与操作手册。<br>
开源，可自行部署。

[**安装**](#安装) · [文档（英文）](https://dorack.dev/docs/) · [dorack.dev](https://dorack.dev) · [版本发布](https://github.com/sdin99/dorack/releases)

[English](../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · 简体中文 · [Deutsch](README.de.md)

[![版本](https://img.shields.io/github/v/release/sdin99/dorack?label=release&color=155cc5)](https://github.com/sdin99/dorack/releases)
[![测试](https://github.com/sdin99/dorack/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/sdin99/dorack/actions/workflows/e2e.yml)
[![许可证](https://img.shields.io/badge/license-AGPL--3.0-155cc5)](../LICENSE)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/map-en-dark.webp">
  <img src="images/map-en-light.webp" alt="拓扑界面：路由器、三台主机、共享文件夹、虚拟机和容器相互连接，右侧显示所选主机的检查结果以及 CPU、内存和磁盘使用情况">
</picture>

## 主要功能

### 在图上查看依赖关系

把主机、虚拟机、容器、共享文件夹和应用添加到图上并连接起来。打开一个节点，**Impact** 会列出它停止后受影响的所有节点。

### 一次故障，一条消息

一台服务器停机并连带其他节点时，Dorack 会指出原因，并把一同停止的节点列在下面。可以通过 Discord、Telegram、Slack、Microsoft Teams、ntfy 或邮件接收，也可以用 Webhook 转给其他程序。

### 解决方法就在节点旁边

用 Markdown 编写操作手册（runbook）并关联到节点。打开出故障的节点，就能看到它的手册。手册可以与 Git 仓库同步，也可以查看以前的版本。

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/alerts-en-dark.webp">
  <img src="images/alerts-en-light.webp" alt="一条告警：NAS 发生故障，另有四项检查随之失败" width="49%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/runbook-en-dark.webp">
  <img src="images/runbook-en-light.webp" alt="恢复数据库的操作手册，可以直接跳转到文中提到的节点" width="49%">
</picture>

</div>

### 只让 AI 看到你选定的节点

通过 MCP 连接 Claude 或 Codex。你可以决定共享哪些节点、共享多久，以及 AI 只能读取，还是也可以修改手册和节点。你也可以要求每次修改都先经过批准。在你开启之前，一切都是关闭的。

## 可以检查什么

| 对象 | 检查方式 |
| --- | --- |
| **Linux 和 Windows 服务器** | [dorack-agent](https://dorack.dev/docs/agent/) 每 5 秒发送一次 CPU、内存、磁盘和 GPU 的使用情况，Dorack 会保留[一年的使用记录](https://dorack.dev/docs/monitoring/#usage-history)。它不开放端口，也不会执行来自 Dorack 的任意命令。 |
| **无法安装代理程序的设备** | 通过 TCP 和 HTTP 确认是否有响应。 |
| **平台** | [Kubernetes、Proxmox VE、PostgreSQL、CloudNativePG、node_exporter](https://dorack.dev/docs/adapters/) |
| **AI 服务器** | 只需地址即可检查 [Ollama、vLLM、llama.cpp、ComfyUI 等 11 种程序](https://dorack.dev/docs/ai-servers/)。也可以登记 MCP 服务器。 |
| **定时任务** | 证书续期或数据库导出[结束时发送信号](https://dorack.dev/docs/jobs/)，失败或没有收到信号时 Dorack 会通知你。 |

## 安装

需要一台装有 Docker 和 Docker Compose v2 的 x86-64 或 ARM64 服务器。

```bash
mkdir -m 700 dorack && cd dorack
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init >> .env
docker compose up -d --wait
```

在这台服务器上打开 <http://localhost:18301>，用 `admin` 登录。密码是 `.env` 文件中 `DORACK_ADMIN_PASSWORD` 的值。如果想在自己的电脑上打开同一地址，请先在自己的电脑上运行 `ssh -L 18301:localhost:18301 user@server`。

`.env` 文件还包含加密密钥，请与备份一起妥善保管。

- [从其他电脑访问](https://dorack.dev/docs/compose/#open-from-other-computers)
- [在 Windows 上安装](https://dorack.dev/docs/compose/#install-on-windows)、[在 Kubernetes 上安装](https://dorack.dev/docs/kubernetes/)
- [备份与更新](https://dorack.dev/docs/backup/)
- [添加其他用户](https://dorack.dev/docs/users/)（管理员、编辑者或仅查看），并查看谁更改了什么
- [开启两步验证](https://dorack.dev/docs/sign-in/)、[忘记管理员密码时](https://dorack.dev/docs/troubleshooting/#lost-the-admin-password)

Dorack 尚未到 1.0 版本。更新前请先阅读[版本说明](https://github.com/sdin99/dorack/releases)。应用提供英文、韩文、德文（Beta）、日文（Beta）和简体中文（Beta），文档提供英文和韩文。可在“设置 → 外观与语言”中选择简体中文。上面的截图是英文界面。

## 参与

提问或分享使用经验，请到 [Discussions](https://github.com/sdin99/dorack/discussions)；报告问题或提出功能建议，请提交 [issue](https://github.com/sdin99/dorack/issues/new/choose)。请不要写入密码、令牌和内部网络地址。安全漏洞请[私下报告](../SECURITY.md)（英文）。

如果想自行构建或修改 Dorack，请先阅读 [Developing Dorack](../DEVELOPMENT.md)（英文）。

本文档和应用的中文版均未经中文母语者审校。如果有不自然的表达，欢迎通过 issue 告诉我们。

## 许可证

服务器、Web 应用和远程 MCP 服务器仅采用 [GNU AGPL 第 3 版](../LICENSE)。独立使用的 [PC 适配器](../web/public/dorack-pc.mjs)采用 [Apache 2.0](../LICENSES/Apache-2.0.txt)。发布镜像或以服务形式提供修改版之前，请阅读[许可说明](../LICENSING.md)。名称和徽标的使用请遵循[品牌指南](../TRADEMARKS.md)。
