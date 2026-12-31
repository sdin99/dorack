---
title: 리버스 프록시와 HTTPS
description: 리버스 프록시를 연결해 Dorack에 HTTPS로 접속하는 방법.
---

다른 컴퓨터, 휴대폰, 에이전트에서 Dorack에 접속할 때는 HTTPS를 사용합니다. Dorack 앞에 둔 리버스
프록시가 인증서와 HTTPS 연결을 처리합니다.

사용 중인 리버스 프록시가 없으면 [Caddy](#caddy-추가)를 함께 설치하고, 있으면
[기존 리버스 프록시](#기존-리버스-프록시-연결)에 연결합니다. 그런 다음
[Dorack을 설정](#dorack-설정)합니다. 예시의 `dorack.example.com`은 실제 도메인으로 바꿉니다.

## Caddy 추가

Caddy는 인증서를 자동으로 발급하고 갱신합니다. 도메인이 이 서버를 가리켜야 하고, 인터넷에서
서버의 80번과 443번 포트에 접속할 수 있어야 합니다.

`compose.yaml`과 같은 폴더에 `compose.override.yaml` 파일을 만듭니다.

```yaml
services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    command: caddy reverse-proxy --from dorack.example.com --to dorack:3001
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - caddy:/data
    networks:
      - app

volumes:
  caddy:
```

### 내부 네트워크에서만 사용하는 도메인

먼저 도메인이 서버의 내부 IP 주소를 가리키게 합니다. 공유기의 DNS 설정이나 AdGuard Home, Pi-hole 같은
내부 DNS 서버에 등록합니다.

인터넷에서 접속할 수 없는 도메인은 인증서를 발급받을 수 없습니다. `command` 끝에
`--internal-certs`를 붙이면 Caddy가 자체 인증서를 만듭니다. Caddy를 시작한 뒤 루트 인증서를
내려받아, 브라우저를 쓰는 기기와 에이전트를 설치할 서버에 신뢰할 수 있는 인증서로 등록합니다.

```bash
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .
```

## 기존 리버스 프록시 연결

프록시의 위치에 따라 요청을 전달할 주소가 다릅니다.

| 프록시 위치 | 전달할 주소 |
| --- | --- |
| 같은 서버에 직접 설치 | `http://127.0.0.1:18301` |
| 같은 서버의 컨테이너 | `http://dorack:3001`. 프록시 컨테이너를 `dorack_app` 네트워크에 연결합니다. |
| 다른 서버 | `http://<Dorack 서버 IP>:18301`. [`DORACK_BIND_ADDRESS`](/ko/docs/compose/#다른-컴퓨터에서-접속)를 설정하고, 방화벽에서 프록시만 이 포트에 접속하도록 제한합니다. |

nginx는 다음과 같이 설정합니다. 첨부 파일은 25MB까지 올릴 수 있으므로 요청 크기 제한을 그보다 크게
둡니다.

```nginx
server {
    listen 443 ssl;
    server_name dorack.example.com;
    ssl_certificate     /etc/nginx/certs/dorack.crt;
    ssl_certificate_key /etc/nginx/certs/dorack.key;
    client_max_body_size 26m;

    location / {
        proxy_pass http://127.0.0.1:18301;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

프록시에서 별도의 로그인(SSO, 기본 인증)을 요구한다면 에이전트가 사용하는 경로를
[예외로 설정](/ko/docs/agent/#프록시에서-로그인을-요구할-때)합니다.

### 쿠버네티스

Ingress가 리버스 프록시 역할을 합니다. 저장소의 `examples/ingress.yaml` 파일을 복사해 호스트 이름과
TLS를 설정합니다.

## Dorack 설정

`.env` 파일에 두 값을 설정하고 `docker compose up -d --wait`로 적용합니다. 쿠버네티스에서는
`dorack-app` Secret에 추가합니다.

```bash
DORACK_COOKIE_SECURE=true
DORACK_TRUSTED_PROXIES=<프록시 주소>
```

`DORACK_COOKIE_SECURE`는 로그인 세션을 HTTPS로만 전송하게 합니다. 설정한 뒤에는 항상
`https://` 주소로 접속합니다.

`DORACK_TRUSTED_PROXIES`에는 프록시의 IP 주소나 대역을 적습니다. 여러 개는 쉼표로 구분하고, 요청이
프록시를 여러 개 거치면 모두 적습니다. 이 값이 없으면 모든 접속이 프록시 한 곳에서 온 것으로 보여,
[로그인 시도 제한](/ko/docs/sign-in/#로그인-시도-제한)을 모든 사용자가 함께 적용받습니다.

| 프록시 위치 | 값 |
| --- | --- |
| Dorack과 같은 서버 | `dorack_app` 네트워크의 대역 |
| 다른 서버 | 그 서버의 IP 주소 |
| 쿠버네티스 | 파드 네트워크의 대역 |

`dorack_app` 네트워크의 대역은 다음 명령으로 확인합니다.

```bash
docker network inspect dorack_app --format '{{(index .IPAM.Config 0).Subnet}}'
```

`docker compose down`으로 컨테이너를 제거했다가 다시 만들면 대역이 바뀔 수 있습니다. 로그에
`add it to DORACK_TRUSTED_PROXIES`가 나오면 값을 다시 확인합니다.

:::caution
직접 운영하는 프록시만 적으십시오. Dorack은 이 주소에서 온 요청의 `X-Forwarded-For` 헤더를 그대로
신뢰하므로, 목록에 있는 주소에서 접속할 수 있는 사람은 로그인 시도 제한을 피할 수 있습니다.
:::

## 에이전트 연결

에이전트를 연결할 때 **도락 서버 URL**에 `https://dorack.example.com`을 입력합니다.
