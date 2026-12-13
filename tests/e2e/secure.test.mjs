// 本番環境モード（実験機能）のブラウザ通しテスト（デモモード・合成データ）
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
  catch (e) { await page.screenshot({ path: process.env.E2E_FAIL_SHOT || join(root, 'tests/e2e/screens/secure-fail.png'), fullPage: true }).catch(() => {}); results.push(['ng', name]); console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 6).join('\n   ')); throw e; }
}
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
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
    await page.fill('#title', '合成 本番モード');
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

  await step('生徒：事前取得（暗号化）→ 機内モード → 開始コードで開始', async () => {
    await loginAs('生徒1として試す');
    await page.click('text=テストを受ける');
    await page.click('text=開く');
    await page.waitForSelector('text=問題データを端末に保存しました');
    assert.equal(await page.locator('.qtext').count(), 0, '開始前に問題文が見えない');
    await ctx.setOffline(true);
    await page.waitForSelector('#net >> text=通信なし');
    await page.check('#ready');
    await page.fill('#sc', '000000' === startCode ? '111111' : '000000');
    await page.click('#go');
    await page.waitForSelector('.toast.ng', { timeout: 20000 });
    await page.fill('#sc', startCode);
    await page.click('#go');
    await page.waitForSelector('.keypad', { timeout: 20000 });
    await page.click('.keypad [data-k="5"]');
  });

  let slot;
  await step('通信復帰を検知して停止、誤った解除コードは待ち時間、教員のコードで解除（停止中は時間が減らない）', async () => {
    await ctx.setOffline(false);
    await page.waitForSelector('.lockscreen', { timeout: 5000 });
    slot = Number(await page.locator('.lockscreen .slot').textContent());
    const t1 = await page.locator('#timer').textContent();
    await page.fill('#uc', unlockTable[slot] === '000000' ? '111111' : '000000');
    await page.click('#ub');
    await page.waitForSelector('#um >> text=解除コードが違います');
    await page.waitForTimeout(2500);
    assert.equal(await page.locator('#timer').textContent(), t1, '停止中は残り時間が減らない');
    await ctx.setOffline(true);
    await page.fill('#uc', unlockTable[slot]);
    await page.click('#ub');
    // 1回目の誤りの後の待ち時間がある場合は待って再入力
    for (let i = 0; i < 10 && await page.locator('.lockscreen').count(); i++) { await page.waitForTimeout(1000); await page.click('#ub').catch(() => {}); }
    assert.equal(await page.locator('.lockscreen').count(), 0, '解除された');
  });

  await step('確定 → 通信がない間は端末に保持 → 通信復帰後に提出', async () => {
    await page.click('#submit');
    await okDialog();
    await page.waitForSelector('text=解答は確定済み・未提出です', { timeout: 15000 });
    // 確定後は解答を変更できない
    await ctx.setOffline(false);
    await page.click('text=戻る');
    await page.waitForSelector('text=確定済み・未提出');
    await page.click('a:has-text("提出する")');
    await page.click('#up');
    await page.waitForSelector('text=提出しました', { timeout: 15000 });
  });

  await step('教員：採点、停止の記録は要確認情報として表示（自動で0点にしない）', async () => {
    await loginAs('教員として試す');
    await page.click('text=採点・返却');
    await page.click('text=合成 本番モード');
    await page.click('#grade');
    await page.waitForSelector('.toast >> text=採点 1 件', { timeout: 15000 });
    const row = page.locator('tr', { hasText: '1番' }).first();
    assert.match(await row.textContent(), /10 \/ 10/);
    await row.locator('[data-open]').click();
    await page.waitForSelector('text=本番環境モードの記録');
    assert.match(await page.locator('body').textContent(), /通信が復帰した/);
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} finally {
  await browser.close();
  server.close();
  const ng = results.filter((r) => r[0] === 'ng').length;
  console.log(`# pass ${results.length - ng}\n# fail ${ng}`);
  if (ng || errors.length) { if (errors.length) console.log(errors.join('\n')); process.exitCode = 1; }
}
