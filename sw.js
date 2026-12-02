// AAM TMS 관제 화면 시안 - 오프라인 보관(서비스 워커)
// - 같은 출처의 화면 파일(index.html, css, js, img, vendor)만 보관함. 지도 타일·지형 높이 타일 등 외부 자원은 보관하지 않음(지도 제공처 이용 조건).
// - 3차원 보기 라이브러리(vendor/maplibre, vendor/three)는 화면이 보내 주는 보관 목록에 들어 있어, 3차원 보기를 켜지 않았어도 보관함.
// - 연결되어 있으면 항상 새 파일을 받고(네트워크 우선) 받은 것을 보관함. 연결이 없으면 보관본을 씀.
// - 한 번 열면 그다음부터는 인터넷 없이도 열리고 작동함.
// 보관함 이름은 기존 버전(aamtms-console-demo-*)과 다르게 둠: 두 공개 사이트가 같은 출처(simulda62.github.io)에 있어 이름이 겹치면 서로의 보관본을 지움
const CACHE = 'aamtms-console-3d-v1';
// 서비스 워커 갱신 표시(내용을 바꾸면 브라우저가 새 서비스 워커를 설치함): 2026-12-02 3차원 버전 단독 운영(보관함 이름 aamtms-console-3d-v1), 3차원 보기 라이브러리 보관

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('aamtms-console-3d-') && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// 화면이 처음 열릴 때(서비스 워커가 아직 관여하기 전) 받은 파일 목록을 화면에서 보내 주면 보관함
self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type !== 'precache' || !Array.isArray(d.urls)) return;
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(d.urls.map(async url => {
      try {
        const u = new URL(url, self.registration.scope);
        if (u.origin !== self.location.origin) return;
        const page = d.page && u.href === new URL(d.page, self.registration.scope).href;
        if (!page && await cache.match(u.href)) return;
        const res = await fetch(u.href);
        if (res.ok) await cache.put(page ? self.registration.scope : u.href, res);
      } catch (err) { /* 연결 없음: 다음 기회에 보관 */ }
    }));
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 외부 자원은 관여하지 않음
  if (url.pathname.endsWith('.zip')) return; // 내려받기용 압축 파일은 보관하지 않음
  if (url.pathname.includes('/api/')) return; // 수신기 조회(제어 모드)는 보관하지 않음: 연결이 없을 때 오래된 값을 최신처럼 보이지 않게 함
  const nav = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // 화면(index.html)은 브라우저 HTTP 캐시(Pages 10분)를 거치지 않고 서버에 확인해 갱신 직후에도 새 화면이 열리게 함
      const res = await fetch(nav ? new Request(req, { cache: 'no-cache' }) : req);
      // 화면(index.html)은 주소 뒤 조건(?view= 등)과 상관없이 하나로 보관함
      if (res.ok) await cache.put(nav ? self.registration.scope : req, res.clone());
      return res;
    } catch (err) {
      const hit = nav
        ? await cache.match(self.registration.scope)
        : (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
      if (hit) return hit;
      throw err;
    }
  })());
});
