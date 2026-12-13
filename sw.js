// TEST CRAFT Service Worker：アプリ本体（画面・プログラム・Firebase SDK）を端末に保存し、通信がなくても起動できるようにする。
// 方針（docs/OFFLINE.md）
//  ・保存するのは「版が固定されたアプリ本体」だけ。Firestore・認証・SPECTRA/QUANTUM の通信、開始の鍵、答案は保存しない（素通し）
//  ・1つの版のファイルは1つのキャッシュにまとめ、版が混ざらないようにする
//  ・新しい版は裏で準備し、受験中は切り替えない（skipWaiting はアプリからの指示があったときだけ）
// 下の MANIFEST は scripts/build-sw.mjs が生成する（CI で最新か確認する）。手で編集しない。
// @@MANIFEST-BEGIN
const MANIFEST = {"version":"1.0.0-rc.4","hash":"765d43f385f4792b","files":["index.html","app/config.js","app/core/answer-format.js","app/core/codes.js","app/core/correction-record.js","app/core/cost.js","app/core/exam-session.js","app/core/grader.js","app/core/hash.js","app/core/math-expr.js","app/core/ocr-suspects.js","app/core/quantum-lite.js","app/core/retest.js","app/core/revision.js","app/core/stats.js","app/data/backend-firestore.js","app/data/backend-local.js","app/data/idb.js","app/data/repo.js","app/integrations/engines.js","app/integrations/quantum-worker.js","app/integrations/quantum.js","app/integrations/spectra.js","app/main.js","app/styles.css","app/sw-client.js","app/ui/dom.js","app/ui/image-tools.js","app/ui/math-view.js","app/ui/student.js","app/ui/teacher-create.js","app/ui/teacher-manage.js","app/ui/teacher.js","assets/icon.svg","assets/title-1086.webp","assets/title-543.webp"]};
// @@MANIFEST-END
const SDK_VERSION = '12.19.0';
const SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/`;
const SDK_FILES = ['firebase-app.js', 'firebase-firestore.js', 'firebase-auth.js', 'firebase-app-check.js'].map((f) => SDK_BASE + f);
const SHELL = `tc-shell-${MANIFEST.version}-${MANIFEST.hash}`;
const SDK = `tc-sdk-${SDK_VERSION}`;
const scope = new URL(self.registration.scope);
const local = (p) => new URL(p, scope).href;

self.addEventListener('install', (ev) => {
  ev.waitUntil((async () => {
    const c = await caches.open(SHELL);
    // HTTP キャッシュを経由せず、サーバーから取り直す（古いファイルと混ざらないように）
    await c.addAll(MANIFEST.files.map((f) => new Request(local(f), { cache: 'reload' })));
    // Firebase SDK（版が URL に含まれる）。取れなくてもアプリ本体の準備は続ける（デモモードでは不要）
    const s = await caches.open(SDK);
    await Promise.all(SDK_FILES.map(async (u) => { if (!(await s.match(u))) await s.add(new Request(u, { mode: 'cors', credentials: 'omit' })).catch(() => {}); }));
  })());
  // ここでは skipWaiting しない：受験中の画面が古い版のまま動いているため
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil((async () => {
    for (const k of await caches.keys()) if ((k.startsWith('tc-shell-') && k !== SHELL) || (k.startsWith('tc-sdk-') && k !== SDK)) await caches.delete(k);
    await self.clients.claim(); // 初回のみ意味がある（それ以降は、すべての画面が閉じてから切り替わる）
  })());
});

self.addEventListener('message', (ev) => {
  // アプリは「受験中の答案が端末にない」ことを確認してから送る（app/sw-client.js）
  if (ev.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (ev.data?.type === 'VERSION') ev.source?.postMessage({ type: 'VERSION', version: MANIFEST.version, hash: MANIFEST.hash });
});

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET') return; // 送信は素通し
  const url = new URL(req.url);
  if (url.origin === scope.origin && url.pathname.startsWith(scope.pathname)) {
    const rel = url.pathname.slice(scope.pathname.length);
    // 画面の読み込み（URL の ?・# は問わない）→ 保存した index.html
    if (req.mode === 'navigate' && (rel === '' || rel === 'index.html')) { ev.respondWith(fromShell('index.html', req)); return; }
    if (MANIFEST.files.includes(rel)) { ev.respondWith(fromShell(rel, req)); return; }
    return; // それ以外（旧試作・文書など）は素通し
  }
  if (req.url.startsWith(SDK_BASE)) { ev.respondWith(sdk(req)); return; }
  // Firestore・認証・外部連携は保存しない
});

async function fromShell(rel, req) {
  const c = await caches.open(SHELL);
  const hit = await c.match(local(rel));
  return hit || fetch(req);
}

async function sdk(req) {
  const c = await caches.open(SDK);
  const hit = await c.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && (res.type === 'cors' || res.type === 'basic')) await c.put(req.url, res.clone());
  return res;
}
