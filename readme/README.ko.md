<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../site/src/assets/dorack-dark.svg">
  <img src="../site/src/assets/dorack-light.svg" alt="Dorack" width="190">
</picture>

# 한눈에 보는 인프라 토폴로지

Dorack은 서버, 가상 머신, 쿠버네티스, 앱의 상태와 연결, 런북을 한곳에서 관리합니다.<br>
직접 설치해서 쓰는 오픈소스입니다.

[**설치**](#설치) · [문서](https://dorack.dev/ko/docs/) · [dorack.dev](https://dorack.dev/ko/) · [릴리스](https://github.com/sdin99/dorack/releases)

[English](../README.md) · 한국어 · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [Deutsch](README.de.md)

[![릴리스](https://img.shields.io/github/v/release/sdin99/dorack?label=release&color=155cc5)](https://github.com/sdin99/dorack/releases)
[![테스트](https://github.com/sdin99/dorack/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/sdin99/dorack/actions/workflows/e2e.yml)
[![라이선스](https://img.shields.io/badge/license-AGPL--3.0-155cc5)](../LICENSE)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/map-ko-dark.webp">
  <img src="images/map-ko-light.webp" alt="토폴로지 화면. 라우터, 호스트 세 대, 공유 폴더, 가상 머신, 컨테이너가 연결되어 있고, 오른쪽에 선택한 호스트의 검사 결과와 CPU, 메모리, 디스크 사용량이 나온 화면">
</picture>

## 주요 기능

### 연결 관계를 토폴로지에서 봅니다

호스트, 가상 머신, 컨테이너, 공유 폴더, 앱을 토폴로지에 추가하고 연결합니다. 노드를 열면 그 노드가 멈출 때 영향을 받는
노드가 **영향 범위**에 나옵니다.

### 장애 하나에 메시지 하나를 보냅니다

서버 한 대가 멈춰 다른 노드까지 멈추면, 원인이 된 서버를 알리고 함께 멈춘 노드를 그 아래에 모아 보여 줍니다. Discord,
Telegram, Slack, Microsoft Teams, ntfy, 메일로 받거나 Webhook으로 다른 프로그램에 전달할 수 있습니다.

### 고치는 방법을 그 노드 옆에 둡니다

런북은 마크다운으로 쓰고 노드에 연결합니다. 장애가 난 노드를 열면 그 노드의 런북이 바로 보입니다. Git 저장소와
동기화하고, 이전 버전도 다시 볼 수 있습니다.

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/alerts-ko-dark.webp">
  <img src="images/alerts-ko-light.webp" alt="알림 한 건. NAS 장애와 함께 실패한 검사 네 개" width="49%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/runbook-ko-dark.webp">
  <img src="images/runbook-ko-light.webp" alt="데이터베이스를 복원하는 런북. 본문에 나온 노드로 바로 이동할 수 있습니다" width="49%">
</picture>

</div>

### AI에게는 고른 노드만 보여 줍니다

Claude나 Codex를 MCP로 연결합니다. 공유할 노드와 기간을 정하고, 읽기만 허용할지 런북과 노드를 바꾸는 것까지 허용할지
고릅니다. 바꾸기 전에 승인을 받게 할 수도 있습니다. 직접 켜기 전에는 모두 꺼져 있습니다.

## 확인할 수 있는 대상

| 대상 | 확인 방법 |
| --- | --- |
| **Linux와 Windows 서버** | [dorack-agent](https://dorack.dev/ko/docs/agent/)가 CPU, 메모리, 디스크, GPU 사용량을 5초마다 보내고, Dorack은 [1년 동안의 기록](https://dorack.dev/ko/docs/monitoring/#사용량-기록)을 보관합니다. 포트를 열지 않고 임의의 명령도 받지 않습니다. |
| **에이전트를 설치할 수 없는 장비** | TCP와 HTTP로 응답을 확인합니다. |
| **플랫폼** | [쿠버네티스, Proxmox VE, PostgreSQL, CloudNativePG, node_exporter](https://dorack.dev/ko/docs/adapters/) |
| **AI 서버** | [Ollama, vLLM, llama.cpp, ComfyUI 등 11종](https://dorack.dev/ko/docs/ai-servers/)을 주소만으로 확인합니다. MCP 서버도 등록할 수 있습니다. |
| **정기 작업** | 인증서 갱신이나 DB 덤프가 [끝날 때 신호를 보내고](https://dorack.dev/ko/docs/jobs/), 실패하거나 신호가 없으면 Dorack이 알립니다. |

## 설치

Docker와 Docker Compose v2를 설치한 x86-64 또는 ARM64 서버가 필요합니다.

```bash
mkdir -m 700 dorack && cd dorack
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init >> .env
docker compose up -d --wait
```

설치한 서버에서 <http://localhost:18301>을 열고 `admin`으로 로그인합니다. 비밀번호는 `.env` 파일의
`DORACK_ADMIN_PASSWORD` 값입니다. 내 컴퓨터에서 같은 주소로 열려면 먼저 내 컴퓨터에서
`ssh -L 18301:localhost:18301 user@server`를 실행합니다.

`.env` 파일에는 암호화 키도 들어 있으므로 백업할 때 함께 보관합니다.

- [다른 컴퓨터에서 접속](https://dorack.dev/ko/docs/compose/#다른-컴퓨터에서-접속)
- [Windows에 설치](https://dorack.dev/ko/docs/compose/#windows에-설치), [쿠버네티스에 설치](https://dorack.dev/ko/docs/kubernetes/)
- [백업과 업데이트](https://dorack.dev/ko/docs/backup/)
- [다른 사용자 추가하기](https://dorack.dev/ko/docs/users/): 관리자, 편집자, 보기 전용 권한과 누가 무엇을 바꿨는지 보는 활동 기록
- [2차 인증 켜기](https://dorack.dev/ko/docs/sign-in/), [관리자 비밀번호를 잃어버렸을 때](https://dorack.dev/ko/docs/troubleshooting/#관리자-비밀번호를-잃어버렸다)

Dorack은 아직 1.0 버전 전입니다. 업데이트하기 전에 [릴리스 노트](https://github.com/sdin99/dorack/releases)를
확인합니다. 앱은 한국어와 영어, 독일어(베타), 일본어(베타), 중국어 간체(베타)로 제공하고, 문서는 한국어와 영어로 제공합니다.

## 참여하기

질문이나 활용 사례는 [토론](https://github.com/sdin99/dorack/discussions)에, 문제나 기능 제안은
[이슈](https://github.com/sdin99/dorack/issues/new/choose)에 남겨 주세요. 비밀번호, 토큰, 내부 네트워크 주소는 빼고 적습니다.
보안 취약점은 [비공개로](../SECURITY.md)(영어) 알려 주세요.

직접 빌드하거나 고치려면 [개발 문서](../DEVELOPMENT.md)(영어)를 참고합니다.

## 라이선스

서버, 웹 앱, 원격 MCP 서버에는 [GNU AGPL 버전 3](../LICENSE)만 적용됩니다. 따로 쓰는
[PC 어댑터](../web/public/dorack-pc.mjs)는 [Apache 2.0](../LICENSES/Apache-2.0.txt)입니다. 이미지를 배포하거나 고친
버전을 서비스로 제공하기 전에 [라이선스 안내](../LICENSING.md)를 확인합니다. 이름과 로고는
[브랜드 안내](../TRADEMARKS.md)를 따릅니다.
