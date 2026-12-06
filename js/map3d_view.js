// AAM TMS 관제 화면 데모 - 상황 지도 3차원 보기
// - 2차원 보기(map_view.js, Leaflet)는 그대로 두고, 같은 자리(TMS.mapView)에서 2차원·3차원을 골라 부름(ensure/update/focus).
// - 지형: MapLibre GL JS + 공개 지형 높이 타일(AWS Terrain Tiles, Terrarium). 그 위에 2차원과 같은 위성·도로 타일을 입힘.
// - 기체·리본 항적·절차·원시 수신점: MapLibre 사용자 정의 층에 three.js로 그림. 외부 모형 파일은 받지 않고 코드로 만든 단순한 모양을 씀.
// - 표시 전용: 값을 새로 만들지 않음. 기수 값이 없으면 방향 없는 표식, 피치·롤 값이 없으면 수평, 고도 값이 없으면 지면에 그림.
// - 지형과 기체 고도는 같은 축척(VERT_EXAG)으로 그림. 고도가 지형보다 낮게 나오는 곳은 지면에 붙여 그림.
// - 가상 데이터의 고도는 버티포트를 0ft로 둔 값이므로 "버티포트 지면 기준 높이"로 보고, 가상 버티포트 자리의 지형 높이(기준면)를
//   더해 그림(datum). 축척은 그대로이고 기준 높이만 옮김. 표지의 고도 숫자는 받은 값 그대로임. 제어 모드(외부 항적)는 받은 고도를 그대로 씀.
// - 라이브러리(vendor/maplibre, vendor/three)는 3차원 보기를 처음 켤 때 불러옴(2차원만 쓰는 창은 받지 않음).
(function () {
  const C = TMS.config, S = TMS.state, M = TMS.mock, F = TMS.fmt;
  const view2d = TMS.mapView;
  const CTL = !!M.control;
  const SRC = M.SOURCES || {};
  const NO_EXTERNAL_TILES = !!(window.TMS_BUILD && window.TMS_BUILD.noExternalTiles);
  const FT = 0.3048;
  const VERT_EXAG = 1;      // 수직 과장(지형·기체·절차에 똑같이 적용). 1 = 실제 비율
  const PITCH0 = 60;        // 처음 기울기(도)
  const SPAN = 12;          // 기체 모형 날개폭(m)
  const AC_PX = 40;         // 넓게 볼 때 기체 날개폭이 화면에서 차지하는 크기(px). 가까이 보면 실제 크기
  const REANCHOR_M = 30000; // 장면 기준점을 다시 잡는 거리(m)
  const LIBS = ['vendor/maplibre/maplibre-gl.css', 'vendor/maplibre/maplibre-gl.js', 'vendor/three/three.min.js'];
  const COLORS = { proc: '#d4d4d4', procActive: '#f5f5f5', procSeg: '#2dd4bf', hold: '#c4b5fd', trail: '#e5e5e5', adsb: '#e879f9', tlm: '#a5f3fc' };
  const TILES = {
    sat: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attr: 'Tiles © Esri — Sources: Esri, Maxar, Earthstar Geographics, GIS User Community' },
    road: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', attr: 'Tiles © Esri — Sources: Esri, HERE, Garmin, USGS, NGA, EPA, USDA, NPS' },
    // 지형 높이: AWS Terrain Tiles(Mapzen Terrarium, 키 불필요). 출처 표기 기준은 vendor/README.md 참고
    dem: { url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', attr: 'Terrain: Mapzen, USGS (SRTM, GMTED2010), NOAA (ETOPO1) — <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">sources</a>' },
  };

  const q = new URLSearchParams(location.search);
  const WANT_3D = q.get('map') === '3d' || q.get('view') === '3d';

  let mode = '2d', switching = false, bound = false, libs = null;
  let el2d = null, el3d = null, labelsEl = null, btn3d = null, segBtns = [];
  let map = null, ready = false;
  let chosen = 'satellite', eff = 'satellite', terrainOn = false;
  const tileErr = { img: 0, dem: 0 };
  let userMoved = false, fitKey = '', acVer = -1;
  let gridAt = null;

  // ---------- three.js 장면 ----------
  let T = null, renderer = null, scene = null, camera = null, root = null, staticGroup = null;
  let GEO = null, MAT = null;
  const ents = {};
  const statics = [];        // 고정 표지(절차 이름·버티포트 등)
  let anchor = null, anchorVer = 0, terrainVer = 0;
  let mpp = 1, kAc = 1, builtMpp = 0, layoutMpp = 0;
  let staticDirty = true, staticKey = '';
  let mvp = null, viewW = 1, viewH = 1;
  let renderFailed = false;
  const ptCache = new WeakMap();

  const rad = d => d * Math.PI / 180;
  const chk = id => { const el = document.getElementById(id); return !el || el.checked; };
  const cssColor = name => (getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim() || '#2dd4bf');
  const colorCache = {};
  const colorOf = st => colorCache[st] || (colorCache[st] = cssColor(st));

  // ---------- 라이브러리 불러오기(처음 켤 때 한 번) ----------
  function loadLibs() {
    if (libs) return libs;
    const css = src => new Promise(res => {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = src; l.onload = l.onerror = () => res();
      document.head.appendChild(l);
    });
    const js = src => new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error(src));
      document.head.appendChild(s);
    });
    libs = Promise.all(LIBS.map(u => (u.endsWith('.css') ? css(u) : js(u)))).then(() => {
      if (typeof maplibregl === 'undefined' || typeof THREE === 'undefined') throw new Error('library');
    });
    libs.catch(() => { libs = null; });
    return libs;
  }

  // ---------- 좌표 ----------
  // 장면 좌표: 기준점(anchor)에서 동(x)·북(y)·위(z) 방향 미터. 기준점은 지도 중심이 멀어지면 다시 잡음(정밀도 유지)
  const mercX = lon => (lon + 180) / 360;
  const mercY = lat => (1 - Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2)) / Math.PI) / 2;
  function setAnchor(lat, lon) {
    anchor = { lat, lon, mx: mercX(lon), my: mercY(lat), s: 1 / (40075016.686 * Math.cos(rad(lat))) };
    anchorVer++;
    staticDirty = true;
  }
  const toLocal = (lat, lon) => ({ x: (mercX(lon) - anchor.mx) / anchor.s, y: -(mercY(lat) - anchor.my) / anchor.s });
  // 지형 높이(m, 수직 과장 포함). 지형을 쓰지 않거나(격자) 아직 받지 못한 곳은 0
  function ground(lat, lon) {
    if (!terrainOn) return 0;
    const e = map.queryTerrainElevation([lon, lat]);
    return e == null || !isFinite(e) ? 0 : e;
  }
  // 고정 표시(절차선·공중대기 경로·경로점)의 지형 높이: 한 번 읽은 값을 간직해 두고, 지형이 바뀌면 화면 한 장마다
  // 정해진 시간(SG_BUDGET_MS)만큼만 나눠 다시 읽음. 한꺼번에 다시 읽으면 지도가 움직이는 동안 화면이 멈칫함
  const SG_BUDGET_MS = 4;
  const sgMap = new Map(), sgList = [];
  let sgAt = 0, sgVer = -1, sgBusy = false;
  function sGround(lat, lon) {
    const k = lat + ',' + lon;
    let c = sgMap.get(k);
    if (!c) { c = { lat, lon, g: ground(lat, lon) }; sgMap.set(k, c); sgList.push(c); }
    return c.g;
  }
  function sgReset() { sgMap.clear(); sgList.length = 0; sgAt = 0; sgBusy = false; sgVer = terrainVer; }
  // 화면 한 장을 그릴 때마다 부름. 한 바퀴를 다 읽으면 고정 표시를 다시 만들게 함
  function sgStep() {
    if (!sgBusy) {
      if (sgVer === terrainVer) return;
      sgBusy = true; sgAt = 0; sgVer = terrainVer;
    }
    const t0 = performance.now();
    while (sgAt < sgList.length) {
      const c = sgList[sgAt++];
      c.g = ground(c.lat, c.lon);
      if ((sgAt & 15) === 0 && performance.now() - t0 > SG_BUDGET_MS) break;
    }
    if (sgAt >= sgList.length) { sgBusy = false; staticDirty = true; }
    map.triggerRepaint();
  }
  // 가상 데이터 고도의 기준면(m): 가상 버티포트 자리의 지형 높이를 거리 제곱 반비례로 섞은 값.
  // 버티포트 위에서는 그 버티포트의 지면 높이가 되고, 버티포트 사이에서는 부드럽게 이어짐. 제어 모드·격자 배경에서는 0
  const datumPts = [];
  let datumVer = -1;
  function datum(lat, lon) {
    if (CTL || !terrainOn || !M.VERTIPORTS.length) return 0;
    if (datumVer !== terrainVer) {
      datumVer = terrainVer;
      const b = map.getBounds();
      M.VERTIPORTS.forEach((v, i) => {
        const d = datumPts[i] || (datumPts[i] = { lat: v.ll[0], lon: v.ll[1], g: 0, known: false });
        // 화면 밖 버티포트는 지형 타일이 없어 높이를 읽지 못할 수 있으므로, 한 번 읽은 값은 화면에 다시 들어올 때까지 그대로 씀
        if (d.known && !b.contains([d.lon, d.lat])) return;
        d.g = ground(d.lat, d.lon);
        d.known = d.known || b.contains([d.lon, d.lat]);
      });
    }
    const k = Math.cos(rad(lat));
    let sw = 0, sg = 0;
    for (let i = 0; i < datumPts.length; i++) {
      const d = datumPts[i], dx = (lon - d.lon) * k, dy = lat - d.lat, d2 = dx * dx + dy * dy;
      if (d2 < 1e-12) return d.g;
      sw += 1 / d2; sg += d.g / d2;
    }
    return sw ? sg / sw : 0;
  }
  // 고도(m) → 장면 높이(m): 수직 과장을 곱하고 가상 데이터이면 기준면을 더함
  const zOf = (altM, lat, lon) => altM * VERT_EXAG + datum(lat, lon);
  // 항적 점의 장면 좌표·지형 높이·기준면은 한 번 계산해 두고 기준점·지형이 바뀌면 다시 계산함.
  // 지형이 바뀌었을 때는 한꺼번에 다시 읽지 않고 배치(layout) 한 번에 TRAIL_G_MAX개씩 나눠 읽음(지도가 움직이는 동안 멈칫하지 않게)
  const TRAIL_G_MAX = 80;
  let trailVer = 0, trailLeft = 0, trailStale = false;
  function trailPt(p) {
    let c = ptCache.get(p);
    if (!c) { c = { av: -1, tv: -1, x: 0, y: 0, g: 0, d: 0 }; ptCache.set(p, c); }
    if (c.av !== anchorVer) { const l = toLocal(p[1], p[2]); c.x = l.x; c.y = l.y; c.av = anchorVer; }
    if (c.tv !== trailVer) {
      if (c.tv < 0 || trailLeft > 0) { if (c.tv >= 0) trailLeft--; c.g = ground(p[1], p[2]); c.d = datum(p[1], p[2]); c.tv = trailVer; }
      else trailStale = true;
    }
    return c;
  }
  function metrics() {
    const c = map.getCenter();
    mpp = 40075016.686 * Math.cos(rad(c.lat)) / (512 * Math.pow(2, map.getZoom()));
    kAc = Math.max(1, mpp * AC_PX / SPAN);
  }
  // 장면 좌표 → 화면 좌표(px). 카메라 뒤쪽이면 null
  function project(x, y, z) {
    if (!mvp) return null;
    const e = mvp.elements;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    if (w <= 0) return null;
    const cx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
    const cy = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
    return { x: (cx + 1) / 2 * viewW, y: (1 - cy) / 2 * viewH };
  }

  // ---------- 지도(MapLibre) ----------
  // 격자 바닥: 1km 간격 선(5km마다 굵게). 타일을 받지 못해도 바닥 기준이 보이도록 항상 맨 아래에 깔아 둠
  function gridData(lat, lon) {
    const R = 60, feats = [];
    const dLat = 1000 / 111320, dLon = 1000 / (111320 * Math.cos(rad(lat)));
    const lat0 = Math.round(lat / dLat) * dLat, lon0 = Math.round(lon / dLon) * dLon;
    for (let i = -R; i <= R; i++) {
      const k = i % 5 === 0 ? 5 : 1;
      feats.push({ type: 'Feature', properties: { k }, geometry: { type: 'LineString', coordinates: [[lon0 - R * dLon, lat0 + i * dLat], [lon0 + R * dLon, lat0 + i * dLat]] } });
      feats.push({ type: 'Feature', properties: { k }, geometry: { type: 'LineString', coordinates: [[lon0 + i * dLon, lat0 - R * dLat], [lon0 + i * dLon, lat0 + R * dLat]] } });
    }
    gridAt = { lat, lon };
    return { type: 'FeatureCollection', features: feats };
  }
  function buildStyle(lat, lon) {
    const sources = { grid: { type: 'geojson', data: gridData(lat, lon) } };
    const layers = [
      { id: 'bg', type: 'background', paint: { 'background-color': '#111111' } },
      { id: 'grid-fine', type: 'line', source: 'grid', minzoom: 10, filter: ['==', ['get', 'k'], 1], paint: { 'line-color': '#ffffff', 'line-opacity': 0.09, 'line-width': 1 } },
      { id: 'grid-coarse', type: 'line', source: 'grid', filter: ['==', ['get', 'k'], 5], paint: { 'line-color': '#ffffff', 'line-opacity': 0.2, 'line-width': 1 } },
    ];
    if (!NO_EXTERNAL_TILES) {
      // 위성 사진은 이 지역에서 18단계까지만 그림이 있음(더 확대하면 "자료 없음" 그림이 옴). 18단계 그림을 늘려 씀
      sources.sat = { type: 'raster', tiles: [TILES.sat.url], tileSize: 256, maxzoom: 18, attribution: TILES.sat.attr };
      // 도로 지도는 이 지역에서 13단계까지만 그림이 있음(더 확대하면 "자료 없음" 그림이 옴). 13단계 그림을 늘려 씀
      sources.road = { type: 'raster', tiles: [TILES.road.url], tileSize: 256, maxzoom: 13, attribution: TILES.road.attr };
      sources.dem = { type: 'raster-dem', tiles: [TILES.dem.url], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: TILES.dem.attr };
      // 2차원 보기의 색 보정(위성: 대비·채도 조금 올림, 도로: 조금 어둡게)과 같은 뜻으로 맞춤
      layers.push({ id: 'sat', type: 'raster', source: 'sat', layout: { visibility: 'none' }, paint: { 'raster-contrast': 0.12, 'raster-saturation': 0.15, 'raster-brightness-max': 0.95, 'raster-fade-duration': 150 } });
      layers.push({ id: 'road', type: 'raster', source: 'road', layout: { visibility: 'none' }, paint: { 'raster-brightness-max': 0.82, 'raster-saturation': -0.1, 'raster-fade-duration': 150 } });
    }
    return {
      version: 8, sources, layers,
      sky: { 'sky-color': '#0d1524', 'horizon-color': '#2a3648', 'fog-color': '#1a2230', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 },
    };
  }

  function applyBasemap(key) {
    chosen = key === 'dark' || key === 'grid' ? key : 'satellite';
    eff = NO_EXTERNAL_TILES || (navigator.onLine === false && chosen !== 'grid') ? 'grid' : chosen;
    if (!ready) return;
    const vis = (id, on) => { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
    vis('sat', eff === 'satellite');
    vis('road', eff === 'dark');
    // 격자(망 분리 모사)는 외부 자원을 쓰지 않으므로 지형 높이도 받지 않고 평평한 바닥으로 그림
    const wantTerrain = eff !== 'grid' && !!map.getSource('dem');
    if (wantTerrain !== terrainOn) {
      map.setTerrain(wantTerrain ? { source: 'dem', exaggeration: VERT_EXAG } : null);
      terrainOn = wantTerrain;
      sgReset();
    }
    tileErr.img = 0; tileErr.dem = 0;
    terrainVer++;
    staticDirty = true;
    el3d.classList.toggle('map3d--grid', eff === 'grid');
    refresh();
  }

  function init3d() {
    const cam = view2d.cam();
    setAnchor(cam.lat, cam.lng);
    map = new maplibregl.Map({
      container: el3d,
      style: buildStyle(cam.lat, cam.lng),
      center: [cam.lng, cam.lat], zoom: Math.max(8, cam.zoom - 1), pitch: PITCH0, bearing: 0,
      minZoom: 8, maxZoom: 18.5, maxPitch: 80,
      attributionControl: false, keyboard: false,
      canvasContextAttributes: { antialias: true },
    });
    map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');   // 보임·숨김은 지도 정보 단추(#btn-attr)가 정함
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 110 }), 'bottom-right');
    // 나침반: 누르면 북쪽이 위로 오게 되돌림. 오른쪽 단추(또는 Ctrl)로 끌면 회전·기울이기
    map.addControl(new maplibregl.NavigationControl({ showZoom: false, visualizePitch: true }), 'bottom-left');

    labelsEl = document.createElement('div');
    labelsEl.className = 'map3d-labels';
    el3d.appendChild(labelsEl);

    map.on('error', e => {
      const sid = e && e.sourceId;
      if (sid === 'sat' || sid === 'road') {
        if (++tileErr.img === 4) TMS.panels.toast('지도 타일을 불러오지 못함. 외부 연결이 없으면 배경을 "격자"로 바꿀 것.');
      } else if (sid === 'dem') {
        if (++tileErr.dem === 4) TMS.panels.toast('지형 높이 자료를 불러오지 못함. 받지 못한 곳은 평평하게 표시함.');
      } else if (e && e.error) console.warn('map3d:', e.error.message || e.error);
    });
    map.on('load', () => {
      buildScene();
      map.addLayer({
        id: 'tms-3d', type: 'custom', renderingMode: '3d',
        onAdd(m, gl) {
          renderer = new T.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
          renderer.autoClear = false;
        },
        render(gl, args) { renderFrame(args); },
      });
      ready = true;
      applyBasemap(chosen);
      update();
    });
    // 지형 높이 타일이 들어오면 지면 기준 표시(그림자·기둥·절차)를 다시 맞춤
    map.on('data', e => { if (e.dataType === 'source' && e.sourceId === 'dem' && e.tile) terrainVer++; });
    map.on('zoomend', () => { terrainVer++; staticDirty = true; syncZoomClass(); refresh(); });
    map.on('zoom', syncZoomClass);
    map.on('dragstart', () => { if (S.follow) S.setFollow(false); userMoved = true; });
    map.getCanvas().addEventListener('wheel', () => { userMoved = true; }, { passive: true });
    map.on('moveend', e => {
      landView(e);
      markViews();
      const c = map.getCenter();
      // 2차원 보기 위치도 같이 맞춰 둠(전환했을 때 같은 곳이 보이고, 기준 위치의 "지도 중심으로"도 같은 값을 씀)
      view2d.setCam(c.lat, c.lng, map.getZoom() + 1);
      if (gridAt && Math.hypot((c.lat - gridAt.lat) * 111, (c.lng - gridAt.lon) * 111 * Math.cos(rad(c.lat))) > 20) {
        const src = map.getSource('grid');
        if (src) src.setData(gridData(c.lat, c.lng));
      }
    });
    map.on('mousemove', e => {
      const c = document.getElementById('cursor-ll');
      if (c) c.textContent = `${e.lngLat.lat.toFixed(5)}° N · ${e.lngLat.lng.toFixed(5)}° E`;
      map.getCanvas().style.cursor = hitTest(e.point) ? 'pointer' : '';
    });
    map.on('click', e => { const id = hitTest(e.point); if (id) S.select(id); });
    syncZoomClass();
  }
  function syncZoomClass() {
    if (!labelsEl) return;
    // 2차원 보기의 확대 단계 기준과 같게 맞춤(MapLibre 확대 값 = Leaflet 확대 값 - 1)
    const z = map.getZoom() + 1;
    labelsEl.classList.toggle('zoom-far', z < 12.5);
    labelsEl.classList.toggle('zoom-mid', z < 14);
  }
  function refresh() { if (ready && mode === '3d') { layout(); map.triggerRepaint(); } }

  // ---------- 장면 만들기 ----------
  function dashTex(on, off) {
    const n = on + off, d = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255; d[i * 4 + 3] = i < on ? 255 : 0; }
    const t = new T.DataTexture(d, n, 1, T.RGBAFormat);
    t.wrapS = T.RepeatWrapping; t.magFilter = t.minFilter = T.NearestFilter; t.needsUpdate = true;
    return t;
  }
  function buildScene() {
    T = THREE;
    scene = new T.Scene();
    camera = new T.Camera();
    mvp = new T.Matrix4();
    // 장면 축: 동(x)·북(y)·위(z), 단위 m. 지도 투영(남쪽이 +)과의 남북 뒤집기는 그릴 때 투영 행렬에 넣음(renderFrame)
    root = new T.Group();
    scene.add(root);
    staticGroup = new T.Group();
    root.add(staticGroup);
    scene.add(new T.AmbientLight(0xffffff, 1.5));
    const sun = new T.DirectionalLight(0xffffff, 2.4);
    sun.position.set(-0.5, -0.6, 1); // 남서쪽 위에서 비춤
    scene.add(sun);

    const zUp = g => { g.rotateX(Math.PI / 2); return g; };
    const pole = new T.CylinderGeometry(1, 1, 1, 6); pole.rotateX(Math.PI / 2); pole.translate(0, 0, 0.5);
    GEO = {
      // 기체(단순한 eVTOL 모양): 앞 = +y(북), 오른쪽 = +x(동), 위 = +z. 단위 m
      fuse: new T.CapsuleGeometry(0.85, 4.2, 4, 10),
      tail: new T.CylinderGeometry(0.7, 0.2, 3.2, 8),
      cockpit: new T.SphereGeometry(0.62, 10, 8),
      wing: new T.BoxGeometry(SPAN, 1.25, 0.16),
      boom: new T.BoxGeometry(0.28, 5.6, 0.28),
      rotor: zUp(new T.CylinderGeometry(1.3, 1.3, 0.05, 20)),
      fin: new T.BoxGeometry(0.14, 1.2, 1.3),
      stab: new T.BoxGeometry(3.4, 0.75, 0.12),
      prop: new T.CylinderGeometry(0.95, 0.95, 0.05, 16),
      octa: new T.OctahedronGeometry(3.4),
      pole,
      disc: new T.CircleGeometry(1, 28),
      ring: new T.RingGeometry(0.8, 1, 32),
      box: new T.BoxGeometry(1, 1, 1),
      torus: new T.TorusGeometry(1, 0.24, 6, 20),
      sphere: new T.SphereGeometry(1, 10, 8),
    };
    MAT = {
      dark: new T.MeshLambertMaterial({ color: 0x0c1a20 }),
      shadow: new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      ribbon: new T.MeshBasicMaterial({ vertexColors: true, transparent: true, side: T.DoubleSide, depthWrite: false }),
      adsb: new T.MeshBasicMaterial({ color: COLORS.adsb, transparent: true, opacity: 0.9 }),
      tlm: new T.MeshBasicMaterial({ color: COLORS.tlm, transparent: true, opacity: 0.95 }),
      strip: (color, opacity, tex) => new T.MeshBasicMaterial({ color, transparent: true, opacity, side: T.DoubleSide, depthWrite: false, map: tex || null, alphaTest: tex ? 0.4 : 0 }),
      dash56: dashTex(5, 6), dash54: dashTex(5, 4), dash44: dashTex(4, 4),
    };
    buildStaticLabels();
  }

  function buildModel(body, rotor) {
    const g = new T.Group();
    const add = (geo, mat, x, y, z) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
    add(GEO.fuse, body, 0, 0.6, 0);
    add(GEO.tail, body, 0, -3.4, 0.1);
    add(GEO.cockpit, MAT.dark, 0, 2.3, 0.42).scale.set(1, 1.5, 0.7);
    add(GEO.wing, body, 0, 0.6, 0.8);
    add(GEO.boom, body, -3.3, 0.6, 0.72);
    add(GEO.boom, body, 3.3, 0.6, 0.72);
    add(GEO.fin, body, 0, -4.3, 0.75);
    add(GEO.stab, body, 0, -4.45, 1.42);
    const rotors = [[-3.3, 3.1], [-3.3, -1.9], [3.3, 3.1], [3.3, -1.9]].map(([x, y]) => add(GEO.rotor, rotor, x, y, 0.98));
    rotors.push(add(GEO.prop, rotor, 0, -5.02, 0.1));
    g.userData.rotors = rotors;
    return g;
  }

  function makeEntity(ac) {
    const e = { id: ac.id, replay: !!ac.replay, virtual: !!ac.virtual, pos: null, scr: null, box: null, shown: false };
    e.bodyMat = new T.MeshLambertMaterial({ color: 0xffffff });
    e.rotorMat = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, depthWrite: false, side: T.DoubleSide });
    e.lineMat = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false });
    e.ringMat = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    e.g = new T.Group();
    e.model = buildModel(e.bodyMat, e.rotorMat);
    e.nohdg = new T.Mesh(GEO.octa, e.bodyMat);
    e.g.add(e.model, e.nohdg);
    e.pole = new T.Mesh(GEO.pole, e.lineMat);
    e.shadow = new T.Mesh(GEO.disc, MAT.shadow);
    e.ring = new T.Mesh(GEO.ring, e.ringMat);
    e.ribbon = new T.Mesh(new T.BufferGeometry(), MAT.ribbon);
    e.ribbon.frustumCulled = false;
    e.ribbonCap = 0;
    e.adsb = new T.Mesh(GEO.box, MAT.adsb);
    e.tlm = new T.Mesh(GEO.torus, MAT.tlm);
    e.link = new T.Mesh(GEO.pole, MAT.adsb);
    e.objs = [e.g, e.pole, e.shadow, e.ring, e.ribbon, e.adsb, e.tlm, e.link];
    e.objs.forEach(o => { o.visible = false; root.add(o); });
    e.shadow.renderOrder = 1; e.ring.renderOrder = 2; e.ribbon.renderOrder = 3; e.pole.renderOrder = 4;

    const el = document.createElement('div');
    el.className = 'mk mk3';
    el.innerHTML = `<span class="mk3__ring"></span><div class="mk__label"><div class="mk__l1"><span class="mk__id">${F.esc(ac.id)}</span><span class="mk__st"></span></div><div class="mk__l2"></div></div>`;
    el.style.display = 'none';
    labelsEl.appendChild(el);
    e.el = el; e.lab = el.querySelector('.mk__label'); e.stEl = el.querySelector('.mk__st'); e.l2El = el.querySelector('.mk__l2');
    e.cls = ''; e.txt = ''; e.lw = 0; e.lh = 0;
    return e;
  }
  function dropEntity(e) {
    e.objs.forEach(o => root.remove(o));
    e.ribbon.geometry.dispose();
    [e.bodyMat, e.rotorMat, e.lineMat, e.ringMat].forEach(m => m.dispose());
    e.el.remove();
  }
  // 기체 목록이 바뀌면(제어 모드 수신) 3차원 표식을 더하거나 뺌
  function syncEntities() {
    if (acVer === M.acVersion && Object.keys(ents).length === M.AIRCRAFT.length) return;
    acVer = M.acVersion;
    const ids = new Set(M.AIRCRAFT.map(a => a.id));
    Object.keys(ents).forEach(id => { if (!ids.has(id)) { dropEntity(ents[id]); delete ents[id]; } });
    M.AIRCRAFT.forEach(ac => {
      const e = ents[ac.id];
      if (e && e.replay === !!ac.replay) return;
      if (e) dropEntity(e);
      ents[ac.id] = makeEntity(ac);
    });
  }

  // 띠 모양 메시: 점 배열(장면 좌표)을 따라 너비 2*hw인 띠를 만듦. period가 있으면 길이 방향 점선(무늬 반복 길이 m)
  function stripGeometry(pts, hw, period) {
    const n = pts.length;
    const pos = new Float32Array(n * 6), uv = new Float32Array(n * 4), idx = [];
    let d = 0, rx = 1, ry = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], p = pts[i];
      const tx = b.x - a.x, ty = b.y - a.y, tl = Math.hypot(tx, ty);
      if (tl > 1e-6) { rx = ty / tl; ry = -tx / tl; }
      if (i) d += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y, p.z - pts[i - 1].z);
      pos.set([p.x - rx * hw, p.y - ry * hw, p.z, p.x + rx * hw, p.y + ry * hw, p.z], i * 6);
      const u = period ? d / period : 0;
      uv.set([u, 0, u, 1], i * 4);
      if (i < n - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('uv', new T.BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  }
  // 경로점 사이를 잘게 나눈 3차원 선. 고도 값이 없으면 지면에, 고도가 지형보다 낮으면 지면에 붙임
  function pathPoints(lls, alts) {
    const out = [];
    const lift = mpp * 1.5;
    for (let i = 0; i < lls.length - 1; i++) {
      const a = lls[i], b = lls[i + 1];
      const lenM = Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * Math.cos(rad(a[0])));
      const n = Math.max(1, Math.min(80, Math.ceil(lenM / 150)));
      for (let k = i ? 1 : 0; k <= n; k++) {
        const f = k / n, lat = a[0] + (b[0] - a[0]) * f, lon = a[1] + (b[1] - a[1]) * f;
        const l = toLocal(lat, lon), g = sGround(lat, lon);
        const a0 = alts ? alts[i] : null, a1 = alts ? alts[i + 1] : null;
        const z = a0 == null || a1 == null ? g + lift : Math.max(zOf((a0 + (a1 - a0) * f) * FT, lat, lon), g + lift);
        out.push({ x: l.x, y: l.y, z, g, seg: i });
      }
    }
    return out;
  }
  function addStrip(pts, widthPx, color, opacity, tex, periodPx) {
    if (pts.length < 2) return;
    const m = new T.Mesh(stripGeometry(pts, mpp * widthPx / 2, tex ? mpp * periodPx : 0), MAT.strip(color, opacity, tex));
    m.renderOrder = 2;
    m.frustumCulled = false;
    staticGroup.add(m);
  }
  // 고정 표시(가상 예시 절차·공중대기 경로): 지형·확대 정도·선택 절차가 바뀌면 다시 만듦
  function rebuildStatic(selProc) {
    staticGroup.children.slice().forEach(m => { staticGroup.remove(m); m.geometry.dispose(); if (m.material.dispose) m.material.dispose(); });
    staticDirty = false;
    builtMpp = mpp;
    staticKey = selProc ? `${selProc.id}/${selProc.seg}` : '';
    const dotMat = new T.MeshBasicMaterial({ color: COLORS.proc, transparent: true, opacity: 0.8 });
    const dropMat = new T.MeshBasicMaterial({ color: COLORS.proc, transparent: true, opacity: 0.28, depthWrite: false });
    M.PROCS.forEach(p => {
      const alts = p.pts.map(pt => (pt[2] == null ? null : pt[2]));
      const active = selProc && selProc.id === p.id;
      // 구간마다 그림. 경로점 선회(호)를 넣은 기준 경로 조각(p.paths)이 있으면 그것으로, 없으면 경로점을 곧게 이음
      // 선택 기체의 절차: 현재 구간은 실선 강조, 나머지는 밝은 점선(2차원 보기와 같은 뜻)
      for (let i = 0; i < p.segCount; i++) {
        const pcs = p.paths && p.paths[i] && p.paths[i].length
          ? p.paths[i].map(pc => pathPoints(pc.map(q => [q[0], q[1]]), pc.map(q => q[2])))
          : [pathPoints([p.ll[i], p.ll[i + 1]], [alts[i], alts[i + 1]])];
        pcs.forEach(pts => {
          if (!active) addStrip(pts, 2, COLORS.proc, 0.6, MAT.dash56, 11);
          else if (i === selProc.seg) addStrip(pts, 3.5, COLORS.procSeg, 1, null, 0);
          else addStrip(pts, 2.5, COLORS.procActive, 0.9, MAT.dash54, 9);
        });
      }
      // 경로점: 작은 구와 지면까지의 가는 기둥(고도가 읽히도록)
      p.ll.slice(1, -1).forEach((ll, i) => {
        const l = toLocal(ll[0], ll[1]), g = sGround(ll[0], ll[1]);
        const a = alts[i + 1];
        const z = a == null ? g + mpp * 1.5 : Math.max(zOf(a * FT, ll[0], ll[1]), g + mpp * 1.5);
        const s = new T.Mesh(GEO.sphere, dotMat);
        s.position.set(l.x, l.y, z); s.scale.setScalar(mpp * 3);
        staticGroup.add(s);
        if (z - g > mpp * 4) {
          const d = new T.Mesh(GEO.pole, dropMat);
          d.position.set(l.x, l.y, g); d.scale.set(mpp * 0.6, mpp * 0.6, z - g);
          staticGroup.add(d);
        }
      });
    });
    // 공중대기 경로(가상): 대기 고도마다 한 층씩 그림
    (M.HOLDS || []).forEach(h => {
      const alts = (h.alts && h.alts.length ? h.alts : [h.alt]).filter(a => a != null);
      (alts.length ? alts : [null]).forEach(a => {
        addStrip(pathPoints(h.pattern, a == null ? null : h.pattern.map(() => a)), 2, COLORS.hold, 0.9, MAT.dash44, 8);
      });
    });
  }

  // 고정 표지(HTML): 절차 이름·공중대기 기점·보고점·버티포트. 2차원 보기와 같은 문구·모양을 씀
  function buildStaticLabels() {
    const add = (lat, lon, altFt, html, cls) => {
      const el = document.createElement('div');
      el.className = `s3 ${cls || ''}`;
      el.innerHTML = html;
      labelsEl.appendChild(el);
      statics.push({ el, lat, lon, altFt, av: -1, tv: -1, x: 0, y: 0, z: 0, sx: null, sy: null });
    };
    M.PROCS.forEach(p => {
      let li = 0, best = -1;
      for (let i = 0; i < p.segCount; i++) {
        const d = Math.hypot(p.pts[i + 1][0] - p.pts[i][0], p.pts[i + 1][1] - p.pts[i][1]);
        if (d > best) { best = d; li = i; }
      }
      const a0 = p.pts[li][2], a1 = p.pts[li + 1][2];
      add((p.ll[li][0] + p.ll[li + 1][0]) / 2, (p.ll[li][1] + p.ll[li + 1][1]) / 2, a0 == null || a1 == null ? null : (a0 + a1) / 2,
        `<div class="proc-label${p.gate ? ' proc-label--local' : ''}">${F.esc(p.id)} <i>가상</i></div>`);
    });
    (M.HOLDS || []).forEach(h => {
      const alts = (h.alts && h.alts.length ? h.alts : [h.alt]).filter(a => a != null).slice().sort((a, b) => a - b);
      add(h.ll[0], h.ll[1], alts.length ? alts[0] : null,
        `<div class="hold-fix s3__c14"><span class="hold-fix__mk"></span><span class="hold-fix__txt">${F.esc(h.id)} 공중대기 · ${alts.join('/')}ft</span></div>`);
    });
    (M.VFR_POINTS || []).forEach(p => add(p.ll[0], p.ll[1], null, `<div class="vrp s3__c14"><span class="vrp__mk"></span><span class="vrp__txt">${F.esc(p.id)}</span></div>`));
    (M.HOLD_AREAS || []).forEach(a => add(a.ll[0], a.ll[1], null, `<div class="hold-label">${F.esc(a.id)} 공중대기 <i>가상</i></div>`));
    M.VERTIPORTS.forEach(v => add(v.ll[0], v.ll[1], null, `<div class="vp-icon s3__c20"><div class="vp">H</div><div class="vp__label">${F.esc(v.name || v.id)} <i>가상</i></div></div>`));
  }

  // ---------- 리본 항적 ----------
  // 60초 항적 점을 고도 포함 3차원 띠로 만듦. 롤 값이 있으면 그만큼 비틀고, 꼬리 쪽으로 갈수록 투명해짐
  function buildRibbon(e, trail, hw, alpha) {
    const P = [];
    const lift = mpp * 1.5, minStep = Math.max(0.5, hw * 0.08);
    let last = null;
    for (let i = 0; i < trail.length; i++) {
      const p = trail[i], c = trailPt(p);
      const z = Math.max(p[3] == null ? c.g + lift : p[3] * FT * VERT_EXAG + c.d, c.g + lift);
      if (last && Math.hypot(c.x - last.x, c.y - last.y, z - last.z) < minStep && i < trail.length - 1) continue;
      last = { x: c.x, y: c.y, z, roll: p[4] == null ? 0 : rad(p[4]), t: p[0] };
      P.push(last);
    }
    const n = P.length;
    if (n < 2) { e.ribbon.visible = false; return; }
    if (n > e.ribbonCap) {
      const cap = Math.max(64, Math.ceil(n * 1.5));
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(T.DynamicDrawUsage));
      g.setAttribute('color', new T.BufferAttribute(new Float32Array(cap * 8), 4).setUsage(T.DynamicDrawUsage));
      const idx = [];
      for (let i = 0; i < cap - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
      g.setIndex(idx);
      e.ribbon.geometry.dispose();
      e.ribbon.geometry = g;
      e.ribbonCap = cap;
    }
    const g = e.ribbon.geometry, pos = g.attributes.position.array, col = g.attributes.color.array;
    const tHead = P[n - 1].t, span = C.TRAIL_SEC * 1000;
    let rx = 1, ry = 0;
    for (let i = 0; i < n; i++) {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], p = P[i];
      const tx = b.x - a.x, ty = b.y - a.y, tl = Math.hypot(tx, ty);
      if (tl > 1e-6) { rx = ty / tl; ry = -tx / tl; } // 진행 방향의 오른쪽(수평)
      const cr = Math.cos(p.roll), sr = Math.sin(p.roll); // 롤 +: 오른쪽 날개가 내려감
      const ox = rx * cr * hw, oy = ry * cr * hw, oz = -sr * hw;
      pos.set([p.x - ox, p.y - oy, p.z - oz, p.x + ox, p.y + oy, p.z + oz], i * 6);
      const f = Math.max(0, Math.min(1, 1 - (tHead - p.t) / span));
      const al = alpha * Math.pow(f, 1.3);
      col.set([0.92, 0.94, 0.95, al * 0.85, 0.92, 0.94, 0.95, al * 0.85], i * 8);
    }
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    g.setDrawRange(0, (n - 1) * 6);
    e.ribbon.visible = true;
  }

  // ---------- 표시 갱신 ----------
  function hideEntity(e) {
    e.objs.forEach(o => { o.visible = false; });
    if (e.shown) { e.el.style.display = 'none'; e.shown = false; }
    e.pos = null; e.scr = null; e.box = null;
  }
  // 기체 표지 문구(2차원 보기 map_view.js와 같은 내용)
  function labelInfo(ac, r, st, fresh) {
    const f = r.fused, sel = ac.id === S.selected;
    if (CTL) {
      const alt = f.alt_m == null ? '— m' : `${Math.round(f.alt_m)} m`;
      const gs = f.gs_ms == null ? '— m/s' : `${f.gs_ms.toFixed(1)} m/s`;
      return {
        cls: `mk mk3 mk--${st} mk--src-${ac.source}${ac.replay ? ' mk--replay' : ''}${sel ? ' is-selected' : ''}`,
        st: SRC[ac.source] ? SRC[ac.source].label : '',
        l2: `${alt} · ${gs}${r.ext && r.ext.udp_connected === false ? ' · UDP 끊김' : ''}`,
      };
    }
    const vs = f.vs_fpm;
    const trend = vs > 200 ? '↑' : vs < -200 ? '↓' : '';
    return {
      cls: `mk mk3 mk--${st}${ac.virtual ? ' mk--virtual' : ''}${sel ? ' is-selected' : ''}`,
      st: st === 'normal' ? '' : TMS.STATUS[st].label,
      l2: fresh
        ? `${Math.round(f.alt_ft)} ft${trend ? ` ${trend}` : ''} · ${Math.round(f.gs_kt)} kt${r.proc.hold ? ' · HOLD' : ''}`
        : `마지막 수신 ${F.time(r.t + 9 * 3600 * 1000, true)}`,
    };
  }
  const placeAt = (o, lat, lon, altFt, sc) => {
    const l = toLocal(lat, lon), g = ground(lat, lon);
    const z = Math.max(altFt == null ? g : zOf(altFt * FT, lat, lon), g + sc);
    o.position.set(l.x, l.y, z);
    return { x: l.x, y: l.y, z };
  };

  function layout() {
    metrics();
    layoutMpp = mpp;
    // 항적 점 지형 높이: 앞선 배치에서 모두 읽었으면 새 지형으로 넘어가고, 남았으면 이어서 읽음
    if (!trailStale) trailVer = terrainVer;
    trailStale = false; trailLeft = TRAIL_G_MAX;
    const sel = S.selected;
    const selRec = sel && S.recs[sel];
    const selProc = selRec && S.isFresh(sel) && selRec.proc && selRec.proc.id ? selRec.proc : null;
    const show = { proc: chk('lyr-proc'), trail: chk('lyr-trail'), raw: chk('lyr-raw'), virt: chk('lyr-virtual') };
    labelsEl.classList.toggle('hide-labels', !chk('lyr-label'));
    labelsEl.classList.toggle('hide-proc', !show.proc);

    staticGroup.visible = show.proc;
    if (show.proc && (staticDirty || staticKey !== (selProc ? `${selProc.id}/${selProc.seg}` : '') || Math.abs(mpp / builtMpp - 1) > 0.05)) rebuildStatic(selProc);

    M.AIRCRAFT.forEach(ac => {
      const e = ents[ac.id];
      if (!e) return;
      const r = S.recs[ac.id];
      const st = r ? S.displayStatus(ac.id) : 'nodata';
      const fresh = st !== 'nodata';
      // 제어 모드: 정보 없음이면 표식·항적을 숨김(위치 숨김). 가상기체 표시를 끄면 가상기체를 숨김(2차원 보기와 같음)
      if (!r || (CTL && !fresh) || (ac.virtual && !show.virt)) { hideEntity(e); return; }
      const f = r.fused;
      const l = toLocal(f.lat, f.lon), g = ground(f.lat, f.lon);
      const altM = CTL ? f.alt_m : (f.alt_ft == null ? null : f.alt_ft * FT);
      // 고도 값이 없으면 지면에 그림(표지에는 "—"로 표시됨). 지형보다 낮게 나오면 지면에 붙임
      const belly = kAc * 1.0;
      const z = Math.max(altM == null || (!CTL && f.ground) ? g : zOf(altM, f.lat, f.lon), g + belly);
      e.pos = { x: l.x, y: l.y, z };

      const color = colorOf(st);
      const isSel = ac.id === sel;
      const dim = !fresh ? 0.5 : ac.replay ? 0.62 : ac.virtual ? 0.55 : 1;
      e.bodyMat.color.set(color);
      e.bodyMat.opacity = dim;
      e.bodyMat.transparent = dim < 1;
      e.bodyMat.depthWrite = dim >= 1;
      e.rotorMat.color.set(color);
      e.rotorMat.opacity = 0.32 * dim;
      e.lineMat.color.set(color);
      e.lineMat.opacity = (isSel ? 1 : 0.75) * (fresh ? 1 : 0.5);
      e.ringMat.color.set(color);
      e.ringMat.opacity = fresh ? 0.85 : 0.4;

      // 자세: 기수(시계 방향)·피치(기수 올림 +)·롤(오른쪽 날개 내림 +). 값이 없으면 수평, 기수 값이 없으면 방향 없는 표식
      const noHdg = f.hdg == null;
      e.g.visible = true;
      e.model.visible = !noHdg;
      e.nohdg.visible = noHdg;
      e.model.userData.rotors.forEach(m => { m.visible = fresh; }); // 정보 없음: 로터 원판을 그리지 않음(현재 상태가 아님)
      e.g.position.set(l.x, l.y, z);
      e.g.rotation.set(rad(f.pitch || 0), rad(f.roll || 0), -rad(f.hdg || 0), 'ZXY');
      e.g.scale.setScalar(kAc);

      // 고도 기둥(기체 → 지면)과 지면 그림자
      const h = z - g;
      const pr = mpp * (isSel ? 1.5 : 0.9);
      e.pole.visible = h > mpp * 2;
      e.pole.position.set(l.x, l.y, g);
      e.pole.scale.set(pr, pr, Math.max(h, 0.01));
      const sr = kAc * SPAN * 0.3;
      e.shadow.visible = e.ring.visible = true;
      e.shadow.position.set(l.x, l.y, g + mpp * 1.2);
      e.shadow.scale.set(sr, sr, 1);
      e.ring.position.set(l.x, l.y, g + mpp * 1.4);
      e.ring.scale.set(sr * 1.15, sr * 1.15, 1);

      // 리본 항적
      if (show.trail) buildRibbon(e, S.trails[ac.id] || [], kAc * SPAN * 0.42, !fresh ? 0.2 : ac.replay ? 0.4 : 0.62);
      else e.ribbon.visible = false;

      // 원시 수신점(ADS-B·텔레메트리): 선택 기체이거나 위치 불일치일 때(2차원 보기와 같은 조건)
      const mismatch = !CTL && r.fusion && r.fusion.flag === 'mismatch';
      if (!CTL && show.raw && fresh && r.paths && r.paths.ADSB && (isSel || mismatch)) {
        const a = r.paths.ADSB;
        const t = Object.keys(r.paths).filter(k => k.startsWith('TELEMETRY/')).map(k => r.paths[k]).find(p => p.state === 'ok');
        const pa = placeAt(e.adsb, a.lat, a.lon, a.alt_ft, mpp * 4);
        e.adsb.scale.setScalar(mpp * 7);
        e.adsb.visible = true;
        e.tlm.visible = !!t;
        if (t) { placeAt(e.tlm, t.lat, t.lon, t.alt_ft, mpp * 4); e.tlm.scale.setScalar(mpp * 6); }
        e.link.visible = mismatch;
        if (mismatch) {
          const d = new T.Vector3(l.x - pa.x, l.y - pa.y, z - pa.z), len = d.length();
          e.link.position.set(pa.x, pa.y, pa.z);
          e.link.scale.set(mpp * 0.9, mpp * 0.9, Math.max(len, 0.01));
          if (len > 1e-6) e.link.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), d.divideScalar(len));
        }
      } else { e.adsb.visible = e.tlm.visible = e.link.visible = false; }

      // 표지(HTML)
      const info = labelInfo(ac, r, st, fresh);
      if (e.cls !== info.cls) { e.el.className = info.cls; e.cls = info.cls; e.lw = 0; }
      const txt = `${info.st}|${info.l2}`;
      if (e.txt !== txt) { e.stEl.textContent = info.st; e.l2El.textContent = info.l2; e.txt = txt; e.lw = 0; }
      if (!e.shown) { e.el.style.display = ''; e.shown = true; }
      e.sel = isSel;
    });
  }

  // 한 장면 그리기(MapLibre가 지도를 그릴 때마다 부름)
  function renderFrame(args) {
    if (renderFailed || !ready) return;
    try {
      const c = map.getCenter();
      sgStep();
      if (Math.hypot((c.lat - anchor.lat) * 111320, (c.lng - anchor.lon) * 111320 * Math.cos(rad(c.lat))) > REANCHOR_M) { setAnchor(c.lat, c.lng); layout(); }
      else {
        // 확대 정도가 바뀌면 화면 크기 기준 요소(기체 크기·선 굵기·리본 폭)를 다시 맞춤
        metrics();
        if (Math.abs(mpp / layoutMpp - 1) > 0.02 || trailStale) layout();
      }
      // 지도 투영 행렬(위·경도 메르카토르 좌표 → 화면)에 장면 좌표(기준점 기준 m) 변환을 곱함. 높이 축척은 지도 중심 위도 기준
      const sc = 1 / (40075016.686 * Math.cos(rad(c.lat)));
      const lm = new T.Matrix4().makeTranslation(anchor.mx, anchor.my, 0).scale(new T.Vector3(anchor.s, -anchor.s, sc));
      camera.projectionMatrix.fromArray(args.defaultProjectionData.mainMatrix).multiply(lm);
      mvp.copy(camera.projectionMatrix);
      const cv = map.getCanvas();
      viewW = cv.clientWidth || 1; viewH = cv.clientHeight || 1;
      renderer.resetState();
      renderer.setViewport(0, 0, cv.width, cv.height);
      renderer.render(scene, camera);
      placeLabels();
    } catch (err) {
      renderFailed = true;
      console.error('map3d render:', err);
      TMS.panels.toast('3차원 보기를 그리지 못함. 2차원 보기로 돌아감.');
      setTimeout(() => setMode('2d'), 0);
    }
  }

  // 표지 위치: 기체의 화면 위치에 붙이고, 겹치면 아래로 비켜 놓음(2차원 보기와 같은 방식)
  // 표지는 기체 모형(화면에 그려진 크기)과 선택 고리 바깥에 LBL_GAP만큼 띄워 놓음. 가까이 볼수록 모형이 커지므로 그만큼 더 띄움
  const LBL_GAP = 10, LBL_RING = 23;
  function placeLabels() {
    const placed = [];
    const items = [];
    // 화면 오른쪽 방향(동·북 성분)으로 모형 반지름만큼 떨어진 점을 화면에 옮겨, 그 기체가 화면에서 차지하는 반지름(px)을 구함
    const br = rad(map.getBearing()), rx = Math.cos(br), ry = -Math.sin(br), rm = kAc * SPAN / 2;
    M.AIRCRAFT.forEach(ac => {
      const e = ents[ac.id];
      if (!e || !e.pos) return;
      const p = project(e.pos.x, e.pos.y, e.pos.z);
      const vis = !!p && p.x > -60 && p.y > -60 && p.x < viewW + 60 && p.y < viewH + 60;
      e.scr = vis ? p : null;
      e.box = null;
      if (!vis) { if (e.shown) { e.el.style.display = 'none'; e.shown = false; } return; }
      if (!e.shown) { e.el.style.display = ''; e.shown = true; }
      e.el.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`;
      if (!e.lw) { e.lw = e.lab.offsetWidth; e.lh = e.lab.offsetHeight; }
      const q = project(e.pos.x + rx * rm, e.pos.y + ry * rm, e.pos.z);
      const dx = Math.round(Math.max(q ? Math.hypot(q.x - p.x, q.y - p.y) : 0, LBL_RING) + LBL_GAP);
      if (e.dx !== dx) { e.dx = dx; e.lab.style.setProperty('--dx', `${dx}px`); }
      if (e.lw) items.push(e);
    });
    items.sort((a, b) => (b.sel - a.sel) || a.scr.y - b.scr.y || a.scr.x - b.scr.x).forEach(e => {
      let dy = 0;
      for (let k = 0; k < 10; k++) {
        const box = { x: e.scr.x + e.dx, y: e.scr.y - 16 + dy, w: e.lw, h: e.lh };
        const hit = placed.some(b => box.x < b.x + b.w + 4 && b.x < box.x + box.w + 4 && box.y < b.y + b.h + 2 && b.y < box.y + box.h + 2);
        if (!hit) { placed.push(box); e.box = box; break; }
        dy += e.lh + 4;
      }
      if (e.dy !== dy) {
        e.dy = dy;
        e.lab.style.top = `${dy - 16}px`;
        e.lab.style.setProperty('--dy', `${dy}px`);
        e.lab.classList.toggle('is-shifted', dy > 0);
      }
    });
    statics.forEach(s => {
      if (s.av !== anchorVer || s.tv !== terrainVer) {
        const l = toLocal(s.lat, s.lon), g = ground(s.lat, s.lon);
        s.x = l.x; s.y = l.y; s.z = s.altFt == null ? g : Math.max(zOf(s.altFt * FT, s.lat, s.lon), g);
        s.av = anchorVer; s.tv = terrainVer;
      }
      const p = project(s.x, s.y, s.z);
      const vis = !!p && p.x > -200 && p.y > -40 && p.x < viewW + 40 && p.y < viewH + 40;
      if (!vis) { if (s.sx !== null) { s.el.style.display = 'none'; s.sx = null; } return; }
      if (s.sx === null) s.el.style.display = '';
      const sx = Math.round(p.x), sy = Math.round(p.y);
      if (sx !== s.sx || sy !== s.sy) { s.el.style.transform = `translate(${sx}px,${sy}px)`; s.sx = sx; s.sy = sy; }
    });
  }
  // 누른 곳의 기체 찾기: 기체 표식 근처 또는 표지 위
  function hitTest(pt) {
    let best = null, bd = 24, onLabel = null;
    const labelsOn = chk('lyr-label');
    M.AIRCRAFT.forEach(ac => {
      const e = ents[ac.id];
      if (!e || !e.scr) return;
      const d = Math.hypot(pt.x - e.scr.x, pt.y - e.scr.y);
      if (d < bd) { bd = d; best = ac.id; }
      const b = e.box;
      if (b && (labelsOn || e.sel) && pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) onLabel = ac.id;
    });
    return best || onLabel;
  }

  // 처음 위치: 2차원 보기와 같은 범위(가상 절차·버티포트 전체, 제어 모드는 받은 항적)에 맞추고 기울기·방향을 되돌림
  function fit3d(animate) {
    const base = { pitch: PITCH0, bearing: 0 };
    let pts;
    if (CTL) {
      pts = M.AIRCRAFT.map(a => S.recs[a.id]).filter(r => r && S.isFresh(r.id)).map(r => [r.fused.lon, r.fused.lat]);
      if (!pts.length) { map.jumpTo({ center: [C.MAP_CENTER[1], C.MAP_CENTER[0]], zoom: C.MAP_ZOOM - 1, ...base }); return; }
      if (pts.length === 1) { map.jumpTo({ center: pts[0], zoom: 12, ...base }); return; }
    } else {
      pts = [C.MAP_CENTER].concat(...M.PROCS.map(p => p.ll), M.VERTIPORTS.map(v => v.ll)).map(ll => [ll[1], ll[0]]);
    }
    const b = new maplibregl.LngLatBounds(pts[0], pts[0]);
    pts.forEach(p => b.extend(p));
    const pad = Math.round(Math.min(90, Math.min(viewW, viewH) / 7));
    map.fitBounds(b, { padding: pad, maxZoom: 13, duration: animate ? 500 : 0, ...base });
  }

  // 기체가 화면 가운데에 오게 하는 지도 중심: 기울여 보면 높이 있는 기체는 지면 위치보다 위쪽에 보이므로,
  // 지면 위 높이 × tan(기울기)만큼 보는 방향으로 중심을 옮김
  function centerFor(r) {
    const f = r.fused;
    const g = ground(f.lat, f.lon);
    const altM = CTL ? f.alt_m : (f.alt_ft == null ? null : f.alt_ft * FT);
    const h = altM == null ? 0 : Math.max(0, zOf(altM, f.lat, f.lon) - g);
    const d = h * Math.tan(rad(Math.min(map.getPitch(), 80))), b = rad(map.getBearing());
    return [f.lon + d * Math.sin(b) / (111320 * Math.cos(rad(f.lat))), f.lat + d * Math.cos(b) / 111320];
  }

  function update() {
    if (!ready) return;
    syncEntities();
    if (CTL && !userMoved) {
      const key = M.AIRCRAFT.filter(a => S.isFresh(a.id)).map(a => a.id).sort().join(',');
      if (key && key !== fitKey && !key.split(',').every(id => fitKey.split(',').includes(id))) fit3d(false);
      if (key) fitKey = key;
    }
    const sel = S.selected, selRec = sel && S.recs[sel];
    if (S.follow && selRec && S.isFresh(sel)) map.jumpTo({ center: centerFor(selRec) });
    layout();
    const fol = document.getElementById('btn-follow');
    if (fol) fol.classList.toggle('is-on', S.follow);
    map.triggerRepaint();
  }

  // ---------- 2차원·3차원 전환 ----------
  function syncUrl() {
    const p = new URLSearchParams(location.search);
    if (mode === '3d') { if (p.get('view') !== '3d') p.set('map', '3d'); }
    else { p.delete('map'); if (p.get('view') === '3d') p.delete('view'); }
    const qs = p.toString();
    try { history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`); } catch (e) { /* 파일로 연 경우 등: 주소는 그대로 둠 */ }
  }
  function markMode() {
    document.body.classList.toggle('map-3d', mode === '3d');
    segBtns.forEach(b => { const on = b.dataset.mode === mode; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  }
  function show2d() {
    mode = '2d';
    openViews(false);
    if (el3d) el3d.hidden = true;
    el2d.hidden = false;
    view2d.ensure(el2d);
    if (map) { const c = map.getCenter(); view2d.setCam(c.lat, c.lng, map.getZoom() + 1); }
    markMode();
    syncUrl();
    view2d.update();
  }
  function show3d() {
    el3d.hidden = false;
    el2d.hidden = true;
    try {
      if (!map) init3d();
      else { const c = view2d.cam(); map.resize(); map.jumpTo({ center: [c.lng, c.lat], zoom: Math.max(8, c.zoom - 1) }); }
    } catch (err) {
      console.error('map3d init:', err);
      el3d.hidden = true; el2d.hidden = false;
      if (map && !ready) { try { map.remove(); } catch (e) { /* 만들다 만 지도 정리 실패는 무시 */ } map = null; }
      TMS.panels.toast('3차원 보기를 열지 못함(WebGL 필요). 2차원 보기로 표시함.');
      markMode();
      return;
    }
    mode = '3d';
    chosen = view2d.chosenBasemap ? view2d.chosenBasemap() : chosen;
    applyBasemap(chosen);
    markMode();
    syncUrl();
    update();
  }
  function setMode(m) {
    if (m === mode || switching) return;
    if (m !== '3d') { show2d(); return; }
    switching = true;
    if (btn3d) btn3d.classList.add('is-busy');
    loadLibs().then(() => { switching = false; if (btn3d) btn3d.classList.remove('is-busy'); show3d(); }, () => {
      switching = false;
      if (btn3d) btn3d.classList.remove('is-busy');
      TMS.panels.toast('3차원 보기 라이브러리를 불러오지 못함. 2차원 보기로 표시함.');
    });
  }
  // ---------- 보기 프리셋(3차원 시점 저장·불러오기) ----------
  // 지도 중심·확대·기울기·방향을 이름 붙여 이 브라우저(localStorage)에 저장함. 개수 제한 없음.
  // 같은 이름으로 저장하면 그 프리셋을 지금 보기로 바꿈
  // 지역(기준 위치)마다 따로 저장함(2026-12-06): { 지역: [프리셋, ...] }. 기준 위치를 바꾸면 화면을 다시 불러오므로 지역은 불러올 때 한 번 정함.
  // 목록에 있는 기준 위치는 그 이름(seongsan 등), 직접 입력한 위치는 좌표(소수 5자리)로 가름
  const VIEWS_KEY = 'aamtms.map3d.views.v2', VIEWS_KEY_OLD = 'aamtms.map3d.views.v1';
  const VIEW_REGION = TMS.LOCATION_PRESETS[TMS.LOCATION.key] ? TMS.LOCATION.key : `ll:${TMS.LOCATION.ll[0].toFixed(5)},${TMS.LOCATION.ll[1].toFixed(5)}`;
  let views = [], viewFly = null;   // views: 지금 지역의 프리셋. viewFly: 지금 프리셋으로 날아가는 중인 이동(없으면 null)
  const isNum = v => typeof v === 'number' && isFinite(v);
  const validView = v => !!v && typeof v.name === 'string' && !!v.name && [v.lat, v.lng, v.zoom, v.pitch, v.bearing].every(isNum);
  // 지역을 나누기 전에 저장한 목록(v1)은 프리셋마다 지도 중심이 가장 가까운 기준 위치의 지역으로 한 번 옮김. 옛 목록은 지우지 않고 둠
  function splitOldViews() {
    let old = [];
    try { const d = JSON.parse(localStorage.getItem(VIEWS_KEY_OLD) || '[]'); if (Array.isArray(d)) old = d.filter(validView); } catch (e) { return {}; }
    const spots = Object.entries(TMS.LOCATION_PRESETS).map(([k, p]) => [k, p.ll]);
    if (!TMS.LOCATION_PRESETS[VIEW_REGION]) spots.push([VIEW_REGION, TMS.LOCATION.ll]);
    const all = {};
    old.forEach(v => {
      const far = ll => Math.hypot(ll[0] - v.lat, (ll[1] - v.lng) * Math.cos(rad(v.lat)));
      const k = spots.reduce((a, b) => (far(b[1]) < far(a[1]) ? b : a))[0];
      (all[k] = all[k] || []).push(v);
    });
    return all;
  }
  // 저장된 모든 지역의 목록을 읽음. 아직 지역별 저장이 없으면 옛 목록을 나눠 옮김
  function readViews() {
    let raw = null;
    try { raw = localStorage.getItem(VIEWS_KEY); } catch (e) { return {}; }
    if (raw === null) {
      const all = splitOldViews();
      try { localStorage.setItem(VIEWS_KEY, JSON.stringify(all)); } catch (e) { /* 저장 불가 시 이번 화면에서만 씀 */ }
      return all;
    }
    try { const d = JSON.parse(raw); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch (e) { return {}; }
  }
  function loadViews() {
    const d = readViews()[VIEW_REGION];
    views = Array.isArray(d) ? d.filter(validView) : [];
  }
  // 저장할 때는 저장소를 다시 읽어 지금 지역 칸만 바꿈(다른 지역을 연 창이 저장한 것을 덮어쓰지 않게)
  function storeViews() {
    try {
      const all = readViews();
      if (views.length) all[VIEW_REGION] = views; else delete all[VIEW_REGION];
      localStorage.setItem(VIEWS_KEY, JSON.stringify(all));
      return true;
    } catch (e) { TMS.panels.toast('보기 프리셋을 저장하지 못함(브라우저 저장소 사용 불가)'); return false; }
  }
  function currentView(name) {
    const c = map.getCenter();
    return { name, lat: c.lat, lng: c.lng, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
  }
  // 지금 시점이 프리셋과 같은지(불러온 프리셋을 목록에 표시하는 데 씀)
  function sameView(v) {
    if (!map) return false;
    const c = map.getCenter();
    const db = Math.abs(((map.getBearing() - v.bearing + 540) % 360) - 180);
    return Math.abs(c.lat - v.lat) < 1e-6 && Math.abs(c.lng - v.lng) < 1e-6 && Math.abs(map.getZoom() - v.zoom) < 1e-3 && Math.abs(map.getPitch() - v.pitch) < 1e-2 && db < 1e-2;
  }
  // 프리셋으로 이동: 멀리 갈수록 높이 떴다가 내려앉는 비행 경로로 가고, 출발과 도착은 천천히 움직임
  const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  // 이동 시간(ms): 거리(화면 몇 장인지)·확대 차이·방향 차이·기울기 차이가 클수록 길게
  function flyMs(v) {
    const a = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter()), b = maplibregl.MercatorCoordinate.fromLngLat([v.lng, v.lat]);
    const box = map.getContainer(), z0 = map.getZoom();
    const screens = Math.hypot(b.x - a.x, b.y - a.y) * 512 * Math.pow(2, Math.min(z0, v.zoom)) / Math.max(box.clientWidth, box.clientHeight, 1);
    const db = Math.abs(((v.bearing - map.getBearing() + 540) % 360) - 180), dp = Math.abs(v.pitch - map.getPitch());
    return Math.max(900, Math.min(3200, 700 + 450 * Math.log2(1 + screens) + 220 * Math.abs(v.zoom - z0) + 5 * db + 6 * dp));
  }
  function goView(v) {
    if (S.follow) S.setFollow(false);
    userMoved = true;
    if (sameView(v)) { map.stop(); viewFly = null; markViews(); return; }
    const to = { center: [v.lng, v.lat], zoom: v.zoom, pitch: v.pitch, bearing: v.bearing };
    const fly = viewFly = { v, to, arrived: false };
    // essential: 사용자가 직접 고른 이동이므로 "동작 줄이기" 설정에서도 움직임을 보여 줌
    map.flyTo({ ...to, duration: flyMs(v), easing: t => { if (t >= 1) fly.arrived = true; return easeInOut(t); }, essential: true }, { viewFly: fly });
  }
  // 끝까지 날아가 도착했을 때만 저장한 값에 정확히 맞춤(지형 높이 때문에 확대 값이 조금 다를 수 있음).
  // 가는 도중에 사용자가 지도를 움직였거나 다른 프리셋을 골랐으면 맞추지 않음
  function landView(e) {
    const fly = e && e.viewFly;
    if (!fly || fly !== viewFly) return;
    viewFly = null;
    if (fly.arrived && !sameView(fly.v)) map.jumpTo(fly.to);
  }
  function markViews() {
    document.querySelectorAll('#view-list .view-row').forEach(row => row.classList.toggle('is-on', sameView(views[+row.dataset.i] || {})));
  }
  const ICON_SET = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 2.6v2.6h-2.6"/></svg>';
  const ICON_DEL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  function renderViews() {
    const box = document.getElementById('view-list');
    if (!box) return;
    box.textContent = '';
    views.forEach((v, i) => {
      const row = document.createElement('div');
      row.className = 'view-row';
      row.dataset.i = i;
      const go = document.createElement('button');
      go.type = 'button'; go.className = 'view-row__go'; go.dataset.act = 'go';
      go.setAttribute('translate', 'no');           // 사용자가 적은 이름은 번역하지 않음
      // 숫자키 번호(1~9, 0은 열째). 열한째부터는 번호가 없음
      const key = document.createElement('span');
      key.className = 'view-row__key';
      key.textContent = i < 9 ? String(i + 1) : i === 9 ? '0' : '';
      go.append(key, document.createTextNode(v.name)); go.title = v.name;
      const set = document.createElement('button');
      set.type = 'button'; set.className = 'view-row__act'; set.dataset.act = 'set'; set.title = '현재 보기로 바꾸기'; set.innerHTML = ICON_SET;
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'view-row__act'; del.dataset.act = 'del'; del.title = '프리셋 삭제'; del.innerHTML = ICON_DEL;
      row.append(go, set, del);
      box.appendChild(row);
    });
    markViews();
  }
  function saveView() {
    if (mode !== '3d' || !map) return;   // 시점 값은 지도 그림이 다 뜨기 전에도 읽고 바꿀 수 있음
    const inp = document.getElementById('view-name');
    let name = inp ? inp.value.trim() : '';
    if (!name) {
      // 이름을 비워 두면 "보기 N"(영어 화면은 "View N")으로 붙임
      const base = TMS.i18n.lang === 'en' ? 'View ' : '보기 ';
      let n = views.length + 1;
      while (views.some(v => v.name === base + n)) n++;
      name = base + n;
    }
    const v = currentView(name);
    const at = views.findIndex(x => x.name === name);
    if (at >= 0) views[at] = v; else views.push(v);
    if (!storeViews()) { loadViews(); renderViews(); return; }
    if (inp) inp.value = '';
    renderViews();
  }
  function openViews(open) {
    const p = document.getElementById('view-panel'), b = document.getElementById('btn-views');
    if (!p || !b) return;
    p.classList.toggle('is-open', open);
    b.classList.toggle('is-on', open);
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      // 배경·표시 패널과 같은 자리에 뜨므로 하나만 엶
      const lp = document.getElementById('layer-panel'), lb = document.getElementById('btn-layers');
      if (lp) lp.classList.remove('is-open');
      if (lb) lb.classList.remove('is-on');
      openDev(false);
      renderViews();
    }
  }
  // 끌어서 순서 바꾸기(마우스·펜): 줄을 4px 넘게 끌면 옮기기 시작하고, 놓은 자리로 순서를 바꿔 저장함. Esc를 누르면 그만둠.
  // 끄는 동안 다른 줄은 한 칸씩 비켜 놓을 자리를 보여 주고, 창 위·아래 끝에 가까이 가면 목록을 넘김.
  // 손가락으로는 목록을 밀어 넘기는 데 쓰므로 듣지 않음. 숫자키·장치 단추 번호는 바뀐 순서를 따름
  let skipClick = false;   // 끌고 난 바로 뒤의 누름은 "이동"으로 듣지 않음
  function bindViewSort(panel) {
    const list = document.getElementById('view-list');
    if (!list) return;
    const START = 4, EDGE = 28, SCROLL_MAX = 12;
    let drag = null, raf = 0;
    const place = () => {
      const d = drag, dy = d.y - d.y0 + (panel.scrollTop - d.s0);
      const off = Math.max(-d.from * d.step, Math.min((d.rows.length - 1 - d.from) * d.step, dy));
      d.to = d.from + Math.round(off / d.step);
      d.rows.forEach((row, i) => {
        const shift = i === d.from ? off : (i > d.from && i <= d.to) ? -d.step : (i < d.from && i >= d.to) ? d.step : 0;
        row.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const scroll = () => {
      raf = 0;
      if (!drag || !drag.on) return;
      const b = panel.getBoundingClientRect();
      const v = drag.y < b.top + EDGE ? drag.y - (b.top + EDGE) : drag.y > b.bottom - EDGE ? drag.y - (b.bottom - EDGE) : 0;
      if (v) { const s = panel.scrollTop; panel.scrollTop += Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, v * 0.4)); if (panel.scrollTop !== s) place(); }
      raf = requestAnimationFrame(scroll);
    };
    const end = commit => {
      const d = drag;
      if (!d) return;
      drag = null;
      cancelAnimationFrame(raf); raf = 0;
      if (!d.on) return;
      try { list.releasePointerCapture(d.id); } catch (e) { /* 이미 풀림 */ }
      list.classList.remove('is-sorting');
      skipClick = true; setTimeout(() => { skipClick = false; }, 0);
      if (commit && d.to !== d.from) { views.splice(d.to, 0, views.splice(d.from, 1)[0]); if (!storeViews()) loadViews(); }
      renderViews();
    };
    list.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.pointerType === 'touch' || (drag && drag.on)) return;
      const row = e.target.closest('.view-row');
      drag = null;
      if (!row || e.target.closest('.view-row__act')) return;
      const rows = Array.from(list.querySelectorAll('.view-row')), from = rows.indexOf(row);
      if (rows.length < 2) return;
      drag = { id: e.pointerId, from, to: from, rows, y0: e.clientY, y: e.clientY, s0: panel.scrollTop, step: rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top, on: false };
    });
    list.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!(e.buttons & 1)) { end(false); return; }   // 목록 밖에서 단추를 뗀 경우
      drag.y = e.clientY;
      if (!drag.on) {
        if (Math.abs(drag.y - drag.y0) < START) return;
        drag.on = true;
        try { list.setPointerCapture(drag.id); } catch (err) { /* 잡지 못해도 목록 안에서는 움직임 */ }
        list.classList.add('is-sorting');
        drag.rows[drag.from].classList.add('is-drag');
        raf = requestAnimationFrame(scroll);
      }
      place();
    });
    list.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.id) end(true); });
    list.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.id) end(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && drag && drag.on) { e.preventDefault(); end(false); } });
  }
  function bindViews() {
    loadViews();
    const p = document.getElementById('view-panel'), b = document.getElementById('btn-views');
    if (!p || !b) return;
    b.addEventListener('click', () => openViews(!p.classList.contains('is-open')));
    const lb = document.getElementById('btn-layers');
    if (lb) lb.addEventListener('click', () => openViews(false));
    document.getElementById('view-save').addEventListener('click', saveView);
    document.getElementById('view-name').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveView(); } });
    document.getElementById('view-list').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]'), row = e.target.closest('.view-row');
      if (skipClick || !btn || !row || mode !== '3d' || !map) return;
      const i = +row.dataset.i, v = views[i];
      if (!v) return;
      if (btn.dataset.act === 'go') goView(v);
      else if (btn.dataset.act === 'set') { views[i] = currentView(v.name); if (!storeViews()) loadViews(); renderViews(); }
      else if (btn.dataset.act === 'del') { views.splice(i, 1); if (!storeViews()) loadViews(); renderViews(); }
    });
    bindViewSort(p);
    // 숫자키: 1~9는 목록의 첫째~아홉째, 0은 열째 프리셋으로 이동. 글자를 적는 중이거나 3차원 지도가 보이지 않으면 듣지 않음
    document.addEventListener('keydown', e => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key.length !== 1 || e.key < '0' || e.key > '9') return;
      if (mode !== '3d' || !map || !el3d || !el3d.offsetParent || document.querySelector('.modal:not([hidden])')) return;
      const v = views[e.key === '0' ? 9 : +e.key - 1];
      if (!v) return;
      e.preventDefault();
      goView(v);
    });
  }

  // ---------- 3D 마우스(3Dconnexion SpaceMouse) ----------
  // 장치 값은 js/spacemouse.js가 받은 그대로 넘김. 여기서는 그 값으로 3차원 지도의 시점을 움직임(시점이 움직이는 방식):
  // 오른쪽·앞으로 밀기 = 그쪽으로 이동, 비틀기 = 방향 돌리기, 뒤로 기울이기 = 기울기 키움, 들기 = 멀어짐(축소), 누르기 = 가까워짐(확대)
  // 장치의 단추 N은 보기 프리셋 N번으로 이동. 속도·반대로 설정은 이 브라우저(localStorage)에만 저장
  const SPM_KEY = 'aamtms.map3d.spacemouse.v1';
  // 끝까지 밀었을 때의 빠르기(속도 1배 기준): 초당 화면 높이 1장, 방향 90도, 기울기 50도, 확대 1.6단계
  // DEAD: 이보다 작은 값은 0으로 봄(손을 뗐을 때의 떨림). TAKE: 프리셋으로 가는 중에는 이만큼 밀어야 넘겨받음(단추를 누를 때 생기는 흔들림은 넘김)
  // IDLE_MS: 이 시간 동안 값이 오지 않으면 멈춤(장치가 끊겼을 때 계속 움직이지 않게)
  const SPM = { DEAD: 0.06, TAKE: 0.25, PAN: 1.0, TURN: 90, TILT: 50, ZOOM: 1.6, IDLE_MS: 700, MIN: 0.2, MAX: 3 };
  const spm = { move: 1, turn: 1, zoom: 1, invMove: false, invTurn: false, invTilt: false, invZoom: false };
  let spmAx = null, spmAt = 0, spmRaf = 0, spmLast = 0, spmDown = [];
  // 작은 값은 더 작게(살짝 밀면 천천히, 끝까지 밀면 빠르게)
  const spmCurve = v => { const a = Math.abs(v); if (a <= SPM.DEAD) return 0; const n = (a - SPM.DEAD) / (1 - SPM.DEAD); return Math.sign(v) * n * n; };
  const spmUsable = () => mode === '3d' && !!map && !!el3d && !!el3d.offsetParent && !document.querySelector('.modal:not([hidden])');
  function spmInput(ax, buttons) {
    const fresh = buttons.filter(b => !spmDown.includes(b));
    spmDown = buttons;
    if (!spmUsable()) { spmAx = null; return; }
    fresh.forEach(b => { const v = views[b - 1]; if (v) goView(v); });
    spmAx = ax; spmAt = performance.now();
    if (!spmRaf) { spmLast = 0; spmRaf = requestAnimationFrame(spmFrame); }
  }
  function spmFrame(t) {
    spmRaf = 0;
    const ax = spmAx;
    if (!ax || !spmUsable()) return;
    if (performance.now() - spmAt > SPM.IDLE_MS) { spmAx = null; return; }
    const sgn = on => (on ? -1 : 1);
    const right = spmCurve(ax.x) * spm.move * sgn(spm.invMove), fwd = spmCurve(-ax.y) * spm.move * sgn(spm.invMove);
    const up = spmCurve(-ax.z) * spm.zoom * sgn(spm.invZoom), yaw = spmCurve(ax.rz) * spm.turn * sgn(spm.invTurn), tilt = spmCurve(ax.rx) * spm.turn * sgn(spm.invTilt);
    if (!right && !fwd && !up && !yaw && !tilt) return;                       // 가운데로 돌아옴: 다음 값이 올 때까지 쉼
    if (viewFly && Math.max(...Object.values(ax).map(Math.abs)) < SPM.TAKE) { spmRaf = requestAnimationFrame(spmFrame); return; }
    const dt = spmLast ? Math.min(0.1, (t - spmLast) / 1000) : 1 / 60;
    spmLast = t;
    if (S.follow) S.setFollow(false);
    userMoved = true;
    const c = map.getCenter(), z = map.getZoom(), b = rad(map.getBearing()), k = Math.cos(rad(c.lat));
    // 화면 높이를 기준으로 한 이동 거리(m): 가까이 보면 조금, 멀리 보면 많이 움직임
    const d = 40075016.686 * k / (512 * Math.pow(2, z)) * map.getContainer().clientHeight * SPM.PAN * dt;
    const east = (right * Math.cos(b) + fwd * Math.sin(b)) * d, north = (-right * Math.sin(b) + fwd * Math.cos(b)) * d;
    map.jumpTo({
      center: [c.lng + east / (111320 * Math.max(0.01, k)), Math.max(-85, Math.min(85, c.lat + north / 110540))],
      bearing: map.getBearing() + yaw * SPM.TURN * dt,
      pitch: Math.max(0, Math.min(map.getMaxPitch(), map.getPitch() + tilt * SPM.TILT * dt)),
      zoom: Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z - up * SPM.ZOOM * dt)),
    });
    spmRaf = requestAnimationFrame(spmFrame);
  }
  function spmSync() {
    const SM = TMS.spacemouse, on = SM.connected();
    const b = document.getElementById('btn-dev'), n = document.getElementById('spm-name'), c = document.getElementById('spm-connect');
    if (b) b.classList.toggle('is-linked-spm', on);
    if (n) {
      // 장치 이름은 번역하지 않음
      if (on) n.setAttribute('translate', 'no'); else n.removeAttribute('translate');
      n.textContent = on ? SM.name() : '연결 안 됨';
      n.title = on ? SM.name() : '';
    }
    if (c) c.textContent = on ? '끊기' : '연결';
    if (!on) { spmAx = null; spmDown = []; }
  }
  function openDev(open) {
    const p = document.getElementById('dev-panel'), b = document.getElementById('btn-dev');
    if (!p || !b) return;
    p.classList.toggle('is-open', open);
    b.classList.toggle('is-on', open);
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      b.classList.remove('is-hint');
      // 다른 패널과 같은 자리에 뜨므로 하나만 엶
      openViews(false);
      const lp = document.getElementById('layer-panel'), lb = document.getElementById('btn-layers');
      if (lp) lp.classList.remove('is-open');
      if (lb) lb.classList.remove('is-on');
    }
  }
  function bind3dMouse() {
    const SM = TMS.spacemouse, b = document.getElementById('btn-dev'), p = document.getElementById('dev-panel');
    if (!SM || !SM.supported || !b || !p) { document.body.classList.add('no-hid'); return; }
    try {
      const o = JSON.parse(localStorage.getItem(SPM_KEY) || '{}') || {};
      ['move', 'turn', 'zoom'].forEach(k => { if (isNum(o[k])) spm[k] = Math.max(SPM.MIN, Math.min(SPM.MAX, o[k])); });
      ['invMove', 'invTurn', 'invTilt', 'invZoom'].forEach(k => { if (typeof o[k] === 'boolean') spm[k] = o[k]; });
    } catch (err) { /* 저장소를 쓸 수 없으면 기본값으로 */ }
    const store = () => { try { localStorage.setItem(SPM_KEY, JSON.stringify(spm)); } catch (err) { /* 저장하지 못해도 이번 화면에서는 적용됨 */ } };
    [['spm-move', 'move'], ['spm-turn', 'turn'], ['spm-zoom', 'zoom']].forEach(([id, k]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.value = spm[k];
      el.addEventListener('input', () => { spm[k] = Math.max(SPM.MIN, Math.min(SPM.MAX, +el.value || 1)); store(); });
    });
    [['spm-inv-move', 'invMove'], ['spm-inv-turn', 'invTurn'], ['spm-inv-tilt', 'invTilt'], ['spm-inv-zoom', 'invZoom']].forEach(([id, k]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.checked = spm[k];
      el.addEventListener('change', () => { spm[k] = el.checked; store(); });
    });
    b.addEventListener('click', () => openDev(!p.classList.contains('is-open')));
    const lb = document.getElementById('btn-layers');
    if (lb) lb.addEventListener('click', () => openDev(false));
    // 닫기: 창만 닫음(연결은 그대로). 다시 여는 단추 자리를 알 수 있도록 잠깐 강조함(배경·표시 창과 같은 방식)
    const x = document.getElementById('dev-close');
    let hintT = 0;
    if (x) x.addEventListener('click', () => {
      openDev(false);
      b.classList.add('is-hint');
      clearTimeout(hintT);
      hintT = setTimeout(() => b.classList.remove('is-hint'), 2400);
    });
    const c = document.getElementById('spm-connect');
    if (c) c.addEventListener('click', () => {
      if (SM.connected()) SM.disconnect();
      else SM.connect().then(r => { if (r === 'fail') TMS.panels.toast('3D 마우스를 열지 못함(다른 프로그램이 쓰고 있거나 브라우저가 막음)'); });
    });
    SM.listen(spmInput, spmSync);
    spmSync();
    SM.restore();
  }

  function bindSwitch() {
    el3d = document.getElementById('map3d');
    btn3d = document.getElementById('btn-3d');
    if (!el3d) return;
    // 보기 전환 단추(2D / 3D): 누른 쪽 보기로 바꿈
    segBtns = Array.from(document.querySelectorAll('#view-seg [data-mode]'));
    segBtns.forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
    bindViews();
    bind3dMouse();
    // 지도 정보(출처 표기) 단추: 접어 둔 출처 표기를 펼치고 접음(2차원·3차원 공통, 보임은 css .attr-open이 정함)
    const attrBtn = document.getElementById('btn-attr');
    if (attrBtn) attrBtn.addEventListener('click', () => {
      const open = attrBtn.closest('.map-wrap').classList.toggle('attr-open');
      attrBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
    const in3d = fn => () => { if (mode === '3d' && ready) fn(); };
    on('zoom-in', 'click', in3d(() => { userMoved = true; map.zoomIn(); }));
    on('zoom-out', 'click', in3d(() => { userMoved = true; map.zoomOut(); }));
    on('btn-fit', 'click', in3d(() => { S.setFollow(false); userMoved = false; fit3d(true); }));
    ['lyr-label', 'lyr-proc', 'lyr-trail', 'lyr-raw', 'lyr-virtual'].forEach(id => on(id, 'change', in3d(refresh)));
    document.querySelectorAll('input[name="basemap"]').forEach(r => r.addEventListener('change', () => { if (map) applyBasemap(r.value); }));
    window.addEventListener('offline', () => { if (map) applyBasemap(chosen); });
    window.addEventListener('online', () => { if (map) applyBasemap(chosen); });
  }

  function ensure(el) {
    const ok = view2d.ensure(el);
    if (!ok) return false;
    if (!bound) {
      bound = true;
      el2d = el;
      bindSwitch();
      if (WANT_3D && el3d) setMode('3d');
    } else if (mode === '3d' && map) map.resize();
    return true;
  }
  function focus(id) {
    if (mode !== '3d' || !ready) { view2d.focus(id); return; }
    const r = S.recs[id];
    if (r) map.easeTo({ center: centerFor(r), duration: 400 });
  }

  // 다이얼처럼 한 칸씩 들어오는 입력으로 방향·기울기·확대를 조금씩 바꿈. 잇달아 들어오면 목표 값을 이어 쌓아 끊기지 않게 함
  let nudgeTo = null, nudgeUntil = 0;
  function nudge(d) {
    if (mode !== '3d' || !map) return;
    const now = performance.now();
    const base = nudgeTo && now < nudgeUntil ? nudgeTo : { bearing: map.getBearing(), pitch: map.getPitch(), zoom: map.getZoom() };
    nudgeTo = {
      bearing: base.bearing + (d.bearing || 0),
      pitch: Math.max(0, Math.min(map.getMaxPitch(), base.pitch + (d.pitch || 0))),
      zoom: Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), base.zoom + (d.zoom || 0))),
    };
    nudgeUntil = now + 220;
    userMoved = true;
    // 따라가기 중에는 화면마다 중심을 다시 맞추므로(움직임이 끊김) 바로 옮기고, 아니면 짧게 이어 움직임
    if (S.follow) map.jumpTo(nudgeTo);
    else map.easeTo({ ...nudgeTo, duration: 140, easing: t => t, essential: true });
  }

  TMS.mapView = {
    ensure, focus,
    // 바깥 입력 장치(js/streamdeck.js)가 쓰는 자리: 프리셋 목록·이동, 시점 값 읽기·조금씩 바꾸기
    presets: () => views.map(v => ({ name: v.name, on: mode === '3d' && sameView(v) })),
    goPreset(i) { const v = views[i]; if (v && mode === '3d' && map) goView(v); },
    cam: () => (mode === '3d' && map ? { bearing: map.getBearing(), pitch: map.getPitch(), zoom: map.getZoom() } : null),
    nudge,
    update() { if (mode === '3d' && ready) update(); else if (mode !== '3d') view2d.update(); },
    is3d: () => mode === '3d',
    setMode,
    LIBS,
    map3d: () => map, // 확인·점검용(화면 코드에서는 쓰지 않음)
  };
})();
