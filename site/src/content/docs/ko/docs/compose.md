---
title: Docker Compose
description: Docker Compose로 설치한 Dorack의 설정, 접속 주소, 로그 확인, 제거 방법.
---

설치 방법은 [빠른 시작](/ko/docs/#1-설치)에 있습니다. 이 페이지의 명령은 `compose.yaml`이 있는
폴더에서 실행합니다.

## 파일과 데이터

| 이름 | 내용 |
| --- | --- |
| `compose.yaml` | 릴리스에서 내려받은 파일입니다. 업데이트할 때 새 파일로 바뀌므로 직접 수정하지 않습니다. |
| `.env` | 비밀번호, 암호화 키, 설정 |
| `compose.override.yaml` | 컨테이너를 추가하거나 구성을 바꿀 때 직접 만듭니다. |
| `dorack_pgdata` 볼륨 | 데이터베이스 |
| `dorack_runbooks` 볼륨 | 런북과 첨부 파일 |

## 설정 변경

`.env` 파일에 [환경 변수](/ko/docs/configuration/)를 적은 뒤 다음 명령으로 적용합니다.
`docker compose restart`는 바뀐 설정을 적용하지 않습니다.

```bash
docker compose up -d --wait
```

값에 `$`가 들어 있으면 작은따옴표로 묶습니다.

다음 두 값은 처음 설치할 때만 사용하므로 나중에 바꾸지 않습니다.

- `DORACK_ADMIN_PASSWORD`: 비밀번호는 **설정 → 계정**에서 변경합니다.
- `POSTGRES_PASSWORD`: 이 값만 바꾸면 Dorack이 데이터베이스에 연결하지 못합니다.

## 다른 컴퓨터에서 접속

기본 설정에서는 Dorack을 설치한 서버에서만 접속할 수 있습니다. 내 컴퓨터 한 대에서 열 때는
[SSH 연결](/ko/docs/#2-로그인)로 충분합니다.

여러 컴퓨터나 에이전트를 설치할 서버에서 접속하려면
[리버스 프록시와 HTTPS](/ko/docs/reverse-proxy/)를 설정합니다.

신뢰할 수 있는 내부 네트워크에서만 사용한다면 HTTPS 없이 서버의 IP 주소로 열 수도 있습니다.
`.env`에 주소를 추가합니다.

```bash
DORACK_BIND_ADDRESS=192.0.2.10
```

설정을 적용합니다.

```bash
docker compose up -d --wait
```

`http://192.0.2.10:18301`로 접속합니다. `localhost`로는 SSH 연결을 사용해도 더 이상 열리지 않습니다.
같은 서버의 에이전트와 정기 작업이 `localhost` 주소를 사용하고 있었다면, 에이전트를
[다시 연결](/ko/docs/agent/#에이전트-설치)하고 정기 작업의 명령에 있는 주소를 바꿉니다.
포트는 `DORACK_BIND_PORT`로 바꿉니다.

:::caution
HTTP에서는 비밀번호와 로그인 세션이 암호화되지 않습니다. 이 주소를 인터넷에 공개하지 마십시오.
Docker가 여는 포트에는 `ufw`와 같은 서버 방화벽 규칙이 적용되지 않을 수 있습니다.
:::

## 상태와 로그

| 작업 | 명령 |
| --- | --- |
| 상태 확인 | `docker compose ps` |
| 로그 보기 | `docker compose logs -f dorack` |
| 중지 | `docker compose stop` |
| 다시 시작 | `docker compose start` |

서버를 재부팅하면 Dorack도 자동으로 시작합니다. 직접 중지한 경우에는 시작하지 않습니다.

## Windows에 설치

Docker Desktop을 설치하고 PowerShell에서 실행합니다.

```powershell
mkdir dorack; cd dorack
curl.exe -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init | Add-Content .env
docker compose up -d --wait
```

`>> .env`는 사용하지 않습니다. Windows PowerShell 5.1은 UTF-16으로 저장하므로 Docker가 파일을
읽지 못합니다. [백업과 복원](/ko/docs/backup/) 명령은 WSL 터미널에서 실행합니다.

## Portainer에 설치

Docker Standalone 환경에서 사용합니다.

1. 서버에서 [빠른 시작](/ko/docs/#1-설치)의 명령을 세 번째 줄까지 실행해 `compose.yaml`과 `.env`를
   만듭니다.
2. Portainer에서 **Stacks → Add stack**을 누르고 이름에 `dorack`을 입력합니다.
3. **Web editor**에 `compose.yaml`의 내용을 붙여넣습니다.
4. **Environment variables**에서 **Advanced mode**를 누르고 `.env`의 내용을 붙여넣습니다. 맨 아래에
   다음 줄을 추가합니다.

   ```bash
   DORACK_ENV_FILE=stack.env
   ```

5. **Deploy the stack**을 누르고 [로그인](/ko/docs/#2-로그인)합니다.

설정을 바꿀 때는 스택의 **Editor** 탭에서 환경 변수를 고치고 **Update the stack**을 누릅니다. 업데이트할
때는 같은 곳의 내용을 새 릴리스의 `compose.yaml`로 바꿉니다.

[백업과 복원](/ko/docs/backup/) 명령은 1번에서 만든 폴더에서 실행합니다. 스택 이름이 `dorack`이어야
합니다. 복원할 때는 폴더의 파일을 사용하므로, Portainer에서 바꾼 내용은 폴더의 `.env`와
`compose.yaml`에도 적용해 둡니다.

## 제거

컨테이너만 제거합니다. 데이터는 볼륨에 남습니다.

```bash
docker compose down
```

데이터까지 모두 제거합니다.

```bash
docker compose down -v
```

:::danger
`-v`는 데이터베이스와 런북을 삭제합니다. 백업이 없으면 복구할 수 없습니다.
:::
