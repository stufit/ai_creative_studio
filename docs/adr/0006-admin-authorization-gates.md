# ADR-0006 관리자 승인 없는 유료 호출·외부 전환·공개 발행 금지

상태: 채택

**결정** 세 가지 행위는 OWNER가 부여한 `AdminAuthorization`이 있어야 실행된다.

| 종류 | 필요한 때 | 추가 조건 |
|---|---|---|
| `PAID_API_CALL` | `billing=PAID` 모델 호출 | 프로젝트 단위, `maxAmountKrw` 필수, 누적 예약+정산액이 상한 이내. 배포 스위치 `ACS_ALLOW_PAID_PROVIDERS=true`도 필요 |
| `EXTERNAL_FALLBACK` | 로컬 실패 후 클라우드 전환 | 프로젝트의 `allowCloudFallback=true`도 필요 |
| `PUBLIC_PUBLISH` | SNS 발행 요청 | 유효한 렌더 승인의 `bindingHash`에 묶임. 승인이 무효화되면 함께 폐기 |

검사는 `assertExternalCallAllowed()`(공급자 호출 직전)와 `Studio.requestPublish()` 두 곳에서만 한다. 승인이 없으면 프로젝트는 `BLOCKED_POLICY`(사유 `APPROVAL_REQUIRED:<종류>`)로 멈추고, 승인 후 다시 실행하면 이어서 진행한다. 승인·거부는 모두 audit에 남는다.

**이유** 개발 원칙 "관리자 승인 없이 유료 API 호출, 외부 전환, SNS 공개 발행을 실행하지 않는다". 설계서에는 이 승인을 담을 구조가 없었다(C02).

**Phase 1 추가 방어** 유료 어댑터가 하나도 등록되어 있지 않고, `Publisher` 구현도 없어서 발행 요청은 `PUBLISH_DISABLED`로 거부된다.
