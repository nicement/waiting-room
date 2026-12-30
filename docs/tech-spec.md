# Tech Spec: 대기열 시스템 (Queueing Solution)

## 1. 개요 (Overview)
본 문서는 트래픽 폭주 시 백엔드 시스템을 보호하고 사용자에게 순차적인 접속을 보장하는 대기열 시스템의 기술 명세서(Tech Spec)입니다. **Bun + Fastify** 와 인메모리 데이터 저장소인 **Redis**를 기반으로 합니다.

## 2. 기술 스택 (Technology Stack)
- **런타임 / 프레임워크**: Bun / Fastify (TypeScript)
- **데이터베이스 (In-Memory)**: Redis
  - 선택 이유: Lua 스크립트를 한 번에 하나씩 실행하므로 정원 확인과 자리 추가를 원자적으로 묶을 수 있음.
- **인증/토큰**: JWT (HS256)
  - 선택 이유: 목적지 서버가 대기열 서버를 호출하지 않고 서명만으로 검증할 수 있음.

## 3. 시스템 아키텍처 (System Architecture)
```text
[ Client (Browser) ]
       │  (Polling / REST API)
       ▼
[ Load Balancer / Nginx ] (선택적 스케일 아웃을 위함)
       │
       ▼
[ Fastify Server (대기열 API) ] ───────── [ Destination Server (목적지) ]
       │                                     ▲
       ▼                                     │ (토큰을 지참한 사용자)
[ Redis (Queue & State Store) ]           [ Client ]
```

## 4. 데이터 모델 (Redis 자료구조)

Redis를 활용하여 대기열과 활성 사용자 상태를 관리합니다.

| Key | 타입 | Score | 설명 |
|---|---|---|---|
| `system:active_users` | ZSET | 자리 만료 시각(ms) | 입장이 허용된 티켓. 만료 시각이 지나면 자리가 반납됨 |
| `system:wait_queue` | ZSET | 진입 순번 | 대기 중인 티켓. `ZRANK` 로 현재 순번을 O(log N) 에 조회 |
| `system:heartbeats` | ZSET | 이탈로 판정할 시각(ms) | 순번을 조회할 때마다 뒤로 밀림 |
| `system:sequence` | String | - | `INCR` 로 발급하는 진입 순번 |

## 5. 핵심 API 명세 (API Specifications)

### 5.1 대기열 진입 (Join Queue)
- **Endpoint**: `POST /api/queue/join`
- **Description**: 서비스 진입 시 최초 호출. 활성 사용자 수와 수용 한도를 비교하여 즉시 진입 또는 대기열 등록을 결정.
- **Response**:
  - `status`: `"BYPASS"` (즉시 진입 가능) | `"WAIT"` (대기열 편입)
  - `ticketId`: 고유 대기 티켓 (status가 WAIT인 경우)
  - `token`: 진입용 접속 토큰 (status가 BYPASS인 경우)

### 5.2 대기열 상태 확인 (Polling Status)
- **Endpoint**: `GET /api/queue/status`
- **Query Params**: `ticketId={uuid}` (브라우저는 생략하면 `ticketId` 쿠키를 사용)
- **Description**: 클라이언트가 주기적(예: 3초)으로 호출하여 자신의 대기 순번을 확인. 호출할 때마다 이탈 판정 시각을 `TICKET_TTL_SECONDS` 뒤로 미룸.
- **Response**:
  - `status`: `"WAITING"` | `"READY"`
  - `position`: 현재 대기열 내 순번 (status가 WAITING인 경우)
  - `token`: 목적지 시스템 진입을 위한 접속 토큰 (status가 READY인 경우)
  - `destination`: 이동할 목적지 URL (status가 READY인 경우)

## 6. 핵심 설계 로직 (Core Logic & Workflow)

각 동작은 Lua 스크립트 하나로 실행됩니다 (`src/queue.ts`). 시각은 모두 Redis `TIME` 을 씁니다.

1. **진입 (`joinQueue`)**
   - 대기자가 없고 만료되지 않은 자리 수가 정원보다 적으면 자리를 잡고, 아니면 다음 진입 순번으로 대기열에 넣습니다.
2. **순번 조회 (`readTicket`)**
   - 자리를 받은 티켓이면 만료 시각을, 대기 중이면 순번을 돌려주고 이탈 판정 시각을 미룹니다.
3. **승격 (`admitWaiting`, 기본 1초 주기)**
   - 만료된 자리와 떠난 대기자를 치운 뒤, 남은 자리만큼 대기열 앞에서부터 입장시킵니다.

## 7. 보안 및 유효성 검증 (Security & Validation)
- **목적지 서버의 토큰 검증**: 목적지 시스템은 대기열 시스템이 발급한 토큰(JWT 등)을 헤더에서 검사하여, 유효한 토큰일 경우에만 서비스를 제공합니다. 토큰은 자리(`SEAT_TTL_SECONDS`)와 함께 만료됩니다.
- **Rate Limiting**: 악의적인 잦은 Polling 요청을 막기 위해 Fastify 플러그인(`@fastify/rate-limit`)을 활용하여 IP당 API 호출 횟수를 제한합니다.
