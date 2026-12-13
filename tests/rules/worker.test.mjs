// 採点ワーカー（Admin SDK）をエミュレータで検証する（合成データのみ）
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { buildTemplate, publicTemplate } from '../../app/core/answer-format.js';

let env;
const PROJECT = 'demo-testcraft-worker';
// WORKER_IMAGE を指定すると、同じテストを Cloud Run 用のコンテナイメージで実行する（docker build -f worker/Dockerfile で作成）
const IMAGE = process.env.WORKER_IMAGE || null;
function worker(args, extra = {}) {
  const envs = { GCLOUD_PROJECT: PROJECT, ...extra };
  if (!IMAGE) return ['node', ['worker/grader.mjs', ...args], { env: { ...process.env, ...envs }, encoding: 'utf8' }];
  const e = { ...envs, FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180' };
  return ['docker', ['run', '--rm', '--network', 'host', ...Object.entries(e).flatMap(([k, v]) => ['-e', `${k}=${v}`]), IMAGE, ...args], { env: process.env, encoding: 'utf8' }];
}
before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host, port: Number(port), rules: 'service cloud.firestore { match /{d=**} { allow read, write: if false; } }' } });
});
after(async () => { await env?.cleanup(); });

test('終了した試験だけを採点し、未返却で保存。二重実行しても結果は変わらない', async () => {
  await env.clearFirestore();
  const key = buildTemplate('3/4', { points: 10 });
  const ts = (ms) => fs.Timestamp.fromMillis(ms);
  const now = Date.now();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const exam = { ownerUid: 't1', classId: 'c1', title: '合成', kind: 'main', mode: 'normal', status: 'closed', minutes: 10,
      opensAt: ts(now - 7200000), closesAt: ts(now - 60000), questions: [{ id: 'q1', no: 1, points: 10, template: publicTemplate(key) }], contentDigest: 'd' };
    await fs.setDoc(fs.doc(db, 'exams/done'), exam);
    await fs.setDoc(fs.doc(db, 'exams/done/keys/main'), { keys: { q1: key } });
    await fs.setDoc(fs.doc(db, 'exams/done/attempts/s1'), { uid: 's1', status: 'submitted', minutes: 10, startedAt: ts(now - 7000000), answers: { q1: { ア: '3', イ: '4' } } });
    // 提出せずに時間切れ → 保存済みの解答で確定して採点
    await fs.setDoc(fs.doc(db, 'exams/done/attempts/s2'), { uid: 's2', status: 'in_progress', minutes: 10, startedAt: ts(now - 7000000), answers: { q1: { ア: '3', イ: '5' } } });
    await fs.setDoc(fs.doc(db, 'exams/open'), { ...exam, status: 'published', closesAt: ts(now + 600000) });
    await fs.setDoc(fs.doc(db, 'exams/open/attempts/s1'), { uid: 's1', status: 'submitted', minutes: 10, startedAt: ts(now - 1000), answers: {} });
  });
  const run = () => execFileSync(...worker(['--once']));
  const out1 = run();
  assert.match(out1, /"graded":2/);
  assert.doesNotMatch(out1, /s1|s2/, 'ログに生徒IDを出さない');
  const out2 = run();
  assert.match(out2, /"graded":0/);
  let results;
  await env.withSecurityRulesDisabled(async (ctx) => {
    results = (await fs.getDocs(fs.collection(ctx.firestore(), 'exams/done/results'))).docs.map((d) => ({ id: d.id, ...d.data() }));
    assert.equal((await fs.getDocs(fs.collection(ctx.firestore(), 'exams/open/results'))).size, 0, '終了前の試験は対象外');
  });
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.equal(by.s1.total, 10);
  assert.equal(by.s2.total, 0);
  assert.equal(by.s2.autoFinalized, true);
  assert.equal(by.s1.released, false, '返却は教員が行う');
});

const runAsync = (extra = {}) => promisify(execFile)(...worker(['--once'], extra)).then((r) => r.stdout);
async function seedClosed(ids) {
  await env.clearFirestore();
  const key = buildTemplate('5', { points: 10 });
  const ts = (ms) => fs.Timestamp.fromMillis(ms);
  const now = Date.now();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [n, id] of ids.entries()) {
      await fs.setDoc(fs.doc(db, `exams/${id}`), { ownerUid: 't1', classId: 'c1', title: '合成', kind: 'main', mode: 'normal', status: 'closed', minutes: 10,
        opensAt: ts(now - 7200000), closesAt: ts(now - 60000 * (n + 1)), questions: [{ id: 'q1', no: 1, points: 10, template: publicTemplate(key) }], contentDigest: 'd' });
      await fs.setDoc(fs.doc(db, `exams/${id}/keys/main`), { keys: { q1: key } });
      for (let k = 1; k <= 3; k++) await fs.setDoc(fs.doc(db, `exams/${id}/attempts/s${k}`), { uid: 's' + k, status: 'submitted', minutes: 10, startedAt: ts(now - 7000000), answers: { q1: { ア: k === 3 ? '4' : '5' } } });
    }
  });
}
const lastRun = (out) => JSON.parse(out.trim().split('\n').filter((l) => l.includes('"event":"run"')).pop());

test('同時に2つのワーカーが動いても、同じ答案を二重に採点しない', async () => {
  await seedClosed(['x']);
  const [a, b] = await Promise.all([runAsync(), runAsync()]);
  const ra = lastRun(a).results[0], rb = lastRun(b).results[0];
  const graded = (ra.graded || 0) + (rb.graded || 0);
  assert.equal(graded, 3, JSON.stringify([ra, rb]));
  assert.ok([ra, rb].some((r) => r.skipped === 'locked' || r.graded === 0));
});

test('途中で止まっても安全に再実行できる（残った鍵の期限切れ・一部だけ書き込まれた結果）', async () => {
  await seedClosed(['y']);
  await env.withSecurityRulesDisabled(async (ctx) => {
    // 前回の実行が鍵を残したまま停止した（期限切れ）
    await fs.setDoc(fs.doc(ctx.firestore(), 'exams/y/locks/grading'), { holder: 'grader-worker', run: 'run-dead', expiresAt: Date.now() - 1000 });
  });
  assert.equal(lastRun(await runAsync()).results[0].graded, 3);
  // 一部の結果が失われた状態からの再実行 → 欠けた分だけ採点
  await env.withSecurityRulesDisabled(async (ctx) => { await fs.deleteDoc(fs.doc(ctx.firestore(), 'exams/y/results/s2')); });
  assert.equal(lastRun(await runAsync()).results[0].graded, 1);
  // 他の実行が採点中（鍵が有効）なら待たずに終了し、失敗にしない
  await env.withSecurityRulesDisabled(async (ctx) => {
    await fs.setDoc(fs.doc(ctx.firestore(), 'exams/y/locks/grading'), { holder: 'teacher-x', run: 'run-live', expiresAt: Date.now() + 60000 });
  });
  const r = lastRun(await runAsync());
  assert.equal(r.results[0].skipped, 'locked');
  assert.equal(r.errors, 0);
});

test('返却済みの結果は再実行しても変更しない', async () => {
  await seedClosed(['z']);
  await runAsync();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await fs.updateDoc(fs.doc(ctx.firestore(), 'exams/z/results/s3'), { released: true, total: 7 });
    await fs.deleteDoc(fs.doc(ctx.firestore(), 'exams/z/locks/grading')).catch(() => {});
  });
  await runAsync();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = (await fs.getDoc(fs.doc(ctx.firestore(), 'exams/z/results/s3'))).data();
    assert.equal(d.total, 7);
  });
});

test('1回の実行の上限を超えた試験は次回に回す（古い順に処理）', async () => {
  await seedClosed(['a1', 'a2', 'a3']);
  const r1 = lastRun(await runAsync({ WORKER_MAX_EXAMS: '2' }));
  assert.equal(r1.results.length, 2);
  assert.equal(r1.deferred, 1);
  assert.deepEqual(r1.results.map((x) => x.exam), ['a3', 'a2'], '終了の早い順');
  const r2 = lastRun(await runAsync({ WORKER_MAX_EXAMS: '2' }));
  assert.equal(r2.results.find((x) => x.exam === 'a1').graded, 3);
});

test('終了から3日を過ぎた試験は読み取らない（読み取り回数の抑制）', async () => {
  await seedClosed(['new1']);
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (let i = 0; i < 5; i++) await fs.setDoc(fs.doc(db, `exams/old${i}`), { status: 'closed', closesAt: fs.Timestamp.fromMillis(Date.now() - 10 * 86400000), questions: [] });
  });
  const r = lastRun(await runAsync());
  assert.equal(r.exams, 1);
  assert.ok(r.reads < 12, 'reads=' + r.reads);
});

test('救済処理（--rescue）：3日を超えて未採点の試験を採点し、最終確認済みにする。範囲外・確認済みは対象外', async () => {
  await env.clearFirestore();
  const key = buildTemplate('5', { points: 10 });
  const ts = (ms) => fs.Timestamp.fromMillis(ms);
  const now = Date.now(), day = 86400000;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const exam = (closesAt, extra = {}) => ({ ownerUid: 't1', classId: 'c1', title: '合成', kind: 'main', mode: 'normal', status: 'closed', minutes: 10,
      opensAt: ts(closesAt - 7200000), closesAt: ts(closesAt), questions: [{ id: 'q1', no: 1, points: 10, template: publicTemplate(key) }], contentDigest: 'd', ...extra });
    // r5：5日前に終了・未採点（ワーカーが止まっていた想定）
    await fs.setDoc(fs.doc(db, 'exams/r5'), exam(now - 5 * day));
    // r6：6日前に終了、本番環境モードで受付期限が遅く、前回の確認後に提出された
    await fs.setDoc(fs.doc(db, 'exams/r6'), exam(now - 6 * day, { mode: 'secure', uploadUntil: ts(now - 4 * day) }));
    await fs.setDoc(fs.doc(db, 'exams/r6/locks/worker'), { checkedAt: now - 5 * day, final: true });
    // done：最終確認済み → 対象外
    await fs.setDoc(fs.doc(db, 'exams/done'), exam(now - 5 * day));
    await fs.setDoc(fs.doc(db, 'exams/done/locks/worker'), { checkedAt: now - day, final: true });
    // old：救済の範囲（既定 30 日）より前 → 対象外
    await fs.setDoc(fs.doc(db, 'exams/old'), exam(now - 40 * day));
    for (const id of ['r5', 'r6', 'done', 'old']) {
      await fs.setDoc(fs.doc(db, `exams/${id}/keys/main`), { keys: { q1: key } });
      await fs.setDoc(fs.doc(db, `exams/${id}/attempts/s1`), { uid: 's1', status: 'submitted', minutes: 10, startedAt: ts(now - 40 * day), answers: { q1: { ア: '5' } } });
    }
  });
  const rescueRun = () => promisify(execFile)(...worker(['--rescue'])).then((r) => JSON.parse(r.stdout.trim().split('\n').filter((l) => l.includes('"event":"rescue"')).pop()));
  // 通常の実行（3日以内）では拾われない
  assert.equal(lastRun(await runAsync()).exams, 0);
  const r1 = await rescueRun();
  assert.deepEqual(r1.results.map((x) => x.exam), ['r6', 'r5'], '古い順');
  assert.ok(r1.results.every((x) => x.graded === 1));
  assert.equal(r1.errors, 0);
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    assert.equal((await fs.getDoc(fs.doc(db, 'exams/r5/locks/worker'))).data().final, true);
    assert.equal((await fs.getDocs(fs.collection(db, 'exams/old/results'))).size, 0, '範囲外は採点しない');
    assert.equal((await fs.getDocs(fs.collection(db, 'exams/done/results'))).size, 0, '確認済みは採点しない');
    assert.equal((await fs.getDoc(fs.doc(db, 'exams/r5/results/s1'))).data().released, false, '返却は教員が行う');
  });
  const r2 = await rescueRun();
  assert.equal(r2.exams, 0, '2回目は対象なし');
});
