// 問題修正時の旧生成結果の無効化検証（rc.2）
// 実行中のジョブの結果が、問題文の修正後に遅れて届く状況をシミュレーションする。
import test from 'node:test';
import assert from 'node:assert/strict';
import { newProblem, editProblem, newJob, acceptJobResult, JobQueue, approveProblem, isApproved } from '../../app/core/revision.js';
import { buildTemplate } from '../../app/core/answer-format.js';
import { QuantumRunner } from '../../app/integrations/quantum.js';
import { provenance, provenanceWarnings, engineInfo } from '../../app/integrations/engines.js';

const cfg = (mode = 'local') => ({ quantum: { mode, endpoint: mode === 'http' ? 'https://quantum.invalid' : '' } });
const tick = () => new Promise((r) => setTimeout(r, 0));

function withArtifacts(p, answer = '5') {
  return { ...p, artifacts: { revisionId: p.revisionId, modelAnswer: answer, template: buildTemplate(answer), verification: { status: 'pass' }, engine: 'quantum-lite' } };
}

test('無効化：同じ内容への編集（空白・改行のみ）ではリビジョンも承認も変わらない', () => {
  const p = approveProblem(withArtifacts(newProblem({ text: '次の計算をせよ。', math: '2+3' })), 't1');
  const { problem, changed } = editProblem(p, { text: '次の計算をせよ。\r\n', math: ' 2+3 ' });
  assert.equal(changed, false);
  assert.equal(isApproved(problem), true);
});

test('無効化：数式の修正で模範解答・解答欄・検算・承認がすべて外れ、履歴が残る', () => {
  const p = approveProblem(withArtifacts(newProblem({ text: '次の計算をせよ。', math: '2+3' })), 't1');
  const { problem: p2, changed } = editProblem(p, { math: '2+4' }, 1000);
  assert.equal(changed, true);
  assert.equal(p2.approval, null);
  assert.equal(isApproved(p2), false);
  assert.equal(p2.artifacts.modelAnswer, undefined);
  assert.equal(p2.artifacts.template, undefined);
  assert.equal(p2.artifacts.status, 'pending');
  assert.deepEqual(p2.artifacts.invalidated, { revisionId: p.revisionId, at: 1000 });
  assert.equal(p2.history.at(-1).revisionId, p.revisionId);
  // 元に戻しても、以前の承認は復活しない（再確認が必要）
  const { problem: p3 } = editProblem(p2, { math: '2+3' });
  assert.equal(p3.revisionId, p.revisionId);
  assert.equal(isApproved(p3), false);
});

test('無効化：承認後に模範解答だけを差し替えると承認が外れる', () => {
  const p = approveProblem(withArtifacts(newProblem({ math: '2+3' })), 't1');
  const tampered = { ...p, artifacts: { ...p.artifacts, modelAnswer: '6' } };
  assert.equal(isApproved(tampered), false);
});

test('無効化：旧リビジョン・別ジョブ・別問題の結果は受理しない', () => {
  const p = newProblem({ id: 'p1', math: '2+3' });
  const job = newJob(p, 'model-answer', 0);
  const { problem: p2 } = editProblem(p, { math: '2+4' });
  assert.equal(acceptJobResult(p2, job, {}).reason, 'stale-revision');
  const job2 = newJob(p2, 'model-answer', 0);
  assert.equal(acceptJobResult(p2, job2, { jobId: job.jobId }).reason, 'job-mismatch');
  assert.equal(acceptJobResult(p2, job2, { revisionId: p.revisionId }).reason, 'stale-revision');
  assert.equal(acceptJobResult({ ...p2, id: 'p9' }, job2, {}).reason, 'problem-mismatch');
  assert.equal(acceptJobResult(p2, job2, { jobId: job2.jobId, revisionId: p2.revisionId }).accepted, true);
});

test('無効化：待機中の旧リビジョンのジョブは取り消され、新リビジョンだけが実行される', () => {
  const q = new JobQueue();
  const p = newProblem({ id: 'p1', math: '2+3' });
  const a = q.enqueue(newJob(p, 'model-answer', 0));
  const b = q.enqueue(newJob(p, 'variants', 1));
  const { problem: p2 } = editProblem(p, { math: '2+4' });
  const c = q.enqueue(newJob(p2, 'model-answer', 0));
  assert.equal(a.status, 'cancelled');
  assert.equal(b.status, 'cancelled');
  assert.equal(q.next(), c);
});

test('無効化：実行中に問題文が修正されると、遅れて届いた結果を捨てる（代替エンジン）', async () => {
  let current = newProblem({ id: 'p1', math: '2+3' });
  const results = [];
  const runner = new QuantumRunner(cfg(), { onResult: (job, r) => results.push({ job, r }) });
  runner.lookup = () => current;
  // 1件目の実行中（await の間）に教員が数式を修正する
  const exec = runner.exec.bind(runner);
  let edited = false;
  runner.exec = async (job, problem) => {
    const r = await exec(job, problem);
    if (!edited) { edited = true; current = editProblem(current, { math: '2+4' }).problem; runner.request(current); }
    return r;
  };
  runner.request(current);
  for (let i = 0; i < 50 && runner.queue.pending().length; i++) await tick();
  await tick();
  // 旧リビジョン（2+3）の結果は1件も反映されず、新リビジョン（2+4）の結果だけが届く
  assert.ok(results.length >= 1);
  for (const { r, job } of results) {
    assert.equal(job.revisionId, current.revisionId);
    if (job.kind === 'model-answer') assert.equal(r.modelAnswer, '6');
  }
  assert.ok(runner.queue.jobs.some((j) => j.discarded === 'stale-revision'));
  assert.ok(runner.queue.jobs.some((j) => j.status === 'cancelled'), '待機中だった旧リビジョンの類題ジョブは取消');
});

test('無効化：実接続の失敗通知も、旧リビジョンなら画面に出さない', async () => {
  let current = newProblem({ id: 'p1', math: '2+3' });
  const results = [];
  globalThis.sessionStorage = { getItem: () => 'x'.repeat(40) };
  const origFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) { current = editProblem(current, { math: '2+4' }).problem; throw new Error('timeout'); }
    return { ok: true, json: async () => ({}) };
  };
  try {
    const runner = new QuantumRunner(cfg('http'), { onResult: (job, r) => results.push({ job, r }) });
    assert.equal(runner.mode, 'http');
    runner.wait = async () => {};
    runner.lookup = () => current;
    runner.request(current);
    for (let i = 0; i < 50 && runner.queue.pending().length; i++) await tick();
    assert.ok(results.every(({ r }) => r.status !== 'error'), '旧リビジョンの失敗は通知しない');
    assert.equal(runner.queue.jobs[0].discarded, 'stale-revision');
  } finally {
    globalThis.fetch = origFetch;
    delete globalThis.sessionStorage;
  }
});

test('エンジン区別：実エンジン・代替・モック・手入力を区別し、承認前に注意を出す', () => {
  assert.equal(engineInfo('bb-quantum').kind, 'real');
  assert.equal(engineInfo('quantum-lite').kind, 'substitute');
  assert.equal(engineInfo('spectra-mock').kind, 'mock');
  assert.equal(engineInfo('spectra-http').kind, 'real');
  assert.equal(engineInfo('teacher').kind, 'manual');
  const p = { analysis: { engine: 'spectra-mock' }, artifacts: { engine: 'quantum-lite' } };
  const pv = provenance(p);
  assert.equal(pv.analysis, 'spectra-mock');
  assert.equal(pv.answer, 'quantum-lite');
  assert.ok(provenanceWarnings([p]).length >= 1);
  assert.equal(provenanceWarnings([{ analysis: { engine: 'spectra-http' }, artifacts: { engine: 'bb-quantum' } }]).length, 0);
});

test('App Check：サイトキー未設定なら無効、不正な設定は拒否', async () => {
  const { appCheckOptions } = await import('../../app/data/backend-firestore.js');
  assert.equal(appCheckOptions(null), null);
  assert.equal(appCheckOptions({ provider: 'recaptcha-enterprise', siteKey: null }), null);
  assert.deepEqual(appCheckOptions({ provider: 'recaptcha-v3', siteKey: 'A'.repeat(40) }), { provider: 'recaptcha-v3', siteKey: 'A'.repeat(40) });
  assert.throws(() => appCheckOptions({ provider: 'debug', siteKey: 'A'.repeat(40) }));
  assert.throws(() => appCheckOptions({ provider: 'recaptcha-v3', siteKey: '<script>' }));
});

test('QUANTUM 実接続：503・通信失敗を再試行し、同じ jobId（冪等キー）で送る。422 は再試行しない', async () => {
  let current = newProblem({ id: 'p1', math: '2+3' });
  const results = [];
  globalThis.sessionStorage = { getItem: () => 'q'.repeat(40) };
  const origFetch = globalThis.fetch;
  const seen = [];
  let n = 0;
  globalThis.fetch = async (url, opts) => {
    seen.push(opts.headers['Idempotency-Key']); n += 1;
    if (n === 1) throw new TypeError('network');
    if (n === 2) return { ok: false, status: 503 };
    const b = JSON.parse(opts.body);
    if (b.kind === 'variants') return { ok: false, status: 422, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ jobId: b.jobId, revisionId: b.revisionId, problemId: b.problemId, status: 'done', modelAnswer: '5', engine: 'bb-quantum' }) };
  };
  try {
    const runner = new QuantumRunner(cfg('http'), { onResult: (job, r) => results.push({ job, r }) });
    runner.wait = async () => {};
    runner.lookup = () => current;
    runner.request(current);
    for (let i = 0; i < 50 && runner.queue.pending().length; i++) await tick();
    const ma = results.find((x) => x.job.kind === 'model-answer');
    assert.equal(ma.r.modelAnswer, '5');
    assert.equal(runner.retries, 2);
    assert.equal(seen[0], seen[2], '再送は同じ冪等キー');
    const va = results.find((x) => x.job.kind === 'variants');
    assert.equal(va.r.status, 'error', '422 はそのまま失敗（再試行しない）');
    assert.equal(n, 4);
  } finally { globalThis.fetch = origFetch; delete globalThis.sessionStorage; }
});
