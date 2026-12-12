# ADR-0012 공급자 폴링: 노드 안에서 backoff 폴링 + lease heartbeat + 재개

상태: 채택 (ADR-0007의 "한계", `0011-prisma-persistence-unit-of-work.md`의 위험 3·4번 항목을 해소. DESIGN_REVIEW C24, 작업 P1-POLL)

**배경**

Mock 공급자만 있을 때 `Engine.call()`은 `status()`를 지연 없이 최대 50번 돌렸다. 로컬 추론 워커(MLX 영상 모델)는 작업 하나에 몇 초에서 수십 분이 걸린다. 그동안 (1) 프로젝트 실행 lease(15분)가 만료되어 다른 워커가 진행 중인 호출을 `SUBMIT_UNKNOWN`으로 만들 수 있었고, (2) 워커 프로세스가 죽으면 이미 접수된 작업도 `SUBMIT_UNKNOWN`이 되어 사람이 정리해야 했다.

ARCH §10.2는 `provider-poll` 큐 분리를 제안한다. 선택지는 둘이었다.

- (a) 노드가 lease를 쥔 채 그 안에서 폴링한다. backoff, 기한, lease 연장, 재개를 엔진에 넣는다.
- (b) 접수 직후 노드를 중단하고, 별도 큐의 지연 job이 폴링한 뒤 노드를 다시 깨운다.

**결정: (a)**

1. 폴링 정책(`packages/orchestrator/src/polling.ts`)
   - 접수 후 5초 → ×2 → 최대 60초, 매 대기에 최대 +20% jitter. 새 작업은 첫 대기 뒤에, 재개한 작업은 즉시 한 번 묻는다.
   - 기한은 접수 시각(`generation_attempts.submitted_at`)부터 잰다. 기본값: SCRIPT·TTS·STT·QUALITY_CHECK 5분, IMAGE_* 10분, 그 밖(영상·모션) 60분. 클래스별·capability별로 바꿀 수 있다. 마지막 조회는 기한 시각에 맞춘다.
   - 기한 초과: `cancel()`(최선 노력) → 시도 `FAILED/POLL_TIMEOUT` → 예약 `RELEASE` 1회 → 기존 라우팅이 fallback 여부를 정한다.
   - `status()`의 일시 오류(`TransientProviderError`)는 같은 대기 안에서 backoff를 이어 가며 재시도한다. 연속 5회를 넘으면 `POLL_STATUS_UNAVAILABLE`로 끝낸다. 접수 뒤에 생긴 오류는 어떤 것도 "제출 재시도" 경로로 가지 않는다. `result()`의 일시 오류도 최대 5회 다시 받는다.
   - `status()`가 `UNKNOWN`(공급자가 작업을 모름)이면 `SUBMIT_UNKNOWN`: 예약 유지, fallback·재제출 없음.
   - 지연 시간은 레지스트리 행 기준이다. `isMock=true`인 모델만 지연 0(조회 50회 상한)이고, 나머지는 설정이 없어도 실제 backoff를 쓴다. 설정을 빠뜨렸을 때 실제 워커를 쉬지 않고 두드리는 쪽이 아니라 느린 쪽으로 틀리게 하기 위해서다. `sleep`, `now`, `random`은 주입한다.
2. lease heartbeat
   - `UnitOfWork.renewLease()`를 추가했다. `PrismaPersistence`는 `lease_owner = 내 토큰`인 행의 만료 시각만 DB 시계로 늘린다(해제와 같은 가드). 메모리 모드에는 없다.
   - 엔진은 공급자를 기다리는 동안 lease 수명의 1/3마다 연장한다. 긴 대기는 그 간격으로 잘라서 잔다.
   - 연장이 "내 것이 아님"을 돌려주면 즉시 폴링을 멈추고 `CONFLICT/LEASE_LOST`를 던진다. 시도는 `RUNNING` 그대로, 예산은 그대로, 작업 단위는 커밋하지 않는다. 연장 호출 자체의 실패(DB 순간 장애)는 유실로 보지 않고 다음 간격에 다시 시도한다.
3. 재개
   - `RUNNING`이고 `externalId`가 기록된 시도는 다음 작업 단위가 같은 외부 작업을 이어서 폴링한다. 다시 제출하지 않고 다시 예약하지 않는다. 종료 처리(정산·해제·fallback)는 새 시도와 같은 코드다.
   - `SUBMITTING`(외부 ID 없음)은 지금처럼 `SUBMIT_UNKNOWN`이다(T04).
   - 공급자가 더 이상 등록돼 있지 않아도 `SUBMIT_UNKNOWN`이다.
   - 정산은 재실행해도 같아지게 했다: `SETTLE` 행이 이미 있어도 `RELEASE`를 마저 쓴다(둘 다 시도당 유일 키).
4. 워커 종료
   - `Studio.interrupt()`: 대기 중인 노드가 `CONFLICT/INTERRUPTED`로 즉시 빠진다. 시도는 `RUNNING`으로 남고 lease는 해제되어, 재배달된 job이 3번 경로로 이어받는다.
5. BullMQ(`apps/worker/src/bullmq-queue.ts`)
   - job lock 120초, 30초마다 갱신, stalled 검사 60초, `maxStalledCount` 10. 폴링 대기는 `await`이므로 lock 갱신 타이머가 계속 돈다.
   - 재시도는 0.5초 → ×2 → 30초 상한으로 30분 동안(66회) 이어진다. 죽은 워커의 lease(15분)가 만료될 때까지 `PROJECT_BUSY`를 받는 재배달 job이 먼저 포기하지 않게 하기 위해서다.
   - `CONFLICT`가 아닌 `DomainError`는 재시도하지 않는다.

**이유**

- 지금 배포는 Mac 한 대, GPU 동시 실행 1, 워커 동시성 1이다. 노드를 중단해 워커 슬롯을 비워도 그 슬롯이 GPU로 할 일이 없다.
- 현재 DAG는 노드 하나가 여러 장면을 차례로 호출한다(`generate`, `motion`). (b)는 "노드 중간에서 멈추고 다시 들어오는" 실행 모델과 새 큐·새 job 종류가 필요한데, 재개(3번)가 이미 "어느 시점에 끊겨도 같은 노드를 다시 실행하면 이어진다"를 보장하므로 정확성 면에서 얻는 것이 없다.
- 필요한 보장(이중 제출 없음, 정산 1회, lease 상호배제)을 fake clock 단위 테스트와 PostgreSQL·Redis 통합 테스트로 전부 검증할 수 있는 범위가 (a)였다.

**(b)로 옮기는 조건** (하나라도 해당하면)

- 클라우드 공급자를 붙여 동시에 기다리는 작업이 워커 프로세스 수보다 많아질 때(ARCH §10.2의 provider-poll I/O 4~8).
- 완료를 webhook으로 받게 될 때. 프로세스 안에서 기다릴 이유가 없어진다.
- 한 노드가 여러 작업을 병렬로 내보내게 될 때.
- 여러 오케스트레이터 워커가 추론 워커 하나를 같이 쓸 때. 지금은 추론 워커 큐에서 기다린 시간도 기한에 들어가고, 엔진의 GPU semaphore를 기다리는 동안에는 heartbeat가 없다.

그때도 이 문서의 1·2·3번(정책, 소유 토큰 가드, 외부 ID 기준 재개)은 poll job이 그대로 쓴다.

**범위 밖**

- webhook 수신, 서명 검증, 재생 방지(P1-POLL 원래 행의 나머지). 클라우드 공급자가 아직 없다. `webhook_events` 테이블은 예약 상태 그대로다. P1-CLOUD-ADAPTER에서 다룬다.
- 스키마·마이그레이션 변경 없음. `submitted_at`은 접수 후에는 접수 시각으로 덮어쓴다.

**결과와 위험**

- 로컬 생성 하나가 도는 동안 워커 프로세스 하나가 그 노드에 묶인다. 다른 프로젝트의 비-GPU 노드를 같이 돌리려면 워커 프로세스를 늘린다(위 조건 4의 제약 포함).
- 기한 초과·상태 조회 불가로 끝낸 유료 작업은 예약을 해제한다. 취소가 실패해 공급자가 끝까지 실행·과금하면 원장에 남지 않는다. 실청구 대사는 ADR-0009의 미구현 항목이다.
- 실패한 모델은 같은 논리 작업에 다시 쓰이지 않는다(기존 라우팅). LOCAL_ONLY에서 `POLL_TIMEOUT`이 나면 `BLOCKED_UNSUPPORTED`로 멈추고, 같은 모델로 다시 돌리는 운영자 경로는 아직 없다.
- 워커가 죽으면 마지막 heartbeat로부터 lease 수명(15분)까지 프로젝트가 멈춘다. 그 뒤 재배달된 job이 외부 작업을 이어받는다.
- `GenerationProvider.status()`는 상태만 돌려주므로, 추론 워커의 "재시도 가능한 실패"(`WORKER_RESTARTED` 등)와 영구 실패를 엔진이 구분하지 못한다. 공급자의 `Retry-After`도 쓰지 않는다.
- 사용자 취소(`CANCEL_REQUESTED`)는 노드 사이에서만 확인한다. 폴링 중인 작업을 취소하는 경로는 없다.

**검증** `tests/e2e/polling.e2e.test.ts`, `tests/pg/polling.e2e.test.ts`, `apps/worker/test/queue-tuning.test.ts`, `apps/worker/test/bullmq.integration.test.ts`. T04·A28 유지, T05의 폴링 부분.
