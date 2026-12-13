// SPECTRA アダプター：出力の変換（構造化・OCR の読み取りのみ・MOCK）、再試行、重複依頼の防止、トークンの扱い
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromSections, HttpSpectra } from '../../app/integrations/spectra.js';
import { approvalBlockers } from '../../app/core/revision.js';

// 実際に SPECTRA（FREE・Tesseract）が合成画像に返した形（tests/integration で取得）
const FREE_EXPORT = [{ problems: [{ problem_id: 'x', original_transcription: ['(3) 次の方程式を解け。', 'x 2-5x+6=0'], problem_text: [], formulas: [], unreadable: [], image_quality: 'REVIEW' }] }];

test('変換：OCR の読み取りだけの出力は、問題文・数式の候補を作り「要確認」にする', () => {
  const r = fromSections(FREE_EXPORT, { sessionMode: 'FREE' });
  assert.equal(r.status, 'review');
  assert.equal(r.engine, 'spectra-http');
  assert.equal(r.text, '次の方程式を解け。');
  assert.equal(r.math, 'x 2-5x+6=0');
  assert.match(r.note, /原画像と照合/);
});

test('変換：構造化された出力はそのまま使い、MOCK 接続はモックとして区別する', () => {
  const sec = [{ problems: [{ problem_text: ['次の計算をせよ。'], formulas: [{ latex: '3^2-4' }], unreadable: [], image_quality: 'PASS' }] }];
  const r = fromSections(sec, { sessionMode: 'FREE' });
  assert.equal(r.status, 'done'); assert.equal(r.math, '3^2-4');
  const m = fromSections(sec, { sessionMode: 'MOCK' });
  assert.equal(m.engine, 'spectra-mock'); assert.equal(m.status, 'review');
  assert.equal(fromSections([], {}).status, 'error');
});

test('承認：要確認の解析結果は、原画像との照合が済むまで承認できない', () => {
  const p = { revisionId: 'r1', analysis: { status: 'review' }, artifacts: { revisionId: 'r1', modelAnswer: '5', template: {}, verification: { status: 'pass' } } };
  assert.ok(approvalBlockers(p).some((b) => /照合/.test(b)));
  assert.ok(!approvalBlockers({ ...p, analysis: { status: 'review', teacherChecked: true } }).some((b) => /照合/.test(b)));
});

function fakeServer({ failFirst = {} } = {}) {
  const calls = [], keys = new Map();
  let fails = { ...failFirst };
  const res = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchImpl = async (url, opts) => {
    const path = url.replace('https://spectra.invalid', '');
    calls.push({ path, method: opts.method || 'GET', auth: opts.headers.Authorization, key: opts.headers['Idempotency-Key'] });
    const f = Object.keys(fails).find((k) => path.endsWith(k));
    if (f && fails[f]-- > 0) { if (fails[f] % 2) throw new TypeError('network'); return res(503, {}); }
    if (path.endsWith('/session')) return res(200, { mode: 'FREE' });
    if (path.endsWith('/drafts')) return res(201, { id: 'd'.repeat(32), revision: 0 });
    if (path.endsWith('/masked')) return res(200, null);
    if (path.endsWith('/jobs')) { const k = opts.headers['Idempotency-Key']; if (!keys.has(k)) keys.set(k, 'j' + keys.size); return res(202, { id: keys.get(k) }); }
    if (path.endsWith('/run')) return res(200, { state: 'completed' });
    if (path.endsWith('/export')) return res(200, { sections: FREE_EXPORT });
    return res(404, {});
  };
  return { calls, keys, fetchImpl };
}

test('再試行：通信の失敗・503 を再試行し、依頼は冪等キーで1件だけ作られる', async () => {
  globalThis.sessionStorage = { getItem: () => 'tok-'.padEnd(40, 'x') };
  try {
    const srv = fakeServer({ failFirst: { '/jobs': 2, '/export': 1 } });
    const sp = new HttpSpectra('https://spectra.invalid/', { fetchImpl: srv.fetchImpl, wait: async () => {} });
    const r = await sp.analyze({ sha: 'a'.repeat(64), blob: { type: 'image/png' } });
    assert.equal(r.text, '次の方程式を解け。');
    assert.equal(sp.retries, 3);
    const jobPosts = srv.calls.filter((c) => c.path.endsWith('/jobs'));
    assert.equal(jobPosts.length, 3, '同じ依頼を3回送った');
    assert.equal(new Set(jobPosts.map((c) => c.key)).size, 1, 'すべて同じ冪等キー');
    assert.equal(srv.keys.size, 1, '依頼は1件だけ');
    assert.ok(srv.calls.every((c) => c.auth === 'Bearer ' + 'tok-'.padEnd(40, 'x')), 'トークンは Authorization ヘッダーでのみ送る');
    assert.ok(srv.calls.every((c) => !c.path.includes('tok-')), 'URL にトークンを含めない');
  } finally { delete globalThis.sessionStorage; }
});

test('再試行：上限を超えたら失敗として返し、無限に再送しない', async () => {
  globalThis.sessionStorage = { getItem: () => 't'.repeat(40) };
  try {
    const srv = fakeServer({ failFirst: { '/drafts': 99 } });
    const sp = new HttpSpectra('https://spectra.invalid', { fetchImpl: srv.fetchImpl, wait: async () => {} });
    await assert.rejects(sp.analyze({ sha: 'b'.repeat(64), blob: { type: 'image/png' } }));
    assert.equal(srv.calls.filter((c) => c.path.endsWith('/drafts')).length, 4);
  } finally { delete globalThis.sessionStorage; }
});

test('トークン未入力なら送信せず手入力に戻す', async () => {
  const srv = fakeServer();
  const sp = new HttpSpectra('https://spectra.invalid', { fetchImpl: srv.fetchImpl, wait: async () => {} });
  const r = await sp.analyze({ sha: 'c'.repeat(64) });
  assert.equal(r.status, 'manual'); assert.equal(srv.calls.length, 0);
});

test('先頭のマイナスが「ー」と読まれた式の行を、問題文と取り違えない', () => {
  const r = fromSections([{ problems: [{ problem_id: 'p', original_transcription: ['(1) 次の計算をしなさい。', 'ー(-8) + 2', '一2+3'], image_quality: 'REVIEW' }] }]);
  assert.equal(r.text, '次の計算をしなさい。');
  assert.equal(r.math, 'ー(-8) + 2 一2+3');
  assert.deepEqual(r.mathLines, ['ー(-8) + 2', '一2+3']);
  assert.equal(r.status, 'review');
});
