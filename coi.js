// Several threads on a host that cannot send the cross-origin isolation headers (GitHub Pages):
// this file is loaded by the page, where it registers itself as a service worker, and as the worker
// it adds the headers to the site's own files. Where the server sends them (serve.py) it does nothing.
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (e) => {
    if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
    e.respondWith((async () => {
      // no-cache: asks the server whether a file changed, so files of two versions never mix
      const r = await fetch(e.request, { cache: 'no-cache' });
      if (!r.status || r.type === 'opaqueredirect') return r;
      const headers = new Headers(r.headers);
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      headers.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new Response([204, 205, 304].includes(r.status) ? null : r.body, { status: r.status, statusText: r.statusText, headers });
    })());
  });
} else if (window.crossOriginIsolated) {
  sessionStorage.removeItem('coi');
} else if (window.isSecureContext && navigator.serviceWorker) {
  const src = document.currentScript.src;
  // The page itself must come through the worker: loaded once more, and only once if that does not help.
  // Loading again can lose where the visitor came from, so it is kept for stats.js.
  const again = () => { if (!sessionStorage.getItem('coi')) { sessionStorage.setItem('coi', '1'); sessionStorage.setItem('from', document.referrer); location.reload(); } };
  navigator.serviceWorker.register(src).then(() => navigator.serviceWorker.ready).then(again).catch(() => {});
}
