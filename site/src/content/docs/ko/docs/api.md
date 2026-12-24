---
title: API 키
description: 스크립트나 다른 서비스에서 선택한 노드의 상태별 개수를 조회하는 방법.
---

API 키를 발급하면 스크립트나 다른 대시보드에서 선택한 노드의 상태별 개수를 조회할 수 있습니다. 노드의 이름,
주소, 연결 관계, 런북은 전달되지 않습니다. 노드를 추가하거나 바꾸는 용도로는 사용할 수 없습니다.

AI 앱은 API 키 대신 [AI 연결](/ko/docs/ai/)을 사용합니다.

## 서버 설정

외부 조회는 기본으로 꺼져 있습니다. AI 연결과 같은 도메인과 설정을 사용합니다.

1. [AI 연결의 서버 설정](/ko/docs/ai/#서버-설정)을 따라 도메인, 프록시, 환경 변수를 준비합니다. API 키만
   사용한다면 `DORACK_MCP_UI_ORIGIN`은 필요하지 않습니다.
2. 프록시에서 `/api/v1/status-summary` 경로도 Dorack으로 전달합니다.

Caddy에서는 `mcp.example.com` 블록에 다음 내용을 추가하고 `docker compose restart caddy`를 실행합니다.

```txt
	handle /api/v1/status-summary {
		reverse_proxy dorack:3001
	}
```

nginx에서는 `mcp.example.com`의 `server` 블록에 추가합니다.

```nginx
    location = /api/v1/status-summary {
        proxy_pass http://127.0.0.1:18301;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
```

프록시 없이 Dorack이 HTTPS로 직접 응답하게 할 수도 있습니다. 인증서를 준비하고 교체하는 방법은 저장소의
[Direct HTTPS](https://github.com/sdin99/dorack/blob/main/scripts/summary-access.md#direct-https)에
있습니다.

## 키 발급

1. **설정 → API 키**에서 **키 발급**을 누릅니다.
2. 이름을 입력하고 유효기간과 대상 노드를 선택합니다. 기간은 최대 90일입니다.
3. **공개 범위 확인**을 눌러 전달될 응답을 확인하고, 동의한 뒤 **키 발급**을 누릅니다.
4. 표시된 키를 복사해 안전한 곳에 저장합니다. 이 화면을 닫으면 다시 볼 수 없습니다.
5. 목록에서 키를 열고 **외부 조회 허용**을 누릅니다. 내용을 확인하고 **이 키만 허용**을 누릅니다.

마지막 단계를 마치기 전에는 키로 조회할 수 없습니다.

## 상태 조회

```bash
curl -H "Authorization: Bearer <API 키>" https://mcp.example.com/api/v1/status-summary
```

```json
{"ok":11,"warn":2,"err":1,"unknown":0,"unmonitored":1,"maintenance":1}
```

| 항목 | [상태](/ko/docs/monitoring/#상태) |
| --- | --- |
| `ok` | 정상 |
| `warn` | 경고 |
| `err` | 장애 |
| `unknown` | 상태 미확인 |
| `unmonitored` | 검사 없음 |
| `maintenance` | 점검 중 |

키마다 1분에 6번까지 조회할 수 있습니다.

| 응답 | 확인할 내용 |
| --- | --- |
| `401` | 키가 올바른지, 만료되거나 철회되지 않았는지 확인합니다. |
| `403` | 키를 열고 **외부 조회 허용**을 마칩니다. |
| `404` | 외부 조회가 꺼져 있거나 긴급 중단된 상태입니다. 도메인과 프록시의 IP 주소도 [확인](/ko/docs/ai/#연결되지-않을-때)합니다. |
| `429` | 조회 한도를 넘었습니다. `Retry-After` 헤더에 적힌 시간(초)이 지난 뒤 다시 시도합니다. |
| `503` | 데이터베이스에 연결하지 못했습니다. Dorack의 로그를 확인합니다. |

## 키 관리

키를 열면 최근 30일의 활동 기록을 볼 수 있습니다.

- **대상 노드 변경**: 새 키를 발급한 뒤 이전 키를 철회합니다.
- **노드를 보관할 때**: 대상 노드를 하나라도 보관하면 키가 중지됩니다. 노드를 복원해도 키는 다시 발급해야
  합니다.
- **키 유출**: 키를 열고 **키 철회**를 누릅니다. 다음 요청부터 바로 차단됩니다.

**외부 조회 긴급 중단**은 모든 API 키와 AI 연결을 한 번에 중단합니다. **재개 대상 확인**을 누르고
**조회 재개**를 누르면 이전에 허용한 API 키를 다시 사용할 수 있습니다. AI 연결은 앱에서 새로 승인해야
합니다.

## 이전 버전에서 발급한 키

노드를 읽고 바꿀 수 있던 이전 버전의 API 키는 더 이상 사용할 수 없습니다. 요청하면 `401`을 반환합니다.
상태별 개수만 필요한 작업은 새 키로 옮깁니다. 노드 목록을 가져오거나 바꾸는 작업을 대신할 키는 없습니다.

키 기록은 데이터베이스에 남아 있습니다. Dorack을 그 버전으로 되돌리면 키가 다시 동작할 수 있습니다.
