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

새 버전이 나온 것을 종 버튼에서 확인하려면 [새 버전 알림](/ko/docs/notifications/#새-버전-알림)을 켭니다.

1. 먼저 [백업](#백업)합니다.
2. [릴리스 페이지](https://github.com/sdin99/dorack/releases)에서 바뀐 내용을 확인합니다.
3. 새 `compose.yaml`을 내려받아 적용합니다.

```bash
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose up -d --wait
```

`.env`와 데이터는 그대로 유지됩니다. 데이터베이스는 시작할 때 새 버전에 맞게 자동으로 바뀝니다.
에이전트는 [따로 업데이트](/ko/docs/agent/#에이전트-업데이트와-제거)합니다.

## 이전 버전으로 되돌리기

새 버전이 데이터베이스를 바꿨을 수 있으므로 버전과 데이터를 함께 되돌립니다. 업데이트하기 전에 백업한
`compose.yaml`을 다시 넣고 [복원](#복원) 명령을 실행합니다. 백업한 뒤에 바뀐 내용은 사라집니다.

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

업데이트할 때는 백업한 뒤 오버레이의 `ref`와 이미지 `digest`를 새 버전으로 바꾸고 다시 적용합니다.
