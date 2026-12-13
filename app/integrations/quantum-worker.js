// 代替エンジンを別スレッドで実行（教員の画面操作を止めない）
import { runJob } from '../core/quantum-lite.js';

self.onmessage = (e) => {
  const { job, problem } = e.data;
  let result;
  try { result = runJob(job, problem); } catch (err) {
    result = { status: 'error', jobId: job.jobId, problemId: job.problemId, revisionId: job.revisionId, reason: String(err.message || err), variants: [] };
  }
  self.postMessage({ jobId: job.jobId, result });
};
