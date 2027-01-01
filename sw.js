// Vite fills these placeholders only in production.
const prefix = "Triumph:" + self.registration.scope + ":";
const cacheName = prefix + "__VERSION__";
const assets = new Set(__PRECACHE__.map(path=>new URL(path,self.registration.scope).href));

self.addEventListener("install",event=>{
    // Keep a working version active until the whole new build is available.
    // No skipWaiting: a running editor must keep its matching lazy chunks.
    event.waitUntil(caches.open(cacheName).then(cache=>
        cache.addAll([...assets].map(url=>new Request(url,{cache:"reload"})))));
});

self.addEventListener("activate",event=>{
    event.waitUntil((async()=>{
        const old=(await caches.keys()).filter(key=>key.startsWith(prefix) && key!==cacheName);
        // Only the first visit needs claiming. During an upgrade all old clients
        // have closed and the next navigation already belongs to this worker.
        if (!old.length) await self.clients.claim();
        await Promise.all(old.map(key=>caches.delete(key)));
    })());
});

self.addEventListener("fetch",event=>{
    const request = event.request;
    if (request.method!=="GET") return;
    const url = new URL(request.url);
    url.search = "";
    // Explicitly open the published build without replacing a running editor.
    if (url.href===new URL("latest.html",self.registration.scope).href) {
        event.respondWith((async()=>{
            try {
                const response=await fetch(request,{cache:"no-store"});
                if (response.ok) return response;
            } catch {} // Offline, use the complete installed version.
            const cache=await caches.open(cacheName);
            return (await cache.match(new URL("index.html",self.registration.scope))) || Response.error();
        })());
        return;
    }
    if (url.href===self.registration.scope) url.pathname+="index.html";
    // Never cache modules, samples, or arbitrary network requests.
    if (!assets.has(url.href)) return;
    event.respondWith(caches.open(cacheName).then(async cache=>
        (await cache.match(url.href)) || fetch(request)));
});
