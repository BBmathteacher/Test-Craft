// 負荷試験：生徒100人の一斉受験・一斉提出・採点（Firestore エミュレータ・Rules 有効・合成データ）
// 読み書き回数は FirestoreBackend の計数（get=1、list=件数、書き込み=1文書）で数える。
// エミュレータは本番の性能を表さないため、計測するのは「回数」と「失敗・重複の有無」。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { FirestoreBackend } from '../../app/data/backend-firestore.js';
import { Repo } from '../../app/data/repo.js';
import { buildTemplate, publicTemplate } from '../../app/core/answer-format.js';
import { digest } from '../../app/core/hash.js';

const N = Number(process.env.LOAD_STUDENTS || 100);
const SAVES = Number(process.env.LOAD_SAVES || 5); // 10分のテストで自動保存（60秒・変更時のみ）が平均5回程度
let env;
const google = { firebase: { sign_in_provider: 'google.com' } };
const backends = [];
function repoFor(uid) {
  const b = new FirestoreBackend({ db: env.authenticatedContext(uid, google).firestore(), fs });
  b.user = { uid, displayName: uid };
  b.isAdmin = async () => false;
  backends.push(b);
  return new Repo(b);
}
const count = (list) => list.reduce((s, r) => ({ reads: s.reads + r.b.reads, writes: s.writes + r.b.writes }), { reads: 0, writes: 0 });
const reset = (list) => list.forEach((r) => { r.b.reads = 0; r.b.writes = 0; });

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-testcraft-load', firestore: { host, port: Number(port), rules: readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env?.cleanup(); });

test(`生徒${N}人の一斉受験・提出・採点`, { timeout: 300000 }, async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await fs.setDoc(fs.doc(ctx.firestore(), 'users/t1'), { role: 'teacher', status: 'approved', displayName: '合成教員', createdAt: fs.Timestamp.now() });
  });
  const teacher = repoFor('t1');
  const classId = await teacher.createClass('合成クラス');
  const students = Array.from({ length: N }, (_, i) => repoFor('s' + String(i + 1).padStart(3, '0')));
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (let i = 0; i < students.length; i += 400) {
      const b = fs.writeBatch(db);
      for (const s of students.slice(i, i + 400)) {
        b.set(fs.doc(db, `users/${s.uid}`), { role: 'student', status: 'approved', displayName: 'demo', classes: [classId], createdAt: fs.Timestamp.now() });
        b.set(fs.doc(db, `classes/${classId}/members/${s.uid}`), { status: 'approved', displayName: 'demo', label: s.uid, joinCode: 'X', joinedAt: fs.Timestamp.now() });
      }
      await b.commit();
    }
  });

  const answers = ['5', '3/4', '2√2', 'x=2, 3', '-1/2'];
  const keys = Object.fromEntries(answers.map((a, i) => ['q' + (i + 1), buildTemplate(a, { points: 10 })]));
  const questions = answers.map((a, i) => ({ id: 'q' + (i + 1), no: i + 1, points: 10, text: '合成問題', math: 'x', figure: null, template: publicTemplate(keys['q' + (i + 1)]) }));
  const now = Date.now();
  reset([teacher]);
  const examId = await teacher.publishExam({ exam: { title: '負荷試験', kind: 'main', classId, mode: 'normal', minutes: 10, opensAt: now - 60000, closesAt: now + 3600000, questions, contentDigest: digest(questions) }, keys: { keys } });
  const publish = count([teacher]);

  // 生徒：一覧 → 試験 → 開始 → 自動保存 → 提出（全員同時）
  reset(students);
  const t0 = Date.now();
  const failures = [];
  const fill = (k, ok) => Object.fromEntries(Object.entries(k.key).map(([c, v]) => [c, ok ? v : '0']));
  await Promise.all(students.map(async (s, i) => {
    try {
      const feed = await s.studentFeed();
      assert.equal(feed.length, 1);
      const exam = await s.getExam(feed[0].examId);
      const a = await s.startAttempt(exam);
      const ans = {};
      for (let k = 0; k < SAVES; k++) {
        const q = questions[k % questions.length].id;
        ans[q] = fill(keys[q], (i + k) % 3 !== 0);
        await s.saveAttempt(examId, a, { answers: ans, flags: {} });
      }
      // 一斉提出：通信失敗時は間隔をずらして再送（アプリと同じ方針、ここでは短縮）
      for (let r = 0; r < 4; r++) {
        try { await s.submitAttempt(examId, a, { answers: ans, flags: {}, submission: { eventCount: SAVES } }); break; }
        catch (e) { if (r === 3) throw e; await new Promise((res) => setTimeout(res, 50 * 2 ** r + Math.random() * 50)); }
      }
    } catch (e) { failures.push(`${s.uid}: ${e.code || e.message}`); }
  }));
  const studentMs = Date.now() - t0;
  const studentOps = count(students);
  assert.deepEqual(failures, []);

  // 重複提出は拒否される
  await assert.rejects(students[0].submitAttempt(examId, { saveCount: 99 }, { answers: {}, flags: {}, submission: {} }));

  // 採点：同時に2回実行しても1回分だけ
  reset([teacher]);
  const t1 = Date.now();
  const [g1, g2] = await Promise.all([teacher.gradeExam(examId), teacher.gradeExam(examId)]);
  const gradeMs = Date.now() - t1;
  const grading = count([teacher]);
  assert.equal((g1.graded || 0) + (g2.graded || 0), N);
  // 片方はロックで止まるか、先に終わった採点の後に「変更なし」で何も書かない
  assert.ok([g1, g2].some((g) => g.skipped === 'locked' || g.graded === 0), JSON.stringify([g1, g2]));
  const results = await teacher.listResults(examId);
  assert.equal(results.length, N);
  assert.equal(results.filter((r) => r.status === 'review').length, 0);

  // 一覧画面（教員）を1回開く
  reset([teacher]);
  await Promise.all([teacher.roster(classId), teacher.listAttempts(examId), teacher.listResults(examId), teacher.getKeys(examId)]);
  const view = count([teacher]);

  // 返却（一括）
  reset([teacher]);
  await teacher.release(examId, results.map((r) => r.uid));
  const release = count([teacher]);
  reset(students);
  await Promise.all(students.map((s) => s.getMyResult(examId)));
  const viewResult = count(students);

  const report = {
    students: N, questions: questions.length, autosavesPerStudent: SAVES,
    publish, students_take: studentOps, perStudent: { reads: studentOps.reads / N, writes: studentOps.writes / N },
    grading, teacherView: view, release, studentsViewResult: viewResult,
    totalForOneTest: {
      reads: publish.reads + studentOps.reads + grading.reads + view.reads * 5 + release.reads + viewResult.reads,
      writes: publish.writes + studentOps.writes + grading.writes + release.writes,
      note: '教員の採点画面を5回開く想定',
    },
    emulatorMs: { studentsAllAtOnce: studentMs, grading: gradeMs },
  };
  console.log(JSON.stringify(report, null, 2));
  mkdirSync('tests/load/out', { recursive: true });
  writeFileSync('tests/load/out/report.json', JSON.stringify(report, null, 2));
  assert.ok(report.totalForOneTest.reads < 50000 / 10, '1回のテストで1日の無料枠の10%未満');
});
