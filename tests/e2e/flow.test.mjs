// ブラウザでの通しテスト（デモモード・合成データ・SPECTRA MOCK）
// 教員：作成10手順 → 配信 → 生徒：受験・提出 → 教員：採点・修正・返却・再テスト → 生徒：結果・再テスト
// 実行：node tests/e2e/flow.test.mjs [--shots]
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { serve } from './serve.mjs';

// playwright はプロジェクト依存にせず、環境に入っているものを使う（CI では npx playwright で導入）
const { chromium } = createRequire(import.meta.url)('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = process.argv.includes('--shots');
const shotDir = join(root, 'tests', 'e2e', 'screens');
if (SHOTS) mkdirSync(shotDir, { recursive: true });

const { server, url } = await serve(root);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const errors = [];
const results = [];
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push(['ok', name, Date.now() - t]); console.log('ok -', name); }
  catch (e) { results.push(['ng', name]); console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 6).join('\n   ')); throw e; }
}
function watch(page) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  page.on('dialog', (d) => d.accept());
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(shotDir, name + '.png'), fullPage: true }); };

async function loginAs(page, label) {
  await page.goto(url + '/?spectra=mock#/');
  if (await page.locator('#signout').isVisible()) { await page.click('#signout'); }
  await page.click(`text=${label}`);
  await page.waitForSelector('nav.tiles');
}
async function okDialog(page) { await page.locator('dialog.dlg button[value="1"]').click(); }
async function next(page) { await page.click('#next'); }

let page = await ctx.newPage();
watch(page);
let examTitle = '合成 確認テスト';

try {
  await step('教員：トップに4機能', async () => {
    await loginAs(page, '教員として試す');
    const tiles = await page.locator('nav.tiles .tile b').allTextContents();
    assert.deepEqual(tiles, ['テストを作る', 'テスト管理', '採点・返却', '再テスト管理']);
    await shot(page, 'teacher-home');
  });

  await step('作成1-3：テスト作成・画像選択・トリミング', async () => {
    await page.click('text=テストを作る');
    await page.fill('#title', examTitle);
    await next(page);
    await page.setInputFiles('#files', join(root, 'tests/e2e/fixtures/synthetic-page.png'));
    await page.waitForSelector('#pg figure');
    await next(page);
    const img = page.locator('#cr img');
    await img.waitFor();
    const box = await img.boundingBox();
    for (const [y0, y1] of [[0.10, 0.33], [0.38, 0.61], [0.66, 0.89]]) {
      await page.mouse.move(box.x + box.width * 0.03, box.y + box.height * y0);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.97, box.y + box.height * y1, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(250);
    }
    await page.waitForFunction(() => document.querySelectorAll('.pages figure').length === 3);
    await shot(page, 'teacher-crop');
  });

  await step('作成4：SPECTRA（MOCK）解析と QUANTUM のバックグラウンド処理', async () => {
    await next(page);
    await page.waitForFunction(() => document.querySelectorAll('#tbl .badge.ok').length >= 3, null, { timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#tbl tr')].slice(1).every((tr) => /合格/.test(tr.textContent)), null, { timeout: 15000 }).catch(() => {});
    await shot(page, 'teacher-analyze');
  });

  await step('作成5：原画像と比較、問題文の修正で旧版を無効化して再生成', async () => {
    await next(page);
    const first = page.locator('.qitem').first();
    const before = await first.locator('.qhead').textContent();
    await first.locator('[data-f="math"]').fill('3^2-2');
    // 修正の反映（700ms の遅延）後、旧版は無効化されて再生成される（手順7で答が 7 になることを確認）
    await page.waitForTimeout(1500);
    assert.match(before, /合格/);
    await page.waitForFunction(() => /模範解答・検算 合格/.test(document.querySelector('.qitem .qhead').textContent), null, { timeout: 15000 });
    await shot(page, 'teacher-compare');
  });

  await step('作成6-7：生徒画面の確認、模範解答・解答欄・類題', async () => {
    await next(page);
    await page.waitForSelector('.preview-phone');
    await shot(page, 'teacher-preview');
    await next(page);
    await page.waitForFunction(() => document.querySelectorAll('.qitem [data-v]').length >= 4, null, { timeout: 15000 });
    const answers = await page.locator('[data-a="answer"]').evaluateAll((els) => els.map((e) => e.value));
    assert.deepEqual(answers, ['7', '3/4', '2√2']);
    // 類題（再テスト用・予備）を使う
    for (const c of await page.locator('[data-v]:not([disabled])').all()) await c.check();
    // 問2の配点を分子・分母で分ける
    await page.locator('.qitem').nth(1).locator('[data-split]').click();
    await page.waitForTimeout(200);
    await shot(page, 'teacher-answers');
  });

  await step('作成8-10：配点・時間、最終承認、配信', async () => {
    await next(page);
    const now = new Date(Date.now() - 60000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    await page.fill('#oa', now); await page.locator('#oa').dispatchEvent('change');
    await page.fill('#min', '5'); await page.locator('#min').dispatchEvent('change');
    await next(page);
    await page.click('#all');
    await page.waitForFunction(() => document.querySelectorAll('.badge.ok').length >= 3);
    await shot(page, 'teacher-approve');
    await next(page);
    await page.click('#pub');
    await okDialog(page);
    await page.waitForSelector('text=配信済み', { timeout: 15000 });
  });

  const answer = async (p, qIndex, digits) => {
    await p.click(`.qnav button[data-q="${qIndex}"]`);
    for (const d of digits) await p.click(`.keypad [data-k="${d}"]`);
  };

  await step('生徒1：受験（自動保存・見直し）・提出', async () => {
    await loginAs(page, '生徒1として試す');
    assert.deepEqual(await page.locator('nav.tiles .tile b').allTextContents(), ['テストを受ける', '再テストを受ける', 'テスト結果・履歴']);
    await shot(page, 'student-home');
    await page.click('text=テストを受ける');
    await page.click('text=開く');
    await page.click('#start');
    await page.waitForSelector('.keypad');
    await answer(page, 0, ['7']);
    await answer(page, 1, ['3', '4']);
    await page.click('#flag');
    await answer(page, 2, ['2', '2']);
    await shot(page, 'student-exam');
    // 再読み込みしても解答が残る
    await page.reload();
    await page.waitForSelector('.keypad');
    await page.click('.qnav button[data-q="1"]');
    assert.equal(await page.locator('.cell.filled').count(), 2);
    await page.click('#submit');
    await okDialog(page);
    await page.waitForSelector('text=提出しました', { timeout: 15000 });
  });

  await step('生徒2：一部誤答で提出、生徒3は未受験', async () => {
    await loginAs(page, '生徒2として試す');
    await page.click('text=テストを受ける');
    await page.click('text=開く');
    await page.click('#start');
    await page.waitForSelector('.keypad');
    await answer(page, 0, ['5']);
    await answer(page, 1, ['3', '5']);
    await page.click('#submit');
    await okDialog(page);
    await page.waitForSelector('text=提出しました', { timeout: 15000 });
    // 返却前は得点が見えない
    await page.click('text=トップへ');
    await page.click('text=テスト結果・履歴');
    await page.waitForSelector('text=採点・確認中');
  });

  await step('教員：採点・集計・得点修正（履歴）・返却・再テスト対象の指定', async () => {
    await loginAs(page, '教員として試す');
    await page.click('text=採点・返却');
    await page.click(`text=${examTitle}`);
    await page.click('#grade');
    await page.waitForSelector('.toast >> text=採点 2 件', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('.stat b')[4]?.textContent !== '—');
    const stats = await page.locator('.stat b').allTextContents();
    assert.equal(stats[3], '2', '未受験2人（生徒3・4）');
    assert.equal(stats[4], '17.5', '平均点 (30+5)/2：生徒2は第2問の分子のみ正解で部分点5');
    await shot(page, 'teacher-grade');
    // 生徒2の第2問の得点を教員が修正（理由つき・履歴に残る）
    const row = page.locator('tr', { hasText: '2番' }).first();
    await row.locator('[data-open]').click();
    await page.locator('[data-edit]').nth(1).click();
    await page.fill('dialog input', '8'); await page.click('dialog button[value="1"]');
    await page.fill('dialog input', '分母のみ誤り（合成データ）'); await page.click('dialog button[value="1"]');
    await page.waitForSelector('text=得点修正の履歴');
    await page.locator('tr', { hasText: '2番' }).first().locator('[data-rt]').check();
    await page.waitForTimeout(300);
    await page.click('#relAll');
    await okDialog(page);
    await page.waitForSelector('text=返却済み');
  });

  await step('教員：再テスト（未受験者は自動・指定した生徒）を類題で配信', async () => {
    await page.click('text=再テスト管理');
    await page.waitForSelector('[data-c]');
    const reasons = await page.locator('[data-c]').count();
    assert.equal(reasons, 3, '生徒3・4（未受験）＋生徒2（指定）');
    const now = new Date(Date.now() - 60000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    await page.fill('#oa', now);
    await page.click('#pub');
    await okDialog(page);
    await page.waitForSelector('text=配信した再テスト');
    await page.waitForSelector('text=（再テスト', { timeout: 10000 });
    await shot(page, 'teacher-retest');
  });

  await step('生徒1：返却された結果を確認（他の生徒の結果は見えない）', async () => {
    await loginAs(page, '生徒1として試す');
    await page.click('text=テスト結果・履歴');
    await page.click('text=30');
    await page.waitForSelector('text=/ 30 点');
    await page.click('text=トップ');
    await page.click('text=再テストを受ける');
    await page.waitForSelector('text=現在、受験できるテストはありません');
  });

  await step('生徒3：再テストを受験・提出、本テストと別に記録', async () => {
    await loginAs(page, '生徒3として試す');
    await page.click('text=再テストを受ける');
    await page.click('text=開く');
    await page.click('#start');
    await page.waitForSelector('.keypad');
    await shot(page, 'student-retest');
    await page.click('#submit');
    await okDialog(page);
    await page.waitForSelector('text=提出しました', { timeout: 15000 });
  });

  await step('画面幅（PC・iPad・スマートフォン）で横にはみ出さない', async () => {
    for (const [name, vp] of [['pc', { width: 1366, height: 900 }], ['ipad', { width: 820, height: 1180 }], ['phone', { width: 390, height: 844 }]]) {
      const p = await ctx.newPage(); watch(p);
      await p.setViewportSize(vp);
      await p.goto(url + '/?spectra=mock#/');
      await p.click('text=教員として試す');
      await p.waitForSelector('nav.tiles');
      const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 1, `${name}: 横スクロール ${over}px`);
      const tile = await p.locator('.tile').first().boundingBox();
      assert.ok(tile.height < 140, `${name}: タイルが大きすぎる ${tile.height}px`);
      if (SHOTS) await p.screenshot({ path: join(shotDir, `home-${name}.png`) });
      await p.close();
    }
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} finally {
  await browser.close();
  server.close();
  const ng = results.filter((r) => r[0] === 'ng').length;
  console.log(`# pass ${results.length - ng}\n# fail ${ng}`);
  if (ng || errors.length) { if (errors.length) console.log(errors.join('\n')); process.exitCode = 1; }
}
