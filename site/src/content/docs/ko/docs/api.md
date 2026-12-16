---
title: API 키
description: 스크립트에서 bearer 키로 sorack api를 호출하는 방법.
---

웹 UI의 모든 동작은 `/api/*`를 거칩니다. 스크립트도 API 키로 같은 API를 호출할 수
있습니다. 동기화 작업, 리컨실러처럼 사람이 브라우저에서 조작하지 않는 도구에는 API 키를
씁니다.

## 키 발급

**설정 → API 키**에서 **새 키**를 선택합니다. 범위를 고르고, 나중에 알아볼 수 있는
이름을 붙인 뒤 값을 복사합니다. sorack은 `sha256(key + AUTH_SECRET)` 값만 저장하므로
키 값은 다시 볼 수 없습니다.

키는 로그인한 세션에서만 만들 수 있습니다. 키로 다른 키를 만들거나 폐기할 수는 없습니다.

## 키 사용하기

```bash
curl -H "Authorization: Bearer $SORACK_API_KEY" \
     https://sorack.example.com/api/inventory
```

## 범위

| 범위 | 허용 |
|---|---|
| `read` | `GET`, `HEAD`, `OPTIONS` |
| `write` | 모든 API 동작 |

범위는 라우트 목록이 아니라 HTTP 메서드로 확인하므로 새 라우트에도 자동으로 적용됩니다.

`POST /api/nodes/:id/probe/test`는 저장된 데이터를 바꾸지 않지만 `write` 범위가
필요합니다. 호출한 쪽이 준 주소로 연결을 열기 때문입니다.

## 오류

```
401  {"error":"unauthorized"}
403  {"error":"this API key is read-only","scope":"read"}
```

`401`은 키가 없거나, 형식이 틀렸거나, 폐기됐거나, 키를 만든 뒤 `SORACK_AUTH_SECRET` 값이
바뀌었다는 뜻입니다([설정](/ko/docs/configuration/#인증) 참고). 새 키를 만듭니다. `403`은
키는 유효하지만 범위가 요청을 허용하지 않는다는 뜻입니다. 범위를 바꾸거나 다른 키를
씁니다. `403`은 다시 시도해도 결과가 같으므로 재시도하지 않습니다.

## 요청이 sorack에 닿는지 확인하기

요청이 성공할 때마다 키의 마지막 사용 시각이 갱신되며, 설정 화면의 키 옆에 표시됩니다.
방금 설정한 키가 여전히 *사용 이력 없음*으로 표시되면 요청이 sorack에 닿지 않는 것입니다.
흔한 원인은 sorack 앞의 인증 프록시가 로그인 페이지를 상태 코드 `200`으로 돌려주는
경우이며, 대부분의 클라이언트는 이를 성공으로 처리합니다.

## 노드에 소프트웨어 붙이기

호스트나 VM에서 실행되는 소프트웨어는 별도의 노드가 아닙니다. 실행되는 노드의
`meta.software`(소프트웨어 id 목록)와 `meta.softwareProbes`(소프트웨어별 프로브)에
저장됩니다. 두 값 모두 그 노드에 `PATCH` 요청으로 설정합니다.

```bash
curl -X PATCH .../api/nodes/k8s-master -H 'content-type: application/json' -d '{
  "meta": {
    "software": ["containerd", "kubelet", "cnpg"],
    "softwareProbes": { "cnpg": { "type": "tcp", "host": "10.0.0.10", "port": 5432 } }
  }
}'
```

`PATCH`는 `meta`를 병합하므로 보내지 않은 키는 유지됩니다. 스크립트에서 주의할 예외가
두 가지 있습니다.

- `meta.software`는 배열이며 통째로 교체됩니다.
- `meta.software` 값을 보내면, 새 목록에 없는 소프트웨어의 프로브를 지웁니다. UI에서
  소프트웨어 선택을 해제하면 그 프로브와 수집된 메트릭이 함께 지워지는 것과 같습니다.

그래서 소프트웨어마다 `PATCH`를 한 번씩 보내면 누적되지 않습니다. 예를 들어
`{"software":["containerd"],…}`를 보낸 뒤 `{"software":["kubelet"],…}`를 보내면 오류 없이
`kubelet`만 남습니다. 한 노드의 소프트웨어 전체 목록을 `PATCH` 한 번에 보냅니다.

`meta.observed.*` 값은 보낼 필요가 없습니다. 수집기가 관리하며, sorack은 쓰기 요청마다
저장된 값을 유지합니다.

## PostgreSQL 실행 버전 확인

기본 TCP 검사는 포트 응답만 확인합니다. 실행 중인 PostgreSQL에 직접 접속하려면
서버의 `SORACK_PG_TARGETS` 환경 변수에 아래 형식의 JSON 배열을 설정하고 API 서버를 다시 시작하세요.
이 기능은 등록된 DB만 조회하며 호스트에 설치된 패키지를 검색하지 않습니다.

```json
[{"nodeId":"worker-02","host":"db.example.com","port":5432,"database":"app","username":"db_observer","password":"REPLACE_ME"}]
```

- 전용 읽기 계정에 대상 DB의 접속 권한을 부여하세요. 사용자 테이블을 조회하지 않습니다.
  실제 값은 서버의 비밀 저장소나 저장소 밖의 보호된 환경 파일에만 보관하세요.
  Compose 환경 파일에서는 JSON 전체를 작은따옴표로 감쌉니다.
- 노드 ID당 대상은 하나입니다. 중복 ID나 잘못된 항목이 있으면 전체 목록을 사용하지 않습니다.
  기본값은 인증서를 검증하는 TLS 연결입니다. 격리된 로컬 테스트에서만 `"tls":false`를 사용하세요.
- **소프트웨어 설정 → PostgreSQL → 연결**에서 프로토콜을 **PostgreSQL**로 바꾸고
  **지금 확인**을 누릅니다. 이 결과는 미리보기입니다. 직접 입력한 버전은 적용 후 저장해야 바뀝니다.
- 정기 수집에는 서버의 `SORACK_HEALTH_ENABLED=true`와 해당 소프트웨어의 모니터링 설정이 모두 필요합니다.
  서버 설정은 다른 노드의 검사에도 영향을 줍니다. 테스트 환경에서는 기본적으로 꺼져 있습니다.

API에서 한 번 확인하려면 `POST /api/nodes/worker-02/probe/test`에 다음 본문을 보냅니다.
정기 수집은 같은 객체를 `meta.softwareProbes.postgresql`에 설정합니다. 계정 정보는 보내지 않습니다.

```json
{"type":"postgresql","host":"db.example.com","port":5432,"database":"app"}
```

수집기는 `meta.observed.software.postgresql`에 실행 버전, DB 용량, 현재 연결 수,
복구 여부와 마지막 성공 시각을 기록합니다. 연결 수에는 조회 세션도 포함될 수 있습니다.
확인 실패 시 마지막 성공 값이 남으므로 `health.status`와 `pgCheckedAt`을 함께 확인하세요.
대상을 바꾸거나 모니터링을 끄면 기존 기록이 삭제됩니다.

### 항목별 표시 방식

**기본 정보**에서 **자동 수집**을 켜고 저장하면 등록된 PostgreSQL 연결로 모니터링합니다.
기존 수동 입력값과 숨긴 항목은 유지됩니다. TCP에서 전환하면 검사 대상이 바뀌며 이전 검사 기록은 삭제됩니다.
자동 수집을 끄면 직접 입력할 수 있습니다. 켜둔 상태에서도 수집값을 눌러 해당 항목만
직접 수정하거나 **자동으로 복원**할 수 있습니다.

**세부 설정**에서 버전, 데이터베이스 이름, DB 용량, 현재 연결 수의 표시 방식을
개별적으로 선택할 수 있습니다. 표시 방식만 바꾸면 접속 대상이나 수집 주기는 유지됩니다.

- **자동**은 마지막으로 수집한 값을 표시합니다. 정기 갱신에는 PostgreSQL 연결과 모니터링이 필요합니다.
- **수동**은 직접 입력한 값을 표시합니다. 수집값과 다르면 한 번만 복사해서 저장할 수 있습니다.
- **미설정**은 상세창에서 해당 항목을 숨깁니다. 자동이나 미설정으로 바꿔도 기존 수동값은 보관합니다.

표시 방식은 `meta.softwareSettings.postgresql.fieldModes`에 저장합니다.
지정하지 않은 항목은 기존 수동값이 있으면 수동, PostgreSQL 접속 설정이 있으면 자동,
둘 다 없으면 미설정으로 표시합니다. API로 변경할 때는 같은 소프트웨어의 메모,
연결과 기존 표시 방식도 함께 보내세요.

```json
{"pgVersion":"auto","pgDatabase":"manual","dbSize":"auto","connections":"unset"}
```

## 참고

- 키는 만료되지 않습니다. 더 쓰지 않을 키는 폐기합니다. 폐기하기 전에 마지막 사용 시각을
  확인합니다.
- 검증 오류는 `400`을 돌려주며 필드 이름을 알려 줍니다. `409`는 중복을 뜻합니다. 노드는
  id, 엣지는 `(source, target, type)` 조합이 중복된 경우입니다.
- 이 기능의 이름이 "API tokens"였을 때 만든 키는 `sorack_pat_`로 시작합니다. 새 키는
  `sorack_key_`로 시작하며, 둘 다 사용할 수 있습니다.
