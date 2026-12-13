// ブラウザ × Firebase エミュレータ（Auth・Firestore）：Google 認証・教員承認制・権限管理
// 本番と同じ Firebase JS SDK（CDN の URL をローカルの node_modules/firebase に差し替える）と本番の Rules を使う。
// 実行：firebase emulators:exec --project demo-testcraft --only firestore,auth "node tests/e2e/emulator.test.mjs"
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { serve } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fbDir = dirname(require.resolve('firebase/package.json'));
const FS = 'http://127.0.0.1:8180/v1/projects/demo-testcraft/databases/(default)/documents';

await fetch('http://127.0.0.1:8180/emulator/v1/projects/demo-testcraft/databases/(default)/documents', { method: 'DELETE' });
await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-testcraft/accounts', { method: 'DELETE' });
// 管理者の登録はコンソールでのみ行う運用のため、エミュレータの管理者権限（owner）で admins/{uid} を作る
async function seedAdmin(uid) {
  const r = await fetch(`${FS}/admins?documentId=${uid}`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { note: { stringValue: 'synthetic' } } }) });
  assert.equal(r.status, 200, await r.text());
}

const { server, url } = await serve(root);
const browser = await chromium.launch();
const errors = [];
let failed = false;
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(true); console.log('ok -', name); }
  catch (e) { results.push(false); failed = true; console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 6).join('\n   ')); }
}
async function session(account) {
  const ctx = await browser.newContext();
  await ctx.route('https://www.gstatic.com/firebasejs/**', async (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop();
    route.fulfill({ status: 200, contentType: 'text/javascript', body: await readFile(join(fbDir, file)) });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(account + ': ' + e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(url + '/?emulator=1#/');
  await page.waitForSelector('[data-syn]');
  await page.click(`[data-syn^="${account}|"]`);
  await page.waitForFunction(() => !document.querySelector('[data-syn]'), null, { timeout: 15000 });
  // アプリが使っている Repo（本番と同じ処理・同じ Rules）を直接呼ぶための入口
  const call = (fn, ...args) => page.evaluate(async ([src, a]) => {
    const { ctx } = await import('/app/main.js');
    try { return { ok: true, value: await (0, eval)(src)(ctx, ...a) }; } catch (e) { return { ok: false, code: e.code || e.message }; }
  }, [fn.toString(), args]);
  const uid = (await call((c) => c.backend.currentUser().uid)).value;
  return { ctx, page, call, uid };
}
let adminReady = false;
async function adminSession() {
  const adm = await session('syn-admin');
  if (!adminReady) { await seedAdmin(adm.uid); adminReady = true; await adm.page.reload(); }
  await adm.page.waitForSelector('text=管理者：教員の承認');
  return adm;
}
const register = async (s, role, name) => {
  await s.page.waitForSelector('#role');
  await s.page.fill('#dn', name); await s.page.selectOption('#role', role); await s.page.click('#go');
};

let classId, joinCode, studentUid;
try {
  const tA = await session('syn-teacher');
  await step('認証：エミュレータの Google 認証で教員Aが利用登録 → 承認待ち（教員の機能は使えない）', async () => {
    assert.match(await tA.page.textContent('#modeBadge'), /エミュレータ/);
    await register(tA, 'teacher', '合成教員A');
    await tA.page.waitForSelector('text=管理者の承認待ち');
    // 承認待ちの教員が教員画面の URL を直接開いても、教員の画面は出ない
    await tA.page.evaluate(() => { location.hash = '#/t/create'; });
    await tA.page.waitForSelector('text=管理者の承認待ち');
    assert.equal(await tA.page.locator('#title').count(), 0, 'テスト作成の画面は出ない');
    await tA.page.evaluate(() => { location.hash = '#/'; });
    const r = await tA.call((c) => c.repo.createClass('不正なクラス'));
    assert.equal(r.ok, false, '未承認の教員はクラスを作れない');
  });

  await step('権限：利用者は自分の役割・承認状態を書き換えられない', async () => {
    const r = await tA.call((c, me) => c.backend.update('users/' + me, { status: 'approved' }), tA.uid);
    assert.equal(r.code, 'permission-denied', '教員が自分を承認できない');
    const s = await session('syn-s2');
    await register(s, 'student', '合成生徒2');
    const r2 = await s.call((c, me) => c.backend.update('users/' + me, { role: 'teacher', status: 'approved' }), s.uid);
    assert.equal(r2.code, 'permission-denied');
    assert.equal(r2.ok, false, '生徒が教員に昇格できない');
    const r3 = await s.call((c) => c.repo.listUsers('pending'));
    assert.equal(r3.ok, false, '生徒は利用者一覧を読めない');
    await s.ctx.close();
  });

  await step('教員承認制：管理者が画面で教員Aを承認 → 教員Aがトップの4機能を使える', async () => {
    const adm = await adminSession();
    await adm.page.locator('tr', { hasText: '合成教員A' }).locator('[data-ok]').click();
    await adm.page.waitForSelector('text=承認待ちの教員はいません', { timeout: 10000 });
    await adm.ctx.close();
    await tA.page.reload();
    await tA.page.waitForSelector('nav.tiles');
    const r = await tA.call(async (c) => { const id = await c.repo.createClass('合成クラス'); const cl = await c.backend.get('classes/' + id); return { id, joinCode: cl.joinCode }; });
    assert.equal(r.ok, true, JSON.stringify(r));
    ({ id: classId, joinCode } = r.value);
  });

  await step('クラス参加：生徒は参加コードで申請 → 教員の承認まで試験一覧を読めない', async () => {
    const s1 = await session('syn-s1');
    await register(s1, 'student', '合成生徒1');
    assert.equal((await s1.call((c, id) => c.repo.joinClass(id, 'WRONGCODE', '合成生徒1'), classId)).ok, false, '誤った参加コードは拒否');
    assert.equal((await s1.call((c, id, code) => c.repo.joinClass(id, code, '合成生徒1'), classId, joinCode)).ok, true);
    const before = await s1.call((c, id) => c.backend.list(`classes/${id}/feed`), classId);
    assert.equal(before.ok, false, '承認前は読めない');
    assert.equal((await s1.call((c, id) => c.backend.update(`classes/${id}/members/${c.backend.currentUser().uid}`, { status: 'approved' }), classId)).ok, false, '自分で承認できない');
    assert.equal((await tA.call((c, id, u) => c.repo.setMember(id, u, { status: 'approved', label: '1番' }), classId, s1.uid)).ok, true);
    studentUid = s1.uid;
    const after = await s1.call((c, id) => c.backend.list(`classes/${id}/feed`), classId);
    assert.equal(after.ok, true, '承認後は読める');
    await s1.ctx.close();
  });

  await step('分離：別の教員Bは教員Aのクラス・名簿を読めない', async () => {
    const tB = await session('syn-teacher2');
    await register(tB, 'teacher', '合成教員B');
    const adm = await adminSession();
    await adm.page.locator('tr', { hasText: '合成教員B' }).locator('[data-ok]').click();
    await adm.page.waitForSelector('text=承認待ちの教員はいません');
    await adm.ctx.close();
    await tB.page.reload(); await tB.page.waitForSelector('nav.tiles');
    assert.equal((await tB.call((c, id) => c.backend.get('classes/' + id), classId)).value, null);
    assert.equal((await tB.call((c, id) => c.repo.listMembers(id), classId)).ok, false);
    assert.equal((await tB.call((c, id) => c.repo.setMember(id, u, { status: 'removed' }), classId, studentUid)).ok, false);
    await tB.ctx.close();
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} catch (e) { failed = true; console.log('not ok -', e.message); }
finally { await browser.close(); server.close(); }
console.log(`# pass ${results.filter(Boolean).length}\n# fail ${results.filter((x) => !x).length}`);
process.exit(failed ? 1 : 0);
