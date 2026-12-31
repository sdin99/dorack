---
title: 쿠버네티스
description: 저장소의 매니페스트로 쿠버네티스 클러스터에 Dorack을 설치하는 방법.
---

배포된 이미지 `ghcr.io/sdin99/dorack`과 저장소의 Kustomize 매니페스트로 설치합니다.
네임스페이스, 이미지, 스토리지 클래스처럼 클러스터마다 다른 값은 오버레이에 직접 작성합니다.

## 요구 사항

- x86-64 또는 ARM64 노드와 스토리지 클래스가 있는 쿠버네티스 클러스터
- Kustomize가 포함된 `kubectl`(1.14부터 내장)
- HTTPS로 접속하려면 Ingress 컨트롤러와 cert-manager

## 1. 매니페스트 내려받기

`<version>`에는 [릴리스](https://github.com/sdin99/dorack/releases) 태그를 넣습니다.

```bash
git clone --depth 1 --branch <version> https://github.com/sdin99/dorack
cd dorack
```

## 2. Secret 만들기

데이터베이스 계정은 `dorack-db`에, 암호화 키와 관리자 비밀번호는 `dorack-app`에 저장합니다.

```bash
kubectl create namespace dorack

kubectl create secret generic dorack-db -n dorack \
  --from-literal=POSTGRES_USERNAME=dorack \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 32)"

kubectl create secret generic dorack-app -n dorack \
  --from-literal=DORACK_AUTH_SECRET="$(openssl rand -base64 48)" \
  --from-literal=DORACK_GIT_TOKEN_KEY="$(openssl rand -base64 32)" \
  --from-literal=DORACK_ADMIN_PASSWORD="$(openssl rand -hex 16)"
```

암호화 키를 잃어버리면 저장된 토큰과 API 키를 다시 사용할 수 없으므로
[백업](/ko/docs/backup/#쿠버네티스)에 포함합니다. Secret을 파일로 관리한다면 `examples/` 폴더의 예제를
사용합니다.

## 3. 오버레이 작성

최소한의 오버레이는 다음과 같습니다. 주석을 단 전체 템플릿은
[`deploy/base/README.md`](https://github.com/sdin99/dorack/blob/main/deploy/base/README.md)에
있습니다.

```yaml
# kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: dorack
resources:
  # https://github.com/sdin99/dorack/releases 의 릴리스 태그로 고정합니다.
  # 브랜치 ref는 누군가 push할 때마다 바뀝니다.
  - github.com/sdin99/dorack//deploy/base?ref=<version>
images:
  # digest로 고정합니다. 태그는 다른 이미지로 옮겨질 수 있습니다.
  - name: ghcr.io/sdin99/dorack
    digest: sha256:...   # 해당 버전의 GHCR 패키지 페이지에서 확인
patches:
  - target: { kind: Deployment, name: dorack }
    patch: |
      apiVersion: apps/v1
      kind: Deployment
      metadata: { name: dorack }
      spec:
        template:
          spec:
            containers:
              - name: dorack
                env:
                  - name: POSTGRES_HOST
                    value: dorack-postgres.dorack.svc.cluster.local
                  - name: POSTGRES_DB
                    value: dorack
  - target: { kind: PersistentVolumeClaim, name: dorack-runbooks }
    patch: |
      - op: add
        path: /spec/storageClassName
        value: <your-storage-class>
```

## 4. 적용

`deploy/postgres/statefulset.yaml`의 `storageClassName`을 클러스터의 스토리지 클래스로 바꾼 뒤
적용합니다. 기본값은 `local-path`입니다.

```bash
kubectl apply -f deploy/postgres/
kubectl apply -k path/to/your/overlay
```

데이터베이스 테이블은 Dorack이 시작할 때 자동으로 만듭니다.

## 5. 로그인

로컬에서 먼저 확인하려면 포트 포워딩을 사용합니다.

```bash
kubectl port-forward -n dorack svc/dorack 8080:80
```

[http://localhost:8080](http://localhost:8080)을 엽니다. 사용자 이름은 `admin`이고, 비밀번호는 다음
명령으로 확인합니다.

```bash
kubectl get secret -n dorack dorack-app -o jsonpath='{.data.DORACK_ADMIN_PASSWORD}' | base64 -d
```

기본 설정에서는 로그인 세션을 HTTPS로만 전송하므로, HTTP로 접속하면 브라우저에 따라 로그인이
유지되지 않습니다. 이때는 `dorack-app` Secret에 `DORACK_COOKIE_SECURE: "false"`를 추가하고
Dorack을 재시작합니다.

계속 사용하려면 [Ingress로 HTTPS를 설정](/ko/docs/reverse-proxy/#쿠버네티스)합니다.

## 업데이트

오버레이의 `ref`와 이미지 `digest`를 새 버전으로 바꾸고 다시 적용합니다. 두 값은 Dorack의 **설정 → 외부 알림 → 새 버전 알림**에서
**지금 확인**을 누르면 나옵니다. 새 버전이 시작되는 동안 몇 초간 접속이 끊깁니다.

업데이트하기 전에 [백업](/ko/docs/backup/#쿠버네티스)하거나, 오버레이에서
[업데이트 직전 백업](/ko/docs/backup/#업데이트-직전-백업)을 켭니다.

## 업데이트 PR

Argo CD나 Flux처럼 GitHub 저장소에서 클러스터를 배포한다면, 그 저장소의 워크플로가 새 버전마다 PR을 만들 수 있습니다. Dorack은 링크에
사용할 저장소 주소만 저장합니다. 토큰이 필요하지 않으며, 저장소나 클러스터를 직접 바꾸지 않습니다.

1. Dorack의 **설정 → 외부 알림**에서 **배포 저장소** 옆의 **연결**을 누릅니다.
2. 저장소와 오버레이 폴더를 입력합니다. 폴더를 비워 두면 저장소 전체에서 찾습니다.
3. 화면에 나온 파일을 복사해 저장소의 기본 브랜치에 `.github/workflows/dorack-update.yml`로 추가합니다. 그런 다음 Dorack에서
   **저장**을 누릅니다.
4. GitHub 저장소의 **Settings → Actions → General**에서 **Allow GitHub Actions to create and approve pull requests**를
   켭니다.

워크플로는 하루에 한 번 새 버전을 확인합니다. 바로 실행하려면 저장소의 **Actions → Update Dorack**에서 **Run workflow**를 누릅니다.

### PR이 바꾸는 내용

오버레이의 `ref`와 `digest`만 바꿉니다. 두 값은 [위의 예시](#3-오버레이-작성)처럼 각각 한 줄에 있어야 합니다. PR을 만들기 전에
릴리스의 서명이 맞는지, 이미지가 있는지, 바꾼 오버레이가 렌더링되는지 확인합니다.

더 새로운 버전이 나오면 열려 있는 PR을 갱신합니다. 병합하지 않고 닫은 버전은 워크플로를 직접 실행할 때만 다시 제안합니다.

### 적용

PR을 병합합니다. 자동 동기화를 사용하면 Argo CD나 Flux가 몇 분 안에 적용합니다. 그렇지 않으면 직접 동기화하거나
`kubectl apply -k`를 실행합니다.

새 버전이 시작되지 않으면 Dorack 화면도 열리지 않습니다. 병합한 PR에서 **Revert**를 누르고, 새로 만들어진 PR을 병합합니다. 이전 버전은
현재 데이터베이스를 그대로 사용해 시작합니다. 이 방법으로 되돌릴 수 없는 버전이면 릴리스 노트에 안내하며, 이때는
[백업을 복원](/ko/docs/backup/#쿠버네티스)합니다.

### PR이 생기지 않을 때

저장소의 **Actions**에서 **Update Dorack**의 마지막 실행을 엽니다. 요약에 필요한 조치가 나옵니다.

| 상황 | 조치 |
|---|---|
| 워크플로가 한동안 실행되지 않음 | 공개 저장소에서 60일 동안 활동이 없으면 GitHub가 예약 실행을 끕니다. **Actions**에서 워크플로를 다시 켭니다. |
| PR의 다른 검사가 시작되지 않음 | 워크플로가 만든 PR이라 승인을 기다립니다. **Approve workflows to run**을 누릅니다. |
| 오버레이에 KSOPS 같은 플러그인이 필요함 | 워크플로에서 렌더링할 수 없어 PR에 그 내용을 적습니다. 바뀐 내용을 확인한 뒤 병합합니다. |
| 공식 서명이 없는 버전 | PR을 만들지 않습니다. 두 값을 직접 바꿉니다. |
