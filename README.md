# AI Creative Studio — 개발 설계 패키지 v2.0 (2026-12-11)

광고/커머스와 엔터테인먼트를 동일 MVP에 포함. 원래 v1.1 파일은 보존했다. 본 패키지가 신규 구현 기준이다.

## 읽는 순서
1. `AI_CREATIVE_STUDIO_ARCHITECTURE.md`: 공통 시스템, Mac 로컬 설치/워크플로, 상용 API, DB/큐/편집/게시 및 8주 병렬 계획.
2. `COMMERCE_ADVERTISING_DESIGN.md`: 자사/제휴/B2B/UGC 광고, 제품 보존, claim, 구매 경로, 캠페인, 정산, 정책.
3. `project.schema.json`, `script.schema.json`, `product.schema.json` 및 대응 example: 신규 API 계약/가상 fixture. 예시는 실제 상품 승인 자료가 아니다.
4. `workflow-template.example.json`: 조건부 DAG 설계 manifest, 실행 그래프가 아니다.
5. `model-registry.example.json`, `MODEL_REVIEW_2026-12-11.md`, `model-pricing.csv`: v1.1 모델/가격 검토 스냅샷 유지, 모든 모델 disabled. 이번 개편에서 전 모델 가격/ID 재검증하지 않음.
6. `compose.dev.yaml`, `.env.example`: 개발용 DB/큐 및 계정 설정 후보. 키 입력 전에 smoke test/권리/견적 승인.
7. `benchmark_template.csv`, `ad-benchmark-template.csv`: 결과 입력용 빈 양식.
8. `ACCEPTANCE_TESTS.md`, `CHANGELOG.md`, `validate_design.py`: 인수 테스트 계획, 변경 요약, 정적 검사.

## Codex 첫 작업
먼저 본 문서와 광고 상세 설계를 읽고 project contract를 기반으로 ADR 작성. Mock provider, 제품/권리/claim fixture, 광고 1개와 댄스 1개 vertical slice를 병렬 구현한다. 실제 유료 호출/발행은 하지 않는다. `python -m pip install jsonschema` 후 `python validate_design.py`로 계약 검사를 재현한다. DB/큐는 `.env.example`을 `.env`로 복사하고 비밀번호를 설정한 후 `docker compose -f compose.dev.yaml up -d` (로컬에서 실행, 현재 미실행). GPU 프로그램은 macOS 네이티브로 구동한다.

v1.1의 `engine` 필드는 신규 요청에서 purpose/format으로 변경된다. 기존 데이터를 실제 migration하는 코드는 포함하지 않는다. 기존 문서의 모델 정보는 계정/가격/라이선스 재확인 전 실행하지 않는다. 실제 설치, 영상 생성, API 호출, OAuth 심사, 판매 및 게시, Docker 실행은 수행하지 않았다. 실행 가능한 제품이나 ComfyUI 완성 그래프는 포함하지 않는다.

## 구현 현황 (Phase 1, 2026-12-11)

Mock Provider 기반으로 제품 광고와 댄스 워크플로가 end-to-end로 동작한다. 실제 모델·유료 API·SNS 발행은 연결되어 있지 않다.

- 결과와 검증: `docs/PHASE1_RESULTS.md`
- 설계 모순 검토: `docs/DESIGN_REVIEW.md` · ADR: `docs/adr/`
- 작업 목록: `docs/IMPLEMENTATION_TASKS.md` · DB: `docs/DB_MIGRATION_PLAN.md`
- 실행: `pnpm install && pnpm test`

## 구현 현황 (Phase 2 — PostgreSQL 저장소, 2026-12-11)

프로젝트 상태가 PostgreSQL 17에 저장된다. API와 워커를 별도 프로세스로 띄울 수 있고 재시작해도 이어서 진행한다. 실제 모델·유료 API·SNS 발행은 여전히 연결되어 있지 않다.

- 테이블 설계서(테이블·컬럼 설명): `docs/DB_SCHEMA.md` — 같은 설명이 DB에 `COMMENT ON`으로 들어 있다
- 결과와 검증: `docs/PHASE2_RESULTS.md` · 결정: `docs/adr/0011-prisma-persistence-unit-of-work.md`
- 실행: `pnpm db:up && pnpm db:migrate && pnpm test:integration`
