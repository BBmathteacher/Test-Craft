// rc.4 オフライン受験の完成：Service Worker・Safari の終了と再起動・答案の復元・鍵の後始末（Firebase エミュレータ・合成データ）
//  1. 通信がある間にログインし、アプリ本体と Firebase SDK が端末に保存される（Service Worker）
//  2. 問題（暗号化）と開始の鍵を受け取る → 機内モード → 開始 → 解答
//  3. ブラウザを終了（Safari の強制終了に相当）→ 通信がないまま起動 → アプリが開き、答案が残り、停止して教員の確認を求める
//  4. 教員の解除コードで再開 → 確定 → 終了・再起動しても確定済みの答案は変更できない
//  5. 通信復帰後に提出 → 端末から問題・解除の検証値・開始の鍵が消える。教員側に「オフライン再起動」の記録が残る
//  6. 権限：通信がない間の送信待ちの書き込み（自分を教員にする）は画面の権限判定に使われない
// 実行：firebase emulators:exec --project demo-testcraft --only firestore,auth "node tests/e2e/offline-relaunch.test.mjs"
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile as readFileP } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { serve } from './serve.mjs';
import { FirestoreBackend } from '../../app/data/backend-firestore.js';
import { Repo } from '../../app/data/repo.js';
import { buildTemplate, publicTemplate } from '../../app/core/answer-format.js';
import { digest } from '../../app/core/hash.js';
import { sealPackage, newShare, randomDigits, buildUnlockVerifiers, unlockCodeFor } from '../../app/core/codes.js';
import { normalizePause } from '../../app/core/exam-session.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fbDir = dirname(require.resolve('firebase/package.json'));
const PROJECT = 'demo-testcraft';

await fetch(`http://127.0.0.1:8180/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
const env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host: '127.0.0.1', port: 8180, rules: readFileSync(join(root, 'firestore.rules'), 'utf8') } });
const google = { firebase: { sign_in_provider: 'google.com' } };
function repoFor(uid) {
  const b = new FirestoreBackend({ db: env.authenticatedContext(uid, google).firestore(), fs });
  b.user = { uid, displayName: uid }; b.isAdmin = async () => false;
  return new Repo(b);
}

const { server, url } = await serve(root);
const profileDir = mkdtempSync(join(tmpdir(), 'tc-offline-'));
const errors = [];
const results = [];
let failed = false;
let ctx = null, page = null;
async function step(name, fn) {
  try { await fn(); results.push(true); console.log('ok -', name); }
  catch (e) {
    results.push(false); failed = true; console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 8).join('\n   '));
    await page?.screenshot({ path: process.env.E2E_FAIL_SHOT || join(root, 'tests/e2e/screens/offline-fail.png'), fullPage: true }).catch(() => {});
    throw e;
  }
}
// Safari の強制終了に相当：画面のプロセスを即座に落とす（終了処理・通信状態の変化を発生させない）。
// （Playwright の close はオフラインの設定を戻してから閉じるため、その間に「通信が復帰した」が記録されることがある）
async function kill() {
  await page.goto('chrome://crash').catch(() => {});
  await ctx.close();
}
// ブラウザ（端末）を起動する。profileDir は終了しても残る（Safari の保存領域に相当）
async function launch({ offline = false, routeSdk = false } = {}) {
  ctx = await chromium.launchPersistentContext(profileDir, { offline, viewport: { width: 1024, height: 1366 } });
  if (routeSdk) {
    // 初回だけ：CDN（gstatic）の代わりに node_modules の同じ版の SDK を返す（この環境は CDN に接続できないため）
    await ctx.route('https://www.gstatic.com/firebasejs/**', async (route) => {
      const file = new URL(route.request().url()).pathname.split('/').pop();
      route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: await readFileP(join(fbDir, file)) });
    });
  }
  page = ctx.pages()[0] || (await ctx.newPage());
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource|ERR_INTERNET_DISCONNECTED|client is offline|Could not reach Cloud Firestore|WebChannelConnection|network-request-failed/i.test(m.text())) errors.push('console: ' + m.text()); });
  return page;
}
const call = (fn, ...args) => page.evaluate(async ([src, a]) => {
  const { ctx: c } = await import('/app/main.js');
  try { return { ok: true, value: await (0, eval)(src)(c, ...a) }; } catch (e) { return { ok: false, code: e.code || e.message }; }
}, [fn.toString(), args]);
// 端末内の保存（IndexedDB・localStorage）をまとめて文字列にする
const deviceDump = () => page.evaluate(async () => {
  const { KV } = await import('/app/data/idb.js');
  const kv = new KV('testcraft-offline');
  const out = {};
  for (const k of await kv.keys('')) out[k] = await kv.get(k);
  const ls = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); }
  const cached = [];
  for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) cached.push(n + ' ' + r.url);
  return { idb: out, ls, cached };
});
const sessOf = async (examId, uid) => (await deviceDump()).idb[`sess:${uid}:${examId}`];

let uid, examId, unlockSecret, startCode, share;
try {
  await step('準備：生徒がログイン（通信あり）→ アプリ本体と SDK が端末に保存される', async () => {
    await launch({ routeSdk: true });
    await page.goto(url + '/?emulator=1#/');
    await page.click('[data-syn^="syn-s1|"]');
    await page.waitForSelector('#role');
    uid = (await call((c) => c.backend.currentUser().uid)).value;
    assert.ok(uid);
    // 合成データ：教員・クラス・生徒（承認済み）
    await env.withSecurityRulesDisabled(async (c) => {
      const db = c.firestore();
      await fs.setDoc(fs.doc(db, 'users/t1'), { role: 'teacher', status: 'approved', displayName: '合成教員', createdAt: fs.Timestamp.now() });
    });
    const teacher = repoFor('t1');
    const classId = await teacher.createClass('合成クラス');
    await env.withSecurityRulesDisabled(async (c) => {
      const db = c.firestore();
      await fs.setDoc(fs.doc(db, `users/${uid}`), { role: 'student', status: 'approved', displayName: '合成生徒1', classes: [classId], createdAt: fs.Timestamp.now() });
      await fs.setDoc(fs.doc(db, `classes/${classId}/members/${uid}`), { status: 'approved', displayName: '合成生徒1', label: '1番', joinCode: 'X', joinedAt: fs.Timestamp.now() });
    });
    // 本番環境モードのテスト（開始の鍵は開始時刻以降に受け取る）
    const answers = ['5', '12'];
    const keys = Object.fromEntries(answers.map((a, i) => ['q' + (i + 1), buildTemplate(a, { points: 5 })]));
    const questions = answers.map((a, i) => ({ id: 'q' + (i + 1), no: i + 1, points: 5, text: `合成問題${i + 1}`, math: 'x', figure: null, template: publicTemplate(keys['q' + (i + 1)]) }));
    examId = 'eoffline' + Date.now().toString(36);
    startCode = randomDigits(6); share = newShare(); unlockSecret = 'u' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const now = Date.now();
    const payload = { examId, title: '合成 オフライン再起動', minutes: 20, pause: normalizePause({ policy: 'pause' }), questions };
    await teacher.publishExam({
      exam: { id: examId, title: payload.title, kind: 'main', classId, mode: 'secure', minutes: 20, opensAt: now - 60000, closesAt: now + 3600000,
        packageOpenAt: now - 120000, uploadUntil: now + 7200000, keyReleaseAt: now - 60000,
        package: { sealed: await sealPackage(payload, startCode, { share }), unlock: await buildUnlockVerifiers(unlockSecret, examId) },
        questions: questions.map((q) => ({ id: q.id, no: q.no, points: q.points })), contentDigest: digest(questions) },
      keys: { keys, startCode, unlockSecret }, release: { share },
    });
    await page.reload();
    await page.waitForSelector('nav.tiles');
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 });
    const d = await deviceDump();
    assert.ok(d.cached.some((u) => u.endsWith('/app/main.js')), 'アプリ本体が保存されている');
    assert.ok(d.cached.some((u) => u.endsWith('/index.html')), 'index.html が保存されている');
    for (const f of ['firebase-app.js', 'firebase-firestore.js', 'firebase-auth.js']) assert.ok(d.cached.some((u) => u.endsWith('/12.19.0/' + f)), `SDK ${f} が保存されている`);
    assert.ok(!d.cached.some((u) => /googleapis|identitytoolkit|:8180|:9099/.test(u)), 'Firestore・認証の通信は保存しない');
  });

  await step('権限：通信がない間の送信待ちの書き込み（自分を教員にする）は権限判定に使わない', async () => {
    await ctx.setOffline(true);
    const started = await call((c, me) => { c.backend.update('users/' + me, { role: 'teacher', status: 'approved' }).catch(() => {}); return 'started'; }, uid);
    assert.equal(started.value, 'started');
    const cached = await call((c, me) => c.backend.get('users/' + me).then((d) => d?.role), uid);
    assert.equal(cached.value, 'teacher', '（参考）端末内のキャッシュには送信待ちの書き込みが見える');
    const prof = await call((c) => c.repo.profile());
    assert.equal(prof.ok, false, 'サーバーで確認できない間は利用者情報を確定しない');
    await call((c) => c.refreshProfile());
    await page.evaluate(() => { location.hash = '#/t/create'; });
    await page.waitForSelector('text=通信がありません（オフライン）');
    assert.equal(await page.locator('text=テストを作る').count(), 0, '教員の画面は出ない');
    await ctx.setOffline(false);
    await page.goto(url + '/?emulator=1#/t/create');
    await page.waitForSelector('nav.tiles');
    const p = await call((c) => c.repo.profile());
    assert.equal(p.value.role, 'student', '送信待ちの書き込みはサーバーで拒否され、生徒のまま');
    assert.equal(await page.locator('text=テストを作る').count(), 0);
  });

  await step('生徒：問題（暗号化）と開始の鍵を受け取り、機内モードで開始・解答', async () => {
    await page.goto(url + `/?emulator=1#/s/exam/${examId}`);
    await page.waitForSelector('#ks');
    if (await page.locator('#getkey').count()) await page.click('#getkey'); // 開始時刻以降は開いた時点で自動で受け取る
    await page.waitForSelector('#ks >> text=受け取り済み');
    await ctx.setOffline(true);
    // 機内モードにしてからアプリを開き直す（前の手順の通信状態の変化が受験に混ざらないように。オフライン起動からの開始も確認）
    await page.reload(); // 同じテストの画面のまま開き直る（Service Worker から起動、端末内の問題データで開始画面）
    await page.waitForSelector('#ks >> text=受け取り済み', { timeout: 20000 });
    assert.match(await page.textContent('#who'), /オフライン/);
    await page.check('#ready');
    await page.fill('#sc', startCode);
    await page.click('#go');
    await page.waitForSelector('.keypad');
    await page.click('[data-k="5"]');
    await page.waitForFunction(() => document.querySelector('#saved')?.textContent.includes('保存'));
    const d = await deviceDump();
    const started = d.idb[`sess:${uid}:${examId}`];
    assert.equal(started.status, 'running', '開始直後は停止していない：' + JSON.stringify(started.locks));
    assert.equal(d.idb[`pkg:${uid}:${examId}`], undefined, '開始後は暗号化パッケージと開始の鍵を端末に残さない');
    assert.ok(!JSON.stringify(d).includes(share), '開始の鍵（鍵片）が端末に残っていない');
    assert.ok(!JSON.stringify(d).includes(unlockSecret), '解除用の秘密は端末に入らない');
    assert.ok(!/"answer"\s*:\s*"12"|modelAnswer/.test(JSON.stringify(d.idb[`sess:${uid}:${examId}`].questions)), '模範解答は端末に入らない');
  });

  await step('Safari の終了 → 通信がないまま起動：アプリが開き、答案が残り、停止して教員の確認を求める', async () => {
    await kill(); // 強制終了（保存領域は残る）
    await launch({ offline: true }); // SDK の差し替えなし：Service Worker に保存したものだけで動く
    await page.goto(url + '/?emulator=1#/');
    await page.waitForSelector('text=通信がありません（オフライン）', { timeout: 20000 });
    assert.match(await page.textContent('#who'), /オフライン/);
    await page.click(`a[href="#/s/exam/${examId}"]`);
    await page.waitForSelector('.lockscreen');
    assert.match(await page.textContent('.lockscreen'), /通信のない状態でアプリを再起動/);
    const slot = Number(await page.textContent('.lockscreen .slot'));
    await page.fill('#uc', await unlockCodeFor(unlockSecret, examId, slot));
    await page.click('#ub');
    await page.waitForSelector('.lockscreen', { state: 'detached' });
    assert.match(await page.textContent('#tpl'), /5/, '終了前の解答が残っている');
    const s = await sessOf(examId, uid);
    assert.ok(s.events.some((e) => e.type === 'offline-restart'), 'オフライン再起動が記録に残る');
  });

  await step('確定 → 再起動しても確定済みの答案は変更できない（通信がない間は端末に保持）', async () => {
    await page.click('[data-q="1"]');
    await page.click('[data-k="1"]'); await page.click('[data-k="2"]');
    await page.click('#submit');
    await page.locator('dialog.dlg button[value="1"]').click();
    await page.waitForSelector('text=確定済み・未提出');
    let s = await sessOf(examId, uid);
    assert.equal(s.status, 'finalized');
    assert.equal(s.unlock, undefined, '確定後は解除の検証値を消す');
    await kill();
    await launch({ offline: true });
    await page.goto(url + `/?emulator=1#/s/exam/${examId}`);
    await page.waitForSelector('text=解答は確定しています');
    assert.equal(await page.locator('.keypad').count(), 0, '解答欄は表示されない');
    const r = await page.evaluate(async ([ex, u]) => {
      const S = await import('/app/core/exam-session.js');
      const { KV } = await import('/app/data/idb.js');
      const st = await new KV('testcraft-offline').get(`sess:${u}:${ex}`);
      try { S.setCell(st, { wall: Date.now(), mono: performance.now(), boot: 'x' }, 'q1', 'a', '9'); return 'changed'; } catch (e) { return e.message; }
    }, [examId, uid]);
    assert.match(r, /解答できません/);
    s = await sessOf(examId, uid);
    assert.deepEqual(Object.values(s.answers.q1), ['5']);
  });

  await step('通信復帰後に提出 → 端末から問題・鍵が消え、教員側に記録が残る', async () => {
    await ctx.setOffline(false);
    await page.goto(url + `/?emulator=1#/s/exam/${examId}`);
    await page.click('#up');
    await page.waitForSelector('text=提出しました');
    const d = await deviceDump();
    const s = d.idb[`sess:${uid}:${examId}`];
    assert.equal(s.status, 'submitted');
    assert.equal(s.questions, undefined, '提出後は問題を端末から消す');
    assert.equal(s.unlock, undefined);
    const lsCopy = JSON.parse(d.ls[`tc:sess:${uid}:${examId}`]);
    assert.equal(lsCopy.questions, undefined, 'localStorage の控えからも消える');
    assert.ok(!JSON.stringify(d).includes(share) && !JSON.stringify(d).includes(unlockSecret));
    const t = repoFor('t1');
    const atts = await t.b.list(`exams/${examId}/attempts`);
    assert.equal(atts.length, 1);
    assert.equal(atts[0].submission.eventCounts['offline-restart'], 1);
    assert.ok(atts[0].submission.notes.some((n) => n.severity === 'review' && /通信のない状態での再起動/.test(n.text)), '教員の確認事項になる');
    assert.ok(!atts[0].submission.notes.some((n) => /一致しません/.test(n.text)), '答案と記録は一致');
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} catch (e) { failed = true; if (!results.length || results[results.length - 1]) console.log('not ok -', e.message); }
finally { await ctx?.close().catch(() => {}); server.close(); await env.cleanup(); rmSync(profileDir, { recursive: true, force: true }); }
console.log(`# pass ${results.filter(Boolean).length}\n# fail ${results.filter((x) => !x).length}`);
process.exit(failed ? 1 : 0);
