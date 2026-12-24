---
title: 에이전트
description: Linux와 Windows 서버에 dorack-agent를 설치해 서버 상태, 설치된 버전, Docker 컨테이너 정보를 수집하는 방법.
---

`dorack-agent`는 Linux와 Windows 서버에 설치하는 작은 서비스입니다. 서버 상태를 수집해 5초마다
Dorack으로 전송합니다. 수신 포트를 열지 않으며 원격 명령을 받지 않습니다.

systemd를 사용하는 Linux 호스트, VM, 컨테이너(예: LXC)와 항상 켜 두는 Windows에 사용합니다.
그 밖의 대상에는 TCP 또는 HTTP 검사를 사용합니다.

## 전송하는 정보

| 정보 | 시점 |
| --- | --- |
| CPU·메모리·디스크 사용량, 가동 시간 | 5초마다 |
| [GPU](#gpu-정보-수집)의 이름, 사용률, VRAM, 온도, 전력 | 5초마다. GPU가 있는 서버에서만 |
| 서버 이름, 운영체제, 커널, CPU 종류와 개수, 가상화 방식, IP·MAC 주소, Dorack이 아는 설치 프로그램의 버전 | 시작할 때, 이후 10분마다 |
| Docker 컨테이너의 이름, 이미지, 상태, 버전 라벨(Linux) | 수집을 켠 경우에만 |

디스크 사용량은 Linux에서는 루트(`/`) 파일 시스템, Windows에서는 Windows가 설치된 드라이브의
값입니다.

서버에서 다음 명령을 실행하면 전송하는 내용을 그대로 볼 수 있습니다. Windows에서는 관리자 권한으로
연 PowerShell을 사용합니다.

```bash
sudo dorack-agent show
```

```powershell
& "$env:ProgramFiles\dorack-agent\dorack-agent.exe" show
```

## 자동으로 채워지는 항목

수집한 값은 노드 개요의 빈 항목에 표시되고, 오른쪽에 순환 화살표 아이콘이 붙습니다. 직접 입력한 값은
바뀌지 않으며, **자동으로 복원**을 누르면 수집한 값으로 돌아갑니다.

- **IP:** 서버에 주소가 여러 개면 기본 게이트웨이로 연결된 네트워크 카드의 IPv4 주소를 표시합니다.
  다른 주소를 사용한다면 직접 입력합니다.
- **소프트웨어 버전:** 노드에 [등록한 소프트웨어](/ko/docs/map/#소프트웨어-등록)에 표시합니다.
  - **Linux:** 패키지로 설치한 containerd, Docker, Grafana, Jellyfin, kubelet, nginx, PostgreSQL,
    Prometheus, Redis를 찾습니다. Docker 수집을 켜면 공식 이미지로 실행한 프로그램의 버전도 찾습니다.
  - **Windows:** 설치된 앱 목록에서 Grafana, Jellyfin, PostgreSQL을 찾습니다.
  - **실행 중인 Ollama와 Magnitude:** 서버 안에서 `127.0.0.1`의 11434, 10100 포트에 버전을 묻습니다. 그래서
    네트워크에 공개하지 않은 프로그램도 버전이 나옵니다.
  - 한 프로그램이 여러 버전으로 설치되어 있으면 표시하지 않습니다.
- **GPU, VRAM:** 수집한 GPU의 이름과 전체 메모리 용량을 표시합니다.

## 요구 사항

- 다음 운영체제 중 하나
  - systemd를 사용하는 Linux(x86-64, ARM64, 32비트 ARM)
  - Windows 10 버전 1809 이상, Windows 11, Windows Server 2019 이상(x64)
- 설치할 때 필요한 root 권한 또는 Windows 관리자 권한
- 서버에서 Dorack으로 나가는 연결. 설치할 때는 GitHub 연결도 필요합니다.

## 에이전트 설치

새 서버라면 노드를 추가할 때 **추가 후 에이전트 연결**을 켜 둡니다. 설치 명령이 바로 표시되므로
3번부터 진행합니다.

1. Dorack에서 노드를 열고 **모니터링** 탭의 첫 번째 검사를 엽니다.
2. **상태 검사 사용**을 켜고 검사 방식을 **에이전트**로 둡니다.
3. 대상 서버의 **운영체제**를 선택합니다.
4. **도락 서버 URL**을 확인합니다. 대상 서버에서 접속할 수 있는 주소여야 하므로
   `localhost` 같은 로컬 주소는 사용할 수 없습니다.
5. **명령 복사**를 누르고 15분 안에 서버에서 실행합니다. 명령은 한 번만 사용할 수 있습니다.
   Windows에서는 PowerShell을 마우스 오른쪽 단추로 눌러 **관리자 권한으로 실행**을 선택하고, 그
   창에서 실행합니다.

첫 데이터가 도착하면 창에 **정상 수신 중**이 표시됩니다. 설치 스크립트는 프로그램의
SHA-256을 확인한 뒤에 설치합니다.

에이전트는 root나 관리자 권한 없이 전용 계정으로 실행됩니다. 계정은 Linux에서는 `dorack-agent`,
Windows에서는 `NT SERVICE\dorack-agent`입니다. 모든 데이터에 서명하며, 서명 키는 서버에서
만들어지고 서버 밖으로 나가지 않습니다.

가능하면 Dorack을 HTTPS로 제공합니다. HTTP에서도 서명으로 위변조를 막지만, 같은 네트워크에서
전송 내용을 읽을 수 있습니다.

### Windows에서 알아 둘 점

- 프로그램에 아직 코드 서명이 없어, **스마트 앱 컨트롤**을 켠 Windows 11에서는 실행이 차단될 수
  있습니다. 스마트 앱 컨트롤은 앱 하나만 예외로 둘 수 없으므로, 차단되면 TCP 또는 HTTP 검사를
  사용합니다.
- PC가 절전 모드에 들어가면 데이터가 끊겨 연결 끊김 알림이 발생합니다. 항상 켜 두는 PC에
  사용합니다.
- Docker Desktop의 컨테이너는 수집하지 않습니다.

## GPU 정보 수집

에이전트 0.3.0부터 GPU를 자동으로 찾습니다. 사용률, VRAM, 온도, 전력은 노드 개요의 **리소스**에 나옵니다.

| GPU | 운영체제 | 읽는 방법 |
| --- | --- | --- |
| NVIDIA | Linux, Windows | 드라이버에 포함된 `nvidia-smi` |
| AMD | Linux | 커널의 `amdgpu` 드라이버가 제공하는 파일 |

- Intel GPU와 Windows의 AMD GPU는 수집하지 않습니다. 이름과 용량은 직접 적을 수 있습니다.
- CPU와 메모리를 함께 쓰는 GPU(예: DGX Spark, AMD 내장 GPU)에는 VRAM이 표시되지 않습니다. 메모리 사용량으로
  확인합니다. AMD 내장 GPU는 전력도 표시하지 않습니다.
- LXC 같은 컨테이너에서는 AMD GPU를 수집하지 않습니다. 컨테이너에 할당하지 않은 호스트의 GPU까지 보이기
  때문입니다. 호스트에 에이전트를 설치합니다.
- NVIDIA 드라이버를 에이전트보다 나중에 설치했다면 Linux에서 `sudo dorack-agent install`을 한 번 실행합니다.
  에이전트는 드라이버가 있는 서버에서만 NVIDIA 장치 접근을 허용합니다.
- Linux에서 NVIDIA GPU의 값이 나오지 않으면 `journalctl -u dorack-agent`로 이유를 확인합니다.

GPU를 계속 읽으면 노트북의 외장 GPU가 절전 상태로 들어가지 못할 수 있습니다. 배터리로 쓰는 노트북이라면
수집을 끕니다. 설정은 업데이트한 뒤에도 유지됩니다.

```bash
sudo dorack-agent install --gpu off   # 다시 켤 때는 --gpu on
```

```powershell
# 관리자 권한으로 연 PowerShell
& "$env:ProgramFiles\dorack-agent\dorack-agent.exe" install --gpu off
```

## Docker 컨테이너 수집

Linux 서버에서만 사용할 수 있습니다. 명령을 복사하기 전에 **Docker 컨테이너 정보 수집**을
선택합니다. 설치한 뒤에는 서버에서 켤 수 있습니다.

```bash
sudo dorack-agent docker on   # 끌 때는 docker off
```

Docker 소켓 접근 권한은 root 권한과 같습니다. 에이전트에는 이 권한을 주지 않습니다.
네트워크를 사용하지 않는 별도 서비스 `dorack-agent-docker`가 목록을 읽어 에이전트에
전달합니다. 환경 변수, 실행 명령, 마운트 정보는 수집하지 않습니다.

수집한 컨테이너는 노드의 개요에 나옵니다. **지도에 추가**를 누르면 그 컨테이너의 노드를
만듭니다. 그 서버 아래에 노드를 추가할 때 목록에서 고를 수도 있습니다. 이 노드의 상태는
상위 노드의 에이전트가 수집한 값을 사용합니다.

## 데이터 수신이 끊겼을 때

| 상태 | 의미 | 알림 |
| --- | --- | --- |
| 수신 지연 | 15초 동안 데이터가 없습니다. | 없음 |
| 연결 끊김 | 1분 동안 데이터가 없습니다. 30초나 3분으로 바꿀 수 있습니다. | 발생 |
| 에이전트 중지됨 | 데이터는 없지만 서버 확인 포트가 응답합니다. | 없음 |
| 에이전트 중복 감지 | 에이전트가 설치된 서버를 복제했습니다. | 없음 |

**서버 확인 포트**는 선택 사항입니다. 서버에서 항상 열려 있는 포트(예: SSH의 22)를 넣으면
에이전트만 중지된 경우와 서버가 종료된 경우를 구분합니다.

서버를 복제했다면 **다시 연결**을 누르고, 이 노드에 해당하는 서버에서 새 명령을 실행합니다.
다른 서버의 에이전트는 중지됩니다.

에이전트가 연결되지 않거나 데이터가 끊기면 서버에서 로그를 확인합니다. Linux에서는 다음 명령을
사용합니다.

```bash
systemctl status dorack-agent
journalctl -u dorack-agent -n 50
```

Windows에서는 PowerShell에서 확인합니다. 같은 로그가 이벤트 뷰어의 **응용 프로그램** 로그에도
있습니다.

```powershell
Get-Service dorack-agent
Get-WinEvent -ProviderName dorack-agent -MaxEvents 50
```

데이터는 도착하는데 노드 상태가 바뀌지 않으면 `DORACK_HEALTH_ENABLED` 값이 `false`인지
확인합니다.

## 프록시에서 로그인을 요구할 때

리버스 프록시가 요청을 넘기기 전에 로그인을 요구한다면(SSO, forward auth, basic auth)
`/api/agent/` 경로는 로그인 없이 통과시킵니다. 에이전트는 브라우저 로그인을 할 수 없습니다.

이 경로의 요청은 Dorack이 일회용 코드나 에이전트의 서명으로 직접 인증합니다. 끝의 슬래시를
포함해 이 경로만 예외로 둡니다. `/api/agents`는 관리 API이므로 계속 보호해야 합니다.

## 에이전트 업데이트와 제거

업데이트할 때는 설치 스크립트를 옵션 없이 실행합니다. 연결과 Docker, GPU 수집 설정은 유지됩니다.
Windows에서는 새 버전이 시작되지 않으면 이전 버전으로 되돌립니다.

```bash
# Linux
curl -fsSL https://github.com/sdin99/dorack/releases/download/agent-v0.3.0/install.sh | sudo sh
```

```powershell
# Windows, 관리자 권한으로 연 PowerShell
& ([scriptblock]::Create((irm https://github.com/sdin99/dorack/releases/download/agent-v0.3.0/install.ps1)))
```

다음 명령은 에이전트와 서명 키, 전용 계정을 제거합니다.

```bash
# Linux
sudo dorack-agent uninstall
```

```powershell
# Windows, 관리자 권한으로 연 PowerShell
& ([scriptblock]::Create((irm https://github.com/sdin99/dorack/releases/download/agent-v0.3.0/install.ps1))) -Uninstall
```

그런 다음 노드의 모니터링 설정에서 **연결 해제**를 누릅니다. 해제하지 않으면 연결 끊김으로
알림이 발생합니다.

연결된 에이전트는 **설정 → 운영 → 에이전트**에서 볼 수 있습니다.
