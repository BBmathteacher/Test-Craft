// PDF 取り込みのブラウザテスト（合成 PDF 2ページ）。pdf.js は CDN の代わりに node_modules/pdfjs-dist から配信する
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { serve } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pdfBuild;
try { pdfBuild = join(dirname(require.resolve('pdfjs-dist/package.json', { paths: [root] })), 'build'); } catch { pdfBuild = null; }
if (!pdfBuild || !existsSync(join(pdfBuild, 'pdf.min.mjs'))) { console.log('# skip: pdfjs-dist がありません（npm install で導入）'); process.exit(0); }

const { server, url } = await serve(root);
const browser = await chromium.launch();
let failed = false;
try {
  // 合成 PDF（2ページ）を Chromium で作る
  const maker = await browser.newPage();
  await maker.setContent(`<style>div{height:900px;font:28px sans-serif;padding:40px;border:2px solid #333;page-break-after:always}</style>
    <div>SYNTHETIC PDF page 1<br>(1) 2x+3=11</div><div>SYNTHETIC PDF page 2<br>(2) x^2-5x+6=0</div>`);
  const pdfPath = join(mkdtempSync(join(tmpdir(), 'tc-pdf-')), 'synthetic.pdf');
  writeFileSync(pdfPath, await maker.pdf({ format: 'A4' }));
  await maker.close();

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/pdfjs-dist@[^/]+\/build\/(.+)$/, (route) => {
    const name = route.request().url().split('/build/')[1];
    route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(join(pdfBuild, name)) });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(url + '/?spectra=mock#/');
  await page.click('text=教員として試す');
  await page.click('text=テストを作る');
  await page.fill('#title', '合成 PDF');
  await page.click('#next');
  await page.setInputFiles('#files', pdfPath);
  await page.waitForFunction(() => document.querySelectorAll('#pg figure').length === 2, null, { timeout: 30000 });
  await page.click('#next');
  await page.click('text=ページ全体を1問にする');
  await page.waitForFunction(() => document.querySelectorAll('.pages figure').length === 1);
  assert.deepEqual(errors, []);
  console.log('ok - PDF 2ページを画像化し、トリミングできる');
} catch (e) {
  failed = true; console.log('not ok - PDF 取り込み\n  ', e.message.split('\n')[0]);
} finally {
  await browser.close(); server.close();
  console.log(`# pass ${failed ? 0 : 1}\n# fail ${failed ? 1 : 0}`);
  if (failed) process.exitCode = 1;
}
