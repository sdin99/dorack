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
