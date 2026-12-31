---
title: 백업과 업데이트
description: Dorack의 데이터를 백업하고 복원하는 방법, 새 버전으로 업데이트하고 되돌리는 방법.
---

이 페이지의 명령은 `compose.yaml`이 있는 폴더에서 실행합니다. 쿠버네티스에서는
[아래 명령](#쿠버네티스)을 사용합니다.

## 백업

```bash
docker compose exec -T postgres pg_dump -U dorack -Fc dorack > dorack.dump
docker compose exec -T dorack tar -C /runbooks -cf - . > runbooks.tar
```

Dorack을 중지할 필요는 없습니다. 두 파일의 시점이 어긋나지 않도록 백업하는 동안에는 런북을
수정하지 않습니다.

다음 파일을 다른 서버나 저장 장치에 함께 보관합니다.

| 파일 | 내용 |
| --- | --- |
| `dorack.dump` | 노드, 연결, 모니터링 설정과 기록, 계정, 런북 버전 |
| `runbooks.tar` | 런북과 첨부 파일 |
| `.env` | 비밀번호, 암호화 키, 설정 |
| `compose.yaml`, `compose.override.yaml` | 설치한 버전과 컨테이너 구성 |

`.env`가 없으면 저장된 Git 토큰, API 키, 2차 인증을 다시 사용할 수 없습니다. 이 파일이 든 백업은 다른
사람이 읽을 수 없는 곳에 둡니다.

## 복원

:::danger
지금 있는 데이터를 모두 지우고 백업의 데이터로 바꿉니다.
:::

새 서버에서는 Docker를 설치하고 백업한 파일을 모두 한 폴더에 넣은 뒤 같은 명령을 실행합니다.

```bash
docker compose up -d --wait postgres
docker compose stop dorack

docker compose exec -T postgres dropdb -U dorack --force dorack
docker compose exec -T postgres createdb -U dorack dorack
docker compose exec -T postgres pg_restore -U dorack -d dorack < dorack.dump

docker compose run --rm -T --no-deps dorack \
  sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' < runbooks.tar

docker compose up -d --wait
```

비밀번호와 2차 인증도 백업한 시점의 값으로 돌아갑니다. Dorack의 주소가 바뀌었다면 에이전트를
[다시 연결](/ko/docs/agent/#에이전트-설치)합니다.

## 업데이트

**설정 → 외부 알림 → 새 버전 알림**에서 **지금 확인**을 누르면 새 버전이 나왔는지 확인합니다.
[새 버전 알림](/ko/docs/notifications/#새-버전-알림)을 켜면 종 버튼에도 표시됩니다. 새 버전이 있으면 설치한 방법에 맞는
업데이트 방법이 나옵니다. 같은 서버의 에이전트에 [허용하면](/ko/docs/agent/#도락-업데이트) 이 창에서 바로 업데이트할 수 있습니다.

Linux 서버에서는 [릴리스 페이지](https://github.com/sdin99/dorack/releases)에서 바뀐 내용을 확인하고 다음 명령을 실행합니다.

```bash
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/update.sh
sh update.sh
```

스크립트는 다음 순서로 진행합니다.

1. Dorack이 실행되는 동안 새 버전을 내려받습니다.
2. Dorack을 멈추고 데이터베이스, 런북, `compose.yaml`을 `backups` 폴더에 백업합니다.
3. `compose.yaml`을 바꾸고 새 버전을 시작합니다. 데이터베이스는 시작할 때 새 버전에 맞게 자동으로 바뀝니다.
4. 새 버전이 시작되지 않으면 이전 버전과 데이터로 되돌립니다. 새 버전이 남긴 로그는 백업 폴더의 `dorack.log`에 있습니다.

업데이트하는 동안 몇 초 정도 접속이 끊깁니다. 데이터베이스가 크면 더 걸립니다. `.env`는 그대로 유지됩니다. 백업은 최근 3개를
보관하며, `.env`는 백업에 들어가지 않습니다. 다른 서버에 보관할 백업은 [백업](#백업)의 명령으로 만듭니다.

업데이트하는 도중에 서버가 꺼졌다면 스크립트를 다시 실행합니다. 중단된 업데이트를 먼저 마치거나 되돌립니다.

에이전트는 [따로 업데이트](/ko/docs/agent/#에이전트-업데이트와-제거)합니다.

### 스크립트가 멈춘 경우

다음 메시지가 나오면 바뀐 것은 없습니다.

| 메시지 | 해결 방법 |
| --- | --- |
| `compose.yaml was changed by hand` | 고친 내용을 `compose.override.yaml`로 옮깁니다. Docker Compose가 이 파일도 함께 읽습니다. 그런 다음 메시지에 나온 명령으로 원래 `compose.yaml`을 내려받습니다. |
| `Dorack was started from …, not from this folder` | 메시지에 나온 폴더로 이동합니다. Portainer를 사용하면 [스택에서 업데이트](/ko/docs/compose/#portainer에-설치)합니다. |
| `Dorack was started with more files than this would use` | 메시지에 나온 줄을 `.env`에 추가합니다. 그러면 업데이트할 때도 함께 지정했던 파일을 사용합니다. |
| `Docker does not answer` | `sudo`를 붙이거나 Docker를 사용할 수 있는 계정으로 실행합니다. |
| `needs a new major version of PostgreSQL` | 해당 릴리스의 안내를 따릅니다. |

### Windows와 macOS

먼저 [백업](#백업)합니다. 그런 다음 새 `compose.yaml`을 내려받아 적용합니다. Windows PowerShell에서는 `curl` 대신
`curl.exe`를 사용합니다.

```bash
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose up -d --wait
```

## 이전 버전으로 되돌리기

새 버전이 데이터베이스를 바꿨을 수 있으므로 버전과 데이터를 함께 되돌립니다. 백업한 뒤에 바뀐 내용은 사라집니다.

1. 업데이트하기 전에 만든 백업에서 `compose.yaml`, `dorack.dump`, `runbooks.tar`를 Dorack 폴더로 복사합니다. 스크립트가
   만든 백업은 `backups` 폴더에 있고, 이름에 날짜와 이전 버전이 들어 있습니다.
2. [복원](#복원) 명령을 실행합니다.

## 쿠버네티스

백업합니다.

```bash
kubectl exec -n dorack statefulset/dorack-postgres -- pg_dump -U dorack -Fc dorack > dorack.dump
kubectl exec -n dorack deploy/dorack -- tar -C /runbooks -cf - . > runbooks.tar
kubectl get secret -n dorack dorack-db dorack-app -o yaml > dorack-secrets.yaml
```

복원합니다. 새 클러스터에서는 백업한 Secret으로 먼저 [설치](/ko/docs/kubernetes/)합니다.

```bash
kubectl exec -i -n dorack deploy/dorack -- \
  sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' < runbooks.tar

kubectl scale -n dorack deploy/dorack --replicas=0
kubectl wait -n dorack --for=delete pod -l app=dorack --timeout=60s

kubectl exec -n dorack statefulset/dorack-postgres -- dropdb -U dorack --force dorack
kubectl exec -n dorack statefulset/dorack-postgres -- createdb -U dorack dorack
kubectl exec -i -n dorack statefulset/dorack-postgres -- pg_restore -U dorack -d dorack < dorack.dump

kubectl scale -n dorack deploy/dorack --replicas=1
```

업데이트할 때는 백업한 뒤 오버레이의 `ref`와 이미지 `digest`를 새 버전으로 바꾸고 다시 적용합니다. 두 값은 **설정 → 외부 알림 →
새 버전 알림**에서 **지금 확인**을 누르면 나옵니다.
