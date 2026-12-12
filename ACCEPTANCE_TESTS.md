# v2.1 인수 기준 및 테스트 계획

A01~A30은 기존 광고·엔터테인먼트 인수 기준이다. 이어지는 B01~B18은 v2.1 모델·워커 구현 단계의 인수 기준이다. 정적 검사 및 기존 Mock 회귀와 실기기 인수는 별도로 기록한다.

| ID | 테스트 | 기대 결과 |
|---|---|---|
| A01 | OWN_PRODUCT × MINIATURE, CLIENT_AD × DANCE, AFFILIATE × UGC | schema 통과; 지원 템플릿과 DB 검증 전 실행 금지 |
| A02 | AFFILIATE에 링크/offer 누락 | 422 |
| A03 | 엔터테인먼트에 광고 필드 혼합 | 422 |
| A04 | DANCE 안무 또는 권리 누락 | 422 |
| A05 | LOCAL_ONLY + fallback true | 422; 네트워크 추론 0 |
| A06 | autoPublish true | 422 |
| A07 | 다른 workspace SKU/claim/asset | 404 또는 403, 정보 유출 0 |
| A08 | claim PENDING/EXPIRED/다른 SKU | BLOCKED_CLAIM |
| A09 | 승인 후 상품 버전/가격/CTA/캡션 변경 | 승인 무효, 재검수 |
| A10 | 광고용 AI 인물의 가짜 후기 또는 전문가 보증 | 하드 실패 |
| A11 | SKU 색상/로고/부품 불일치, 제품 영역 재생성 | 하드 실패 및 사람 검토 |
| A12 | 실제 제품 합성 hash와 기준 원본 불일치 | 하드 실패 |
| A13 | 제휴 고지 또는 가상 인물 고지 누락 | 하드 실패 |
| A14 | Shorts 설명 URL만 구매 경로로 등록 | BLOCKED_DESTINATION |
| A15 | 링크/상품 상태 미확인 또는 품절 | 발행 차단, 재확인 |
| A16 | 쿠팡 API 키/권한 없음 | 공식 수동 등록 가능, API 우회 없음 |
| A17 | 제품 페이지 prompt injection / SSRF | 지시 무시, 외부 접근 차단 |
| A18 | variant 3개 합산 예산 초과 / 동시 예약 | 초과 작업 차단 |
| A19 | 보고서 CSV 재입력, 취소 및 반품 | 중복 정산 0, 조정 ledger |
| A20 | 집계 수익만 제공됨 | 개별 영상 매출 null, 캠페인/계정 집계 |
| A21 | 클릭/조회 0분모, 누락, 다른 기간 | CTR/CVR null |
| A22 | 고객 승인 후 재렌더 | 고객/관리자 새 승인 필요 |
| A23 | 엔터테인먼트 DAG에서 광고 단계 skip | 불필요 노드만 생략, 정상 렌더 |
| A24 | 미구현 제작 방식/모델 capability | BLOCKED_UNSUPPORTED, 유료 호출 0 |
| A25 | 장면 시간 합계/중복 ID 오류 | 422; 생성 시작 전 검증 |
| A26 | 원본 3초/30초 최종 파일 | FFprobe 및 전체 decode, 계약 길이 검증 |
| A27 | 2 플랫폼 중 1개 발행 실패 | PARTIALLY_PUBLISHED, 성공 플랫폼 재게시 금지 |
| A28 | 외부 timeout after submit / webhook replay | reconcile, 중복 유료 호출·정산 방지 |
| A29 | 고객용 링크/승인 화면에서 타 고객 파일 접근 | 거부 및 audit |
| A30 | 허가된 광고와 드라마/댄스 각 1편 | 생성·편집·검수·승인·비용·발행 기록 end-to-end |

T01~T14(본 설계서 15.2절)의 공통 회귀 검증도 유지한다. 모델별 실제 smoke test, Mac memory pressure, 광고 규정 검토, OAuth 승인 및 실제 게시 테스트는 별도 수행해야 한다. 정적 검사 성공이 구현 성공을 의미하지 않는다.


## 신규 실행 프로필과 워커

| ID | 테스트 | 기대 결과 |
|---|---|---|
| B01 | 프로젝트 정책·장면 override와 MANUAL 승인 대상 | 장면이 모드, 총예산, 라이선스 및 grant를 완화하지 못함 |
| B02 | LOCAL_ONLY 무료/유료 Cloud, redirect, 원격 노드 및 모델 자동 다운로드 | 차단. 실행 계층에서 외부 AI egress 0 검증 |
| B03 | HYBRID 첫 Cloud 선택 또는 실패 뒤 승인/옵션/권리/예산 중 하나 누락 | 외부 submit 0; 현재 모드에서 승인·견적 확인 후만 재개 |
| B04 | 동일 모델이 다른 backend에서 A2V/pose 미지원 또는 튜플 미지원 | 각각 BLOCKED_UNSUPPORTED, 호출·예약 0 |
| B05 | 일반 영상 실패 후 MOVE/MIX 또는 빈 capability 등록 | 다른 입력 계약의 후보 자동 제외 |
| B06 | 원본 라이선스는 승인, 변환/LoRA/SaaS 라이선스 미승인·만료 | 해당 용도의 production 승격과 실행 차단 |
| B07 | 2개 추진 작업에 단일 GPU, stale worker lease/동시 취소 | GPU 프로세스 겹치지 않고 reclaim 후 다음 실행 |
| B08 | 재시작·동일 멱등 키·응답 유실 | 기존 worker 작업 조회, 예약 중복 0, 알 수 없으면 reconcile |
| B09 | 부분 결과, checksum 불일치, 취소와 결과 수신 동시 발생 | 불완전 산출 미등록. 완료/취소 한 종결 상태 고정 |
| B10 | OOM, MPS 미지원, swap 급증 및 low disk | 진단·GPU 해제·health 갱신, 다른 backend 자동 오라우팅 없거나 승인된 동일 기능으로만 재배정 |
| B11 | Animation/Replacement 각 비교, MIX에 mask 누락 | 서로 다른 입력/결과 검증, Replacement 배경/경계 필수 QA |
| B12 | Qwen3-TTS WAV 길이와 timeline, 상품명 ko/zh/en | 실제 길이와 frame 원장 일치. 이름/발음 미승인 차단 |
| B13 | A2V 미지원, 승인 WAV를 지원하는 립싱크 존재/부재 | 지원 시 명시적 분기 및 재검수, 나머지는 승인된 내레이션 또는 차단 |
| B14 | 제품 lock·AI UGC 고지·경험담·입/음성 불일치 | 상품 디자인·로고·패키지 유지, 허위 사용 경험/고지 누락 차단 |
| B15 | 요금 output_second/input_audio_second/토큰 및 환산·fallback 비용 대사 | 세 항목 분리, 견적·실적·실패 비용 기록, 중복 청구 0 |
| B16 | M1 Max용 LTX Q4/Q8/I2V/Comfy 및 Wan 5/10초·지원 해상도 비교 | 벤치마크 CSV, peak/swap/품질·재생성 및 비용 결과, 실측 전 disabled |
| B17 | DANCE와 DRAMA, 제품 광고 및 UGC 승인 경로 | 광고/엔터테인먼트 동시 검수, 개별 권리·승인과 납품/발행 |
| B18 | Worker 인벤토리, 리소스/상태 API, 프로필 update 충돌 | 권한·스키마 검증, revision 고정, 인증 및 잘못된 소유 범위 차단 |

정적 검사 `python3 validate_design.py`는 JSON Schema 2020-12, 예제, 레지스트리 참조·기능, Mock 호환 DAG와 설계 DAG, 가격 단위 및 정책 테스트 fixture를 평가한다. 기존 런타임의 실제 Mock guard는 Vitest에서 실행한다. 새 Worker, Metal 및 실제 API end-to-end는 구현 후 실기기로 검증한다.
