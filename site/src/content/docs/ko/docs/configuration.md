---
title: 환경 변수
description: Dorack을 설정하는 환경 변수와 기본값.
---

Dorack의 서버 설정은 환경 변수로 정합니다. Docker Compose에서는 `.env` 파일에, 쿠버네티스에서는
`dorack-app` Secret에 적습니다. 바꾼 값은 Dorack을 다시 시작해야 적용됩니다. Docker Compose에서는
`docker compose up -d --wait`를 실행합니다.

직접 설정하지 않은 변수에는 기본값을 사용합니다. 기본값이 `—`인 변수는 비어 있습니다.

## 인증

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_AUTH_SECRET` | 무작위 | 로그인 세션, API 키, 2차 인증, 외부 알림의 주소를 보호하는 암호화 키입니다. `openssl rand -base64 48`로 만듭니다. |
| `DORACK_ADMIN_USERNAME` | `admin` | 처음 만드는 관리자의 아이디 |
| `DORACK_ADMIN_PASSWORD` | 무작위 | 처음 만드는 관리자의 비밀번호. 비워 두면 첫 시작 때 만들어 로그에 한 번 출력합니다. |
| `DORACK_COOKIE_SECURE` | `true` | 로그인 세션을 HTTPS로만 전송합니다. HTTP로 접속할 때만 `false`로 바꿉니다. |
| `DORACK_TRUSTED_PROXIES` | — | 리버스 프록시의 IP 주소나 대역. 여러 개는 쉼표로 구분합니다. [리버스 프록시와 HTTPS](/ko/docs/reverse-proxy/#dorack-설정)를 참고합니다. |
| `DORACK_ALLOWED_ORIGINS` | — | 화면과 API를 서로 다른 주소에서 제공할 때 허용할 화면의 주소. 여러 개는 쉼표로 구분합니다. |

:::caution[`DORACK_AUTH_SECRET`을 고정합니다]
이 값이 비어 있거나 예시 값이면 시작할 때마다 새로 만듭니다. 그러면 다시 시작할 때마다 모든 사용자가
로그아웃되고, API 키와 [2차 인증](/ko/docs/sign-in/) 번호를 쓸 수 없게 됩니다. AI 연결, API 키의 외부
조회, [외부 알림](/ko/docs/notifications/)도 켜지지 않습니다.

나중에 값을 바꿔도 같은 일이 생기므로 설치할 때 한 번만 정합니다. Docker Compose로 설치하면 `init`이
자동으로 만듭니다. Dorack을 여러 개 실행한다면 모두 같은 값을 사용합니다.
:::

## 접속 주소

`DORACK_BIND_ADDRESS`, `DORACK_BIND_PORT`, `DORACK_ENV_FILE`은 Docker Compose에서만 사용합니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_BIND_ADDRESS` | `127.0.0.1` | Dorack을 열 서버의 IP 주소. [다른 컴퓨터에서 접속](/ko/docs/compose/#다른-컴퓨터에서-접속)할 때 바꿉니다. |
| `DORACK_BIND_PORT` | `18301` | Dorack을 열 서버의 포트 |
| `DORACK_ENV_FILE` | `.env` | 설정을 읽을 파일의 이름. [Portainer](/ko/docs/compose/#portainer에-설치)에서 사용합니다. |
| `PORT` | `3001` | 컨테이너 안에서 사용하는 포트. Docker Compose에서는 바꿀 수 없습니다. |

## 헬스 수집기

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_HEALTH_ENABLED` | `true` | `false`로 바꾸면 모든 자동 검사를 중지합니다. |
| `DORACK_HEALTH_INTERVAL_MS` | `30000` | 검사 주기(밀리초) |
| `DORACK_HEALTH_TIMEOUT_MS` | `5000` | 검사의 제한 시간(밀리초). 검사마다 따로 정할 수 있습니다. |
| `DORACK_HEALTH_FRESHNESS_MULTIPLIER` | `2` | 결과 유효 기간. 검사 주기의 배수이며 2부터 10까지의 정수입니다. 검사마다 따로 정할 수 있습니다. |

## 외부 시스템 연동

설정 방법은 [외부 시스템 연동](/ko/docs/adapters/)에 있습니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_PROXMOX_USER` | — | Proxmox VE API 토큰의 ID. 예: `dorack@pve!dorack` |
| `DORACK_PROXMOX_TOKEN` | — | Proxmox VE API 토큰의 값 |
| `DORACK_PROXMOX_INSECURE` | `false` | `true`로 바꾸면 Proxmox VE의 인증서를 확인하지 않습니다. 자체 서명 인증서를 쓸 때만 사용합니다. |
| `DORACK_PROXMOX_HOST` | — | 검사와 노드에 주소가 없을 때 접속할 Proxmox VE의 주소 |
| `DORACK_PROXMOX_NODE` | — | 검사에 PVE 노드 이름이 없을 때 사용할 이름 |
| `DORACK_PG_TARGETS` | — | 로그인해서 검사할 PostgreSQL 데이터베이스의 [목록](/ko/docs/adapters/#postgresql)(JSON) |

## AI 연결과 API 키

로그인으로 연결하는 [AI 앱](/ko/docs/ai/#서버-설정)과 [API 키](/ko/docs/api/#서버-설정)는 같은 설정을 사용합니다.
[토큰으로 연결](/ko/docs/ai/#토큰으로-연결)할 때는 필요하지 않습니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_SUMMARY_API_ENABLED` | `false` | `true`로 바꾸면 외부 조회를 켭니다. |
| `DORACK_SUMMARY_HOST` | — | 외부 조회에만 사용하는 도메인. 예: `mcp.example.com`. 포트가 443이 아니면 포트까지 적습니다. |
| `DORACK_MCP_UI_ORIGIN` | — | 관리 화면의 [주소](/ko/docs/ai/#dorack-설정). API 키만 사용한다면 필요하지 않습니다. |
| `DORACK_SUMMARY_TRANSPORT` | `proxy` | `proxy`는 리버스 프록시를 거치고, `direct`는 Dorack이 HTTPS로 직접 응답합니다. |
| `DORACK_SUMMARY_TRUSTED_PROXY_IP` | — | 리버스 프록시의 IP 주소 하나. `proxy`에서 필수입니다. |
| `DORACK_SUMMARY_TLS_DIR` | — | 인증서 `fullchain.pem`과 `privkey.pem`이 있는 폴더의 절대 경로. `direct`에서 필수입니다. |
| `DORACK_SUMMARY_TLS_BIND` | `127.0.0.1` | `direct`에서 HTTPS 연결을 받을 IP 주소 |
| `DORACK_SUMMARY_TLS_PORT` | `8443` | `direct`에서 HTTPS 연결을 받을 포트 |

`proxy`에서는 `DORACK_SUMMARY_TLS_*`를, `direct`에서는 `DORACK_SUMMARY_TRUSTED_PROXY_IP`를 비워 둡니다.
함께 설정하면 외부 조회가 켜지지 않습니다.

## 런북 git 동기화

[설정 화면](/ko/docs/git-sync/)에서 저장소를 연결했다면 `DORACK_GIT_TOKEN_KEY`만 필요합니다. 나머지는
저장소를 환경 변수로 연결할 때 사용합니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_GIT_TOKEN_KEY` | 무작위 | 설정 화면에서 저장한 액세스 토큰을 암호화하는 키입니다. `openssl rand -base64 32`로 만듭니다. 비워 두면 다시 시작한 뒤 토큰을 새로 입력해야 합니다. |
| `DORACK_GIT_ENABLED` | — | 환경 변수로 저장소를 연결하려면 `true`로 설정합니다. |
| `DORACK_GIT_REMOTE` | — | 저장소의 HTTPS 주소 |
| `DORACK_GIT_BRANCH` | `main` | 브랜치 |
| `DORACK_GIT_USERNAME` | — | Git 서버의 사용자 이름. GitHub에서는 비워 둡니다. |
| `DORACK_GIT_TOKEN` | — | 저장소에 쓰기 권한이 있는 액세스 토큰 |
| `DORACK_GIT_AUTHOR_NAME` | `dorack` | 커밋 작성자의 이름 |
| `DORACK_GIT_AUTHOR_EMAIL` | `dorack@localhost` | 커밋 작성자의 이메일 |

환경 변수로 정한 항목은 설정 화면에서 바꿀 수 없습니다. 설정 화면에 저장한 값이 있어도 환경 변수의 값을
사용합니다.

## Postgres (필수)

Docker Compose에서는 `POSTGRES_PASSWORD`만 `.env`에 있습니다. 나머지는 `compose.yaml`에서 정하므로 바꿀 수
없습니다. 쿠버네티스에서는 사용자 이름과 비밀번호를 `dorack-db` Secret에 적습니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `POSTGRES_HOST` | 클러스터 내부 주소 | 데이터베이스 서버의 주소 |
| `POSTGRES_PORT` | `5432` | 포트 |
| `POSTGRES_DB` | `dorack` | 데이터베이스 이름 |
| `POSTGRES_USERNAME` | — | 사용자 이름. 필수입니다. |
| `POSTGRES_PASSWORD` | — | 비밀번호. 필수입니다. |

`POSTGRES_HOST`의 기본값은 `deploy/postgres`로 만든 데이터베이스의 주소인
`dorack-postgres.dorack.svc.cluster.local`입니다.

## 런북 및 기타

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `DORACK_RUNBOOKS_DIR` | `/runbooks` | 런북 파일을 저장하는 폴더. Docker Compose에서는 바꿀 수 없습니다. |
