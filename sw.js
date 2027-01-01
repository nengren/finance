// NR 财务系统 · 离线缓存（Service Worker）
// 目的：打开页面不再等 GitHub 下载。
//   页面：先用本机缓存秒开，同时后台去 GitHub 取最新版；有更新就存起来并通知页面「新版本已就绪」。
//   导出组件（xlsx）：第一次下载后存在本机，以后导出不用再下载。
//   其他请求：不处理，照常走网络。
const PAGE_CACHE = 'nr-finance-page-v1';
const LIB_CACHE = 'nr-finance-libs-v1';
const PAGE_KEY = new URL('./', self.registration.scope).href; // 统一用目录地址当缓存键（/finance/ 与 /finance/index.html 视为同一页）

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(PAGE_CACHE).then(c => c.add(new Request(PAGE_KEY, { cache: 'reload' }))).catch(() => {})
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keep = [PAGE_CACHE, LIB_CACHE];
        const names = await caches.keys();
        await Promise.all(names.filter(n => n.startsWith('nr-finance-') && !keep.includes(n)).map(n => caches.delete(n)));
        await self.clients.claim();
    })());
});

async function notifyClients(msg) {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach(c => c.postMessage(msg));
}

// 后台取最新页面：和缓存里的比，不一样才更新并通知
async function refreshPage() {
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 30000);
        const res = await fetch(PAGE_KEY, { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(t);
        if (!res.ok) return;
        const cache = await caches.open(PAGE_CACHE);
        const old = await cache.match(PAGE_KEY);
        const newText = await res.clone().text();
        const oldText = old ? await old.text() : null;
        if (oldText === newText) return;
        await cache.put(PAGE_KEY, res);
        if (oldText !== null) notifyClients({ type: 'nr-update-ready' });
    } catch (e) { /* 网络不好就下次再试，不影响使用 */ }
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    // 1) 打开页面：缓存优先（秒开），后台更新
    const isPage = req.mode === 'navigate' && req.url.startsWith(self.registration.scope) &&
        (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html'));
    if (isPage) {
        event.respondWith((async () => {
            const cached = await caches.match(PAGE_KEY);
            if (cached) {
                event.waitUntil(refreshPage());
                return cached;
            }
            // 第一次：只能走网络，顺便存起来
            const res = await fetch(req);
            if (res.ok) {
                const c = await caches.open(PAGE_CACHE);
                c.put(PAGE_KEY, res.clone());
            }
            return res;
        })());
        return;
    }

    // 2) 导出组件：存在本机，有就直接用
    if (url.pathname.endsWith('/xlsx.full.min.js')) {
        event.respondWith((async () => {
            const c = await caches.open(LIB_CACHE);
            const hit = await c.match(req.url);
            if (hit) return hit;
            const res = await fetch(req);
            if (res.ok || res.type === 'opaque') c.put(req.url, res.clone()); // <script> 跨域加载是不透明响应，也要存
            return res;
        })());
    }
});
