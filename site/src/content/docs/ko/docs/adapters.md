---
title: 외부 시스템 연동
description: Proxmox VE, node_exporter, 쿠버네티스, PostgreSQL에서 상태를 수집하는 방법.
---

TCP와 HTTP 검사는 바로 사용할 수 있습니다. 이 페이지에서는 접속 정보나 설치가 필요한 검사를 설정합니다.
systemd를 사용하는 Linux 서버와 Windows 서버에는 [에이전트](/ko/docs/agent/)를 권장합니다.

| 검사 방식 | 수집하는 것 | 필요한 것 |
| --- | --- | --- |
| [PROXMOX](#proxmox-ve) | Proxmox VE 버전, VM·컨테이너 수 | API 토큰 |
| [시스템](#node_exporter) | CPU·메모리·디스크 사용량, 가동 시간 | node_exporter |
| [K8S](#쿠버네티스) | 네임스페이스에 있는 워크로드와 [DB 클러스터](#db-클러스터)의 상태 | 클러스터 안에 설치한 Dorack |
| [PostgreSQL](#postgresql) | 버전, 데이터베이스 크기, 연결 수 | 읽기 전용 계정 |

접속 정보는 환경 변수로 설정합니다. Docker Compose에서는 `.env` 파일에 적은 뒤 `docker compose up -d`
명령으로 적용합니다. 쿠버네티스에서는 `dorack-app` Secret에 적고 Pod를 다시 시작합니다.

## Proxmox VE

1. Proxmox의 **Datacenter → Permissions**에서 `dorack@pve` 사용자를 만들고, `/` 경로에
   `PVEAuditor` 역할을 줍니다.
2. **API Tokens**에서 그 사용자의 토큰을 만듭니다. **Privilege Separation**은 켜 두고, 토큰에도 `/`
   경로의 `PVEAuditor` 역할을 줍니다.
3. Dorack의 환경 변수를 설정합니다.

   ```bash
   DORACK_PROXMOX_USER=dorack@pve!dorack
   DORACK_PROXMOX_TOKEN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
   DORACK_PROXMOX_INSECURE=true   # Proxmox가 자체 서명 인증서를 쓸 때만
   ```

4. Proxmox 서버의 노드에 소프트웨어 **Proxmox VE**를 등록합니다.
5. **모니터링** 탭에서 Proxmox VE를 열고 검사 방식을 **PROXMOX**로 고릅니다.
6. **PVE 노드 이름**에 Proxmox 화면 왼쪽 목록에 나오는 서버 이름을 입력합니다. 노드에 IP 주소가 있으면
   **호스트**는 비워 둡니다.

:::danger[`root@pam` 토큰을 사용하지 마십시오]
Privilege Separation을 끈 토큰은 사용자의 권한을 모두 가집니다. `root@pam` 토큰이 유출되면 클러스터
전체를 제어할 수 있습니다. Dorack은 읽기만 하므로 `PVEAuditor` 역할이면 충분합니다.
:::

## node_exporter

검사할 서버에 [node_exporter](https://github.com/prometheus/node_exporter)를 설치하고, Dorack에서
9100 포트로 접속할 수 있게 합니다. 노드의 검사 방식을 **시스템**으로 고릅니다. 포트를 비워 두면 9100을
사용합니다.

디스크는 [에이전트](/ko/docs/agent/#디스크-사용량-수집)와 같은 기준으로 모두 수집합니다.

node_exporter는 로그인 없이 응답하므로 9100 포트는 내부 네트워크에만 엽니다.

## 쿠버네티스

[클러스터 안에 설치한 Dorack](/ko/docs/kubernetes/)은 그 클러스터의 네임스페이스를 검사할 수
있습니다. 설치 매니페스트에 필요한 읽기 권한이 들어 있어 따로 설정할 값은 없습니다. Secret을 읽는
권한은 포함하지 않습니다.

1. 유형이 **네임스페이스**인 노드를 만듭니다.
2. **모니터링** 탭에서 검사 방식을 **K8S**로 고르고 네임스페이스 이름을 입력합니다. 비워 두면 노드
   이름을 사용합니다.

| 상태 | 조건 |
| --- | --- |
| 정상 | Deployment, StatefulSet과 Pod가 모두 준비되었습니다. |
| 경고 | 준비되지 않은 워크로드가 있습니다. |
| 상태 미확인 | 네임스페이스가 비어 있거나 읽을 수 없습니다. |

서비스나 크론잡 하나만 검사하려면 노드를 만든 뒤 **모니터링** 탭에서 네임스페이스와 그 이름을 입력합니다.

클러스터 밖에 설치한 Dorack에서는 이 방식을 사용할 수 없습니다. 서비스의 주소를 HTTP나 TCP로 검사합니다.

### DB 클러스터

쿠버네티스 오퍼레이터가 관리하는 데이터베이스의 인스턴스, 버전, 백업 상태를 데이터베이스 계정 없이
확인합니다. 지금은 [CloudNativePG](https://cloudnative-pg.io/)의 PostgreSQL 클러스터를 지원합니다.

1. 데이터베이스가 있는 네임스페이스를 노드로 추가하고 K8S로 검사합니다.
2. 그 네임스페이스에서 노드 추가 창을 열고 **DB 클러스터**를 고릅니다.
3. 찾은 클러스터 중 하나를 고르면 상태 검사까지 함께 설정됩니다.

| 상태 | 조건 |
| --- | --- |
| 정상 | 모든 인스턴스가 준비되었고 진행 중인 작업이 없습니다. |
| 경고 | 일부 인스턴스만 준비되었거나, 장애 조치나 업그레이드가 진행 중이거나, 설정한 백업이 실패했습니다. |
| 장애 | 준비된 인스턴스가 없거나 클러스터가 삭제되었습니다. |
| 상태 미확인 | 클러스터가 휴면(hibernation) 상태이거나 읽을 권한이 없습니다. |

백업 항목은 CloudNativePG에 백업을 설정한 클러스터에만 나타납니다. `pg_dump`를 실행하는 크론잡처럼 다른 방법으로
백업한다면 그 크론잡을 노드로 추가하고 DB 클러스터와 연결합니다.

"DB 클러스터를 읽을 권한이 없음"이 표시되면 이전 버전의 매니페스트가 적용되어 있는 것입니다.
[오버레이](/ko/docs/kubernetes/)의 `ref`를 새 버전으로 바꿔 다시 적용합니다.

## PostgreSQL

TCP 검사는 포트의 응답만 확인합니다. 로그인할 수 있는지와 데이터베이스 크기까지 확인하려면 이 방식을
사용합니다.

1. 검사할 데이터베이스에 전용 계정을 만듭니다. 접속 권한만 있으면 됩니다.

   ```sql
   CREATE ROLE dorack LOGIN PASSWORD '새 비밀번호';
   GRANT CONNECT ON DATABASE app TO dorack;
   ```

2. Dorack에서 데이터베이스 서버의 노드를 열고 **개요**에서 **노드 ID**를 확인합니다.
3. 환경 변수에 접속 대상을 한 줄로 적습니다. 데이터베이스가 여러 개면 목록에 항목을 추가합니다.

   ```bash
   DORACK_PG_TARGETS='[{"nodeId":"db-01","host":"192.0.2.21","port":5432,"database":"app","username":"dorack","password":"새 비밀번호"}]'
   ```

4. 노드에 소프트웨어 **PostgreSQL**을 등록하고, 검사 방식을 **PostgreSQL**로 고릅니다.

Dorack은 TLS로 접속하고 서버 인증서를 확인합니다. 데이터베이스가 TLS를 지원하지 않으면 항목에
`"tls": false`를 추가합니다. 이때는 비밀번호와 조회 결과가 암호화되지 않으므로 신뢰하는 네트워크에서만
사용합니다.

노드마다 항목을 하나만 적습니다. 형식이 잘못된 항목이 하나라도 있으면 목록 전체를 사용하지 않습니다.
