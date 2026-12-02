// AAM TMS 내부 관제 화면 시안 - 가상 데이터 공급원
//
// 이 파일은 조회 API(판정 결과·이력 조회)를 대신하는 시안 전용 모사임.
// - 절차·버티포트·좌표·한계값·시나리오는 모두 가상 예시이며 실제 절차가 아님.
// - 판정 결과(status, items)는 판정 엔진 출력을 흉내 낸 각본 값임. 화면 코드는 이 값을 표시만 함.
// - 시각에 대한 결정적 함수로 계산하므로, 여러 창(멀티모니터)이 각자 계산해도 같은 결과가 나옴.
// 운영 단계에서는 이 파일을 조회 API 연결부로 교체함. 화면 코드의 나머지는 바꾸지 않는 것을 목표로 함.
(function () {
  const C = TMS.config;
  const LAT0 = C.MAP_CENTER[0], LON0 = C.MAP_CENTER[1];
  const M_LAT = 111320, M_LON = 111320 * Math.cos(LAT0 * Math.PI / 180);
  const KT = 0.514444; // m/s
  const G = 9.80665;   // m/s²
  const wrap180 = d => ((d + 540) % 360) - 180;
  const clampAbs = (v, lim) => Math.max(-lim, Math.min(lim, v));

  // ---- 곡선 경로(원호·직선 잇기) ----
  // 자세: { e, n, hdg }(동·북 m, 기수 도). 경로는 원호(L 왼쪽·R 오른쪽)와 직선(S) 조각을 이어 만듦
  const TAU = Math.PI * 2, RAD = Math.PI / 180;
  const mod2pi = a => { a = ((a % TAU) + TAU) % TAU; return a > TAU - 1e-9 ? 0 : a; };
  // 조각 배열로 경로를 만듦. 조각: { k: 'L' | 'R' | 'S', len(m), R(m, 원호만) }
  function mkPath(start, pieces) {
    let x = start.e, y = start.n, th = (90 - start.hdg) * RAD, s0 = 0;
    const ps = [];
    pieces.forEach(pc => {
      if (!(pc.len > 1e-6)) return;
      ps.push({ ...pc, x, y, th, s0 });
      if (pc.k === 'S') { x += Math.cos(th) * pc.len; y += Math.sin(th) * pc.len; }
      else {
        const sg = pc.k === 'L' ? 1 : -1, a = sg * pc.len / pc.R;
        x += sg * pc.R * (Math.sin(th + a) - Math.sin(th)); y += sg * pc.R * (Math.cos(th) - Math.cos(th + a)); th += a;
      }
      s0 += pc.len;
    });
    return { ps, len: s0, end: { e: x, n: y, hdg: ((90 - th / RAD) % 360 + 360) % 360 }, turn: ps.reduce((t, pc) => t + (pc.k === 'S' ? 0 : pc.len / pc.R), 0) };
  }
  // 경로 시작점에서 s(m) 간 곳의 위치·기수
  function pathAt(path, s) {
    const ps = path.ps;
    if (!ps.length) return { ...path.end };
    let pc = ps[ps.length - 1];
    for (let i = 0; i < ps.length; i++) { if (s < ps[i].s0 + ps[i].len) { pc = ps[i]; break; } }
    const u = Math.max(0, Math.min(pc.len, s - pc.s0));
    let x, y, th = pc.th;
    if (pc.k === 'S') { x = pc.x + Math.cos(th) * u; y = pc.y + Math.sin(th) * u; }
    else {
      const sg = pc.k === 'L' ? 1 : -1, a = sg * u / pc.R;
      x = pc.x + sg * pc.R * (Math.sin(th + a) - Math.sin(th)); y = pc.y + sg * pc.R * (Math.cos(th) - Math.cos(th + a)); th += a;
    }
    return { e: x, n: y, hdg: ((90 - th / RAD) % 360 + 360) % 360 };
  }
  // 두 자세를 반지름 R의 원호-직선-원호로 잇는 가장 짧은 조각(Dubins 경로 중 원호-직선-원호 꼴). types: 쓸 수 있는 꼴('LSL','RSR','LSR','RSL')
  function joinPieces(p0, p1, R, types) {
    const th0 = (90 - p0.hdg) * RAD, th1 = (90 - p1.hdg) * RAD;
    const dx = p1.e - p0.e, dy = p1.n - p0.n, d = Math.hypot(dx, dy) / R, ph = Math.atan2(dy, dx);
    const al = mod2pi(th0 - ph), be = mod2pi(th1 - ph);
    const sa = Math.sin(al), sb = Math.sin(be), ca = Math.cos(al), cb = Math.cos(be), cab = Math.cos(al - be);
    const calc = {
      LSL() { const q = 2 + d * d - 2 * cab + 2 * d * (sa - sb); if (q < 0) return null; const t = Math.atan2(cb - ca, d + sa - sb); return [mod2pi(-al + t), Math.sqrt(q), mod2pi(be - t)]; },
      RSR() { const q = 2 + d * d - 2 * cab + 2 * d * (sb - sa); if (q < 0) return null; const t = Math.atan2(ca - cb, d - sa + sb); return [mod2pi(al - t), Math.sqrt(q), mod2pi(-be + t)]; },
      LSR() { const q = -2 + d * d + 2 * cab + 2 * d * (sa + sb); if (q < 0) return null; const p = Math.sqrt(q), t = Math.atan2(-ca - cb, d + sa + sb) - Math.atan2(-2, p); return [mod2pi(-al + t), p, mod2pi(-be + t)]; },
      RSL() { const q = d * d - 2 + 2 * cab - 2 * d * (sa + sb); if (q < 0) return null; const p = Math.sqrt(q), t = Math.atan2(ca + cb, d - sa - sb) - Math.atan2(2, p); return [mod2pi(al - t), p, mod2pi(be - t)]; },
    };
    let best = null;
    (types || ['LSL', 'RSR', 'LSR', 'RSL']).forEach(ty => {
      const r = calc[ty]();
      if (!r) return;
      const len = (r[0] + r[1] + r[2]) * R;
      if (!best || len < best.len) best = { ty, len, turn: r[0] + r[2], pieces: [{ k: ty[0], len: r[0] * R, R }, { k: 'S', len: r[1] * R }, { k: ty[2], len: r[2] * R, R }] };
    });
    return best;
  }

  // 가상 경로는 기준점 남쪽(육지) 위주로 배치함(북쪽 좌표를 뒤집음)
  const toLL = (e, n) => [LAT0 + n / M_LAT, LON0 + e / M_LON];
  const SHIFT = (TMS.LOCATION && TMS.LOCATION.shift) || [0, 0];
  // 기본 노선은 8대(실증기 2대 + 가상기체 6대)가 이착륙 간격을 지킬 수 있도록 1.3배로 늘려 배치함(7대일 때 1.15배)
  const GEN_SCALE = 1.3;
  const flip = pt => [pt[0] * GEN_SCALE + SHIFT[0], -pt[1] * GEN_SCALE + SHIFT[1], pt[2]];

  const VERSIONS = { policy: 'POL-가상-0.3', ruleset: 'RULESET-가상-0.1' };

  const mkProc = p => ({ ...p, ll: p.pts.map(pt => toLL(pt[0], pt[1])), segCount: p.pts.length - 1 });
  const speedFor = alt => (alt >= 1200 ? 90 : alt >= 700 ? 75 : alt >= 300 ? 55 : 25);

  // 순환 경로 구성: 출발 → (이동) → 접근 → 지상 대기 → 출발 ...
  // dwellOf(vpId): 해당 버티포트 지상 대기(초). 기본 60초.
  function buildLoop(procs, dwellOf) {
    const nodes = [];
    procs.forEach((p, pi) => {
      const next = procs[(pi + 1) % procs.length];
      p.pts.forEach((pt, i) => {
        const last = i === p.pts.length - 1;
        if (!last) {
          nodes.push({ e: pt[0], n: pt[1], alt: pt[2], proc: p, seg: i, dwell: i === 0 && pt[2] === 0 ? (dwellOf ? dwellOf(p.vp) : 60) : 0 });
          return;
        }
        const nx = next.pts[0];
        if (nx[0] !== pt[0] || nx[1] !== pt[1]) nodes.push({ e: pt[0], n: pt[1], alt: pt[2], proc: null, seg: -1, dwell: 0 });
      });
    });
    // 구간 기하(길이·방향·양 끝 속도)
    nodes.forEach((nd, i) => {
      const nx = nodes[(i + 1) % nodes.length];
      const len = Math.hypot(nx.e - nd.e, nx.n - nd.n);
      Object.assign(nd, {
        len, v0: speedFor(nd.alt) * KT, v1: speedFor(nx.alt) * KT, nx,
        ue: (nx.e - nd.e) / len, un: (nx.n - nd.n) / len,
        hdg: (Math.atan2(nx.e - nd.e, nx.n - nd.n) * 180 / Math.PI + 360) % 360,
      });
    });
    // 경로점 선회(통과 전 선회, 가상 예시 값): 공중의 경로점마다 앞 구간과 뒤 구간에 접하는 호를 정함(지상·버티포트 제외)
    nodes.forEach((nd, i) => {
      const pv = nodes[(i - 1 + nodes.length) % nodes.length];
      nd.turn = null;
      if (nd.dwell || !(nd.alt > 0) || !(pv.len > 1) || !(nd.len > 1)) return;
      const dot = Math.max(-1, Math.min(1, pv.ue * nd.ue + pv.un * nd.un));
      const th = Math.acos(dot); // 방향 변화(rad)
      if (th < 2 * Math.PI / 180 || th > 175 * Math.PI / 180) return;
      const v = nd.v0;
      const r0 = Math.max(v * v / (G * Math.tan(C.TURN_BANK_DEG * Math.PI / 180)), v / (C.TURN_RATE_DPS * Math.PI / 180));
      const d = Math.min(r0 * Math.tan(th / 2), C.TURN_LEG_FRAC * pv.len, C.TURN_LEG_FRAC * nd.len); // 선회 시작 거리(경로점 앞뒤)
      const r = d / Math.tan(th / 2);
      const sign = pv.ue * nd.un - pv.un * nd.ue < 0 ? 1 : -1; // +1 오른쪽 선회(기수 증가), -1 왼쪽 선회
      const se = nd.e - pv.ue * d, sn = nd.n - pv.un * d;     // 선회 시작점
      const oe = se + pv.un * r * sign, on = sn - pv.ue * r * sign; // 선회 중심
      nd.turn = { d, r, th, sign, oe, on, sx: se - oe, sy: sn - on, h1: pv.hdg, half: r * th / 2 };
    });
    // 구간 시간: 호를 따라 실제로 가는 거리(L)를 구간 속도로 지남. 선회로 길이 짧아진 만큼 구간 시간도 줄어듦
    let T = 0;
    nodes.forEach(nd => {
      nd.L = segLen(nd, null);
      nd.t0 = T;
      nd.dur = nd.L / ((nd.v0 + nd.v1) / 2);
      T += nd.dwell + nd.dur;
    });
    const period = T;
    // 버티포트 정차 구간. 지상 대기 구간을 입항(착륙)·출항(이륙)으로 봄.
    const stops = [];
    nodes.forEach((nd, i) => {
      if (!nd.dwell) return;
      let j = i;
      do { j = (j - 1 + nodes.length) % nodes.length; } while (!(nodes[j].proc && nodes[j].proc.kind === '접근' && nodes[j].seg === 0));
      let k = i;
      do { k = (k + 1) % nodes.length; } while (nodes[k].proc === nd.proc);
      const fin = nodes[(j + nodes[j].proc.segCount - 1) % nodes.length]; // 최종 접근 구간 시작
      const up = nodes[(i + 1) % nodes.length];                            // 첫 상승 구간 끝
      stops.push({
        vp: nd.proc.vp, arrProc: nodes[j].proc, depProc: nd.proc,
        tArr: nd.t0, dwell: nd.dwell,
        appDur: ((nd.t0 - nodes[j].t0) % period + period) % period,
        depDur: ((nodes[k].t0 - (nd.t0 + nd.dwell)) % period + period) % period,
        landDur: ((nd.t0 - fin.t0) % period + period) % period,             // 착륙 움직임 길이
        toDur: ((up.t0 - (nd.t0 + nd.dwell)) % period + period) % period,   // 이륙 움직임 길이
      });
    });
    stops.forEach((st, i) => {
      st.from = stops[(i - 1 + stops.length) % stops.length].vp;
      st.to = stops[(i + 1) % stops.length].vp;
    });
    return { nodes, period, stops };
  }

  let VERTIPORTS, PROCS, LOOPS;
  let HOLDS = [];
  let HOLD_AREAS = [];
  let VFR_POINTS = [];
  // 공중대기 경로(경주로형, 오른쪽 선회). 기점 F에서 접근 방향 u로 들어와 선회 → 바깥 직선 → 선회 → 안쪽 직선으로 F에 돌아옴.
  const HOLD_V = C.HOLD_SPEED_KT * KT;
  // 선회 반경: 경로점 선회와 같은 기준(경사각 TURN_BANK_DEG 이하, 선회율 TURN_RATE_DPS 이하)을 대기 속도에 적용
  const HR = Math.max(HOLD_V * HOLD_V / (G * Math.tan(C.TURN_BANK_DEG * Math.PI / 180)), HOLD_V / (C.TURN_RATE_DPS * Math.PI / 180));
  const HL = C.HOLD_LEG_M;
  const HOLD_LAP_M = 2 * Math.PI * HR + 2 * HL;
  const HOLD_LAP_SEC = HOLD_LAP_M / HOLD_V;
  function holdPos(h, s) {
    s = ((s % HOLD_LAP_M) + HOLD_LAP_M) % HOLD_LAP_M;
    const tw = h.turn || 1; // 1 오른쪽 선회, -1 왼쪽 선회
    const u = [h.ux, h.uy], r = [h.uy * tw, -h.ux * tw], F = [h.e, h.n];
    const C1 = [F[0] + HR * r[0], F[1] + HR * r[1]];
    const arc = Math.PI * HR;
    const pt = (x, y, dx, dy) => ({ e: x, n: y, hdg: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 });
    if (s < arc) {
      const p = s / HR;
      return pt(C1[0] + HR * (-r[0] * Math.cos(p) + u[0] * Math.sin(p)), C1[1] + HR * (-r[1] * Math.cos(p) + u[1] * Math.sin(p)),
        r[0] * Math.sin(p) + u[0] * Math.cos(p), r[1] * Math.sin(p) + u[1] * Math.cos(p));
    }
    s -= arc;
    const P2 = [F[0] + 2 * HR * r[0], F[1] + 2 * HR * r[1]];
    if (s < HL) return pt(P2[0] - u[0] * s, P2[1] - u[1] * s, -u[0], -u[1]);
    s -= HL;
    const C2 = [C1[0] - u[0] * HL, C1[1] - u[1] * HL];
    if (s < arc) {
      const p = s / HR;
      return pt(C2[0] + HR * (r[0] * Math.cos(p) - u[0] * Math.sin(p)), C2[1] + HR * (r[1] * Math.cos(p) - u[1] * Math.sin(p)),
        -r[0] * Math.sin(p) - u[0] * Math.cos(p), -r[1] * Math.sin(p) - u[1] * Math.cos(p));
    }
    s -= arc;
    const P4 = [F[0] - u[0] * HL, F[1] - u[1] * HL];
    return pt(P4[0] + u[0] * s, P4[1] + u[1] * s, u[0], u[1]);
  }
  const NET = TMS.LOCATION && TMS.LOCATION.network;
  if (NET) {
    // 기준 위치에 정의된 노선망(가상): 중심 버티포트와 주변 섬 버티포트 간 왕복 노선
    VERTIPORTS = NET.vertiports.map(v => {
      const e = (v.ll[1] - LON0) * M_LON, n = (v.ll[0] - LAT0) * M_LAT;
      return { id: v.id, name: v.name, e, n, ll: v.ll.slice() };
    });
    const vp = Object.fromEntries(VERTIPORTS.map(v => [v.id, v]));
    PROCS = [];
    // 한 방향 노선: 출발 절차(2구간) + 접근 절차(3구간). 진행 방향 오른쪽으로 250m 띄워 왕복 경로가 겹치지 않게 함.
    // 공중대기 공역: 중심 버티포트 기준 방위·거리로 기점을 두고, 접근 방향(기점→중심)을 대기 경로의 안쪽 방향으로 씀
    const hubV = vp[NET.hub];
    // ---- 중심 버티포트 시계비행 국지절차(가상) ----
    const V = NET.vfr;
    const H0 = [hubV.e, hubV.n];
    const polar = (bearing, dist) => { const b = bearing * Math.PI / 180; return [H0[0] + Math.sin(b) * dist, H0[1] + Math.cos(b) * dist]; };
    VFR_POINTS = Object.entries(V.points).map(([id, p]) => { const q = polar(p.bearing, p.dist); return { id, e: q[0], n: q[1], ll: toLL(q[0], q[1]) }; });
    const pt = id => VFR_POINTS.find(x => x.id === id);
    const unit = (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; };
    // 출항·입항 항로 분리(우측 통행). side +1: 출항 항로(바깥 방향 오른쪽), -1: 입항 항로(바깥 방향 왼쪽)
    const laneOff = V.laneOffset || 0, gA = V.gateAngle || 0;
    const lanePt = (id, side) => {
      const P = pt(id), u = unit(H0, [P.e, P.n]);
      return [P.e + u[1] * laneOff * side, P.n - u[0] * laneOff * side];
    };
    // 출항 절차: 버티포트 → 상승 지점(1km, 보고점 방위 +gateAngle, 500ft) → 보고점 출항 항로(출항 고도)
    const depProcs = {};
    Object.entries(V.departures).forEach(([id, vrp]) => {
      const g = polar(V.points[vrp].bearing + gA, V.gateDist), L = lanePt(vrp, 1);
      depProcs[id] = mkProc({ id, ver: '0.1', kind: '출발', vp: NET.hub, gate: vrp,
        pts: [[H0[0], H0[1], 0], [g[0], g[1], 500], [L[0], L[1], V.depAlt]] });
      PROCS.push(depProcs[id]);
    });
    // 공중대기점: 대기 경로 안쪽 직선(기점으로 들어오는 방향)을 대기 뒤에 이어지는 구간 방향에 맞춤(이탈이 완만해지도록).
    // 이 대기점을 쓰는 입항 절차가 여럿이면 각 절차의 다음 구간(기점 → 보고점 입항 항로) 방향의 가운데로 둠. 쓰는 절차가 없으면 버티포트 쪽
    HOLDS = Object.entries(V.holds).map(([id, h]) => {
      const q = polar(h.bearing, h.dist);
      const next = Object.values(V.arrivals).filter(a => a.hold === id).map(a => unit(q, lanePt(a.vrp, -1)));
      const sum = next.reduce((s2, d) => [s2[0] + d[0], s2[1] + d[1]], [0, 0]);
      const u0 = Math.hypot(sum[0], sum[1]) > 1e-6 ? sum : unit(q, H0);
      // rotate(도, 시계 방향 +): 위 방향에서 더 돌릴 각(기본 0)
      const hd = Math.atan2(u0[0], u0[1]) + (h.rotate || 0) * Math.PI / 180;
      const u = [Math.sin(hd), Math.cos(hd)];
      const hold = { id, turn: h.turn === 'L' ? -1 : 1, e: q[0], n: q[1], ux: u[0], uy: u[1], ll: toLL(q[0], q[1]), alts: [] };
      const pat = [];
      for (let s2 = 0; s2 <= HOLD_LAP_M; s2 += 100) { const r2 = holdPos(hold, s2); pat.push(toLL(r2.e, r2.n)); }
      hold.pattern = pat;
      return hold;
    });
    // 입항 절차: 대기점 → 보고점 입항 항로(입항 고도) → 최종 접근점(1km, 보고점 방위 -gateAngle, 300ft) → 착륙
    const arrDefs = {};
    Object.entries(V.arrivals).forEach(([id, a]) => {
      const L = lanePt(a.vrp, -1);
      arrDefs[id] = { hold: HOLDS.find(h => h.id === a.hold), vrp: { id: a.vrp, e: L[0], n: L[1] }, final: polar(V.points[a.vrp].bearing - gA, V.gateDist) };
    });
    const arrCache = {};
    const hubArr = (id, alt) => {
      const k = `${id}@${alt}`;
      if (arrCache[k]) return arrCache[k];
      const d = arrDefs[id];
      if (!d.hold.alts.includes(alt)) d.hold.alts.push(alt);
      const p = mkProc({ id, ver: '0.1', kind: '접근', vp: NET.hub, hold: d.hold.id, gate: d.vrp.id,
        pts: [[d.hold.e, d.hold.n, alt], [d.vrp.e, d.vrp.n, V.arrAlt], [d.final[0], d.final[1], 300], [H0[0], H0[1], 0]] });
      if (!Object.keys(arrCache).some(x => x.startsWith(`${id}@`))) PROCS.push(p); // 지도에는 절차당 한 번만 그림
      arrCache[k] = p;
      return p;
    };
    // 섬 방향 노선: 출항 보고점 → 섬 접근(섬은 단순 접근), 섬 출발 → 입항 대기점
    const islandArr = (x, from) => {
      const X = vp[x];
      const L = Math.hypot(X.e - from[0], X.n - from[1]), ux = (X.e - from[0]) / L, uy = (X.n - from[1]) / L;
      const at = d => [from[0] + ux * d, from[1] + uy * d];
      const p = mkProc({ id: `ARR-${x}`, ver: '0.1', kind: '접근', vp: x,
        // 섬 방향(출항) 순항 고도는 공중대기 고도층보다 위(V.outboundAlt)로 두어, 섬에서 대기점으로 돌아가는 기체(대기 고도 이하)와 교차해도 수직 분리됨
        pts: [[from[0], from[1], V.depAlt], [...at(1500), V.outboundAlt || 1500], [...at(L - 2500), 800], [...at(L - 1000), 300], [X.e, X.n, 0]] });
      PROCS.push(p);
      return p;
    };
    // 섬 출발(섬 → 입항 대기점). 같은 노선의 섬 방향 경로(from → 섬)와 나란히 마주 보고 지나가지 않도록,
    // 중간 경로점을 섬 방향 경로에서 먼 쪽으로 V.islandLaneOffset(m)만큼 옆으로 띄움(수평 분리)
    // 대기점 정렬 지점: 섬에서 대기점으로 곧장 가는 방향이 대기 경로 안쪽 직선 방향과 V.alignAngle(도) 넘게 벌어지면,
    // 대기점 앞 V.alignDist(m)에 안쪽 직선의 연장선 위 지점을 두어 그 방향으로 대기점에 들어오게 함.
    // 대기하지 않는 회차에 대기점에서 크게 꺾던 것을 정렬 지점과 대기점 두 번의 완만한 선회로 나눔. 정렬 지점부터 대기 고도로 수평 비행함
    const islandDep = (x, fix, toAlt, from, hold) => {
      const X = vp[x];
      let to = fix, align = null;
      if (hold && V.alignDist) {
        const c = unit([X.e, X.n], fix);
        const ang = Math.acos(Math.max(-1, Math.min(1, c[0] * hold.ux + c[1] * hold.uy))) * 180 / Math.PI;
        if (ang > (V.alignAngle == null ? 60 : V.alignAngle)) { align = [fix[0] - hold.ux * V.alignDist, fix[1] - hold.uy * V.alignDist]; to = align; }
      }
      const L = Math.hypot(to[0] - X.e, to[1] - X.n), ux = (to[0] - X.e) / L, uy = (to[1] - X.n) / L;
      const at = d => [X.e + ux * d, X.n + uy * d];
      let mid = at(L * 0.5);
      const off = V.islandLaneOffset || 0;
      if (off && from) {
        // 섬 방향 경로(섬→from 방향)에서 멀어지는 쪽의 수직 방향을 고름
        const fx = from[0] - X.e, fy = from[1] - X.n;
        const side = (ux * fy - uy * fx) > 0 ? 1 : -1; // from이 진행 방향 왼쪽에 있으면 오른쪽(+1)으로 띄움
        mid = [mid[0] + uy * off * side, mid[1] - ux * off * side];
      }
      const p = mkProc({ id: `DEP-${x}`, ver: '0.1', kind: '출발', vp: x,
        pts: [[X.e, X.n, 0], [...at(1200), 500], [...mid, 1000], [to[0], to[1], toAlt], ...(align ? [[fix[0], fix[1], toAlt]] : [])] });
      PROCS.push(p);
      return p;
    };
    const legs = NET.destinations.map(x => {
      const r = V.routes[x];
      const dep = depProcs[r.dep];
      const vrp = dep.pts[dep.pts.length - 1];
      const arrHub = hubArr(r.arr, r.holdAlt);
      return [dep, islandArr(x, vrp), islandDep(x, [arrHub.pts[0][0], arrHub.pts[0][1]], r.holdAlt, vrp, HOLDS.find(h => h.id === arrHub.hold)), arrHub];
    });
    // 운항 주기를 모든 노선에 같게 맞춤(중심 지상 대기 고정, 남는 시간은 섬 지상 대기)
    const hubDwell = C.HUB_TURNAROUND_SEC, islandMin = C.ISLAND_MIN_TURNAROUND_SEC;
    const base = legs.map(procs => buildLoop(procs, v => (v === NET.hub ? hubDwell : islandMin)).period);
    const cycle = Math.max(C.NETWORK_CYCLE_SEC, Math.ceil(Math.max(...base) / 60) * 60 + 120);
    LOOPS = legs.map((procs, i) => buildLoop(procs, v => (v === NET.hub ? hubDwell : islandMin + (cycle - base[i]))));
  } else {
    // 가상 버티포트 (위치 임의)
    VERTIPORTS = [
      { id: 'VP-A', e: -2500, n: 600 },
      { id: 'VP-B', e: 2800, n: -900 },
    ].map(v => {
      const e = v.e * GEN_SCALE + SHIFT[0], n = -v.n * GEN_SCALE + SHIFT[1];
      return { ...v, e, n, ll: toLL(e, n) };
    });
    // 가상 예시 절차. 경로점 [동(m), 북(m), 고도(ft)]. 구간 i = 경로점 i → i+1.
    PROCS = [
      { id: 'PRC-B-DEP', ver: '0.1', kind: '출발', vp: 'VP-B', pts: [[2800, -900, 0], [3800, -1800, 500], [5200, -3500, 1200], [6000, 500, 1500]] },
      { id: 'PRC-A-ARR', ver: '0.1', kind: '접근', vp: 'VP-A', pts: [[4000, 4200, 1500], [1500, 3000, 1200], [-1000, 1800, 800], [-2000, 1000, 400], [-2500, 600, 0]] },
      { id: 'PRC-A-DEP', ver: '0.1', kind: '출발', vp: 'VP-A', pts: [[-2500, 600, 0], [-3200, 1500, 500], [-4000, 3200, 1200], [-2000, 5000, 1500]] },
      { id: 'PRC-B-ARR', ver: '0.1', kind: '접근', vp: 'VP-B', pts: [[-4500, -3500, 1500], [-1500, -2800, 1100], [1200, -1600, 700], [2300, -1100, 300], [2800, -900, 0]] },
    ].map(p => mkProc({ ...p, pts: p.pts.map(flip) }));
    LOOPS = [buildLoop(PROCS, () => 25)];
  }
  const vpName = id => { const v = VERTIPORTS.find(x => x.id === id); return v && v.name ? v.name : id; };

  // ---- 공중대기 진입·이탈 경로(가상 예시) ----
  // 표준 진입 방식을 본뜸: 기점에 들어오는 방향과 대기 경로 안쪽 직선(기점으로 들어오는 방향)의 차이로 구역을 나눔.
  //   오른쪽 선회 대기 기준, 방향 차이 -70 ~ +110도: 직접 진입 / +110 ~ +180도: 오프셋(눈물방울) 진입 / -180 ~ -70도: 평행 진입(왼쪽 선회 대기는 좌우를 뒤집음)
  // - 직접: 기점에서 대기 선회 방향으로 돌아 바깥 직선에 올라탐
  // - 오프셋: 기점에서 대기 쪽으로 비스듬히 나갔다가 대기 선회 방향으로 돌아 안쪽 직선에 올라탐
  // - 평행: 기점에서 안쪽 직선과 나란히 반대로 나갔다가 대기 쪽으로(대기 선회 반대 방향) 돌아 안쪽 직선에 다시 올라탐
  // 진입 기동이 첫 바퀴를 대신함(진입 + (바퀴 수 - 1)바퀴). 선회 반경·속도는 대기 경로와 같음(대기 속도 HOLD_SPEED_KT에서 계산한 반경 HR).
  // 이탈: 안쪽 직선 방향으로 기점을 지난 뒤(상공 통과) 다음 구간 선에 45도 이내로(안 되면 75도 이내) 다시 올라탐. 구간이 짧으면 반경을 줄임
  const ENTRY_LABEL = { direct: '직접 진입', offset: '오프셋 진입', parallel: '평행 진입' };
  // 기점에 arrHdg(도) 방향으로 들어올 때의 진입 방식과 경로 조각(기점 상공 → 안쪽 직선으로 기점에 다시 옴)
  function holdEntry(ref, arrHdg) {
    const tw = ref.turn || 1, u = [ref.ux, ref.uy], r = [ref.uy * tw, -ref.ux * tw];
    const hu = (Math.atan2(u[0], u[1]) / RAD + 360) % 360;
    const at = (a, b) => ({ e: ref.e + u[0] * a + r[0] * b, n: ref.n + u[1] * a + r[1] * b }); // 기점 기준: 안쪽 직선 방향으로 a, 대기 쪽으로 b
    const T = tw > 0 ? 'R' : 'L', O = tw > 0 ? 'L' : 'R'; // 대기 선회 방향 / 그 반대
    const arr = { e: ref.e, n: ref.n, hdg: arrHdg };       // 기점 도착 자세(앞 구간을 곧게 와서 상공 통과)
    const dIn = wrap180(arrHdg - hu) * tw;
    if (dIn >= -70 && dIn <= 110) {
      const j = joinPieces(arr, { ...at(-HL, 2 * HR), hdg: hu + 180 }, HR, [T + 'S' + T]);
      return j && { type: 'direct', pieces: [...j.pieces, { k: T, len: Math.PI * HR, R: HR }, { k: 'S', len: HL }] };
    }
    if (dIn > 110) {
      const j = joinPieces(arr, { ...at(-HL, 0), hdg: hu }, HR, [T + 'S' + T, O + 'S' + T]);
      return j && { type: 'offset', pieces: [...j.pieces, { k: 'S', len: HL }] };
    }
    // 평행: 바깥 방향(안쪽 직선의 반대)으로 돌아 나란히 나감(대기 반대쪽) → 대기 쪽으로 돌아 안쪽 직선에 약 40도로 다시 올라탐
    // 나가는 거리는 대기 직선 길이에 맞춤(되돌아 올라탈 수 있게 최소 거리는 둠)
    const g = 200, La = Math.max(HL + 1.2 * HR, g + 2.4 * HR);
    const first = { k: O, len: (180 + dIn) * RAD * HR, R: HR };
    const p1 = mkPath(arr, [first]).end;
    const out = Math.max(100, La + ((p1.e - ref.e) * u[0] + (p1.n - ref.n) * u[1])); // 기점에서 La만큼 물러난 곳까지
    const A = mkPath(arr, [first, { k: 'S', len: out }]).end;
    const j2 = joinPieces(A, { ...at(-g, 0), hdg: hu }, HR, [O + 'S' + T]);
    return j2 && { type: 'parallel', pieces: [first, { k: 'S', len: out }, ...j2.pieces, { k: 'S', len: g }] };
  }
  function holdGeom(loop) {
    if (loop.holdGeom !== undefined) return loop.holdGeom;
    const n = loop.nodes;
    const fixIdx = n.findIndex(nd => nd.proc && nd.proc.hold && nd.seg === 0);
    const ref = fixIdx < 0 ? null : HOLDS.find(h => h.id === n[fixIdx].proc.hold);
    if (!ref) return (loop.holdGeom = null);
    const fix = n[fixIdx], pv = n[(fixIdx - 1 + n.length) % n.length];
    const hu = (Math.atan2(ref.ux, ref.uy) / RAD + 360) % 360; // 안쪽 직선(기점으로 들어오는) 방향
    const en = holdEntry(ref, pv.hdg);
    const entry = en ? { type: en.type, label: ENTRY_LABEL[en.type], path: mkPath({ e: ref.e, n: ref.n, hdg: pv.hdg }, en.pieces) } : null;
    // 이탈 경로
    let exit = null;
    const dOut = wrap180(fix.hdg - hu);
    if (Math.abs(dOut) > 2) {
      const from = { e: ref.e, n: ref.n, hdg: hu };
      const jmax = fix.len - (fix.nx.turn ? fix.nx.turn.d : 0) - 30;
      const r0 = Math.max(HOLD_V * HOLD_V / (G * Math.tan(C.TURN_BANK_DEG * RAD)), HOLD_V / (C.TURN_RATE_DPS * RAD));
      search: for (const lim of [45, 75]) {
        for (let R = r0; R >= 250; R *= 0.85) {
          for (let j = 100; j <= jmax; j += 50) {
            const jn = joinPieces(from, { e: fix.e + fix.ue * j, n: fix.n + fix.un * j, hdg: fix.hdg }, R);
            if (jn && jn.turn <= (Math.abs(dOut) + 2 * lim) * RAD + 1e-6) { exit = { path: mkPath(from, jn.pieces), j, R }; break search; }
          }
        }
      }
    }
    // 대기하는 회차에 더 걸리는 시간: 기점 앞 구간(d1, 호 대신 기점까지 곧게)과 뒤 구간(d2, 이탈 경로)
    const LvX = segLen(fix, fix) + (exit ? exit.path.len - exit.j : 0);
    // 속도가 대기 속도와 이어지게 함: 기점 앞 구간은 대기 속도까지 줄이며 들어오고, 이탈은 대기 속도에서 시작해 구간 속도로 올림
    const durX = LvX / ((HOLD_V + fix.v1) / 2);
    const d1 = segLen(pv, fix) / ((pv.v0 + HOLD_V) / 2) - pv.dur, d2 = durX - fix.dur;
    return (loop.holdGeom = { ref, fix, pv, hu, entry, exit, LvX, durX, d1, d2, extra: d1 + d2, entryLen: entry ? entry.path.len : HOLD_LAP_M });
  }
  // 대기 시간(초): 진입 기동 + (바퀴 수 - 1)바퀴
  const holdDur = (g, laps) => (laps ? (g.entryLen + (laps - 1) * HOLD_LAP_M) / HOLD_V : 0);
  // 대기가 끝난 뒤 기점 구간에서 실제로 s(m) 간 곳의 위치·기수(이탈 경로 → 구간 선)
  function fixExitPos(g, s) {
    if (g.exit && s < g.exit.path.len) return pathAt(g.exit.path, s);
    return segPos(g.fix, s - (g.exit ? g.exit.path.len - g.exit.j : 0), g.fix);
  }
  function fixExitState(g, t) {
    const nd = g.fix, a = (nd.v1 - HOLD_V) / g.durX;
    t = Math.max(0, Math.min(g.durX, t));
    const f = Math.min(1, (HOLD_V * t + 0.5 * a * t * t) / g.LvX);
    const q = fixExitPos(g, f * g.LvX);
    return {
      e: q.e, n: q.n,
      alt: nd.alt + (nd.nx.alt - nd.alt) * f, gs: (HOLD_V + a * t) / KT,
      vs: (nd.nx.alt - nd.alt) / g.durX * 60, hdg: q.hdg, nd, ground: false, f,
    };
  }

  // 절차선(표시용): 구간마다 선회 호를 넣은 기준 경로 조각을 모음. p.paths[구간] = [[위도, 경도, 고도(ft)] 점 배열, ...]
  // 같은 절차가 여러 노선에서 쓰이면 이어지는 절차에 따라 끝의 호가 달라지므로 서로 다른 조각을 모두 둠.
  // 공중대기 기점은 대기할 때 상공 통과이므로 호가 없는 조각도 함께 둠
  (function buildProcPaths() {
    const byProcId = Object.fromEntries(PROCS.map(p => [p.id, p]));
    const seen = {};
    PROCS.forEach(p => { p.paths = p.pts.slice(0, -1).map(() => []); });
    const add = (nd, noTurn) => {
      const p = nd.proc && byProcId[nd.proc.id];
      if (!p || !p.paths[nd.seg]) return;
      segPieces(nd, noTurn).forEach(pc => {
        const key = `${p.id}/${nd.seg}/${pc.map(q => q.map(Math.round).join(',')).join(';')}`;
        if (seen[key]) return;
        seen[key] = true;
        p.paths[nd.seg].push(pc.map(q => { const ll = toLL(q[0], q[1]); return [ll[0], ll[1], q[2]]; }));
      });
    };
    const push = (nd, pcs) => {
      const p = nd.proc && byProcId[nd.proc.id];
      if (!p || !p.paths[nd.seg]) return;
      pcs.forEach(pc => {
        const key = `${p.id}/${nd.seg}/${pc.map(q => q.map(Math.round).join(',')).join(';')}`;
        if (seen[key]) return;
        seen[key] = true;
        p.paths[nd.seg].push(pc.map(q => { const ll = toLL(q[0], q[1]); return [ll[0], ll[1], q[2]]; }));
      });
    };
    LOOPS.forEach(loop => {
      const g = holdGeom(loop);
      loop.nodes.forEach(nd => {
        add(nd, null);
        if (!g) return;
        if (nd === g.pv) add(nd, g.fix); // 대기하는 회차: 기점까지 곧게
        if (nd === g.fix) {
          // 대기하는 회차: 기점에서 이탈 경로로 나와 구간 선에 올라탐
          const b = segParts(nd, nd).b, xl = g.exit ? g.exit.path.len : 0;
          const at = s => { const q = fixExitPos(g, s); return [q.e, q.n, nd.alt + (nd.nx.alt - nd.alt) * s / g.LvX]; };
          const run = (a, c, k) => Array.from({ length: k + 1 }, (_, i) => at(a + (c - a) * i / k));
          const pcs = [];
          if (xl) pcs.push(run(0, xl, Math.max(8, Math.ceil(xl / 40))));
          pcs.push(run(xl, g.LvX - b, 1));
          if (b) pcs.push(run(g.LvX - b, g.LvX, 10));
          push(nd, pcs);
        }
      });
    });
  })();

  // 호 위의 위치. a: 선회 시작점부터 돈 각(rad, 0 ~ th)
  function arcPos(tn, a) {
    const cs = Math.cos(a), sn = Math.sin(a) * tn.sign;
    return { e: tn.oe + tn.sx * cs + tn.sy * sn, n: tn.on - tn.sx * sn + tn.sy * cs, hdg: (tn.h1 + tn.sign * a * 180 / Math.PI + 360) % 360 };
  }
  // 구간 nd를 세 부분으로 봄: 시작 경로점 선회의 뒤쪽 절반 · 직선 · 끝 경로점 선회의 앞쪽 절반.
  // noTurn: 호를 쓰지 않을 경로점(공중대기 기점에서 대기할 때는 상공 통과이므로 그 점까지 곧게 감)
  function segParts(nd, noTurn) {
    const t0 = nd.turn, t1 = nd.nx.turn;
    const use0 = !!t0 && nd !== noTurn, use1 = !!t1 && nd.nx !== noTurn;
    const d0 = t0 ? t0.d : 0, d1 = t1 ? t1.d : 0;
    return { t0, t1, use0, use1, d0, d1, a: t0 ? (use0 ? t0.half : d0) : 0, mid: nd.len - d0 - d1, b: t1 ? (use1 ? t1.half : d1) : 0 };
  }
  // 구간을 실제로 가는 거리(m)
  function segLen(nd, noTurn) { const p = segParts(nd, noTurn); return p.a + p.mid + p.b; }
  // 구간 nd에서 실제로 간 거리 s(m)인 곳의 위치·기수
  function segPos(nd, s, noTurn) {
    const p = segParts(nd, noTurn);
    if (s < p.a) return p.use0 ? arcPos(p.t0, p.t0.th / 2 + (s / p.a) * p.t0.th / 2) : { e: nd.e + nd.ue * s, n: nd.n + nd.un * s, hdg: nd.hdg };
    if (s <= p.a + p.mid || !p.t1) { const x = p.d0 + (s - p.a); return { e: nd.e + nd.ue * x, n: nd.n + nd.un * x, hdg: nd.hdg }; }
    const u = Math.min(p.b, s - p.a - p.mid);
    if (p.use1) return arcPos(p.t1, (u / p.b) * p.t1.th / 2);
    const x = nd.len - p.d1 + u;
    return { e: nd.e + nd.ue * x, n: nd.n + nd.un * x, hdg: nd.hdg };
  }
  // 절차선(표시용) 조각: 구간의 세 부분을 각각 [동, 북, 고도(ft)] 점 배열로 냄
  function segPieces(nd, noTurn) {
    const p = segParts(nd, noTurn), L = p.a + p.mid + p.b;
    const at = s => { const q = segPos(nd, s, noTurn); return [q.e, q.n, nd.alt + (nd.nx.alt - nd.alt) * s / L]; };
    const run = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => at(a + (b - a) * i / n));
    const out = [];
    if (p.a) out.push(run(0, p.a, p.use0 ? 10 : 1));
    out.push(run(p.a, p.a + p.mid, 1));
    if (p.b) out.push(run(p.a + p.mid, L, p.use1 ? 10 : 1));
    return out;
  }

  // 구간 nd에 들어선 뒤 t초(지상 대기 제외)의 위치·속도. noTurn 경로점에서 호를 쓰지 않는 경우는 그만큼 길이 길고 시간도 더 걸림
  function segDur(nd, noTurn) { return segLen(nd, noTurn) / ((nd.v0 + nd.v1) / 2); }
  // vEnd: 구간 끝 속도를 바꿀 때(대기하는 회차에 기점으로 들어올 때 대기 속도)
  function segState(nd, t, noTurn, vEnd) {
    const Lv = noTurn && (nd === noTurn || nd.nx === noTurn) ? segLen(nd, noTurn) : nd.L;
    const v1 = vEnd == null ? nd.v1 : vEnd;
    const dur = Lv / ((nd.v0 + v1) / 2);
    const a = (v1 - nd.v0) / dur;
    t = Math.max(0, Math.min(dur, t));
    const f = Math.min(1, (nd.v0 * t + 0.5 * a * t * t) / Lv);
    const q = segPos(nd, f * Lv, noTurn);
    return {
      e: q.e, n: q.n,
      alt: nd.alt + (nd.nx.alt - nd.alt) * f, gs: (nd.v0 + a * t) / KT,
      vs: (nd.nx.alt - nd.alt) / dur * 60, hdg: q.hdg, nd, ground: false, f,
    };
  }

  function routeAt(loop, tau) {
    const P = loop.period, nodes = loop.nodes;
    tau = ((tau % P) + P) % P;
    let nd = nodes[nodes.length - 1];
    for (let i = 0; i < nodes.length; i++) {
      if (tau < nodes[i].t0 + nodes[i].dwell + nodes[i].dur) { nd = nodes[i]; break; }
    }
    const lt = tau - nd.t0;
    if (lt < nd.dwell) return { e: nd.e, n: nd.n, alt: 0, gs: 0, vs: 0, hdg: nd.hdg, nd, ground: true, f: 0 };
    return segState(nd, lt - nd.dwell, null);
  }

  // 실증기 2대 + 가상기체 6대 (가상). 노선(순환 경로)에 차례로 배정하고 같은 노선 안에서는 간격을 고르게 둠.
  // R02는 기존 배정이 덜 흔들리도록 맨 뒤에 둠(2026-10-08 추가)
  const IDS = ['R01', 'V01', 'V02', 'V03', 'V04', 'V05', 'V06', 'R02'];
  const perLoop = LOOPS.map(() => []);
  IDS.forEach((id, i) => perLoop[i % LOOPS.length].push(id));
  // 출발 시각(위상) 배정: 버티포트마다 착륙·이륙 움직임이 겹치지 않도록(간격 PAD_SEPARATION_SEC) 차례로 고름.
  // 모든 노선의 주기가 같으므로 한 주기 안에서 겹치지 않으면 계속 겹치지 않음.
  const occupied = {}; // vp → [[시작, 끝], ...] (주기 내 시각)
  const SEP = C.PAD_SEPARATION_SEC;
  const movesOf = (loop, phase) => {
    const P = loop.period, m = x => ((x % P) + P) % P;
    return loop.stops.flatMap(st => [
      { vp: st.vp, s: m(st.tArr - st.landDur - phase), d: st.landDur, ac: loop },
      { vp: st.vp, s: m(st.tArr + st.dwell - phase), d: st.toDur, ac: loop },
    ]);
  };
  const clash = (a, b, P) => {
    // 원형 시간축(길이 P)에서 두 구간이 겹치지 않으면 앞뒤 빈틈의 합 + 두 길이 = P. 빈틈이 SEP보다 작으면 충돌.
    const gap1 = ((b.s - (a.s + a.d)) % P + P) % P;
    const gap2 = ((a.s - (b.s + b.d)) % P + P) % P;
    const disjoint = Math.abs(gap1 + gap2 + a.d + b.d - P) < 1e-6;
    return !disjoint || gap1 < SEP || gap2 < SEP;
  };
  const fits = (moves, P) => moves.every(mv => (occupied[mv.vp] || []).every(o => !clash(mv, o, P)));
  // 기준 순서: 중심 버티포트(노선망) 또는 첫 정차지의 착륙 시작을 주기를 기체 수로 나눈 시각에 맞추고,
  // 다른 버티포트에서 겹치면 앞뒤로 5초씩 옮겨 가며 찾음.
  const hubId = NET ? NET.hub : LOOPS[0].stops[0].vp;
  const AIRCRAFT = IDS.map((id, i) => {
    const li = i % LOOPS.length, loop = LOOPS[li], P = loop.period;
    const hs = loop.stops.find(st => st.vp === hubId) || loop.stops[0];
    const ideal = (hs.tArr - hs.landDur) - i * P / IDS.length;
    let phase = ideal;
    for (let k = 0; k < P / 5; k++) {
      const cand = ideal + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 5;
      if (fits(movesOf(loop, cand), P)) { phase = cand; break; }
    }
    movesOf(loop, phase).forEach(mv => (occupied[mv.vp] = occupied[mv.vp] || []).push({ ...mv, ac: id }));
    return { id, virtual: id[0] === 'V', type: id[0] === 'V' ? '가상기체' : '실증기(유인)', loop, phase };
  });
  const byId = Object.fromEntries(AIRCRAFT.map(a => [a.id, a]));

  // ---- 공중대기 ----
  // 기체가 섬에서 일찍 출발해 중심 버티포트 착륙 시각보다 먼저 도착하면 대기 기점에서 공중대기 후 정해진 시각에 착륙함.
  // 착륙 시각은 바뀌지 않으므로 이착륙 분리가 유지됨. 섬 이륙이 앞당겨지는 범위는 다른 기체와 겹치지 않게 제한함.
  AIRCRAFT.forEach(ac => {
    const lp = ac.loop;
    const n = lp.nodes;
    const fixIdx = n.findIndex(nd => nd.proc && nd.proc.hold && nd.seg === 0);
    if (fixIdx < 0) return;
    const island = lp.stops.find(st => st.vp !== n[fixIdx].proc.vp);
    const fixNode = n[fixIdx];
    // 대기하는 회차에는 기점을 상공 통과함(호를 그리지 않고 기점까지 곧게 가서 대기 경로로 들어가고, 기점에서 곧게 나옴).
    // 그만큼 기점 앞 구간(d1초)과 뒤 구간(d2초)이 더 걸리므로, 섬 출발을 d1+d2초 더 앞당겨 착륙 시각을 그대로 둠
    // 대기 진입·이탈 경로는 holdGeom(노선마다 한 번)에서 정함
    const g = holdGeom(lp);
    ac.hold = {
      ref: g.ref, alt: fixNode.alt, fixNode, pvNode: g.pv, g, d1: g.d1, d2: g.d2, extra: g.extra,
      tauD: island.tArr + island.dwell, tauF: fixNode.t0, island, maxLaps: 0,
    };
  });
  (function assignMaxLaps() {
    const P = AIRCRAFT[0].loop.period;
    const occ2 = {};
    Object.entries(occupied).forEach(([vp, list]) => { occ2[vp] = list.map(x => ({ ...x })); });
    AIRCRAFT.forEach(ac => {
      if (!ac.hold) return;
      const st = ac.hold.island;
      const s0 = ((st.tArr + st.dwell - ac.phase) % P + P) % P;
      const list = occ2[st.vp] || [];
      const mine = list.find(x => x.ac === ac.id && Math.abs(x.s - s0) < 1e-6);
      const others = list.filter(x => x !== mine);
      for (let laps = 2; laps >= 0; laps--) {
        const H = laps ? holdDur(ac.hold.g, laps) + ac.hold.extra : 0;
        const win = { s: ((s0 - H) % P + P) % P, d: st.toDur + H, ac: ac.id };
        // 앞당긴 출발이 섬 도착보다 앞서지 않게 함(지상에 30초는 남김)
        if (laps === 0 || (st.dwell - H >= 30 && others.every(o => !clash(win, o, P)))) {
          ac.hold.maxLaps = laps;
          if (mine) Object.assign(mine, win);
          break;
        }
      }
    });
    // 공중 간격 확인: 대기하면 기점에 일찍 와서 머무르므로, 그 시각에 기점 근처를 지나거나 대기하는 다른 기체와 겹칠 수 있음.
    // 기체마다 허용 바퀴 수(1..maxLaps)로 한 주기를 미리 돌려 보고, 다른 기체(그 기체의 허용 바퀴 수 0..maxLaps 모두)와
    // 수직 범위(±SEP_V_FT) 안에서 수평 거리가 주의 기준(SEP_H_M × SEP_CAUTION_FACTOR, 2초 간격으로 보므로 여유 15m)보다 가까워지면
    // 그 기체의 허용 바퀴 수를 줄임. 모든 노선의 주기가 같으므로 한 주기만 보면 됨
    const NEAR = C.SEP_H_M * C.SEP_CAUTION_FACTOR + 15, STEP = 2;
    const conflict = (a, la, b, lb) => {
      const h = a.hold, H = holdDur(h.g, la);
      const x0 = h.tauD - H - h.extra - 10, x1 = h.tauF + h.fixNode.dur + 10; // 대기 때문에 평소와 달라지는 구간(주기 안 시각)
      for (let x = x0; x <= x1; x += STEP) {
        const t = (x - a.phase) * 1000;
        const ka = routeWithHold(a, t, la);
        if (ka.ground) continue;
        const kb = routeWithHold(b, t, lb);
        if (kb.ground || Math.abs(kb.alt - ka.alt) >= C.SEP_V_FT) continue;
        if (Math.hypot(kb.e - ka.e, kb.n - ka.n) < NEAR) return true;
      }
      return false;
    };
    const bad = a => {
      for (let la = 1; la <= a.hold.maxLaps; la++) {
        for (const b of AIRCRAFT) {
          if (b === a) continue;
          const mb = b.hold ? b.hold.maxLaps : 0;
          for (let lb = 0; lb <= mb; lb++) if (conflict(a, la, b, lb)) return true;
        }
      }
      return false;
    };
    for (let pass = 0, changed = true; changed && pass < 6; pass++) {
      changed = false;
      AIRCRAFT.forEach(a => {
        while (a.hold && a.hold.maxLaps > 0 && bad(a)) { a.hold.maxLaps--; changed = true; }
      });
    }
  })();
  // 회차(m)별 공중대기 바퀴 수. 기체마다 10회차 묶음 안에서 2바퀴·1바퀴 횟수를 확률에 맞춰 고정하고 순서만 무작위로 섞음
  // (순수 무작위로 하면 짧은 시간대에 공중대기가 몰릴 수 있음). 결정적이라 모든 화면에서 같음.
  function holdLaps(ac, m) {
    if (!ac.hold || !ac.hold.maxLaps) return 0;
    const B = 10, blk = Math.floor(m / B), idx = ((m % B) + B) % B, ai = AC_INDEX[ac.id];
    const slots = Array.from({ length: B }, (_, i) => i);
    for (let i = B - 1; i > 0; i--) { const j = Math.floor(rnd(blk, ai, 20 + i) * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
    const n2 = ac.hold.maxLaps >= 2 ? Math.round(C.HOLD_PROB_2 * B) : 0;
    const n1 = Math.round(C.HOLD_PROB_1 * B) + (ac.hold.maxLaps >= 2 ? 0 : Math.round(C.HOLD_PROB_2 * B));
    const rank = slots.indexOf(idx);
    return rank < n2 ? 2 : rank < n2 + n1 ? 1 : 0;
  }
  // 기체 위치(공중대기 반영)
  // forceLaps: 회차와 상관없이 이 바퀴 수로 대기한다고 보고 계산함(대기 배정 때 공중 간격을 미리 확인하는 데 씀)
  function routeWithHold(ac, t, forceLaps) {
    const P = ac.loop.period;
    const tau = t / 1000 + ac.phase;
    const m = Math.floor(tau / P);
    const x = tau - m * P;
    const h = ac.hold;
    const laps = !h ? 0 : forceLaps != null ? forceLaps : holdLaps(ac, m);
    if (laps) {
      const H = holdDur(h.g, laps);
      // 대기하는 회차: 섬 출발을 앞당김(tA) → 기점까지 곧게 감 → 기점 상공에서 진입 기동·대기 시작(tH0) → 대기 끝(tH1) → 이탈 경로로 나옴
      const tA = h.tauD - H - h.extra, tH0 = h.tauF - H - h.d2, tH1 = h.tauF - h.d2;
      if (x >= tA && x < tH0) {
        const tau2 = x + H + h.extra; // 노선 시간축으로 옮긴 시각
        const r1 = tau2 >= h.pvNode.t0 ? segState(h.pvNode, tau2 - h.pvNode.t0, h.fixNode, HOLD_V) : routeAt(ac.loop, tau2);
        return { ...r1, holdEdge: tH0 - x };
      }
      if (x >= tH1 && x < h.tauF + h.fixNode.dur) return { ...fixExitState(h.g, x - tH1), holdEdge: x - tH1 };
      if (x >= tH0 && x < tH1) {
        // 진입 기동(첫 바퀴를 대신함) → 대기 경로
        const dist = (x - tH0) * HOLD_V, eLen = h.g.entryLen;
        const inEntry = !!h.g.entry && dist < eLen;
        const q = inEntry ? pathAt(h.g.entry.path, dist) : holdPos(h.ref, dist - eLen);
        const lap = dist < eLen ? 1 : Math.min(laps, 2 + Math.floor((dist - eLen) / HOLD_LAP_M));
        const nd = h.fixNode;
        return {
          e: q.e, n: q.n, alt: h.alt, gs: C.HOLD_SPEED_KT, vs: 0, hdg: q.hdg, nd, ground: false, f: 0,
          holding: { fix: h.ref.id, lap, laps, until: (m * P + tH1 - ac.phase) * 1000, entry: inEntry ? h.g.entry.type : null, entryLabel: inEntry ? h.g.entry.label : null },
        };
      }
    }
    const r0 = routeAt(ac.loop, x);
    if (laps && x >= h.tauF) r0.holdEdge = x - (h.tauF - h.d2);
    return r0;
  }

  // 시연 상황(가상). 기체마다 SCENARIO_SLOT_SEC 단위로 발생 여부·종류·지속 시간·시작 시점을 무작위로 정함.
  // 시각에 대한 결정적 난수라서 여러 창·여러 사람이 같은 시각에 같은 상황을 봄.
  // [종류, 비중, 최소 지속(초), 최대 지속(초)]
  const KINDS = [
    ['tlm_loss', 3, 15, 25],
    ['link_loss', 2.5, 20, 40], // 텔레메트리 링크 하나 두절(이중 구성은 남은 링크로 수신 유지)
    ['speed', 3, 20, 30],
    ['lateral', 2, 30, 40],
    ['adsb_mismatch', 1.5, 15, 25],
    ['loss', 1, 10, 16],
    ['descent', 0.5, 14, 14],
  ];
  const WSUM = KINDS.reduce((a, k) => a + k[1], 0);
  const AC_INDEX = Object.fromEntries(IDS.map((id, i) => [id, i]));
  function rnd(a, b, c) {
    let h = Math.imul(a, 374761393) ^ Math.imul(b + 1, 668265263) ^ Math.imul(c + 7, 2246822519) ^ 0x9e3779b9;
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function activeEvent(id, t) {
    const SLOT = C.SCENARIO_SLOT_SEC;
    const sec = t / 1000;
    const slot = Math.floor(sec / SLOT);
    const ai = AC_INDEX[id];
    if (rnd(slot, ai, 1) >= C.SCENARIO_EVENT_PROB) return null;
    let r = rnd(slot, ai, 2) * WSUM;
    let kind = KINDS[0];
    for (const k of KINDS) { if ((r -= k[1]) < 0) { kind = k; break; } }
    const dur = Math.round(kind[2] + rnd(slot, ai, 3) * (kind[3] - kind[2]));
    const a = Math.floor(rnd(slot, ai, 4) * (SLOT - dur));
    const u = sec - slot * SLOT - a;
    if (u < 0 || u >= dur) return null;
    return { kind: kind[0], u, dur, start: (slot * SLOT + a) * 1000, pick: rnd(slot, ai, 6) };
  }
  const inWin = (w, t) => w && t >= w.from && t < w.to;

  // 수신 두절 시작 시각(두절 중이 아니면 null)
  function lossStart(id, t, ov) {
    const ev = activeEvent(id, t);
    if (ev && ev.kind === 'loss') return ev.start;
    const w = ov && ov.loss && ov.loss[id];
    if (inWin(w, t)) return w.from;
    return null;
  }

  function kin(ac, t) {
    const r = routeWithHold(ac, t);
    const ev = activeEvent(ac.id, t);
    // 경로 이탈 폭은 저고도(700ft 미만)에서 줄어 착륙·지상에서는 0이 됨
    const lowFade = Math.max(0, Math.min(1, (r.alt - 700) / 400));
    // 공중대기 중에는 경로 이탈 없음. 대기 진입 전·후 20초 동안 이탈 폭을 서서히 줄이고 늘림
    const holdFade = r.holdEdge == null ? 1 : Math.max(0, Math.min(1, r.holdEdge / 20));
    // 경로가 꺾이는 경로점 앞뒤 400m에서는 이탈 폭을 줄여 모퉁이에서 위치가 튀지 않게 함
    const cornerFade = r.holding || r.ground ? 0 : Math.max(0, Math.min(1, Math.min(r.f * r.nd.len, (1 - r.f) * r.nd.len) / 400));
    const off = ev && ev.kind === 'lateral' && !r.holding ? 320 * Math.sin(Math.PI * ev.u / ev.dur) * lowFade * holdFade * cornerFade : 0;
    const hr = r.hdg * Math.PI / 180; // 이탈 방향은 지금 기수의 오른쪽(선회 중에도 맞게)
    const e = r.e + Math.cos(hr) * off, n = r.n - Math.sin(hr) * off;
    const vs = ev && ev.kind === 'descent' && !r.ground ? -1500 : r.vs;
    const gs = ev && ev.kind === 'speed' && !r.ground ? r.gs + 30 : r.gs;
    return { ...r, e, n, off, vs, gs, ev };
  }

  // 자세(가상 값, 도): 3차원 보기에서 기체를 기울여 그리는 데 씀. 판정 항목에는 쓰지 않음.
  // - 피치: 수직속도와 속도로 본 비행 경로각(앞뒤 2초 평균). ±15도로 제한
  // - 롤: 기수 변화율과 속도로 본 정상 선회 경사각 atan(v·ω/g). 기수 변화율은 앞뒤 2초·5초 구간의 평균이라
  //   경로점에서 꺾일 때 몇 초에 걸쳐 기울었다가 돌아옴. 오른쪽 선회가 +, ±30도로 제한
  // - 지상에서는 둘 다 0. 시각에 대한 결정적 함수이므로 여러 창이 같은 값을 냄
  const ATT_W1 = 2000, ATT_W2 = 5000;
  function attitude(ac, t, k) {
    if (k.ground) return { pitch: 0, roll: 0 };
    const a1 = kin(ac, t - ATT_W1), b1 = kin(ac, t + ATT_W1), a2 = kin(ac, t - ATT_W2), b2 = kin(ac, t + ATT_W2);
    const vs = ((a1.ground ? 0 : a1.vs) + k.vs + (b1.ground ? 0 : b1.vs)) / 3;       // fpm
    const gs = Math.max(8, (a1.gs + k.gs + b1.gs) / 3 * KT);                          // m/s
    const pitch = clampAbs(Math.atan2(vs * 0.00508, gs) * 180 / Math.PI, 15);
    const rate = (a, b, w) => (a.ground || b.ground ? 0 : wrap180(b.hdg - a.hdg) * Math.PI / 180 / (2 * w / 1000)); // rad/s
    const omega = (rate(a1, b1, ATT_W1) + rate(a2, b2, ATT_W2)) / 2;
    const roll = clampAbs(Math.atan(k.gs * KT * omega / G) * 180 / Math.PI, 30);
    return { pitch: Math.round(pitch * 10) / 10, roll: Math.round(roll * 10) / 10 };
  }

  const mismatchM = ev => 450 * Math.min(1, ev.u / 2);

  // 텔레메트리 링크 상태: 구성(이중/단일)과 두절된 링크
  const linksOf = ac => (C.TLM_LINKS && C.TLM_LINKS[ac.id]) || ['LORA'];
  const linkLabel = name => (C.TLM_LINK_LABEL && C.TLM_LINK_LABEL[name]) || name;
  function tlmState(ac, ev) {
    const links = linksOf(ac);
    let lost = [];
    if (ev && ev.kind === 'tlm_loss') lost = links.slice();
    if (ev && ev.kind === 'link_loss') lost = [links[Math.min(links.length - 1, Math.floor(ev.pick * links.length))]];
    return { links, lost, allLost: lost.length === links.length, dual: links.length > 1 };
  }

  // 판정 항목 (기획서 7장 판정 항목).
  // 규칙 이름은 interfaces/rule_catalog.toml, 요구사항 번호는 docs/requirements.md(가안)를 따름.
  // 규칙이 아직 없는 항목은 '미등록'으로 두며 결과는 '미적용'으로 표시함.
  const ITEM_DEFS = [
    ['lateral', '경로 이탈', 'cross_track', 'REQ-ENG-010'],
    ['altitude', '고도 편차', 'altitude_deviation', 'REQ-ENG-011'],
    ['speed', '속도 범위', 'ground_speed', 'REQ-ENG-012'],
    ['descent', '강하율', 'vertical_speed', 'REQ-ENG-013'],
    ['separation', '기체 간 간격', 'horizontal_separation', 'REQ-ENG-014'],
    ['link', '통신·데이터 상태', 'POLICY_RULE_MISMATCH / SINGLE_SOURCE', 'REQ-ENG-007'],
    ['schedule', '일정 준수', '미등록', '—'],
    ['weather', '환경 조건', '미등록', '—'],
    ['pad', '착륙장 상태', '미등록', '—'],
    ['transition', '중단접근·전환 수행', '미등록', '—'],
  ];

  // 기체 간 간격(REQ-ENG-014 모사): 수직 범위(±SEP_V_FT) 안에 있는 다른 공중 기체와의 최소 수평 거리.
  // 지상(착륙장)에 있는 기체는 착륙장 이착륙 분리로 다루므로 대상에서 뺌.
  function sepOf(ac, t, k) {
    if (k.ground) return null;
    let best = null;
    AIRCRAFT.forEach(o => {
      if (o === ac) return;
      const ko = kin(o, t);
      if (ko.ground || Math.abs(ko.alt - k.alt) >= C.SEP_V_FT) return;
      const h = Math.hypot(ko.e - k.e, ko.n - k.n);
      if (!best || h < best.h) best = { h, other: o.id, dv: Math.abs(ko.alt - k.alt) };
    });
    return best || { h: null };
  }

  function evalItems(ac, t, k, sep) {
    const ev = k.ev;
    const r = {};
    const set = (key, status, value) => { r[key] = { status, value }; };
    const off = Math.abs(k.off);
    set('lateral', ev && ev.kind === 'lateral' ? (off < 80 ? 'normal' : off < 180 ? 'caution' : 'warning') : 'normal', `${off.toFixed(0)} m`);
    const altDev = 12 * Math.sin(t / 7000 + ac.phase);
    set('altitude', 'normal', `${altDev >= 0 ? '+' : ''}${altDev.toFixed(0)} ft`);
    set('speed', ev && ev.kind === 'speed' && !k.ground ? 'caution' : 'normal', `${k.gs.toFixed(0)} kt`);
    let ds = 'normal';
    if (ev && ev.kind === 'descent' && !k.ground) ds = ev.u < 4 ? 'warning' : 'emergency';
    set('descent', ds, `${k.vs.toFixed(0)} fpm`);
    if (!sep) set('separation', 'normal', '지상(대상 아님)');
    else if (sep.h == null) set('separation', 'normal', `수직 범위 ±${C.SEP_V_FT} ft 안 기체 없음`);
    else {
      const ss = sep.h < C.SEP_H_M ? 'warning' : sep.h < C.SEP_H_M * C.SEP_CAUTION_FACTOR ? 'caution' : 'normal';
      set('separation', ss, `${(sep.h / 1000).toFixed(2)} km · ${sep.other} · 수직 간격 ${Math.round(sep.dv)} ft (최소 ${C.SEP_H_M} m)`);
    }
    let ls = 'normal', lv = '두 경로 정상';
    const ts = tlmState(ac, ev);
    if (ts.allLost) { ls = 'caution'; lv = '텔레메트리 두절, ADS-B 단독 감시'; }
    else if (ts.lost.length) { ls = 'caution'; lv = `${linkLabel(ts.lost[0])} 두절, ${linkLabel(ts.links.find(l => !ts.lost.includes(l)))} 단독(이중화 상실)`; }
    if (ev && ev.kind === 'adsb_mismatch') { ls = 'warning'; lv = `경로 간 위치 차 ${mismatchM(ev).toFixed(0)} m`; }
    set('link', ls, lv);
    // 이중화 상실은 판정 엔진의 정책 규칙 POLICY_RULE_LINK_REDUNDANCY로 옴(수준은 정책값 link_redundancy_level, 시안은 주의)
    if (ts.lost.length && !ts.allLost && !(ev && ev.kind === 'adsb_mismatch') && !(C.TLM_CONFIG_UNSET || []).includes(ac.id)) r.link.rule = 'POLICY_RULE_LINK_REDUNDANCY';
    set('schedule', 'na', '대응표 미입력');
    set('weather', 'na', '대응표 미입력');
    set('pad', 'na', '대응표 미입력');
    set('transition', 'na', '대응표 미입력');

    let status = 'normal', cause = null;
    const items = ITEM_DEFS.map(([key, label, rule, req]) => {
      const it = { key, label, rule, req, ...r[key] };
      if (it.status !== 'na' && TMS.STATUS[it.status].rank < TMS.STATUS[status].rank) { status = it.status; cause = label; }
      return it;
    });
    return { status, cause, items };
  }

  function buildRecord(ac, t, ov) {
    const k = kin(ac, t);
    const [lat, lon] = toLL(k.e, k.n);
    const j = evalItems(ac, t, k, sepOf(ac, t, k));
    const ev = k.ev;

    // 입력 경로 (텔레메트리 0.2초, ADS-B 0.5초 갱신 가정)
    // 경로·링크 이름은 조회 API 상태 JSON(interfaces/api_format.md)을 따름:
    //   paths 키 ADSB·TELEMETRY/LORA·TELEMETRY/MANET, fused.links.LORA·MANET {age_ms, missed_cycles}(받은 적 없으면 null),
    //   이중화 상실은 판정 사유 LINK_REDUNDANCY_LOST
    // 끊긴 링크는 마지막 수신 위치를 유지함
    const ts = tlmState(ac, ev);
    const tlmPaths = {};
    const links = { LORA: null, MANET: null };
    ts.links.forEach(name => {
      const lost = ts.lost.includes(name);
      const tl = lost ? ev.start : t;
      const kl = lost ? kin(ac, ev.start) : k;
      const ll = lost ? toLL(kl.e, kl.n) : [lat, lon];
      tlmPaths[`TELEMETRY/${name}`] = { state: lost ? 'lost' : 'ok', t_last: tl, lat: ll[0], lon: ll[1], alt_ft: kl.alt };
      links[name] = { age_ms: t - tl, missed_cycles: Math.floor((t - tl) / 200) };
    });
    // 구성 미지정(telemetry_links = [])이면 이중화 판정을 하지 않음
    const unset = (C.TLM_CONFIG_UNSET || []).includes(ac.id);
    const reasons = !unset && ts.dual && ts.lost.length && !ts.allLost ? ['LINK_REDUNDANCY_LOST'] : [];
    const ta = Math.floor(t / 500) * 500;
    const ka = kin(ac, ta);
    let ae = ka.e, an = ka.n;
    if (ev && ev.kind === 'adsb_mismatch') { const m = mismatchM(ev); ae += m * 0.8; an += m * 0.6; }
    const all = toLL(ae, an);
    const adsb = { state: 'ok', t_last: ta, lat: all[0], lon: all[1], alt_ft: ka.alt };
    let fusion;
    if (ev && ev.kind === 'adsb_mismatch') fusion = { flag: 'mismatch', diff_m: mismatchM(ev) };
    else if (ts.allLost) fusion = { flag: 'single', diff_m: null };
    else fusion = { flag: 'ok', diff_m: 5 + 3 * Math.sin(t / 3000 + ac.phase) };

    let proc;
    if (k.holding) proc = { id: k.nd.proc.id, ver: k.nd.proc.ver, kind: '공중대기', vp: k.nd.proc.vp, seg: k.nd.seg, segCount: k.nd.proc.segCount, segFrac: 0, hold: k.holding, label: `공중대기 ${k.holding.fix} (${k.holding.lap}/${k.holding.laps}바퀴${k.holding.entryLabel ? ` · ${k.holding.entryLabel}` : ''})` };
    else if (k.ground) proc = { id: null, label: `${k.nd.proc.vp} 지상 대기` };
    else if (k.nd.proc) proc = { id: k.nd.proc.id, ver: k.nd.proc.ver, kind: k.nd.proc.kind, vp: k.nd.proc.vp, seg: k.nd.seg, segCount: k.nd.proc.segCount, segFrac: k.f, label: `${k.nd.proc.id} · S${k.nd.seg + 1}` };
    else proc = { id: null, label: '이동 구간(절차 외)' };

    const sigBad = ov && ov.sig && inWin(ov.sig[ac.id], t);
    const att = attitude(ac, t, k);
    return {
      id: ac.id, virtual: ac.virtual, type: ac.type, t, info_state: 'valid',
      status: j.status, cause: j.cause, items: j.items, reasons,
      fused: { lat, lon, alt_ft: k.alt, gs_kt: k.gs, vs_fpm: k.vs, hdg: k.hdg, pitch: att.pitch, roll: att.roll, ground: k.ground, links },
      paths: { ADSB: adsb, ...tlmPaths }, fusion, proc,
      // 기체별 텔레메트리 구성(조회 API telemetry_links, 운항 배정 순서). 미배정·구성 미지정은 빈 목록
      telemetry_links: unset ? [] : ts.links,
      versions: { procedure: proc.id ? `${proc.id} v${proc.ver}` : '—', policy: VERSIONS.policy, ruleset: VERSIONS.ruleset },
      sig: sigBad ? 'mock-tampered' : 'mock-valid',
    };
  }

  // 최신 판정 결과 조회 (조회 API 모사)
  // 서버 시각 동기 모사: 평소 정상(오차 1ms 안팎). 무작위(시각 결정적) 또는 데모 제어로 '주의'·'보고 없음' 구간이 생김
  function clockEvent(t, ov) {
    if (ov && ov.clock && inWin(ov.clock, t)) return ov.clock;
    const S0 = C.CLOCK_SLOT_SEC * 1000, slot = Math.floor(t / S0);
    if (rnd(slot, 97, 1) >= C.CLOCK_EVENT_PROB) return null;
    const from = slot * S0 + Math.floor(rnd(slot, 97, 2) * (S0 - 160000)), dur = 60000 + Math.floor(rnd(slot, 97, 3) * 90000);
    const r = rnd(slot, 97, 4);
    return t >= from && t < from + dur ? { kind: r < 0.65 ? 'attention' : r < 0.85 ? 'no_report' : 'no_file', from, to: from + dur, sign: rnd(slot, 97, 5) < 0.5 ? -1 : 1 } : null;
  }
  function clockAt(t, ov) {
    const R = C.CLOCK_REPORT_SEC;
    const base = tt => ({ synced: true, stratum: 1, offset_ms: +(0.4 * Math.sin(tt / 47000)).toFixed(2), error_ms: +(0.8 + 0.2 * Math.sin(tt / 61000)).toFixed(2), ref: 'GPS0 (가상)' });
    const ev = clockEvent(t, ov);
    if (ev && ev.kind === 'attention') {
      // 시각 오차가 기준을 넘음(서서히 벌어졌다가 기준 안으로 돌아오기 전까지 주의)
      const u = (t - ev.from) / (ev.to - ev.from);
      // 오차 방향(빠름 + / 느림 -)은 발생마다 무작위. 데모 제어 주입은 시작 시각으로 번갈아 정함. 최대 오차 추정은 크기라 양수
      const off = C.CLOCK_OFFSET_MAX_MS * (1.2 + 0.8 * Math.sin(Math.PI * u));
      const sign = ev.sign || (Math.floor(ev.from / 1000) % 2 ? -1 : 1);
      return { ...base(t), state: 'ATTENTION', offset_ms: +(sign * off).toFixed(2), error_ms: +(off * 1.3).toFixed(2), age_s: Math.floor((t / 1000) % R) };
    }
    // 상태 파일 없음: 조회 API(interfaces/api_format.md 0.2, clock_json)는 값 칸을 null로 보냄
    if (ev && ev.kind === 'no_file') return { state: 'NO_REPORT', synced: false, stratum: null, offset_ms: null, error_ms: null, ref: null, age_s: null };
    if (ev && ev.kind === 'no_report') {
      // 상태 파일 갱신이 멈춤: 마지막 값을 유지하고 나이가 늘어 기준(CLOCK_MAX_AGE_S)을 넘으면 보고 없음
      const last = Math.floor(ev.from / (R * 1000)) * R * 1000;
      const age = Math.floor((t - last) / 1000);
      return { ...base(last), state: age > C.CLOCK_MAX_AGE_S ? 'NO_REPORT' : 'OK', age_s: age };
    }
    return { ...base(t), state: 'OK', age_s: Math.floor((t / 1000) % R) };
  }

  // 정기 백업 모사: 매일 같은 시각 실행, 날짜별 결정적 난수로 가끔 실패. 성공 이력이 7일 안에 없으면 성공 없음
  function backupAt(t) {
    const D = 86400000, H = C.BACKUP_HOUR_UTC * 3600000;
    const day = Math.floor((t - H) / D);
    const okOn = d => rnd(d, 98, 1) >= C.BACKUP_FAIL_PROB;
    const runAt = d => d * D + H;
    const setName = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    let succ = null;
    for (let d = day; d > day - 7; d--) if (okOn(d)) { succ = runAt(d); break; }
    const lastOk = okOn(day);
    const age = succ == null ? null : Math.floor((t - succ) / 1000);
    const att = !lastOk || succ == null || age > C.BACKUP_MAX_AGE_H * 3600;
    return { state: att ? 'ATTENTION' : 'OK', last_run_ok: lastOk, age_s: age, set: succ == null ? null : setName(succ) };
  }

  function sample(t, ov) {
    if (ov && ov.feedDown) return { ok: false, t };
    return {
      ok: true, t,
      receivers: { adsb: 'ok', lora: 'ok', manet: 'ok' },
      // 서버 시각 동기 요약(가상 값). 조회 API 실시간 상태 JSON 최상위 clock(interfaces/api_format.md 0.2, REQ-API-007)과 같은 칸
      clock: clockAt(t, ov),
      // 정기 백업 요약(가상 값). 조회 API 실시간 상태 JSON 최상위 backup(interfaces/api_format.md 0.3, REQ-API-007)과 같은 칸
      backup: backupAt(t),
      records: AIRCRAFT.map(ac => {
        const s = lossStart(ac.id, t, ov);
        if (s == null) return buildRecord(ac, t, ov);
        // 두절 직후에는 새 판정이 없고(마지막 판정 유지), 기준 주기 수를 넘으면 판정 엔진이 정보 없음(NO_INFO)을 냄
        if (!TMS.isStale(t - s)) return buildRecord(ac, s, ov);
        return { id: ac.id, virtual: ac.virtual, type: ac.type, t, info_state: 'no_info', status: null, sig: 'mock-valid' };
      }),
    };
  }

  // 판정 상태 (이력 계산용). 수신 두절이 정보 없음 기준을 넘으면 nodata.
  function statusOf(id, t, ov) {
    const ac = byId[id];
    const s = lossStart(id, t, ov);
    if (s != null && TMS.isStale(t - s)) return { status: 'nodata', cause: '수신 두절' };
    const tt = s != null ? s : t;
    const kt = kin(ac, tt);
    const j = evalItems(ac, tt, kt, sepOf(ac, tt, kt));
    return { status: j.status, cause: j.cause };
  }

  // 상태 전환 이력 조회 (기록 조회 모사). (t0, t1] 구간
  function events(t0, t1, ov) {
    const out = [];
    const step = C.TICK_MS;
    const start = Math.floor(t0 / step) * step;
    AIRCRAFT.forEach(ac => {
      let prev = statusOf(ac.id, start, ov).status;
      for (let t = start + step; t <= t1; t += step) {
        const cur = statusOf(ac.id, t, ov);
        if (cur.status !== prev) {
          out.push({ id: `${ac.id}@${t}@${cur.status}`, t, ac: ac.id, virtual: ac.virtual, from: prev, to: cur.status, cause: cur.status === 'normal' ? '해제' : cur.cause });
          prev = cur.status;
        }
      }
    });
    return out.sort((a, b) => a.t - b.t);
  }

  // 항적 조회 (기록 조회 모사)
  function track(id, t0, t1, step, ov) {
    const ac = byId[id];
    const out = [];
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
      if (lossStart(id, t, ov) != null) continue;
      const k = kin(ac, t);
      const ll = toLL(k.e, k.n);
      out.push([t, ll[0], ll[1], k.alt, attitude(ac, t, k).roll]); // [시각, 위도, 경도, 고도(ft), 롤(도, 가상 값)]
    }
    return out;
  }

  // 서명 검증 (시안: 모사 값 비교). 운영에서는 게이트웨이·조회 API 서명 방식 확정 후 교체.
  function verify(rec) { return rec.sig === 'mock-valid'; }

  // 버티포트 운항일정 조회(가상). [t0, t1] 구간의 입항·출항.
  // 계획 시각은 각본상 지연(0~3분, 일부 조기)을 뺀 분 단위 값이며, 예상·실제 시각은 모사 비행 시각임.
  const DELAYS = [0, 0, 60, 0, 120, -60, 0, 180];
  function schedule(vp, t0, t1) {
    const arrivals = [], departures = [];
    AIRCRAFT.forEach((ac, ai) => {
      const P = ac.loop.period;
      ac.loop.stops.forEach((st, si) => {
        if (st.vp !== vp) return;
        const base = st.tArr - ac.phase;
        const m0 = Math.floor((t0 / 1000 - base - P) / P);
        const m1 = Math.ceil((t1 / 1000 - base + P) / P);
        for (let m = m0; m <= m1; m++) {
          const tArr = (base + m * P) * 1000;
          const tDep = tArr + st.dwell * 1000;
          const key = (ai * 31 + si * 7 + ((m % 97) + 97)) % DELAYS.length;
          const off = DELAYS[key] * 1000;
          const plan = t => Math.round((t - off) / 60000) * 60000;
          // 공중대기: 중심 착륙(이 회차 시작 시각 = 직전 회차 귀환)과 섬 출발(이 회차)에 반영
          const hd = ac.hold;
          const isHub = hd && st.arrProc.hold;
          const lapsArr = isHub ? holdLaps(ac, m - 1) : 0;
          const lapsDep = hd && st === hd.island ? holdLaps(ac, m) : 0;
          if (tArr >= t0 && tArr <= t1) {
            const H = lapsArr ? holdDur(hd.g, lapsArr) * 1000 : 0;
            const fixAt = isHub ? tArr - (P - hd.tauF) * 1000 : null;
            arrivals.push({ id: `${ac.id}@A${tArr}`, ac: ac.id, virtual: ac.virtual, vp, from: st.from, proc: st.arrProc.id,
              plan: plan(tArr), tStart: tArr - st.appDur * 1000, tEvent: tArr, landMs: st.landDur * 1000,
              hold: lapsArr ? { fix: st.arrProc.hold, laps: lapsArr, start: fixAt - H - hd.d2 * 1000, end: fixAt - hd.d2 * 1000, lapMs: HOLD_LAP_SEC * 1000, entryMs: hd.g.entryLen / HOLD_V * 1000 } : null });
          }
          const tDepAct = tDep - (lapsDep ? holdDur(hd.g, lapsDep) + hd.extra : 0) * 1000;
          if (tDepAct >= t0 && tDepAct <= t1) {
            departures.push({ id: `${ac.id}@D${tDep}`, ac: ac.id, virtual: ac.virtual, vp, to: st.to, proc: st.depProc.id,
              plan: plan(tDep), tPad: tArr, tEvent: tDepAct, tEnd: tDepAct + st.depDur * 1000, toMs: st.toDur * 1000, early: lapsDep > 0 });
          }
        }
      });
    });
    const by = (a, b) => a.tEvent - b.tEvent;
    return { arrivals: arrivals.sort(by), departures: departures.sort(by) };
  }

  // 검증용: 버티포트별 이착륙 움직임 목록(주기 내 시각)과 최소 간격
  function padCheck() {
    const out = {};
    Object.entries(occupied).forEach(([vp, list]) => {
      const P = AIRCRAFT[0].loop.period;
      const xs = list.slice().sort((a, b) => a.s - b.s);
      let minGap = Infinity;
      // 서로 다른 기체 사이의 간격만 봄(같은 기체의 착륙→이륙은 동시에 일어날 수 없음)
      xs.forEach((a, i) => { const b = xs[(i + 1) % xs.length]; if (a.ac === b.ac) return; const g = ((b.s - (a.s + a.d)) % P + P) % P; minGap = Math.min(minGap, g); });
      out[vp] = { moves: xs.length, minGapSec: Math.round(minGap) };
    });
    return out;
  }

  TMS.mock = { AIRCRAFT, PROCS, VERTIPORTS, HOLDS, HOLD_AREAS, VFR_POINTS, HOLD_LAP_SEC, VERSIONS, ITEM_DEFS, sample, events, track, verify, toLL, schedule, vpName, padCheck };
})();
