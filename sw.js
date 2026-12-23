const PREFIX = 'lifecase-shell-';
const CACHE = 'lifecase-shell-56b8081f1b2e9ae8';
const SHELL = ["./","./index.html","./manifest.webmanifest","./icon-192.png","./icon-512.png","./app.js?v=56b8081f1b2e9ae8","./styles.css?v=56b8081f1b2e9ae8","./site-assets/appointment-intake-B5b1UCz0.js","./site-assets/document-evidence-CdekmY1k.js","./site-assets/document-evidence-DU9ztaE5.js","./site-assets/document-pdf-C-LmJn5b.js","./site-assets/document-question-C2mYN8qa.js","./site-assets/document-question-DeK894hX.js","./site-assets/health-worker-BG6KKC8a.js","./site-assets/html2canvas-saIJPa4Z.js","./site-assets/index.es-CUAmcuPQ.js","./site-assets/mail-file-Ewgt1tkQ.js","./site-assets/model-CVLTSnae.js","./site-assets/ocr-Cu9Wy1SR.js","./site-assets/pdf-23564u6O.js","./site-assets/pdf.worker.min-B5Yc7dP4.mjs","./site-assets/preload-helper-DUTjbZNf.js","./site-assets/purify.es-BQJV6A36.js","./site-assets/rolldown-runtime-DUjHZjTj.js","./site-assets/scan-layout-BOTLESMD.js","./site-assets/typeof-B5XbjTb1.js","./site-assets/worker.min-B9Bty8gg.js"];
const root = new URL('./', self.location.href);
const urls = new Set(SHELL.map(path => new URL(path, root).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...urls].map(url => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== root.origin) return;
  if (event.request.mode === 'navigate' && (url.pathname === root.pathname || url.pathname === root.pathname + 'index.html')) {
    event.respondWith((async () => {
      let response;
      try {
        response = await fetch(event.request);
        if (response.ok || response.status < 500) return response;
      } catch { /* Offline navigation uses the previously installed app shell. */ }
      const cached = await (await caches.open(CACHE)).match(root.href);
      return cached || response || Response.error();
    })());
    return;
  }
  if (urls.has(url.href)) event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(response => response || fetch(event.request)));
});

self.addEventListener('push', event => {
  let kind;
  try { kind = event.data?.json()?.kind; } catch { return; }
  if (kind !== 'expiry' && kind !== 'briefing') return;
  const briefing = kind === 'briefing';
  event.waitUntil(self.registration.showNotification(briefing ? 'LifeCase · Guten Morgen' : 'LifeCase · Ablauferinnerung', {
    body: briefing ? 'Öffne LifeCase für deinen heutigen Tagesbrief.' : 'Ein Dokument läuft demnächst ab. Öffne LifeCase für die Einzelheiten.',
    icon: new URL('icon-192.png', root).href,
    tag: briefing ? 'lifecase-daily-briefing' : 'lifecase-document-expiry',
  }));
});
self.addEventListener('notificationclick', event => {
  const briefing = event.notification.tag === 'lifecase-daily-briefing';
  if (!briefing && event.notification.tag !== 'lifecase-document-expiry') return;
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const current = pages.find(page => new URL(page.url).pathname === root.pathname);
    if (current) {
      await current.focus();
      current.postMessage({ type: briefing ? 'open-briefing' : 'open-reminders' });
    } else {
      const url = new URL(root);
      url.searchParams.set('lcView', briefing ? 'briefing' : 'reminders');
      await self.clients.openWindow(url.href);
    }
  })());
});
