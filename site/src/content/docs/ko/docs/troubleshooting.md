---
title: 문제 해결
description: Dorack이 시작되지 않거나 로그인할 수 없을 때의 원인과 해결 방법.
---

원인은 대부분 Dorack의 로그에 나옵니다. Docker Compose 명령은 `compose.yaml`이 있는 폴더에서 실행합니다.

```bash
# Docker Compose
docker compose logs --tail 50 dorack

# 쿠버네티스
kubectl logs -n dorack deploy/dorack --tail 50
```

다음 기능의 문제는 각 페이지에서 설명합니다.

- [에이전트의 데이터 수신이 끊겼을 때](/ko/docs/agent/#데이터-수신이-끊겼을-때)
- [AI 앱이 연결되지 않을 때](/ko/docs/ai/#연결되지-않을-때)
- [API 키 요청이 거부될 때](/ko/docs/api/#상태-조회)
- [Git 변경을 자동으로 합칠 수 없을 때](/ko/docs/git-sync/#자동으로-합칠-수-없을-때)

## 설치 명령이 실행되지 않는다

- `Command 'docker' not found`, `docker: command not found`: Docker가 없습니다.
  [Docker를 설치](/ko/docs/#요구-사항)합니다.
- `unknown flag: --rm`, `unknown shorthand flag: 'd' in -d`: Docker Compose v2가 없습니다. Ubuntu에서는
  `sudo apt install docker-compose-v2`로 설치합니다.
- `permission denied while trying to connect to the Docker daemon socket`: 계정에 Docker를 사용할 권한이 없습니다.
  `sudo usermod -aG docker $USER`를 실행한 뒤 로그아웃하고 다시 로그인합니다.

해결한 뒤에는 실패한 명령부터 다시 실행합니다.

## Dorack이 시작되지 않는다

### Docker Compose

`docker compose up -d --wait`가 출력한 메시지를 확인합니다.

- `port is already allocated`: 다른 프로그램이 같은 포트를 사용하고 있습니다. `.env`에서 `DORACK_BIND_PORT`를 다른 번호로
  바꿉니다.
- `cannot assign requested address`: `DORACK_BIND_ADDRESS`를 이 서버의 IP 주소로 바꿉니다.
- `dorack-1 is unhealthy`: Dorack이 시작하지 못했습니다. 로그에서 원인을 확인합니다.

로그에 나오는 메시지별 해결 방법은 다음과 같습니다.

- `password authentication failed`: 설치한 뒤에 `POSTGRES_PASSWORD`를 바꿨습니다. `.env`를 이전 값으로 되돌립니다.
- `postgres not reachable`: 데이터베이스가 시작되지 않았습니다. `docker compose logs postgres`를 확인합니다.
- `DORACK_GIT_TOKEN_KEY must be 32 bytes base64`: `openssl rand -base64 32`로 만든 값을 넣습니다.

### 쿠버네티스

`kubectl get pods -n dorack`과 `kubectl describe pod -n dorack`으로 상태를 확인합니다.

- `CreateContainerConfigError`: `dorack-db` Secret이 없습니다.
  [Secret을 만듭니다](/ko/docs/kubernetes/#2-secret-만들기).
- `Pending`과 `unbound immediate PersistentVolumeClaims`: 오버레이에서 런북 PVC의 `storageClassName`을 지정합니다.
- `ImagePullBackOff`: 오버레이의 digest가 해당 버전의 GHCR 패키지 페이지에 있는 값과 같은지 확인합니다.
- `Running`이지만 Ready가 아님: 대부분 데이터베이스에 연결하지 못한 경우입니다. 로그에 `postgres not reachable`이 있으면
  `POSTGRES_HOST`와 데이터베이스 파드를 확인합니다.

## 로그인했는데 다시 로그인 화면이 나온다

HTTP로 접속하고 있으면 브라우저가 로그인 세션을 저장하지 않습니다. [HTTPS를 설정](/ko/docs/reverse-proxy/)해
HTTPS 주소로 접속합니다.

HTTP로 접속해야 한다면 `DORACK_COOKIE_SECURE`를 `false`로 바꿉니다. Docker Compose에서는 `.env`를 고치고
`docker compose up -d --wait`를 실행합니다. 쿠버네티스에서는 다음과 같이 바꿉니다.

```bash
kubectl patch secret dorack-app -n dorack --type=merge \
  -p '{"stringData":{"DORACK_COOKIE_SECURE":"false"}}'
kubectl rollout restart deploy/dorack -n dorack
```

## 초기 관리자 비밀번호는 어디 있나?

Docker Compose로 설치했다면 `.env`에 있습니다.

```bash
grep DORACK_ADMIN_PASSWORD .env
```

쿠버네티스에서는 `dorack-app` Secret에 있습니다.

```bash
kubectl get secret -n dorack dorack-app -o jsonpath='{.data.DORACK_ADMIN_PASSWORD}' | base64 -d
```

`DORACK_ADMIN_PASSWORD`를 설정하지 않았다면 Dorack이 처음 시작할 때 비밀번호를 만들어 로그에 한 번
출력합니다. 로그에서 `Initial admin user created`를 찾습니다.

이 비밀번호는 처음 로그인할 때만 사용합니다. 로그인한 뒤에 비밀번호를 바꿨다면 바꾼 비밀번호를 사용합니다.

## 관리자 비밀번호를 잃어버렸다

서버에서 다음 명령을 실행하면 새 비밀번호를 출력합니다. 관리자는 모든 기기에서 로그아웃됩니다.

```bash
# Docker Compose
docker compose exec dorack node dist/cli/account.js reset-password

# 쿠버네티스
kubectl exec -n dorack deploy/dorack -- node dist/cli/account.js reset-password
```

다른 사용자의 비밀번호를 바꾸거나 휴대폰을 잃어버렸을 때는
[로그인할 수 없을 때](/ko/docs/sign-in/#로그인할-수-없을-때)를 확인합니다.

## 비밀번호가 맞는데 시도 횟수를 넘었다고 나온다

리버스 프록시를 사용하면서 [`DORACK_TRUSTED_PROXIES`](/ko/docs/reverse-proxy/#dorack-설정)를 설정하지
않으면 모든 사용자의 로그인 실패 횟수를 합쳐서 셉니다. 이 값을 설정합니다. 제한은 15분이 지나거나 Dorack을
다시 시작하면 풀립니다.

## 다시 시작할 때마다 로그아웃된다

`DORACK_AUTH_SECRET`이 비어 있으면 시작할 때마다 새로 만듭니다. 로그인 세션과 함께 API 키도 사용할 수 없게
됩니다. 다음 명령으로 만든 값을 설정한 뒤 API 키를 다시 발급합니다.

```bash
openssl rand -base64 48
```

Docker Compose에서는 `.env`에 적고 `docker compose up -d --wait`를 실행합니다. 쿠버네티스에서는
`dorack-app` Secret에 추가하고 `kubectl rollout restart deploy/dorack -n dorack`을 실행합니다.

## 다른 문제가 있다

**설정 → 의견 보내기**에서 GitHub로 문제를 신고하거나 질문합니다. Dorack 버전도 이 창에 나옵니다.
비밀번호, 토큰, 내부 네트워크 주소는 빼고 적습니다.
