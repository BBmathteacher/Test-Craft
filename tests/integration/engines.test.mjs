// ローカル通し検証：Test Craft（ブラウザ）→ SPECTRA（FREE・Tesseract）→ QUANTUM 本体
// 印刷された数学の問題を想定した合成画像（tests/integration/fixtures/page.png）を使う。
// 画像解析 → 照合・修正 → 模範解答・独立検算・類題（再テスト用・予備）→ 共通テスト型解答欄 → 承認・配信
// 必要なもの：SPECTRA_DIR・QUANTUM_DIR（各リポジトリの作業コピー）、tesseract（jpn）、playwright。
// 実行：SPECTRA_DIR=<解析エンジンの作業コピー> QUANTUM_DIR=<検証エンジンの作業コピー> node tests/integration/engines.test.mjs
// トークン・パスワードはこのテストのためだけの合成値（実環境の値ではない）。
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { serve } from '../e2e/serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SPECTRA_DIR = process.env.SPECTRA_DIR && resolve(process.env.SPECTRA_DIR);
const QUANTUM_DIR = process.env.QUANTUM_DIR && resolve(process.env.QUANTUM_DIR);
if (!SPECTRA_DIR || !QUANTUM_DIR) { console.log('# skip: SPECTRA_DIR と QUANTUM_DIR を指定してください'); process.exit(0); }

const SPECTRA_TOKEN = 'synthetic-testcraft-teacher-token-' + 'x'.repeat(16);
const QUANTUM_TOKEN = 'synthetic-quantum-testcraft-token-' + 'y'.repeat(16);
const tmp = mkdtempSync(join(tmpdir(), 'tc-engines-'));
const procs = [];
const report = { startedAt: new Date().toISOString(), steps: [], requests: {} };

const { server, url } = await serve(root, 8090);
const ORIGIN = url;
function start(cmd, args, cwd, env, readyUrl) {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
  procs.push(p);
  return (async () => {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(readyUrl, { method: 'POST' }); if (r.status) return p; } catch { /* 起動待ち */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('起動できません: ' + cmd + '\n' + log.slice(-2000));
  })();
}
const SPECTRA = 'http://127.0.0.1:3110', QUANTUM = 'http://127.0.0.1:3210';
await Promise.all([
  start('python3', ['-m', 'bbvision.server'], SPECTRA_DIR, {
    BB_VISION_DB: join(tmp, 'vision.sqlite3'), BB_VISION_ADMIN_PASSWORD: 'synthetic-admin-password-1',
    BB_VISION_TOKEN_MATH_PRACTICE: 'synthetic-math-token-0001', BB_VISION_TOKEN_TEST_CRAFT: 'synthetic-craft-token-0001',
    BB_VISION_TOKEN_CLASS_SUBMIT: 'synthetic-class-token-0001', BB_TESTCRAFT_TEACHER_TOKEN: SPECTRA_TOKEN,
    BB_SPECTRA_CORS_ORIGINS: ORIGIN, BB_SPECTRA_MODE: 'FREE', PORT: '3110',
  }, SPECTRA + '/api/v7/education/session'),
  start('python3', ['-m', 'uvicorn', '--factory', 'quantum.main:from_environment', '--host', '127.0.0.1', '--port', '3210'], QUANTUM_DIR, {
    QUANTUM_DB: join(tmp, 'q.sqlite3'), QUANTUM_ADMIN_PASSWORD: 'synthetic-quantum-admin-1',
    QUANTUM_TESTCRAFT_TOKEN: QUANTUM_TOKEN, QUANTUM_TESTCRAFT_ORIGINS: ORIGIN,
  }, QUANTUM + '/api/testcraft/v1/jobs'),
]);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// 教員が「連携設定」で入力した状態（接続先は localStorage、トークンはタブ限りの sessionStorage）
await ctx.addInitScript(([s, q, st, qt]) => {
  localStorage.setItem('tc-spectra-endpoint', s); localStorage.setItem('tc-quantum-endpoint', q);
  sessionStorage.setItem('tc-spectra-token', st); sessionStorage.setItem('tc-quantum-token', qt);
}, [SPECTRA, QUANTUM, SPECTRA_TOKEN, QUANTUM_TOKEN]);
const page = await ctx.newPage();
const errors = [], requests = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
page.on('request', (r) => { if (r.url().startsWith(SPECTRA) || r.url().startsWith(QUANTUM)) requests.push({ url: r.url(), method: r.method(), headers: r.headers(), body: r.postData() || '' }); });

async function step(name, fn) {
  const t = Date.now();
  try { await fn(); report.steps.push({ name, ok: true, ms: Date.now() - t }); console.log('ok -', name); }
  catch (e) { report.steps.push({ name, ok: false, error: e.message.slice(0, 500) }); console.log('not ok -', name, '\n  ', e.message.split('\n').slice(0, 8).join('\n   ')); throw e; }
}
const next = () => page.click('#next');
const items = () => page.locator('.qitem');

let failed = false;
try {
  await step('接続表示：SPECTRA・QUANTUM とも実接続（未検証）として表示', async () => {
    await page.goto(url + '/#/');
    await page.click('text=教員として試す');
    await page.waitForSelector('nav.tiles');
    assert.match(await page.textContent('body'), /QUANTUM：本体（実接続）/);
  });

  await step('作成1-3：合成プリント（3問）を取り込み、問題ごとに切り出す', async () => {
    await page.click('text=テストを作る');
    await page.fill('#title', '連携検証（合成）');
    await next();
    await page.setInputFiles('#files', join(root, 'tests/integration/fixtures/page.png'));
    await page.waitForSelector('#pg figure');
    await next();
    const img = page.locator('#cr img'); await img.waitFor();
    const box = await img.boundingBox();
    for (const [y0, y1] of [[0.01, 0.32], [0.34, 0.65], [0.67, 0.98]]) {
      await page.mouse.move(box.x + box.width * 0.01, box.y + box.height * y0); await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.99, box.y + box.height * y1, { steps: 5 }); await page.mouse.up();
      await page.waitForTimeout(250);
    }
    await page.waitForFunction(() => document.querySelectorAll('.pages figure').length === 3);
  });

  await step('作成4：SPECTRA 本体（FREE・OCR）で解析。読み取りだけの結果は「要確認」', async () => {
    await next();
    await page.waitForFunction(() => [...document.querySelectorAll('#tbl tr')].slice(1).every((tr) => /要確認|失敗/.test(tr.textContent)), null, { timeout: 90000 });
    const rows = await page.locator('#tbl tr').allTextContents();
    report.analysisRows = rows.slice(1);
    assert.ok(rows.slice(1).every((r) => /SPECTRA 本体/.test(r) && /要確認/.test(r)), rows.join('\n'));
  });

  await step('作成5：原画像と照合し、読み違えた数式を修正（旧版は無効化され QUANTUM が作り直す）', async () => {
    await next();
    const ocr = await items().evaluateAll((els) => els.map((e) => ({ text: e.querySelector('[data-f="text"]').value, math: e.querySelector('[data-f="math"]').value })));
    report.ocr = ocr;
    assert.match(ocr[0].text, /次の計算をせよ/); assert.match(ocr[2].text, /次の方程式を解け/);
    const correct = ['3^2-4', '1/2+1/3', 'x^2-5x+6=0'];
    // 読み違いの可能性（数式の形からの候補）が表示される。候補は自動では反映されない
    report.suspects = await items().evaluateAll((els) => els.map((e) => [...e.querySelectorAll('.notice li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim())));
    for (let i = 0; i < 3; i++) assert.equal(await items().nth(i).locator('[data-f="math"]').inputValue(), ocr[i].math, '候補は自動で反映しない');
    for (let i = 0; i < 3; i++) {
      const it = items().nth(i);
      // 候補が正しい式と一致するなら、教員が候補ボタンで入れる（入れた後も照合の確認をやり直す）
      const btns = it.locator('[data-sus]');
      for (let k = 0; k < await btns.count(); k++) {
        await btns.nth(k).click();
        if (await it.locator('[data-f="math"]').inputValue() === correct[i]) { report.candidateUsed = [...(report.candidateUsed || []), i + 1]; break; }
        await it.locator('[data-f="math"]').fill(ocr[i].math); // 合わない候補は元に戻す
        break;
      }
      if (await it.locator('[data-c="checked"]').count()) assert.equal(await it.locator('[data-c="checked"]').isChecked(), false);
      if (await it.locator('[data-f="math"]').inputValue() !== correct[i]) await it.locator('[data-f="math"]').fill(correct[i]);
      // 問3だけは照合の確認をまだしない（承認が止まることを後で確かめる）
      if (i < 2) await it.locator('[data-c="checked"]').check();
    }
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => [...document.querySelectorAll('.qitem .qhead')].every((h) => /模範解答・検算 合格/.test(h.textContent)), null, { timeout: 60000 });
  });

  await step('作成7：QUANTUM 本体の模範解答・独立検算・類題（再テスト用・予備）・共通テスト型解答欄', async () => {
    await next(); await next();
    await page.waitForFunction(() => document.querySelectorAll('.qitem [data-v]').length >= 6, null, { timeout: 60000 });
    const answers = await page.locator('[data-a="answer"]').evaluateAll((els) => els.map((e) => e.value));
    assert.deepEqual(answers, ['5', '5/6', 'x=2, 3']);
    const body = await page.textContent('#main, body');
    assert.match(body, /QUANTUM 本体/);
    assert.doesNotMatch(body, /代替エンジン（ブラウザ内）<\/span>/);
    // 解答欄（空欄の記号）が作られている
    report.templates = await page.locator('.qitem').evaluateAll((els) => els.map((e) => e.querySelectorAll('.answer-tpl .cell, .answer-tpl [data-cell]').length));
    assert.deepEqual(report.templates, [1, 2, 2], '解答欄：5→ア、5/6→ア/イ、x=2, 3→ア・イ');
    for (const c of await page.locator('[data-v]:not([disabled])').all()) await c.check();
    report.variantsUsable = await page.locator('[data-v]:not([disabled])').count();
    assert.ok(report.variantsUsable >= 6, '類題6問（3問×再テスト用・予備）が検算合格');
  });

  await step('作成9：照合が済んでいない問題は承認できない（未検証問題の配信防止）', async () => {
    await next();
    const now = new Date(Date.now() - 60000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    await page.fill('#oa', now); await page.locator('#oa').dispatchEvent('change');
    await next();
    assert.match(await page.textContent('body'), /原画像と照合していません/);
    assert.equal(await page.locator('#all').isDisabled(), true, '「すべて承認」は押せない');
    assert.equal(await page.locator('[data-ap]').nth(2).isDisabled(), true, '問3の承認は押せない');
    assert.equal(await page.locator('[data-ap]').nth(0).isDisabled(), false, '照合済みの問1は承認できる');
  });

  await step('照合を済ませると承認・配信できる', async () => {
    await page.click('[data-step="4"]');
    await page.locator('[data-c="checked"]:not(:checked)').check();
    await page.waitForTimeout(300);
    await page.click('[data-step="8"]');
    await page.click('#all');
    await page.waitForFunction(() => !/照合していません/.test(document.body.textContent), null, { timeout: 10000 });
    await next();
    await page.click('#pub');
    await page.locator('dialog.dlg button[value="1"]').click();
    await page.waitForSelector('text=配信済み', { timeout: 15000 });
  });

  await step('重複防止：手順4に戻っても再解析しない（SPECTRA の下書き・依頼は3件のまま）', async () => {
    const drafts = requests.filter((r) => r.method === 'POST' && r.url.endsWith('/api/v4/quality/drafts')).length;
    const jobs = new Set(requests.filter((r) => r.method === 'POST' && r.url.endsWith('/api/v7/education/jobs')).map((r) => r.headers['idempotency-key']));
    report.requests = { spectraDrafts: drafts, spectraJobs: jobs.size, quantumJobs: requests.filter((r) => r.url.endsWith('/api/testcraft/v1/jobs') && r.method === 'POST').length };
    assert.equal(drafts, 3); assert.equal(jobs.size, 3);
  });

  await step('トークンの露出がない：URL・送信本文・端末の保存領域（localStorage）・配信データに含まれない', async () => {
    for (const r of requests) {
      assert.ok(!r.url.includes(SPECTRA_TOKEN) && !r.url.includes(QUANTUM_TOKEN), r.url);
      assert.ok(!r.body.includes(SPECTRA_TOKEN) && !r.body.includes(QUANTUM_TOKEN), 'body');
    }
    const ls = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    assert.ok(!ls.includes(SPECTRA_TOKEN) && !ls.includes(QUANTUM_TOKEN), 'localStorage にトークンがない');
    const idb = await page.evaluate(async () => {
      const dbs = (await indexedDB.databases?.()) || [];
      let out = '';
      for (const d of dbs) {
        const db = await new Promise((res, rej) => { const q = indexedDB.open(d.name); q.onsuccess = () => res(q.result); q.onerror = rej; });
        for (const name of db.objectStoreNames) {
          out += await new Promise((res) => { const q = db.transaction(name).objectStore(name).getAll(); q.onsuccess = () => res(JSON.stringify(q.result)); q.onerror = () => res(''); });
        }
        db.close();
      }
      return out;
    });
    assert.ok(!idb.includes(SPECTRA_TOKEN) && !idb.includes(QUANTUM_TOKEN), 'IndexedDB にトークンがない');
    // 生徒の情報は送っていない（送ったのは画像・問題文・数式・ID）
    assert.ok(requests.every((r) => !/student|生徒|uid/i.test(r.body.slice(0, 2000))));
  });

  await step('ブラウザのエラーなし', async () => { assert.deepEqual(errors, []); });
} catch { failed = true; }
finally {
  report.finishedAt = new Date().toISOString();
  mkdirSync(join(root, 'tests/integration/out'), { recursive: true });
  writeFileSync(join(root, 'tests/integration/out/engines-report.json'), JSON.stringify(report, null, 2));
  await browser.close(); server.close();
  for (const p of procs) p.kill();
}
const pass = report.steps.filter((s) => s.ok).length;
console.log(`# pass ${pass}\n# fail ${report.steps.length - pass}`);
process.exit(failed ? 1 : 0);
