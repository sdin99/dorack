---
title: 문제 해결
description: Dorack을 운영할 때 흔히 생기는 문제와 해결 방법.
---

이 페이지의 명령은 [쿠버네티스](/ko/docs/kubernetes/)에 설치한 경우를 기준으로 합니다. Docker
Compose에서는 다음과 같이 바꿔 실행합니다.

| 쿠버네티스 | Docker Compose |
| --- | --- |
| `kubectl logs -n dorack deploy/dorack` | `docker compose logs dorack` |
| `kubectl exec -n dorack deploy/dorack --` | `docker compose exec dorack` |
| `dorack-app` Secret 수정 후 재시작 | `.env` 수정 후 `docker compose up -d --wait` |

## 파드가 Ready가 되지 않는다

`kubectl describe pod`로 원인을 확인합니다. 흔한 원인은 대부분 오버레이에 있습니다.

| `kubectl get pods` 표시 | 원인 |
| --- | --- |
| `CreateContainerConfigError` | `dorack-db` Secret이 없습니다. 이 Secret에는 기본값이 없는 `POSTGRES_USERNAME`과 `POSTGRES_PASSWORD`가 들어 있어서, 없으면 파드가 시작되지 않습니다. 오류 메시지에 없는 Secret 이름이 나옵니다. `dorack-app` Secret은 선택 사항이며 이 오류의 원인이 아닙니다. |
| `Pending`, 이벤트 `pod has unbound immediate PersistentVolumeClaims` | 런북 PVC에 스토리지 클래스가 없습니다. base는 스토리지 클래스를 지정하지 않으므로 오버레이에서 지정합니다. |
| `ImagePullBackOff` | 고정한 이미지를 받을 수 없습니다. digest로 고정했다면 해당 버전의 GHCR 패키지 페이지와 비교합니다. 가리키는 태그가 없는 digest는 레지스트리에서 삭제될 수 있습니다. |

파드가 Running인데 Ready가 되지 않으면 로그를 확인합니다. readiness 프로브는
`/api/health`를 호출합니다. 대개 PostgreSQL에 연결하지 못하는 경우입니다. api는 최대
60초 동안 마이그레이션을 다시 시도하며, 시도할 때마다 `[migrate] postgres not reachable`
메시지를 남깁니다.

## 로그인은 성공하는데 다음 요청이 401

로그인 폼에서 `POST /api/auth/login → 200`이 나온 뒤, 다음 요청에서
`GET /api/auth/me → 401`이 나옵니다.

**원인**: `kubectl port-forward`처럼 평문 HTTP로 접속하고 있습니다. 세션 쿠키에 `Secure`
속성이 있으므로 브라우저가 HTTP로는 쿠키를 보내지 않습니다.

**해결**: 다음 중 하나를 사용합니다.

- [HTTPS를 설정](/ko/docs/reverse-proxy/)합니다.
- 로컬 테스트라면 `dorack-app` Secret에 `DORACK_COOKIE_SECURE: "false"`를 설정하고
  재시작합니다.

```bash
kubectl patch secret dorack-app -n dorack --type=merge \
  -p '{"stringData":{"DORACK_COOKIE_SECURE":"false"}}'
kubectl rollout restart deploy/dorack -n dorack
```

## `relation "auth.users" does not exist`

api는 시작할 때 마이그레이션을 실행하므로, 이 오류는 마이그레이션이 실패했다는 뜻입니다.
api 로그에서 원인을 확인합니다. 대개 데이터베이스에 연결하지 못한 경우입니다.
마이그레이션을 직접 실행하려면 다음 명령을 씁니다.

```bash
kubectl exec -n dorack deploy/dorack -- node dist/db/migrate.js
```

api가 시작할 때 실행하는 것과 같은 마이그레이션 코드입니다. 이미 적용된 마이그레이션은
건너뜁니다.

## 초기 관리자 비밀번호는 어디 있나?

`DORACK_ADMIN_PASSWORD` 값을 설정하지 않았다면 api가 첫 시작 때 비밀번호를 생성해 로그에
출력합니다.

```bash
kubectl logs -n dorack deploy/dorack | grep -A5 "Initial admin"
```

비밀번호는 관리자 사용자를 만들 때 한 번만 출력됩니다. 파드를 재시작해도 다시 출력되지
않습니다.

## 관리자 비밀번호를 잃어버렸다

서버에서 아래 명령을 실행합니다. 새 비밀번호를 출력하고 관리자의 세션을 모두 끊습니다.

```bash
kubectl exec -n dorack deploy/dorack -- node dist/cli/account.js reset-password
```

다른 사용자의 비밀번호를 바꿀 때나 휴대폰을 잃어버렸을 때는
[로그인할 수 없을 때](/ko/docs/sign-in/#로그인할-수-없을-때)를 참고하십시오.

## 비밀번호가 맞는데 시도 횟수를 넘었다고 나온다

Dorack이 리버스 프록시 뒤에 있어 모든 사람을 한 사람으로 세고 있습니다.
[`DORACK_TRUSTED_PROXIES`](/ko/docs/reverse-proxy/#dorack-설정) 값을 설정합니다. 제한은 15분
뒤에 풀리며, Dorack을 재시작해도 풀립니다.

## 파드를 재시작했더니 전원이 로그아웃됐다

`DORACK_AUTH_SECRET` 값이 설정되지 않아 api가 시작할 때마다 새 값을 생성합니다. 기존 세션을
쓸 수 없게 되고, API 키도 모두 동작하지 않아 스크립트가 `401`을 받습니다. `dorack-app`
Secret에 값을 설정한 뒤 API 키를 새로 만듭니다.

```bash
openssl rand -base64 48
# 출력을 dorack-app의 DORACK_AUTH_SECRET 값으로 추가한 뒤:
kubectl rollout restart deploy/dorack -n dorack
```
