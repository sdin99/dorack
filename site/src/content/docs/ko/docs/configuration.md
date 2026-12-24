---
title: 환경 변수
description: Dorack을 설정하는 환경 변수.
---

Dorack은 설정을 환경 변수에서 읽습니다. Docker Compose에서는 `.env` 파일에, 쿠버네티스에서는
`dorack-app` Secret에 적습니다. 전체 목록은
[`api/.env.example`](https://github.com/sdin99/dorack/blob/main/api/.env.example) 파일에
있으며, 자주 쓰는 항목은 아래와 같습니다.

## Postgres (필수)

| 변수                | 기본값      | 비고                        |
| ------------------- | ----------- | --------------------------- |
| `POSTGRES_HOST`     | `localhost` |                             |
| `POSTGRES_PORT`     | `5432`      |                             |
| `POSTGRES_DB`       | `dorack`    |                             |
| `POSTGRES_USERNAME` | `dorack`    |                             |
| `POSTGRES_PASSWORD` | —           | 필수                        |

## 인증

| 변수                     | 기본값 | 비고                                                                |
| ------------------------ | ------ | ------------------------------------------------------------------- |
| `DORACK_AUTH_SECRET`     | 무작위 | 세션 토큰과 API 키를 해시할 때 쓰는 비밀값입니다. 반드시 설정합니다. 아래 주의 사항을 참고하십시오. `openssl rand -base64 48`로 생성합니다. |
| `DORACK_ADMIN_USERNAME`  | `admin` | 초기 관리자 사용자                                                 |
| `DORACK_ADMIN_PASSWORD`  | 무작위 | 설정하지 않으면 첫 시작 때 생성되어 로그에 한 번 출력됩니다.        |
| `DORACK_COOKIE_SECURE`   | `true` | 로컬에서 평문 HTTP로 접속할 때만 `false`로 설정합니다.              |
| `DORACK_ALLOWED_ORIGINS` | —      | 쉼표로 구분한 CORS 허용 목록. 웹 UI를 api와 다른 origin에서 제공할 때만 필요합니다. |
| `DORACK_TRUSTED_PROXIES` | —      | 리버스 프록시의 IP 주소나 대역. 쉼표로 구분합니다. [리버스 프록시와 HTTPS](/ko/docs/reverse-proxy/#dorack-설정)를 참고하십시오. |

:::caution[API 키를 만들기 전에 `DORACK_AUTH_SECRET`을 설정하십시오]
빈 값이나 Compose·Kubernetes 문서의 예시값은 미설정으로 처리합니다.
이 경우 외부 상태 조회와 원격 MCP가 꺼집니다. 설치할 때 한 번 생성하고
모든 복제본에서 같은 값을 사용하십시오.

`DORACK_AUTH_SECRET` 값이 없으면 api가 시작할 때마다 새 값을 생성합니다. 재시작하면 모든
세션이 끊기고 모든 API 키가 동작하지 않습니다(요청이 `401`을 돌려줍니다). 그러면 키를 새로
만들고 그 키를 쓰는 도구를 모두 고쳐야 합니다. [2차 인증](/ko/docs/sign-in/) 번호도 쓸 수 없게
되며, 복구 코드는 계속 쓸 수 있습니다.

키가 이미 있는 상태에서 `DORACK_AUTH_SECRET` 값을 설정해도 기존 키는 같은 이유로 동작하지
않습니다. 먼저 설정합니다.
:::

## 헬스 수집기

| 변수                         | 기본값  | 비고                                        |
| ---------------------------- | ------- | ------------------------------------------- |
| `DORACK_HEALTH_ENABLED`      | `true`  | `false`로 설정하면 수집기를 끕니다.         |
| `DORACK_HEALTH_INTERVAL_MS`  | `30000` | 확인 주기(개발용 매니페스트는 5000)         |
| `DORACK_HEALTH_FRESHNESS_MULTIPLIER` | `2` | 검사 결과 유효 기간을 실제 검사 주기의 2~10배로 설정합니다. 개별 검사 설정이 우선합니다. |
| `DORACK_HEALTH_TIMEOUT_MS`   | `5000`  | 프로브별 타임아웃. 프로브마다 바꿀 수 있습니다. |

## 런북 및 기타

| 변수                   | 기본값  | 비고                                             |
| ---------------------- | ------- | ------------------------------------------------ |
| `DORACK_RUNBOOKS_DIR`  | —       | 런북 `.md` 파일을 두는 디렉터리                   |
| `PORT`                 | `3001`  | API 포트                                         |

## 런북 git 동기화

git 동기화는 선택 사항입니다. 쓰지 않으면 `DORACK_RUNBOOKS_DIR` 디렉터리의 파일이 원본이고
데이터베이스는 그 캐시입니다. git 원격 저장소는 이 디렉터리 위에 선택적으로 더하는
기능입니다.

| 변수                       | 기본값   | 비고                                               |
| -------------------------- | -------- | -------------------------------------------------- |
| `DORACK_GIT_ENABLED`       | —        | 환경 변수로 git을 설정할 때 필수입니다. 아래를 참고하십시오. |
| `DORACK_GIT_REMOTE`        | —        | clone과 push에 쓰는 URL                            |
| `DORACK_GIT_BRANCH`        | `main`   |                                                    |
| `DORACK_GIT_USERNAME`      | —        | GitHub이라면 비어 있지 않은 아무 값. 인증은 토큰이 합니다. |
| `DORACK_GIT_TOKEN`         | —        | 저장소 쓰기 권한이 있는 개인 액세스 토큰            |
| `DORACK_GIT_AUTHOR_NAME`   | `dorack` | 커밋 author                                        |
| `DORACK_GIT_AUTHOR_EMAIL`  | —        |                                                    |

:::caution[환경 변수로 git을 설정할 때는 `DORACK_GIT_ENABLED=true`를 설정하십시오]
git 동기화는 설정 화면이 데이터베이스에 저장하는 값으로 켜집니다. 환경 변수만으로
설정하면 그 값이 없으므로 git 동기화가 꺼진 채로 남습니다.

`DORACK_GIT_REMOTE`와 `DORACK_GIT_TOKEN`만 설정하면 동기화하지 않으며,
`/api/git/pull`은 `412 not configured`를 돌려줍니다.
:::

환경 변수는 설정 화면에서 저장한 값보다 우선하며, 필드마다 따로 적용됩니다. 설정 화면은
환경 변수로 정해진 필드를 비활성화하고 각 값이 어디서 왔는지 표시합니다. UI에서 먼저
설정한 필드를 나중에 환경 변수로 설정하면 환경 변수 값이 쓰입니다.

`DORACK_GIT_TOKEN_KEY`는 설정 화면에서 저장해 데이터베이스에 보관하는 토큰을 암호화합니다.
환경 변수로만 git을 설정한다면 필요하지 않습니다. 설정한다면 base64로 인코딩한 정확히
32바이트 값이어야 하며(`openssl rand -base64 32`), 그렇지 않으면 api가 시작하지 않습니다.

설정 화면에서 저장소를 연결하고 충돌을 해결하는 방법은 [런북 Git 동기화](/ko/docs/git-sync/)에
있습니다. Proxmox와 PostgreSQL의 접속 정보는 [외부 시스템 연동](/ko/docs/adapters/)에서 설명합니다.
