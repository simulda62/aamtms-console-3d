/* 스트림덱+(Elgato Stream Deck +) 연결
 *
 * 브라우저의 장치 읽기 기능(WebHID, 크롬·엣지)으로 스트림덱+를 직접 읽고, 단추·터치 띠에 그림을 그려 보냄.
 * Elgato 스트림덱 프로그램을 거치지 않음(그 프로그램이 장치를 쓰고 있으면 열지 못하거나 그림이 서로 덮일 수 있음).
 *
 * 배치(2026-12-06 사용자 선택)
 *   단추 윗줄 4개  : 보기 프리셋 1~4 (이름을 그려 주고, 지금 그 시점이면 강조)
 *   단추 아랫줄 4개: 2D/3D 전환 · 처음 위치 · 따라가기 · 실시간
 *   다이얼 1~3     : 방향 · 기울기 · 확대(3차원 보기에서만)
 *   다이얼 4       : 돌리면 기체 선택(다음·이전), 누르면 따라가기
 *   터치 띠        : 다이얼마다 이름과 지금 값
 *
 * 신호 형식(스트림덱+, 제조사 0x0fd9 · 제품 0x0084)
 *   받기  묶음 1: [0]=종류(0 단추, 2 터치, 3 다이얼). 단추는 [3..10]=눌림, 다이얼은 [3]=1 돌림/0 누름 · [4..7]=값
 *   보내기 묶음 2: 단추 그림 [0x07, 단추, 끝, 길이(2), 쪽(2), JPEG…] · 띠 그림 [0x0c, x(2), y(2), 너비(2), 높이(2), 끝, 쪽(2), 길이(2), 0, JPEG…]
 *   설정  묶음 3: 밝기 [0x08, %] · 처음 상태로 [0x02]
 *   그림은 JPEG(단추 120×120, 띠 800×100)이며 1024바이트씩 나눠 보냄
 * 화면 값을 그대로 보여 주고 화면에 있는 기능만 부름(표시 전용 원칙: 값이 없으면 "—")
 */
(function () {
  'use strict';
  const TMS = (window.TMS = window.TMS || {});
  const hid = navigator.hid || null;
  const VID = 0x0fd9, PID = 0x0084;
  const KEYS = 8, DIALS = 4, KEY_PX = 120, STRIP_W = 800, STRIP_H = 100, SEG_W = STRIP_W / DIALS;
  const PKT = 1023;                       // 묶음 번호를 뺀 한 묶음 길이
  const STORE_KEY = 'aamtms.streamdeck.v1';
  // 다이얼 한 칸에 바뀌는 양: 방향(도), 기울기(도), 확대(단계)
  const STEP = { bearing: 5, pitch: 2.5, zoom: 0.15 };
  const SYNC_MS = 200;
  const COL = { bg: '#161616', line: '#2c2c2c', text: '#f2f2f2', muted: '#858585', dim: '#4a4a4a', accent: '#2dd4bf' };
  const WORDS = {
    view: ['보기', 'VIEW'], fit: ['처음 위치', 'Reset view'], follow: ['따라가기', 'Follow'], live: ['실시간', 'LIVE'],
    bearing: ['방향', 'Heading'], pitch: ['기울기', 'Tilt'], zoom: ['확대', 'Zoom'], aircraft: ['기체', 'Aircraft'],
  };
  const word = k => WORDS[k][TMS.i18n && TMS.i18n.lang === 'en' ? 1 : 0];

  let dev = null, bright = 70, timer = 0;
  let keyDown = [], dialDown = [];
  const sigs = {};                        // 자리마다 마지막으로 그린 내용(같으면 다시 보내지 않음)
  const jobs = new Map();                 // 보낼 그림(자리마다 가장 새 것 하나)
  let pumping = false;

  // ---------- 장치로 보내기 ----------
  async function sendImage(head, headLen, jpeg) {
    const room = PKT - headLen;
    for (let page = 0, at = 0; at < jpeg.length || page === 0; page++, at += room) {
      const chunk = jpeg.subarray(at, at + room);
      const data = new Uint8Array(PKT);
      head(data, chunk.length, page, at + room >= jpeg.length ? 1 : 0);
      data.set(chunk, headLen);
      await dev.sendReport(0x02, data);
    }
  }
  const sendKey = (i, jpeg) => sendImage((d, len, page, last) => { d.set([0x07, i, last, len & 255, len >> 8, page & 255, page >> 8]); }, 7, jpeg);
  const sendStrip = (x, w, jpeg) => sendImage((d, len, page, last) => {
    d.set([0x0c, x & 255, x >> 8, 0, 0, w & 255, w >> 8, STRIP_H & 255, STRIP_H >> 8, last, page & 255, page >> 8, len & 255, len >> 8, 0]);
  }, 15, jpeg);
  async function feature(bytes) {
    const data = new Uint8Array(31);
    data.set(bytes);
    try { await dev.sendFeatureReport(0x03, data); } catch (err) { /* 장치가 빠졌으면 끊김 처리에서 정리함 */ }
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (jobs.size && dev) {
        const [slot, job] = jobs.entries().next().value;
        jobs.delete(slot);
        await job();
      }
    } catch (err) {
      jobs.clear();
    } finally {
      pumping = false;
    }
  }
  // 그림 한 장을 그려 JPEG로 바꾼 뒤 보낼 줄에 넣음. 내용(sig)이 그대로면 아무것도 하지 않음
  function paint(slot, sig, w, h, draw, send) {
    if (sigs[slot] === sig) return;
    sigs[slot] = sig;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    g.fillStyle = COL.bg; g.fillRect(0, 0, w, h);
    draw(g);
    cv.toBlob(async blob => {
      if (!blob || !dev || sigs[slot] !== sig) return;
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      jobs.set(slot, () => send(jpeg));
      pump();
    }, 'image/jpeg', 0.92);
  }

  // ---------- 그리기 ----------
  const fonts = () => {
    const cs = getComputedStyle(document.body);
    return { sans: cs.fontFamily || 'sans-serif', mono: (cs.getPropertyValue('--mono') || '').trim() || 'monospace' };
  };
  // 글을 너비에 맞춰 줄 나눔(띄어쓰기 기준, 한 낱말이 너무 길면 글자 단위). 줄 수를 넘으면 마지막 줄 끝을 …로
  function wrap(g, text, maxW, maxLines) {
    const lines = [];
    let cur = '';
    const put = piece => {
      if (g.measureText(cur + piece).width <= maxW || !cur) { cur += piece; return; }
      lines.push(cur.trimEnd()); cur = piece.trimStart();
    };
    String(text).split(/(\s+)/).forEach(tok => {
      if (g.measureText(tok).width <= maxW) put(tok);
      else Array.from(tok).forEach(ch => { if (g.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ''; } cur += ch; });
    });
    if (cur.trim()) lines.push(cur.trimEnd());
    if (lines.length > maxLines) {
      lines.length = maxLines;
      let last = lines[maxLines - 1];
      while (last && g.measureText(last + '…').width > maxW) last = last.slice(0, -1);
      lines[maxLines - 1] = last + '…';
    }
    return lines;
  }
  // 단추 그림: 왼쪽 위 작은 글(cap), 가운데 글(text), 켜짐이면 아래에 강조 띠
  function drawKey(g, o) {
    const f = fonts();
    if (o.cap) { g.font = `600 15px ${f.mono}`; g.fillStyle = o.off ? COL.dim : COL.muted; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(o.cap, 10, 9); }
    if (o.text) {
      g.font = o.big ? `600 38px ${f.mono}` : `600 20px ${f.sans}`;
      g.fillStyle = o.off ? COL.dim : o.on ? COL.accent : COL.text;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const lines = o.big ? [o.text] : wrap(g, o.text, KEY_PX - 16, 3), lh = o.big ? 40 : 25, y0 = KEY_PX / 2 + (o.cap ? 6 : 0) - (lines.length - 1) * lh / 2;
      lines.forEach((ln, i) => g.fillText(ln, KEY_PX / 2, y0 + i * lh));
    }
    if (o.on) { g.fillStyle = COL.accent; g.fillRect(0, KEY_PX - 5, KEY_PX, 5); }
  }
  // 터치 띠 한 칸: 위에 이름, 아래에 값
  function drawSeg(g, o) {
    const f = fonts();
    g.fillStyle = COL.line; g.fillRect(SEG_W - 1, 14, 1, STRIP_H - 28);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.font = `500 16px ${f.sans}`; g.fillStyle = COL.muted; g.fillText(o.label, 18, 34);
    g.font = `600 34px ${f.mono}`; g.fillStyle = o.color || (o.value === '—' ? COL.dim : COL.text);
    let v = o.value;
    while (v.length > 1 && g.measureText(v).width > SEG_W - 36) v = v.slice(0, -1);
    g.fillText(v, 18, 78);
    if (o.on) { g.fillStyle = COL.accent; g.fillRect(18, STRIP_H - 10, 44, 4); }
  }

  // ---------- 화면 상태 → 장치 그림 ----------
  function sync() {
    if (!dev) return;
    const S = TMS.state, MV = TMS.mapView;
    if (!S || !MV) return;
    const is3d = MV.is3d(), presets = MV.presets ? MV.presets() : [], lang = TMS.i18n ? TMS.i18n.lang : 'ko';
    for (let i = 0; i < 4; i++) {
      const p = presets[i], o = { cap: String(i + 1), text: p ? p.name : '', on: !!(p && p.on), off: !is3d };
      paint(`k${i}`, JSON.stringify(o), KEY_PX, KEY_PX, g => drawKey(g, o), jpeg => sendKey(i, jpeg));
    }
    const fn = [
      { cap: word('view'), text: is3d ? '3D' : '2D', big: true },
      { text: word('fit') },
      { text: word('follow'), on: !!S.follow },
      { text: word('live'), on: S.mode === 'live' },
    ];
    fn.forEach((o, k) => paint(`k${4 + k}`, lang + JSON.stringify(o), KEY_PX, KEY_PX, g => drawKey(g, o), jpeg => sendKey(4 + k, jpeg)));

    const cam = MV.cam ? MV.cam() : null;
    const sel = S.selected, st = sel && S.displayStatus ? S.displayStatus(sel) : null;
    const segs = [
      { label: word('bearing'), value: cam ? `${String(Math.round(((cam.bearing % 360) + 360) % 360) % 360).padStart(3, '0')}°` : '—' },
      { label: word('pitch'), value: cam ? `${Math.round(cam.pitch)}°` : '—' },
      { label: word('zoom'), value: cam ? cam.zoom.toFixed(1) : '—' },
      { label: word('aircraft'), value: sel || '—', color: st ? cssColor(st) : null, on: !!(sel && S.follow) },
    ];
    segs.forEach((o, i) => paint(`s${i}`, JSON.stringify(o), SEG_W, STRIP_H, g => drawSeg(g, o), jpeg => sendStrip(i * SEG_W, SEG_W, jpeg)));
  }
  const cssColor = name => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim() || COL.text;

  // ---------- 장치에서 받기 ----------
  function onReport(e) {
    if (e.reportId !== 1 || !e.data || e.data.byteLength < 4) return;
    const d = e.data, kind = d.getUint8(0), S = TMS.state, MV = TMS.mapView;
    if (kind === 0) {
      for (let i = 0; i < KEYS && 3 + i < d.byteLength; i++) {
        const down = !!d.getUint8(3 + i);
        if (down && !keyDown[i]) pressKey(i);
        keyDown[i] = down;
      }
    } else if (kind === 3) {
      const turn = d.getUint8(3) === 1;
      for (let i = 0; i < DIALS && 4 + i < d.byteLength; i++) {
        if (turn) { const n = d.getInt8(4 + i); if (n) turnDial(i, n); }
        else { const down = !!d.getUint8(4 + i); if (down && !dialDown[i]) pressDial(i); dialDown[i] = down; }
      }
    } else return;
    if (S && MV) { setTimeout(sync, 0); setTimeout(sync, 180); }
  }
  function pressKey(i) {
    const S = TMS.state, MV = TMS.mapView;
    if (i < 4) { if (MV.goPreset) MV.goPreset(i); }
    else if (i === 4) MV.setMode(MV.is3d() ? '2d' : '3d');
    else if (i === 5) { const b = document.getElementById('btn-fit'); if (b) b.click(); }
    else if (i === 6) S.setFollow(!S.follow);
    else if (i === 7) S.goLive();
  }
  function turnDial(i, n) {
    const S = TMS.state, MV = TMS.mapView;
    if (i === 0) MV.nudge({ bearing: n * STEP.bearing });
    else if (i === 1) MV.nudge({ pitch: n * STEP.pitch });
    else if (i === 2) MV.nudge({ zoom: n * STEP.zoom });
    else {
      const ids = TMS.app && TMS.app.sortedIds ? TMS.app.sortedIds() : [];
      if (!ids.length) return;
      const at = ids.indexOf(S.selected), step = n > 0 ? 1 : -1;
      S.select(ids[at < 0 ? (step > 0 ? 0 : ids.length - 1) : (at + step + ids.length) % ids.length]);
    }
  }
  function pressDial(i) {
    const S = TMS.state;
    if (i === 3) S.setFollow(!S.follow);
  }

  // ---------- 연결 ----------
  const isPlus = d => d.vendorId === VID && d.productId === PID;
  function changed() { if (TMS.streamdeck.onChange) TMS.streamdeck.onChange(); }
  async function open(d) {
    if (dev) return true;
    try { if (!d.opened) await d.open(); } catch (err) { return false; }
    dev = d;
    keyDown = []; dialDown = [];
    Object.keys(sigs).forEach(k => delete sigs[k]);
    jobs.clear();
    d.addEventListener('inputreport', onReport);
    await feature([0x08, bright]);
    sync();
    clearInterval(timer);
    timer = setInterval(sync, SYNC_MS);
    changed();
    return true;
  }
  function drop() {
    if (dev) dev.removeEventListener('inputreport', onReport);
    dev = null;
    jobs.clear();
    clearInterval(timer);
    timer = 0;
    changed();
  }
  // 연결: 브라우저의 장치 고르기 창을 띄움. 돌려주는 값: 'ok' | 'none'(고르지 않음) | 'fail'(열지 못함)
  async function connect() {
    if (!hid) return 'fail';
    let picked = [];
    try { picked = await hid.requestDevice({ filters: [{ vendorId: VID, productId: PID }] }); } catch (err) { return 'fail'; }
    const d = picked.find(isPlus);
    if (!d) return 'none';
    return (await open(d)) ? 'ok' : 'fail';
  }
  // 앞서 허락한 장치가 있으면 다시 엶(고르기 창 없이)
  async function restore() {
    if (!hid || dev) return;
    let list = [];
    try { list = await hid.getDevices(); } catch (err) { return; }
    const d = list.find(isPlus);
    if (d) await open(d);
  }
  // 끊기: 장치를 처음 상태(제조사 그림)로 돌리고 닫은 뒤 허락도 거둠
  async function disconnect() {
    const d = dev;
    if (!d) return;
    jobs.clear();
    await feature([0x02]);
    drop();
    try { await d.close(); } catch (err) { /* 이미 닫힘 */ }
    try { if (d.forget) await d.forget(); } catch (err) { /* 거두기를 지원하지 않는 브라우저 */ }
  }
  function setBright(v) {
    bright = Math.max(10, Math.min(100, Math.round(+v) || 70));
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ bright })); } catch (err) { /* 저장하지 못해도 이번 화면에서는 적용됨 */ }
    if (dev) feature([0x08, bright]);
  }

  TMS.streamdeck = {
    supported: !!hid,
    connect, disconnect, restore, setBright,
    connected: () => !!dev,
    name: () => (dev ? dev.productName || 'Stream Deck +' : ''),
    onChange: null,
  };

  // ---------- 패널(입력 장치 > 스트림덱) ----------
  document.addEventListener('DOMContentLoaded', () => {
    const SD = TMS.streamdeck, n = document.getElementById('sd-name'), c = document.getElementById('sd-connect'), b = document.getElementById('sd-bright'), btn = document.getElementById('btn-dev');
    if (!SD.supported || !n || !c) return;
    try { const o = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; if (typeof o.bright === 'number' && isFinite(o.bright)) bright = Math.max(10, Math.min(100, o.bright)); } catch (err) { /* 기본값으로 */ }
    if (b) { b.value = bright; b.addEventListener('input', () => setBright(b.value)); }
    SD.onChange = () => {
      const on = SD.connected();
      if (btn) btn.classList.toggle('is-linked-sd', on);
      // 장치 이름은 번역하지 않음
      if (on) n.setAttribute('translate', 'no'); else n.removeAttribute('translate');
      n.textContent = on ? SD.name() : '연결 안 됨';
      n.title = on ? SD.name() : '';
      c.textContent = on ? '끊기' : '연결';
    };
    c.addEventListener('click', () => {
      if (SD.connected()) SD.disconnect();
      else SD.connect().then(r => { if (r === 'fail') TMS.panels.toast('스트림덱을 열지 못함(Elgato 프로그램이 쓰고 있으면 끄고 다시 연결)'); });
    });
    hid.addEventListener('connect', e => { if (isPlus(e.device)) open(e.device); });
    hid.addEventListener('disconnect', e => { if (e.device === dev) drop(); });
    SD.onChange();
    SD.restore();
  });
})();
