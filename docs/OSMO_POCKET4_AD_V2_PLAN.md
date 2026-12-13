# DJI 오즈모 포켓4 광고 v2: 시나리오와 제작 계획 (1단계)

내부 테스트 문서다. 영상·사진은 저장소에 넣지 않고 `~/AIStudio` 아래에만 둔다. 게시하지 않으며, AI 생성 고지는 그대로 유지한다.

## 진행 상태

| 항목 | 상태 |
|---|---|
| 길이 | **30초 확정**(소유자). 20초용 삭제 샷은 참고로 남겼다 |
| A. 시나리오 3안과 추천 | 이 문서. 소유자 선택 대기 |
| 이미지 | **소유자가 Google Flow(Nano Banana)에서 제작**. 실제 상품 사진을 참조로 붙인다. 샷별 프롬프트는 아래에 있다 |
| B. 영상화 | Flow 이미지가 도착하면 로컬 **LTX 2.5 Q8, 704×1280** i2v로 샷당 2–3초 클립을 만든다. cutout 애니메이션 시험은 소유자 결정으로 중단했다 |
| C. 음성 | 진행 중(아래 C절) |
| D. 편집 문법 | 아래 D절 |

이미지 파일은 `~/AIStudio/assets/products/osmo-pocket-4/flow/`에 샷 번호로 넣는다(`s01.png`, `s02.png` …). 같은 샷의 다른 버전은 `s01_b.png`처럼 붙인다. 9:16 세로, 가능하면 1080×1920 이상. LTX 입력은 704×1280으로 맞춘다(가운데 기준 크롭·축소, EXIF 제거).

## 피드백에서 정한 원칙

첫 광고(`~/AIStudio/renders/a8a22946…mp4`)의 프레임을 보면 배경 사진 세 장 위에 같은 cutout이 7초씩 정지해 있고, 짧은 claim 문장 뒤에 무음이 5–6초씩 이어진다. 그래서 v2는 다음을 지킨다.

1. **상품이 장면 안에 있다.** 손에 쥐고, 책상에 서 있고, 걸으며 들고 있는 장면을 Flow가 실제 사진을 참조해 그린다. 텍스트만으로 상품을 그리게 하지 않는다. 모든 이미지 샷에 상품 사진을 참조로 붙인다.
2. **컷은 1.5–2.5초.** 30초에 13–14컷. 첫 1.5초 안에 질문이나 이상한 장면으로 시작한다.
3. **이야기가 있다.** 상품을 소개하는 대신 상황을 보여 주고 웃긴 한 줄로 끝낸다.
4. **말은 빠르고 구어체.** 내레이션이 거의 쉬지 않고 이어지고(1.15–1.3배), 자막은 단어 단위로 튄다.
5. **claim은 근거가 있는 것만.** 승인 claim은 사진으로 확인되는 세 가지다: 한 손에 쥐는 크기, 짐벌에 달린 카메라, 본체 앞면의 화면. 그 밖의 기능·성능 표현은 각 안에 **[근거 필요]**로 표시했고, 근거가 등록되기 전에는 대사·자막에서 빼거나 바꾼다.

## 공통: Flow 프롬프트 규칙

- 참조 사진: `~/AIStudio/assets/products/osmo-pocket-4/originals/`
  - `photo-1.jpg` 앞면(본체 아래 **dji** 로고, 사선 무늬 그립)
  - `photo-2.jpg` 비스듬한 앞면(화면, 버튼)
  - `photo-3.jpg` 옆면(**POCKET 4** 세로 글자, 화면, 빨간 녹화 버튼)
  - `photo-4.jpg` 화면 정면(조이스틱, 빨간 버튼, 주황 스트랩 구슬)
- **OSMO 글자는 사진에서 확인되지 않는다**(photo-3 아래쪽에 작은 글자가 있으나 판독 불가). Flow에 OSMO 로고를 새로 그리게 하지 않는다. 상품 이름은 자막으로만 쓴다.
- **짐벌 머리 색**: 사진에서 푸른빛이 도는 것은 촬영 때 모니터 조명이 비친 결과로 보인다(v1 기록). 프롬프트는 "matte black / dark graphite"로 썼다. 실제 색이 다르면 소유자가 이 부분만 고친다.
- 손·사람은 얼굴이 작게 나오거나 화면 밖에 있게 했다. LTX 3초 클립에서 얼굴과 걷는 사람은 형태가 자주 흔들렸다(v1 10·14회차). 물, 거울, 젖은 바닥, 촘촘한 숲·군중도 피했다(SCENE_QUALITY.md).
- 모든 프롬프트 끝에 아래 문장이 이미 들어 있다(복사해서 그대로 붙여 넣으면 된다):
  > Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.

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
| s01 | 0.0–1.5 | 책상 위 포켓4 클로즈업. 짐벌 머리가 카메라 쪽으로 천천히 돈다 | "잠깐, 얘 방금 나 쳐다봤어?" | **얘 방금 나 쳐다봄** | 서보 "위잉" + 정적 | 앞면, 정지 → 머리 회전 |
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
| s13 | 25.0–27.5 | 패키지 없는 히어로샷, 짙은 배경, 림라이트, 앞면 dji 로고 | "한 손에 쥐는 짐벌 카메라, 오즈모 포켓4" | DJI Osmo Pocket 4 / 한 손에 쥐는 짐벌 카메라 | 로고 스팅 | 앞면(claim 2개) |
| s14 | 27.5–30.0 | s13 마지막 프레임에서 천천히 줌 인 + CTA 버튼 | "자세한 건 프로필에서!" | 자세한 정보는 프로필에서 확인하세요 | 엔딩 | 앞면, 정지 |

내레이션은 약 120음절이다. 30초 동안 초당 약 4.5음절로, 사이에 짧은 쉼을 둬도 1.2배 체감이 난다.

**claim 점검**: "한 손에 쏙/한 손에 쥐는"(승인), "짐벌 카메라"(승인), "앞에 화면"(승인). "주머니에 들어간다"는 **[근거 필요: 크기 사양]**이라 쓰지 않았다. 짐벌 머리가 "쳐다본다"는 연출이며 자동 추적 기능을 말하지 않는다. 자동 추적·흔들림 보정을 말하는 대사는 **[근거 필요]**라 넣지 않았다. s11 화면 속 영상은 연출(재생 화면 예시)로, 화질 표현을 붙이지 않는다.

**20초 버전**: s03, s07, s08, s10, s12를 뺀다(10.5초). s09를 2.0초로 줄이고 s13을 3.0초로 늘려 20초에 맞춘다. 끝 대사 "내일도…?"는 s11 뒤 s13 앞에 화면 문구만 0.5초 넣는다.

### 안 1 샷별 Flow 이미지 프롬프트와 LTX 모션

| 샷 | 이미지 | 참조 사진 | 한 줄 설명 | LTX 클립 | 예상 Q8 시간 |
|---|---|---|---|---|---|
| s01 | s01.png | photo-1 | 책상 위 포켓4 앞면 클로즈업, 머리가 살짝 옆을 봄 | 49f(2.04 s) | 250 s |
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
| s13 | s13.png | photo-1 | 짙은 배경 히어로샷, 림라이트, dji 로고 정면 | 65f | 330 s |
| s14 | (s13 재사용) | — | s13 마지막 프레임 2.5D 줌 + CTA | 생성 없음 | 0 |

**합계(30초)**: 생성 클립 13개, 생성 분량 9×2.04 + 4×2.71 = **29.2초**(사용 27.5초 + s14 정지 2.5초). 예상 Q8 시간 9×250 + 4×330 = **약 3,570 s(약 60분)**, 클립당 MLX 피크 약 30 GiB. 재생성 여유를 1.3배로 잡으면 약 78분이다.
**합계(20초)**: 클립 8개(s01, s02, s04, s05, s06, s09, s11, s13), 생성 분량 약 18.4초, 예상 약 2,170 s(약 36분).

프롬프트(영문은 그대로 Flow에 붙여 넣기):

**s01** — 책상 위 포켓4 앞면 클로즈업, 짐벌 머리가 살짝 옆을 향함.
```
Close-up product shot at desk height: a DJI Osmo Pocket 4 gimbal camera standing upright on a clean light-grey desk, its gimbal camera head turned slightly to the left as if glancing sideways, front side facing the viewer with the "dji" logo at the bottom of the grip. Softly blurred bedroom wall and a window in the background, soft late-morning daylight from the right, 50mm lens feel, shallow depth of field, calm and slightly humorous mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The gimbal camera head slowly rotates to face the viewer, then stops and holds still. The body and the desk stay perfectly still. Static camera, no zoom. Soft daylight, quiet room.`

**s02** — 앞쪽 책상 위 포켓4(선명), 뒤로 이불 덮고 누운 사람의 발(흐림).
```
Lazy weekend scene in a cozy bedroom: in the sharp foreground a DJI Osmo Pocket 4 gimbal camera stands on the edge of a bedside desk, side view showing the "POCKET 4" text; in the soft-focus background a person lies on an unmade bed under a beige blanket, only their feet and a phone glow visible, face not visible. Warm afternoon light through sheer curtains, eye-level, 35mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow push-in toward the camera on the desk. The person in the background shifts their feet slightly under the blanket. The device stays still. Warm afternoon light, gentle curtain movement.`

**s03** — 포켓4 짐벌 머리가 창 쪽을 향함, 햇살.
```
A DJI Osmo Pocket 4 gimbal camera standing on a wooden windowsill desk, three-quarter view, its gimbal camera head turned toward a bright window as if looking outside longingly. Morning sunlight streaming in, dust particles in the light, blurred green trees outside, low angle at desk level, 50mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The gimbal camera head tilts up slightly toward the window and holds. Dust particles drift in the sunbeam. The body stays still. Static camera.`

**s04** — 1인칭, 손이 책상 위 포켓4를 잡는 순간.
```
First-person POV: a person's right hand reaching down and gripping a DJI Osmo Pocket 4 gimbal camera standing on a light-grey desk, fingers wrapped around the lower grip, the "dji" logo on the front still visible between the fingers. Natural indoor daylight, top-down 45-degree angle, 28mm lens feel, slight motion energy. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The hand lifts the gimbal camera straight up off the desk in one smooth motion. The device keeps its shape. Camera follows slightly upward. Indoor daylight.`

**s05** — 골목, 한 손에 쥔 포켓4 옆면(POCKET 4).
```
Outside a residential alley in Seoul on a sunny afternoon, a hand holding a DJI Osmo Pocket 4 gimbal camera up at chest height, side view clearly showing the "POCKET 4" text and the screen, the whole device fitting comfortably in one hand. Blurred alley with plants and warm sunlight in the background, eye-level, 35mm lens feel, shallow depth of field, cheerful mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The hand raises the device slightly and turns it a few degrees toward the viewer. Background stays soft. Gentle handheld drift. Sunny afternoon.`

**s06** — 카페 창가, 손에 든 포켓4가 라테를 향함.
```
Cozy cafe by the window: a hand holding a DJI Osmo Pocket 4 gimbal camera over a wooden table, the gimbal head pointing at a latte with heart latte art and a croissant, the device's screen visible from a three-quarter angle. Warm golden window light, blurred cafe interior with plants, over-the-shoulder angle, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Slow sideways move to the right around the latte while the hand keeps the device pointed at the cup. Steam rises gently from the latte. Warm window light.`

**s07** — 공원길 1인칭, 앞으로 내민 포켓4.
```
First-person POV walking on a wide park path in early evening: a hand holds a DJI Osmo Pocket 4 gimbal camera forward at waist height, front side with the "dji" logo facing the viewer, gimbal head pointing ahead down the path. Wide empty path, soft golden light, a few large trees far away, no people nearby, 24mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Slow steady forward movement along the path, the hand and device stay in the same place in frame. Background moves smoothly toward the viewer. Golden evening light.`

**s08** — 손에 든 포켓4 화면 정면, 화면에 웃는 얼굴 일부.
```
Close-up of a hand holding a DJI Osmo Pocket 4 gimbal camera with its front screen facing the viewer; the screen shows a small live preview of a smiling young person outdoors. Blurred green park background, soft daylight, eye-level, 50mm lens feel, shallow depth of field, playful mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Small slow push-in toward the screen. The hand stays steady. The tiny person on the screen laughs. Soft daylight.`

**s09** — 노을 공원, 팔 뻗어 든 포켓4(선명), 뒤로 웃는 사람(흐림).
```
Golden-hour park: in the sharp foreground a hand at arm's length holds a DJI Osmo Pocket 4 gimbal camera, side view showing the "POCKET 4" text; behind it a young person laughing, face softly out of focus and partly turned away, hair lit by the low sun, warm lens flare. Low angle, 35mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow orbit to the left around the device while the person in the background laughs and tilts their head. The device stays sharp and keeps its shape. Warm sunset light.`

**s10** — 밤 책상, 스탠드 불빛의 포켓4.
```
Night at home: a DJI Osmo Pocket 4 gimbal camera standing on a desk next to a warm desk lamp, three-quarter view showing the screen, warm lamp light from the left and cool blue window light from behind, cozy dim room, desk-level angle, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Very slow push-in toward the device. The lamp light flickers softly. Everything else stays still.`

**s11** — 화면 클로즈업, 화면에 노을 장면.
```
Macro close-up of the front screen of a DJI Osmo Pocket 4 gimbal camera held in a hand at night, the screen brightly showing a golden sunset park scene, the red record button and joystick visible below the screen. Dim warm room in the background, shallow depth of field, 85mm macro lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `Slow push-in toward the screen. The sunset scene on the screen gently moves. The hand stays steady. Dim warm room.`

**s12** — 저녁, 책상 위 포켓4가 침대 쪽을 봄, 뒤로 누운 사람(흐림).
```
Evening bedroom: a DJI Osmo Pocket 4 gimbal camera standing on a desk in the foreground, front view with the "dji" logo, its gimbal head turned toward a blurred bed in the background where a person lies under a blanket, face not visible. Warm dim lamp light, desk-level angle, 35mm lens feel, shallow depth of field, comedic suspense mood. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
```
LTX: `The gimbal camera head slowly turns to face the bed and holds still. The person under the blanket pulls the blanket up. Static camera. Dim warm light.`

**s13** — 히어로샷: 짙은 배경, 림라이트, 앞면 dji 로고.
```
Premium hero product shot: a DJI Osmo Pocket 4 gimbal camera standing upright on a dark matte surface, front view with the "dji" logo clearly visible on the lower grip and the gimbal head facing forward, dramatic soft rim light from both sides, subtle reflection-free floor, deep charcoal gradient background, centered composition with empty space above and below for text, 85mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.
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

- **s01** 청바지 주머니에서 머리만 나온 포켓4. `Close-up of the front pocket of light-blue jeans on a person standing outdoors, the top of a DJI Osmo Pocket 4 gimbal camera head peeking out of the pocket, a hand about to pull it out. Bright daylight, waist-level angle, 50mm lens feel, playful mystery. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-2. LTX 49f: `The hand slowly pulls the object a little further up out of the pocket. Static camera. Bright daylight.`
- **s02** s01 이미지 재사용(흐림 + 텍스트). 생성 없음.
- **s03** 얼굴 높이로 들어 보이는 포켓4. `A hand holding a DJI Osmo Pocket 4 gimbal camera up at face height toward the viewer, side view showing the "POCKET 4" text and the screen, the person's smiling face blurred behind it. Sunny street, eye-level, 50mm lens feel, shallow depth of field. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. LTX 49f: `The hand raises the device slightly into the center of frame and holds. Background stays soft.`
- **s04** 놀란 친구 얼굴(상품 없음, 참조 불필요). `Close-up of a young Korean friend reacting with wide eyes and an open-mouth surprised expression on a sunny street, comedic, half of the face in frame, 50mm lens feel, vertical 9:16, photorealistic, no text.` LTX 49f: `The friend's eyebrows rise and they lean back slightly in surprise. Static camera.`
- **s05** 크기 비교 탑뷰. `Top-down flat-lay on a light wooden cafe table: a DJI Osmo Pocket 4 gimbal camera lying next to a ceramic coffee cup and a car key for size comparison, soft window light, clean composition. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 49f: `Very slow top-down rotation of the camera, about five degrees. Everything stays still.`
- **s06** 짐벌 머리 매크로. `Macro close-up of the gimbal head of a DJI Osmo Pocket 4 against a soft dark background, ribbed texture of the head and the gimbal arm visible, crisp rim light, 100mm macro lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. LTX 49f: `The gimbal head slowly rotates a few degrees to the side and back. Static camera.`
- **s07** 화면과 버튼. `Close-up of a thumb next to the red record button below the front screen of a DJI Osmo Pocket 4 held in a hand, the screen glowing softly, blurred cafe background. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-4. LTX 49f: `Slow push-in toward the screen. The thumb stays still.`
- **s08** 어깨 너머, 친구가 나를 찍음. `Over-the-shoulder shot of a friend holding a DJI Osmo Pocket 4 gimbal camera toward another person on a sunny street, the device's back and gimbal head visible, the filmed person small and blurred. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 49f: `Slow push forward over the shoulder. The device stays steady in the hand.`
- **s09** 거리에서 들고 걷기. `A person walking on a quiet tree-lined street holding a DJI Osmo Pocket 4 gimbal camera at chest height, shot from the front at waist level, face cropped out of frame, sunny afternoon, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The camera moves backward slowly in front of the walking person. The device stays in the same place in frame.`
- **s10** 테이블에 세운 포켓4. `A DJI Osmo Pocket 4 gimbal camera standing on a cafe table next to an iced latte, a finger approaching the front of the device, warm window light, desk-level angle. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-4. LTX 65f: `The finger taps the device gently and pulls back. Ice in the glass shifts slightly. Static camera.`
- **s11** 노을 앞 친구. `A young friend smiling at sunset by a river park railing, holding a DJI Osmo Pocket 4 gimbal camera close to the chest, face small in frame and partly in shadow, warm backlight, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. (물 반사를 피하려 강은 화면 밖에 둔다.) LTX 65f: `The friend laughs and hugs the device a little closer. Very slow push-in. Warm sunset light.`
- **s12** 다시 가져가는 손. `Close-up of one hand taking a DJI Osmo Pocket 4 gimbal camera back from another hand, outdoor golden light, playful, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The hand pulls the device toward itself out of frame. Static camera.` (주고받는 손은 결함 위험이 가장 큰 샷이다.)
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
- **s03** 손바닥 위 포켓4. `An open palm held toward the viewer with a DJI Osmo Pocket 4 gimbal camera lying on it, front side with the "dji" logo up, the whole device fitting in the palm, bright clean daylight, soft blurred street, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 49f: `The palm lifts slightly toward the viewer and holds. Static camera.`
- **s04** 짐벌 머리 클로즈업: 안 2 s06과 같은 프롬프트. 참조 photo-3.
- **s05** 한 손 포켓4, 한 손 커피. `A person on a sunny sidewalk holding an iced coffee in the left hand and a DJI Osmo Pocket 4 gimbal camera in the right hand at chest height, side view showing "POCKET 4", face cropped out of frame, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-3. LTX 49f: `The person takes a small sip-like lift of the coffee cup while the device hand stays steady. Static camera.`
- **s06** 셀카 구도, 화면이 사람 쪽. 안 1 s08과 같은 프롬프트. 참조 photo-4.
- **s07** 횡단보도·가게 앞 3장(s07a·s07b·s07c). `A hand holding a DJI Osmo Pocket 4 gimbal camera forward at waist height, [a: at a wide empty crosswalk / b: in front of a small street food stall / c: under a shop awning], face out of frame, sunny afternoon, 24mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 대괄호 안에서 하나를 골라 세 번 만든다. 참조 photo-1. LTX 각 49f: `Slow steady forward movement. The device stays in the same place in frame.`
- **s08** 떡볶이를 향한 포켓4. `A hand pointing a DJI Osmo Pocket 4 gimbal camera at a steaming plate of tteokbokki on a street food counter, three-quarter view of the device, warm evening light, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-2. LTX 49f: `Steam rises from the food. Very slow push-in. The device stays steady.`
- **s09** 노을 셀카: 안 1 s09와 같은 프롬프트. 참조 photo-3.
- **s10** 재킷 옆에서 쥔 포켓4. `A hand holding a DJI Osmo Pocket 4 gimbal camera next to an open denim jacket at hip height, about to put it into a tote bag, golden light, 50mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The hand lowers the device into the bag. Static camera.`
- **s11** 화면 분할은 s02 이미지와 s05 이미지를 편집에서 나란히 놓는다. 생성 없음.
- **s12** 뒷모습. `Back view of a person walking away down a sunny tree-lined street, casually swinging one arm, a DJI Osmo Pocket 4 gimbal camera in that hand clearly visible, light backpack-free outfit, 35mm lens feel. Use the attached reference photo of the DJI Osmo Pocket 4: keep its exact shape, proportions, matte black body, gimbal head, screen, red record button and orange lanyard bead, and keep the "dji" / "POCKET 4" logos exactly as in the reference, sharp and readable. Do not add any other text, logos, watermarks or devices. Vertical 9:16, photorealistic.` 참조 photo-1. LTX 65f: `The person walks slowly away. Static camera.` (걷는 사람은 결함 위험이 크다. 실패하면 정지 이미지 2.5D로 바꾼다.)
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

## C. 음성

(진행 중. 같은 두 줄을 각 옵션으로 1.15–1.3배 속도로 만들어 `~/AIStudio/reports/osmo-pocket-4/v2/tts/`에 둔다.)

## D. 편집 문법

(작성 예정.)
