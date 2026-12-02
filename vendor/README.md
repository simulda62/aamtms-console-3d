# 함께 두는 외부 자원(오프라인판)

시안을 인터넷 없이 열 수 있도록 외부 라이브러리·글꼴을 이 폴더에 둠(2026-10-07). 지도 타일(3차원 보기의 지형 높이 타일 포함)은 지도 제공처 이용 조건 때문에 두지 않으며, 연결이 없으면 화면이 격자 배경으로 바뀜.

| 자원 | 원천 | 사용 허가 |
|---|---|---|
| `leaflet/` | Leaflet 1.9.4 (unpkg.com/leaflet@1.9.4/dist) | BSD 2-Clause (`leaflet/LICENSE`) |
| `fonts/IBMPlex*.woff2` | IBM Plex Sans·Mono, Google Fonts 배포본(라틴·라틴 확장) | SIL OFL 1.1 (`fonts/LICENSE_IBM_Plex.txt`) |
| `fonts/NanumSquare*.woff2` | 나눔스퀘어 2.0 (moonspam/NanumSquare) | SIL OFL 1.1(네이버 나눔글꼴) |
| `maplibre/` | MapLibre GL JS 5.24.1 (npm `maplibre-gl@5.24.1`의 `dist/maplibre-gl.js`, `dist/maplibre-gl.css`) | BSD 3-Clause (`maplibre/LICENSE.txt`) |
| `three/` | three.js r159 (npm `three@0.159.0`의 `build/three.min.js`) | MIT (`three/LICENSE`) |

- 글꼴 선언은 `fonts/fonts.css`에 모음. IBM Plex Sans는 가변 글꼴 하나로 400~700을 씀.
- `maplibre/`, `three/`는 3차원 보기(`js/map3d_view.js`)에서만 쓰며, 3차원 보기를 처음 켤 때 불러옴(2026-12-02 추가).
  - MapLibre는 5.x의 마지막 판을 씀. 6.x는 모듈(ESM) 전용이라 파일로 직접 여는 오프라인판(`file://`)에서 불러올 수 없음.
  - three.js는 모듈이 아닌 묶음(`three.min.js`)이 들어 있는 마지막 판(r159)을 씀. 불러올 때 콘솔에 "r160에서 없어짐" 안내가 한 번 나오며 동작에는 영향 없음.

## 외부에서 받는 자원(이 폴더에 두지 않음)

| 자원 | 쓰는 곳 | 주소·조건 |
|---|---|---|
| 위성·도로 지도 타일 | 2차원·3차원 보기 배경 | Esri World_Imagery, World_Street_Map(키 불필요). 지도에 출처 표기 |
| 지형 높이 타일 | 3차원 보기 지형 | AWS Terrain Tiles(Mapzen Terrarium PNG, `s3.amazonaws.com/elevation-tiles-prod/terrarium/`, 키 불필요). 지도에 출처 표기(Mapzen, USGS SRTM·GMTED2010, NOAA ETOPO1). 지역별 출처 전체 목록: https://github.com/tilezen/joerd/blob/master/docs/attribution.md |

- 외부 타일을 받지 못하면(오프라인·망 분리) 3차원 보기는 격자 바닥의 평평한 지면으로 보임. 배경을 "격자(망 분리 모사)"로 고르면 외부 타일을 아예 받지 않음.
- 운영 화면 적용 여부와 사용 허가 조건 최종 확인은 설계서 13장 미결 사항을 따름.
