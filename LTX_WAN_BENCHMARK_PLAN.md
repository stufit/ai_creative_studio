# v2.1 초기 벤치마크

권리를 확보한 fixture와 동일한 구도·프롬프트·target clip을 고정한다. 프로필별 cold load 1회 이상, warm 3회부터 측정하고 실패도 분모에 포함한다. p95는 샘플이 작은 동안 raw run, 중앙값, 최대값과 표본 수를 병기하고 장기 p95는 표본을 확보한 뒤 사용한다. 동일 seed는 같은 profile 내 반복 추적용이다. 다른 모델 간 동일 seed로 동작이 같아진다고 가정하지 않는다.

| 그룹 | 비교 경로 | 입력 및 주요 평점 |
|---|---|---|
| 일반 영상 | LTX 2.5 MLX Q4/Q8, 2.3 MLX/ComfyUI Distilled, LTX 2.5 ComfyUI, Wan TI2V 5B, LTX API/Kling/Omni | 같은 이미지·프롬프트, 5/10초 목표 및 480p/720p 지원 격자. 가로/세로를 분리하고 같은 모델 프레임 그리드 적용. LTX 2.5 API는 5초 미지원이므로 6초 입력/과금과 5초 편집본을 별개 기록. 지원이 없는 셀은 UNSUPPORTED |
| 모션 | Wan2.2 Animation/Replacement 각각 MPS/MLX, Wan Animate 2, LTX IC-LoRA, Kling V3 Motion Control | 동일한 캐릭터와 안무; 전신/얼굴, 손동작, 빠른 회전, 표정과 포즈 시간 오차, identity. 원본 배경 평가는 Replacement에서 필수. 다른 모델에서 미지원 항목은 N/A |
| 광고 | LTX 일반 I2V + LOCKED_COMPOSITE, 사진 기반 STATIC_MOTION, 실제 영상, 승인된 생성형 비교 | SKU 1종 3각도. 제품 로고·색상·패키지·기능, 카메라 회전, 미니어처, 의인화, 클로즈업, 실제 packshot, claim/고지 정확성 |
| 음성 | Qwen3-TTS 0.6B와 1.7B CustomVoice/Base 및 1.7B VoiceDesign, 필요 시 Eleven v4 | 동일한 승인 대사와 한국어·중국어·영어 제품명, 발음·감정·고정 음성 일관성, 실제 WAV 시간, 재생성·비용 |
| UGC | Qwen3-TTS → LTX A2V MLX/Comfy 또는 승인된 상용, 별도 립싱크 분기 | 음성 고정 + 캐릭터 이미지. 실제 오디오 타임라인, 입 모양/표정, 음성 변조·대체 여부, 실제 제품 합성·고지 |

실험에서는 오디오, 참조 이미지, 영상, 사용권, 모델/노드/포트 revision, 해상도/FPS/frame count, sampler/quant, seed, macOS, runtime version과 메모리 계측 도구를 기록한다. 로딩·큐 대기·추론·렌더·리뷰 시간을 분리한다. OS 프로세스 resident/pressure, MLX GPU peak, MPS 할당, 시작·최대 swap, 최고 통합 메모리 관측을 동시에 기록하되 겹치는 값을 합산하지 않는다. 작업 성공률과 OOM·timeout, 검수 통과·재생성, API quote와 실제 청구·제작비는 원인별로 남긴다.

초기 순서는 1~3초 호환 smoke → 5/10초 똑같은 장면 비교 → 선택된 3~5개 씬으로 30초 제품·드라마·댄스/교체 → UGC다. 전신/표정·제품·음성의 각 필수 표본에서 아티팩트 전체 decode 및 사람 검수, 하드 실패 0을 요구한다. 제품 fidelity/규제 위반, 무권리, 원음·고지 누락, 검수 우회는 운영 승격을 차단한다. 30초 광고 QA ≥85와 예산 충족, 로컬 재시도 포함 p95/압력/SLA는 실제 측정 후 승인한다. 후속 운영 허용은 해당 revision·하드웨어·입력 튜플에만 적용한다.

`benchmark_template.csv`는 공통 측정, `ad-benchmark-template.csv`는 광고 QA 및 기여도, `video-benchmark-template.csv`는 지원 튜플·비교군·영상/음성 품질과 에셋 식별 열을 갖는다. `evidence_kind`는 PUBLIC_VENDOR, COMMUNITY, ASSUMPTION, MEASURED_M1_MAX로 구분한다. 현재 MEASURED_M1_MAX 기록 없음.
