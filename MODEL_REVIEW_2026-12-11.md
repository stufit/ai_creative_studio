# AI Shortform Studio — 모델 및 가격 재검토 v1.1

기준일: 2026-12-11. 기존 v1.0 보존, v1.1 별도 파일. 모든 가격은 공개 자료의 해당 공급자/endpoint 기준 USD이며 실제 계정 청구 미검증. 환율 1,450원은 비교용 고정 가정. 최신 출시 여부는 확인 가능한 공식/공급자 자료 범위이며 모든 시장 모델의 완전한 전수조사나 실제 생성 품질 순위가 아니다.

## 1. 변경 결정

| 영역 | 기존 | v1.1 결정 | 이유 |
|---|---|---|---|
| 대본 | Qwen3 / 상용 LLM 미지정 | Sol 6.2, Flash-Lite / 로컬 Qwen3.5 9B + Qwen4 비교 | 정확한 API ID, 신규 35B-A3B, 비용과 Mac 부하 분리 |
| 캐릭터 이미지 | Nano Banana 2 | Nano Banana 3 우선, 2.1 fallback | 12/8 출시, Cloud 1K 출력 발표가 동일 |
| 이미지 대체 | GPT Image 계열 | GPT Image 2.6 Flare/Sunburst | 신규 API 확인, Flare 가격 quote 필요 |
| 로컬 이미지 | FLUX.1 Schnell | FLUX.2 Klein 4B 우선, FLUX 3 Image Klein 실험 | 4B Apache-2.0, 3 라이선스 및 Mac 호환 검증 전 운영 금지 |
| 춤 | Kling V3 Std/Pro | 유지 (2.6 경제형) | Kling 4.0 일반 I2V와 동작 전이 기능 차이 |
| 원본 인물 교체 | Wan2.2 Animate Replace | 유지, Wan Animate 2 비교 | 최신 motion과 원본 배경 replacement 기능 동일 아님 |
| 일반 영상 | fal I2V/Omni 미지정 | Omni 1.2, Kling 4 Flash, H3 Max, Wan 3.0 | 명확한 endpoint/공개가 |
| 핵심 장면 | 미지정 | Kling 4.0, Seedance 2.5 Flash/US | 비싼 모델은 전체 영상 대신 중요 씬 |
| 음성 | ElevenLabs 미지정 | v4 Turbo 우선, v4 감정 표현 비교 | 공개 API 문자 비용 절반 |
| 립싱크 | 미지정 | Act-Two, H3 Max Lip Sync P2 | 성격 다른 입력 유형을 분리 |
| 검수 | Gemini 미지정 | 3.8 Flash + FFprobe, 4 Hydrogen 비교 | 영상 입력·공개 가격 확인; 3.5는 fallback |
| STT | Whisper | 유지 / 신규 Gemini 3.5 Transcribe 비교 후보 | 로컬 타임스탬프 및 비용. 최신 모델의 한국어 이점 미실측 |

## 2. 비교 기준 및 주의

- Google Flow 구독, Google Cloud Gemini for business, Gemini Developer API는 서로 다른 가격/인증/모델 가용성을 가질 수 있다. Nano Banana 3는 확인된 Cloud 경로로 지정한다. 소비자 구독의 API 크레딧 전환을 가정하지 않는다.
- Nano Banana 3의 발표가는 1K 이미지 출력 예시다. 모든 9:16 해상도/입력/추론을 포함한 고정 장당 단가가 아니다. NB2/2 Lite와 GPT Image 2.6은 토큰 기반으로 실제 usage를 기록한다.
- H3 Max 이전 할인 768p $0.02 대신 현재 공개 정상가 $0.08을 사용한다. 오래된 검색 결과와 현재 페이지가 상충하면 현재 endpoint와 견적을 우선한다.
- Omni 1.2는 영상 출력 $12/100만 토큰, 이전 1.1 $17.50. 720p 기준 약 $0.069504/초(출력만). 가격 비교에서 입력 영상·추론 비용을 생략할 수 없다.
- Kling V4 4K/HDR 및 Seedance 고해상도는 기본 1080×1920 납품 목적에 비용 부담이 있어 기본 비활성. 최신 비디오 생성 모델이 전용 모션 전이를 지원한다는 의미는 아니다.
- FLUX 3 가중치 공개와 상업 SaaS 허용은 별개. 자격과 사용 범위 확인 전 비활성화. M1 Max에서 BF16/FP8/NVFP4 속도·호환 실측 없음.
- Qwen4 설치 태그는 확인되나 64GB Mac의 실제 메모리, 한국어 대본 품질, Ollama 버전 호환성을 검증해야 한다. `qwen4`의 digest 고정 전 운영 금지. 일반 대본은 9B부터 시작.
- 최신 Claude 계열은 선택적 대본 adapter로 등록했다. 신규 STT, 기타 독점 영상 모델 등은 필수 의존성으로 추가하지 않았다. 경쟁 제품 전수 비교 대신 해당 MVP에 필요한 기능의 검증 가능한 경로와 예산 통제를 우선한다. 가격 미확정 모델은 무료로 처리하지 않는다.

## 2.1 최신 LLM/TTS 추가 검토

- Claude Sonnet 5.5 (입력/출력 $2/$10 per MTok)는 GPT-6.2 Sol과 같은 표준 토큰 가격으로 대본 품질 A/B 비교 후보. Opus 5.5 $4/$20, Fable 5.2 $8/$40, Haiku 5.5 $0.10/$0.50부터. 공급자 추가 자체가 필요하진 않으므로 초기에는 Sol과 Sonnet 중 하나만 통합한다. [S57]
- Gemini 4 Hydrogen은 11월 12일 공개, 영상 입력과 structured output을 지원한다. Cloud 공개 global 표의 입력/출력 $2.70/$13.50 per MTok. Neon도 공개되었으나 $5.40/$27로 일반 QA의 기본값으로는 채택하지 않는다. Cloud 3.8 Flash는 12/31까지 $0.75/$3.75, 2027년부터 $1.50/$7.50. QA 기본 후보는 3.8, 최신 Hydrogen은 비교용. 3.8/4의 실제 가격은 계정 tier에 맞춰 재조회. [S27,S29,S58–S60]
- Gemini 3.8 Flash TTS: Developer API 12월 말까지 입력 $0.50/MTok, 출력 $9/MTok, 2027년 $1/$18. 10초 출력 환산 $0.00225 → $0.0045. ElevenLabs는 문자 단위라 실제 동일 한국어 대사 및 발화 길이로 비교한다. [S55]
- Runway Gen-4.5와 Aleph 2.0도 카탈로그에 있음. 전자는 가격 재확인 후보, 후자는 영상 편집 $0.28/초 공개가. 초기 I2V는 기존에 확보한 가격/기능 후보 우선. [S52]

## 3. 가격 데이터 사용법

`model-pricing.csv`는 UTF-8 BOM으로 저장된 가격 구성요소 표다. 동일 key의 여러 행은 해상도 선택지 또는 별도 토큰 구성요소다. 초당 환산값과 토큰 값, 1K 이미지 환산값과 원 토큰 요금을 동시에 합산하지 않는다. `quote_required`는 유료 실행 차단 상태다. `model-registry.example.json`은 공급자별 정확한 ID/가격/후보 순서를 기록한다. 모든 모델은 disabled. 개발자는 계정·권리·가격·벤치마크 통과 시에만 enabled로 변경한다. fal estimate 및 provider usage 조회 결과를 저장하고 실제 청구를 reconcile한다.

## 4. 30초 제작비 비교 및 테스트 순서

기술 설계서 §13.1.1~13.1.3에 일반 영상, 텍스트·이미지·음성 및 총원가 표를 추가했다. §13.3에 로컬/상용 쌍별 비교를 추가했다. P0는 기존 Wan/Kling 모션 비교를 우선한다. P1에서는 Nano Banana 3/2.1과 GPT Image 2.6, Omni 1.2/Kling 4/H3 Max/Wan 3.0, Qwen3.5/Qwen4, v4/v4 Turbo를 같은 입력으로 시험한다. 최신 모델의 품질이 더 좋다는 결론은 아직 실측 전이다.

## 5. 공식 출처 (신규 검토)

- [S25] Nano Banana 3 공개 및 1K 요금: https://cloud.google.com/blog/products/ai-machine-learning/announcing-nano-banana-3
- [S26] Nano Banana 3 모델 ID 및 개발 가이드: https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3
- [S27] Google Cloud 표준/Flex/Priority 가격: https://cloud.google.com/model-garden/pricing?hl=ko
- [S28] Nano Banana 3 API 개발 가이드: https://docs.cloud.google.com/gemini/platform/models/guides/gemini-nano-banana-3
- [S29] Google Cloud 모델 수명주기: https://docs.cloud.google.com/gemini/platform/models/model-versions
- [S30] GPT-6.2 Sol API, 표준 가격: https://developers.openai.com/api/docs/models/gpt-6.2-sol
- [S31] OpenAI 표준 가격, GPT-6.2 Astra 및 Image: https://developers.openai.com/api/docs/pricing?image-pricing-expanded=true&latest-pricing-expanded=true
- [S32] GPT Image 2.6 API: https://fal.ai/gpt-image-2.6
- [S33] Gemini 3.5 Flash 모델: https://docs.cloud.google.com/gemini/platform/models/gemini/3-5-flash
- [S34] Gemini Omni 1.2 Flash 모델: https://docs.cloud.google.com/gemini/platform/models/gemini/omni-1-2-flash
- [S35] Kling 4.0 I2V 현재 가격: https://fal.ai/models/kling/v4/image-to-video
- [S36] Kling 4.0 Flash I2V: https://fal.ai/models/kling/v4/flash/image-to-video
- [S37] H3 Max I2V 현재 가격: https://fal.ai/models/minimax/h3-max/image-to-video
- [S38] Wan 3.0 API 및 해상도 가격: https://fal.ai/wan-3
- [S39] Seedance 2.5 US I2V: https://fal.ai/models/bytedance/seedance-2.5/us/image-to-video
- [S40] Seedance 2.5 Flash I2V: https://fal.ai/models/bytedance/seedance-2.5/flash/image-to-video
- [S41] ElevenLabs API 요금: https://elevenlabs.io/pricing/api
- [S42] ElevenLabs 모델 및 ID: https://elevenlabs.io/docs/overview/models/
- [S43] Qwen4 공식 출시 및 가중치: https://github.com/QwenLM/Qwen4
- [S44] Ollama Qwen4 패키지: https://ollama.com/library/qwen4
- [S45] Qwen3.5 태그와 용량: https://ollama.com/library/qwen3.5
- [S46] FLUX.2 Klein ComfyUI 공식 템플릿: https://docs.comfy.org/tutorials/flux/flux-2-klein
- [S47] FLUX.2 Klein 4B Apache-2.0 / 9B 제한: https://huggingface.co/black-forest-labs/FLUX.2-klein-4B
- [S48] FLUX 3 Image Klein 최신 가중치 및 라이선스: https://huggingface.co/black-forest-labs/flux-3-image-klein
- [S49] FLUX 3 Kommunity License 전문: https://huggingface.co/black-forest-labs/flux-3-image-klein/blob/main/LICENSE.md
- [S50] Qwen3-TTS 공식 저장소: https://github.com/QwenLM/Qwen3-TTS
- [S51] MLX Audio Qwen3-TTS 호환 모델: https://github.com/Blaizzy/mlx-audio/blob/main/docs/models/tts/qwen3-tts.md
- [S52] Runway 모델 가격 및 ID: https://docs.dev.runwayml.com/guides/models/
- [S53] H3 Max 이미지 기반 lip sync: https://fal.ai/models/minimax/h3-max/lip-sync/image-to-video
- [S54] fal 비용 조회 및 estimate API: https://fal.ai/docs/documentation/model-apis/pricing
- [S55] Gemini 3.8 Flash 등 Developer API 가격: https://ai.google.dev/gemini-api/docs/pricing?sid=4323e669-367d-4e2f-b0be-2b51d68ae70f
- [S56] GPT Image 2.6 Sunburst 공개 토큰 단가: https://fal.ai/learn/tools/best-text-to-image-apis-2026
- [S12] Kling Motion Control: https://fal.ai/kling-motion-control
- [S14] Wan Replace: https://fal.ai/models/fal-ai/wan/v2.2-14b/animate/replace
- [S3] Wan Animate 2: https://docs.comfy.org/tutorials/video/wan/wan-animate-2

- [S57] Claude 최신 API 모델 및 기본 단가: https://platform.claude.com/docs/en/models/overview?trk=feed_main-feed-card_feed-article-content
- [S58] Gemini 4 Hydrogen 모델/동영상 QA/structured output: https://docs.cloud.google.com/gemini/platform/models/gemini/4-hydrogen
- [S59] Gemini 4 모델 전체 목록: https://docs.cloud.google.com/gemini/platform/models/google-models
- [S60] Gemini 4 SDK 마이그레이션: https://docs.cloud.google.com/gemini/platform/models/start/get-started-with-gemini-4
