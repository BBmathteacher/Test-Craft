// 問題ID・リビジョンID・生成ジョブIDによる整合性管理。
// 問題文が変わると旧リビジョンの模範解答・類題・採点基準は無効になり、再生成が必要になる。
import { digest, randomId } from './hash.js';

export function normalizeProblemContent(p) {
  return {
    text: String(p.text ?? '').replace(/\r\n/g, '\n').trim(),
    math: String(p.math ?? '').trim(),
    figure: p.figure?.imageHash ?? null, // 原画像を使う場合は画像ハッシュで識別
  };
}

export function revisionIdOf(problem) {
  return 'r' + digest(normalizeProblemContent(problem)).slice(0, 16);
}

export function newProblem(fields = {}) {
  const p = { id: fields.id || randomId('p'), text: '', math: '', figure: null, crop: null, analysis: null, ...fields };
  p.revisionId = revisionIdOf(p);
  p.artifacts = p.artifacts || {}; // {revisionId, modelAnswer, variants, template, verification, status}
  p.history = p.history || [];
  return p;
}

// 問題文の編集。リビジョンが変わったら派生データを無効化して返す
export function editProblem(problem, changes, at = Date.now()) {
  const next = { ...problem, ...changes };
  const rev = revisionIdOf(next);
  if (rev === problem.revisionId) return { problem: next, changed: false };
  next.history = [...(problem.history || []), { revisionId: problem.revisionId, at, reason: 'edit' }].slice(-20);
  next.revisionId = rev;
  const old = problem.artifacts || {};
  next.artifacts = { revisionId: rev, status: 'pending', invalidated: old.revisionId ? { revisionId: old.revisionId, at } : null };
  next.approval = null; // 承認も無効
  return { problem: next, changed: true };
}

// ジョブ（QUANTUM 依頼）の作成
export function newJob(problem, kind, priority) {
  return {
    jobId: randomId('j'),
    problemId: problem.id,
    revisionId: problem.revisionId,
    kind, // 'model-answer' | 'variants'
    priority, // 0 が最優先（原題の模範解答・検算）
    status: 'queued',
    createdAt: Date.now(),
  };
}

// ジョブ結果の受理判定：問題ID・リビジョンIDが現在と一致しない結果は破棄
export function acceptJobResult(problem, job, result) {
  if (job.problemId !== problem.id) return { accepted: false, reason: 'problem-mismatch' };
  if (job.revisionId !== problem.revisionId) return { accepted: false, reason: 'stale-revision' };
  if (result?.jobId && result.jobId !== job.jobId) return { accepted: false, reason: 'job-mismatch' };
  if (result?.revisionId && result.revisionId !== problem.revisionId) return { accepted: false, reason: 'stale-revision' };
  return { accepted: true };
}

// ジョブ待ち行列（優先度順、同じ問題・リビジョン・種類の重複を統合）
export class JobQueue {
  constructor() { this.jobs = []; }
  enqueue(job) {
    const dup = this.jobs.find((j) => j.problemId === job.problemId && j.revisionId === job.revisionId && j.kind === job.kind && j.status !== 'failed');
    if (dup) return dup;
    // 同じ問題の古いリビジョンの待機ジョブは取り消す
    for (const j of this.jobs) if (j.problemId === job.problemId && j.revisionId !== job.revisionId && j.status === 'queued') j.status = 'cancelled';
    this.jobs.push(job);
    return job;
  }
  next() {
    return this.jobs.filter((j) => j.status === 'queued').sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)[0] || null;
  }
  pending() { return this.jobs.filter((j) => j.status === 'queued' || j.status === 'running'); }
}

// 承認可能か：検算未合格の模範解答は、明示的な確認がない限り採用しない
export function approvalBlockers(problem) {
  const a = problem.artifacts || {};
  const out = [];
  if (!a || a.revisionId !== problem.revisionId) out.push('模範解答が現在の問題文に対応していません（再生成待ち）');
  if (!a.modelAnswer) out.push('模範解答がありません');
  if (!a.template) out.push('解答欄がありません');
  if (a.verification?.status !== 'pass' && !a.teacherConfirmedUnverified) out.push('模範解答の検算が合格していません（教員の確認が必要）');
  // 読み取り結果が「要確認」（OCR の読み取りのみ・判読不能あり・MOCK など）の問題は、原画像との照合が済むまで承認しない
  if (problem.analysis?.status === 'review' && !problem.analysis.teacherChecked) out.push('解析結果を原画像と照合していません（手順5）');
  return out;
}

// 承認の対象：模範解答・解答欄・検算（類題の採否は再テスト側で別に扱う）
function approvalDigest(problem) {
  const a = problem.artifacts || {};
  return digest({ r: problem.revisionId, m: a.modelAnswer ?? null, t: a.template ?? null, v: a.verification?.status ?? null, c: !!a.teacherConfirmedUnverified });
}

export function approveProblem(problem, teacherId, at = Date.now()) {
  const blockers = approvalBlockers(problem);
  if (blockers.length) throw new Error(blockers.join(' / '));
  return { ...problem, approval: { by: teacherId, at, revisionId: problem.revisionId, artifactsDigest: approvalDigest(problem) } };
}

export function isApproved(problem) {
  return !!problem.approval && problem.approval.revisionId === problem.revisionId
    && problem.approval.artifactsDigest === approvalDigest(problem);
}
