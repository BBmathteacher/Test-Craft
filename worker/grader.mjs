#!/usr/bin/env node
// TEST CRAFT 採点ワーカー（サーバー側の自動採点）。
// Spark（無料）プランでは Cloud Functions を使えないため、Firebase の外（サーバー・定期実行の環境）で動かす。
// 認証：アプリケーションのデフォルト認証情報（ADC）。Google Cloud 上では実行環境に接続したサービスアカウントを使い、
//       鍵ファイルを作らない。やむを得ず鍵を使う場合も GOOGLE_APPLICATION_CREDENTIALS で指定し、リポジトリに置かない。
// 使い方：node worker/grader.mjs --once | --interval 300 | --exam <examId> | --rescue
//   --rescue … 救済処理（1日1回を想定）：終了から3日を超えた試験のうち、最終確認が済んでいないものを採点する
//              （ワーカーの停止が3日を超えた・受付期限 uploadUntil が遅い本番環境モードの提出など）。対象は WORKER_RESCUE_DAYS 日前まで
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
const rescue = args.includes('--rescue');
const LOOKBACK_MS = 3 * 24 * 3600 * 1000; // 終了後3日以内の試験だけを対象（読み取り回数の抑制）
// 1回の実行の上限（利用量・実行時間・費用の歯止め）。超えた分は次回の実行に回す。
const MAX_EXAMS = Math.max(1, Number(process.env.WORKER_MAX_EXAMS || 20));
const RESCUE_DAYS = Math.min(180, Math.max(4, Number(process.env.WORKER_RESCUE_DAYS || 30)));
const DEADLINE_MS = Math.max(10, Number(process.env.WORKER_DEADLINE_SEC || 480)) * 1000; // Cloud Run のタスク上限（600秒）より短く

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
  const deadline = now + DEADLINE_MS;
  let exams;
  if (onlyExam) exams = [await repo.getExam(onlyExam)].filter(Boolean);
  else if (rescue) exams = await rescueTargets(now);
  else {
    // 終了時刻で絞り込み、過去の試験をすべて読むことを避ける（複合インデックス：status + closesAt）
    exams = (await backend.list('exams', [['status', 'in', ['published', 'closed']], ['closesAt', '>=', Timestamp.fromMillis(now - LOOKBACK_MS)], ['closesAt', '<=', Timestamp.fromMillis(now)]]))
      .filter((e) => e.closesAt && e.closesAt <= now && e.closesAt >= now - LOOKBACK_MS);
    // 前回の確認が古い試験（未確認を最優先）から処理する。上限で次回に回した試験が後回しにされ続けないようにする。
    const checked = await Promise.all(exams.map((e) => backend.get(`exams/${e.id}/locks/worker`).then((d) => d?.checkedAt || 0)));
    exams = exams.map((e, i) => ({ e, c: checked[i] })).sort((a, b) => a.c - b.c || a.e.closesAt - b.e.closesAt).map((x) => x.e);
  }
  const summary = [];
  let errors = 0, deferred = 0;
  for (const [i, e] of exams.entries()) {
    if (i >= MAX_EXAMS || Date.now() > deadline) { deferred = exams.length - i; break; }
    try {
      const r = await repo.gradeExam(e.id);
      summary.push({ exam: e.id, ...r });
      // final：終了から3日を過ぎた後の最終確認が済んだ（救済処理の対象から外す）
      if (!r.skipped) await backend.set(`exams/${e.id}/locks/worker`, rescue ? { checkedAt: Date.now(), final: true } : { checkedAt: Date.now() });
    } catch (err) {
      errors++;
      log('error', { exam: e.id, code: err.code || 'unknown' });
      await repo.metric({ errors: 1 }).catch(() => {});
    }
  }
  log(rescue ? 'rescue' : 'run', { exams: exams.length, deferred, errors, results: summary, reads: backend.reads, writes: backend.writes });
  // 失敗があれば終了コード 1（Cloud Run のジョブが失敗として記録し、設定した回数だけ再実行する）。
  // 再実行しても安全：採点は入力の要約値が同じ答案を書き直さず、返却済みの結果は変更しない。
  if (errors) process.exitCode = 1;
  return summary;
}

// 救済処理の対象：終了から 3日超〜RESCUE_DAYS 日の試験のうち、最終確認（final）がない、
// または最終確認より後まで提出を受け付けていた（uploadUntil）試験。古いものから処理する
async function rescueTargets(now) {
  const list = (await backend.list('exams', [['status', 'in', ['published', 'closed']], ['closesAt', '>=', Timestamp.fromMillis(now - RESCUE_DAYS * 86400000)], ['closesAt', '<', Timestamp.fromMillis(now - LOOKBACK_MS)]]))
    .filter((e) => e.closesAt && e.closesAt < now - LOOKBACK_MS);
  const locks = await Promise.all(list.map((e) => backend.get(`exams/${e.id}/locks/worker`)));
  return list.filter((e, i) => !locks[i]?.final || (e.uploadUntil && (locks[i].checkedAt || 0) < Math.min(e.uploadUntil, now)))
    .sort((a, b) => a.closesAt - b.closesAt);
}

if (process.argv[1] && process.argv[1].endsWith('grader.mjs')) {
  if (once || onlyExam || rescue) await runOnce();
  else {
    for (;;) {
      await runOnce().catch((e) => log('fatal', { message: String(e.message || e).slice(0, 200) }));
      await new Promise((r) => setTimeout(r, interval * 1000));
    }
  }
}
