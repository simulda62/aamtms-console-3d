/* 3D 마우스(3Dconnexion SpaceMouse) 연결 — 장치 쪽만 맡음
 *
 * 브라우저의 장치 읽기 기능(WebHID, 크롬·엣지)으로 6방향 값과 단추를 읽어 그대로 넘김.
 * 지도를 어떻게 움직일지는 js/map3d_view.js가 정함(이 파일은 지도를 모름).
 *
 * 넘기는 값: 축 { x, y, z, rx, ry, rz } 각 -1 ~ 1 (장치가 알려 준 범위로 나눈 값), 단추는 눌린 번호(1부터) 배열
 * 축 방향은 장치가 보내는 그대로임: x 오른쪽 +, y 몸 쪽 +, z 아래 +, rx·ry·rz는 그 축을 도는 방향
 *
 * 신호 형식은 장치가 스스로 알려 주는 설명(HID 보고서 설명)을 읽어 정함. 모델마다 형식이 달라서임
 * (예: 6방향을 한 묶음으로 보내는 모델, 이동·회전을 두 묶음으로 나눠 보내는 모델).
 * 설명을 읽지 못하면 널리 알려진 형식(묶음 1: 이동 또는 6방향, 묶음 2: 회전, 묶음 3: 단추)으로 읽음.
 */
(function () {
  'use strict';
  const TMS = (window.TMS = window.TMS || {});
  const hid = navigator.hid || null;

  // 3Dconnexion 장치. 예전 제품은 제조사 번호가 Logitech이라 "여러 축 조작기"(usage page 1, usage 8)만 고름
  const FILTERS = [{ vendorId: 0x256f }, { vendorId: 0x046d, usagePage: 1, usage: 8 }];
  const AXES = ['x', 'y', 'z', 'rx', 'ry', 'rz'];
  const FALLBACK_MAX = 350;      // 설명을 읽지 못했을 때 쓰는 축 범위(±350)

  const devs = new Map();        // HIDDevice → { layout, btn }
  const ax = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 };
  let buttons = [];
  let onInput = null, onChange = null;

  const matches = d => FILTERS.some(f => f.vendorId === d.vendorId && (!f.usagePage || (d.collections || []).some(c => c.usagePage === f.usagePage && c.usage === f.usage)));

  // 장치가 알려 준 설명에서 축·단추가 묶음(report)의 몇째 비트에 있는지 찾음
  function layoutOf(d) {
    const out = {};
    let axes = 0;
    (d.collections || []).forEach(col => (col.inputReports || []).forEach(rep => {
      const list = out[rep.reportId] || (out[rep.reportId] = []);
      let bit = 0;
      (rep.items || []).forEach(it => {
        const n = it.reportCount || 0, size = it.reportSize || 0;
        const us = it.isRange ? Array.from({ length: Math.max(0, (it.usageMaximum || 0) - (it.usageMinimum || 0) + 1) }, (_, k) => it.usageMinimum + k) : (it.usages || []);
        for (let k = 0; k < n; k++, bit += size) {
          if (it.isConstant || !us.length || !size || size > 32) continue;
          const u = us[Math.min(k, us.length - 1)], page = u >>> 16, id = u & 0xffff;
          if (page === 1 && id >= 0x30 && id <= 0x35) {
            const lo = it.logicalMinimum || 0, hi = it.logicalMaximum || 0;
            list.push({ axis: AXES[id - 0x30], bit, size, signed: lo < 0, max: Math.max(Math.abs(lo), Math.abs(hi)) || FALLBACK_MAX });
            axes++;
          } else if (page === 9 && id >= 1 && size === 1) list.push({ button: id, bit });
        }
      });
    }));
    return axes >= 3 ? out : null;
  }
  // 묶음에서 bit째부터 size비트를 읽음(낮은 자리부터)
  function bits(dv, bit, size, signed) {
    let v = 0;
    for (let i = 0; i < size; i++) {
      const b = bit + i, byte = b >> 3;
      if (byte >= dv.byteLength) return null;
      if ((dv.getUint8(byte) >> (b & 7)) & 1) v += Math.pow(2, i);
    }
    return signed && v >= Math.pow(2, size - 1) ? v - Math.pow(2, size) : v;
  }
  const norm = (v, max) => Math.max(-1, Math.min(1, v / max));

  function read(d, id, dv) {
    const st = devs.get(d);
    if (!st) return;
    const items = st.layout && st.layout[id];
    if (items && items.length) {
      let anyBtn = false;
      const down = [];
      items.forEach(it => {
        if (it.axis) { const v = bits(dv, it.bit, it.size, it.signed); if (v != null) ax[it.axis] = norm(v, it.max); }
        else { anyBtn = true; if (bits(dv, it.bit, 1, false)) down.push(it.button); }
      });
      if (anyBtn) st.btn = down;
    } else if (!st.layout) {
      // 널리 알려진 형식
      const i16 = k => (k * 2 + 1 < dv.byteLength ? norm(dv.getInt16(k * 2, true), FALLBACK_MAX) : null);
      const put = (names, from) => names.forEach((a, k) => { const v = i16(from + k); if (v != null) ax[a] = v; });
      if (id === 1) { put(['x', 'y', 'z'], 0); if (dv.byteLength >= 12) put(['rx', 'ry', 'rz'], 3); }
      else if (id === 2) put(['rx', 'ry', 'rz'], 0);
      else if (id === 3) {
        const down = [];
        for (let b = 0; b < Math.min(32, dv.byteLength * 8); b++) if ((dv.getUint8(b >> 3) >> (b & 7)) & 1) down.push(b + 1);
        st.btn = down;
      } else return;
    } else return;
    const all = new Set();
    devs.forEach(s => s.btn.forEach(b => all.add(b)));
    buttons = Array.from(all).sort((a, b) => a - b);
    if (onInput) onInput(Object.assign({}, ax), buttons.slice());
  }

  function rest() {
    AXES.forEach(a => { ax[a] = 0; });
    buttons = [];
    if (onInput) onInput(Object.assign({}, ax), []);
  }
  async function open(d) {
    if (devs.has(d)) return true;
    const layout = layoutOf(d), cols = d.collections || [];
    // 수신기에 딸린 다른 통로(축이 없고 여러 축 조작기도 아님)는 듣지 않음
    if (!layout && cols.length && !cols.some(c => c.usagePage === 1 && c.usage === 8)) return false;
    try {
      if (!d.opened) await d.open();
    } catch (err) {
      return false;
    }
    devs.set(d, { layout, btn: [] });
    d.addEventListener('inputreport', e => read(d, e.reportId, e.data));
    return true;
  }
  function changed() { if (onChange) onChange(); }

  // 연결: 브라우저의 장치 고르기 창을 띄움(사용자가 단추를 누른 때에만 부를 수 있음). 돌려주는 값: 'ok' | 'none'(고르지 않음) | 'fail'(열지 못함)
  async function connect() {
    if (!hid) return 'fail';
    let picked = [];
    try { picked = await hid.requestDevice({ filters: FILTERS }); } catch (err) { return 'fail'; }
    if (!picked.length) return 'none';
    const oks = await Promise.all(picked.map(open));
    changed();
    return oks.some(Boolean) ? 'ok' : 'fail';
  }
  // 앞서 허락한 장치가 있으면 다시 엶(고르기 창 없이)
  async function restore() {
    if (!hid) return;
    let list = [];
    try { list = await hid.getDevices(); } catch (err) { return; }
    await Promise.all(list.filter(matches).map(open));
    if (devs.size) changed();
  }
  // 끊기: 장치를 닫고 허락도 거둠(다음에는 다시 골라야 함)
  async function disconnect() {
    const list = Array.from(devs.keys());
    devs.clear();
    rest();
    await Promise.all(list.map(async d => {
      try { await d.close(); } catch (err) { /* 이미 닫힘 */ }
      try { if (d.forget) await d.forget(); } catch (err) { /* 거두기를 지원하지 않는 브라우저 */ }
    }));
    changed();
  }

  if (hid) {
    hid.addEventListener('connect', e => { if (matches(e.device)) open(e.device).then(ok => { if (ok) changed(); }); });
    hid.addEventListener('disconnect', e => { if (devs.delete(e.device)) { rest(); changed(); } });
  }

  TMS.spacemouse = {
    supported: !!hid,
    connect, disconnect, restore,
    connected: () => devs.size > 0,
    name: () => { const d = devs.keys().next().value; return d ? (d.productName || '3Dconnexion') : ''; },
    listen(input, change) { onInput = input; onChange = change; },
  };
})();
