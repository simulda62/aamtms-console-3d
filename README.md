# AAM TMS 관제 화면 데모 (3차원 지도 버전)

AAM TMS 내부 관제 화면의 동작 데모임. 모든 기체·절차·판정은 가상 데이터이며, 좌표와 한계값은 임의값임.

- 사이트: https://simulda62.github.io/aamtms-console-3d/
- 3차원 보기: 지도 오른쪽 위 "3D" 단추로 켜고 끔. 주소 `?map=3d`(또는 `?view=3d`)로도 열림. 지형 위에 기체(고도·기수·피치·롤), 고도 기둥, 리본 항적(60초), 절차를 3차원으로 표시함.
- 자월도 비행시험장 노선망·공중대기는 `?loc=jawoldo`로 엶.
- 기본 표시 언어는 영어이며, 상단 KO/EN 또는 주소 `?lang=ko`로 한국어 전환함.
- 화면 역할: `?view=main`(기본), `?view=map`, `?view=detail`, `?view=events`, `?view=flightplan`(운항일정).
- 라이브러리(Leaflet, MapLibre GL JS, three.js)와 웹 글꼴(IBM Plex, 나눔스퀘어)은 `vendor/`에 함께 둠(사용 허가는 `vendor/README.md`).
- 외부에서 받는 것은 지도 타일(Esri 위성·도로)과 3차원 보기의 지형 높이 타일(AWS Terrain Tiles)뿐임. 받지 못하면 격자 배경으로 표시함.
