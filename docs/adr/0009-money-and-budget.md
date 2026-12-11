# ADR-0009 금액 표현과 예산 원장

상태: 채택

**결정**
- 공급자 금액은 micro-USD 정수(1 USD = 1,000,000). 예산·원장은 KRW 정수. 변환은 환율 스냅샷으로 **올림**한다.
- 환율은 설계서의 계획용 고정값 1 USD = 1,450원이며 출처를 `design-doc-fixed-assumption`으로 기록한다. 실시간 환율이 아니다.
- 원장은 append-only: `RESERVE`(호출 전 상한 추정) → `SETTLE`(실제 청구) + `RELEASE`(예약 해제). 실패는 `RELEASE`만. `committed = ΣRESERVE − ΣRELEASE + ΣSETTLE ≤ maxCostKrw`. 각 행은 `event_key` 유일.
- `SUBMIT_UNKNOWN`은 예약을 유지한다(과금됐을 수 있으므로).
- `maxCostKrw`는 프로젝트 전체 상한이다.

**이유** ARCH §8.2, §10.4, T03, A18, A28.

**미구현** 일·월 워크스페이스 상한, 다중 시안 합산, 실청구 reconcile, 로컬 전력·시간 메트릭.
