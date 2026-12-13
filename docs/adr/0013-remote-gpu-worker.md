# ADR-0013 원격 GPU 워커: Oracle 서버 오케스트레이션 + 소유자 MacBook의 아웃바운드 pull 워커

상태: 제안 (2026-12-13, 소유자 결정 대기 항목은 끝의 "열린 결정"). 설계: [ARCH §2.2](../../AI_CREATIVE_STUDIO_ARCHITECTURE.md#22-배포-토폴로지), [로컬 추론 §원격 GPU 워커](../../LOCAL_INFERENCE_DESIGN.md#원격-gpu-워커-adr-0013). 작업: [IMPLEMENTATION_TASKS RW-01~RW-14](../IMPLEMENTATION_TASKS.md#원격-gpu-워커-2026-12-13-adr-0013)

## 배경

지금은 Mac 한 대(M1 Max 64 GB)가 전부를 돌린다. Next.js, NestJS API, BullMQ 워커(`apps/worker`), PostgreSQL·Redis(Compose), Python 추론 서버(`services/local-inference`, loopback), FFmpeg 렌더러가 같은 호스트에 있다. 코드도 이 배치를 전제로 한다.

- `LocalWorkerProvider`(`packages/providers/src/local-worker`)는 추론 서버와 **파일 시스템을 공유**한다. 입력은 `ACS_LOCAL_STAGING_DIR`에 미리 복사하고(`stageInputFile`), 결과는 `acs-local://<objectKey>`를 `ACS_LOCAL_ARTIFACT_DIR` 아래 경로로 읽는다. 클라이언트는 loopback 주소만 허용한다(T01).
- 렌더는 BullMQ 워커 프로세스 안에서 `FfmpegRenderer`가 `ACS_RENDER_OUTPUT_DIR`에 쓰고, API는 같은 디렉터리에서 `acs-render://` 파일을 Range로 스트리밍한다(`review.service.ts`).
- 에셋은 `LocalAssetStore`(로컬 디렉터리)다.
- 하트비트는 API 프로세스의 `PlatformScheduler`가 `ACS_LOCAL_INFERENCE_URL`을 10초마다 조회한다(읽기 전용).

소유자는 Oracle Cloud 서버를 갖고 있다. 웹·API·DB·큐·게시를 그 서버에서 상시 운영해 어디서든 웹을 열고 생성 버튼을 누르고, 모델 작업(LTX, FLUX, TTS, Whisper, Qwen 대본·검수 모델, FFmpeg 렌더)은 Mac에서 돌린 뒤 결과를 올려 웹에서 검수·승인하고 YouTube·Instagram에 게시하려 한다. ARCH §2.2는 이미 "API·DB·큐·객체 저장소는 상시 서버, GPU Worker만 분리"를 운영 방향으로 적어 두었다. 이 ADR은 그 분리 방식을 정한다.

제약:

- Mac은 가정·이동 네트워크 뒤에 있고 절전·재부팅·회선 변경이 잦다. 인바운드 포트를 열지 않는다.
- GPU 동시성 1(LOCAL_INFERENCE_DESIGN "GPU 스케줄러")은 유지한다.
- 권리·승인·예산 규칙(ADR-0003, ADR-0009, ADR-0010), 폴링 보장(ADR-0012), 장면 QA와 부분 재생성 규칙([SCENE_QUALITY](../SCENE_QUALITY.md))은 바뀌지 않는다.
- 오즈모 포켓 4 광고 실행 결과(`docs/OSMO_POCKET4_AD_RESULTS.md`, 브랜치 `stufit/feat/real-ad-local`, develop 미병합)가 찾은 취소 경쟁 상태(CANCELED 6초 뒤 LTX 작업, 같은 초에 FLUX 작업이 제출됨, VALIDATING 중 취소 409)를 원격 경로에서 다시 만들지 않는다.

## 선택지

| | A. 아웃바운드 pull 워커 (권장) | B. 사설 오버레이 망(Tailscale/WireGuard) + 현재 HTTP 어댑터 재사용 |
|---|---|---|
| 연결 | Mac 에이전트가 HTTPS로 서버에 작업을 lease·heartbeat·renew·complete·fail. 서버 → Mac 연결 없음 | 서버(또는 Mac)가 tailnet 주소로 상대에 직접 연결 |
| 인바운드 포트 | Mac 없음. 서버는 443만 공개 | Mac 공개 포트 없음(tailnet만). 단 추론 서버나 DB·Redis를 tailnet 인터페이스에 바인딩해야 함 |
| 현재 코드와 맞춤 | `LocalWorkerProvider`의 HTTP 클라이언트·스테이징·해시 검사를 **Mac 쪽 에이전트가 그대로 재사용**. 서버 쪽에는 원격 작업 테이블과 `RemoteWorkerProvider`·`RemoteRenderer`가 새로 필요 | 어댑터가 공유 파일 시스템을 전제하므로 서버에서 Mac 추론 서버를 부르는 형태(B1)는 그대로 동작하지 않는다. 동작하는 형태는 Mac에서 `apps/worker` 전체를 돌리며 서버 PostgreSQL·Redis에 tailnet으로 붙는 것(B2) |
| 최소 권한 | 워커 토큰은 "lease한 작업 읽기 + 그 작업의 결과 쓰기"만 | B2: Mac이 DB 전체 쓰기 권한과 Redis를 가진다. B1: 추론 서버가 loopback이 아니게 됨(T01 위반) |
| 산출물 | 객체 저장소 사전 서명 PUT/GET. 서버가 해시 재검증 | 렌더·클립을 웹에서 보려면 결국 객체 저장소나 tailnet 파일 서빙이 필요 |
| 절전·오프라인 | 작업은 PostgreSQL 큐에서 기다린다. lease 만료 시 큐로 돌아감 | B2: BullMQ job lock 만료·stalled 처리에 의존. 서버 쪽에도 워커를 두면 같은 큐를 두 위치가 소비 |
| 취소 경쟁 | renew 응답에 취소 신호, 단계마다 재확인을 프로토콜로 강제 | 기존 노드 사이 확인만(ADR-0012 "범위 밖"), 그대로 남음 |
| 구현량 | 큼(테이블 4, API 7, 에이전트 1) | 작음(배포 설정 + 객체 저장소 + tailnet ACL) |
| 추가 의존 | 없음(HTTPS) | Tailscale 계정·클라이언트(또는 WireGuard 키 관리) |

## 결정

**A. 아웃바운드 pull 워커를 채택한다.** B는 단기 시연용 임시 다리로만 허용하며 운영 경로로 쓰지 않는다(아래 "B를 임시로 쓸 때의 조건"). Tailscale은 서버 SSH 관리 접근용으로만 권장한다.

### 1. 토폴로지

- **Oracle 서버**: Caddy(HTTPS·도메인·ACME), Next.js 웹, NestJS API(사업 API + 워커 API `/worker/v1`), 서버 오케스트레이터(현재 `apps/worker`의 BullMQ 소비자: DAG 진행, 라우팅, 권리·예산, 승인·게시), 게시 워커, PostgreSQL 17, Redis 7.4/BullMQ, 클라우드 공급자 어댑터(HYBRID·CLOUD_ONLY에서 승인된 경우만). 공개 포트는 443(ACME용 80)뿐이다.
- **소유자 Mac**: GPU 워커 에이전트(신규 `apps/gpu-agent`, Node/TS), Python 추론 서버(`127.0.0.1`만), FFmpeg 렌더·잠금 합성. 에이전트는 아웃바운드 HTTPS만 쓴다. 리스닝 포트는 추론 서버의 loopback 포트 하나다.
- **Oracle Object Storage**(S3 호환 API): 입력 원본, 중간 산출물, 최종 렌더, DB 백업(별도 버킷).

"큐 소비자가 Mac으로 옮겨간다"의 정확한 범위: **GPU·렌더 단계의 소비자**가 Mac 에이전트로 간다. DAG를 진행하는 BullMQ 소비자는 서버에 남는다. Mac은 Redis와 PostgreSQL에 접속하지 않는다. 원격 작업 큐는 Redis가 아니라 PostgreSQL 테이블(`remote_jobs`)이다. lease는 행 잠금(`FOR UPDATE SKIP LOCKED`)과 fencing 토큰으로 원자적으로 잡고, Redis가 사라져도 GPU 대기열은 보존된다.

### 2. 원격 작업과 lease 프로토콜

서버 엔진은 지금처럼 `GenerationProvider.submit / status / result / cancel`(ADR-0005)만 부른다. 원격 경로의 어댑터가 이를 테이블 조작으로 바꾼다.

- `RemoteWorkerProvider.submit()`: 프로젝트 상태가 실행 가능할 때만 `remote_jobs` 행을 **조건부 INSERT**한다(같은 트랜잭션에서 `projects.state NOT IN (CANCEL_REQUESTED, CANCELED, …)` 확인). 외부 ID는 `remote_jobs.id`다. 멱등 키는 지금과 같은 `<attemptId>:<manifestSha256>`(PROTOCOL.md §6)이고 unique 제약으로 막는다. 같은 키 재호출은 같은 행을 돌려준다.
- `status()`: 행 상태를 읽는다. `QUEUED`·`LEASED`는 진행 중이다. lease 만료로 큐에 돌아간 작업도 엔진이 보기엔 같은 외부 작업이 진행 중이다. **재배달은 새 attempt나 재예약을 만들지 않는다**(ADR-0012 3번 재개와 같은 성질).
- `RemoteRenderer`: `Renderer.render / composite`를 같은 테이블의 `RENDER`·`COMPOSITE` 작업으로 낸다. 노드는 ADR-0012 정책으로 기다리며 프로젝트 lease를 연장한다.

에이전트 API(`/worker/v1`, 워커 토큰 전용, 사업 API와 분리):

| 호출 | 계약 |
|---|---|
| `POST /worker/v1/leases` | long-poll 최대 25초. body: `requestId`(멱등), 지원 작업 종류, 설치 인벤토리 hash, 여유 메모리. 응답 200: `leaseId`, `fencing`, `expiresAt`(TTL 60초), 동결된 작업 요청(profile revision, manifest hash, parameters, 입력 역할·assetId·sha256·bytes·서명 GET URL). 없으면 204. 같은 `requestId`로 재요청하면 같은 lease를 준다(응답 유실 대비). 워커당 활성 lease는 최대 1(DB 부분 unique 제약) → Mac 전체 GPU 동시성 1 |
| `POST /worker/v1/leases/{id}/renew` | 20초마다. body: `fencing`, 단계(`STAGING/LOADING/RUNNING/UPLOADING`), 진행률. 응답: 새 `expiresAt`과 **`cancel: true/false`**, 프로젝트 상태. lease를 잃었으면 409 `LEASE_LOST` |
| `POST /worker/v1/jobs/{jobId}/artifacts` | 산출물 1개의 사전 서명 PUT 발급. body: 역할, sha256, bytes, contentType. 객체 키는 서버가 정한다(`ws/{workspaceId}/jobs/{jobId}/{role}-{sha256}.{ext}`). 현재 lease를 가진 작업에만 발급. 같은 (작업, 역할, sha256)은 같은 키 |
| `POST /worker/v1/leases/{id}/complete` | `Idempotency-Key = leaseId:fencing`. 산출물 목록(objectKey·sha256·bytes·contentType·probe)과 계측. 서버가 객체를 HEAD·스트리밍 재해시해 일치할 때만 `SUCCEEDED`로 원자 등록. 다른 fencing이면 409, 같은 키 반복은 같은 응답 |
| `POST /worker/v1/leases/{id}/fail` | 안정 코드(LOCAL_INFERENCE_DESIGN의 `GPU_OOM`, `MODEL_NOT_INSTALLED` 등) + 재시도 가능 여부 |
| `PUT /worker/v1/workers/{id}/heartbeat` | 10초. 상태, 인벤토리(설치 프로필·revision·digest), 여유 통합 메모리·swap·디스크, 에이전트·프로토콜 버전 |
| `POST /worker/v1/enroll` | 일회용 등록 코드 → 워커 토큰 교환(아래 5번) |

lease가 만료되면(마지막 renew 후 60초) 작업은 `QUEUED`로 돌아가고 `deliveryCount`가 1 오른다. 같은 워커는 **재회수 창**(기본 15분) 안에 아무도 다시 lease하지 않았다면 이전 `leaseId`로 renew해 작업을 되찾을 수 있다. Mac이 잠깐 잠들었다 깨어나 MLX 프로세스가 그대로 이어지는 경우 긴 LTX 작업을 처음부터 다시 돌리지 않기 위해서다. 되찾지 못하면 에이전트는 로컬 작업을 취소하고 산출물을 버린다. 재배달 3회를 넘기면 `FAILED/WORKER_LOST`이며, 기존 라우팅과 fallback 규칙(ADR-0003)이 다음을 정한다.

### 3. 산출물과 입력

- 저장소 추상화 `ArtifactStore`(`presignPut / presignGet / head / openRead / delete`): 구현은 `LocalFsArtifactStore`(개발. 서명 URL은 API의 HMAC 서명 경로)와 `S3ArtifactStore`(Oracle Object Storage S3 호환 엔드포인트). 새 URI는 `acs-obj://{bucket}/{key}`. 기존 `acs-render://`·`acs-local://` 읽기는 이행 기간 동안 유지한다.
- Mac은 서버가 발급한 **산출물별 사전 서명 PUT**(TTL 15분, contentType·크기 고정)으로 올린다. sha256은 양쪽에서 확인한다. Mac은 쓰기 전과 업로드 전에, 서버는 complete 시 객체를 스트리밍으로 다시 해시한다. 결과는 `artifact_objects`와 렌더 manifest(`objectKey`, `sha256`, `bytes`, `verifiedAt`, `workerId`)에 기록한다. 저장소가 업로드 checksum 헤더를 검증하는지는 확인 후 추가 방어로 쓴다. 서버 재해시가 기본이다.
- 승인은 서버가 검증한 렌더 sha256에 묶인다(ADR-0010 공식 불변). 객체 키에 sha256이 들어가고 덮어쓰지 않으므로 같은 키는 항상 같은 바이트다. 게시 직전 서버는 객체를 다시 해시해 승인 바인딩과 비교한다.
- 웹 재생·다운로드: API가 권한을 검사한 뒤 **서명 GET**(TTL 10분, Range 가능)으로 302 리디렉트한다. "끝까지 재생해야 승인" 규칙은 그대로다.
- Instagram: 게시 시점에 해당 렌더 객체 하나의 공개 HTTPS 서명 URL을 만든다. 철회 가능한 Oracle pre-authenticated request(만료 2시간, 컨테이너 `FINISHED` 뒤 삭제)를 권장하고, 철회가 불가능한 S3 서명이면 1시간 TTL로 한다. YouTube는 게시 워커가 객체를 스트리밍해 업로드한다.
- 입력(제품 원본, 키프레임, 음성, 드라이빙 영상): lease 응답의 서명 GET으로 받아 `~/AIStudio/cache/blobs/sha256/<ab>/<sha256>`에 내용 주소로 캐시하고, 해시가 맞을 때만 기존 `stageInputFile`로 스테이징한다. Mac이 직접 만든 산출물은 이미 캐시에 있으므로 키프레임 → 영상, 클립 → 렌더 연결에서 다시 받지 않는다. 잠금 합성은 등록 원본의 sha256이 일치할 때만 실행한다(AGENTS.md).

보존·수명주기(ARCH §14.3 기준값, 버킷 prefix별 lifecycle 규칙):

| prefix | 내용 | 보존 |
|---|---|---|
| `ws/*/inputs/` | 제품·브랜드 원본, 권리 증빙 연결 에셋 | 자동 삭제 없음. 제품 버전 보관 해제 시 운영자 삭제 |
| `ws/*/jobs/` | 키프레임·클립·음성·QA 프레임 | 프로젝트 종료(게시·취소·실패) 후 30일 |
| `ws/*/renders/` | 최종 렌더 | 승인본 180일(고객 계약 우선), 예약·게시 대기 중인 렌더는 보존 hold. 미승인·반려 30일 |
| (전체) | 미완료 multipart 업로드 | 1일 뒤 중단 |
| 백업 버킷 | DB 덤프 | 일 14개 + 주 8개, 버전 관리 |

DB의 해시·manifest·감사 기록은 객체가 지워져도 남는다. Mac 캐시는 크기 상한(기본 50 GB) LRU를 쓰고, 업로드가 서버에서 확인된 산출물은 7일 뒤 로컬 `artifacts/`에서 지운다.

### 4. 워커 상태(presence)와 대기

- 상태: `ONLINE`(heartbeat 30초 이내, lease 없음), `BUSY`(활성 lease), `DRAINING`(소유자가 새 lease 중단을 요청, 진행 중 작업은 끝냄), `OFFLINE`(heartbeat 30초 초과), `REVOKED`. 제작 보드와 알림에 표시한다([플랫폼 웹 §5.4·§5.14](../PLATFORM_WEB_DESIGN.md#54-w04-제작-보드-와이어프레임-boardhtml)).
- 서버는 작업의 요구 프로필 revision·digest를 워커가 보고한 인벤토리와 맞춰 볼 때만 lease를 준다. 등록 워커 중 그 프로필을 보고한 적이 없으면 라우터 후보에서 빠진다(현재 "인벤토리 → 레지스트리 행"과 같다).
- Mac이 잠들거나 꺼져 있으면 작업은 `QUEUED`로 기다린다. ADR-0012의 기한은 둘로 나눈다. **큐 기한**은 작성부터 첫 lease까지이며 기본 72시간, 프로젝트별로 바꿀 수 있다. 초과하면 `FAILED/WORKER_QUEUE_TIMEOUT`이 되고 예약을 해제하며, 사용자가 다시 실행할 수 있다. **실행 기한**은 첫 lease부터 잰다. 지금의 클래스별 기본값(SCRIPT 5분, IMAGE 10분, 영상 60분)을 그대로 쓴다. 큐에서 기다린 시간은 `POLL_TIMEOUT` 근거가 되지 않는다.
- 실행 중 Mac이 잠들면 lease가 60초 뒤 만료된다. 재회수 창 안에 깨어나면 이어 가고, 지나면 처음부터 다시 실행한다(`deliveryCount` 상한 3).
- 권장 운영: 에이전트가 `BUSY`인 동안 `caffeinate -i`를 쥐어 유휴 잠자기를 막는다(lease를 놓으면 해제). 전원 연결 상태에서 "디스플레이가 꺼져도 자동 잠자기 방지"를 켠다. 뚜껑을 닫는다면 전원과 외부 디스플레이가 있어야 한다. 에이전트와 추론 서버는 사용자 세션의 launchd LaunchAgent로 실행한다.
- GPU 동시성 1은 워커당 활성 lease 1개, 추론 서버의 호스트 GPU 잠금, 에이전트 내부 단일 실행 루프 세 겹으로 유지한다. 렌더·합성도 같은 lease 슬롯을 쓴다(메모리 경합 방지. 비-GPU 병렬화는 나중에 측정 후).

### 5. 보안

- **워커별 자격 증명**: 소유자(OWNER)가 웹 설정에서 워커를 만들면 일회용 등록 코드(10분, 1회)를 한 번만 보여 준다. 에이전트가 이를 256비트 불투명 토큰으로 교환하고 macOS 키체인에 보관한다. 서버는 토큰의 sha256만 저장한다(고객 검수 링크와 같은 방식). 회전은 새 토큰을 발급하고 겹침 기간(기본 24시간) 뒤 이전 토큰을 만료하는 방식이며 기본 90일 주기다. 폐기하면 즉시 401이고, 그 워커의 활성 lease는 만료 처리되어 큐로 돌아가며 감사 기록이 남는다. 나중에 mTLS를 추가할 수 있다.
- **최소 권한 scope**: `presence:write`, `jobs:lease`, `inputs:read`(lease한 작업의 입력에만 서명 GET), `artifacts:write`(lease한 작업의 서버 지정 키에만 서명 PUT). 사업 API, 다른 작업, 승인, 게시, 예산, DB, Redis에는 접근하지 않는다. 워커 API에 rate limit을 둔다.
- PostgreSQL·Redis는 서버 내부 네트워크(또는 loopback)에만 바인딩하고 공개 보안 목록에 열지 않는다. 모든 구간은 TLS다. 브라우저 ↔ Caddy, 에이전트 ↔ API, 서버·에이전트 ↔ Object Storage 모두 HTTPS를 쓴다. SSH는 소유자 IP 제한이나 OCI Bastion 또는 Tailscale로만 연다.
- 추론 서버는 지금처럼 `127.0.0.1`에 바인딩하고 서비스 토큰을 유지한다. loopback 강제(T01)는 그대로이며, 호출 주체만 NestJS 워커에서 Mac 에이전트로 바뀐다. 사용자 지정 URL·경로·셸 인수는 에이전트도 추론 서버에 넘기지 않는다(입력은 서버가 정한 서명 URL과 sha256뿐). 외부 모델 공급자 키는 Mac에 두지 않는다.
- 권리·승인 규칙 불변: 권리 게이트, claim, 고지, 승인 바인딩은 서버에서만 판단한다. 승인은 서버가 검증한 업로드 렌더 해시에 묶인다.

### 6. 기존 규칙과의 관계

- **실행 모드(ADR-0003)**: LOCAL_ONLY는 계속 "AI 추론은 소유자 기기에서만"이다. 원격 워커 프로필은 `location=LOCAL`이며, **소유자 워크스페이스에 등록된 워커**에서만 lease할 수 있다. Oracle 서버와 Object Storage는 소유자 테넌시의 오케스트레이션·보관 계층이고 외부 AI 공급자가 아니다. 서버는 추론하지 않는다. 클라우드 어댑터는 서버에서 돌고 HYBRID 승인·`EXTERNAL_FALLBACK` 규칙을 그대로 따른다.
- **취소 경쟁**: (1) 프로젝트 취소는 어느 상태에서든 `CANCEL_REQUESTED`로 받는다(VALIDATING 409 제거). 같은 트랜잭션에서 그 프로젝트의 `QUEUED` 원격 작업을 `CANCELED`로, `LEASED` 작업을 `CANCEL_REQUESTED`로 바꾼다. (2) `submit()`의 조건부 INSERT로 취소 뒤에는 새 원격 작업이 생기지 않는다. (3) lease 발급 시 프로젝트 상태를 다시 본다. (4) 에이전트는 **각 단계 전**(입력 스테이징, 모델 로딩·추론 제출, 업로드, complete)과 매 renew에서 `cancel` 신호를 확인한다. 신호를 받으면 추론 서버 `POST /v1/jobs/{id}/cancel`을 부르고 업로드하지 않는다. (5) 취소된 작업의 늦은 complete는 409이고 산출물은 등록하지 않는다. 이미 올라간 객체는 lifecycle로 지운다.
- **폴링(ADR-0012)**: 정책·소유 토큰 가드·외부 ID 기준 재개는 그대로다. 원격 대기는 ADR-0012의 "(b)로 옮기는 조건" 4번(여러 오케스트레이터 워커가 추론 워커 하나를 공유)에 해당하고, Mac 오프라인 시 대기가 길어질 수 있다. 1단계(RW-05)는 (a)를 유지하되 큐 기한을 분리하고 서버 오케스트레이터 프로세스를 프로젝트 동시 수만큼 둔다(대기는 I/O). 이후 RW-14에서 `QUEUED` 원격 작업을 기다리는 노드를 poll job으로 중단·재개하는 (b)로 옮긴다.
- **예산(ADR-0009)**: 로컬 원격 작업의 외부 사용료는 0이고 예약·정산 규칙은 같다. 큐 대기 중에 유료 예약을 쥐지 않는다(로컬 작업의 예약은 0). 클라우드 작업은 서버에서 제출하므로 지금과 같다. Object Storage 용량·egress와 Mac 가동 시간은 비용 지표로 따로 모은다.
- **장면 QA·부분 재생성(SCENE_QUALITY)**: 검수 모델 작업도 원격 작업(`QUALITY_CHECK`)일 뿐이다. 자동 재생성은 예산·권한 검사를 통과한 실패 장면만, 프로젝트당 한 묶음이다. 정상 장면·음성·자막·잠금 합성 장면은 보존한다. 검수 모델의 자유 텍스트는 생성 프롬프트로 돌아가지 않는다. 회귀 테스트는 원격 작업 수가 실패 장면 수와 같음을 확인한다.

## 결과

- 웹·승인·게시는 Mac 상태와 무관하게 동작한다. Mac이 꺼져 있으면 생성만 기다린다.
- Mac은 공개 포트 없이 아웃바운드 HTTPS만 쓴다. 워커 토큰이 유출되어도 범위는 "lease 가능한 작업의 입력 읽기와 그 결과 쓰기"이고, 폐기는 즉시다.
- 산출물이 네트워크를 건너므로 해시 검증 지점이 셋으로 는다(Mac 생성, 서버 complete, 게시 직전). 가정 회선의 업로드 대역이 결과 도착 시간에 더해진다(최종 렌더 20~40 MB 수준).
- 새 테이블 `workers`, `worker_credentials`, `remote_jobs`, `artifact_objects`와 마이그레이션이 필요하다. LOCAL_INFERENCE_DESIGN이 미뤄 둔 "push 등록·heartbeat(`/internal/v1/local-workers/*`)"는 이 ADR의 `/worker/v1`로 대체한다.
- 개발 모드는 유지한다. `ACS_GPU_MODE=inline`은 지금의 단일 Mac 경로(공유 파일 시스템, `LocalWorkerProvider`, 프로세스 내 FFmpeg)다. `ACS_GPU_MODE=remote`에서는 같은 Mac에서 서버 스택과 에이전트를 함께 띄우고 `LocalFsArtifactStore`를 쓸 수 있다. 원격 프로토콜을 클라우드 없이 시험하는 기본 개발 경로다.
- 위험: Always Free A1 용량 부족·유휴 회수 정책, Object Storage S3 호환 기능 차이(checksum 헤더, 사전 서명 조건), Mac 절전 설정 누락에 따른 반복 재실행. 각각 RW-11·RW-01·RW-06 인수 테스트로 확인한다.

## B를 임시로 쓸 때의 조건 (선택)

RW-04 이전에 시연이 필요하면 다음만 허용한다. Mac에서 `apps/worker` 전체를 돌리고, 서버 PostgreSQL·Redis는 tailnet 인터페이스에만 바인딩하며, Tailscale ACL로 Mac 태그만 5432/6379에 접근시킨다. 추론 서버는 loopback을 유지한다. 렌더는 RW-01의 객체 저장소로 올리고, 서버 쪽 BullMQ 소비자는 끈다(같은 큐를 두 위치가 소비하지 않게). DB 자격 증명이 Mac에 있으므로 RW-06 완료 즉시 걷어 낸다.

## 열린 결정 (소유자)

1. 도메인과 DNS(예: `studio.<소유 도메인>`), Instagram 컨테이너용 URL이 같은 도메인이어야 하는지 여부.
2. Object Storage 버킷 이름·리전·namespace, Instagram 서명 URL 방식(pre-authenticated request 권장 vs S3 서명), 고객 계약에 따른 승인본 보존 기간.
3. 연결 방식 최종 확인: pull(권장) 채택, Tailscale 임시 다리를 쓸지 여부.
4. 서버 형상: Always Free A1(4 OCPU/24 GB) vs 유료 전환(유휴 회수 회피), DB를 VM 안 PostgreSQL로 둘지 OCI 관리형으로 둘지.
5. 큐 기한 기본값(72시간)과 재회수 창(15분).
