// sw.js — 오프라인 캐시 및 업데이트(D04 반영)
// 캐시 이름을 앱 버전으로 관리해, 업데이트 시 이전 캐시만 정리하고 IndexedDB 데이터는 건드리지 않는다.

const APP_VERSION = '0.1.4';
const CACHE_PREFIX = 'safeton-consult-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v${APP_VERSION}`;

const SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './css/print.css',
  './js/app.js',
  './js/config.js',
  './js/schema.js',
  './js/db.js',
  './js/validation.js',
  './js/consultation.js',
  './js/print.js',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      // R14 — 이전에는 현재 캐시 이름과 다른 캐시를 전부 지웠다. 같은 origin을 쓰는
      // 다른 앱/다른 서비스워커의 캐시까지 지울 위험이 있으므로, 이 앱 소유의 캐시
      // (이름이 CACHE_PREFIX로 시작하는 것) 중 지금 버전이 아닌 것만 지우도록 범위를 좁힌다.
      Promise.all(
        names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME).map((n) => caches.delete(n))
      )
    ).then(() => self.clients.claim())
  );
});

// 앱 셸은 캐시 우선, 그 외 요청은 네트워크 우선 후 캐시 폴백(완전 오프라인에서도 셸은 항상 뜸).
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).catch(() => caches.match('./index.html'));
    })
  );
});
