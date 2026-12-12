# v2.1 모델 라이선스 검토

검토일 2026-12-12. 공개 원문이 허용하는 범위와 ACS의 사업 형태별 승인 상태를 구분한다. 등록된 모든 경로의 운영 승인 상태는 UNVERIFIED이며 사업 주체·고객 계약·배포 형태가 정해지면 프로필 단위로 승인한다.

## LTX 공개 가중치와 API

- LTX-2.5 카드가 연결하는 **LTX-2.x Community License**는 2026-08-11 발행 및 2026-11-11 개정이다. §2.1은 연매출 **USD 10M 이상** 법인의 상업적 사용에 유료 계약을 요구한다. §2.2 비상업 예외는 제한된 비운영 테스트/연구이며 수익 활동, 최종 사용자 영향 및 상업용 학습·증류에 적용되지 않는다. 최초 승인과 정기 검토에서 §1.6에 따라 자회사, 계열사 및 공동 지배 법인의 매출을 합산한다. [LTX-2.x 라이선스 원문](https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x) · [2.5 모델 카드](https://huggingface.co/Lightricks/LTX-2.5).
- §3은 제3자 호스팅/SaaS, 복제·재배포에 §4와 Attachment A의 강제 가능한 downstream 약정과 고지, 라이선스 및 부속 문서 전달, 수정 표시와 권리 고지를 요구한다. 파생 가중치·LoRA 및 출력 학습을 포함한 파생물에도 조건이 이어진다. §3.5에 따라 해당 상업 법인에 파생물을 이전할 때 사전에 별도 계약 여부를 확인하고 서면 통지한다. Attachment A (18)은 상업적으로 다른 모델을 학습·개선하는 용도를 제한하며, (20)은 Lightricks와 직접 경쟁하거나 제품을 대체할 서비스에 별도 상업 라이선스를 요구한다. [LTX-2.x 라이선스 원문](https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x).
- LTX-2.3 카드의 별도 **LTX-2 Community License**는 2026-01-05 판이다. 이 원문도 USD 10M 이상 사업 주체의 유료 계약과 조건부 제3자 호스팅 조항을 둔다. 매출·사용·배포 조건은 해당 원문과 체크포인트 revision으로 고정한다. 2.5 개정판의 조항 번호를 2.3에 그대로 적용하지 않는다. Python 소스 Apache-2.0, Desktop 앱 소스, MLX 변환 코드·가중치·텍스트 인코더·보조 LoRA를 따로 기록한다. [2.3 카드](https://huggingface.co/Lightricks/LTX-2.3) · [LTX-2 라이선스](https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2).
- LTX 공식 API는 크레딧 및 서비스 약관 적용. 공식 도움말은 API 결과의 상업 사용이 서비스 약관에 따르며 별도 공개 가중치 매출 기준이 없다고 설명한다. API 접근권 재판매, white-label, 제3자 입력 보관, 사용자 데이터 학습 및 DPA 조건은 실제 계약 원문 확인 전 비활성이다. [LTX 결과물과 API](https://help.ltx.io/hc/en-us/articles/37290270398610-Who-owns-the-content-I-create-with-LTX).

| 사업 형태 | 공개 가중치 경로의 확인 조건 | API 경로의 확인 조건 |
|---|---|---|
| 자체 SNS 채널 | 수익화·광고 매출에 해당하는 법인 범위, 플랫폼·인물·음원 권리 | 약관/플랫폼 AI 고지 |
| 자사 제품 광고 | 법인 매출 조건, 품목 규제·claim·상표 권리 | 상용 결과 범위, 입력 이용 약정 |
| 쿠팡 파트너스 | 제휴 수익은 상업 사용으로 평가, 상품 이미지 및 링크 사용권 | 공급자 약관 및 제휴 별도 정책 |
| 기업 광고 제작 대행 | 고객에 완성 영상 납품, 고객 데이터 권리, 가중치·LoRA 이전 시 §3 확인 | 위탁 처리, 고객 계약의 외부 전송 및 납품 권리 |
| 내부 직원 제작 프로그램 | 직원 운영·업무 목적의 상업 사용 조건 검토 | 조직 계정·접근 정책·비밀 데이터 범위 |
| 외부 고객용 SaaS | §3 및 Attachment A (20), 약관 전달 및 집행, 유료 계약 판단. 운영 차단 중 | 약관, 재위탁, 콘텐츠 책임, API 통합 범위 서면 확인 |
| AI 영상 API 재판매 | 외부 호스팅과 경쟁/대체 여부 검토, 서면 계약 확인까지 차단 | 리셀러 및 API 이용 권한을 서면으로 확보하기 전 차단 |
| 모델 가중치 재배포 | 원본과 파생 구분, 통지·약관 동봉·라이선스·다운스트림 조건 확보 | SaaS/API 결과 제공 경로와 별개, 가중치 전송 권리 확보 필요 |

## 다른 계열

| 대상 | 공개 원문에서 확인한 범위 | 검증 대기 |
|---|---|---|
| Wan2.2 TI2V/Animate | upstream Apache-2.0. [Wan 공식 저장소](https://github.com/Wan-Video/Wan2.2) | Comfy 그래프, pose/face/mask 의존 모델 및 Spielberg 변환 코드·vendor·weights를 따로 고정. Wan Animate 2 카드도 Apache-2.0을 표시하며, 보조 모델 권리는 별도 확인 |
| Qwen3-TTS, Qwen Image Edit, Qwen4 | 해당 upstream Apache-2.0. [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) · [Image Edit](https://huggingface.co/Qwen/Qwen-Image-Edit-2511) · [Qwen4](https://huggingface.co/Qwen/Qwen4-35B-A3B) | MLX Audio/MLX 변환과 데이터·음성 사용 동의. Voice Design으로 실존인물 흉내를 자동 생성하지 않는다 |
| FLUX.2 Klein 4B/9B | 4B Apache-2.0, 9B 별도 비상업 가중치. [BFL 가이드](https://help.bfl.ai/articles/7108141705-can-i-run-or-fine-tune-flux-2-klein-locally) | 선택된 VAE/encoder와 MPS/MLX 리패키지 조건 |
| FLUX 3 Image Klein | Kommunity License 적용. [원문](https://huggingface.co/black-forest-labs/flux-3-image-klein/blob/main/LICENSE.md) | 관계사와 합산한 연환산 총매출 USD 5M 미만 자격 및 사용 제한을 확인한다. 개별 계약 검토 전 보류. 별도 BFL API 계약 가능성 검토 |
| Whisper / MLX Whisper | upstream MIT 코드·가중치. [OpenAI Whisper](https://github.com/openai/whisper) | MLX 변환 모델 revision, 라이선스와 provenance |
| Kling/fal, Google, OpenAI, Anthropic, Seedance, ElevenLabs | 서비스별 계정·지역·서비스 약관 적용 | 공급자와 리셀러 약관, 고객 자료 전송/보존, 음성 복제·상업 요금제, 플랫폼 배포 권한 |

License Gate 기록은 `profileKey + revision + artifactDigest + useCase + tenant/legalEntity`로 바인딩한다. 원문 URL·스냅샷 hash·검토일·검토자·매출 판단·허용 기간/지역·금지 용도·권리 및 계약 ID·만료/취소를 저장한다. 코드, 원본 가중치, 양자화본, 모델 보조 파일, 입력 에셋, 산출물, 고객 SaaS/API 권한을 각각 확인한다. 업데이트·이용 주체·용도 변경 또는 계약 만료 시 fail closed한다. 평가 프로젝트 역시 해당 목적의 라이선스와 입력 권리를 먼저 확인한다.
