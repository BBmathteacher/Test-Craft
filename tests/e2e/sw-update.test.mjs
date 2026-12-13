// rc.4 Service Worker：通信がなくても起動できること、新しい版への切り替えで受験を壊さないこと（デモモード・合成データ）
//  ・アプリ本体を保存 → 通信なしで再読み込みしても開く
//  ・新しい版が出ても、受験中（端末内に running / locked の答案がある）は切り替えない。再読み込みしても古い版のまま
//  ・受験がなければ「更新する」で新しい版に切り替わる
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// 公開ファイルの複製を配信する（新しい版の公開を、複製の sw.js を書き換えて再現する）
const site = mkdtempSync(join(tmpdir(), 'tc-site-'));
for (const p of ['index.html', 'sw.js', 'app', 'assets']) cpSync(join(root, p), join(site, p), { recursive: true });
const { server, url } = await serve(site);
const browser = await chromium.launch();
const ctx = await browser.newContext();
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const results = [];
let failed = false;
async function step(name, fn) {
  try { await fn(); results.push(true); console.log('ok -', name); }
  catch (e) { results.push(false); failed = true; console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 6).join('\n   ')); throw e; }
}
const version = () => page.evaluate(() => new Promise((res) => {
  navigator.serviceWorker.addEventListener('message', (e) => res(e.data), { once: true });
  navigator.serviceWorker.controller.postMessage({ type: 'VERSION' });
}));
const kvSet = (key, value) => page.evaluate(async ([k, v]) => { const { KV } = await import('/app/data/idb.js'); await new KV('testcraft-offline').set(k, v); }, [key, value]);
const kvDel = (key) => page.evaluate(async (k) => { const { KV } = await import('/app/data/idb.js'); await new KV('testcraft-offline').del(k); }, key);

try {
  let v1;
  await step('アプリ本体を端末に保存し、通信がなくても開く', async () => {
    await page.goto(url + '/#/');
    await page.waitForSelector('text=教員として試す');
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 });
    v1 = await version();
    assert.match(v1.hash, /^[0-9a-f]{16}$/);
    await ctx.setOffline(true);
    await page.reload();
    await page.waitForSelector('text=教員として試す');
    assert.equal((await version()).hash, v1.hash);
    await ctx.setOffline(false);
  });

  await step('新しい版が出ても、受験中は切り替えない（再読み込みしても古い版のまま）', async () => {
    const sw = readFileSync(join(site, 'sw.js'), 'utf8');
    writeFileSync(join(site, 'sw.js'), sw.replace(`"hash":"${v1.hash}"`, '"hash":"0000000000000002"'));
    await kvSet('sess:demo-s1:e-running', { status: 'running', mode: 'secure', examId: 'e-running' });
    await page.evaluate(async () => { const { swState } = await import('/app/sw-client.js'); await swState.registration.update(); });
    await page.waitForSelector('#swupdate', { timeout: 15000 });
    await page.click('#swgo');
    await page.waitForSelector('text=受験中の答案がこの端末にあるため');
    await page.reload();
    await page.waitForSelector('text=教員として試す');
    assert.equal((await version()).hash, v1.hash, '受験中は古い版のまま');
  });

  await step('受験がなければ「更新する」で新しい版に切り替わる', async () => {
    await kvDel('sess:demo-s1:e-running');
    await page.waitForSelector('#swupdate', { timeout: 15000 });
    await Promise.all([page.waitForEvent('load'), page.click('#swgo')]);
    await page.waitForSelector('text=教員として試す');
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller);
    assert.equal((await version()).hash, '0000000000000002');
    const names = await page.evaluate(() => caches.keys());
    assert.deepEqual(names.filter((n) => n.startsWith('tc-shell-')), [names.find((n) => n.endsWith('-0000000000000002'))], '古い版のキャッシュは削除');
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} catch (e) { failed = true; }
finally { await browser.close(); server.close(); rmSync(site, { recursive: true, force: true }); }
console.log(`# pass ${results.filter(Boolean).length}\n# fail ${results.filter((x) => !x).length}`);
process.exit(failed ? 1 : 0);
