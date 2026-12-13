# DJI 오즈모 포켓4 광고 v2: 시나리오, 제작 계획과 로컬 제작 결과

내부 테스트 문서다. 영상·사진은 저장소에 넣지 않고 `~/AIStudio` 아래에만 둔다. 게시하지 않으며, AI 생성 고지는 그대로 유지한다.

## 진행 상태

| 항목 | 상태 |
|---|---|
| 길이 | **30초 확정**(소유자). 20초용 삭제 샷은 참고로 남겼다 |
| A. 시나리오 3안과 추천 | 안 1로 결정(소유자) |
| 이미지 | 처음 계획은 Flow였으나 **소유자 결정으로 로컬 전용**. FLUX.2 Klein 4B 편집 모드로 originals-v2 사진에서 키프레임을 만들었다(G절) |
| B. 영상화 | **완료(G절)**. LTX 2.5 Q8 704×1280, 클립 16개(첫 판 13 + 재생성 3) |
| E. 로컬 vs Veo 격차 시험 | 완료(E절). 회전·들어 올림 샷은 로컬에서 형태·로고가 무너짐 → G절 샷 목록에 반영 |
| F. Veo 공급자 조사 | 완료(F절). 소유자 결정으로 쓰지 않음(로컬 전용) |
| C. 음성 | **완료**. Supertonic 3 F4로 결정(C절) |
| D. 편집 문법 | **완료**(D절, G절) |
| G. 로컬 단독 30초 제작 | **완료**. `~/AIStudio/reports/osmo-pocket-4/v2/osmo-pocket-4-v2-concept1.mp4` |

이미지 파일은 `~/AIStudio/assets/products/osmo-pocket-4/flow/`에 샷 번호로 넣는다(`s01.png`, `s02.png` …). 같은 샷의 다른 버전은 `s01_b.png`처럼 붙인다. 9:16 세로, 가능하면 1080×1920 이상. LTX 입력은 704×1280으로 맞춘다(가운데 기준 크롭·축소, EXIF 제거).

## 피드백에서 정한 원칙

첫 광고(`~/AIStudio/renders/a8a22946…mp4`)의 프레임을 보면 배경 사진 세 장 위에 같은 cutout이 7초씩 정지해 있고, 짧은 claim 문장 뒤에 무음이 5–6초씩 이어진다. 그래서 v2는 다음을 지킨다.

1. **상품이 장면 안에 있다.** 손에 쥐고, 책상에 서 있고, 걸으며 들고 있는 장면을 Flow가 실제 사진을 참조해 그린다. 텍스트만으로 상품을 그리게 하지 않는다. 모든 이미지 샷에 상품 사진을 참조로 붙인다.
2. **컷은 1.5–2.5초.** 30초에 13–14컷. 첫 1.5초 안에 질문이나 이상한 장면으로 시작한다.
3. **이야기가 있다.** 상품을 소개하는 대신 상황을 보여 주고 웃긴 한 줄로 끝낸다.
4. **말은 빠르고 구어체.** 내레이션이 거의 쉬지 않고 이어지고(1.15–1.3배), 자막은 단어 단위로 튄다.
5. **claim은 근거가 있는 것만.** 승인 claim은 사진으로 확인되는 세 가지다: 한 손에 쥐는 크기, 짐벌에 달린 카메라, 본체 앞면의 화면. 그 밖의 기능·성능 표현은 각 안에 **[근거 필요]**로 표시했고, 근거가 등록되기 전에는 대사·자막에서 빼거나 바꾼다.

## 공통: Flow 프롬프트 규칙

- 참조 사진(2026-12-13 소유자 교체본): `~/AIStudio/assets/products/osmo-pocket-4/originals-v2/`. 이전 `originals/`는 v1 기록용으로만 남긴다.
  - `photo-1.jpg` **뒷면**: 사선 무늬 그립, 아래쪽 **dji** 로고, 주황 스트랩 구슬
  - `photo-2.jpg` 비스듬한 앞면: 화면, 조이스틱, 빨간 녹화 버튼
  - `photo-3.jpg` 옆면: 세로 **POCKET 4**(4는 주황), 앞 아래 패널의 **OSMO**
  - `photo-4.jpg` 정면: 화면, 조이스틱, 빨간 버튼, OSMO 패널
- dji 로고는 뒷면(그립 쪽)에, 화면·버튼·OSMO는 앞면에 있다. 첫 판(v1 문서)은 dji 면을 "앞면"으로 적었는데, 이번 사진으로 뒷면임을 확인해 프롬프트를 고쳤다.
- OSMO 글자는 새 사진(photo-3·photo-4)에서 보인다. Flow 이미지에 나와도 되지만, 참조 사진 위치(앞 아래 패널) 그대로여야 한다. 상품 이름 전체(DJI Osmo Pocket 4)는 자막으로 쓴다.
- **짐벌 머리 색**: 사진에서 푸른빛이 도는 것은 촬영 때 모니터 조명이 비친 결과로 보인다(v1 기록). 프롬프트는 "matte black / dark graphite"로 썼다. 실제 색이 다르면 소유자가 이 부분만 고친다.
- 손·사람은 얼굴이 작게 나오거나 화면 밖에 있게 했다. LTX 3초 클립에서 얼굴과 걷는 사람은 형태가 자주 흔들렸다(v1 10·14회차). 물, 거울, 젖은 바닥, 촘촘한 숲·군중도 피했다(SCENE_QUALITY.md).
- 모든 프롬프트 끝에 아래 문장이 이미 들어 있다(복사해서 그대로 붙여 넣으면 된다):
  > Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.

## 공통: LTX Q8 클립 계획과 예상 시간

- 프로필: LTX 2.5 Q8(`dgrauet/ltx-2.5-mlx-q8`), 704×1280, 24fps, i2v(Flow 이미지를 0번 프레임에 고정).
- 클립 길이는 LTX 격자(8k+1 프레임)에 맞춘다: **2.04초(49프레임)**, **2.71초(65프레임)**, 3.04초(73프레임). 편집에서 샷 길이로 자른다.
- 예상 시간 기준: 실측 Q8 704×1280 5초(121프레임) 추론 603 s, 로딩 7.6 s, MLX 피크 29.6 GiB, 스왑 증가 0(`services/local-inference/smoke/MEASURED_M1_MAX.md`). 프레임당 약 4.98 s로 선형 환산했다(448×832에서 3초 147.8 s → 5초 247 s로 거의 선형이었다). 짧은 클립은 어텐션 비용이 줄어 실제로는 조금 빠를 수 있다.
  - 49프레임 ≈ **250 s(약 4.2분)**, 65프레임 ≈ **330 s(약 5.5분)**, 73프레임 ≈ 370 s(약 6.2분). 로딩 포함.
- 모델은 하나씩 순차 실행한다. 메모리 압력·스왑을 클립마다 기록한다.
- 현재 `profiles.d/mlx-video.json`에는 Q4 프로필만 켜져 있다. 웹 흐름(2단계)으로 Q8을 쓰려면 `ltx25.mlx.q8` 704×1280 프로필을 추가해야 한다(smoke는 PASS 기록이 있다).

---

## 안 1 (추천): "내 카메라가 나보다 부지런함" — POV 상황극

**한 줄**: 주말에 누워만 있는 나를, 책상 위 포켓4가 자꾸 "쳐다본다". 결국 들고 나가고, 하루가 영화가 된다. 마지막에 또 쳐다본다.

- 톤: 무심한 혼잣말(내레이션 1인, 20대 후반 여성 또는 남성), 살짝 억울한 말투. 1.2배 속도.
- BGM: 0–7.5초 느린 lo-fi(심심한 주말) → 7.5초 "집어 듦" 순간 드럼 들어오며 경쾌한 시티팝/하우스 112–120 BPM → 22.5초 다시 lo-fi로 빠짐 → 25초 로고 스팅.
- 상품의 "고개 돌리기"는 짐벌 머리가 천천히 도는 작은 움직임이라 i2v가 상품 형태를 크게 바꾸지 않는 동작이다. 사람 얼굴은 거의 나오지 않는다.

| 샷 | 시간 | 화면 | 내레이션(한국어 구어) | 화면 문구(단어 단위 자막) | 소리 | 상품 노출 |
|---|---|---|---|---|---|---|
| s01 | 0.0–1.5 | 책상 위 포켓4 클로즈업. 짐벌 머리가 카메라 쪽으로 천천히 돈다 | "잠깐, 얘 방금 나 쳐다봤어?" | **얘 방금 나 쳐다봄** | 서보 "위잉" + 정적 | 뒷면(dji), 정지 → 머리 회전 |
| s02 | 1.5–3.5 | 침대에 누운 내 발과 이불(흐림), 앞쪽 책상에 포켓4 선명 | "토요일 두 시, 나는 누워 있고" | 토요일 2시 / 계획: 없음 | lo-fi | 전경, 옆면 |
| s03 | 3.5–5.5 | 포켓4 머리가 창문 쪽을 보고 있음, 햇살 | "얘는 자꾸 창밖을 봐" | …창밖 보는 중 | 새소리 약하게 | 머리 회전 |
| s04 | 5.5–7.5 | 1인칭, 내 손이 책상 위 포켓4를 집어 듦 | "알았어, 알았어, 나간다고" | 알았어 알았어 | 집는 소리 "탁" | 손에 쥠 |
| s05 | 7.5–9.5 | 현관 밖 골목, 한 손에 쥔 포켓4(옆면 POCKET 4) | "오, 한 손에 쏙 들어오네?" | **한 손에 쏙** | 드럼 진입 | 손에 쥠(claim) |
| s06 | 9.5–11.5 | 카페 창가, 손에 든 포켓4가 라테를 향함 | "카페 가고" | 카페 ✔ | 컵 소리 | 사용 중 |
| s07 | 11.5–13.5 | 공원 산책길 1인칭, 앞으로 내민 포켓4, 짐벌 머리 앞을 향함 | "산책하고" | 산책 ✔ | 발소리 | 사용 중 |
| s08 | 13.5–15.5 | 포켓4를 뒤집어 화면이 내 쪽, 화면에 내 얼굴 일부 | "근데 앞에 화면이 있으니까 자꾸 나를 찍게 돼" | 주인공 교체? | 효과음 "띠용" | 앞면 화면(claim) |
| s09 | 15.5–18.0 | 노을 공원, 팔 뻗어 든 포켓4(선명) 뒤로 웃는 나(흐림, 얼굴 일부) | "어? 나 좀 괜찮은데?" | 어? 나 좀 괜찮은데? | 음악 고조 | 손에 쥠 |
| s10 | 18.0–20.0 | 밤, 집 책상, 포켓4가 서 있고 스탠드 불빛 | "집에 와서 보니까" | 집에 와서 보니까 | 음악 낮아짐 | 정지, 측면 조명 |
| s11 | 20.0–22.5 | 포켓4 화면 클로즈업, 화면에 노을 장면(밝게) | "오늘 하루가 영화 한 편이네" | **오늘 = 영화 한 편** | 필름 "찰칵" | 앞면 화면 |
| s12 | 22.5–25.0 | 다시 침대의 나(흐림), 책상 위 포켓4가 또 나를 봄 | "…설마 내일도 나가자고?" | 내일도…? | 서보 "위잉" + "띠링" | 머리 회전 |
| s13 | 25.0–27.5 | 패키지 없는 히어로샷, 짙은 배경, 림라이트, 정면(화면·OSMO) | "한 손에 쥐는 짐벌 카메라, 오즈모 포켓4" | DJI Osmo Pocket 4 / 한 손에 쥐는 짐벌 카메라 | 로고 스팅 | 앞면(claim 2개) |
| s14 | 27.5–30.0 | s13 마지막 프레임에서 천천히 줌 인 + CTA 버튼 | "자세한 건 프로필에서!" | 자세한 정보는 프로필에서 확인하세요 | 엔딩 | 앞면, 정지 |

내레이션은 약 120음절이다. 30초 동안 초당 약 4.5음절로, 사이에 짧은 쉼을 둬도 1.2배 체감이 난다.

**claim 점검**: "한 손에 쏙/한 손에 쥐는"(승인), "짐벌 카메라"(승인), "앞에 화면"(승인). "주머니에 들어간다"는 **[근거 필요: 크기 사양]**이라 쓰지 않았다. 짐벌 머리가 "쳐다본다"는 연출이며 자동 추적 기능을 말하지 않는다. 자동 추적·흔들림 보정을 말하는 대사는 **[근거 필요]**라 넣지 않았다. s11 화면 속 영상은 연출(재생 화면 예시)로, 화질 표현을 붙이지 않는다.

**20초 버전**: s03, s07, s08, s10, s12를 뺀다(10.5초). s09를 2.0초로 줄이고 s13을 3.0초로 늘려 20초에 맞춘다. 끝 대사 "내일도…?"는 s11 뒤 s13 앞에 화면 문구만 0.5초 넣는다.

### 안 1 샷별 Flow 이미지 프롬프트와 LTX 모션

| 샷 | 이미지 | 참조 사진 | 한 줄 설명 | LTX 클립 | 예상 Q8 시간 |
|---|---|---|---|---|---|
| s01 | s01.png | photo-1 | 책상 위 포켓4 뒷면(dji) 클로즈업, 머리가 살짝 옆을 봄 | 49f(2.04 s) | 250 s |
| s02 | s02.png | photo-3 | 앞쪽 책상의 포켓4, 뒤로 흐린 침대와 이불 속 발 | 49f | 250 s |
| s03 | s03.png | photo-2 | 포켓4 머리가 창 쪽, 아침 햇살 | 49f | 250 s |
| s04 | s04.png | photo-1 | 1인칭 손이 책상 위 포켓4를 잡는 순간 | 49f | 250 s |
| s05 | s05.png | photo-3 | 골목, 한 손에 쥔 포켓4 옆면 | 49f | 250 s |
| s06 | s06.png | photo-2 | 카페 창가, 손에 든 포켓4 뒤로 라테 | 49f | 250 s |
| s07 | s07.png | photo-1 | 공원길 1인칭, 앞으로 내민 포켓4 | 49f | 250 s |
| s08 | s08.png | photo-4 | 손에 든 포켓4 화면 정면, 화면에 웃는 얼굴 일부 | 49f | 250 s |
| s09 | s09.png | photo-3 | 노을 공원, 팔 뻗은 포켓4와 흐린 인물 | 65f(2.71 s) | 330 s |
| s10 | s10.png | photo-2 | 밤 책상, 스탠드 불빛의 포켓4 | 49f | 250 s |
| s11 | s11.png | photo-4 | 화면 클로즈업, 화면에 노을 영상 | 65f | 330 s |
| s12 | s12.png | photo-1 | 저녁, 책상 위 포켓4가 침대 쪽을 봄 | 65f | 330 s |
| s13 | s13.png | photo-4 (+photo-1) | 짙은 배경 히어로샷, 림라이트, 정면(화면·OSMO) | 65f | 330 s |
| s14 | (s13 재사용) | — | s13 마지막 프레임 2.5D 줌 + CTA | 생성 없음 | 0 |

**합계(30초)**: 생성 클립 13개, 생성 분량 9×2.04 + 4×2.71 = **29.2초**(사용 27.5초 + s14 정지 2.5초). 예상 Q8 시간 9×250 + 4×330 = **약 3,570 s(약 60분)**, 클립당 MLX 피크 약 30 GiB. 재생성 여유를 1.3배로 잡으면 약 78분이다.
**합계(20초)**: 클립 8개(s01, s02, s04, s05, s06, s09, s11, s13), 생성 분량 약 18.4초, 예상 약 2,170 s(약 36분).

프롬프트(영문은 그대로 Flow에 붙여 넣기):

**s01** — 책상 위 포켓4 뒷면(dji 그립) 클로즈업, 짐벌 머리가 살짝 옆을 향함.
```
Close-up product shot at desk height: a DJI Osmo Pocket 4 gimbal camera standing upright on a clean light-grey desk, its gimbal camera head turned slightly to the left as if glancing sideways, back side facing the viewer, showing the diagonal-textured grip with the "dji" logo at the bottom. Softly blurred bedroom wall and a window in the background, soft late-morning daylight from the right, 50mm lens feel, shallow depth of field, calm and slightly humorous mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The gimbal camera head slowly rotates to face the viewer, then stops and holds still. The body and the desk stay perfectly still. Static camera, no zoom. Soft daylight, quiet room.`

**s02** — 앞쪽 책상 위 포켓4(선명), 뒤로 이불 덮고 누운 사람의 발(흐림).
```
Lazy weekend scene in a cozy bedroom: in the sharp foreground a DJI Osmo Pocket 4 gimbal camera stands on the edge of a bedside desk, side view showing the "POCKET 4" text; in the soft-focus background a person lies on an unmade bed under a beige blanket, only their feet and a phone glow visible, face not visible. Warm afternoon light through sheer curtains, eye-level, 35mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow push-in toward the camera on the desk. The person in the background shifts their feet slightly under the blanket. The device stays still. Warm afternoon light, gentle curtain movement.`

**s03** — 포켓4 짐벌 머리가 창 쪽을 향함, 햇살.
```
A DJI Osmo Pocket 4 gimbal camera standing on a wooden windowsill desk, three-quarter view, its gimbal camera head turned toward a bright window as if looking outside longingly. Morning sunlight streaming in, dust particles in the light, blurred green trees outside, low angle at desk level, 50mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The gimbal camera head tilts up slightly toward the window and holds. Dust particles drift in the sunbeam. The body stays still. Static camera.`

**s04** — 1인칭, 손이 책상 위 포켓4를 잡는 순간.
```
First-person POV: a person's right hand reaching down and gripping a DJI Osmo Pocket 4 gimbal camera standing on a light-grey desk, fingers wrapped around the lower grip, the "dji" logo on the front still visible between the fingers. Natural indoor daylight, top-down 45-degree angle, 28mm lens feel, slight motion energy. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The hand lifts the gimbal camera straight up off the desk in one smooth motion. The device keeps its shape. Camera follows slightly upward. Indoor daylight.`

**s05** — 골목, 한 손에 쥔 포켓4 옆면(POCKET 4).
```
Outside a residential alley in Seoul on a sunny afternoon, a hand holding a DJI Osmo Pocket 4 gimbal camera up at chest height, side view clearly showing the "POCKET 4" text and the screen, the whole device fitting comfortably in one hand. Blurred alley with plants and warm sunlight in the background, eye-level, 35mm lens feel, shallow depth of field, cheerful mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The hand raises the device slightly and turns it a few degrees toward the viewer. Background stays soft. Gentle handheld drift. Sunny afternoon.`

**s06** — 카페 창가, 손에 든 포켓4가 라테를 향함.
```
Cozy cafe by the window: a hand holding a DJI Osmo Pocket 4 gimbal camera over a wooden table, the gimbal head pointing at a latte with heart latte art and a croissant, the device's screen visible from a three-quarter angle. Warm golden window light, blurred cafe interior with plants, over-the-shoulder angle, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Slow sideways move to the right around the latte while the hand keeps the device pointed at the cup. Steam rises gently from the latte. Warm window light.`

**s07** — 공원길 1인칭, 앞으로 내민 포켓4.
```
First-person POV walking on a wide park path in early evening: a hand holds a DJI Osmo Pocket 4 gimbal camera forward at waist height, back side with the diagonal-textured grip and the "dji" logo facing the viewer, gimbal head pointing ahead down the path. Wide empty path, soft golden light, a few large trees far away, no people nearby, 24mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Slow steady forward movement along the path, the hand and device stay in the same place in frame. Background moves smoothly toward the viewer. Golden evening light.`

**s08** — 손에 든 포켓4 화면 정면, 화면에 웃는 얼굴 일부.
```
Close-up of a hand holding a DJI Osmo Pocket 4 gimbal camera with its front screen facing the viewer; the screen shows a small live preview of a smiling young person outdoors. Blurred green park background, soft daylight, eye-level, 50mm lens feel, shallow depth of field, playful mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Small slow push-in toward the screen. The hand stays steady. The tiny person on the screen laughs. Soft daylight.`

**s09** — 노을 공원, 팔 뻗어 든 포켓4(선명), 뒤로 웃는 사람(흐림).
```
Golden-hour park: in the sharp foreground a hand at arm's length holds a DJI Osmo Pocket 4 gimbal camera, side view showing the "POCKET 4" text; behind it a young person laughing, face softly out of focus and partly turned away, hair lit by the low sun, warm lens flare. Low angle, 35mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow orbit to the left around the device while the person in the background laughs and tilts their head. The device stays sharp and keeps its shape. Warm sunset light.`

**s10** — 밤 책상, 스탠드 불빛의 포켓4.
```
Night at home: a DJI Osmo Pocket 4 gimbal camera standing on a desk next to a warm desk lamp, three-quarter view showing the screen, warm lamp light from the left and cool blue window light from behind, cozy dim room, desk-level angle, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow push-in toward the device. The lamp light flickers softly. Everything else stays still.`

**s11** — 화면 클로즈업, 화면에 노을 장면.
```
Macro close-up of the front screen of a DJI Osmo Pocket 4 gimbal camera held in a hand at night, the screen brightly showing a golden sunset park scene, the red record button and joystick visible below the screen. Dim warm room in the background, shallow depth of field, 85mm macro lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Slow push-in toward the screen. The sunset scene on the screen gently moves. The hand stays steady. Dim warm room.`

**s12** — 저녁, 책상 위 포켓4가 침대 쪽을 봄, 뒤로 누운 사람(흐림).
```
Evening bedroom: a DJI Osmo Pocket 4 gimbal camera standing on a desk in the foreground, back view showing the textured grip and the "dji" logo, its gimbal head turned toward a blurred bed in the background where a person lies under a blanket, face not visible. Warm dim lamp light, desk-level angle, 35mm lens feel, shallow depth of field, comedic suspense mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The gimbal camera head slowly turns to face the bed and holds still. The person under the blanket pulls the blanket up. Static camera. Dim warm light.`

**s13** — 히어로샷: 짙은 배경, 림라이트, 정면(화면·버튼·OSMO). 참조 photo-4(정면), 가능하면 photo-1(뒷면)도 함께 붙인다.
```
Premium hero product shot: a DJI Osmo Pocket 4 gimbal camera standing upright on a dark matte surface, front view showing the screen, joystick, red record button and the "OSMO" lettering on the lower panel, gimbal head facing forward, dramatic soft rim light from both sides, subtle reflection-free floor, deep charcoal gradient background, centered composition with empty space above and below for text, 85mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow camera orbit to the right around the device, about ten degrees, then hold. The rim light glides across the body. The device keeps its exact shape.`
(로고가 흔들리면 이 샷은 생성 대신 Flow 이미지 원본에 2.5D 줌과 빛 스윕만 넣는다.)

---

## 안 2: "이게 카메라라고?" — 주머니 퀴즈와 반전

**한 줄**: 친구가 "주머니에서 뭐 나올 것 같아?"로 퀴즈를 낸다. 립밤? 보조배터리? 나온 건 카메라. 친구가 탐내자 "안 빌려줌"으로 끝.

- 톤: 친구 둘의 대화(내레이션 1인 + 친구 한 줄), 빠른 퀴즈 템포. BGM: 퀴즈쇼 같은 통통 튀는 비트 120–128 BPM, 정답 순간 "딩동댕".
- 장점: 첫 1.5초 훅이 강하고 댓글 유도("나는 립밤인 줄")가 쉽다. 단점: 친구 반응 얼굴과 손 주고받기가 많아 LTX에서 얼굴·손 형태 결함 위험이 크다. 기능 설명 대사가 늘어 [근거 필요] 표현이 많아지기 쉽다.

| 샷 | 시간 | 화면 | 대사 | 화면 문구 | 소리 | 상품 노출 |
|---|---|---|---|---|---|---|
| s01 | 0.0–1.5 | 청바지 앞주머니에서 검은 물건 윗부분만 살짝 나옴 | "주머니에서 뭐 나올 것 같아?" | **뭐 나올까?** | 지퍼/휙 | 머리 일부만 |
| s02 | 1.5–3.0 | 같은 장면 흐림 + 보기 3개가 0.5초씩 튐 | "립밤? 보조배터리? 리모컨?" | 립밤? / 보조배터리? / 리모컨? | 퀴즈 효과음 ×3 | 가림 |
| s03 | 3.0–5.0 | 손이 얼굴 높이로 포켓4를 들어 보임(옆면 POCKET 4) | "땡. 카메라야." | **정답: 카메라** | 딩동댕 | 손에 쥠 |
| s04 | 5.0–7.0 | 친구가 눈 크게 뜨고 놀람(얼굴 절반) | (친구) "이게 카메라라고?" | ??? | 레코드 스크래치 | 없음 |
| s05 | 7.0–9.0 | 카페 테이블 위 포켓4, 옆에 커피잔과 자동차 키, 위에서 | "한 손에 다 들어와" | **한 손에 쥐는 크기** | 팝 | 크기 비교(claim) |
| s06 | 9.0–11.0 | 짐벌 머리 매크로, 천천히 회전 | "위에 달린 게 짐벌이고" | 머리에 짐벌 | 서보 | 짐벌(claim) |
| s07 | 11.0–13.0 | 앞면 화면 클로즈업, 엄지가 빨간 버튼 옆 | "앞에 화면도 있어" | 앞면 화면 | 클릭 | 화면(claim) |
| s08 | 13.0–15.0 | 친구가 포켓4를 받아 나를 찍음(어깨 너머) | (친구) "어디 봐봐" | 어디 봐봐 | 휙 | 손에 쥠 |
| s09 | 15.0–17.5 | 거리, 친구가 가슴 높이로 들고 걸음 | "그냥 들고 나가면 돼" | 들고 나가면 끝 | 비트 | 사용 중 |
| s10 | 17.5–20.0 | 카페 테이블에 세운 포켓4, 친구 손가락이 빨간 버튼 근처 | "버튼 하나 누르고" [근거 필요: 버튼 기능] → 근거 전에는 "이렇게 세워 두고" | 세워 두고 찰칵 | 찰칵 | 세워 둠 |
| s11 | 20.0–22.5 | 노을 앞 친구가 포켓4 들고 웃음(얼굴 작게) | (친구) "야, 나도 사고 싶다" | 결론: 친구가 탐냄 | 음악 고조 | 손에 쥠 |
| s12 | 22.5–25.0 | 내가 포켓4를 다시 뺏어 주머니 쪽으로, 윙크 | "안 빌려줘." | **안 빌려줌** | "뿅" | 손에 쥠 |
| s13 | 25.0–27.5 | 히어로샷(안 1 s13과 같음) | "한 손에 쥐는 짐벌 카메라, 오즈모 포켓4" | DJI Osmo Pocket 4 | 스팅 | 앞면 |
| s14 | 27.5–30.0 | s13 줌 + CTA | "자세한 건 프로필에서!" | CTA | 엔딩 | 앞면 |

[근거 필요]: "주머니에 들어간다"(s01–s02의 주머니 연출은 크기 사양 근거가 등록되면 유지, 아니면 가방 앞주머니로 바꾸고 "들어간다"는 말을 하지 않는다), 화면으로 미리 보며 찍는 기능, 녹화 버튼 기능.
**20초 버전**: s02, s08, s09, s10, s12 삭제(약 10초). s11 대사를 "안 빌려줘"로 합친다.

**Flow 프롬프트**(끝 문장은 공통 규칙 문장 그대로):

- **s01** 청바지 주머니에서 머리만 나온 포켓4. `Close-up of the front pocket of light-blue jeans on a person standing outdoors, the top of a DJI Osmo Pocket 4 gimbal camera head peeking out of the pocket, a hand about to pull it out. Bright daylight, waist-level angle, 50mm lens feel, playful mystery. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-2. LTX 49f: `The hand slowly pulls the object a little further up out of the pocket. Static camera. Bright daylight.`
- **s02** s01 이미지 재사용(흐림 + 텍스트). 생성 없음.
- **s03** 얼굴 높이로 들어 보이는 포켓4. `A hand holding a DJI Osmo Pocket 4 gimbal camera up at face height toward the viewer, side view showing the "POCKET 4" text and the screen, the person's smiling face blurred behind it. Sunny street, eye-level, 50mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. LTX 49f: `The hand raises the device slightly into the center of frame and holds. Background stays soft.`
- **s04** 놀란 친구 얼굴(상품 없음, 참조 불필요). `Close-up of a young Korean friend reacting with wide eyes and an open-mouth surprised expression on a sunny street, comedic, half of the face in frame, 50mm lens feel, vertical 9:16, photorealistic, no text.` LTX 49f: `The friend's eyebrows rise and they lean back slightly in surprise. Static camera.`
- **s05** 크기 비교 탑뷰. `Top-down flat-lay on a light wooden cafe table: a DJI Osmo Pocket 4 gimbal camera lying next to a ceramic coffee cup and a car key for size comparison, soft window light, clean composition. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 49f: `Very slow top-down rotation of the camera, about five degrees. Everything stays still.`
- **s06** 짐벌 머리 매크로. `Macro close-up of the gimbal head of a DJI Osmo Pocket 4 against a soft dark background, ribbed texture of the head and the gimbal arm visible, crisp rim light, 100mm macro lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. LTX 49f: `The gimbal head slowly rotates a few degrees to the side and back. Static camera.`
- **s07** 화면과 버튼. `Close-up of a thumb next to the red record button below the front screen of a DJI Osmo Pocket 4 held in a hand, the screen glowing softly, blurred cafe background. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-4. LTX 49f: `Slow push-in toward the screen. The thumb stays still.`
- **s08** 어깨 너머, 친구가 나를 찍음. `Over-the-shoulder shot of a friend holding a DJI Osmo Pocket 4 gimbal camera toward another person on a sunny street, the device's back and gimbal head visible, the filmed person small and blurred. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 49f: `Slow push forward over the shoulder. The device stays steady in the hand.`
- **s09** 거리에서 들고 걷기. `A person walking on a quiet tree-lined street holding a DJI Osmo Pocket 4 gimbal camera at chest height, shot from the front at waist level, face cropped out of frame, sunny afternoon, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The camera moves backward slowly in front of the walking person. The device stays in the same place in frame.`
- **s10** 테이블에 세운 포켓4. `A DJI Osmo Pocket 4 gimbal camera standing on a cafe table next to an iced latte, a finger approaching the front of the device, warm window light, desk-level angle. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-4. LTX 65f: `The finger taps the device gently and pulls back. Ice in the glass shifts slightly. Static camera.`
- **s11** 노을 앞 친구. `A young friend smiling at sunset by a river park railing, holding a DJI Osmo Pocket 4 gimbal camera close to the chest, face small in frame and partly in shadow, warm backlight, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. (물 반사를 피하려 강은 화면 밖에 둔다.) LTX 65f: `The friend laughs and hugs the device a little closer. Very slow push-in. Warm sunset light.`
- **s12** 다시 가져가는 손. `Close-up of one hand taking a DJI Osmo Pocket 4 gimbal camera back from another hand, outdoor golden light, playful, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The hand pulls the device toward itself out of frame. Static camera.` (주고받는 손은 결함 위험이 가장 큰 샷이다.)
- **s13·s14**: 안 1의 s13 프롬프트와 같다.

**합계(30초)**: 생성 클립 12개(s02·s14 생성 없음), 생성 분량 8×2.04 + 4×2.71 ≈ **27.2초**, 예상 Q8 8×250 + 4×330 ≈ **3,320 s(약 55분)**. 20초 버전은 클립 7개, 약 31분.

---

## 안 3: "브이로그 찍다 팔 빠질 뻔한 사람?" — 문제 → 해결

**한 줄**: 폰과 삼각대를 들고 브이로그를 찍다 지친 나. "이거 하나면 돼" 하고 손바닥에 포켓4. 한 손으로 들고 하루를 찍는 몽타주. 끝은 Before/After 화면 분할.

- 톤: 공감형 1인 내레이션, 첫 문장 질문형 훅. BGM: 0–3.5초 축 처진 효과음(뿌우) → 3.5초 레코드 스크래치 뒤 밝은 팝 120 BPM.
- 장점: 공감 훅과 쓰임새가 분명하다. 단점: 비교 구조 자체가 "덜 흔들린다·더 편하다"는 성능 비교로 읽히기 쉬워 [근거 필요] 위험이 가장 크다. 폰을 깎아내리는 비교는 광고 심사에서 문제가 될 수 있다.

| 샷 | 시간 | 화면 | 내레이션 | 화면 문구 | 소리 | 상품 노출 |
|---|---|---|---|---|---|---|
| s01 | 0.0–1.5 | 거리에서 팔 뻗어 폰을 든 사람, 지친 표정(얼굴 작게) | "브이로그 찍다 팔 빠질 뻔한 사람?" | **팔 상태: 위험** | 뿌우 | 없음 |
| s02 | 1.5–3.5 | 가방에서 쏟아진 삼각대·보조배터리·케이블 | "장비 챙기다 하루 다 감" | 장비가 짐 | 와르르 | 없음 |
| s03 | 3.5–5.5 | 펼친 손바닥 위의 포켓4 | "근데 이거 하나면 돼" | **이거 하나** | 스크래치 + 비트 | 손바닥(claim) |
| s04 | 5.5–7.5 | 짐벌 머리 클로즈업 | "짐벌 달린 카메라라서" | 짐벌 카메라 | 서보 | 짐벌(claim) |
| s05 | 7.5–9.5 | 한 손에 포켓4, 다른 손에 커피 | "한 손으로 들고" | 한 손 ✔ | 컵 | 손에 쥠(claim) |
| s06 | 9.5–11.5 | 화면이 내 쪽, 셀카 구도 | "앞 화면 보면서 찍고" [근거 필요: 미리보기] → 근거 전에는 "앞에 화면도 있고" | 앞면 화면 | 클릭 | 화면(claim) |
| s07 | 11.5–14.0 | 횡단보도·가게 앞 들고 걷는 몽타주(0.8초×3) | "걷고, 먹고, 웃고" | 걷고 / 먹고 / 웃고 | 비트 컷 | 사용 중 |
| s08 | 14.0–16.0 | 떡볶이를 향한 포켓4 | "먹방도 찍고" | 먹방 ✔ | 지글 | 사용 중 |
| s09 | 16.0–18.0 | 노을 셀카 구도 | "노을까지" | 노을 ✔ | 고조 | 손에 쥠 |
| s10 | 18.0–20.5 | 재킷 주머니 옆, 손에 쥔 포켓4 | "끝나면 쏙" [근거 필요: 주머니 크기] → "끝나면 가방에 쏙" | 끝 | 뽁 | 손에 쥠 |
| s11 | 20.5–23.0 | 화면 분할: 왼쪽 무거운 가방, 오른쪽 손에 포켓4 | "어제의 나 vs 오늘의 나" | Before / After | 효과음 | 손에 쥠 |
| s12 | 23.0–25.5 | 손을 흔들며 걸어가는 뒷모습, 손에 포켓4 | "장비 말고 하루를 챙기자" | 장비 말고 하루를 | 음악 | 손에 쥠 |
| s13 | 25.5–27.5 | 히어로샷 | "한 손에 쥐는 짐벌 카메라, 오즈모 포켓4" | DJI Osmo Pocket 4 | 스팅 | 앞면 |
| s14 | 27.5–30.0 | CTA | "자세한 건 프로필에서!" | CTA | 엔딩 | 앞면 |

[근거 필요]: 흔들림·안정감 비교, "가볍다", 미리보기 기능, 주머니 크기. s01–s02는 폰·장비를 나쁘게 말하지 않고 "내가 지쳤다"는 상황으로만 보여 준다.
**20초 버전**: s02, s06, s08, s10, s12 삭제(약 10.5초).

**Flow 프롬프트**(상품 샷은 끝에 공통 규칙 문장이 들어 있다):

- **s01** (상품 없음) `A tired young person on a quiet sunny street holding a smartphone at arm's length as if vlogging, arm visibly tired, exaggerated exhausted face small in frame, comedic, 35mm lens feel, vertical 9:16, photorealistic, no logos, no text.` LTX 49f: `The arm slowly sinks down from fatigue and the person sighs. Static camera.`
- **s02** (상품 없음) `A canvas tote bag tipped over on a bench with a mini tripod, a power bank and tangled cables spilling out, daylight, top-down 45-degree angle, comedic clutter, vertical 9:16, photorealistic, no logos, no text.` LTX 49f: `A cable slides out of the bag and drops onto the bench. Static camera.`
- **s03** 손바닥 위 포켓4. `An open palm held toward the viewer with a DJI Osmo Pocket 4 gimbal camera lying on it, back side with the textured grip and the "dji" logo up, the whole device fitting in the palm, bright clean daylight, soft blurred street, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 49f: `The palm lifts slightly toward the viewer and holds. Static camera.`
- **s04** 짐벌 머리 클로즈업: 안 2 s06과 같은 프롬프트. 참조 photo-3.
- **s05** 한 손 포켓4, 한 손 커피. `A person on a sunny sidewalk holding an iced coffee in the left hand and a DJI Osmo Pocket 4 gimbal camera in the right hand at chest height, side view showing "POCKET 4", face cropped out of frame, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. LTX 49f: `The person takes a small sip-like lift of the coffee cup while the device hand stays steady. Static camera.`
- **s06** 셀카 구도, 화면이 사람 쪽. 안 1 s08과 같은 프롬프트. 참조 photo-4.
- **s07** 횡단보도·가게 앞 3장(s07a·s07b·s07c). `A hand holding a DJI Osmo Pocket 4 gimbal camera forward at waist height, [a: at a wide empty crosswalk / b: in front of a small street food stall / c: under a shop awning], face out of frame, sunny afternoon, 24mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 대괄호 안에서 하나를 골라 세 번 만든다. 참조 photo-1. LTX 각 49f: `Slow steady forward movement. The device stays in the same place in frame.`
- **s08** 떡볶이를 향한 포켓4. `A hand pointing a DJI Osmo Pocket 4 gimbal camera at a steaming plate of tteokbokki on a street food counter, three-quarter view of the device, warm evening light, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-2. LTX 49f: `Steam rises from the food. Very slow push-in. The device stays steady.`
- **s09** 노을 셀카: 안 1 s09와 같은 프롬프트. 참조 photo-3.
- **s10** 재킷 옆에서 쥔 포켓4. `A hand holding a DJI Osmo Pocket 4 gimbal camera next to an open denim jacket at hip height, about to put it into a tote bag, golden light, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The hand lowers the device into the bag. Static camera.`
- **s11** 화면 분할은 s02 이미지와 s05 이미지를 편집에서 나란히 놓는다. 생성 없음.
- **s12** 뒷모습. `Back view of a person walking away down a sunny tree-lined street, casually swinging one arm, a DJI Osmo Pocket 4 gimbal camera in that hand clearly visible, light backpack-free outfit, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji", "POCKET 4" (orange 4) and "OSMO" markings exactly where and as they appear in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The person walks slowly away. Static camera.` (걷는 사람은 결함 위험이 크다. 실패하면 정지 이미지 2.5D로 바꾼다.)
- **s13·s14**: 안 1의 s13과 같다.

**합계(30초)**: 생성 클립 14개(s07 3장 포함, s11·s14 생성 없음), 생성 분량 약 30초, 예상 Q8 약 3,800 s(약 63분). 20초 버전 약 35분.

---

## 추천: 안 1

1. **이야기와 웃음이 상품에서 나온다.** "카메라가 나를 쳐다본다"는 설정이 첫 1.5초 훅이면서 마지막 펀치라인(또 쳐다봄)으로 돌아온다. 끝까지 보게 하는 구조이고, "내일도 나가자고?"가 댓글거리가 된다.
2. **상품이 거의 모든 샷에 움직이며 나온다.** 14컷 중 13컷에 상품이 있다. 책상에 서 있고, 손에 들리고, 쓰이는 장면이라 v1의 "붙인 사진" 느낌과 반대다.
3. **i2v에 맞는 움직임이다.** 핵심 동작이 짐벌 머리의 작은 회전과 느린 카메라 이동이다. 얼굴이 크게 나오는 샷이 없고, 손 주고받기·걷는 사람·물 반사가 없다. v1에서 실패한 유형(사람, 촘촘한 디테일, 반사)을 피한다.
4. **claim 위험이 가장 낮다.** 승인 claim 세 개로 대사가 완성된다. 안 2는 친구 반응·손 주고받기가 많고, 안 3은 비교 구조가 성능 주장으로 읽힐 위험이 있다.

위험: 짐벌 머리를 "회전"시키는 프롬프트에서 LTX가 머리 모양이나 로고를 바꿀 수 있다. 그 경우 해당 샷은 회전 대신 카메라 이동만 쓰고, 그래도 로고가 바뀌면 Flow 이미지 2.5D 모션으로 대체한다(D절).

---

## B. Flow 이미지 → LTX Q8 영상화 계획(이미지 도착 뒤)

1. `flow/sNN.png`를 받으면 해상도·비율을 확인하고 704×1280으로 가운데 크롭·축소, EXIF를 지운 PNG를 `~/AIStudio/cache/v2/kf/`에 만든다.
2. **Flow 이미지 자체를 먼저 검수한다**: dji·POCKET 4 글자를 원본과 비교하고(Apple Vision OCR + 크롭 육안 비교), 본체 윤곽 비율(높이/폭)과 짐벌 머리·버튼 배치를 원본 사진과 비교한다. Flow가 로고를 바꾼 이미지는 영상화 전에 소유자에게 돌려보낸다.
3. 샷마다 LTX Q8 704×1280 i2v를 순차 실행한다(GPU 잠금, 메모리 압력·스왑 기록).
4. **영상 충실도 측정**: 클립에서 0.25초 간격 프레임을 뽑아 (a) 로고 OCR 판독 여부, (b) 첫 프레임 대비 상품 영역의 형태(Vision 전경 마스크 IoU, 높이/폭 비), (c) 로고 영역 SSIM을 기록한다. 로고가 흐려지거나 글자가 바뀐 구간은 시간과 함께 기록한다.
5. 기준 미달 샷은 (i) 같은 이미지에서 움직임을 줄인 프롬프트로 한 번 다시 만들고, (ii) 그래도 실패하면 Flow 이미지 2.5D 모션으로 대체한다. 자동 재생성 규칙(실패 샷만, 한 묶음, 검수 모델 자유 텍스트 미사용)은 그대로 따른다.

참고로 중단 전 시험: FLUX.2 Klein으로 카페 테이블 배경(448×832, 14.7 s, MLX 피크 5.0 GB, RSS 4.3 GB, 압력 NORMAL, 스왑 증가 0)을 만들고 옆면 cutout을 조명·그림자와 함께 합성했다. 정지 상태에서도 상품이 떠 보이고 조명 방향이 어색해, 소유자의 Flow 이미지 방식이 더 낫다는 판단과 맞는다. 영상화는 하지 않았다.

## E. 로컬 LTX와 Flow/Veo 기준 영상의 격차 시험

소유자가 같은 사진 4장으로 Google Flow(Veo)에서 만든 기준 영상 `~/AIStudio/references/flow-veo-osmo-reference-15s.mp4`(1920×1080, 24fps, 15초, 오디오 포함)를 프레임 단위로 보고, 세 샷을 로컬에서 같은 첫 프레임으로 다시 만들었다. 기준 프레임은 내부 비교용으로만 썼고 저장소에 넣지 않았다.

### 기준 영상 구성

| 시간 | 샷 | 카메라·연출 | 상품 표현 |
|---|---|---|---|
| 0.0–1.3 s | 실제 책상(사진 그대로의 모니터·케이블) 위 포켓4, 천천히 밀고 들어감 | 사진 배경을 살린 채 조명만 극적으로 바꿈 | 실물 사진에 가까움 |
| 1.3–2.4 s | 따뜻한 스튜디오, 짐벌 머리가 옆면(dji)에서 정면 렌즈로 회전, 빛 고리·보케 | 디졸브로 장면 전환, 느린 푸시 인 | 머리 모양·사각 렌즈 유지, 머리 옆 dji 선명 |
| 2.4–4.5 s | 카메라가 아래로 틸트해 화면(“POCKET 4” 그래픽), 손가락이 빨간 버튼을 누름 | 연속 이동 | 화면 내용은 새로 그린 그래픽 |
| 4.5–5.3 s | 기기가 공중에서 기울며 돌아 뒷면(사선 그립, dji)과 옆면(POCKET 4)을 보여 줌 | 빛 줄기 | 형태 유지 |
| 5.3–7.0 s | 오른손이 들어와 기기를 잡고 들어 올리며 돌려 화면을 보여 줌 | 고정에 가까움 | 뒷면에서 앞면으로 돌려도 화면·버튼·dji가 일관됨 |
| 7.0–8.8 s | 노을 광장, 손에 든 포켓4 화면에 스케이터, 뒤로 스케이터가 다가와 지나감 | 손에 든 듯한 미세한 흔들림 | 화면 속 영상과 실제 스케이터 동작이 맞음 |
| 8.8–11.4 s | 밤 거리 댄서들 → 휘핑 전환 → 도심 차도 | 빠른 휘핑 팬, 모션 블러 | 손에 든 기기 |
| 11.4–13.0 s | 불꽃놀이 배경, 손에 든 포켓4 | 고정 | 보라색 반사광이 본체에 비침 |
| 13.0–15.0 s | 어두운 무대, 손이 기기를 받침대에 놓음 → “dji POCKET 4” 타이틀 | 고정, 림라이트 | 타이틀은 그래픽 |

관찰: 하드 컷은 3번(6.96, 8.79, 11.38 s)뿐이고 나머지는 디졸브·연속 이동·휘핑 전환이다. 손은 5번 나오는데 손가락 수·관절이 자연스럽다. 상품은 매 샷 다시 그려지지만 사각 렌즈, 짐벌 팔, 사선 그립, 주황 구슬, dji 위치가 일관된다. 오른쪽 아래에 ✦ 표시(Flow/Gemini 화면 워터마크로 보임)가 계속 있다. 일부 장면(불꽃놀이)에서 본체가 보랏빛을 띠는데 반사광 연출이다.

### 시험 조건

- 각 샷의 첫 프레임(A 33번, B 128번, C 167번 프레임)을 1280×720으로 줄이고 위아래 8 px를 잘라 1280×704 키프레임으로 썼다(EXIF 없음).
- LTX 2.5 Q8, 1280×704, 24fps, 시드 42, 기본 distilled 설정. 프롬프트는 기준 샷의 움직임을 영어로 적었다.
- 길이: 기준 샷 길이를 덮는 LTX 격자 길이로 만들고 비교에서는 같은 프레임 수로 잘랐다. A 25프레임(1.04 s, 기준 25프레임), B 41프레임(기준 39), C 49프레임(기준 44).
- 순차 실행, GPU 잠금, 시작 전 다른 GPU 작업 없음. 시작 스왑 4.10 GiB.

| 샷 | 길이 | 로딩 | 추론 | 전체(잠금 기준) | MLX 피크 | RSS 피크 | 스왑 증가 | 압력 |
|---|---|---|---|---|---|---|---|---|
| A 머리 회전 | 25f | 8.4 s | 132.7 s | 141.2 s | 25.9 GB | 14.6 GB | 0 | NORMAL |
| B 손이 집어 듦 | 41f | 8.2 s | 169.3 s | 177.6 s | 28.6 GB | 18.8 GB | 0 | NORMAL |
| C 손에 든 샷 + 스케이터 | 49f | 7.3 s | 169.6 s | 177.0 s | 33.9 GB | 19.3 GB | 0 | NORMAL |

결과물(저장소 밖):
- 나란히 비교 MP4: `~/AIStudio/reports/osmo-pocket-4/v2-gap/gap_side_by_side.mp4` (13.4 s, 1920×528, 왼쪽 기준·오른쪽 로컬, 샷마다 1배속 뒤 0.5배속, 무음)
- 접촉 시트: `~/AIStudio/reports/osmo-pocket-4/v2-gap/gap_contact_sheet.jpg` (샷별 기준·로컬 5프레임)
- 확대 비교: `~/AIStudio/reports/osmo-pocket-4/v2-gap/frames/C_crop_cmp.png`
- 로컬 클립·작업 기록: `~/AIStudio/cache/v2-gap/jobs/{A,B,C}/`

### 판정(솔직하게)

| 항목 | A 머리 회전 | B 손이 집어 듦 | C 손에 든 샷 |
|---|---|---|---|
| 상품 형태 | **실패.** 머리가 돌면서 사각 렌즈가 둥근 렌즈로 바뀌고, 머리 옆에 없는 버튼·홈이 생긴다. 끝에서는 다른 카메라처럼 보인다 | 유지. 기기가 거의 움직이지 않아 그립·짐벌·구슬이 그대로다 | 대체로 유지. 다만 조이스틱 옆에 원본에 없는 **초록 빛**이 생긴다 |
| 로고 | 머리 옆 dji는 끝까지 읽힌다(형태는 흐려짐) | 뒷면 dji 선명, 변화 없음 | 옆면 **POCKET 글자가 뭉개져** 읽을 수 없게 된다(기준 영상은 이 각도에서 글자가 화면 밖) |
| 움직임 | 회전은 일부만 일어나고, 대신 빛 고리가 머리를 감싸며 배경이 크게 움직인다. 기준처럼 정면 렌즈까지 돌지 않는다 | 손이 들어와 잡는 데까지는 자연스럽다. **들어 올리기·돌려서 화면 보여 주기는 일어나지 않는다** | 스케이터가 거의 제자리에서 미끄러지고, 기준처럼 다가와 지나가지 않는다. 카메라가 오른쪽으로 흘러 기기가 화면 끝에 걸린다 |
| 손 | 해당 없음 | 손 모양은 자연스럽다(손가락 수 정상). 손이 약간 크다 | 기준 프레임의 손을 그대로 유지 |
| 조명 | 따뜻한 톤이 점점 주황으로 과해진다 | 기준과 비슷 | 기준과 비슷, 초록 빛 오염 |
| 해상도 | 1280×704 출력. 9:16 광고는 704×1280을 1080×1920으로 키워야 하고, 기준(1080p 원본)보다 디테일이 확연히 적다 | 같음 | 같음 |

**결론**: 기준 영상 수준과 비교하면 로컬 LTX 2.5 Q8은 **"상품이 거의 움직이지 않는 샷"(손이 다가오기, 작은 카메라 이동, 배경 움직임)에서는 쓸 만하고, "상품 자체가 돌거나 들려서 다른 면을 보여 주는 샷"에서는 형태와 로고가 무너진다.** 기준 영상의 핵심 장면(머리 회전, 들어 올려 화면 보여 주기, 스케이터가 다가와 지나감)은 셋 다 로컬에서 재현되지 않았다. 한 번씩만 시도했고 시드·프롬프트를 바꾸면 조금 나아질 수 있지만, v1 기록(같은 프롬프트에서도 절반 정도만 QA 통과)과 이번 A 결과를 보면 회전 샷의 형태 유지가 시도 횟수로 해결될 문제로 보이지 않는다.

**안 1에 대한 영향**: 안 1의 핵심 동작이 "짐벌 머리가 고개를 돌린다"인데, 바로 A에서 실패한 유형이다. 로컬로 만든다면 (1) 머리 회전은 Flow에서 "고개 돌리기 전·후" 두 장을 받아 컷으로 잇거나(2장 → 컷 + 서보 효과음, 회전 자체는 생성하지 않음), (2) LTX는 카메라 이동·배경·손 접근만 맡기고, (3) 회전·들어 올림이 꼭 필요한 샷은 Veo로 만든다. 시간 측정으로는 704×1280 기준 49프레임이 약 180 s여서, 앞의 선형 추정(250 s)보다 빠르다. 안 1 전체 13개 클립은 약 45분으로 다시 추정한다(65프레임 약 240 s 가정).

## F. Google Veo를 영상 공급자로 쓰는 방안(조사만, 키·가입 없음)

조사일 2026-12-13. ai.google.dev 문서는 현재 aistudio.google.com/docs로, docs.cloud.google.com 일부는 cloud.google.com으로 이동(301)한다. 공식 페이지만 근거로 썼고, 페이지에 "최종 수정일"이 없는 경우가 많아 조회일을 적는다. 가격과 모델 상태는 자주 바뀌므로 실제 사용 전에 콘솔 견적으로 다시 확인한다.

### 어느 API인가

| 경로 | 상태(2026-12-13) | 근거 |
|---|---|---|
| Gemini API(AI Studio 키)의 Veo 3.1 Preview(`veo-3.1-generate-preview`, `-fast-`, `-lite-`) | **2026-10-22 종료**. 문서가 Gemini Omni Flash나 Agent Platform의 GA 모델로 옮기라고 안내한다 | [Gemini API Veo 문서](https://ai.google.dev/gemini-api/docs/veo) (현재 aistudio.google.com/docs/veo로 이동) |
| Google Cloud(Vertex AI, 현재 이름 Gemini Enterprise Agent Platform)의 `veo-3.1-generate-001`, `veo-3.1-fast-generate-001` | **GA**, 출시 2025-11-17, 은퇴 "2027-05-04 이후". `veo-3.1-lite-generate-001`은 Preview(2026-04-02) | [Veo 3.1 모델 페이지](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/veo/3-1-generate) |
| Gemini API의 Gemini Omni Flash(`gemini-omni-1.2-flash`) | 현재 Gemini API의 영상 모델. 3–15초, 360p–4K, 24fps, 오디오 포함 | [모델 페이지](https://aistudio.google.com/docs/models/gemini-omni-flash) |

자동 파이프라인의 1순위 후보는 **Vertex의 Veo 3.1 GA**다. 레지스트리에는 이미 `google.veo31.fast`(`veo-3.1-fast-generate-001`, 비활성, `productionEnabled: false`)가 있고 가격 출처도 같은 Model Garden 페이지다(`model-registry.example.json`, `model-pricing.csv`).

### 기능(Veo 3.1 GA, Vertex)

- 길이 4·6·8초. 참조 이미지 방식은 8초만. 24fps, `video/mp4`, 요청당 최대 4개.
- 화면비 **9:16과 16:9**. 출력 720p·1080p(Generate는 4K도).
- **image-to-video**(첫 프레임), **첫·마지막 프레임**, 영상 연장, 오디오 생성 지원. 입력 이미지 최대 20 MB.
- **참조 이미지(asset)**: Generate와 Fast 지원(최대 3장, Gemini API 문서 기준), Lite는 미지원. 소유자의 Flow 결과가 이 방식(상품 사진 참조)으로 만든 것과 같은 종류다.
- 프롬프트 언어: 영어.
- 지역: `us-central1`만. 소비 방식: 고정 쿼터와 Provisioned Throughput. 종량제(pay-as-you-go)·배치는 "지원 안 함"으로 표시돼 있어 계정에서 쿼터를 확인해야 한다.
- 쿼터 행은 "Regional online prediction requests per base model per minute: 50"으로 표시된다(페이지 표기 그대로, 단위 표기가 어색하므로 콘솔에서 확인).
- 사람 생성: image-to-video·참조 이미지는 `allow_adult`만(Gemini API 문서). 손·성인은 가능하나 아동은 안 된다.

### 가격(Model Garden 가격표, 조회 2026-12-13)

[cloud.google.com/model-garden/pricing](https://cloud.google.com/model-garden/pricing)의 Veo 표. 단위가 "/ 1 count"로 표시되며, 레지스트리도 이를 `provider_count`로 적어 두었다. Google 문서·포럼의 설명은 초당 가격이지만, 이 표 자체는 "per second"라고 쓰지 않으므로 **첫 유료 호출 전에 계정 견적으로 단위를 확정**한다(레지스트리의 `QUOTE_REQUIRED` 규칙과 같다).

| 모델 | 영상+오디오 720p/1080p | 영상+오디오 4K | 영상만 720p | 영상만 1080p |
|---|---|---|---|---|
| Veo 3.1 | $0.40 | $0.60 | $0.20 | $0.20 |
| Veo 3.1 Fast | $0.10 / $0.12 | $0.30 | $0.08 | $0.10 |
| Veo 3.1 Lite(Preview) | $0.05 / $0.08 | — | $0.03 | $0.05 |

초당 가격이라고 가정하면 30초 광고(샷 13개, 생성 분량 약 30초, 1080p, 오디오 없이 편집에서 음성·BGM을 따로 넣음)는 Veo 3.1 Fast 영상만 $0.10 × 30 = **약 $3**, 재생성 30 % 여유를 두면 약 $4다. 다만 Veo 3.1의 최소 길이가 4초라 2초 샷도 4초를 생성해 잘라 써야 해서, 실제로는 샷 13개 × 4초 = 52초 → Fast 1080p 영상만 약 **$5.2**(여유 포함 약 $7), Veo 3.1 표준 $0.20이면 약 $10.4(여유 포함 약 $14)다. 참고로 Gemini Omni Flash는 Gemini API 가격표에서 출력 영상 $12 / 100만 토큰, 720p 초당 5,792토큰, "약 $0.07/초"(1080p 업샘플 약 $0.104/초)로 적혀 있고 무료 등급은 없다([Gemini API 가격](https://ai.google.dev/gemini-api/docs/pricing)).

### 약관과 표시

- 생성물 소유: Gemini API 약관은 "Google won't claim ownership over that content"이며, 같은·비슷한 결과를 다른 사람에게도 생성할 수 있고 사용 책임은 사용자에게 있다고 쓴다. 서비스는 "professional or business purposes" 용도다. EEA·스위스·영국 사용자에게 제공할 때는 유료 서비스만 써야 한다. 유료 서비스의 프롬프트·응답은 제품 개선에 쓰지 않는다(정책 위반 탐지용 기록은 일정 기간 보관). [Gemini API 약관](https://ai.google.dev/gemini-api/terms), 시행 2026-03-23. Vertex는 Google Cloud 약관과 생성형 AI 서비스 약관을 따른다(계약 전 법무 확인).
- 워터마크: Gemini API Veo 문서에 "Videos created by Veo are watermarked using SynthID"라는 문장이 있는 것으로 보이나, 이번 조회에서는 페이지 뒷부분 요약으로만 확인해 원문 재확인이 필요하다. Vertex Veo 3.1 모델 페이지는 SynthID를 언급하지 않고 **Content Credentials(C2PA) 지원**을 표시한다. 우리 쪽 AI 생성 고지는 그와 별개로 계속 넣는다. 소유자 참조 영상 오른쪽 아래의 ✦ 표시는 Flow 화면 워터마크로 보이며, 광고용 결과에 이 표시가 남는지는 공급자 경로별로 확인해야 한다.
- 결과 보관: Gemini API는 생성 영상을 서버에 2일 보관한다. 파이프라인은 생성 직후 내려받아 sha256을 기록해야 한다.

### providers 패키지에 넣는 방식(초안)

1. **레지스트리**: 기존 `google.veo31.fast`에 `veo-3.1-generate-001`(표준)을 추가하고, 둘 다 `location: CLOUD`, `billing: PAID`, `enabled: false`로 둔다. 가격은 위 표를 `priceCheckedAt: 2026-12-13`, `QUOTE_REQUIRED`로 넣는다. 계정 견적·smoke 전까지 `verifiedAccountAccess: false`라 라우터가 고르지 않는다(`notRunnableReasons`).
2. **공급자 어댑터** `packages/providers/src/google-veo/`: Vertex `predictLongRunning` 제출 → 작업 폴링 → GCS 또는 응답 바이트 다운로드. 입력은 (a) 승인된 키프레임(Flow 이미지 또는 등록 사진)을 첫 프레임으로, (b) 필요하면 등록 상품 원본을 참조 이미지(asset)로. 9:16, 8초 이하, `generateAudio: false`(음성·BGM은 우리 렌더러에서). 결과를 즉시 내려받아 sha256·ffprobe를 기록하고 로컬 아티팩트로 옮긴다.
3. **가드(ADR-0006)**: 모든 제출은 `assertExternalCallAllowed`를 통과한다. 프로젝트가 `LOCAL_ONLY`면 막히고, 클라우드 전환은 `EXTERNAL_FALLBACK`, 유료 호출은 `PAID_API_CALL` 승인과 금액 한도가 필요하다. 견적(초 × 단가, 최소 4초 반올림)을 KRW로 올림 환산해 예약한다.
4. **승인 해시·증거**: 공급자에 보내는 입력 이미지(키프레임·상품 참조)는 승인된 원본의 sha256과 일치해야 한다. 요청 manifest(모델 ID, 프롬프트, 입력 해시, 길이, 화면비, 시드)를 해시해 감사 로그에 남긴다. 상품 픽셀은 공급자가 다시 그리므로 결과는 `PRODUCT_IDENTITY_CHANGED` QA(로고·형태)를 반드시 거치고, 잠금 합성 장면(패키지·CTA)은 여전히 생성 금지·원본 해시 확인을 유지한다. 검수 모델 자유 텍스트를 Veo 프롬프트로 되돌리지 않는 규칙도 같다.
5. **로컬 폴백**: 라우터 우선순위는 계정·승인 상태에 따라 (1) 승인된 Veo, (2) 로컬 LTX 2.5 Q8. Veo가 쿼터·정책·네트워크로 실패하면 같은 키프레임과 모션 프롬프트로 로컬 LTX를 쓴다(이때 상품 형태 변형 위험이 커지므로 2.5D 대체 규칙을 함께 적용). 자동 재생성 한 묶음 규칙은 공급자와 상관없이 프로젝트당 한 번이다.

### 추천

- **품질 기준이 소유자의 Flow/Veo 영상이라면, 상품이 돌거나 들리는 샷은 Veo로 만드는 것이 현실적이다.** 로컬 LTX는 E절에서 그 유형을 재현하지 못했다.
- 제안하는 2단계 방식: 소유자 Flow 이미지를 키프레임으로, **상품 동작 샷(머리 회전, 집어 들기, 손에 든 채 이동) 4–6개는 Veo 3.1(Vertex GA, Fast 1080p 영상만)**, 나머지 저동작 샷(책상 위 정지 상품 + 카메라 이동, 배경 움직임, 화면 클로즈업)은 **로컬 LTX 2.5 Q8**. 음성·BGM·자막은 로컬 렌더러. 예상 비용은 Veo 샷 6개 × 4초 × $0.10 ≈ $2.4(재시도 포함 약 $4, 단위가 초당임을 견적으로 확인하는 조건), 로컬은 약 30분.
- 실행 전 필요한 것(소유자 결정): Google Cloud 프로젝트와 `us-central1` Veo 쿼터, 결제 계정, 예산 한도(`PAID_API_CALL` 승인 금액), 프로젝트 실행 모드를 `HYBRID`로 바꾸는 승인. 이 작업에서는 키·가입을 만들지 않았다.
- Veo 경로를 쓰지 않기로 하면: 안 1을 로컬 전용으로 바꿔, 머리 회전은 Flow 이미지 두 장(전·후)을 컷과 효과음으로 잇고, 집어 드는 샷은 "손이 다가와 잡는" 데서 끊는다.

## C. 음성

결정: **Supertonic 3, 목소리 F4, speed 1.2**(CPU ONNX, 줄당 0.5–0.75 s). 원본 속도가 이미 빨라 atempo를 쓰지 않았다. 내레이터는 20대 후반 여성이다. s09·s12 키프레임에 이미 여성 주인공이 나와 있어서, 주인공을 여성으로 맞췄다.

| 후보 | 결과 | 판정 |
|---|---|---|
| Qwen3-TTS 0.6B·1.7B sohee(스타일 지시 포함) | 목표 속도(초당 6.2음절)까지 ×1.28–1.6 atempo가 필요 | 탈락(늘인 소리) |
| Qwen3-TTS 1.7B VoiceDesign, 남성 무심한 말투 | 두 줄 시험은 가장 자연스러웠다(×1.12/×1.22, CER 0/0.05, 억양 폭 가장 큼). 14줄을 만들자 줄마다 다른 사람이 됐다(중앙 F0 98–257 Hz, 음색 거리 평균 26) | 탈락(화자 불일치) |
| Supertonic 3 M1 | 14줄 CER 0(문장부호 보정 뒤), 음색 거리 평균 14 | 대안 |
| Supertonic 3 F1·F2·F3·F5 | 평균 CER 0.17–0.23(짧은 줄에서 단어 누락) | 탈락 |
| **Supertonic 3 F4** | 평균 CER 0.02 → 두 줄 보정 뒤 14줄 모두 0(s02는 "두 시"/"2시" 표기 차이만), 음색 거리 평균 15 | **채택** |

- 측정 방법: 내가 소리를 직접 들을 수 없어서 Whisper turbo(CPU) 왕복 CER, 중앙 F0, MFCC 평균 기반 음색 거리로 골랐다. **최종 판단은 소유자가 직접 들어 보고 해야 한다.**
- 대본 보정(자막도 같이 바꿈): s06 "카페 가고" → "카페도 가고", s07 "산책하고" → "산책도 하고"(짧은 줄의 끝 음절이 빠짐). TTS 입력만 바꾼 줄: s05 "오? 한 손에 쏙.", s13 "짐벌 카메라. 오즈모 포켓 포!"(숫자 4를 "사"로 읽지 않게).
- 라이선스: Qwen3-TTS Apache-2.0. Supertonic 3 모델 OpenRAIL-M(상업 사용 가능, 사용 제한 조항 준수), 코드 MIT.
- 샘플(소유자 청취용), `~/AIStudio/reports/osmo-pocket-4/v2/tts/` 아래:
  - `narration_supertonic_F4_CHOSEN/`: 최종 14줄
  - `narration_supertonic_M1_alt/`: 남성 대안
  - `narration_voicedesign_rejected/`: 화자가 흔들린 VoiceDesign 14줄
  - 그 밖에 두 줄 비교 샘플 `*_raw.wav`, `st3_*`, `fast/`

## D. 편집 문법

- 120 BPM(한 박 0.5 s)에 맞춰 0.5 s 격자에서 자른다. 컷은 1.25–2.5 s마다 있다.
- 음악은 저장소 밖 스크립트가 numpy로 합성한 자체 BGM이다(샘플·외부 음원 없음, 라이선스 문제 없음). 구간: 0–7.5 s lo-fi → 7.5–22.5 s 업비트(킥·클랩·하이햇·베이스) → 22.5–25 s lo-fi → 25 s 스팅, 27.5 s 히트. 내레이션이 나오는 동안 BGM을 최대 60%까지 줄인다(ducking).
- 효과음도 자체 합성이다: 서보, 탁, 휙, 팝, 셔터, 딩, 띠용, 클릭.
- 자막은 단어 단위 키네틱 자막이다(Noto Sans KR 900, OFL 1.1). 단어가 들어올 때 커졌다 줄어들고, 강조 단어는 노란색이다.
- 단어 타이밍: 음성 구간 안에서 음절 수 비율로 나눈다. 강제 정렬은 하지 않았다.
- 고지: 'AI로 생성·편집된 영상입니다.', '등장인물은 AI 가상 인물입니다.'를 상단에 계속 표시한다. 제휴 고지(AFFILIATE)는 v1과 같이 소유자 결정을 기다린다.
- 쓴 주장은 승인된 세 개뿐이다: 한 손에 쥐는 크기, 짐벌에 달린 카메라, 본체 앞면의 화면. 흔들림 보정·추적 같은 성능 주장은 넣지 않았다.

## G. 로컬 단독 30초 제작 결과(안 1)

결과물: `~/AIStudio/reports/osmo-pocket-4/v2/osmo-pocket-4-v2-concept1.mp4`

- 영상: H.264 High, 1080×1920, 30 fps, 900프레임, 30.0 s, 24 MB
- 오디오: AAC 48 kHz 스테레오, -14.9 LUFS, true peak -1.7 dBFS
- 메타데이터를 제거했고, 전체 디코드 검사를 통과했다.

같은 폴더에 있는 파일:
- `contact_sheet.jpg`: 샷 16개
- `qa/`: 클립별 5프레임 띠
- `timeline.json`: 편집 입력

웹 흐름 등록은 하지 않았다. render 패키지가 장면 단위 자막만 지원하고 Q8 프로필이 비활성이라, 저장소 밖 파이프라인 스크립트로 렌더했다.

### 파이프라인

1. **사진 준비**: originals-v2 네 장의 EXIF 방향을 바로잡고 720×1280(9:16) 가운데를 크롭했다. PIL로 다시 저장해 EXIF를 없앴다.
2. **키프레임**: FLUX.2 Klein 4B 4-bit 편집 모드(mflux `Flux2KleinEdit`, 참조 사진 1장, 704×1280, 4 steps)로 만들었다. 장당 53–56 s, MLX 피크 6.4–7.0 GB.
   - 모든 키프레임을 원본과 나란히 놓고 검사했다(형태, 뒷면 dji, 옆면 POCKET 4·주황 4, 앞면 OSMO 패널, 끈과 주황 구슬). 어긋난 것은 영상 생성 전에 버렸다.
   - 버린 것: 첫 판 15장 중 6장. 주황 구슬이 넓은 스트랩으로 바뀌었다.
   - 다시 버린 것: r2 3장(그립 무늬 소실, 스트랩 잔존), r3 1장(화면의 노을이 짐벌 머리에 칠해짐), r4 1장(머리에서 케이블이 자람).
   - 이야기 일관성 때문에 다시 만든 것: s08 화면 속 인물이 앳된 10대처럼 보였다. s12a·s12b 침대 인물이 남성이었다.
   - 프롬프트 수정은 고정 문구만 썼다. "짧고 가는 검은 끈 끝에 작은 주황 구슬 하나(스트랩·넓은 띠 금지)", "뒷면 사선 그립 무늬와 작은 dji 로고", 인물 묘사. 검수 모델의 자유 텍스트는 쓰지 않았다.
3. **영상**: LTX 2.5 Q8 i2v, 704×1280, 24 fps, 49프레임(2.04 s) 또는 65프레임(2.71 s). 시작 전 GPU가 비었는지 확인했고, 호스트 GPU 잠금으로 한 번에 하나씩 돌렸다.
4. **QA와 재생성**: 클립마다 5프레임 띠와 확대 프레임을 원본과 비교했다. 재생성은 실패한 샷만, 시드나 프롬프트를 바꿔 각 1회씩 했다. 최대 2회 안에서 끝났다.
   - 깨끗한 앞부분만 쓴 샷은 재생성하지 않았다.
   - 정상 샷, 음성, 자막은 다시 만들지 않았다.
5. **편집**: 저장소 밖 편집 스크립트로 했다.
   - 업스케일은 704×1280을 lanczos로 2160×3840까지 올리고, zoompan으로 줌·푸시인을 넣은 뒤 1080×1920으로 내린다. 그다음 CAS 샤프닝(0.45)과 그레이딩을 한다.
   - 24→30 fps는 프레임 복제로 맞췄다.
   - 오디오는 내레이션, 효과음, ducking한 BGM을 섞은 뒤 loudnorm(I=-14)과 리미터를 건다.

### 샷별 모델, 시간, QA

LTX 시간은 GPU 잠금 기준 wall이다. 모든 클립에서 MLX 피크는 33.9 GB(49f) 또는 27.3 GB(65f), RSS는 16.8–20.6 GB, 스왑 증가 0, 압력 NORMAL이었다.

| 샷 | 시간대 | 소스 | 모델·시간 | QA |
|---|---|---|---|---|
| s01a | 0–0.75 | kf01a(뒷면 dji) → 클립 | Klein + LTX 193 s | 0.5 s 뒤부터 짐벌 팔이 접힘 → 0–0.75 s만 사용. 머리가 살짝 움직여 "쳐다봤어?" 개그에 맞음 |
| s01b | 0.75–1.5 | kf01b 정지(정면) + 펀치 인 + 서보 | Klein | PASS |
| s02 | 1.5–3.5 | kf02_r2 → 클립 | Klein(r2) + LTX 206 s | PASS. POCKET 4 유지, 발이 살짝 움직임 |
| s03 | 3.5–5.5 | kf03 → 클립 | Klein + LTX 199 s | PASS. 빛줄기와 먼지. 창틀에 주황 구슬이 하나 더 있음(키프레임부터, 경미) |
| s04 | 5.5–7.5 | kf04_r3s41 → 클립 | Klein(r3) + LTX 201 s | 손이 들어와 쥐는 동작 좋음. 41프레임 뒤 들어 올리며 짐벌 그릴이 일그러짐 → 0–1.67 s를 1.2배 느리게 사용 |
| s05 | 7.5–9.5 | kf05_r2 → 클립 | Klein(r2) + LTX 196 s | PASS. 손에 쥔 포켓4, POCKET 4와 구슬 유지 |
| s06 | 9.5–11.5 | kf06 → 클립 | Klein + LTX 196 s | PASS. 라테 김이 짐벌 앞을 지나 잠깐 뿌옇게 보임 |
| s07 | 11.5–13.5 | kf07_r2 → 클립 | Klein(r2) + LTX 198 s | PASS. dji 글자가 4배 확대에서 약간 다름 |
| s08 | 13.5–15.5 | kf08_r2a → 클립 | Klein(r4) + LTX 199 s(실패) + 198 s | 첫 판: 화면 속 인물이 10대로 보여 탈락 → 성인 여성으로 1회 재생성, PASS |
| s09 | 15.5–18.0 | kf09_r3s42 → 클립 | Klein(r3) + LTX 264 s | 1.7 s 뒤 플레어가 화면을 날림 → 앞부분을 1.4배 느리게 사용 |
| s10 | 18.0–20.0 | kf10 → 클립 | Klein + LTX 215 s | PASS |
| s11 | 20.0–22.5 | kf11_r3s41 → 클립 | Klein(r3) + LTX 266 s | PASS. 어두운 장면, 짐벌이 작게 기울어짐 |
| s12a | 22.5–23.75 | kf12a_r2 → 클립 | Klein(r5) + LTX 217 s(실패) + 203 s | 첫 판: 침대 인물이 남성이라 탈락 → 1회 재생성, PASS |
| s12b | 23.75–25.0 | kf12b_r2 정지(정면) + 펀치 인 + 서보 + 띠용 | Klein(r6) | PASS(인물 교체) |
| s13 | 25.0–27.5 | kf13_g(밝게 보정) → 클립 | Klein + LTX 252 s(실패) + 250 s | 첫 판: 림라이트에 몸체가 은색으로 바뀌고 렌즈가 빛남 → "조명 고정" 프롬프트, 시드 43으로 1회 재생성, PASS |
| s14 | 27.5–30.0 | s13_r2 마지막 프레임 정지 + 줌 아웃 + 제품명 태그 + CTA | — | PASS |

### 총 시간

| 단계 | 시간 |
|---|---|
| 키프레임(Klein, 25장) | GPU 1,741 s(29.0분): 첫 판 828 + r2 324 + r3 322 + r4 154 + r5 57 + r6 56 |
| 영상(LTX Q8, 16클립) | GPU 3,452 s(57.5분) |
| 음성 | VoiceDesign 26 s(GPU) + Supertonic 줄당 0.5–0.75 s(CPU) + Whisper 검증(CPU) |
| 편집 렌더 | 58 s(CPU) |
| 합계 | 연산 약 88분. 검수·재작업 포함 실제 경과 약 2.5시간 |

메모리 이슈: r4 키프레임(참조 2장 편집) 중 메모리 압력이 한 번 CRITICAL이 됐고 스왑이 4.4→11.9 GB로 늘었다. 그 직후 여유 메모리는 84%였다. 이후 작업은 모두 NORMAL이고 스왑 증가도 0이었다. 참조 2장 편집은 피하는 게 좋다.

### 기준 영상(Flow/Veo)에 못 미치는 점(솔직하게)

- **큰 움직임이 없다.** 머리가 사람을 보고 돌아가는 동작, 들어 올리며 돌리는 리빌, 빠르게 움직이는 인물은 로컬 Q8에서 형태가 무너진다(E절). 그래서 정지 두 장 컷과 서보 소리, 펀치 인으로 대신했다. 기준 영상의 연속 카메라 무브와 제품 회전은 따라가지 못한다.
- **클립 수명이 짧다.** 여러 클립이 1.5–2 s 뒤부터 형태 드리프트, 플레어로 화면이 날아감, 색 변화를 보였다(s01a, s04, s09, s13 첫 판). 깨끗한 앞부분만 쓰거나 느리게 늘려 메웠기 때문에 일부 샷은 슬로모션 느낌이 난다.
- **해상도와 디테일**: 704×1280에서 올린 영상이라 작은 글자가 흐리다. dji 글리프, OSMO 패널 글자(OƐMO처럼 보임), POCKET 4의 작은 주황 4가 4배 확대하면 다르다. ESRGAN 같은 AI 업스케일러가 없어 lanczos와 CAS만 썼다.
- **프레임 레이트**: 24→30 fps를 프레임 복제로 맞춰 팬·푸시인에 미세한 저더가 있다.
- **인물 일관성**: s08 화면 속 여성과 s09·s12의 여성은 같은 사람으로 고정하지 않았다. 머리색과 옷만 비슷하다. 신원 고정 수단(LoRA, IP-Adapter)이 없다.
- **세부 오류**: s03 창틀의 구슬 중복, s04 끈 누락, s13 끈 없이 구슬만 있음.
- **음성**: 자동 지표로만 골랐다. 소유자가 직접 들어 봐야 한다.
- **자막 타이밍**: 단어 타이밍이 음절 비율 추정이라 실제 발음과 0.1 s 안팎 어긋날 수 있다.

### 2단계(제품화) 메모

- render 패키지에 필요한 것:
  - 단어 단위 키네틱 자막
  - 샷 내부 클립 구간 지정(`in`, `stretch`)
  - 두 장 컷과 서보 효과음
  - 비트 격자 컷
- profiles.d에 LTX 2.5 Q8 704×1280 프로필을 추가한다.
- 키프레임 QA 체크리스트를 장면 QA 실패 코드로 옮긴다: 스트랩·케이블 생성, 로고 위치, 색 변화, 인물 일관성(SCENE_QUALITY.md 기준).
- TTS 선택 단계에 Whisper 왕복 CER과 줄 간 음색 거리 검사를 넣는다. 화자가 흔들린 VoiceDesign 사례를 막기 위해서다.
