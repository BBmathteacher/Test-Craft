// BB QUANTUM 連携：問題の解析後、教員が確認している間にバックグラウンドで模範解答・検算・類題を準備する。
//  local … ブラウザ内の代替エンジン（quantum-lite、Web Worker で実行、外部送信なし）
//  http  … QUANTUM 本体の Test Craft API（docs/INTEGRATION-QUANTUM.md の契約。実環境での接続は未検証）
// 原題の模範解答・検算（優先度0）を先に処理し、類題（優先度1）は後から処理する。
import { JobQueue, newJob, acceptJobResult } from '../core/revision.js';
import { runJob } from '../core/quantum-lite.js';

const QRETRY = [500, 1500, 4000];
export class QuantumRunner {
  constructor(cfg, { onResult, onState }) {
    this.mode = cfg.quantum.mode === 'http' && cfg.quantum.endpoint ? 'http' : 'local';
    this.endpoint = cfg.quantum.endpoint;
    this.label = this.mode === 'http' ? 'QUANTUM 本体（実接続・未検証）' : 'QUANTUM 未接続：代替エンジン（ブラウザ内）';
    this.queue = new JobQueue();
    this.wait = (ms) => new Promise((r) => setTimeout(r, ms));
    this.onResult = onResult; this.onState = onState || (() => {});
    this.running = false;
    this.worker = null;
    try {
      this.worker = new Worker(new URL('./quantum-worker.js', import.meta.url), { type: 'module' });
    } catch { this.worker = null; }
    this.pending = new Map();
    if (this.worker) this.worker.onmessage = (e) => { const p = this.pending.get(e.data.jobId); if (p) { this.pending.delete(e.data.jobId); p(e.data.result); } };
  }
  // 問題ごとに2件のジョブを登録（重複は統合）
  request(problem) {
    if (!String(problem.math || '').trim() && !String(problem.text || '').trim()) return;
    this.queue.enqueue(newJob(problem, 'model-answer', 0));
    this.queue.enqueue(newJob(problem, 'variants', 1));
    this.pump();
  }
  status() {
    const jobs = this.queue.jobs;
    return { queued: jobs.filter((j) => j.status === 'queued').length, running: jobs.filter((j) => j.status === 'running').length, done: jobs.filter((j) => j.status === 'done').length };
  }
  async exec(job, problem) {
    if (this.mode === 'http') {
      // 再試行：通信の失敗・429・5xx を最大3回。冪等キー＝jobId のため、QUANTUM 側で同じ計算を重ねない
      const req = {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': job.jobId, Authorization: 'Bearer ' + (globalThis.sessionStorage?.getItem('tc-quantum-token') || '') },
        // 送るのは問題文・数式・ID のみ（生徒情報なし）
        body: JSON.stringify({ schema: 'testcraft-quantum-v1', jobId: job.jobId, problemId: job.problemId, revisionId: job.revisionId, kind: job.kind, text: problem.text, math: problem.math }),
      };
      for (let attempt = 0; ; attempt++) {
        let r = null;
        try { r = await fetch(this.endpoint.replace(/\/$/, '') + '/api/testcraft/v1/jobs', req); } catch { r = null; }
        if (r && r.ok) return r.json();
        const retryable = !r || r.status === 429 || r.status >= 500;
        if (!retryable || attempt >= QRETRY.length) throw new Error('QUANTUM ' + (r ? r.status : '接続できません'));
        this.retries = (this.retries || 0) + 1;
        await this.wait(QRETRY[attempt]);
      }
    }
    if (this.worker) {
      return new Promise((resolve) => { this.pending.set(job.jobId, resolve); this.worker.postMessage({ job, problem: { text: problem.text, math: problem.math } }); });
    }
    await new Promise((r) => setTimeout(r, 0));
    return runJob(job, problem);
  }
  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.queue.next(); job; job = this.queue.next()) {
        job.status = 'running';
        this.onState(this.status());
        const problem = this.lookup(job.problemId);
        if (!problem) { job.status = 'cancelled'; continue; }
        let result;
        try {
          result = await this.exec(job, problem);
          job.status = 'done';
        } catch (e) {
          job.status = 'failed'; job.error = String(e.message || e);
          result = { status: 'error', jobId: job.jobId, problemId: job.problemId, revisionId: job.revisionId, reason: job.error, variants: [] };
        }
        // 実行中に問題文が修正された場合、遅れて届いた結果（失敗の通知も含む）は捨てる
        const current = this.lookup(job.problemId);
        const verdict = current ? acceptJobResult(current, job, result) : { accepted: false, reason: 'problem-removed' };
        if (verdict.accepted) this.onResult(job, result);
        else { job.discarded = verdict.reason; this.discarded = (this.discarded || 0) + 1; }
        this.onState(this.status());
      }
    } finally { this.running = false; }
  }
  lookup() { return null; } // 呼び出し側で上書き（現在の問題を返す）
}
