# 상품 사진 누끼(투명 PNG·마스크) 만들기

직접 찍은 상품 사진에서 배경을 지워 `LOCKED_COMPOSITE`용 투명 PNG와 마스크를 만든다. 결과물은 웹의 상품 화면에서
"마스크 등록 → 승인"을 거쳐야 합성에 쓰인다(`POST /v1/product-assets/:id/mask`, `/approve`).

## 방법과 라이선스

| 단계 | 도구 | 라이선스 |
|---|---|---|
| 전경 분리 | Apple Vision `VNGenerateForegroundInstanceMaskRequest` (`cutout.swift`) | macOS 14+ 내장 OS 프레임워크. 별도 모델 가중치를 내려받지 않는다. Apple SDK 약관 범위에서 로컬 처리 |
| 마스크 정리 | Pillow (`refine_mask.py`) | HPND (Pillow) |
| 색공간·크기 | sharp/libvips 또는 Pillow | Apache-2.0 / HPND |

생성 모델로 상품을 다시 그리지 않는다. 누끼는 원본 픽셀을 그대로 쓰고 알파만 정한다.

## 절차

1. 원본은 읽기만 한다. 작업은 복사본에서 하고, EXIF·GPS를 지운 정방향 사본을 만든다(`ImageOps.exif_transpose` 후 EXIF 없이 저장, ICC 유지).
2. `swift cutout.swift <photo.jpg> <out-dir>`: Vision 전경 마스크. 여러 인스턴스가 잡히면 화면 가운데 열을 포함한 인스턴스를 고른다.
3. `python refine_mask.py <photo.jpg> <mask.png> <out-prefix> [--open-px N] [--keep-px N] [--hole-clear-px N] [--exclude "x,y x,y ..."]...`
   - `--open-px`: 1/4 크기에서 모폴로지 열림으로 얇게 붙은 배경(케이블 등)을 끊는다. 너무 크면 실제 부품이 잘린다.
   - `--keep-px`: 열림 결과에서 N px 안쪽의 원래 마스크는 되살린다(가장자리 보존).
   - `--exclude`: 자동으로 못 끊는 배경을 다각형으로 지운다(원본 픽셀 좌표).
   - `--hole-clear-px`: 막힌 구멍(짐벌 틈 등) 근처 N px 안의 밝거나 푸른 배경 픽셀을 투명으로 만든다.
   - 가장 큰 4-연결 성분만 남기고, 24 px 여백으로 잘라 RGBA PNG·마스크·리포트 JSON을 쓴다.
4. 미리보기로 배경이 한 픽셀도 남지 않았는지 사람이 확인한다. 배경이 상품과 겹쳐 애매하면 그 사진은 쓰지 않는다.
   품질이 나쁘면 단색 배경에서 다시 찍는 것을 권한다.
5. 업로드용 PNG는 sRGB로 변환하고, 필요하면 Lanczos로 줄인다(렌더 1080×1920에서 상품은 최대 높이의 약 55%).

## 기록: DJI Osmo Pocket 4 (내부 테스트, 2026-12)

자체 촬영 4장 중 3장을 썼다. 2번 사진은 케이블이 짐벌 머리와 겹쳐 경계가 애매해서 뺐다.

| 사진 | 각도 | 파라미터 |
|---|---|---|
| photo-4 | FRONT | `--open-px 64 --hole-clear-px 50 --exclude "0,0 1600,0 1600,703 0,703" --exclude "0,703 1025,703 1025,780 0,780"` |
| photo-1 | BACK | `--open-px 64 --keep-px 10 --hole-clear-px 50` |
| photo-3 | LEFT | `--open-px 150 --hole-clear-px 50 --exclude "0,0 1500,0 1500,668 0,668" --exclude "0,668 1125,668 1125,700 0,700"` |

사람 확인 항목: photo-3 왼쪽 위의 아주 작은 잔여 조각, photo-1 왼쪽 가장자리의 얇은 띠, photo-4 짐벌 틈 구멍의 불규칙한
윤곽, 손목 스트랩 제거. 사진과 결과물은 `~/AIStudio/assets/products/osmo-pocket-4/`에만 두고 git에 넣지 않는다.
