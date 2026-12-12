# ADR-0003 실행 모드와 라우팅

상태: 채택 (2026-12-11 사용자 확정: HYBRID의 모든 클라우드 사용을 외부 전환으로 취급)

**결정**
- LOCAL_ONLY: `location=LOCAL` 모델만 후보. 없으면 `BLOCKED_UNSUPPORTED`. 클라우드로 넘어가는 경로가 없다.
- CLOUD_ONLY: `location=CLOUD` 모델만 후보.
- HYBRID: 실행 가능한 로컬 모델 우선. 클라우드 모델을 고르는 것은 **이유와 무관하게**(로컬 실패 후든, 그 capability의 로컬 모델이 없어서든) "외부 전환"이며 `allowCloudFallback=true`와 관리자 `EXTERNAL_FALLBACK` 승인이 모두 필요하다. 처음부터 클라우드를 쓰려면 CLOUD_ONLY를 명시한다.
- 필터 순서: 모드 → capability → 실행 가능 여부(enabled, 계정 검증, 가격 신선도, 견적 필요) → 선호도. 권리·정책 게이트는 라우팅 전에, 예산은 예약 시점에 검사한다.
- 모든 결정은 후보별 수락/제외 사유와 레지스트리 버전을 `routeAudit`에 남긴다.

**이유** ARCH §2.1, §8.2, COMM §3.3, T01, A05.

**결과** 같은 capability라도 결과가 동등하다고 가정하지 않으므로 fallback은 실패한 job 하나에만 적용된다.

v2.1 설계 확장은 HYBRID의 기본 LOCAL_FIRST 외 비용·품질·속도·균형·수동 장면 정책을 정의한다. 현행 EXTERNAL_FALLBACK 의무와 LOCAL_ONLY 차단을 그대로 적용한다. [라우팅 계약](../../LOCAL_INFERENCE_DESIGN.md#프로필과-라우팅).
