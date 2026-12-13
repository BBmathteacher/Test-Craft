// 本番環境モード：受験中の妨害・事故の検証（rc.3、デモモード・合成データ）
// 画面離脱・端末時刻の変更・ブラウザの再起動・解答消失・重複提出・確定後の変更
// 教員：本番環境モード ON で配信 → 生徒：事前取得・機内モード（オフライン）・開始コード → 通信復帰で停止
// → 誤った解除コード（待ち時間）→ 教員の解除コード表で解除 → 確定 → 通信復帰後に提出 → 教員：記録の確認・採点
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { server, url } = await serve(root);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1024, height: 1366 } });
const errors = [];
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('ok -', name); }
  catch (e) { await page.screenshot({ path: process.env.E2E_FAIL_SHOT || join(root, 'tests/e2e/screens/secure-extra-fail.png'), fullPage: true }).catch(() => {}); results.push(['ng', name]); console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 6).join('\n   ')); throw e; }
}
let page = await ctx.newPage();
const watch = (p) => { p.on('pageerror', (e) => errors.push('pageerror: ' + e.message)); p.on('dialog', (d) => d.accept()); };
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
page.on('dialog', (d) => d.accept());

async function loginAs(label) {
  await page.goto(url + '/?spectra=mock#/');
  if (await page.locator('#signout').isVisible()) await page.click('#signout');
  await page.click(`text=${label}`);
  await page.waitForSelector('nav.tiles');
}
const okDialog = () => page.locator('dialog.dlg button[value="1"]').click();
const next = () => page.click('#next');
const localInput = (ms) => new Date(ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

let startCode = '', unlockTable = [];
try {
  await step('教員：本番環境モード ON で作成・配信（開始コードは教員側だけ）', async () => {
    await loginAs('教員として試す');
    await page.click('text=テストを作る');
    await page.fill('#title', '合成 本番モード2');
    await page.selectOption('#mode', 'secure');
    await next();
    await page.setInputFiles('#files', join(root, 'tests/e2e/fixtures/synthetic-page.png'));
    await page.waitForSelector('#pg figure');
    await next();
    await page.click('text=ページ全体を1問にする');
    await page.waitForFunction(() => document.querySelectorAll('.pages figure').length === 1);
    await page.waitForTimeout(300);
    await next();
    await page.waitForFunction(() => document.querySelectorAll('#tbl .badge.ok').length >= 1, null, { timeout: 15000 });
    await next(); await next(); await next();
    await page.waitForFunction(() => document.querySelector('[data-a="answer"]')?.value === '5', null, { timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: '/tmp/claude-0/s/257715215634/scratchpad/sec.png', fullPage: true }); throw e; });
    await next();
    await page.fill('#oa', localInput(Date.now() - 60000)); await page.locator('#oa').dispatchEvent('change');
    await page.fill('#pa', localInput(Date.now() - 120000)); await page.locator('#pa').dispatchEvent('change');
    await next();
    await page.click('#all');
    await next();
    await page.click('#pub');
    await okDialog();
    await page.waitForSelector('text=配信済み', { timeout: 20000 });
    startCode = (await page.locator('.codebig').first().textContent()).trim();
    assert.match(startCode, /^\d{6}$/);
    await page.click('text=テスト管理へ');
    await page.click('text=解除コード');
    await page.waitForSelector('table td b');
    unlockTable = await page.locator('table td b').allTextContents();
    assert.equal(unlockTable.length, 48);
  });


  const unlock = async () => {
    await page.waitForSelector('.lockscreen', { timeout: 8000 });
    const slot = Number(await page.locator('.lockscreen .slot').textContent());
    const reason = await page.locator('.lockscreen').textContent();
    await page.fill('#uc', unlockTable[slot]);
    await page.click('#ub');
    await page.waitForFunction(() => !document.querySelector('.lockscreen'), null, { timeout: 8000 });
    return reason;
  };
  const answerShown = () => page.locator('.cell[data-cell="ア"] b').first().textContent();

  await step('生徒：オフラインで開始し、解答を入力', async () => {
    await loginAs('生徒2として試す');
    await page.click('text=テストを受ける');
    await page.click('text=開く');
    await page.waitForSelector('text=問題データを端末に保存しました');
    await ctx.setOffline(true);
    await page.check('#ready');
    await page.fill('#sc', startCode);
    await page.click('#go');
    await page.waitForSelector('.keypad', { timeout: 20000 });
    await page.click('.keypad [data-k="5"]');
    assert.equal(await answerShown(), '5');
  });

  await step('画面離脱（別のアプリ・ホームへ）を検知して停止 → 教員のコードで解除', async () => {
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    const reason = await unlock();
    assert.match(reason, /画面|離/);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); });
  });

  await step('端末の時刻を1時間進めると停止（時刻変更の検知）', async () => {
    await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 3600000; });
    const reason = await unlock();
    assert.match(reason, /時刻/);
  });

  // 通信がない状態でブラウザを開き直すと、ページ自体を読み込めない（オフライン用のキャッシュは未実装）。
  // そのため再起動は通信のある状態で検証し、オフライン中の再起動は実機・運用上の注意として扱う。
  await step('ブラウザを閉じて開き直す（再起動）→ 停止として記録、解答は消えていない', async () => {
    await page.close();
    await ctx.setOffline(false);
    page = await ctx.newPage(); watch(page);
    await page.goto(url + '/?spectra=mock#/');
    // デモのログインはタブごと（本番の Google ログインは端末に保持される）
    if (await page.locator('text=生徒2として試す').count()) await page.click('text=生徒2として試す');
    await page.waitForSelector('nav.tiles, .lockscreen', { timeout: 15000 });
    if (!(await page.locator('.lockscreen').count())) {
      await page.click('text=テストを受ける');
      await page.click('a:has-text("続ける")');
    }
    const reason = await unlock();
    assert.match(reason, /閉じた|再読み込み|再起動/);
    assert.equal(await answerShown(), '5', '解答が残っている');
  });

  await step('確定後は解答を変更できず、通信復帰後の提出は二重に押しても1件だけ', async () => {
    await ctx.setOffline(true);
    await page.click('#submit');
    await okDialog();
    await page.waitForSelector('text=解答は確定済み・未提出です', { timeout: 15000 });
    assert.equal(await page.locator('.keypad').count(), 0, '確定後は入力欄がない');
    await ctx.setOffline(false);
    await page.click('text=戻る');
    await page.click('a:has-text("提出する")');
    await Promise.all([page.click('#up'), page.click('#up').catch(() => {})]);
    await page.waitForSelector('text=提出しました', { timeout: 15000 });
    await page.goto(url + '/?spectra=mock#/');
    await page.click('text=テストを受ける');
    await page.waitForSelector('text=提出済み', { timeout: 10000 });
  });

  await step('教員：答案は1件だけ、停止の記録（画面離脱・時刻・再起動）が残る', async () => {
    await loginAs('教員として試す');
    await page.click('text=採点・返却');
    await page.click('text=合成 本番モード2');
    await page.waitForSelector('#grade');
    assert.equal(await page.locator('[data-open]').count(), 1, '答案は1件');
    await page.locator('[data-open]').first().click();
    await page.waitForSelector('text=本番環境モードの記録');
    const log = await page.locator('body').textContent();
    assert.match(log, /画面から離れた/, '画面離脱の記録');
    assert.match(log, /端末時刻の変更/, '時刻変更の記録');
    assert.match(log, /アプリを閉じた|再読み込み/, '再起動の記録');
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} finally {
  await browser.close();
  server.close();
  const ng = results.filter((r) => r[0] === 'ng').length;
  console.log(`# pass ${results.length - ng}\n# fail ${ng}`);
  process.exit(ng ? 1 : 0);
}
