# ADR-0007 상태 머신과 DAG 실행

상태: 채택

**결정**
- 프로젝트 상태는 `packages/contracts/state-machine.ts`의 전이 표로만 바뀐다. ARCH §10.1에 `FINAL_QA`, `PARTIALLY_PUBLISHED`를 추가했다. `PUBLISHING`은 `SCHEDULED`(또는 부분 발행 재시도)에서만, `SCHEDULED`는 `APPROVED`에서만, `APPROVED`는 `REVIEW_REQUIRED`에서만 진입한다.
- 실행 그래프는 `workflow-template.example.json`을 그대로 읽어 컴파일한다. 큐 job 하나가 DAG 노드 하나를 실행한다(outbox → 큐 → `Engine.advance`).
- `COMMERCIAL`, `IF_DANCE`는 컴파일 시, `IF_AUDIO`·`IF_GENERATIVE`·`IF_COMPOSITE`는 스토리보드 확정 후 판정한다. `preflight`·`publish`·`analytics`는 생성 실행에 포함되지 않고 별도 발행 요청에 속한다(`DEFERRED`).
- 재시도: 일시 오류 최대 2회, 품질 실패는 실패 장면만 프로젝트당 1회, `SUBMIT_UNKNOWN`은 자동 재제출 없이 운영자 reconcile.
- 차단된 프로젝트를 다시 실행하면 모든 게이트를 재검증한 뒤 멈춘 노드부터 이어간다. 이미 성공한 job은 logical key로 재사용한다.

**이유** ARCH §10, 템플릿의 semantics, T02·T04·T08·A23.

**한계** 공급자 폴링이 노드 안에서 일어난다. 실제 장시간 작업은 provider-poll 큐로 분리해야 한다(P1-POLL).
