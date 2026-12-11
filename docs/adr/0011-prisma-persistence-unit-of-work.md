# ADR-0011 PostgreSQL 저장소: 작업 단위(unit of work) + 즉시 기록 + 실행 lease

상태: 채택 (ADR-0008을 대체)

**결정**

1. 엔진은 계속 동기식 작업 저장소(`InMemoryStore`) 위에서 돈다. `Persistence` 포트가 그 저장소를 어디서 가져오고 어디에 쓸지 정한다.
   - `InMemoryPersistence`: 프로세스 안의 저장소 하나를 공유. 단위 테스트와 단일 프로세스 실험용.
   - `PrismaPersistence`(`packages/persistence`): 요청·작업마다 PostgreSQL에서 워크스페이스 기준 데이터와 프로젝트 하나를 읽어 오고, 끝나면 바뀐 행만 **한 트랜잭션**으로 쓴다.
2. 커밋은 `projects.version`으로 낙관적 잠금을 건다. 같은 버전을 읽은 두 작업 중 하나만 성공하고 나머지는 `CONFLICT/VERSION_CONFLICT`를 받는다. outbox 행, 감사 로그, Idempotency-Key도 같은 트랜잭션에 들어간다.
3. 다음 두 가지는 커밋을 기다리지 않고 **즉시** 기록한다. "공급자를 호출했다"와 "작업 단위가 커밋됐다" 사이에 프로세스가 죽어도 남아야 하기 때문이다.
   - 예산: 프로젝트 행을 `SELECT … FOR UPDATE`로 잠그고 합계 확인 + ledger INSERT를 한 트랜잭션으로 처리한다.
   - 생성 작업·시도: 공급자 제출 **전**(SUBMITTING), 접수 후(RUNNING), 종료 시점에 각각 기록한다.
4. 워커가 노드를 실행하는 동안 프로젝트에 실행 lease(`lease_owner`, `lease_expires_at`, 기본 15분)를 건다. 비교는 DB 시계로 한다.
5. 다시 읽었을 때 SUBMITTING/RUNNING으로 남아 있는 시도는 "결과를 모르는 호출"로 보고 `SUBMIT_UNKNOWN`으로 멈춘다. 자동 재제출하지 않는다.

**이유**

- 엔진의 검증된 로직(테스트 143개)을 다시 쓰지 않고 저장 방식만 바꿀 수 있다.
- lease가 없으면 큐가 같은 작업을 두 번 배달했을 때, 두 번째 워커가 첫 번째 워커의 진행 중 호출을 "죽은 프로세스의 흔적"으로 오해해 정상 실행을 `SUBMIT_UNKNOWN`으로 만든다.
- 유료 호출이 중복되는 것보다 사람이 한 번 확인하는 편이 싸다(아키텍처 §7.1).

**결과와 위험**

- 노드 하나를 실행할 때마다 워크스페이스 기준 데이터 전체를 다시 읽는다(쿼리 약 18개). 데이터가 커지면 프로젝트가 참조하는 행만 읽도록 좁혀야 한다.
- 씬 상태·스토리보드·계획은 `projects.runtime_json`에 통째로 들어간다. `scenes`, `scripts`, `quality_reports`, `ad_compliance_reports` 테이블은 아직 쓰지 않는다. SQL로 씬 단위 조회가 필요해지면 정규화한다.
- lease 만료(15분)보다 오래 걸리는 노드는 다른 워커에게 넘어가 `SUBMIT_UNKNOWN`이 될 수 있다. 실제 영상 모델을 붙일 때 heartbeat 연장이 필요하다(P1-POLL).
- 워커가 죽으면 lease가 만료될 때까지 그 프로젝트는 멈춰 있다.
- DB ID는 모두 UUID다. 설계 예제의 읽기 쉬운 ID(`pv_demo` 등)는 데모 시드가 결정적 UUID로 바꿔 넣는다.
