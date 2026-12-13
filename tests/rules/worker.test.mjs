// 採点ワーカー（Admin SDK）をエミュレータで検証する（合成データのみ）
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { buildTemplate, publicTemplate } from '../../app/core/answer-format.js';

let env;
const PROJECT = 'demo-testcraft-worker';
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
  const run = () => execFileSync('node', ['worker/grader.mjs', '--once'], { env: { ...process.env, GCLOUD_PROJECT: PROJECT }, encoding: 'utf8' });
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
