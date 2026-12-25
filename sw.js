/**
 * ==============================================================================
 * Service Worker: オフライン対応
 * ------------------------------------------------------------------------------
 * 方針: 更新フローは従来どおりネットワーク優先のまま、オフライン時と、
 *       NETWORK_TIMEOUT 以内に返事が無い時だけキャッシュから配信する
 *       （プリキャッシュ固定化による stale 化を避ける）。
 *
 * 注意:
 *   - GET 以外（HEAD 等）は扱わない。script.js の loadCharacters() が
 *     HEAD + Last-Modified でデータ更新を判定しているため、素通しが必須。
 *   - クロスオリジン（Google Fonts / CDN / GA）は扱わない。
 *   - キャラ画像（原寸・縮小版）のみ stale-while-revalidate（枚数が多く即表示したいが、
 *     同名ファイルの差し替えも次回表示から反映させたいため）。
 * ==============================================================================
 */
const CACHE_VERSION = 'kage-v2';
const APP_CACHE = `${CACHE_VERSION}-app`;
const IMG_CACHE = `${CACHE_VERSION}-img`;

// つながっているのに返事が来ない回線で、保存済みの画面に切り替えるまでの時間（ミリ秒）
const NETWORK_TIMEOUT = 3500;
// 1度返事が無かったら、しばらくは他のファイルも長く待たずにキャッシュを使う（待ち時間が積み重ならないように）
const SLOW_TIMEOUT = 300;
const SLOW_PERIOD = 30000;
let slowUntil = 0;

const PRECACHE_URLS = [
    './',
    'index.html',
    'style/style.css',
    'js/i18n.js',
    'js/kage-data.js',
    'js/script.js',
    'i18n/ja.json',
    'i18n/en.json',
    'i18n/tw.json',
    'characters/update_date_ja.json',
    'manifest.webmanifest',
    'image/favicon.png'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(APP_CACHE)
            .then(c => c.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                // 同じドメインにある別のサイトのキャッシュには触らない
                keys.filter(k => /^kage-v\d+-/.test(k) && !k.startsWith(`${CACHE_VERSION}-`)).map(k => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // キャラ画像: stale-while-revalidate（キャッシュを即返し、裏で取り直して次回に反映）
    if (url.pathname.includes('/image/characters/') || url.pathname.includes('/image/thumb/') ||
        url.pathname.includes('/image/detail/')) {
        e.respondWith(
            caches.open(IMG_CACHE).then(async (cache) => {
                const hit = await cache.match(req);
                const update = fetch(req).then((resp) => {
                    if (resp.ok) cache.put(req, resp.clone());
                    return resp;
                });
                if (!hit) return update;
                e.waitUntil(update.catch(() => {}));
                return hit;
            })
        );
        return;
    }

    // その他の同一オリジン: network-first。失敗した時と返事が遅い時はキャッシュ
    // トップの表示は ?pos= 等のクエリ違いで別エントリ化しないよう './' に集約
    const top = new URL('./', self.location).pathname;
    const isTop = req.mode === 'navigate' && (url.pathname === top || url.pathname === `${top}index.html`);
    const cacheKey = isTop ? './' : req;
    const network = fetch(req).then((resp) => {
        slowUntil = 0;
        if (resp.ok) {
            const copy = resp.clone();
            caches.open(APP_CACHE).then(c => c.put(cacheKey, copy));
        }
        return resp;
    });
    // キャッシュを返した後も取得は続け、次回の表示に使う
    e.waitUntil(network.catch(() => {}));
    e.respondWith((async () => {
        const hit = await caches.match(cacheKey);
        if (!hit) return network.catch(() => Response.error());
        let timer;
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => {
                slowUntil = Date.now() + SLOW_PERIOD;
                resolve(hit);
            }, Date.now() < slowUntil ? SLOW_TIMEOUT : NETWORK_TIMEOUT);
        });
        return Promise.race([network.catch(() => hit).finally(() => clearTimeout(timer)), timeout]);
    })());
});
