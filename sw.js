const PREFIX = 'lifecase-shell-';
const CACHE = 'lifecase-shell-ea894e14839f2c59';
const SHELL = ["./","./index.html","./manifest.webmanifest","./icon-192.png","./icon-512.png","./app.js?v=ea894e14839f2c59","./styles.css?v=ea894e14839f2c59","./site-assets/appointment-intake-C9VZiNck.js","./site-assets/document-evidence-BqnOCAC2.js","./site-assets/document-evidence-DVlRbuFq.js","./site-assets/document-pdf-C-LmJn5b.js","./site-assets/document-question-DK3XHjs-.js","./site-assets/document-question-DN7BmZ6d.js","./site-assets/health-worker-BG6KKC8a.js","./site-assets/html2canvas-saIJPa4Z.js","./site-assets/index.es-CUAmcuPQ.js","./site-assets/mail-file-le7CGjR4.js","./site-assets/model-BglaZzPp.js","./site-assets/ocr-CpjInNdr.js","./site-assets/pdf-Cn4t338t.js","./site-assets/pdf.worker.min-B5Yc7dP4.mjs","./site-assets/preload-helper-DUTjbZNf.js","./site-assets/purify.es-BQJV6A36.js","./site-assets/rolldown-runtime-DUjHZjTj.js","./site-assets/scan-layout-t5Wavn7l.js","./site-assets/typeof-B5XbjTb1.js","./site-assets/worker.min-B9Bty8gg.js"];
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
  let payload;
  try { payload = event.data?.json(); } catch { return; }
  const kind = payload?.kind;
  const timed = kind === 'timed-reminder' && typeof payload.notificationId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.notificationId);
  if (kind !== 'expiry' && kind !== 'briefing' && !timed) return;
  const briefing = kind === 'briefing';
  event.waitUntil(self.registration.showNotification(timed ? 'LifeCase · Erinnerung' : briefing ? 'LifeCase · Guten Morgen' : 'LifeCase · Ablauferinnerung', {
    body: timed ? 'Eine deiner Erinnerungen ist fällig. Öffne LifeCase für die Einzelheiten.' :
      briefing ? 'Öffne LifeCase für deinen heutigen Tagesbrief.' : 'Ein Dokument läuft demnächst ab. Öffne LifeCase für die Einzelheiten.',
    icon: new URL('icon-192.png', root).href,
    tag: timed ? 'lifecase-timed-' + payload.notificationId.toLowerCase() : briefing ? 'lifecase-daily-briefing' : 'lifecase-document-expiry',
    ...(timed ? { renotify: false } : {}),
  }));
});
self.addEventListener('notificationclick', event => {
  const briefing = event.notification.tag === 'lifecase-daily-briefing';
  const timed = /^lifecase-timed-[0-9a-f-]{36}$/i.test(event.notification.tag);
  if (!briefing && !timed && event.notification.tag !== 'lifecase-document-expiry') return;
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
