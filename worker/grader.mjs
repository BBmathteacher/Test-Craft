#!/usr/bin/env node
// TEST CRAFT 採点ワーカー（サーバー側の自動採点）。
// Spark（無料）プランでは Cloud Functions を使えないため、Firebase の外（サーバー・定期実行の環境）で動かす。
// 認証：アプリケーションのデフォルト認証情報（ADC）。Google Cloud 上では実行環境に接続したサービスアカウントを使い、
//       鍵ファイルを作らない。やむを得ず鍵を使う場合も GOOGLE_APPLICATION_CREDENTIALS で指定し、リポジトリに置かない。
// 使い方：node worker/grader.mjs --once | --interval 300 | --exam <examId>
// 動作：終了時刻を過ぎた（または提出済みの）試験の答案を採点し、results に「未返却」で保存する。返却は教員が行う。
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { AdminBackend } from './admin-backend.mjs';
import { Repo } from '../app/data/repo.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const once = args.includes('--once');
const interval = Math.max(60, Number(opt('--interval') || 300));
const onlyExam = opt('--exam');
const LOOKBACK_MS = 3 * 24 * 3600 * 1000; // 終了後3日以内の試験だけを対象（読み取り回数の抑制）

const projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT || undefined;
initializeApp(process.env.FIRESTORE_EMULATOR_HOST ? { projectId: projectId || 'demo-testcraft' } : { credential: applicationDefault(), projectId });
const backend = new AdminBackend(getFirestore(), { FieldValue, Timestamp });
const repo = new Repo(backend);

function log(event, detail) {
  // 生徒の識別子・答案は出力しない
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...detail }));
}

export async function runOnce() {
  const now = Date.now();
  let exams;
  if (onlyExam) exams = [await repo.getExam(onlyExam)].filter(Boolean);
  else {
    exams = (await backend.list('exams', [['status', 'in', ['published', 'closed']]]))
      .filter((e) => e.closesAt && e.closesAt <= now && e.closesAt >= now - LOOKBACK_MS);
  }
  const summary = [];
  for (const e of exams) {
    try {
      const r = await repo.gradeExam(e.id);
      summary.push({ exam: e.id, ...r });
    } catch (err) {
      log('error', { exam: e.id, code: err.code || 'unknown' });
      await repo.metric({ errors: 1 });
    }
  }
  log('run', { exams: exams.length, results: summary, reads: backend.reads, writes: backend.writes });
  return summary;
}

if (process.argv[1] && process.argv[1].endsWith('grader.mjs')) {
  if (once || onlyExam) await runOnce();
  else {
    for (;;) {
      await runOnce().catch((e) => log('fatal', { message: String(e.message || e).slice(0, 200) }));
      await new Promise((r) => setTimeout(r, interval * 1000));
    }
  }
}
